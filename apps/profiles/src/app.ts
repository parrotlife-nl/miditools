/**
 * Profiles (Profiles proposal §7): Browse and Device. Reads only the published index and profiles through core's
 * loader, so browsing needs no Web MIDI and works in every browser; only Test on the device asks for MIDI.
 */
import { createScheduler, download, extensionFromProfile, formatBytes, GENERAL_MIDI_ID, MidiHub, noteExport, pageClock, ProfileError, PROFILES_VERSION, profileLoader } from '@miditools/core';
import type { DeviceExtension, DeviceProfile, DeviceType, ProfileIndex, ProfileLoader, Scheduler, VerificationStatus } from '@miditools/core';
import { exportMenu, exportReminderBanner, h, loadingLine, mountAppShell, mountStorageView, noticeBar, registerKeys, stateCard, type AppShell, type ExportMenu, type Keys, type LoadingLine, type MidiChipTestHook, type ShellPart, type StateCard, type StateCardContent } from '@miditools/ui';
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
/** A page a state card leads on to: a link action, so middle-click and "open in new tab" work. */
const goTo = (label: string, href: string) => ({ label, href });
/** Left panel titles: the filters on the list and a device page's sections. Every other page has no left panel (PM ruling in #149). */
type SideTitle = 'Filters' | 'Sections';
/** The device list's Search field. */
const searchField = (): HTMLInputElement | null => {
  const el = document.getElementById('q');
  return el instanceof HTMLInputElement ? el : null;
};
/** A count in the status bar's context: the number in the numeric font. */
const counted = (n: number, one: string, many: string): ShellPart => [{ num: String(n) }, n === 1 ? one : many];

export class App {
  private index: ProfileIndex | null = null;
  private indexError: string | null = null;
  private state: BrowseState = { ...EMPTY_BROWSE, known: [] };
  private route: Route = { page: 'browse' };
  /** Bumped on every route change, so a slow profile load never paints over a newer page. */
  private ticket = 0;
  /** The shared app shell (ui-conventions §2): app bar, the left panel and the status bar; null until init. */
  shell: AppShell | null = null;
  /** Profiles' keys (ui-conventions §5.2) and the shortcut overlay; null until init. */
  keys: Keys | null = null;
  /** My devices' Export menu (ui-conventions §8.7 #8); null until init. Tests read `exportMenu.test`. */
  exportMenu: ExportMenu | null = null;
  private list: HTMLElement | null = null;
  /** The device list's state card when nothing matches. */
  private noMatch: StateCard | null = null;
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
    // No right panel (ui-conventions §2.1). The tool bar shows on My devices alone, with Export (§2.3, §8.7 #8). The MIDI
    // chip shows on device pages only (§2.2).
    this.shell = mountAppShell(root, {
      tool: 'profiles',
      main: { name: 'Profiles' },
      toolbar: true,
      midi: true,
      left: { title: 'Filters', id: 'side' },
      views: [
        { label: 'All devices', href: BROWSE_HREF },
        { label: 'My devices', href: MINE_HREF },
      ],
      help: () => this.keys?.toggleOverlay(),
    });
    this.shell.midi!.hidden = true;
    // Group 7 alone, at the right end (§2.3).
    this.shell.toolbar!.append(h('span', { class: 'spacer' }));
    this.shell.toolbar!.hidden = true;
    this.exportMenu = exportMenu(this.shell.toolbar!, { say: (text, error) => (error ? this.failed(text) : this.said(text)), items: () => this.mine?.exportItems() ?? [] });
    this.keys = registerKeys({ tool: 'profiles', shell: this.shell, keys: this.keyDefs() });
    this.shell.setFacts([['Profile data ', { num: PROFILES_VERSION }]]);
    window.addEventListener('hashchange', this.onHash);
    this.go(parseRoute(location.hash));
    await this.loadIndex();
  }

  /**
   * Profiles' keys (ui-conventions §5.2). Only the device list has any: a device page has the shell's `[` alone, the
   * other pages none. Esc in Search is the field's own, as in any text field (PM ruling in #7): Profiles doesn't claim
   * the shared Esc, and the registry has no display-only row to list it.
   */
  private keyDefs() {
    // Search exists on the list alone.
    return [
      { id: 'search', key: '/', label: 'Search', when: () => !!searchField(), listed: () => !!searchField(), run: () => this.focusSearch(searchField()) },
    ];
  }

  /** ui-conventions §5.4: Esc in Search clears it; a second Esc leaves the field. */
  private clearSearch(field: HTMLInputElement): void {
    if (field.value) {
      field.value = '';
      this.state = { ...this.state, query: '' };
      this.updateList();
    } else field.blur();
  }

  /** Search is in the left panel: open it first if it is collapsed, or show its tab below 1100px. */
  private focusSearch(search: HTMLElement | null): void {
    if (!search) return;
    this.ui.reveal('left');
    search.focus();
  }

  /** The mounted shell. */
  private get ui(): AppShell {
    if (!this.shell) throw new Error('Profiles: the app is not mounted');
    return this.shell;
  }

  private get main(): HTMLElement {
    return this.ui.main;
  }

  /** Fills the left panel, names it, and shows the keys that go with it. */
  private side(title: SideTitle, ...content: Node[]): void {
    this.backs = [];
    this.ui.setPanel('left', { title, id: 'side' });
    this.ui.left!.replaceChildren(...content);
    // One key at most per view (`/` on the list), so the status bar shows `? keys` alone (ui-conventions §2.6).
    this.keys?.hints([]);
  }

  /** A page whose left panel would hold only its way back has none: the back links go at the top of the main area. */
  private noSide(...backs: HTMLElement[]): void {
    this.backs = backs;
    this.ui.setPanel('left', null);
    this.keys?.hints([]);
  }

  /** The back links show() puts at the top of the main area, on a page with no left panel. */
  private backs: HTMLElement[] = [];

  /** The status bar's context: what is open. */
  private context(...parts: ShellPart[]): void {
    this.ui.setContext(parts);
  }

  /** The status bar's message, for a page that could not be drawn: `Error:` first, as the page's alert says. */
  private failed(text: string): void {
    this.ui.say(text, true);
    this.errorShown = true;
  }

  /** Whether the status bar message is a page's error, which goes with that page. */
  private errorShown = false;

  /** The status bar's message for what happened and needs nothing (ui-conventions §3.7): `Saved.`, an export, a restore. */
  private readonly said = (text: string): void => {
    this.ui.say(text);
    this.errorShown = false;
  };

  /** Removes the page-lifetime listeners (tests, or a host that tears the app down). */
  dispose(): void {
    window.removeEventListener('hashchange', this.onHash);
    this.closeEditor();
    this.endTest();
    this.scheduler?.stop();
    this.scheduler = null;
    this.loading?.done();
    this.loading = null;
    // A page still loading must not draw into a shell that is gone.
    this.ticket++;
    this.keys?.dispose();
    this.keys = null;
    this.exportMenu?.dispose();
    this.exportMenu = null;
    this.shell?.dispose();
    this.shell = null;
  }

  /**
   * Test hook (e2e): what the simulated device of the current or last device page received, as hex, oldest first,
   * so a test can check what reached it as the page went.
   */
  simulatedReceived(): string[] {
    return this.lastSim?.requests.map((r) => formatBytes(r.data)) ?? [];
  }

  /** Test hook (e2e): the MIDI chip of the current device page, or null on other pages. */
  midiChip(): MidiChipTestHook | null {
    return this.test?.chip.test ?? null;
  }

  private endTest(): void {
    this.sandbox?.dispose();
    this.sandbox = null;
    this.test?.dispose();
    this.test = null;
    if (this.shell) this.shell.midi!.hidden = true;
  }

  private midiHub(): MidiHub {
    // The MIDI chip asks silently where access was given before (requestIfGranted); only its button prompts.
    this.hub ??= new MidiHub({ sysex: true });
    return this.hub;
  }

  private async loadIndex(): Promise<void> {
    this.index = null;
    this.indexError = null;
    if (this.errorShown) this.said('');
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
    if (!this.shell) return;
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
    this.ui.toolbar!.hidden = true;
    this.route = route;
    this.ticket++;
    // An error belongs to the page that had it; what happened stays the last thing that happened.
    if (this.errorShown) this.said('');
    // A notice is about the page that showed it: its state ends with the page.
    noticeBar(this.ui.notice).clear();
    this.render();
    // A new page: keyboard and screen-reader users start at its content, not at the link they followed.
    this.ui.reveal('main');
    this.main.focus({ preventScroll: true });
  }

  private render(): void {
    const r = this.route;
    const mine = r.page === 'mine' || r.page === 'mine-device' || r.page === 'mine-edit';
    this.ui.setCurrentView(mine ? MINE_HREF : r.page === 'browse' ? BROWSE_HREF : null);
    if (r.page === 'device') void this.renderDevice(r.id);
    else if (r.page === 'mine') void this.renderMine();
    else if (r.page === 'mine-device') void this.renderMineDevice(r.key);
    else if (r.page === 'mine-edit') void this.renderMineEdit(r.key);
    else this.renderBrowse();
  }

  // ---- shared states ----

  /** A state card in place of a page (`level` 2, the page's heading), or in place of the device list under its heading (3). */
  private card(content: StateCardContent): HTMLElement {
    const card = stateCard(content);
    this.pendingCard = card;
    return card.el;
  }

  /** The card show() is about to draw: it takes focus when it replaces what held it (ui-conventions §4). */
  private pendingCard: StateCard | null = null;

  /** The loading line of the main area, until the page is drawn. */
  private loading: LoadingLine | null = null;

  /** Draws the main area; a loading line still waiting there never shows. */
  private show(...nodes: Node[]): void {
    this.loading?.done();
    this.loading = null;
    // A page that was loading has focus on the main area; one with a failed state has it on its Try again.
    const hadFocus = this.main.contains(document.activeElement);
    this.main.replaceChildren(...(this.backs.length ? [h('div', { class: 'backs' }, ...this.backs)] : []), ...nodes);
    const card = this.pendingCard;
    this.pendingCard = null;
    if (card && hadFocus && this.main.contains(card.el)) card.focus();
  }

  /** `Loading …` in the main area, after 300 ms only (ui-conventions §3.7). */
  private showLoading(text: string): void {
    const held = this.main.contains(document.activeElement);
    this.show();
    // Focus that was in the main area (a Try again there) stays in it while it loads, for the result's heading next.
    if (held) this.main.focus({ preventScroll: true });
    this.loading = loadingLine(this.main, text);
  }

  private loadingIndex(): boolean {
    if (this.index) return false;
    if (this.route.page === 'browse') this.side('Filters');
    else this.noSide();
    this.context();
    if (this.indexError) {
      this.failed('Could not load the device list');
      this.show(
        this.card({
          heading: 'Could not load the device list',
          lines: [this.indexError, 'Check the connection and try again. Nothing on this page needs Web MIDI.'],
          buttons: [{ label: 'Try again', onClick: () => void this.loadIndex() }],
        }),
      );
    } else {
      this.showLoading('Loading the device list…');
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
      oninput: (e: Event) => set({ query: (e.target as HTMLInputElement).value }),
      onkeydown: (e: Event) => {
        const k = e as KeyboardEvent;
        if (k.key !== 'Escape' || k.ctrlKey || k.altKey || k.metaKey) return;
        k.preventDefault();
        this.clearSearch(k.target as HTMLInputElement);
      },
    });
    this.keys?.link('search', search, 'Search');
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
    this.side(
      'Filters',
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
    this.show(h('h2', { class: 'sr-only' }, 'Devices'), this.list);
    this.updateList();
  }

  private updateList(): void {
    if (!this.list || !this.index) return;
    const entries = this.index.profiles;
    const hits = browse(entries, this.state);
    this.context([{ num: String(hits.length) }, ' of ', { num: String(entries.length) }, entries.length === 1 ? ' device' : ' devices']);
    if (hits.length === 0) {
      const q = this.state.query.trim();
      const content = {
        heading: 'No devices match',
        lines: [q ? `Nothing in the list matches “${q}” with these filters.` : 'No device has everything these filters ask for.', 'General MIDI works for any device without its own profile.'],
        buttons: [{ label: 'Clear search and filters', onClick: () => this.clearFilters() }, goTo('Open General MIDI', deviceHref(GENERAL_MIDI_ID))],
        level: 3 as const,
      };
      // One card while the search changes: it is changed in place, not made again on every key.
      if (this.noMatch && this.list.contains(this.noMatch.el)) this.noMatch.update(content);
      else {
        this.noMatch = stateCard(content);
        this.list.replaceChildren(this.noMatch.el);
      }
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
    this.focusSearch(document.getElementById('q'));
  }

  // ---- Device ----

  private async renderDevice(id: string): Promise<void> {
    const ticket = this.ticket;
    this.list = null;
    if (this.loadingIndex()) return;
    const entry = this.index!.profiles.find((e) => e.id === id);
    const back = h('a', { class: 'back', href: BROWSE_HREF }, '← All devices');
    if (!entry) {
      document.title = `Unknown device · ${TITLE}`;
      this.noSide(back);
      this.context('Unknown device');
      this.show(
        this.card({
          heading: 'No device with this id',
          lines: [id, 'The link may be old or mistyped. Find the device in the list, or use General MIDI.'],
          buttons: [goTo('All devices', BROWSE_HREF), goTo('Open General MIDI', deviceHref(GENERAL_MIDI_ID))],
        }),
      );
      return;
    }
    document.title = `${entry.model} · ${TITLE}`;
    // The panel the device page will have, so it doesn't come and go while the profile loads.
    this.side('Sections', back);
    this.context(deviceName(entry.manufacturer, entry.model));
    this.showLoading(`Loading ${deviceName(entry.manufacturer, entry.model)}…`);
    let profile: DeviceProfile;
    try {
      profile = await this.loader.profile(id);
    } catch (e) {
      if (ticket !== this.ticket) return;
      this.noSide(back);
      this.failed(`Could not load ${deviceName(entry.manufacturer, entry.model)}`);
      this.show(
        this.card({
          heading: `Could not load ${deviceName(entry.manufacturer, entry.model)}`,
          lines: [message(e)],
          buttons: [{ label: 'Try again', onClick: () => this.go(this.route) }, goTo('All devices', BROWSE_HREF)],
        }),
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
    const test = new TestPanel(this.midiHub(), profile, { scheduler: this.scheduler, notice: this.ui.notice, midi: this.shell!.midi!, onChange: () => this.sandbox?.portsChanged() });
    this.test = test;
    this.shell!.midi!.hidden = false;
    this.sandbox = new SandboxPanel(profile, { scheduler: this.scheduler, ports: () => test.sysexPorts(), openMidi: () => test.chip.open(), channel: () => test.midiChannel });
    this.lastSim = this.test.sim;
    const contribute = contributePanel(profile, ext, { say: this.said, notice: this.ui.notice, onCopy: opts.onCopy, onExport: opts.mine ? () => void noteExport('profiles').catch(() => undefined) : undefined });
    const toSection = (s: (typeof SECTION_NAV)[number][0]) => {
      this.ui.reveal('main');
      focusSection(s);
    };
    this.side(
      'Sections',
      back,
      h('ul', { class: 'toc' }, ...SECTION_NAV.map(([s, label]) => h('li', {}, h('button', { class: 'link', onclick: () => toSection(s) }, label)))),
    );
    this.show(devicePage(profile, { test: this.test, sandbox: this.sandbox, contribute, mine: opts.mine }));
    this.main.scrollTop = 0;
    this.ui.reveal('main');
    this.main.focus({ preventScroll: true });
  }

  // ---- My devices ----

  /** Storage refused (a private window, site data blocked): the designed state, with what still works. */
  private storageUnavailable(e: unknown): void {
    this.failed('Browser storage is not available');
    this.mine = null;
    this.ui.toolbar!.hidden = true;
    this.show(
      this.card({
        heading: 'Browser storage is not available',
        lines: [
          'My devices keeps your devices in this browser’s storage, and the browser refuses it here: a private window, or site data blocked in its settings.',
          message(e),
          'Browsing the device list and the device pages works without it. In a normal window, My devices works as usual.',
        ],
        buttons: [{ label: 'Try again', onClick: () => this.go(this.route) }, goTo('All devices', BROWSE_HREF)],
      }),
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
    this.noSide(h('a', { class: 'back', href: BROWSE_HREF }, '← All devices'));
    this.context();
    let list: MyDeviceList;
    try {
      list = await listMyDevices();
    } catch (e) {
      if (ticket === this.ticket) this.storageUnavailable(e);
      return;
    }
    if (ticket !== this.ticket) return;
    this.context(counted(list.devices.length, ' device of your own', ' devices of your own'));
    const reminder = h('div', { class: 'reminder' });
    const storage = h('div', { class: 'storage' });
    // The banner's Export: the same complete export as Export, then All my devices; the reminder only clears when nothing was skipped.
    const exportAll = async () => {
      try {
        const { blob, skipped } = await allDevicesZip(list.devices, new Date());
        download(blob, 'My devices.zip', 'application/zip');
        if (!skipped.length) await noteExport('profiles');
      } catch {
        // The banner stays; Export, then All my devices says what went wrong.
      }
    };
    exportReminderBanner(reminder, 'profiles', exportAll);
    mountStorageView(storage, { ns: 'profiles', onDeleted: () => this.route.page === 'mine' && ticket === this.ticket && void this.renderMine({ kind: 'heading' }) });
    const page = minePage(list, {
        index: this.index,
        indexError: this.indexError,
        say: this.said,
        notice: this.ui.notice,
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
    this.ui.toolbar!.hidden = false;
    this.show(page.element);
    if (focus) page.focus(focus);
  }

  /** Loads one My device, or draws the state that says why not; null then. */
  private async loadMine(key: string, ticket: number): Promise<MyDevice | null> {
    this.list = null;
    const back = h('a', { class: 'back', href: MINE_HREF }, '← My devices');
    // A My device page gets the Sections panel: have it while the device loads, so it doesn't come and go.
    if (this.route.page === 'mine-device') this.side('Sections', back);
    else this.noSide(back);
    this.context();
    let d: MyDevice | undefined;
    try {
      d = await loadMyDevice(key);
    } catch (e) {
      if (ticket !== this.ticket) return null;
      this.noSide(back);
      if (e instanceof MyDeviceVersionError) {
        document.title = `Not opened · ${TITLE}`;
        this.failed('This device was saved by another version');
        this.show(
          this.card({
            heading: 'This device was saved by another version',
            lines: [e.message, 'Nothing is converted between versions, and this version can’t open it. In My devices you can download the saved record as it is stored, or delete it.'],
            buttons: [goTo('My devices', MINE_HREF)],
          }),
        );
      } else this.storageUnavailable(e);
      return null;
    }
    if (ticket !== this.ticket) return null;
    if (!d) {
      document.title = `Unknown device · ${TITLE}`;
      this.noSide(back);
      this.context('Unknown device');
      this.show(
        this.card({
          heading: 'No device of yours with this key',
          lines: [key, 'It may have been deleted, or made in another browser: My devices are kept in the browser that made them.'],
          buttons: [goTo('My devices', MINE_HREF)],
        }),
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
      this.noSide(back);
      this.context(`My device: ${d.label}`);
      this.failed(`${d.label} does not resolve`);
      this.show(
        this.card({
          heading: `${d.label} does not resolve`,
          // A card has one to three lines and checks, and a device can have more problems: they go in one line.
          lines: [`Its saved data no longer makes a profile: ${problems.join('; ')}`],
          buttons: [goTo('Edit it', mineEditHref(key)), goTo('My devices', MINE_HREF)],
        }),
      );
      return;
    }
    document.title = `${d.label} · My devices · ${TITLE}`;
    this.context(`My device: ${d.label}`);
    this.showDevice(profile, back, d.extension, { mine: { label: d.label, started: d.started, editHref: mineEditHref(key), rows: rowsOrigin(d) } });
  }

  private async renderMineEdit(key: string): Promise<void> {
    const ticket = this.ticket;
    const d = await this.loadMine(key, ticket);
    if (!d) return;
    document.title = `Edit ${d.label} · ${TITLE}`;
    this.context(`Editing ${d.label}`);
    this.noSide(h('a', { class: 'back', href: mineHref(key) }, '← The device page'), h('a', { class: 'back', href: MINE_HREF }, '← My devices'));
    let stored = d;
    const editor = new DeviceEditor(d, {
      save: async (next) => (stored = await saveEdit(stored, next)),
      cancelHref: mineHref(key),
      say: this.said,
      notice: this.ui.notice,
      builtInIds: new Map((this.index?.profiles ?? []).map((e) => [e.id, deviceName(e.manufacturer, e.model)])),
    });
    this.editor = { editor, href: mineEditHref(key) };
    window.addEventListener('beforeunload', this.onBeforeUnload);
    this.show(h('div', { class: 'edit-page' }, h('h2', {}, `Edit ${d.label}`), h('p', { class: 'dim' }, d.started), editor.element));
    this.main.scrollTop = 0;
    this.main.focus({ preventScroll: true });
  }
}

