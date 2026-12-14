/**
 * Librarian (Librarian proposal §9): Devices, a device's screen with its backup, the Library and Compare. Only core
 * touches Web MIDI; the page asks for it with SysEx, after saying why. The demo synth is simulated in the page, so
 * everything can be tried, and tested, without hardware; ?simspeed=N runs it faster than real time.
 */
import { buildStorageDump, download, fillStorageWrite, MidiHub, simulatedDeviceFor, noteExport, pageClock, PROFILES_VERSION, profileLoader, safeName, zipFiles } from '@miditools/core';
import type { DeviceProfile, MidiInputPort, MidiOutputPort, ProfileLoader, SysexPorts, TimerClock, SysexDevice } from '@miditools/core';
import { h } from '@miditools/ui';
import { DEMO_DEVICE_ID, DEMO_PROFILE, demoProgram, demoPrograms } from './demo';
import { askIdentity, recognise, replyDeviceId, replyFirmware } from './detect';
import { DeviceView } from './device-view';
import { listBackups, loadBackup, type LibraryEntry } from './library';
import { backupView, compareView, libraryView } from './library-view';
import { writeMtlib, type Backup } from './mtlib';
import { readableTypes, typeWord } from './slots';
import { state, type Ctx, type Device } from './common';

const DEMO_NAME = 'Miditools Demo synth (simulated)';
/** Byte 3 of the demo synth's dump request (F0 7D dev 11 bank slot F7). */
const DEMO_DUMP_REQUEST = 0x11;
/** Long enough for any test, short enough for a browser timer (which overflows past 2^31 - 1 ms). */
const HOLD_TIMEOUT_MS = 1_000_000_000;

const PERMISSION_LINES = [
  'The Librarian reads what is stored in your instruments with SysEx, the messages devices use for their memory. The browser asks once whether this page may use MIDI devices, SysEx included: allow it to back them up.',
  'Nothing is sent to a device until you start a backup, except an Identity Request, which asks each device what model it is.',
  'Firefox asks you to add a site permission add-on for MIDI, and asks again for SysEx.',
];

/** The browser's input for an output: the same name, else one whose name contains the other's (Windows adds "MIDIIN2 (…)"). */
function inputFor(out: MidiOutputPort, inputs: MidiInputPort[]): MidiInputPort | null {
  const live = inputs.filter((i) => i.state === 'connected' && i.kind !== 'simulated');
  return live.find((i) => i.name === out.name) ?? live.find((i) => i.name.includes(out.name) || out.name.includes(i.name)) ?? null;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class App {
  readonly clock: TimerClock = pageClock(location.search);
  private readonly hub = new MidiHub({ sysex: true });
  private readonly loader: ProfileLoader = profileLoader();
  /** The demo synth: writable, so a restore can later be read back from it. */
  /**
   * Test hook state (demoHoldAfter): after `after` dump requests the demo synth holds its answers, kept here, until
   * demoRelease. Null: it answers at once.
   */
  private hold: { after: number; seen: number; held: Uint8Array[] } | null = null;
  readonly demo: SysexDevice = simulatedDeviceFor(DEMO_PROFILE, demoPrograms(), {
    clock: this.clock,
    writable: true,
    deviceId: DEMO_DEVICE_ID,
    name: DEMO_NAME,
    // Checked before the stored programs: a dump request while holding is kept instead of answered.
    rules: [{ match: (req) => this.holds(req), reply: () => [] }],
  });
  private devices = new Map<string, Device>();
  /** Published profiles that can back something up, loaded once for recognising devices. */
  private profiles: Promise<DeviceProfile[]> | null = null;
  private view: DeviceView | null = null;
  private main = h('main', { id: 'main', tabindex: -1 });
  private statusMsg = h('span', { class: 'msg', role: 'status', 'aria-live': 'polite' });
  private unsubscribe: (() => void)[] = [];
  /** Bumped on every route change, so a slow load never paints over a newer screen. */
  private ticket = 0;
  private readonly onHash = () => this.route();
  private readonly ctx: Ctx = {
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
  };
  private portListeners = new Set<() => void>();

  init(root: HTMLElement): void {
    this.hub.add(this.demo.output);
    this.hub.add(this.demo.input);
    const nav = h(
      'nav',
      { class: 'topnav', 'aria-label': 'Librarian' },
      h('a', { href: '#/' }, 'Devices'),
      h('a', { href: '#/library' }, 'Library'),
    );
    root.replaceChildren(
      h(
        'div',
        { id: 'app' },
        h('header', { id: 'top' }, h('a', { class: 'brand', href: '#/' }, 'Librarian'), h('span', { class: 'dim' }, 'Back up what is stored in your devices'), nav),
        this.main,
        h('footer', { id: 'status' }, h('a', { href: '/' }, 'Miditools'), this.statusMsg, h('span', { class: 'spacer' }), h('span', { class: 'num' }, `Profile data ${PROFILES_VERSION}`)),
      ),
    );
    this.unsubscribe.push(
      this.hub.onStatusChange(() => this.portsChanged()),
      this.hub.onStateChange(() => this.portsChanged()),
    );
    window.addEventListener('hashchange', this.onHash);
    this.portsChanged();
    // Without a prompt, and only where access was given before.
    void this.hub.requestIfGranted();
    this.route();
  }

  /** Removes the page-lifetime listeners and takes the demo synth off the port list. */
  dispose(): void {
    window.removeEventListener('hashchange', this.onHash);
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    this.view?.dispose();
    this.view = null;
    this.hub.remove(this.demo.output);
    this.hub.remove(this.demo.input);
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

  /** Brings the device list up to date with the ports, asking each new pair who it is. */
  private portsChanged(): void {
    const seen = new Set<string>();
    const pairs: { key: string; name: string; ports: SysexPorts | null; simulated: boolean }[] = [];
    if (this.hub.outputs().includes(this.demo.output) && this.demo.output.state === 'connected') {
      pairs.push({ key: 'demo', name: DEMO_NAME, ports: { input: this.demo.input, output: this.demo.output }, simulated: true });
    }
    for (const out of this.hub.outputs()) {
      if (out.kind === 'simulated' || out.state !== 'connected') continue;
      const input = inputFor(out, this.hub.inputs());
      pairs.push({ key: `port:${out.id}`, name: out.name, ports: input ? { input, output: out } : null, simulated: false });
    }
    for (const p of pairs) {
      seen.add(p.key);
      if (this.devices.has(p.key)) continue;
      const d: Device = { ...p, state: p.ports ? 'asking' : 'no-input', profile: null, deviceId: 0x7f };
      this.devices.set(p.key, d);
      if (d.ports) void this.identify(d);
    }
    for (const k of [...this.devices.keys()]) if (!seen.has(k)) this.devices.delete(k);
    for (const fn of [...this.portListeners]) fn();
    if (this.page() === 'devices') this.renderDevices();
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
    else if (this.page() === 'device' && this.view?.device === d) this.route();
  }

  private status(text: string): void {
    this.statusMsg.textContent = text;
  }

  private page(): string {
    return location.hash.replace(/^#\/?/, '').split('/')[0] || 'devices';
  }

  /** Draws the screen for the address; `focusHeading` puts focus on its heading once drawn (after a delete). */
  private route(focusHeading = false): void {
    const ticket = ++this.ticket;
    this.view?.dispose();
    this.view = null;
    const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    const page = parts[0] || 'devices';
    const show = (el: HTMLElement) => {
      if (ticket !== this.ticket) return;
      this.main.replaceChildren(el);
      const h1 = focusHeading ? el.querySelector('h1') : null;
      if (h1) {
        h1.setAttribute('tabindex', '-1');
        h1.focus();
      }
    };
    const fail = (e: unknown) => show(state('Something went wrong', [message(e)]));
    document.title = 'Librarian · Miditools';
    if (page === 'device') {
      const d = this.devices.get(parts[1] ?? '');
      if (!d) return show(state('Device unplugged', ['This device is no longer connected. Plug it back in, or pick another on the Devices screen.'], h('a', { class: 'btn', href: '#/' }, '← Devices')));
      this.view = new DeviceView(d, this.ctx);
      show(this.view.el);
      void this.view.init();
    } else if (page === 'library') libraryView(this.ctx, (focus) => this.route(focus)).then(show, fail);
    else if (page === 'backup') backupView(this.ctx, parts[1] ?? '').then(show, fail);
    else if (page === 'compare') compareView(this.ctx, parts[1] ?? '', parts[2] ?? '').then(show, fail);
    else this.renderDevices();
  }

  private renderDevices(): void {
    void this.ctx.library().then(
      (entries) => this.paintDevices(entries),
      () => this.paintDevices([]),
    );
  }

  private paintDevices(entries: LibraryEntry[]): void {
    if (this.page() !== 'devices') return;
    const s = this.hub.status;
    const ask = (label: string) => h('button', { class: 'btn', type: 'button', onclick: () => void this.hub.request() }, label);
    const boxes: HTMLElement[] = [];
    if (s === 'unsupported')
      boxes.push(state('Web MIDI is not available in this browser', ['Backing up a device needs Chrome, Edge or Firefox. The library and the demo synth still work here.']));
    else if (s === 'denied')
      boxes.push(state('No SysEx permission', ['The browser refused MIDI with SysEx, so the Librarian cannot read your devices. Allow MIDI and SysEx for this site in the browser’s site settings, then ask again.', ...(this.hub.error ? [this.hub.error] : [])], ask('Ask again')));
    else if (s === 'requesting') boxes.push(state('Asking for MIDI access…', ['Answer the browser’s question to see your devices.']));
    else if (s === 'idle') boxes.push(state('Connect your devices', PERMISSION_LINES, ask('Use MIDI devices')));
    const last = (p: DeviceProfile | null) => entries.find((e) => p && e.manifest.device.profile === p.id)?.manifest.created;
    const rows = [...this.devices.values()].sort((a, b) => Number(a.simulated) - Number(b.simulated));
    const hardware = rows.filter((d) => !d.simulated);
    const table = h(
      'table',
      { class: 'grid devices', 'aria-label': 'Devices' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Device'), h('th', {}, 'Recognised as'), h('th', {}, 'Can back up'), h('th', {}, 'Last backup'), h('th', {}, h('span', { class: 'sr' }, 'Open')))),
      h(
        'tbody',
        {},
        rows.map((d) => {
          const when = last(d.profile);
          return h(
            'tr',
            {},
            h('td', {}, d.name),
            h('td', {}, recognisedText(d)),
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
        h('h1', {}, 'Devices'),
        ...boxes,
        s === 'ready' && !hardware.length ? h('p', { class: 'dim' }, 'No MIDI devices are connected. Connect one with a cable both ways, or try the demo synth.') : null,
        table,
      ),
    );
  }

  private async exportBackup(id: string): Promise<void> {
    const r = await loadBackup(id);
    if (!('backup' in r)) throw new Error(r.problem === 'missing' ? 'This backup is no longer in the library.' : 'This backup can’t be read, so it can’t be exported.');
    download(await writeMtlib(r.backup), fileName(r.backup), 'application/zip');
    await noteExport('librarian');
  }

  /** Every backup, each as its own .mtlib, in one ZIP. */
  private async exportAll(): Promise<void> {
    const files: { name: string; data: Uint8Array }[] = [];
    for (const e of await listBackups().then((l) => l.entries)) {
      const r = await loadBackup(e.id);
      const b = 'backup' in r ? r.backup : null;
      if (b) files.push({ name: fileName(b), data: new Uint8Array(await (await writeMtlib(b)).arrayBuffer()) });
    }
    if (!files.length) return;
    download(await zipFiles(files), 'Librarian backups.zip', 'application/zip');
    await noteExport('librarian');
  }
}

const fileName = (b: Backup) => `${safeName(`${b.manifest.device.manufacturer} ${b.manifest.device.model} ${b.manifest.created.slice(0, 16).replace('T', ' ').replace(':', '-')}`)}.mtlib`;

function recognisedText(d: Device): string {
  switch (d.state) {
    case 'asking':
      return 'Asking which device it is…';
    case 'found':
      return `${d.profile!.manufacturer} ${d.profile!.model}${d.firmware ? `, firmware ${d.firmware}` : ''}`;
    case 'unknown':
      return 'Answered, but no profile can back it up yet';
    case 'silent':
      return 'Not answering: it may not reply to Identity Requests';
    case 'no-input':
      return 'No input with the same name, so its replies cannot be heard';
  }
}

/** "Programs (64 slots)", per item type the profile can read. */
function canBackUp(p: DeviceProfile): string {
  return readableTypes(p)
    .map((t) => {
      const n = (t.banks?.length ?? 1) * t.slots;
      const w = typeWord(t.type, 2);
      return `${w[0]!.toUpperCase()}${w.slice(1)} (${n} slot${n === 1 ? '' : 's'})`;
    })
    .join(', ');
}
