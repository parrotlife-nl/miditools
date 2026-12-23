/**
 * Librarian (Librarian proposal §9): Devices, a device's screen with its backup, Restore, a receive-only device's
 * screen, a card or drive folder's screen, the Library and Compare. Only core touches Web MIDI; the MIDI chip's popover
 * asks for it with SysEx, after saying why. The demo synth and the receive-only demo FM are simulated in the page, so
 * everything can be tried, and tested, without hardware; ?simspeed=N runs them faster than real time.
 */
import { buildStorageDump, createReceiver, download, fillStorageWrite, MidiHub, simulatedDeviceFor, noteExport, PROFILES_VERSION, profileLoader } from '@miditools/core';
import type { DeviceProfile, MidiInputPort, MidiOutputPort, ProfileLoader, SysexPorts, TimerClock, SysexDevice } from '@miditools/core';
import { exportMenu, exportReminderBanner, h, midiChip, mountAppShell, noticeBar, noWebMidiCard, openMenu, registerKeys, showNotice, stateCard, type AppShell, type ExportItem, type ExportMenu, type ExportReminderBanner, type Keys, type MidiChip, type OpenMenu, type ShellPart, type StateButton, type StateCard, type StateCardContent } from '@miditools/ui';
import { DEMO_DEVICE_ID, DEMO_FM_PROFILE, DEMO_PROFILE, demoProgram, demoPrograms } from './demo';
import { askIdentity, recognise, replyDeviceId, replyFirmware } from './detect';
import { DeviceView } from './device-view';
import { receiveOnlyTypes } from './receive-only';
import { ReceiveView } from './receive-view';
import { RestoreView } from './restore-view';
import { listBackups, loadBackup, OLD_CARD_TEXT, onLibraryChange, type LibraryEntry } from './library';
import { backupView, compareView, IMPORT_LABEL, importedText, importMtlib, libraryView, MTLIB_TYPES, type BackupScreen } from './library-view';
import { mtlibFileName, writeMtlib, type Backup } from './mtlib';
import { exportAllInto } from './export-all';
import { readableTypes, typeWord } from './slots';
import { CardView, type OpenCard } from './card-view';
import { folderSection, guardWindowDrops, STRAY_DROP_TEXT } from './folder-open';
import { hasFilesRoute } from './layout';
import { state, type Ctx, type Device } from './common';
import { setCurrentView } from './shell-views';
import { librarianKeys, type KeyScreen } from './keys';

const DEMO_NAME = 'Demo synth (simulated)';
const DEMO_FM_NAME = 'Demo FM (simulated)';
/** Byte 3 of the demo synth's dump request (F0 7D dev 11 bank slot F7). */
const DEMO_DUMP_REQUEST = 0x11;
/** Long enough for any test, short enough for a browser timer (which overflows past 2^31 - 1 ms). */
const HOLD_TIMEOUT_MS = 1_000_000_000;

/** The MIDI popover's one line saying why the Librarian asks for SysEx (ui-conventions §3.2). */
const SYSEX_WHY = 'Librarian reads what is stored in your devices with SysEx, the messages devices use for their memory.';
/** What still works without Web MIDI, in the popover and on the Devices screen's card (§3.2, §3.7). */
const WORKS_WITHOUT_MIDI = 'The demo synth and the library work here.';

/** The browser's input for an output: the same name, else one whose name contains the other's (Windows adds "MIDIIN2 (…)"). */
function inputFor(out: MidiOutputPort, inputs: MidiInputPort[]): MidiInputPort | null {
  const live = inputs.filter((i) => i.state === 'connected' && i.kind !== 'simulated');
  return live.find((i) => i.name === out.name) ?? live.find((i) => i.name.includes(out.name) || out.name.includes(i.name)) ?? null;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Focus on a heading (ui-conventions §4); -1 keeps it out of the Tab order. */
function focusOn(heading: HTMLElement | null): void {
  if (!heading) return;
  heading.setAttribute('tabindex', '-1');
  heading.focus();
}

/** What makes a control the same one when a screen is drawn anew: its id, else its tag, role and accessible name. */
function controlKey(el: HTMLElement): string {
  if (el.id) return `#${el.id}`;
  return [el.tagName, el.getAttribute('role') ?? '', el.getAttribute('type') ?? '', el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''].join('|');
}

/** The Devices screen's start card (ui-conventions §3.8), decisions in #239. */
const START_HEADING = 'Back up what is stored in your devices.';
/**
 * The start card's steps, true in the state the card shows in. Its Use MIDI devices opens the MIDI popover, whose own
 * button asks (Ask again after a refusal); with access given there is nothing to press. Without Web MIDI the
 * no-Web-MIDI card shows instead (paintDevices).
 */
function startSteps(s: MidiHub['status']): string[] {
  const first =
    s === 'ready'
      ? 'Find your device in the Devices table; if it isn’t there, plug it in and switch it on.'
      : s === 'denied'
        ? 'Click Use MIDI devices, allow MIDI with SysEx for this site at the icon left of the address bar, then press Ask again.'
        : 'Click Use MIDI devices, then Use MIDI devices in the popover, and allow MIDI with SysEx when the browser asks.';
  return [first, 'Open a device and click Back up everything.', 'Find every backup under Library.'];
}

/** A screen that holds a device or a run: disposed when the address changes. */
interface View extends KeyScreen {
  readonly el: HTMLElement;
  readonly device?: Device;
  /** Its tool-bar group 4, when it has one (a device's screen). */
  readonly tools?: HTMLElement;
  /** Set by the app: the screen calls it when its status-bar keys change. */
  onKeysChange?: () => void;
  init(): Promise<void>;
  dispose(): void;
}

/** A profile only sends to the device: a receive-only route and nothing to read. */
const receivesOnly = (p: DeviceProfile) => receiveOnlyTypes(p).length > 0 && readableTypes(p).length === 0;

export class App {
  /** The page's clock: the browser's, or faster for simulated ports; tests pass a virtual one. */
  constructor(readonly clock: TimerClock) {
    this.demo = simulatedDeviceFor(DEMO_PROFILE, demoPrograms(), {
      clock: this.clock,
      writable: true,
      deviceId: DEMO_DEVICE_ID,
      name: DEMO_NAME,
      // Checked before the stored programs: a dump request while holding is kept instead of answered.
      rules: [{ match: (req) => this.holds(req), reply: () => [] }],
    });
    this.demoFm = createReceiver({ clock, name: DEMO_FM_NAME, sysex: true });
    this.ctx = this.makeCtx();
  }
  private readonly hub = new MidiHub({ sysex: true });
  private readonly loader: ProfileLoader = profileLoader();
  /**
   * Test hook state (demoHoldAfter): after `after` dump requests the demo synth holds its answers, kept here, until
   * demoRelease. Null: it answers at once.
   */
  private hold: { after: number; seen: number; held: Uint8Array[] } | null = null;
  /** The demo synth: writable, so a restore can later be read back from it. */
  readonly demo: SysexDevice;
  /** The receive-only demo device: it keeps every message it gets (demoFmReceived). */
  readonly demoFm: ReturnType<typeof createReceiver>;
  private devices = new Map<string, Device>();
  /** Published profiles of receive-only devices, which can't say who they are: picked by hand on the Devices screen. */
  private receiveOnly: Promise<DeviceProfile[]> | null = null;
  /** The page's one export reminder, so its "Not now" holds on every screen until the page is loaded again. */
  /** The export reminder, with what Export all says below it (progress, a failure), moved to whichever screen shows it. */
  private readonly bannerEl = h('div', {});
  private readonly exportNote = h('div', { 'aria-live': 'polite' });
  private readonly reminderEl = h('div', { class: 'reminder' }, this.bannerEl, this.exportNote);
  private reminder: ExportReminderBanner | null = null;
  /** Published profiles that can back something up, loaded once for recognising devices. */
  private profiles: Promise<DeviceProfile[]> | null = null;
  /** Published profiles with a card or drive folder route, for the folder picker on the Devices screen. */
  private cardProfiles: Promise<DeviceProfile[]> | null = null;
  /** The folder last opened, shown at #/card; kept in the page only, it is read again on every pick. */
  private card: OpenCard | null = null;
  /** The device picked for a folder ('' for any device), kept while the Devices screen is drawn again; null before a pick. */
  private cardChoice: string | null = null;
  private view: View | null = null;
  /** The Devices screen's start card (ui-conventions §3.8), kept across repaints so a button keeps the keyboard. */
  private startCard: StateCard | null = null;
  /** Without Web MIDI, the Devices screen's one card; kept, like the start card, so a button keeps the keyboard. */
  private noWebMidi: StateCard | null = null;
  /** The next screen drawn takes focus on its heading once drawn (set by a button that leaves for it). */
  private focusNext = false;
  /**
   * Getting started (the keys overlay) asked for the start card: the Devices screen shows it even with real devices
   * listed, until another screen is opened. `focusStart`: its heading takes focus once drawn.
   */
  private startAsked = false;
  private focusStart = false;
  /** The notice showing ends when the device `key` is listed again (it was unplugged); null for any other notice. */
  private noticeUntil: { id: string; key: string } | null = null;
  /** The receive-only profiles once loaded, so the Devices screen draws its by-hand choice at once when drawn again. */
  private receiveOnlyList: DeviceProfile[] | null = null;
  /** The frame (ui-conventions §2): app bar with the switcher and the Devices | Library nav, main area, status bar. */
  shell!: AppShell;
  /** The Librarian's keys (ui-conventions §5): Esc, Ctrl+A in a bank, the `?` overlay; tests read `keys.test`. */
  keys!: Keys;
  /**
   * The MIDI chip (ui-conventions §3.2): permission, refusal, no Web MIDI and no devices. The Librarian uses every
   * connected device, so it has no pickers (`inputs: 'all'`); the Devices table lists them.
   */
  chip!: MidiChip;
  private main!: HTMLElement;
  /**
   * The tool bar (ui-conventions §2.3, §8.5 #8): group 4 holds a device screen's backup buttons; group 7 the
   * Library's `Open…` or a backup's `Export`. The menus stay for the page's life, so drawing the Library again after an
   * import keeps the keyboard on `Open…`; a page with nothing in the tool bar leaves it out (app.css).
   */
  private readonly group4 = h('span', { class: 'lib-bar' });
  private openCtl: OpenMenu | null = null;
  private exportCtl: ExportMenu | null = null;
  /** The backup screen's Export items; asked on each opening of Export. */
  private exports: readonly ExportItem[] = [];
  private unsubscribe: (() => void)[] = [];
  /** Removes the window's drop guard (guardWindowDrops), set for the page's lifetime. */
  private unguardDrops: (() => void) | null = null;
  /** Bumped on every route change, so a slow load never paints over a newer screen. */
  private ticket = 0;
  private readonly onHash = () => {
    const l = this.leaving;
    if (l) {
      // A run that writes to a device can't be left halfway by moving away: put the address back and say why.
      if (location.hash !== l.hash) {
        history.replaceState(null, '', l.hash || location.pathname + location.search);
        this.status(l.message);
      }
      return;
    }
    this.route();
  };
  /** Bumped on every context refresh, so a slow library read never paints over a newer count. */
  private contextTicket = 0;
  /** While a restore or a send runs: the address it runs at and what to say when the musician tries to leave. */
  private leaving: { hash: string; message: string } | null = null;
  private readonly onBeforeUnload = (e: BeforeUnloadEvent) => {
    e.preventDefault();
    e.returnValue = '';
  };
  private readonly onShellClick = (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    const a = e.target.closest('a');
    if (!a) return;
    // The skip link's #main would be taken for a route: focus the main area and keep the address.
    if (a.getAttribute('href') === `#${this.main.id}`) {
      e.preventDefault();
      this.main.focus();
      return;
    }
    // A disabled app-bar link does nothing by itself; say why. Links in the main area are undone in onHash.
    if (!this.leaving || this.main.contains(a)) return;
    e.preventDefault();
    this.status(this.leaving.message);
  };
  private readonly ctx: Ctx;
  private makeCtx(): Ctx {
    return {
      clock: this.clock,
      go: (hash) => (location.hash = hash),
      library: async () => (await listBackups()).entries,
      profileFor: (id) => (id === DEMO_PROFILE.id ? Promise.resolve(DEMO_PROFILE) : this.loader.profile(id).catch(() => null)),
      exportBackup: (id) => this.exportBackup(id),
      exportAll: () => this.exportAll(),
      // A held demo synth (test hook) answers only when released, so no answer may time out meanwhile.
      replyTimeoutMs: () => (this.hold ? HOLD_TIMEOUT_MS : undefined),
      isConnected: (d) => this.devices.get(d.key) === d,
      onPortsChange: (fn) => {
        this.portListeners.add(fn);
        return () => this.portListeners.delete(fn);
      },
      devices: () => [...this.devices.values()],
      exportReminder: () => {
        void this.reminder?.refresh();
        return this.reminderEl;
      },
      blockLeaving: (message) => {
        this.leaving = message ? { hash: location.hash, message } : null;
        if (message) window.addEventListener('beforeunload', this.onBeforeUnload);
        else {
          window.removeEventListener('beforeunload', this.onBeforeUnload);
          this.status('');
        }
        this.shell.setNavigationLocked(!!message);
      },
      notify: (n, o) => {
        showNotice(this.shell.notice, n, { again: o?.again });
        this.noticeUntil = o?.until ? { id: n.id, key: o.until.key } : null;
      },
      clearNotice: (id) => noticeBar(this.shell.notice).clear(id),
    };
  }
  private portListeners = new Set<() => void>();

  init(root: HTMLElement): void {
    this.hub.add(this.demo.output);
    this.hub.add(this.demo.input);
    this.hub.add(this.demoFm.output);
    this.reminder = exportReminderBanner(this.bannerEl, 'librarian', () => this.exportAll());
    // No panels (ui-conventions §2.1); the tool bar only on the pages that have something for it (§8.5 #8); the MIDI
    // chip in the app bar (§3.2).
    this.shell = mountAppShell(root, {
      tool: 'librarian',
      main: { name: 'Librarian' },
      toolbar: true,
      views: [
        { label: 'Devices', href: '#/' },
        { label: 'Library', href: '#/library' },
      ],
      help: () => this.keys.toggleOverlay(),
      midi: true,
    });
    // On mount it asks without a prompt, and only where access was given before (requestIfGranted).
    this.chip = midiChip(this.shell.midi!, this.hub, { inputs: 'all', sysexWhy: SYSEX_WHY, worksWithoutMidi: WORKS_WITHOUT_MIDI });
    // Ctrl/Cmd+O (§5.1) opens the Library's Open…; on the pages without one the Librarian leaves the key unused. While a
    // run blocks leaving, the key is taken on every page: the browser's own Open would leave the page (PM ruling, #7).
    const openKey = {
      id: 'open',
      shared: 'open' as const,
      when: () => !!this.leaving || this.page() === 'library',
      run: () => (this.leaving ? this.status(this.leaving.message) : this.openCtl?.open()),
    };
    this.keys = registerKeys({ tool: 'librarian', shell: this.shell, keys: [...librarianKeys(() => this.view), openKey], start: () => this.showStart() });
    this.main = this.shell.main;
    const group7 = h('span', { class: 'lib-bar' });
    this.shell.toolbar!.append(this.group4, h('span', { class: 'spacer' }), group7);
    const say = (text: string, error?: boolean) => this.shell.say(text, error);
    this.openCtl = openMenu(group7, {
      tool: 'librarian',
      types: MTLIB_TYPES,
      say,
      fromComputer: IMPORT_LABEL,
      // The Librarian puts nothing on the shelf, and no other tool puts an .mtlib there.
      shelf: false,
      // Drawn again only while the Library shows: an import that ends after the page moved on leaves that page alone.
      onOpen: (file) =>
        importMtlib(this.ctx, file, () => {
          if (this.page() === 'library') this.route();
          say(importedText(file.name));
        }),
    });
    this.keys.link('open', this.openCtl.button);
    this.exportCtl = exportMenu(group7, { say, items: () => this.exports });
    this.shell.setFacts([['Profile data ', { num: PROFILES_VERSION }]]);
    this.unsubscribe.push(
      this.hub.onStatusChange(() => this.portsChanged()),
      this.hub.onStateChange(() => this.portsChanged()),
      onLibraryChange(() => this.refreshContext()),
    );
    this.shell.root.addEventListener('click', this.onShellClick);
    window.addEventListener('hashchange', this.onHash);
    this.unguardDrops = guardWindowDrops(window, () => this.status(STRAY_DROP_TEXT));
    this.portsChanged();
    this.route();
  }

  /** Removes the page-lifetime listeners and takes the demo synth off the port list. */
  dispose(): void {
    // A library read still on its way must not write the context of a shell that is gone.
    this.contextTicket++;
    window.removeEventListener('hashchange', this.onHash);
    window.removeEventListener('beforeunload', this.onBeforeUnload);
    this.shell.root.removeEventListener('click', this.onShellClick);
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    this.unguardDrops?.();
    this.unguardDrops = null;
    this.view?.dispose();
    this.view = null;
    this.openCtl?.dispose();
    this.exportCtl?.dispose();
    this.openCtl = this.exportCtl = null;
    this.startCard?.dispose();
    this.startCard = null;
    this.noWebMidi?.dispose();
    this.noWebMidi = null;
    this.keys.dispose();
    this.chip.dispose();
    this.hub.remove(this.demo.output);
    this.hub.remove(this.demo.input);
    this.hub.remove(this.demoFm.output);
    this.shell.dispose();
  }

  /**
   * Test hook (e2e): the demo FM's least time between two messages, ms. A long one holds the next send before it goes
   * out, so a test can try to leave while sending runs, without depending on how fast the page runs.
   */
  demoFmPaceMs(ms: number): void {
    receiveOnlyTypes(DEMO_FM_PROFILE)[0]!.recipe.pace_ms = ms;
  }

  /** Test hook (e2e): every message the receive-only demo device got, as bytes. */
  demoFmReceived(): number[][] {
    return this.demoFm.received.map((r) => r.data);
  }

  /** Test hook (e2e): pulls the demo synth's cable, as unplugging a device would. */
  demoUnplug(): void {
    this.demo.output.state = 'disconnected';
    this.demo.input.state = 'disconnected';
    this.hub.remove(this.demo.output);
    this.hub.remove(this.demo.input);
  }

  private holds(req: Uint8Array): boolean {
    const h = this.hold;
    if (!h || req[3] !== DEMO_DUMP_REQUEST) return false;
    if (++h.seen <= h.after) return false;
    h.held.push(req);
    return true;
  }

  /**
   * Test hook (e2e): the demo synth answers the next `n` dump requests, then holds every answer until demoRelease, so
   * a test can stop or unplug a backup at a known slot without depending on how fast the page runs. While a hold is
   * set, backups wait for answers without a timeout.
   */
  demoHoldAfter(n: number): void {
    this.hold = { after: n, seen: 0, held: [] };
  }

  /** Test hook (e2e): sends the held answers and answers at once again. */
  demoRelease(): void {
    const h = this.hold;
    this.hold = null;
    if (!h || this.demo.input.state !== 'connected') return;
    const recipe = readableTypes(DEMO_PROFILE).find((t) => t.type === 'program')!.recipe;
    for (const req of h.held) {
      const params = { bank: req[4]!, slot: req[5]!, deviceId: DEMO_DEVICE_ID, channel: 1 };
      const data = this.demo.memory('program', params.slot, params.bank);
      if (data) for (const m of buildStorageDump(recipe, params, data)) this.demo.input.emitAt(this.clock.now(), m);
    }
  }

  /** Test hook (e2e): changes a program on the demo synth, as editing it on the device would. */
  demoEdit(bank: number, slot: number, name: string): void {
    // Sent as the demo synth's own store message, which it keeps because it is writable.
    const recipe = readableTypes(DEMO_PROFILE).find((t) => t.type === 'program')!.recipe;
    this.demo.output.send(fillStorageWrite(recipe, { slot, bank, deviceId: DEMO_DEVICE_ID, channel: 1 }, demoProgram(name, 200 + slot)));
  }

  private publishedProfiles(): Promise<DeviceProfile[]> {
    if (!this.profiles) {
      this.profiles = this.loader
        .index()
        .then((idx) => Promise.all(idx.profiles.filter((p) => p.known.storage).map((p) => this.loader.profile(p.id).catch(() => null))))
        .then((list) => list.filter((p): p is DeviceProfile => !!p && readableTypes(p).length > 0))
        .catch(() => {
          this.profiles = null;
          return [];
        });
    }
    return this.profiles;
  }

  private folderProfiles(): Promise<DeviceProfile[]> {
    if (!this.cardProfiles) {
      this.cardProfiles = this.loader
        .index()
        .then((idx) => Promise.all(idx.profiles.filter((p) => p.known.storage).map((p) => this.loader.profile(p.id).catch(() => null))))
        .then((list) => list.filter((p): p is DeviceProfile => !!p && hasFilesRoute(p)).sort((a, b) => `${a.manufacturer} ${a.model}`.localeCompare(`${b.manufacturer} ${b.model}`)))
        .catch(() => {
          this.cardProfiles = null;
          return [];
        });
    }
    return this.cardProfiles;
  }

  private receiveOnlyProfiles(): Promise<DeviceProfile[]> {
    if (!this.receiveOnly) {
      this.receiveOnly = this.loader
        .index()
        .then((idx) => Promise.all(idx.profiles.filter((p) => p.known.storage).map((p) => this.loader.profile(p.id).catch(() => null))))
        .then((list) => (this.receiveOnlyList = list.filter((p): p is DeviceProfile => !!p && receivesOnly(p))))
        .catch(() => {
          this.receiveOnly = null;
          return [];
        });
    }
    return this.receiveOnly;
  }

  /** Brings the device list up to date with the ports, asking each new pair who it is. */
  private portsChanged(): void {
    const seen = new Set<string>();
    const pairs: { key: string; name: string; ports: SysexPorts | null; output: MidiOutputPort; simulated: boolean; profile?: DeviceProfile }[] = [];
    if (this.hub.outputs().includes(this.demo.output) && this.demo.output.state === 'connected') {
      pairs.push({ key: 'demo', name: DEMO_NAME, ports: { input: this.demo.input, output: this.demo.output }, output: this.demo.output, simulated: true });
    }
    // It has no MIDI out, so it can't answer who it is: the page knows.
    if (this.hub.outputs().includes(this.demoFm.output) && this.demoFm.output.state === 'connected') {
      pairs.push({ key: 'demo-fm', name: DEMO_FM_NAME, ports: null, output: this.demoFm.output, simulated: true, profile: DEMO_FM_PROFILE });
    }
    for (const out of this.hub.outputs()) {
      if (out.kind === 'simulated' || out.state !== 'connected') continue;
      const input = inputFor(out, this.hub.inputs());
      pairs.push({ key: `port:${out.id}`, name: out.name, ports: input ? { input, output: out } : null, output: out, simulated: false });
    }
    for (const p of pairs) {
      seen.add(p.key);
      if (this.devices.has(p.key)) continue;
      // Plugged back in: its unplugged notice has ended (ui-conventions §3.7).
      if (this.noticeUntil?.key === p.key) {
        noticeBar(this.shell.notice).clear(this.noticeUntil.id);
        this.noticeUntil = null;
      }
      const d: Device = { ...p, state: p.profile ? 'found' : p.ports ? 'asking' : 'no-input', profile: p.profile ?? null, deviceId: 0x7f };
      this.devices.set(p.key, d);
      if (d.ports && !d.profile) void this.identify(d);
    }
    for (const k of [...this.devices.keys()]) if (!seen.has(k)) this.devices.delete(k);
    for (const fn of [...this.portListeners]) fn();
    if (this.page() === 'devices') this.renderDevices();
    this.refreshContext();
  }

  /** Status bar context (ui-conventions §8.5 #6): the devices listed on the Devices screen, and the backups kept. */
  private refreshContext(): void {
    const ticket = ++this.contextTicket;
    const devices = this.devices.size;
    void listBackups().then(
      (l) => l.entries.length,
      () => null,
    ).then((backups) => {
      if (ticket !== this.contextTicket) return;
      const parts: ShellPart[] = [[{ num: String(devices) }, devices === 1 ? ' device' : ' devices']];
      if (backups !== null) parts.push([{ num: String(backups) }, backups === 1 ? ' backup' : ' backups']);
      this.shell.setContext(parts);
    });
  }

  private async identify(d: Device): Promise<void> {
    try {
      const reply = await askIdentity(d.ports!, { clock: this.clock });
      if (!reply) d.state = 'silent';
      else {
        const known = d.simulated ? [DEMO_PROFILE] : await this.publishedProfiles();
        d.profile = recognise(known, reply);
        d.state = d.profile ? 'found' : 'unknown';
        d.deviceId = replyDeviceId(reply);
        d.firmware = replyFirmware(reply);
      }
    } catch (e) {
      d.state = 'silent';
      this.status(message(e));
    }
    if (this.page() === 'devices') this.renderDevices();
    // Drawn again with what it turned out to be; focus on the old screen goes to the new one's heading.
    else if (this.page() === 'device' && this.view?.device === d) this.route(this.main.contains(document.activeElement));
  }

  private status(text: string): void {
    this.shell.say(text);
  }

  private page(): string {
    return location.hash.replace(/^#\/?/, '').split('/')[0] || 'devices';
  }

  /** Draws the screen for the address; `focusHeading` puts focus on its heading once drawn (after a delete). */
  private route(focusHeading = false): void {
    const ticket = ++this.ticket;
    focusHeading ||= this.focusNext;
    this.focusNext = false;
    // A notice said what failed on the screen being left (an import, a folder that could not be opened).
    noticeBar(this.shell.notice).clear();
    // A menu left open would only be hidden with its button and keep the next Esc.
    this.openCtl?.close();
    this.exportCtl?.close();
    this.view?.dispose();
    this.view = null;
    this.refreshHints();
    const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    const page = parts[0] || 'devices';
    // The tool bar of the screen being left goes with it; the Library's Open… shows at once, a backup's Export once loaded.
    this.group4.replaceChildren();
    this.openCtl!.el.hidden = page !== 'library';
    this.exportCtl!.el.hidden = true;
    this.exports = [];
    if (this.page() !== 'devices') this.startAsked = this.focusStart = false;
    const show = (el: HTMLElement) => {
      if (ticket !== this.ticket) return;
      this.main.replaceChildren(el);
      if (focusHeading) focusOn(el.querySelector('h2'));
    };
    const showBackup = (s: BackupScreen) => {
      if (ticket !== this.ticket) return;
      this.exports = s.exports ?? [];
      this.exportCtl!.el.hidden = !s.exports;
      show(s.el);
    };
    const fail = (e: unknown) => {
      // Focus that was in the screen, or was to go to its heading, goes to the error's heading, never to the page.
      const focus = focusHeading || this.main.contains(document.activeElement);
      if (ticket === this.ticket) this.group4.replaceChildren();
      show(state('Something went wrong', [message(e)], { level: 2 }));
      if (focus && ticket === this.ticket) focusOn(this.main.querySelector('h2'));
    };
    // Any other address shows the Devices screen.
    const sub = page === 'device' || page === 'card' || PAGE_WORDS.has(page);
    setCurrentView(this.shell, !sub ? '#/' : page === 'library' ? '#/library' : null);
    document.title = pageTitle(!sub ? null : page === 'device' ? (this.devices.get(parts[1] ?? '')?.name ?? 'Device unplugged') : page === 'card' ? (this.card ? cardTitle(this.card) : 'No folder open') : PAGE_WORDS.get(page)!);
    if (page === 'device') {
      const d = this.devices.get(parts[1] ?? '');
      if (!d) return show(state('Device unplugged', ['This device is no longer connected. Plug it back in, or pick another on the Devices screen.'], { level: 2, buttons: [{ label: '← Devices', href: '#/' }] }));
      const view: View = d.profile && receivesOnly(d.profile) ? new ReceiveView(d, this.ctx) : new DeviceView(d, this.ctx);
      if (view.tools) this.group4.replaceChildren(view.tools);
      // The device's heading is drawn by init: focus waits for it.
      this.open(view, show).then(() => {
        if (focusHeading && ticket === this.ticket) focusOn(view.el.querySelector('h2'));
      }, fail);
    } else if (page === 'card') {
      if (!this.card) return show(state('No folder open', ['Open an SD card or drive folder on the Devices screen first.'], { level: 2, buttons: [{ label: '← Devices', href: '#/' }] }));
      this.open(new CardView(this.card, this.ctx), show).catch(fail);
    } else if (page === 'restore') {
      this.open(new RestoreView(this.ctx, parts[1] ?? '', parts[2]), show).catch(fail);
    } else if (page === 'library') libraryView(this.ctx, (focus) => this.route(focus)).then(show, fail);
    else if (page === 'backup') backupView(this.ctx, parts[1] ?? '').then(showBackup, fail);
    else if (page === 'compare') compareView(this.ctx, parts[1] ?? '', parts[2] ?? '').then(show, fail);
    else this.renderDevices();
  }

  /** Shows a screen; once drawn, its Stop button carries Esc in its title and the status bar its keys. */
  private async open(view: View, show: (el: HTMLElement) => void): Promise<void> {
    this.view = view;
    view.onKeysChange = () => this.refreshHints();
    show(view.el);
    await view.init();
    if (this.view !== view) return;
    // A device screen's Stop sits in the tool bar (its `tools`), not in the screen.
    for (const el of [view.el, view.tools].flatMap((r) => (r ? [...r.querySelectorAll<HTMLElement>('[data-key]')] : []))) this.keys.link(el.dataset.key!, el);
    this.refreshHints();
  }

  /** The status-bar keys of the screen shown (ui-conventions §2.6); `? keys` follows them. */
  private refreshHints(): void {
    this.keys.hints(this.view?.hints?.() ?? []);
  }

  private renderDevices(): void {
    void this.ctx.library().then(
      (entries) => this.paintDevices(entries),
      () => this.paintDevices([]),
    );
  }

  private paintDevices(entries: LibraryEntry[]): void {
    if (this.page() !== 'devices') return;
    // The screen is drawn anew: a control that had the keyboard is put back, or the keyboard stays in the screen.
    const had = this.main.contains(document.activeElement) && document.activeElement !== this.main ? (document.activeElement as HTMLElement) : null;
    const was = had && controlKey(had);
    const s = this.hub.status;
    const rows = [...this.devices.values()].sort((a, b) => Number(a.simulated) - Number(b.simulated));
    const hardware = rows.filter((d) => !d.simulated);
    // Permission, asking and refusal are the MIDI chip's (§3.7); backups need Web MIDI, so its absence is a card here
    // too, and the only one (§3.7: one card at a time): the start card's first step can't be done without it.
    const start = s === 'unsupported' || (hardware.length && !this.startAsked) ? null : this.startCardFor(s);
    const boxes: HTMLElement[] = s === 'unsupported' ? [this.noWebMidiCardEl()] : [];
    const last = (p: DeviceProfile | null) => entries.find((e) => p && e.manifest.device.profile === p.id)?.manifest.created;
    const table = h(
      'table',
      { class: 'grid devices', 'aria-label': 'Devices' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Device'), h('th', {}, 'Recognised as'), h('th', {}, 'Can back up'), h('th', {}, 'Last backup'), h('th', {}, h('span', { class: 'sr-only' }, 'Open')))),
      h(
        'tbody',
        {},
        rows.map((d) => {
          const when = last(d.profile);
          return h(
            'tr',
            {},
            h('td', {}, d.name),
            h('td', {}, recognisedText(d), this.pickByHand(d)),
            h('td', {}, d.profile ? canBackUp(d.profile) : '—'),
            h('td', { class: 'num' }, when ? new Date(when).toLocaleString() : 'Never'),
            h('td', {}, d.profile ? h('a', { class: 'btn', href: `#/device/${encodeURIComponent(d.key)}`, 'aria-label': `Open ${d.name}` }, 'Open') : null),
          );
        }),
      ),
    );
    this.main.replaceChildren(
      h(
        'div',
        { class: 'page' },
        h('h2', {}, 'Devices'),
        start,
        ...boxes,
        table,
        this.folderSection(),
      ),
    );
    if (had && was && !this.main.contains(document.activeElement)) {
      // The same control drawn again (a table's Open, the folder's device choice) takes the keyboard back.
      const again = had.isConnected ? had : [...this.main.querySelectorAll<HTMLElement>(had.tagName)].find((el) => controlKey(el) === was);
      if (again) again.focus();
      // The control pressed is gone: focus goes to the first card's heading, else the screen's.
      else focusOn(boxes[0]?.querySelector<HTMLElement>('.mt-state-heading') ?? start?.querySelector<HTMLElement>('.mt-state-heading') ?? this.main.querySelector('h2'));
    }
    // Getting started without Web MIDI: the card shown in the start card's place takes focus.
    const first = start ? this.startCard : boxes.length ? this.noWebMidi : null;
    if (this.focusStart && first) {
      this.focusStart = false;
      first.focus();
    }
  }

  /** The overlay's Getting started (ui-conventions §5.3): the Devices screen with its start card, focus on its heading. */
  private showStart(): void {
    // A restore or a send that can't be left keeps its screen; the status bar says why, as for any other way out.
    if (this.leaving) return this.status(this.leaving.message);
    this.startAsked = this.focusStart = true;
    if (this.page() === 'devices') this.renderDevices();
    else this.ctx.go('#/');
  }

  /** The start card, while the Devices table lists no real device; its element, updated in place. */
  private startCardFor(s: MidiHub['status']): HTMLElement {
    const content: StateCardContent = {
      id: 'start-card',
      heading: START_HEADING,
      level: 3,
      steps: startSteps(s),
      buttons: [
        this.openDemoButton(),
        // The way in to the MIDI popover, which says why before it asks (§3.2, §3.8); until access is granted.
        ...(s === 'idle' || s === 'requesting' || s === 'denied' ? [{ label: 'Use MIDI devices', onClick: () => this.chip.open() }] : []),
      ],
    };
    if (this.startCard) this.startCard.update(content);
    else {
      this.startCard = stateCard(content);
      this.startCard.el.classList.add('lib-state');
    }
    return this.startCard.el;
  }

  /** The zero-setup start (ui-conventions §3.8): the demo synth's page, its heading focused once drawn. */
  private openDemoButton(): StateButton {
    return {
      label: 'Open the demo synth',
      onClick: () => {
        this.focusNext = true;
        this.ctx.go('#/device/demo');
      },
    };
  }

  /**
   * No Web MIDI (§3.7's designed state), with the start card's demo button, since the demo works here. It never
   * changes, so it is no live region: it is read with the page.
   */
  private noWebMidiCardEl(): HTMLElement {
    if (!this.noWebMidi) {
      this.noWebMidi = stateCard({ ...noWebMidiCard(WORKS_WITHOUT_MIDI, [this.openDemoButton()]), id: 'no-web-midi', level: 3 });
      this.noWebMidi.el.classList.add('lib-state');
    }
    return this.noWebMidi.el;
  }

  /** Open an SD card or drive folder (Librarian proposal §9): the device it is from, then the folder (see folderSection). */
  private folderSection(): HTMLElement {
    return folderSection({
      notify: this.ctx.notify,
      clearNotice: this.ctx.clearNotice,
      profiles: this.folderProfiles(),
      choice: this.cardChoice,
      onChoice: (id) => (this.cardChoice = id),
      onOpen: (card) => {
        this.card = card;
        if (this.page() === 'card') this.route();
        else this.ctx.go('#/card');
      },
    });
  }

  /**
   * For a device that can't say who it is (no answer, or no input to hear one): a choice of the receive-only profiles,
   * since such devices have no MIDI out at all. Null when there is nothing to choose.
   */
  private pickByHand(d: Device): HTMLElement | null {
    if (d.simulated || d.profile || (d.state !== 'silent' && d.state !== 'no-input')) return null;
    const box = h('span', { class: 'by-hand' });
    const fill = (list: DeviceProfile[]) => {
      if (!list.length) return;
      const pick = h(
        'select',
        {
          'aria-label': `Which device is ${d.name}?`,
          onchange: () => {
            const p = list.find((x) => x.id === pick.value);
            if (!p) return;
            d.profile = p;
            d.state = 'found';
            d.byHand = true;
            this.renderDevices();
          },
        },
        h('option', { value: '' }, 'It only receives: pick it…'),
        list.map((p) => h('option', { value: p.id }, `${p.manufacturer} ${p.model}`)),
      );
      box.replaceChildren(' ', pick);
    };
    // Loaded before: drawn at once, so a choice that had the keyboard is there again when the screen is redrawn.
    if (this.receiveOnlyList) fill(this.receiveOnlyList);
    else void this.receiveOnlyProfiles().then(fill);
    return box;
  }

  private async exportBackup(id: string): Promise<void> {
    const r = await loadBackup(id);
    if (!('backup' in r)) {
      throw new Error(r.problem === 'missing' ? 'This backup is no longer in the library.' : r.problem === 'old-card' ? OLD_CARD_TEXT : 'This backup can’t be read, so it can’t be exported.');
    }
    download(await writeMtlib(r.backup), mtlibFileName(r.backup), 'application/zip');
    await noteExport('librarian');
  }

  /** Every backup, each as its own .mtlib, in as few ZIPs as core's limit allows; never rejects (see exportAllInto). */
  private exportAll(): Promise<void> {
    return exportAllInto(this.exportNote, {
      backups: async () => {
        const all: Backup[] = [];
        for (const e of await listBackups().then((l) => l.entries)) {
          const r = await loadBackup(e.id);
          if ('backup' in r) all.push(r.backup);
        }
        return all;
      },
      save: (blob, name) => download(blob, name, 'application/zip'),
      // The last part of several downloads long after Export was clicked: the banner is asked again then.
      exported: async () => {
        await noteExport('librarian');
        void this.reminder?.refresh();
      },
    });
  }
}

/** The word for a sub-page in its <title> (ui-conventions §2.1); a device's page is named after the device. */
const PAGE_WORDS = new Map([
  ['library', 'Library'],
  ['backup', 'Backup'],
  ['compare', 'Compare'],
  ['restore', 'Restore'],
]);

/** `<Page> · Librarian · Miditools`; the Devices screen, the tool's home, is `Librarian · Miditools`. */
export const pageTitle = (page: string | null) => (page ? `${page} · ` : '') + 'Librarian · Miditools';

/** A card folder's page, as its heading names it: the device and the folder. */
const cardTitle = (c: OpenCard) => `${c.profile ? `${c.profile.manufacturer} ${c.profile.model}` : 'Any device'} · ${c.picked.name}`;

function recognisedText(d: Device): string {
  switch (d.state) {
    case 'asking':
      return 'Asking which device it is…';
    case 'found':
      return `${d.profile!.manufacturer} ${d.profile!.model}${d.firmware ? `, firmware ${d.firmware}` : ''}${d.byHand ? ', picked by hand' : ''}`;
    case 'unknown':
      return 'Answered, but no profile can back it up yet';
    case 'silent':
      return 'Not answering: it may not reply to Identity Requests';
    case 'no-input':
      return 'No input with the same name, so its replies cannot be heard';
  }
}

/** "Programs (64 slots)", per item type the profile can read; for a receive-only device, what it takes. */
function canBackUp(p: DeviceProfile): string {
  if (receivesOnly(p)) return `Nothing: it only receives ${receiveOnlyTypes(p).map((t) => typeWord(t.type, 2)).join(', ')}`;
  return readableTypes(p)
    .map((t) => {
      const n = (t.banks?.length ?? 1) * t.slots;
      const w = typeWord(t.type, 2);
      return `${w[0]!.toUpperCase()}${w.slice(1)} (${n} slot${n === 1 ? '' : 's'})`;
    })
    .join(', ');
}
