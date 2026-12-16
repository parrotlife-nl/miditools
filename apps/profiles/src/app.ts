/**
 * Profiles (Profiles proposal §7): Browse and Device. Reads only the published index and profiles through core's
 * loader, so browsing needs no Web MIDI and works in every browser; only Test on the device asks for MIDI.
 */
import { createScheduler, download, extensionFromProfile, formatBytes, GENERAL_MIDI_ID, MidiHub, noteExport, pageClock, ProfileError, PROFILES_VERSION, profileLoader } from '@miditools/core';
import type { DeviceExtension, DeviceProfile, DeviceType, ProfileIndex, ProfileLoader, Scheduler, VerificationStatus } from '@miditools/core';
import { exportReminderBanner, h, mountStorageView } from '@miditools/ui';
import { contributePanel } from './contribute-panel';
import { devicePage, focusSection, listStatusChip, SECTION_NAV, STATUS_LEGEND, type MinePage } from './device';
import { DeviceEditor } from './editor';
import { deleteMyDevice, fromBuiltIn, listMyDevices, loadMyDevice, MyDeviceVersionError, newKey, renameMyDevice, resolveMyDevice, rowsOrigin, saveEdit, saveMyDevice, type MyDevice, type MyDeviceList } from './mine';
import { allDevicesZip, minePage, type MineFocus, type MinePage as MinePageHandle } from './mine-page';
import { browse, deviceName, deviceTypes, EMPTY_BROWSE, FILTER_LABEL, KNOWN_LABEL, KNOWN_ORDER, statusesPresent, TYPE_LABEL, type BrowseState } from './model';
import { BROWSE_HREF, deviceHref, MINE_HREF, mineEditHref, mineHref, parseRoute, type Route } from './route';
import { SandboxPanel } from './sandbox-panel';
import { TestPanel } from './test-panel';

const TITLE = 'Profiles · Miditools';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class App {
  private index: ProfileIndex | null = null;
  private indexError: string | null = null;
  private state: BrowseState = { ...EMPTY_BROWSE, known: [] };
  private route: Route = { page: 'browse' };
  /** Bumped on every route change, so a slow profile load never paints over a newer page. */
  private ticket = 0;
  private el = {
    app: h('div', { id: 'app' }),
    top: h('header', { id: 'top' }),
    side: h('nav', { id: 'side' }),
    main: h('main', { id: 'main', tabindex: -1 }),
    status: h('footer', { id: 'status' }),
  };
  private list: HTMLElement | null = null;
  private count: HTMLElement = h('span', { class: 'msg', role: 'status', 'aria-live': 'polite' });
  private readonly onHash = () => {
    const ed = this.editor;
    if (ed?.editor.dirty) {
      // Leaving the editor with unsaved changes: keep its address and ask inline first.
      const target = location.hash;
      history.replaceState(null, '', ed.href);
      ed.editor.askLeave(() => (location.hash = target));
      return;
    }
    this.go(parseRoute(location.hash));
  };
  /** The open editor and its address, while a My device is edited. */
  private editor: { editor: DeviceEditor; href: string } | null = null;
  private readonly onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (!this.editor?.editor.dirty) return;
    e.preventDefault();
    e.returnValue = '';
  };
  /** The My devices page on screen, to tell it the device list arrived without drawing it again. */
  private mine: MinePageHandle | null = null;
  private nav = {
    browse: h('a', { href: BROWSE_HREF }, 'All devices'),
    mine: h('a', { href: MINE_HREF }, 'My devices'),
  };
  /** Made on the first device page, kept for the page's life: MIDI access is asked for once. SysEx for Identity Requests. */
  private hub: MidiHub | null = null;
  /** The current device page's Test on the device section; disposed when the page goes. */
  private test: TestPanel | null = null;
  /** The current device page's SysEx sandbox; it sends through the Test on the device ports. */
  private sandbox: SandboxPanel | null = null;
  /**
   * The page's one scheduler (Core spec §4.2), made with the first device page; device pages share it. It runs on the
   * page clock: ?simspeed=N makes it N times faster, so tests on the simulated device never wait on real time.
   */
  private scheduler: Scheduler | null = null;
  /** The current or last device page's simulated device, for the test hook: it outlives the page that made it. */
  private lastSim: TestPanel['sim'] | null = null;

  constructor(private readonly loader: ProfileLoader = profileLoader()) {}

  async init(root: HTMLElement): Promise<void> {
    const { app, top, side, main, status } = this.el;
    top.append(
      h('a', { class: 'brand', href: BROWSE_HREF }, 'Profiles'),
      h('span', { class: 'dim' }, 'What Miditools knows about each device'),
      h('nav', { class: 'topnav', 'aria-label': 'Profiles' }, this.nav.browse, this.nav.mine),
    );
    status.append(h('a', { href: '/' }, 'Miditools'), this.count, h('span', { class: 'spacer' }), h('span', { class: 'num' }, `Profile data ${PROFILES_VERSION}`));
    app.append(top, side, main, status);
    root.replaceChildren(app);
    window.addEventListener('hashchange', this.onHash);
    window.addEventListener('keydown', this.onKey);
    this.go(parseRoute(location.hash));
    await this.loadIndex();
  }

  /** `/` focuses Search on the device list (ui-conventions §5.2); single keys never fire while typing or with a modifier (§5.4). */
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || t.closest('input, textarea, select, [contenteditable]'))) return;
    const search = document.getElementById('q');
    if (!(search instanceof HTMLInputElement)) return;
    e.preventDefault();
    search.focus();
  };

  /** Removes the page-lifetime listeners (tests, or a host that tears the app down). */
  dispose(): void {
    window.removeEventListener('hashchange', this.onHash);
    window.removeEventListener('keydown', this.onKey);
    this.closeEditor();
    this.endTest();
    this.scheduler?.stop();
    this.scheduler = null;
  }

  /**
   * Test hook (e2e): what the simulated device of the current or last device page received, as hex, oldest first,
   * so a test can check what reached it as the page went.
   */
  simulatedReceived(): string[] {
    return this.lastSim?.requests.map((r) => formatBytes(r.data)) ?? [];
  }

  private endTest(): void {
    this.sandbox?.dispose();
    this.sandbox = null;
    this.test?.dispose();
    this.test = null;
  }

  private midiHub(): MidiHub {
    if (!this.hub) {
      this.hub = new MidiHub({ sysex: true });
      // Without a prompt, and only where access was already given; never wait for it.
      void this.hub.requestIfGranted();
    }
    return this.hub;
  }

  private async loadIndex(): Promise<void> {
    this.index = null;
    this.indexError = null;
    this.renderIfIndexed();
    try {
      this.index = await this.loader.index();
    } catch (e) {
      this.indexError = message(e);
    }
    this.renderIfIndexed();
  }

  /** Draws the page again for the device list, unless the page doesn't use it (a My device or its editor keeps its state). */
  private renderIfIndexed(): void {
    if (this.route.page === 'mine') this.mine?.indexChanged(this.index, this.indexError);
    else if (this.route.page !== 'mine-device' && this.route.page !== 'mine-edit') this.render();
  }

  private closeEditor(): void {
    if (this.editor) window.removeEventListener('beforeunload', this.onBeforeUnload);
    this.editor = null;
  }

  private go(route: Route): void {
    // Leaving a device page (or reloading it) ends its notes and listeners first.
    this.endTest();
    this.closeEditor();
    this.mine = null;
    this.route = route;
    this.ticket++;
    this.render();
    // A new page: keyboard and screen-reader users start at its content, not at the link they followed.
    this.el.main.focus({ preventScroll: true });
  }

  private render(): void {
    const r = this.route;
    const mine = r.page === 'mine' || r.page === 'mine-device' || r.page === 'mine-edit';
    this.nav.mine.toggleAttribute('aria-current', mine);
    if (mine) this.nav.mine.setAttribute('aria-current', 'page');
    this.nav.browse.toggleAttribute('aria-current', r.page === 'browse');
    if (r.page === 'browse') this.nav.browse.setAttribute('aria-current', 'page');
    if (r.page === 'device') void this.renderDevice(r.id);
    else if (r.page === 'mine') void this.renderMine();
    else if (r.page === 'mine-device') void this.renderMineDevice(r.key);
    else if (r.page === 'mine-edit') void this.renderMineEdit(r.key);
    else this.renderBrowse();
  }

  // ---- shared states ----

  private state_(title: string, lines: (string | Node)[], actions: Node[] = [], role = 'status'): HTMLElement {
    return h('div', { class: 'empty', role }, h('h2', {}, title), ...lines.map((l) => h('p', { class: typeof l === 'string' ? 'dim' : '' }, l)), actions.length ? h('p', { class: 'actions' }, ...actions) : null);
  }

  private loadingIndex(): boolean {
    if (this.index) return false;
    this.el.side.replaceChildren();
    if (this.indexError) {
      this.count.textContent = 'Device list not loaded';
      this.el.main.replaceChildren(
        this.state_('Could not load the device list', [this.indexError, 'Check the connection and try again. Nothing on this page needs Web MIDI.'], [h('button', { class: 'btn', onclick: () => void this.loadIndex() }, 'Try again')], 'alert'),
      );
    } else {
      this.count.textContent = 'Loading…';
      this.el.main.replaceChildren(this.state_('Loading the device list…', []));
    }
    return true;
  }

  // ---- Browse ----

  private renderBrowse(): void {
    document.title = TITLE;
    if (this.loadingIndex()) return;
    const entries = this.index!.profiles;
    const set = (patch: Partial<BrowseState>) => {
      this.state = { ...this.state, ...patch };
      this.updateList();
    };
    const search = h('input', {
      type: 'search',
      id: 'q',
      value: this.state.query,
      placeholder: 'Maker or model',
      autocomplete: 'off',
      title: 'Search (/)',
      'aria-keyshortcuts': '/',
      oninput: (e: Event) => set({ query: (e.target as HTMLInputElement).value }),
      // ui-conventions §5.4: Esc clears the search; a second Esc leaves the field.
      onkeydown: (e: Event) => {
        const k = e as KeyboardEvent;
        if (k.key !== 'Escape') return;
        const field = k.target as HTMLInputElement;
        k.preventDefault();
        if (field.value) {
          field.value = '';
          set({ query: '' });
        } else field.blur();
      },
    });
    const typeSel = h(
      'select',
      { id: 'f-type', onchange: (e: Event) => set({ type: (e.target as HTMLSelectElement).value as DeviceType | '' }) },
      h('option', { value: '' }, 'Any type'),
      ...deviceTypes(entries).map(([t, n]) => h('option', { value: t, selected: this.state.type === t }, `${TYPE_LABEL[t]} (${n})`)),
    );
    typeSel.value = this.state.type;
    const statusSel = h(
      'select',
      { id: 'f-status', onchange: (e: Event) => set({ verification: (e.target as HTMLSelectElement).value as VerificationStatus | '' }) },
      h('option', { value: '' }, 'Any status'),
      ...statusesPresent(entries).map(([s, n]) => h('option', { value: s, selected: this.state.verification === s }, `${FILTER_LABEL[s]} (${n})`)),
    );
    statusSel.value = this.state.verification;
    const known = h(
      'fieldset',
      { class: 'multi' },
      h('legend', {}, 'Known'),
      ...KNOWN_ORDER.map((k) =>
        h(
          'label',
          { class: 'chk' },
          h('input', {
            type: 'checkbox',
            value: k,
            checked: this.state.known.includes(k),
            onchange: (e: Event) => {
              const on = (e.target as HTMLInputElement).checked;
              set({ known: on ? [...this.state.known, k] : this.state.known.filter((x) => x !== k) });
            },
          }),
          h('span', {}, KNOWN_LABEL[k]),
        ),
      ),
    );
    this.el.side.setAttribute('aria-label', 'Filters');
    this.el.side.replaceChildren(
      h('label', { class: 'lbl', for: 'q' }, 'Search'),
      search,
      h('label', { class: 'lbl', for: 'f-type' }, 'Type'),
      typeSel,
      h('label', { class: 'lbl', for: 'f-status' }, 'Verification'),
      statusSel,
      known,
      h('p', { class: 'lbl' }, 'Browsing needs no MIDI device and works in every browser.'),
    );
    this.list = h('div', { class: 'list' });
    this.el.main.replaceChildren(h('h1', { class: 'sr-only' }, 'Devices'), this.list);
    this.updateList();
  }

  private updateList(): void {
    if (!this.list || !this.index) return;
    const entries = this.index.profiles;
    const hits = browse(entries, this.state);
    this.count.textContent = `${hits.length} of ${entries.length} devices`;
    if (hits.length === 0) {
      const q = this.state.query.trim();
      this.list.replaceChildren(
        this.state_(
          'No devices match',
          [q ? `Nothing in the list matches “${q}” with these filters.` : 'No device has everything these filters ask for.', 'General MIDI works for any device without its own profile.'],
          [h('button', { class: 'btn', onclick: () => this.clearFilters() }, 'Clear search and filters'), h('a', { class: 'btn', href: deviceHref(GENERAL_MIDI_ID) }, 'Open General MIDI')],
        ),
      );
      return;
    }
    this.list.replaceChildren(
      h('p', { class: 'legend', id: 'status-legend' }, STATUS_LEGEND),
      h(
        'table',
        { class: 'grid devices', 'aria-label': 'Devices', 'aria-describedby': 'status-legend' },
        h('thead', {}, h('tr', {}, ...['Device', 'Type', 'Known', 'Verification', 'To do'].map((c) => h('th', { scope: 'col' }, c)))),
        h(
          'tbody',
          {},
          ...hits.map((e) =>
            h(
              'tr',
              {},
              h('td', {}, h('a', { href: deviceHref(e.id) }, deviceName(e.manufacturer, e.model))),
              h('td', {}, e.device_type ? TYPE_LABEL[e.device_type] : h('span', { class: 'dim' }, 'Unknown')),
              h('td', { class: 'known' }, ...KNOWN_ORDER.filter((k) => e.known[k]).map((k) => h('span', { class: 'chip' }, KNOWN_LABEL[k]))),
              h('td', { class: 'stat' }, listStatusChip(e)),
              h('td', { class: 'num' }, e.todo ? String(e.todo) : h('span', { class: 'dim' }, '0')),
            ),
          ),
        ),
      ),
    );
  }

  private clearFilters(): void {
    this.state = { ...EMPTY_BROWSE, known: [] };
    this.renderBrowse();
    document.getElementById('q')?.focus();
  }

  // ---- Device ----

  private async renderDevice(id: string): Promise<void> {
    const ticket = this.ticket;
    this.list = null;
    if (this.loadingIndex()) return;
    const entry = this.index!.profiles.find((e) => e.id === id);
    this.el.side.setAttribute('aria-label', 'Sections');
    const back = h('a', { class: 'back', href: BROWSE_HREF }, '← All devices');
    if (!entry) {
      document.title = `Unknown device · ${TITLE}`;
      this.el.side.replaceChildren(back);
      this.count.textContent = 'Unknown device';
      this.el.main.replaceChildren(
        this.state_('No device with this id', [h('span', { class: 'num' }, id), 'The link may be old or mistyped. Find the device in the list, or use General MIDI.'], [h('a', { class: 'btn', href: BROWSE_HREF }, 'All devices'), h('a', { class: 'btn', href: deviceHref(GENERAL_MIDI_ID) }, 'Open General MIDI')]),
      );
      return;
    }
    document.title = `${entry.model} · ${TITLE}`;
    this.el.side.replaceChildren(back);
    this.count.textContent = deviceName(entry.manufacturer, entry.model);
    this.el.main.replaceChildren(this.state_(`Loading ${deviceName(entry.manufacturer, entry.model)}…`, []));
    let profile: DeviceProfile;
    try {
      profile = await this.loader.profile(id);
    } catch (e) {
      if (ticket !== this.ticket) return;
      this.el.main.replaceChildren(
        this.state_(`Could not load ${deviceName(entry.manufacturer, entry.model)}`, [message(e)], [h('button', { class: 'btn', onclick: () => this.go(this.route) }, 'Try again'), h('a', { class: 'btn', href: BROWSE_HREF }, 'All devices')], 'alert'),
      );
      return;
    }
    if (ticket !== this.ticket) return;
    this.showDevice(profile, back, extensionFromProfile(profile), { onCopy: () => void this.copyToMine(profile) });
  }

  /** A device page with Test on the device, the SysEx sandbox and Contribute; `mine` for a My device. */
  private showDevice(profile: DeviceProfile, back: HTMLElement, ext: DeviceExtension, opts: { mine?: MinePage; onCopy?: () => void }): void {
    this.endTest();
    this.scheduler ??= createScheduler(pageClock(location.search));
    const test = new TestPanel(this.midiHub(), profile, { scheduler: this.scheduler, onChange: () => this.sandbox?.portsChanged() });
    this.test = test;
    this.sandbox = new SandboxPanel(profile, { scheduler: this.scheduler, ports: () => test.sysexPorts(), channel: () => test.midiChannel });
    this.lastSim = this.test.sim;
    const contribute = contributePanel(profile, ext, { onCopy: opts.onCopy, onExport: opts.mine ? () => void noteExport('profiles').catch(() => undefined) : undefined });
    this.el.side.replaceChildren(
      back,
      h('ul', { class: 'toc' }, ...SECTION_NAV.map(([s, label]) => h('li', {}, h('button', { class: 'link', onclick: () => focusSection(s) }, label)))),
    );
    this.el.main.replaceChildren(devicePage(profile, { test: this.test, sandbox: this.sandbox, contribute, mine: opts.mine }));
    this.el.main.scrollTop = 0;
    this.el.main.focus({ preventScroll: true });
  }

  // ---- My devices ----

  /** Storage refused (a private window, site data blocked): the designed state, with what still works. */
  private storageUnavailable(e: unknown): void {
    this.count.textContent = 'Browser storage not available';
    this.el.main.replaceChildren(
      this.state_(
        'Browser storage is not available',
        [
          'My devices keeps your devices in this browser’s storage, and the browser refuses it here: a private window, or site data blocked in its settings.',
          message(e),
          'Browsing the device list and the device pages works without it. In a normal window, My devices works as usual.',
        ],
        [h('button', { class: 'btn', onclick: () => this.go(this.route) }, 'Try again'), h('a', { class: 'btn', href: BROWSE_HREF }, 'All devices')],
        'alert',
      ),
    );
  }

  private async copyToMine(p: DeviceProfile): Promise<void> {
    try {
      const d = await saveMyDevice(fromBuiltIn(p, { key: newKey(), now: new Date() }));
      location.hash = mineEditHref(d.key);
    } catch (e) {
      this.storageUnavailable(e);
    }
  }

  private async renderMine(focus?: MineFocus): Promise<void> {
    const ticket = this.ticket;
    document.title = `My devices · ${TITLE}`;
    this.list = null;
    this.el.side.setAttribute('aria-label', 'My devices');
    this.el.side.replaceChildren(h('a', { class: 'back', href: BROWSE_HREF }, '← All devices'), h('p', { class: 'lbl' }, 'Your own devices, kept in this browser.'));
    let list: MyDeviceList;
    try {
      list = await listMyDevices();
    } catch (e) {
      if (ticket === this.ticket) this.storageUnavailable(e);
      return;
    }
    if (ticket !== this.ticket) return;
    this.count.textContent = list.devices.length === 1 ? '1 device of your own' : `${list.devices.length} devices of your own`;
    const reminder = h('div', { class: 'reminder' });
    const storage = h('div', { class: 'storage' });
    // The banner's Export: the same complete export as Export all; the reminder only clears when nothing was skipped.
    const exportAll = async () => {
      try {
        const { blob, skipped } = await allDevicesZip(list.devices, new Date());
        download(blob, 'My devices.zip', 'application/zip');
        if (!skipped.length) await noteExport('profiles');
      } catch {
        // The banner stays; Export all on the page says what went wrong.
      }
    };
    exportReminderBanner(reminder, 'profiles', exportAll);
    mountStorageView(storage, { ns: 'profiles', onDeleted: () => this.route.page === 'mine' && ticket === this.ticket && void this.renderMine({ kind: 'heading' }) });
    const page = minePage(list, {
        index: this.index,
        indexError: this.indexError,
        profile: (id) => this.loader.profile(id),
        save: (d) => saveMyDevice(d),
        remove: (key) => deleteMyDevice(key),
        rename: (key, label) => renameMyDevice(key, label),
        exported: () => noteExport('profiles'),
        saveFile: (data, name, type) => download(data, name, type),
        go: (href) => (location.hash = href),
        refresh: (f) => {
          if (this.route.page === 'mine' && ticket === this.ticket) void this.renderMine(f);
        },
        newStart: () => ({ key: newKey(), now: new Date() }),
        reminder,
        storage,
    });
    this.mine = page;
    this.el.main.replaceChildren(page.element);
    if (focus) page.focus(focus);
  }

  /** Loads one My device, or draws the state that says why not; null then. */
  private async loadMine(key: string, ticket: number): Promise<MyDevice | null> {
    this.list = null;
    this.el.side.replaceChildren(h('a', { class: 'back', href: MINE_HREF }, '← My devices'));
    let d: MyDevice | undefined;
    try {
      d = await loadMyDevice(key);
    } catch (e) {
      if (ticket !== this.ticket) return null;
      if (e instanceof MyDeviceVersionError) {
        document.title = `Not opened · ${TITLE}`;
        this.count.textContent = 'Saved by another version';
        this.el.main.replaceChildren(
          this.state_('This device was saved by another version', [e.message, 'Nothing is converted between versions, and this version can’t open it. In My devices you can download the saved record as it is stored, or delete it.'], [h('a', { class: 'btn', href: MINE_HREF }, 'My devices')], 'alert'),
        );
      } else this.storageUnavailable(e);
      return null;
    }
    if (ticket !== this.ticket) return null;
    if (!d) {
      document.title = `Unknown device · ${TITLE}`;
      this.count.textContent = 'Unknown device';
      this.el.main.replaceChildren(
        this.state_('No device of yours with this key', [h('span', { class: 'num' }, key), 'It may have been deleted, or made in another browser: My devices are kept in the browser that made them.'], [h('a', { class: 'btn', href: MINE_HREF }, 'My devices')]),
      );
      return null;
    }
    return d;
  }

  private async renderMineDevice(key: string): Promise<void> {
    const ticket = this.ticket;
    const d = await this.loadMine(key, ticket);
    if (!d) return;
    const back = h('a', { class: 'back', href: MINE_HREF }, '← My devices');
    let profile: DeviceProfile;
    try {
      profile = resolveMyDevice(d);
    } catch (e) {
      const problems = e instanceof ProfileError ? e.problems.map((p) => p.message) : [message(e)];
      document.title = `${d.label} · ${TITLE}`;
      this.el.main.replaceChildren(
        this.state_(`${d.label} does not resolve`, ['Its saved data no longer makes a profile:', h('ul', { class: 'problems' }, ...problems.map((p) => h('li', {}, p)))], [h('a', { class: 'btn', href: mineEditHref(key) }, 'Edit it'), h('a', { class: 'btn', href: MINE_HREF }, 'My devices')], 'alert'),
      );
      return;
    }
    document.title = `${d.label} · My devices · ${TITLE}`;
    this.count.textContent = `My device: ${d.label}`;
    this.showDevice(profile, back, d.extension, { mine: { label: d.label, started: d.started, editHref: mineEditHref(key), rows: rowsOrigin(d) } });
  }

  private async renderMineEdit(key: string): Promise<void> {
    const ticket = this.ticket;
    const d = await this.loadMine(key, ticket);
    if (!d) return;
    document.title = `Edit ${d.label} · ${TITLE}`;
    this.count.textContent = `Editing ${d.label}`;
    this.el.side.replaceChildren(h('a', { class: 'back', href: mineHref(key) }, '← The device page'), h('a', { class: 'back', href: MINE_HREF }, '← My devices'));
    let stored = d;
    const editor = new DeviceEditor(d, {
      save: async (next) => (stored = await saveEdit(stored, next)),
      cancelHref: mineHref(key),
      builtInIds: new Map((this.index?.profiles ?? []).map((e) => [e.id, deviceName(e.manufacturer, e.model)])),
    });
    this.editor = { editor, href: mineEditHref(key) };
    window.addEventListener('beforeunload', this.onBeforeUnload);
    this.el.main.replaceChildren(h('div', { class: 'edit-page' }, h('h1', {}, `Edit ${d.label}`), h('p', { class: 'dim' }, d.started), editor.element));
    this.el.main.scrollTop = 0;
    this.el.main.focus({ preventScroll: true });
  }
}

