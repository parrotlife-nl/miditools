/**
 * Analyzer application: inputs, transport, the engine worker, the dashboard and the piano roll.
 * MIDI comes in through `Inputs`, goes to the worker in batches, and comes back as snapshots (≤10×/s) that drive the
 * cards; the roll keeps its own note list from the raw events and redraws on animation frames.
 */
import { clearNamespace, measureTimestampResolution } from '@miditools/core';
import {
  clockLostNotice,
  h,
  ICON,
  mountAppShell,
  mountShelf,
  noMidiDevicesCard,
  noticeBar,
  nothingComingInNotice,
  refusedNotice,
  registerKeys,
  stateCard,
  unpluggedNotice,
  type AppShell,
  type KeyDef,
  type Keys,
  type Notice,
  type ShelfView,
  type StateButton,
  type StateCard,
} from '@miditools/ui';
import { emptySnapshot, fileToInputs, type EngineInput, type EngineOptions, type FromWorker, type Snapshot, type WindowSize } from '../engine';
import { DEMO, Inputs } from '../midi/inputs';
import { createAnalysis, type Analysis } from './analysis';
import type { CardEnv } from './cards/card';
import { Dashboard } from './dashboard';
import { ExportMenu } from './export';
import { Library } from './library';
import { Popover } from './popover';
import { defaultLayout } from './layout';
import { Settings } from './settings';
import { sameLink, type Link } from './link';
import { markerLabel, Markers, NOTE_MAX, type Marker } from './markers';
import { persistDashboard, type DashboardSaver } from './store';
import { drawAnalyzerRoll, type RollNote } from './roll';
import { hasNotes, idleText, noNotesNotice, startCard } from './states';
import { SessionAutosave } from '../project/autosave';
import { parseSession, sessionText, type SessionState } from '../project/session';

type Transport = 'idle' | 'recording' | 'playing';

interface OpenFile {
  name: string;
  /** The file as the stream a sequencer playing it would send, on its own timeline (first tick at 0 ms). */
  events: EngineInput[];
}

const WINDOWS: [WindowSize, string, string][] = [
  ['4', '4 bars', 'Analyse the last 4 bars'],
  ['16', '16 bars', 'Analyse the last 16 bars'],
  ['all', 'Take', 'Analyse the whole take'],
];

/** No message for this long while recording: "nothing coming in". */
const SILENCE_MS = 3000;
/** No clock pulse for this long from a port that was sending clock: "clock lost" (24 ppq at 30 BPM is 83 ms). */
const CLOCK_LOST_MS = 600;
/** The roll only ever draws recent notes; older ones are off screen anyway. */
const ROLL_NOTES = 4000;
/** Largest project file opened; a dense 60-minute take is a few tens of MB as JSON. */
const PROJECT_MAX_BYTES = 100e6;

export class App {
  inputs = new Inputs();
  analysis: Analysis = createAnalysis();
  transport: Transport = 'idle';
  snap: Snapshot = emptySnapshot();
  options: EngineOptions = { window: '16', clockPort: null, precisionFloorMs: 0.1, harmonyOff: [], nominalBpm: null };
  floorMs = 0.1;
  dashboard = new Dashboard();
  private saver: DashboardSaver | null = null;
  library = new Library(this.dashboard);
  settings = new Settings(() => this.storageCleared());
  /** Why the stored dashboard was not loaded (another storage version, unreadable, no storage). */
  private layoutNotice: string | null = null;
  markers = new Markers();
  exportMenu = new ExportMenu({
    events: () => this.session,
    snapshot: () => this.snap,
    markers: () => this.markers.list,
    name: () => (this.source === 'file' && this.file ? this.file.name : 'Live take'),
    portName: (p) => this.portName(p),
    options: () => this.options,
    dashboard: () => this.dashboard.el,
    say: (text, err) => this.flash(text, err),
    project: () => sessionText(this.sessionState()),
  });
  /** The last session, kept in browser storage so it can be reopened after a reload. */
  autosave = new SessionAutosave(undefined, () => this.flash('The take could not be kept in this browser; download it as a project to keep it.', true));
  /** Port names a reopened session brought along, for ports not plugged in now. */
  private savedPorts = new Map<string, string>();
  private reopen = h('button', { class: 'btn small', type: 'button', hidden: true }, 'Reopen last take') as HTMLButtonElement;
  /** Open: a file from disk, or a MIDI file from the shared shelf (Core spec §4.7), through the same path. */
  openMenu = new Popover('open-panel', 'Open…', 'Open a Standard MIDI File (.mid) or an Analyzer project (.mtproj) from disk or from the shelf to analyse it', () => this.openShelf());
  private shelf: ShelfView | null = null;
  /** The marker whose stored analysis the dashboard and roll show; null = live (or the stopped session's result). */
  viewing: Marker | null = null;
  /** The marker the note field below the Marker button is for. */
  private noteFor: number | null = null;
  /** What a hovered or focused card points at in the roll. */
  private link: Link | null = null;
  file: OpenFile | null = null;
  /** What the shown session is: a live take, a file (opened or replayed), or nothing yet. */
  source: 'live' | 'file' | null = null;
  /** Every message of the current session, for the whole-session result when it stops. */
  private session: EngineInput[] = [];
  private pending: EngineInput[] = [];
  private notes: RollNote[] = [];
  private open = new Map<string, RollNote>();
  private voices: { voice: string; port: string; channel: number; drums: boolean }[] = [];
  private highlight = new Set<number>();
  private lastMessage = 0;
  private startedAt = 0;
  private lastClock = new Map<string, number>();
  private clockStopped = new Set<string>();
  private playback: { events: EngineInput[]; next: number } | null = null;
  /** Time the roll shows when nothing runs (end of the session). */
  private frozenNow = 0;
  private rollDirty = true;
  private rollHeight = 220;

  /** The frame: tool bar, the dashboard and the roll (main), the card library (right), status bar. */
  shell!: AppShell;
  /** The Analyzer's keys (ui-conventions §5): run, titles, status-bar hints and the `?` overlay; tests read `keys.test`. */
  keys!: Keys;
  /** Record, play and stop: Space on one of them stays play / stop (§5.4). */
  private transportGroup = h('div', { class: 'tgroup', role: 'group', 'aria-label': 'Transport' });

  el = {
    dash: h('div', { id: 'dash-scroll' }),
    handle: h('div', { id: 'roll-handle', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': 'Piano roll height', title: 'Drag (or use ↑/↓) to change the piano roll height' }),
    rollWrap: h('section', { id: 'rollwrap', 'aria-label': 'Piano roll' }),
    roll: h('canvas', { id: 'roll', role: 'img', 'aria-label': 'Piano roll: one lane per voice, chord names above the bars' }) as HTMLCanvasElement,
    file: h('input', { type: 'file', accept: '.mid,.midi,.mtproj', class: 'sr-only', id: 'file-in', tabindex: '-1', 'aria-label': 'Open a MIDI file or an Analyzer project' }) as HTMLInputElement,
  };

  private bar = {
    rec: h('button', { class: 'btn tbtn rec', 'aria-pressed': 'false', 'aria-label': 'Record', html: ICON.rec }),
    play: h('button', { class: 'btn tbtn', 'aria-pressed': 'false', 'aria-label': 'Play', html: ICON.play }),
    stop: h('button', { class: 'btn tbtn', 'aria-label': 'Stop', html: ICON.stop }),
    pos: h('span', { class: 'pos num', 'aria-label': 'Position (bar:beat)', title: 'Position (bar:beat)' }, '–:–'),
    meter: h('span', { class: 'lbl num', 'aria-label': 'Meter' }, ''),
    clock: h('span', { class: 'clock', title: 'MIDI clock status' }),
    clockPick: h('select', { 'aria-label': 'Clock source', title: 'Several inputs send MIDI clock: pick the one that drives timing' }) as HTMLSelectElement,
    inputs: h('details', { class: 'inputs' }) as HTMLDetailsElement,
    inputsSummary: h('summary', { class: 'btn', title: 'Pick one or more MIDI inputs' }),
    inputsList: h('div', { class: 'inputs-panel', role: 'group', 'aria-label': 'MIDI inputs' }),
    chips: h('span', { class: 'chips' }),
    windows: [] as HTMLButtonElement[],
    marker: h('button', { class: 'btn', 'aria-label': 'Drop marker' }),
    note: h('input', { type: 'text', class: 'marker-note', maxlength: String(NOTE_MAX), hidden: true }) as HTMLInputElement,
    floor: h('span', { class: 'floor', title: 'Precision floor: the smallest time step this browser’s timestamps can show. Timing verdicts finer than this read “can’t tell”.' }),
  };

  init(root: HTMLElement) {
    const { handle, rollWrap, roll, file } = this.el;
    this.shell = mountAppShell(root, {
      tool: 'analyzer',
      main: { name: 'Dashboard' },
      toolbar: true,
      right: { title: 'Card library', id: 'library' },
      help: () => this.keys.toggleOverlay(),
    });
    this.keys = registerKeys({ tool: 'analyzer', shell: this.shell, transport: this.transportGroup, keys: this.keyDefs() });
    rollWrap.append(roll);
    this.el.dash.append(this.dashboard.el);
    this.shell.main.append(this.el.dash, handle, rollWrap, this.dashboard.live, file);
    this.shell.right!.append(this.library.el);
    // The last card was removed from the keyboard: focus goes to the library, which must be in view to take it.
    this.dashboard.focusLibrary = () => {
      this.shell.reveal('right');
      this.library.focus();
    };
    this.buildBar();
    this.setRollHeight(this.rollHeight);

    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (f) void this.openFile(f);
      file.value = '';
    });
    this.inputs.onMessage = (port, t, bytes) => this.onMidi(port, t, bytes);
    this.inputs.onChange = () => this.renderBar();
    this.analysis.onMessage = (m) => this.onAnalysis(m);
    this.setupHandle();
    window.addEventListener('resize', () => (this.rollDirty = true));

    // Precision floor (Core spec §4.3): a short timestamp-resolution test, shown in the status bar's facts.
    try {
      this.floorMs = measureTimestampResolution({ budgetMs: 60 }).floorMs;
    } catch {
      this.floorMs = 1;
    }
    this.bar.floor.textContent = `Floor ${this.floorMs < 0.095 ? this.floorMs.toFixed(3) : this.floorMs.toFixed(2)} ms`;
    this.shell.setFacts([this.bar.floor]);
    this.setOptions({ precisionFloorMs: this.floorMs });

    setInterval(() => this.pump(), 20);
    setInterval(() => this.renderBar(), 250);
    const frame = () => {
      if (this.rollDirty || this.transport !== 'idle') this.drawRoll();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    this.renderSnapshot();
    this.renderBar();
    this.renderStatus();
    void this.autoConnect();
    void this.restoreDashboard();
  }

  /** Restore the stored layout and save every change from then on (changes made while it loads are kept). */
  private async restoreDashboard() {
    let warned = false;
    // `data-dashboard-saved` says whether every change is written (tests reload only once it is).
    const mark = (busy: boolean) => {
      document.documentElement.dataset.dashboardSaved = busy ? 'no' : 'yes';
      if (!busy) this.settings.saved();
    };
    const { notice, saver } = await persistDashboard(
      this.dashboard,
      undefined,
      () => {
        if (warned) return;
        warned = true;
        this.flash('The dashboard could not be saved in this browser; changes last until you close the page.', true);
      },
      mark,
    );
    if (!document.documentElement.dataset.dashboardSaved) mark(false);
    this.saver = saver;
    window.addEventListener('pagehide', () => saver.flushNow());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saver.flushNow();
    });
    this.layoutNotice = notice ?? null;
    this.renderBar();
  }

  /**
   * The Analyzer's stored data was deleted: show the default layout and no saved layouts, as the next load would.
   * Without this the next change would write the old saved layouts back. Restore does not save, so storage stays empty.
   */
  private async storageCleared() {
    this.dashboard.restore({ layout: defaultLayout(), saved: [] });
    this.reopen.hidden = true;
    this.layoutNotice = null;
    this.renderBar();
    // A queued write (dashboard or kept session) may have started after the delete and would bring the old data back:
    // drop what is still queued, let the writes in flight finish, then delete once more so storage ends up empty.
    await this.autosave.cleared();
    if (this.saver) await this.saver.discard();
    await clearNamespace('analyzer');
    this.settings.saved();
  }

  /** Connect straight away when MIDI was allowed before, so no prompt appears on load. */
  private async autoConnect() {
    await this.inputs.requestIfGranted();
    this.renderBar();
  }

  // ------------------------------------------------------------------ tool bar

  private buildBar() {
    const b = this.bar;
    b.rec.addEventListener('click', () => this.toggleRecord());
    b.play.addEventListener('click', () => this.play());
    b.stop.addEventListener('click', () => this.stop());
    b.marker.addEventListener('click', () => this.dropMarker());
    // The note field is optional and never takes focus by itself, so Space and R keep working while it waits; typed
    // in, it keeps every single key (registerKeys leaves text fields alone).
    b.note.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.saveNote();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeNote();
      }
    });
    b.clockPick.addEventListener('change', () => this.setOptions({ clockPort: b.clockPick.value || null }));
    b.inputs.append(b.inputsSummary, b.inputsList);
    b.windows = WINDOWS.map(([w, label, title]) => {
      const btn = h('button', { type: 'button', title, 'aria-pressed': String(this.options.window === w) }, label);
      btn.addEventListener('click', () => this.setWindow(w));
      return btn;
    });
    const pick = h('button', { class: 'btn small', type: 'button' }, 'Choose a MIDI file or project…');
    this.reopen.addEventListener('click', () => {
      this.openMenu.setOpen(false);
      this.openMenu.button.focus();
      void this.reopenLast();
    });
    pick.addEventListener('click', () => {
      this.openMenu.setOpen(false);
      this.el.file.click();
    });
    this.openMenu.panel.classList.add('open-panel');
    this.openMenu.panel.append(pick, this.reopen, h('h2', { class: 'pop-title' }, 'From the shelf'), h('div', { class: 'open-shelf' }));
    this.transportGroup.append(b.rec, b.play, b.stop);
    this.shell.toolbar!.append(
      this.transportGroup,
      b.pos,
      b.meter,
      h('span', { class: 'sep' }),
      h('div', { class: 'tgroup' }, b.inputs, b.chips),
      h('span', { class: 'sep' }),
      h('div', { class: 'tgroup' }, b.clock, b.clockPick),
      h('span', { class: 'sep' }),
      h('div', { class: 'segs' }, h('span', { class: 'lbl' }, 'Window'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Analysis window' }, ...b.windows)),
      h('span', { class: 'sep' }),
      this.openMenu.el,
      this.exportMenu.pop.el,
      b.marker,
      b.note,
      h('span', { class: 'spacer' }),
      this.settings.wrap(),
    );
    // Titles and aria-keyshortcuts from the key map (ui-conventions §5.3), once the controls are in the page.
    this.keys.link('record', b.rec, 'Record: listen live and keep the take');
    this.keys.link('play', b.play, 'Play the opened MIDI file through the analysis');
    this.keys.link('play', b.stop, 'Stop');
    this.keys.link('marker', b.marker, 'Drop a marker at the current bar');
    // One drop-down panel at a time: they open in the same place under the bar and would cover each other.
    const panels = [this.exportMenu.pop, this.openMenu, this.settings];
    for (const p of panels) p.button.addEventListener('click', () => p.open && panels.forEach((o) => o !== p && o.open && o.setOpen(false)));
  }

  private lastInputsSig = '';

  renderBar() {
    const b = this.bar;
    const s = this.snap;
    const running = this.transport !== 'idle';
    b.rec.setAttribute('aria-pressed', String(this.transport === 'recording'));
    b.play.disabled = !this.file || this.transport === 'recording';
    b.play.setAttribute('aria-pressed', String(this.transport === 'playing'));
    b.stop.disabled = !running;
    this.exportMenu.update();
    b.pos.textContent = s.position ? `${s.position.bar}:${s.position.beat}` : '–:–';
    const m = s.meter;
    b.meter.textContent = m ? `${m.count}/${m.unit}` : '';
    b.meter.title = m ? `Meter from the notes${m.grouping ? `, grouped ${m.grouping.join('+')}` : ''}; confidence ${Math.round(m.confidence * 100)} %` : 'Meter';

    // Inputs: the list is rebuilt only when it changes, so a focused checkbox keeps focus.
    const ports = this.inputs.ports();
    const st = this.inputs.status;
    const sig = JSON.stringify([st, ports.map((p) => [p.id, p.selected, p.connected])]);
    if (sig !== this.lastInputsSig) {
      this.lastInputsSig = sig;
      const list = b.inputsList;
      // The rebuild replaces the focused control (a ticked checkbox, Use MIDI devices → Ask again); keyboard users keep
      // their place: the same checkbox by id, or the list's new button.
      const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
      list.replaceChildren();
      for (const p of ports) {
        const id = `in-${p.id.replace(/[^\w-]/g, '_')}`;
        const cb = h('input', { type: 'checkbox', id, checked: p.selected }) as HTMLInputElement;
        cb.addEventListener('change', () => void this.inputs.setSelected(p.id, cb.checked).then(() => this.renderBar()));
        list.append(h('div', { class: 'inrow' }, cb, h('label', { for: id }, p.name), p.connected ? '' : h('span', { class: 'warnword' }, 'unplugged')));
      }
      // Only this button asks for MIDI permission: opening the list or ticking the demo never does (ui-conventions §3.2).
      const ask = (label: string) => {
        // aria-disabled, not disabled, so the button can keep focus while asking; a second request then does nothing.
        const btn = h('button', { class: 'btn small', type: 'button', 'aria-disabled': st === 'requesting' ? 'true' : null }, st === 'requesting' ? 'Asking…' : label);
        btn.addEventListener('click', () => void this.inputs.request().then(() => this.renderBar()));
        return btn;
      };
      if (st === 'idle' || st === 'requesting')
        list.append(
          h('p', { class: 'lbl' }, h('strong', {}, 'Connect your devices')),
          h('p', { class: 'lbl' }, 'The browser asks once before this page may use MIDI devices.'),
          h('p', { class: 'lbl' }, 'Firefox asks you to add a site-permission add-on for MIDI.'),
          ask('Use MIDI devices'),
        );
      else if (st === 'unsupported') list.append(h('p', { class: 'lbl' }, 'This browser has no Web MIDI; only the demo sequencer is offered.'));
      else if (st === 'denied')
        list.append(h('p', { class: 'lbl' }, h('strong', { class: 'warnword' }, 'MIDI access was refused')), h('p', { class: 'lbl' }, this.refused().text), ask('Ask again'));
      if (focused) ((focused.id && list.querySelector<HTMLElement>(`#${CSS.escape(focused.id)}`)) || list.querySelector<HTMLElement>('button') || list.querySelector<HTMLElement>('input') || b.inputsSummary).focus();
    }
    const selected = ports.filter((p) => p.selected);
    b.inputsSummary.textContent = selected.length ? `Inputs (${selected.length})` : 'Inputs';
    const now = performance.now();
    const chipSig = selected.map((p) => `${p.id}|${p.connected}|${now - p.lastMessage < 300}`).join(',');
    if (b.chips.dataset.sig !== chipSig) {
      b.chips.dataset.sig = chipSig;
      b.chips.replaceChildren(
        ...selected.map((p) => {
          const active = now - p.lastMessage < 300;
          const state = !p.connected ? 'unplugged' : active ? 'receiving' : 'connected';
          return h('span', { class: `chip ${p.connected ? '' : 'gone'}`, title: `${p.name}: ${state}` }, h('span', { class: `led ${active ? 'on' : ''}`, 'aria-hidden': 'true' }), this.portName(p.id), p.connected ? '' : h('span', { class: 'warnword' }, ' unplugged'));
        }),
      );
    }

    // Clock status and source.
    // A file brings its own clock port; the live inputs' clock only counts for live sessions.
    const clockPorts = this.source === 'file' ? [...s.clock.ports] : [...new Set([...s.clock.ports, ...this.lastClock.keys()])];
    const chosen = this.options.clockPort && clockPorts.includes(this.options.clockPort) ? this.options.clockPort : null;
    const source = chosen ?? s.clock.port ?? clockPorts[0] ?? null;
    const lost = this.clockLost(source);
    let clockText = 'No clock';
    let clockCls = 'clock';
    if (source && lost) {
      clockText = `Clock lost (${this.portName(source)})`;
      clockCls += ' lost';
    } else if (source && this.clockStopped.has(source)) clockText = `Clock stopped (${this.portName(source)})`;
    else if (source && (s.clock.port === source || (this.source !== 'file' && this.lastClock.has(source)))) {
      clockText = `Clock · ${this.portName(source)}`;
      clockCls += ' ok';
    } else if (running) clockText = 'No clock · tempo estimated';
    b.clock.textContent = clockText;
    b.clock.className = clockCls;
    const pickSig = clockPorts.join('|') + '#' + (this.options.clockPort ?? '');
    if (b.clockPick.dataset.sig !== pickSig) {
      b.clockPick.dataset.sig = pickSig;
      b.clockPick.replaceChildren(
        h('option', { value: '' }, 'First port with clock'),
        ...clockPorts.map((p) => h('option', { value: p }, this.portName(p))),
      );
      b.clockPick.value = this.options.clockPort ?? '';
    }
    b.clockPick.hidden = clockPorts.length < 2;

    b.windows.forEach((btn, i) => btn.setAttribute('aria-pressed', String(WINDOWS[i][0] === this.options.window)));
    const markerText = `Marker${this.markers.list.length ? ` · ${this.markers.list.length}` : ''}`;
    if (b.marker.textContent !== markerText) b.marker.textContent = markerText;
    b.marker.disabled = !s.position;
    this.renderNotice();
    this.renderStatus();
  }

  /** An opened file that holds MIDI but no notes (only tempo, CC or SysEx): say so instead of "nothing playing". */
  private fileWithoutNotes(): boolean {
    return this.source === 'file' && !!this.file && !hasNotes(this.file.events);
  }

  private clockLost(source: string | null): boolean {
    if (!source || this.transport !== 'recording' || this.clockStopped.has(source)) return false;
    const last = this.lastClock.get(source);
    return last !== undefined && performance.now() - last > CLOCK_LOST_MS;
  }

  // ------------------------------------------------------------------ designed states

  /** The start card in the dashboard's place while nothing was played or opened (ui-conventions §3.8). */
  readonly startCard: StateCard = stateCard(startCard(this.startButtons()));
  /** When each showing state began: the newest one is the notice (ui-conventions §3.7, one notice at a time). */
  private noticeSince = new Map<string, number>();
  private noticeSeq = 0;
  /** States whose notice the user dismissed: it stays away until the state ends, whatever shows meanwhile. */
  private dismissedNotices = new Set<string>();

  private startButtons(): StateButton[] {
    return [
      { label: 'Try the demo sequencer', onClick: () => void this.tryDemo() },
      { label: 'Open a MIDI file…', onClick: () => this.el.file.click() },
    ];
  }

  /** The shared refusal (ui-conventions §3.2): the notice and, until the MIDI popover, the Inputs list. */
  private refused(): Notice {
    return refusedNotice({ error: this.inputs.error, request: () => this.inputs.request().then((s) => (this.renderBar(), s)) });
  }

  /** The states the work goes on through, in the order they win when they begin together (last wins). */
  private activeNotices(): Notice[] {
    const st = this.inputs.status;
    const now = performance.now();
    const out: Notice[] = [];
    if (this.layoutNotice)
      out.push({
        id: 'layout',
        kind: 'problem',
        state: 'Saved dashboard not loaded.',
        text: this.layoutNotice,
        onDismiss: () => {
          this.layoutNotice = null;
          this.renderNotice();
        },
      });
    // The Inputs list says it too; the notice keeps the refusal in view once the list is closed.
    if (st === 'denied') out.push(this.refused());
    if (this.fileWithoutNotes()) out.push(noNotesNotice(this.file!.name));
    const v = this.viewing;
    if (v)
      out.push({
        id: 'marker',
        kind: 'info',
        state: `${markerLabel(v)}.`,
        text: `${v.note ? `“${v.note}”. ` : ''}The dashboard shows the analysis as it was at this marker.`,
        actions: [{ label: 'Back to live', onClick: () => this.closeMarker() }],
      });
    // One state per port: a second unplugged input is news of its own.
    for (const gone of this.inputs.unplugged())
      out.push({ ...unpluggedNotice(gone.name, 'The other inputs keep running; it rejoins when you plug it back in.'), id: `unplugged:${gone.name}` });
    if (this.transport === 'recording' && now - Math.max(this.lastMessage, this.startedAt) > SILENCE_MS) out.push(nothingComingInNotice());
    const source = this.snap.clock.port ?? [...this.lastClock.keys()][0] ?? null;
    if (this.clockLost(source)) {
      const name = this.inputs.ports().find((p) => p.id === source)?.name ?? this.portName(source!);
      out.push(clockLostNotice(name, 'Tempo is estimated from the notes until it comes back.'));
    }
    return out;
  }

  private renderNotice() {
    const bar = noticeBar(this.shell.notice);
    const active = this.activeNotices().map((n) => ({
      ...n,
      onDismiss: () => {
        this.dismissedNotices.add(n.id);
        n.onDismiss?.();
        this.renderNotice();
      },
    }));
    for (const id of [...this.noticeSince.keys()]) {
      if (active.some((n) => n.id === id)) continue;
      this.noticeSince.delete(id);
      this.dismissedNotices.delete(id);
      // The state ended: its notice goes, and a later return of it is news again even if it was dismissed.
      bar.clear(id);
      if (id === 'clock-lost' && this.transport === 'recording') this.flash('Clock back.');
    }
    for (const n of active) if (!this.noticeSince.has(n.id)) this.noticeSince.set(n.id, ++this.noticeSeq);
    // The newest state the user has not dismissed; dismissing it shows the one before, if that still holds.
    const newest = active
      .filter((n) => !this.dismissedNotices.has(n.id))
      .reduce<Notice | null>((a, n) => (!a || this.noticeSince.get(n.id)! > this.noticeSince.get(a.id)! ? n : a), null);
    if (newest) bar.show(newest);
    this.renderStartCard();
  }

  private renderStartCard() {
    const show = this.transport === 'idle' && !this.source;
    const card = this.startCard;
    if (!show) return card.el.remove();
    const st = this.inputs.status;
    const buttons = this.startButtons();
    // Granted with no device: the shared no-devices card (ui-conventions §3.7), one card at a time.
    card.update(st === 'ready' && this.inputs.devices().length === 0 ? { ...noMidiDevicesCard(buttons), id: 'start-card' } : startCard(buttons));
    if (!card.card.contains(this.ownDevice)) card.card.append(this.ownDevice);
    if (card.el.parentElement !== this.el.dash) this.el.dash.prepend(card.el);
  }

  /** The start card's third way in (ui-conventions §3.8): opens the Inputs list, where the devices are picked. */
  private ownDevice = (() => {
    const b = h('button', { type: 'button', class: 'start-link' }, 'Use your own device');
    b.addEventListener('click', () => {
      this.bar.inputs.open = true;
      this.bar.inputsList.querySelector<HTMLElement>('button, input')?.focus();
    });
    return b;
  })();

  private async tryDemo() {
    await this.inputs.setSelected(DEMO, true);
    this.record();
  }

  // ------------------------------------------------------------------ engine

  private setOptions(o: Partial<EngineOptions>) {
    this.options = { ...this.options, ...o };
    this.analysis.send({ type: 'options', options: o });
    this.renderBar();
  }

  private setWindow(w: WindowSize) {
    this.setOptions({ window: w });
    if (this.transport === 'idle') this.analyzeSession();
  }

  /** Whole-session ("instant") result of the stopped session, with the current options. */
  private analyzeSession() {
    if (!this.session.length) return;
    this.analysis.send({ type: 'analyze-file', events: this.session, options: { ...this.options } });
  }

  private onAnalysis(m: FromWorker) {
    // Live snapshots drive the view only while something runs; a stopped session shows its whole-session result.
    if (m.type === 'snapshot' && this.transport === 'idle') return;
    if (m.type === 'file-result' && this.transport !== 'idle') return;
    this.snap = m.snapshot;
    if (m.type === 'file-result') this.frozenNow = this.session.length ? this.session[this.session.length - 1].t : m.snapshot.t;
    this.renderSnapshot();
    this.renderBar();
    this.rollDirty = true;
  }

  private cardEnv(): CardEnv {
    return {
      portName: (p) => this.portName(p),
      voiceName: (v) => this.voiceName(v),
      highlight: this.highlight,
      setHighlight: (pcs) => {
        this.highlight = new Set(pcs);
        this.renderSnapshot();
        this.rollDirty = true;
      },
      live: this.transport !== 'idle' && !this.viewing,
      idle: idleText(this.source === 'file' ? this.file : null),
      setLink: (link) => {
        if (sameLink(link, this.link)) return;
        this.link = link;
        this.rollDirty = true;
      },
      markers: this.markers.list,
      viewing: this.viewing?.id ?? null,
      openMarker: (id) => this.openMarker(id),
      nominalBpm: this.options.nominalBpm,
      setNominalBpm: (bpm) => {
        if (bpm === this.options.nominalBpm) return;
        this.setOptions({ nominalBpm: bpm });
        // A stopped session shows its whole-session result, which must be recomputed against the new tempo.
        if (this.transport === 'idle') this.analyzeSession();
      },
    };
  }

  private renderSnapshot() {
    this.dashboard.update(this.viewing?.snapshot ?? this.snap, this.cardEnv());
    this.dashboard.el.classList.toggle('past', !!this.viewing);
  }

  portName(port: string): string {
    if (port === DEMO) return 'Demo';
    if (port === 'file') return this.file?.name.replace(/\.(midi?|mtproj)$/i, '') || 'File';
    return this.savedPorts.get(port) ?? port;
  }

  voiceName(voice: string): string {
    const i = voice.lastIndexOf(':');
    return i < 0 ? voice : `${this.portName(voice.slice(0, i))} · ch ${voice.slice(i + 1)}`;
  }

  // ------------------------------------------------------------------ MIDI in

  private onMidi(port: string, t: number, bytes: number[]) {
    const s = bytes[0];
    if (s === 0xf8) {
      this.lastClock.set(port, performance.now());
      this.clockStopped.delete(port);
    } else if (s === 0xfc) this.clockStopped.add(port);
    else if (s === 0xfa || s === 0xfb) this.clockStopped.delete(port);
    if (this.transport !== 'recording') return;
    this.lastMessage = performance.now();
    this.take({ port, t, bytes });
  }

  /** One message into the session: the engine batch, the session log and the roll's note list. */
  private take(ev: EngineInput) {
    this.pending.push(ev);
    this.session.push(ev);
    this.noteEvent(ev);
  }

  private noteEvent(ev: EngineInput) {
    const [s, p, v] = ev.bytes;
    const type = s & 0xf0;
    if (type !== 0x90 && type !== 0x80) return;
    const ch = (s & 0x0f) + 1;
    const voice = `${ev.port}:${ch}`;
    if (!this.voices.some((x) => x.voice === voice)) {
      this.voices.push({ voice, port: ev.port, channel: ch, drums: ch === 10 });
      this.voices.sort((a, b) => (a.port === b.port ? a.channel - b.channel : a.port < b.port ? -1 : 1));
    }
    const key = `${voice}/${p}`;
    const prev = this.open.get(key);
    if (prev) {
      prev.end = ev.t;
      this.open.delete(key);
    }
    if (type === 0x90 && v > 0) {
      const n: RollNote = { voice, pitch: p, vel: v, start: ev.t, end: null };
      this.notes.push(n);
      this.open.set(key, n);
    }
    this.rollDirty = true;
  }

  /** Every 20 ms: replay the file's due events and send the batch to the worker. */
  private pump() {
    const pb = this.playback;
    if (pb && this.transport === 'playing') {
      const now = performance.now();
      while (pb.next < pb.events.length && pb.events[pb.next].t <= now) this.take(pb.events[pb.next++]);
      if (pb.next >= pb.events.length) this.finish();
    }
    if (this.pending.length) {
      this.analysis.send({ type: 'input', events: this.pending });
      this.pending = [];
    }
  }

  // ------------------------------------------------------------------ transport

  private clearSession() {
    this.analysis.send({ type: 'reset' });
    this.analysis.send({ type: 'options', options: { ...this.options } });
    this.session = [];
    this.pending = [];
    this.notes = [];
    this.open.clear();
    this.voices = [];
    this.markers.clear();
    this.viewing = null;
    this.link = null;
    this.closeNote();
    this.highlight.clear();
    this.snap = emptySnapshot(performance.now(), this.options.window);
    this.rollDirty = true;
  }

  toggleRecord() {
    if (this.transport === 'recording') this.stop();
    else this.record();
  }

  record() {
    if (this.transport === 'playing') this.stop();
    if (!this.inputs.selectedIds.length) {
      this.bar.inputs.open = true;
      this.flash('Pick an input first: open Inputs and tick one (the demo sequencer needs no hardware).', true);
      return;
    }
    this.clearSession();
    this.source = 'live';
    this.transport = 'recording';
    this.startedAt = performance.now();
    this.lastMessage = 0;
    // The demo starts again from bar 1 (it sends Start), so the take lines up with its pattern.
    if (this.inputs.isSelected(DEMO)) this.inputs.restartDemo();
    this.flash('Listening. Press R or Stop to end the take.');
    this.renderSnapshot();
    this.renderBar();
  }

  play() {
    if (!this.file || this.transport === 'recording') return;
    if (this.transport === 'playing') return this.stop();
    const evs = this.file.events;
    if (!evs.length) return;
    this.clearSession();
    this.source = 'file';
    // Shift the file's timeline onto performance.now() so the engine sees it as live MIDI at playback speed.
    const offset = performance.now() + 100 - evs[0].t;
    this.playback = { events: evs.map((e) => ({ port: e.port, t: e.t + offset, bytes: e.bytes })), next: 0 };
    this.transport = 'playing';
    this.startedAt = performance.now();
    this.flash(`Playing ${this.file.name} through the analysis.`);
    this.renderSnapshot();
    this.renderBar();
  }

  /** Home: play the opened file again from its first event. Only while it plays: Play always starts at the start. */
  toStart() {
    if (this.transport !== 'playing' || !this.file) return;
    this.transport = 'idle';
    this.playback = null;
    this.play();
    this.flash(`Back to the start of ${this.file.name}.`);
  }

  /** End of the file reached. */
  private finish() {
    this.playback = null;
    this.transport = 'idle';
    this.flash(`Played ${this.file?.name ?? 'the file'} to the end. Showing the whole-take result.`);
    this.afterStop();
    this.keepSession();
  }

  stop() {
    if (this.transport === 'idle') return;
    const was = this.transport;
    this.transport = 'idle';
    this.playback = null;
    this.pump();
    for (const n of this.open.values()) n.end = performance.now();
    this.open.clear();
    this.flash(was === 'recording' ? `Stopped. ${this.session.length} messages kept; showing the whole-take result.` : 'Stopped.');
    this.afterStop();
    this.keepSession();
  }

  private afterStop() {
    this.frozenNow = this.session.length ? this.session[this.session.length - 1].t : performance.now();
    this.analyzeSession();
    this.renderSnapshot();
    this.renderBar();
    this.rollDirty = true;
  }

  /** The shelf list is mounted the first time the panel opens, so the page doesn't touch storage until asked. */
  private openShelf() {
    void this.autosave.probe().then((has) => (this.reopen.hidden = !has));
    if (this.shelf) return void this.shelf.refresh();
    this.shelf = mountShelf(this.openMenu.panel.querySelector<HTMLElement>('.open-shelf')!, {
      filter: (e) => /\.(midi?|mtproj)$/i.test(e.name),
      onOpen: (entry, data) => {
        this.openMenu.setOpen(false);
        this.openMenu.button.focus();
        this.openBytes(entry.name, data);
      },
    });
  }

  async openFile(f: File) {
    if (this.tooLarge(f.name, f.size)) return;
    this.openBytes(f.name, new Uint8Array(await f.arrayBuffer()));
  }

  openBytes(name: string, data: Uint8Array) {
    if (/\.mtproj$/i.test(name)) {
      if (this.tooLarge(name, data.length)) return;
      return this.openProject(name, new TextDecoder().decode(data));
    }
    this.stop();
    let events: EngineInput[];
    try {
      events = fileToInputs(data, {
        clock: true,
        port: 'file',
        startMs: 0,
        // A damaged file is still analysed as far as it reads; core's notes say what was left out or repaired.
        onSkipped: (skipped) => this.flash(`Opened ${name} with notes: ${skipped.join(' ')}`),
      });
    } catch (err) {
      this.flash(`Could not read ${name}: ${err instanceof Error ? err.message : String(err)}`, true);
      return;
    }
    if (!events.length) {
      this.flash(`${name} has no MIDI events to analyse.`, true);
      return;
    }
    this.file = { name, events };
    this.clearSession();
    this.source = 'file';
    // A live clock choice means nothing for the file's own clock.
    if (this.options.clockPort) this.setOptions({ clockPort: null });
    for (const e of events) {
      this.session.push(e);
      this.noteEvent(e);
    }
    for (const n of this.open.values()) n.end = events[events.length - 1].t;
    this.open.clear();
    this.flash(`Opened ${name}. Press Play (Space) to hear it through the analysis at playback speed.`);
    this.afterStop();
  }

  // ------------------------------------------------------------------ project file

  /** What the project file and the kept session hold. */
  sessionState(): SessionState {
    const ports = [...new Set(this.session.map((e) => e.port))];
    return {
      source: this.source === 'file' ? 'midifile' : 'live',
      name: this.source === 'file' && this.file ? this.file.name : 'Live take',
      events: this.session,
      ports: ports.map((id) => ({ id, name: this.portName(id) })),
      // The Analyzer has no user-set channel names yet; names come from the ports.
      voices: [],
      options: { window: this.options.window, clockPort: this.options.clockPort, harmonyOff: this.options.harmonyOff, nominalBpm: this.options.nominalBpm },
      layout: this.dashboard.layout,
      markers: this.markers.list,
    };
  }

  /** Keep the session in browser storage; serialised when the write runs, so a burst of changes costs one write. */
  private keepSession() {
    // Never during a take: serialising a long take would stall the input; Stop writes it.
    if (!this.session.length || this.transport === 'recording') return;
    // Taken now, serialised later: by then the app may already show another session (opening one stops this take).
    const s = this.sessionState();
    s.markers = s.markers.map((m) => ({ ...m }));
    this.autosave.save(() => sessionText(s));
  }

  /** A project far beyond an hour's take is refused before it is decoded, so a wrong file cannot exhaust memory. */
  private tooLarge(name: string, bytes: number): boolean {
    if (!/\.mtproj$/i.test(name) || bytes <= PROJECT_MAX_BYTES) return false;
    this.flash(`Could not open ${name}: at ${Math.round(bytes / 1e6)} MB it is larger than any Analyzer project (at most ${PROJECT_MAX_BYTES / 1e6} MB).`, true);
    return true;
  }

  private async reopenLast() {
    let text: string | undefined;
    try {
      text = await this.autosave.load();
    } catch {
      text = undefined;
    }
    if (text === undefined) {
      this.reopen.hidden = true;
      this.flash('No take is kept in this browser.', true);
      return;
    }
    this.openProject('the last take', text, false);
  }

  /** A project file: restore its layout, options, names and markers, then analyse the recording again like an opened file. */
  openProject(name: string, text: string, keep = true) {
    let s: SessionState;
    try {
      s = parseSession(text);
    } catch (err) {
      this.flash(`Could not open ${name}: ${err instanceof Error ? err.message : String(err)}`, true);
      return;
    }
    if (!s.events.length) {
      this.flash(`${name} holds no recording to analyse.`, true);
      return;
    }
    this.stop();
    this.file = s.source === 'midifile' ? { name: s.name, events: s.events } : null;
    this.clearSession();
    this.source = s.source === 'midifile' ? 'file' : 'live';
    this.savedPorts = new Map(s.ports.map((p) => [p.id, p.name]));
    this.setOptions(s.options);
    // A committed change, so the restored layout is also the one the dashboard keeps.
    this.dashboard.restore({ layout: s.layout, saved: this.dashboard.state().saved });
    this.dashboard.onChange(this.dashboard.state());
    for (const e of s.events) {
      this.session.push(e);
      this.noteEvent(e);
    }
    for (const n of this.open.values()) n.end = s.events[s.events.length - 1].t;
    this.open.clear();
    this.markers.restore(s.markers);
    this.flash(`Opened ${name}${s.markers.length ? ` with ${s.markers.length} marker${s.markers.length > 1 ? 's' : ''}` : ''}. Showing the whole-take result.`);
    this.afterStop();
    if (keep) this.keepSession();
  }

  dropMarker() {
    const m = this.markers.drop(this.snap);
    if (!m) return;
    // A note typed for the previous marker but not yet saved is kept, not blanked by the new one.
    if (this.noteFor !== null && this.bar.note.value.trim()) this.markers.setNote(this.noteFor, this.bar.note.value);
    this.noteFor = m.id;
    const note = this.bar.note;
    note.value = '';
    note.placeholder = `Note for marker ${m.id} (Enter saves)`;
    note.setAttribute('aria-label', `Note for ${markerLabel(m)}: Enter saves, Escape skips`);
    note.hidden = false;
    this.flash(`${markerLabel(m)}. Type a note in the field next to the Marker button if you like.`);
    this.keepSession();
    this.renderSnapshot();
    this.renderBar();
  }

  private saveNote() {
    const m = this.noteFor === null ? undefined : this.markers.setNote(this.noteFor, this.bar.note.value);
    this.closeNote();
    if (m?.note) this.flash(`${markerLabel(m)}: “${m.note}”.`);
    if (m) this.keepSession();
    this.renderSnapshot();
    this.renderNotice();
  }

  private closeNote() {
    const note = this.bar.note;
    const had = document.activeElement === note;
    this.noteFor = null;
    note.value = '';
    note.hidden = true;
    if (had) this.bar.marker.focus();
  }

  /** Show the dashboard as it was at a marker, and the roll at its bar. */
  openMarker(id: number) {
    const m = this.markers.get(id);
    if (!m) return;
    this.viewing = m;
    this.link = null;
    this.renderSnapshot();
    this.renderNotice();
    this.rollDirty = true;
    this.flash(`${markerLabel(m)}: showing the analysis as it was.`);
  }

  closeMarker() {
    if (!this.viewing) return;
    this.viewing = null;
    this.renderSnapshot();
    this.renderNotice();
    this.rollDirty = true;
    this.flash(this.transport === 'idle' ? 'Back to the take result.' : 'Back to live.');
  }

  /**
   * Every key of the Analyzer, in the overlay's order. registerKeys owns when a key runs: not while typing in a field
   * (the marker note) or in an open menu or dialog, Space and Enter on a focused control stay the control's (Space on
   * the transport plays or stops), and a held key runs once. `when` lets the press go on to the page when there is
   * nothing to act on, so a focused groove strip or list keeps Home.
   */
  private keyDefs(): KeyDef[] {
    const running = () => this.transport !== 'idle';
    return [
      { id: 'play', shared: 'play', run: () => (running() ? this.stop() : this.play()), hint: () => (running() ? 'stop' : 'play') },
      { id: 'record', shared: 'record', run: () => this.toggleRecord(), hint: () => (this.transport === 'recording' ? 'stop' : 'record') },
      {
        id: 'escape', shared: 'escape', when: () => !!this.viewing || running(),
        run: () => (this.viewing ? this.closeMarker() : this.stop()),
      },
      { id: 'marker', shared: 'marker', run: () => this.dropMarker(), hint: 'marker' },
      { id: 'home', shared: 'home', when: () => this.transport === 'playing', run: () => this.toStart(), hint: 'to start' },
      // The focused card (dashboard.ts) and the roll handle (setupHandle) take these keys themselves before they reach
      // the document; they are registered for the overlay and never run from here.
      { id: 'card-move', shared: 'arrows', label: 'Move the focused card; on the roll handle, resize the roll', when: () => false, run: () => {} },
      {
        id: 'card-resize', key: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'], label: 'Resize the focused card',
        when: () => false, run: () => {},
      },
    ];
  }

  // ------------------------------------------------------------------ roll

  private setRollHeight(px: number) {
    const max = Math.max(120, window.innerHeight - 240);
    this.rollHeight = Math.round(Math.max(80, Math.min(max, px)));
    this.el.rollWrap.style.height = `${this.rollHeight}px`;
    this.el.handle.setAttribute('aria-valuenow', String(this.rollHeight));
    this.el.handle.setAttribute('aria-valuemin', '80');
    this.el.handle.setAttribute('aria-valuemax', String(max));
    this.rollDirty = true;
  }

  private setupHandle() {
    const hd = this.el.handle;
    hd.addEventListener('pointerdown', (e) => {
      hd.setPointerCapture(e.pointerId);
      const y0 = e.clientY;
      const h0 = this.rollHeight;
      const move = (ev: PointerEvent) => this.setRollHeight(h0 + (y0 - ev.clientY));
      const up = () => {
        hd.removeEventListener('pointermove', move);
        hd.removeEventListener('pointerup', up);
      };
      hd.addEventListener('pointermove', move);
      hd.addEventListener('pointerup', up);
    });
    hd.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') this.setRollHeight(this.rollHeight + 24);
      else if (e.key === 'ArrowDown') this.setRollHeight(this.rollHeight - 24);
      else return;
      e.preventDefault();
    });
  }

  private drawRoll() {
    // At a marker the roll stands at the marker's moment, with the grid and chords of its stored analysis.
    const s = this.viewing?.snapshot ?? this.snap;
    // A roll in a hidden tab has no size and draws nothing; it stays dirty until it is shown.
    this.rollDirty = !drawAnalyzerRoll(this.el.roll, {
      notes: this.notes.length > ROLL_NOTES ? this.notes.slice(-ROLL_NOTES) : this.notes,
      lanes: this.voices.map((v) => ({ voice: v.voice, name: this.voiceName(v.voice), drums: v.drums })),
      now: this.viewing ? this.viewing.t : this.transport === 'idle' ? this.frozenNow : performance.now(),
      grid: s.grid,
      chords: s.chords.recent,
      scale: s.key.best?.scale ?? null,
      highlight: this.highlight,
      link: this.link,
    });
  }

  // ------------------------------------------------------------------ status bar

  flash(text: string, err = false) {
    this.shell.say(text, err);
  }

  private statusSig = '';

  /** Context and key hints; renderBar calls this often, so the status bar is only rebuilt when they change. */
  private renderStatus() {
    const context = this.statusContext();
    // The hint words follow the transport, so the transport is part of the signature.
    const keys = this.hintIds();
    const sig = JSON.stringify([context, keys, this.transport]);
    if (sig === this.statusSig) return;
    this.statusSig = sig;
    this.shell.setContext(context);
    this.keys.hints(keys);
  }

  /** What is connected or open (ui-conventions §2.6): the selected inputs, and the opened file. */
  private statusContext(): string[] {
    const names = this.inputs.ports().filter((p) => p.selected).map((p) => p.name);
    const input = names.length ? `${names.length > 1 ? 'Inputs' : 'Input'}: ${names.join(', ')}` : 'Input: no input';
    return this.source === 'file' && this.file ? [input, `File: ${this.file.name}`] : [input];
  }

  /**
   * The 2–4 keys that matter now (ui-conventions §2.6, §5.3); the overlay lists the rest. Idle with no file only R
   * acts, and a lone hint is refused, so that state shows `? keys` alone.
   */
  private hintIds(): string[] {
    switch (this.transport) {
      case 'recording':
        return ['record', 'marker'];
      case 'playing':
        return ['play', 'home', 'marker'];
      case 'idle':
        return this.file ? ['play', 'record'] : [];
    }
  }
}
