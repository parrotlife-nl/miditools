/**
 * Profiles (Profiles proposal §7): Browse and Device. Reads only the published index and profiles through core's
 * loader, so browsing needs no Web MIDI and works in every browser; only Test on the device asks for MIDI.
 */
import { formatBytes, GENERAL_MIDI_ID, MidiHub, PROFILES_VERSION, profileLoader, Scheduler } from '@miditools/core';
import type { DeviceProfile, DeviceType, ProfileIndex, ProfileLoader, VerificationStatus } from '@miditools/core';
import { h } from '@miditools/ui';
import { devicePage, SECTION_NAV, sectionId, statusBadge } from './device';
import { browse, deviceName, deviceTypes, EMPTY_BROWSE, KNOWN_LABEL, KNOWN_ORDER, STATUS_LABEL, statusesPresent, TYPE_LABEL, type BrowseState } from './model';
import { BROWSE_HREF, deviceHref, parseRoute, type Route } from './route';
import { SandboxPanel } from './sandbox-panel';
import { TestPanel } from './test-panel';

const TITLE = 'Profiles · Miditools';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Brings a section into view and moves focus to its heading (tabindex -1), so keyboard reading continues there. */
function focusSection(s: Parameters<typeof sectionId>[0]): void {
  const heading = document.getElementById(`${sectionId(s)}-h`);
  heading?.scrollIntoView();
  heading?.focus({ preventScroll: true });
}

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
  private readonly onHash = () => this.go(parseRoute(location.hash));
  /** Made on the first device page, kept for the page's life: MIDI access is asked for once. SysEx for Identity Requests. */
  private hub: MidiHub | null = null;
  /** The current device page's Test on the device section; disposed when the page goes. */
  private test: TestPanel | null = null;
  /** The current device page's SysEx sandbox; it sends through the Test on the device ports. */
  private sandbox: SandboxPanel | null = null;
  /** The page's one scheduler (Core spec §4.2), made with the first device page; device pages share it. */
  private scheduler: Scheduler | null = null;
  /** The current or last device page's simulated device, for the test hook: it outlives the page that made it. */
  private lastSim: TestPanel['sim'] | null = null;

  constructor(private readonly loader: ProfileLoader = profileLoader()) {}

  async init(root: HTMLElement): Promise<void> {
    const { app, top, side, main, status } = this.el;
    top.append(h('a', { class: 'brand', href: BROWSE_HREF }, 'Profiles'), h('span', { class: 'dim' }, 'What Miditools knows about each device'));
    status.append(h('a', { href: '/' }, 'Miditools'), this.count, h('span', { class: 'spacer' }), h('span', { class: 'num' }, `Profile data ${PROFILES_VERSION}`));
    app.append(top, side, main, status);
    root.replaceChildren(app);
    window.addEventListener('hashchange', this.onHash);
    this.go(parseRoute(location.hash));
    await this.loadIndex();
  }

  /** Removes the page-lifetime listener (tests, or a host that tears the app down). */
  dispose(): void {
    window.removeEventListener('hashchange', this.onHash);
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
    this.render();
    try {
      this.index = await this.loader.index();
    } catch (e) {
      this.indexError = message(e);
    }
    this.render();
  }

  private go(route: Route): void {
    // Leaving a device page (or reloading it) ends its notes and listeners first.
    this.endTest();
    this.route = route;
    this.ticket++;
    this.render();
    // A new page: keyboard and screen-reader users start at its content, not at the link they followed.
    this.el.main.focus({ preventScroll: true });
  }

  private render(): void {
    if (this.route.page === 'device') void this.renderDevice(this.route.id);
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
      oninput: (e: Event) => set({ query: (e.target as HTMLInputElement).value }),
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
      ...statusesPresent(entries).map(([s, n]) => h('option', { value: s, selected: this.state.verification === s }, `${STATUS_LABEL[s]} (${n})`)),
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
    this.el.main.replaceChildren(h('h1', { class: 'sr' }, 'Devices'), this.list);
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
      h(
        'table',
        { class: 'grid devices', 'aria-label': 'Devices' },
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
              h('td', { class: 'stat' }, ...(e.verification?.length ? e.verification.map(statusBadge) : [h('span', { class: 'status weak' }, 'No source given')])),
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
    this.endTest();
    this.scheduler ??= new Scheduler();
    const test = new TestPanel(this.midiHub(), profile, { scheduler: this.scheduler, onChange: () => this.sandbox?.portsChanged() });
    this.test = test;
    this.sandbox = new SandboxPanel(profile, { scheduler: this.scheduler, ports: () => test.sysexPorts(), channel: () => test.midiChannel });
    this.lastSim = this.test.sim;
    this.el.side.replaceChildren(
      back,
      h('ul', { class: 'toc' }, ...SECTION_NAV.map(([s, label]) => h('li', {}, h('button', { class: 'link', onclick: () => focusSection(s) }, label)))),
    );
    this.el.main.replaceChildren(devicePage(profile, this.test, this.sandbox));
    this.el.main.scrollTop = 0;
    this.el.main.focus({ preventScroll: true });
  }
}

