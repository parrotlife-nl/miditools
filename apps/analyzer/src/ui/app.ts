/**
 * Analyzer application: inputs, transport, the engine worker, the dashboard and the piano roll.
 * MIDI comes in through `Inputs`, goes to the worker in batches, and comes back as snapshots (≤10×/s) that drive the
 * cards; the roll keeps its own note list from the raw events and redraws on animation frames.
 */
import { clearNamespace, measureTimestampResolution } from '@miditools/core';
import {
  acceptDrop,
  clockLostNotice,
  exportMenu,
  h,
  ICON,
  midiChip,
  mountAppShell,
  mountStorageView,
  noMidiDevicesCard,
  noticeBar,
  nothingComingInNotice,
  openMenu,
  refusedNotice,
  registerKeys,
  settingsPopover,
  stateCard,
  unpluggedNotice,
  type AppShell,
  type DropTarget,
  type ExportMenu,
  type KeyDef,
  type MidiChip,
  type MidiChipSelection,
  type Keys,
  type Notice,
  type OpenFiles,
  type OpenMenu,
  type SettingsPopover,
  type StateButton,
  type StateCard,
  type StateTextLink,
  type StorageView,
} from '@miditools/ui';
import { emptySnapshot, fileToInputs, type EngineInput, type EngineOptions, type FromWorker, type Snapshot, type WindowSize } from '../engine';
import { DEMO, Inputs } from '../midi/inputs';
import { createAnalysis, type Analysis } from './analysis';
import type { CardEnv } from './cards/card';
import { Dashboard } from './dashboard';
import { Exports } from './export';
import { Library } from './library';
import { defaultLayout } from './layout';
import { sameLink, type Link } from './link';
import { markerLabel, Markers, NOTE_MAX, type Marker } from './markers';
import { persistDashboard, type DashboardSaver } from './store';
import { drawAnalyzerRoll, type RollNote } from './roll';
import { DROP_NOTE, hasNotes, idleText, noNotesNotice, startCard } from './states';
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
/** Everything the Analyzer opens, from Open…, the shelf and a drop alike (ui-conventions §3.5). */
const OPEN_TYPES = ['.mid', '.midi', '.mtproj'] as const;
/** The MIDI popover's line under the no-Web-MIDI text: what the Analyzer still does without it (ui-conventions §3.2). */
const WORKS_WITHOUT_MIDI = 'The demo sequencer and MIDI files work here.';

export class App {
  inputs = new Inputs();
  /** The MIDI chip in the app bar: permission and the inputs in use (ui-conventions §3.2). */
  chip!: MidiChip;
  /** Record was pressed with no input: until an input is in use or a file opens, a refusal concerns a take and gets a notice (ui-conventions §3.7). */
  private takeWaitsForMidi = false;
  analysis: Analysis = createAnalysis();
  transport: Transport = 'idle';
  snap: Snapshot = emptySnapshot();
  options: EngineOptions = { window: '16', clockPort: null, precisionFloorMs: 0.1, harmonyOff: [], nominalBpm: null };
  floorMs = 0.1;
  dashboard = new Dashboard();
  private saver: DashboardSaver | null = null;
  library = new Library(this.dashboard);
  /** Why the stored dashboard was not loaded (another storage version, unreadable, no storage). */
  private layoutNotice: string | null = null;
  markers = new Markers();
  /** Export's items and the marker-range options (export.ts). */
  exports = new Exports({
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
  /** Tool-bar group 7 (ui-conventions §2.3): Open…, Export, ⚙. */
  private group7 = h('div', { class: 'tgroup' });
  /** Open… (§3.5): a file from this computer, the shelf, or the kept take. Tests read `openMenu.test`. */
  openMenu!: OpenMenu;
  /** Export (§3.5): the Analyzer's files, then its shelf items. Tests read `exportMenu.test`. */
  exportMenu!: ExportMenu;
  /** ⚙ (`Analyzer settings`): what the Analyzer keeps in this browser. Tests read `gear.test`. */
  gear!: SettingsPopover;
  /** The page-wide drop target (§3.5). Tests read `drop.test`. */
  drop!: DropTarget;
  /** What the Analyzer keeps in this browser, in ⚙; the storage view is mounted on ⚙'s first opening. */
  private stored = h('section', { class: 'settings-stored', 'aria-label': 'Stored data' });
  private storage: StorageView | null = null;
  private exportSig = '';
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
  };

  private bar = {
    rec: h('button', { class: 'btn tbtn rec', 'aria-pressed': 'false', 'aria-label': 'Record', html: ICON.rec }),
    play: h('button', { class: 'btn tbtn', 'aria-pressed': 'false', 'aria-label': 'Play', html: ICON.play }),
    stop: h('button', { class: 'btn tbtn', 'aria-label': 'Stop', html: ICON.stop }),
    pos: h('span', { class: 'pos num', 'aria-label': 'Position (bar:beat)', title: 'Position (bar:beat)' }, '–:–'),
    meter: h('span', { class: 'lbl num', 'aria-label': 'Meter' }, ''),
    clock: h('span', { class: 'clock', title: 'MIDI clock status' }),
    clockPick: h('select', { 'aria-label': 'Clock source', title: 'Several inputs send MIDI clock: pick the one that drives timing' }) as HTMLSelectElement,
    windows: [] as HTMLButtonElement[],
    marker: h('button', { class: 'btn', 'aria-label': 'Drop marker' }),
    note: h('input', { type: 'text', class: 'marker-note', maxlength: String(NOTE_MAX), hidden: true }) as HTMLInputElement,
    floor: h('span', { class: 'floor', title: 'Precision floor: the smallest time step this browser’s timestamps can show. Timing verdicts finer than this read “can’t tell”.' }),
  };

  init(root: HTMLElement) {
    const { handle, rollWrap, roll } = this.el;
    this.shell = mountAppShell(root, {
      tool: 'analyzer',
      main: { name: 'Dashboard' },
      toolbar: true,
      midi: true,
      right: { title: 'Card library', id: 'library' },
      help: () => this.keys.toggleOverlay(),
    });
    this.keys = registerKeys({ tool: 'analyzer', shell: this.shell, transport: this.transportGroup, keys: this.keyDefs() });
    rollWrap.append(roll);
    this.el.dash.append(this.dashboard.el);
    this.shell.main.append(this.el.dash, handle, rollWrap, this.dashboard.live);
    this.shell.right!.append(this.library.el, this.exports.range);
    this.exports.onRangeOpen = () => this.showRange(true);
    this.exports.onRangeClose = () => this.showRange(false);
    // The last card was removed from the keyboard: focus goes to the library, which must be in view to take it.
    this.dashboard.focusLibrary = () => {
      this.shell.reveal('right');
      this.library.focus();
    };
    this.buildBar();
    this.setRollHeight(this.rollHeight);

    this.inputs.onMessage = (port, t, bytes) => this.onMidi(port, t, bytes);
    this.inputs.onChange = () => this.renderBar();
    // Mounting asks the browser silently, so a page granted before connects without a prompt.
    this.chip = midiChip(this.shell.midi!, this.inputs.hub, {
      inputs: 'several',
      worksWithoutMidi: WORKS_WITHOUT_MIDI,
      onChange: (sel) => this.onMidiChange(sel),
    });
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
    void this.restoreDashboard();
  }

  /** Restore the stored layout and save every change from then on (changes made while it loads are kept). */
  private async restoreDashboard() {
    let warned = false;
    // `data-dashboard-saved` says whether every change is written (tests reload only once it is).
    const mark = (busy: boolean) => {
      document.documentElement.dataset.dashboardSaved = busy ? 'no' : 'yes';
      if (!busy) this.storageSaved();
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
    this.layoutNotice = null;
    this.renderBar();
    // A queued write (dashboard or kept session) may have started after the delete and would bring the old data back:
    // drop what is still queued, let the writes in flight finish, then delete once more so storage ends up empty.
    await this.autosave.cleared();
    if (this.saver) await this.saver.discard();
    await clearNamespace('analyzer');
    this.storageSaved();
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
    b.windows = WINDOWS.map(([w, label, title]) => {
      const btn = h('button', { type: 'button', title, 'aria-pressed': String(this.options.window === w) }, label);
      btn.addEventListener('click', () => this.setWindow(w));
      return btn;
    });
    this.transportGroup.append(b.rec, b.play, b.stop);
    this.shell.toolbar!.append(
      this.transportGroup,
      b.pos,
      b.meter,
      h('span', { class: 'sep' }),
      h('div', { class: 'tgroup' }, b.clock, b.clockPick),
      h('span', { class: 'sep' }),
      h('div', { class: 'segs' }, h('span', { class: 'lbl' }, 'Window'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Analysis window' }, ...b.windows)),
      h('span', { class: 'sep' }),
      b.marker,
      b.note,
      h('span', { class: 'spacer' }),
      this.group7,
    );
    this.setupFiles();
    // Titles and aria-keyshortcuts from the key map (ui-conventions §5.3), once the controls are in the page.
    this.keys.link('record', b.rec, 'Record: listen live and keep the take');
    this.keys.link('play', b.play, 'Play the opened MIDI file through the analysis');
    this.keys.link('play', b.stop, 'Stop');
    this.keys.link('marker', b.marker, 'Drop a marker at the current bar');
  }

  /** Group 7 and the drop target: Open…, the shelf and a drop all open through `openFile`. */
  private setupFiles() {
    const say = (text: string, err?: boolean) => this.flash(text, err);
    const files: OpenFiles = { tool: 'analyzer', types: OPEN_TYPES, say, onOpen: (f) => this.openFile(f) };
    this.openMenu = openMenu(this.group7, {
      ...files,
      reopen: () => (this.autosave.stored ? { what: 'take', run: () => this.reopenLast() } : null),
    });
    this.keys.link('open', this.openMenu.button);
    // A click opens it too: after its own handler, learn whether a take is kept and offer it.
    this.openMenu.button.addEventListener('click', () => this.probeReopen());
    this.exportMenu = exportMenu(this.group7, {
      say,
      items: () => this.exports.items(),
      title: 'Save the take, its event log, the analysis bar by bar, the markers or a picture of the dashboard; or put the take on the shelf',
    });
    this.gear = settingsPopover(this.group7, { tool: 'analyzer', say, items: () => [{ kind: 'block', el: this.stored }] });
    // After the popover's own click handler has opened it. Mounted on first opening, so a page that never opens ⚙
    // never reads storage usage.
    this.gear.button.addEventListener('click', () => {
      if (!this.gearOpen()) return;
      if (this.storage) void this.storage.refresh();
      else
        this.storage = mountStorageView(this.stored, {
          ns: 'analyzer',
          onDeleted: () => {
            void this.storageCleared();
            // The view rebuilds without the focused Delete button; keep focus in the popover rather than on the page.
            this.stored.closest<HTMLElement>('[role="dialog"]')?.focus();
          },
        });
    });
    this.drop = acceptDrop(this.shell.main, files);
  }

  /** Open… from the start card or Ctrl+O. */
  showOpen() {
    this.openMenu.open();
    this.probeReopen();
  }

  /** The kept take is learnt from storage on opening, so the page doesn't touch storage until asked. */
  private probeReopen() {
    const had = this.autosave.stored;
    void this.autosave.probe().then((has) => has !== had && this.openMenu.refresh());
  }

  private gearOpen = () => this.gear?.button.getAttribute('aria-expanded') === 'true';

  /** A save finished: the space used changed. Only worth reading while ⚙ shows it. */
  private storageSaved() {
    // Not while the user is inside the view (a Delete confirm would be rebuilt under them); the next opening refreshes.
    if (this.gearOpen() && !this.stored.contains(document.activeElement)) void this.storage?.refresh();
  }

  /** `Put marker range on shelf…`'s options in the right panel, in the card library's place; Back or Esc returns. */
  private showRange(show: boolean) {
    const was = !this.exports.range.hidden;
    // Closing a view that is not showing changes nothing (a take reset closes it whether or not it is open).
    if (!show && !was) return;
    this.exports.range.hidden = !show;
    this.library.el.hidden = show;
    this.shell.setPanelTitle('right', show ? 'Marker range' : 'Card library');
    if (show) this.shell.reveal('right');
    else if (was && this.exports.range.contains(document.activeElement)) this.exportMenu.button.focus();
  }

  private rangeShown = () => !this.exports.range.hidden;

  renderBar() {
    const b = this.bar;
    const s = this.snap;
    const running = this.transport !== 'idle';
    b.rec.setAttribute('aria-pressed', String(this.transport === 'recording'));
    b.play.disabled = !this.file || this.transport === 'recording';
    b.play.setAttribute('aria-pressed', String(this.transport === 'playing'));
    b.stop.disabled = !running;
    // Fewer than two markers left: there is no range to pick, so the view gives the panel back.
    if (this.rangeShown() && this.markers.list.length < 2) this.showRange(false);
    // Rebuilt only when what the items say changed: a rebuild under the pointer would lose a press.
    const sig = this.exports.sig();
    if (sig !== this.exportSig) {
      this.exportSig = sig;
      this.exportMenu?.refresh();
    }
    b.pos.textContent = s.position ? `${s.position.bar}:${s.position.beat}` : '–:–';
    const m = s.meter;
    b.meter.textContent = m ? `${m.count}/${m.unit}` : '';
    b.meter.title = m ? `Meter from the notes${m.grouping ? `, grouped ${m.grouping.join('+')}` : ''}; confidence ${Math.round(m.confidence * 100)} %` : 'Meter';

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
  readonly startCard: StateCard = stateCard(startCard(this.startButtons(), this.ownDevice));
  /** When each showing state began: the newest one is the notice (ui-conventions §3.7, one notice at a time). */
  private noticeSince = new Map<string, number>();
  private noticeSeq = 0;
  /** States whose notice the user dismissed: it stays away until the state ends, whatever shows meanwhile. */
  private dismissedNotices = new Set<string>();

  private startButtons(): StateButton[] {
    return [
      { label: 'Try the demo sequencer', onClick: () => this.tryDemo() },
      // Straight to the file dialog: the shelf and the kept take are Open…'s.
      { label: 'Open a MIDI file…', onClick: () => this.openMenu.pick() },
    ];
  }

  /** The MIDI chip changed: a pick, a permission answer, an unplug or a replug. */
  private onMidiChange(sel: MidiChipSelection) {
    this.inputs.use(sel.inputs);
    if (sel.inputs.length) this.takeWaitsForMidi = false;
    this.renderBar();
  }

  /** The states the work goes on through, in the order they win when they begin together (last wins). */
  private activeNotices(): Notice[] {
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
    // The chip shows every refusal; a notice only when a take was waiting for MIDI (ui-conventions §3.7).
    // The hub, not the chip's state: an unplugged input wins the chip's text but the refusal still holds. Ask again
    // passes through 'requesting', which ends the notice; a second refusal brings it back while the take still waits.
    if (this.takeWaitsForMidi && this.inputs.hub.status === 'denied') out.push(refusedNotice(this.inputs.hub));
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
    // One state per port: a second unplugged input is news of its own once the chip names it.
    const gone = this.chip?.selection().unplugged;
    if (gone?.direction === 'input')
      out.push({ ...unpluggedNotice(gone.name, 'The other inputs keep running; it rejoins when you plug it back in.'), id: `unplugged:${gone.name}` });
    if (this.transport === 'recording' && now - Math.max(this.lastMessage, this.startedAt) > SILENCE_MS) out.push(nothingComingInNotice());
    const source = this.snap.clock.port ?? [...this.lastClock.keys()][0] ?? null;
    if (this.clockLost(source)) {
      const name = this.inputs.nameOf(source!) ?? this.portName(source!);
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
    const st = this.inputs.hub.status;
    const buttons = this.startButtons();
    // Granted with no device: the shared no-devices card (ui-conventions §3.7), one card at a time.
    card.update(
      st === 'ready' && this.inputs.devices() === 0
        ? { ...noMidiDevicesCard(buttons), id: 'start-card', link: this.ownDevice, note: DROP_NOTE }
        : startCard(buttons, this.ownDevice),
    );
    if (card.el.parentElement !== this.el.dash) this.el.dash.prepend(card.el);
  }

  /** The start card's third way in (ui-conventions §3.8): opens the MIDI popover, where the devices are picked. */
  private get ownDevice(): StateTextLink {
    return { label: 'Use your own device', onClick: () => this.chip.open() };
  }

  private tryDemo() {
    // Added to the inputs in use; the chip's onChange starts it before the take does.
    this.chip.setSelection({ inputs: [...this.chip.selection().inputs.map((p) => p.id), this.inputs.demo.id] });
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
    // The range view belongs to the take's markers: a new take closes it.
    this.showRange(false);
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
      // Never fall back to the demo and never ask silently: the MIDI popover opens, and it asks on the user's press.
      this.takeWaitsForMidi = true;
      this.chip.open();
      this.renderNotice();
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
    this.takeWaitsForMidi = false;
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
    this.takeWaitsForMidi = false;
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
      this.autosave.stored = false;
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
    this.takeWaitsForMidi = false;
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
        id: 'escape', shared: 'escape', when: () => this.rangeShown() || !!this.viewing || running(),
        run: () => (this.rangeShown() ? this.showRange(false) : this.viewing ? this.closeMarker() : this.stop()),
      },
      { id: 'marker', shared: 'marker', run: () => this.dropMarker(), hint: 'marker' },
      { id: 'open', shared: 'open', run: () => this.showOpen() },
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
    const names = this.inputs.names();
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
