/**
 * The Practice page (proposal §5): top bar, overview strip, part bar, falling notes and the take panel, wired to
 * one MidiHub, one scheduler and one clock. The page clock is performance.now(); ?simspeed=N runs it faster for
 * end-to-end tests with the simulated player (hardware timestamps are real time, so that is for simulated ports only).
 */
import {
  GRADE_WINDOWS,
  MidiHub,
  STRICTNESS,
  SimulatedPlayer,
  Synth,
  barSeries,
  createPlayer,
  createScheduler,
  createTapper,
  pageClock,
  createReceiver,
  currentSetup,
  download,
  newSetup,
  noteExport,
  onSetupChange,
  performanceClock,
  safeName,
  saveSetup,
  storageEstimate,
  unzipFiles,
  updateSetup,
  zipFiles,
  type MidiOutputPort,
  type PlayerEvent,
  type Strictness,
  type Setup,
  type Tapper,
  type TimerClock,
} from '@miditools/core';
import { GrooveStrip, type GrooveStripOptions, ICON, exportReminderBanner, formatBytes, h, acceptDrop, exportMenu, type ExportItem, type ExportMenu, mountAppShell, mountStorageView, openMenu, settingsPopover, type OpenMenu, type SettingsItem, type SettingsPopover, noteName, midiChip, registerKeys, type MidiChip, type MidiChipSelection, select, stateCard, type KeyDef, type Keys, type AppShell, type StateCard, type StateCardContent, type StateCardReading, type ShellTestHook } from '@miditools/ui';
import { TAP_CLICKS, TapTest, type TapResult } from './calibration/taptest';
import { takeEvents } from './files';
import { TEMPO_MAX_PCT, TEMPO_MIN_PCT, clampTempoPct, grooveSteps, nextTempoPct, type Key, type Subdivision, type TakeResult, type WaitResult } from './judge';
import { playedNotes, waitNotes, progressFile, parseProgress, takeBars, takeCsv, takeJson, takeMidi } from './progress/exports';
import { contentHash, gridKey, isWaitResult, judgeData, pieceKey, summarize, summarizeWait, type FullTake, type PieceHistory, type PieceSettings, type TakeMeta, type TakeSummary } from './progress/record';
import { ProgressError, loadFullTakes, loadHistory, loadSettings, mergeAll, readAll, saveSettings, saveTake } from './progress/store';
import { progressSection, takeName } from './progress/view';
import { drawReplay } from './view/replay';
import { barAt, rangeMs, rangeOf, rangeText, speedBpm, speedText, stripKey, stripPosition, type BarRange, type StripKey, type StripSelection } from './loop';
import { demoTake } from './sim/demotake';
import { bundledPacks } from './packs/bundled';
import { exerciseSettings, loadPacks, type Exercise, type LoadedPacks } from './packs/pack';
import { NO_FILTER, exerciseRoles, packsPanel, type Listed, type PackFilter } from './packs/view';
import { ROLES, defaultRoles, drumLanes, partNotes, playsDrums, readSong, type Role, type Song } from './song';
import { BrowserSound, MidiSound, type Sound } from './sound/sound';
import { EXPLAIN, barShades, takeReport } from './take/report';
import { Transport, type LoopSetup, type PassReport, type PlayerTake, type TakeData, type TakeEnd, type ViewNote } from './transport';
import { draw, readPalette, type Palette } from './view/falling';
import { fitRange, keyboard, lanes, type Column } from './view/geometry';
import { NotationView } from './view/notationview';
import { NOTATION_MARK } from './view/notation';

type Mode = 'notes' | 'timing';
const BROWSER = 'browser';
/** Against the grid without a file: 120 BPM (§11.1's default tempo). */
const GRID_BPM = 120;
/** Keyboard shown against the grid, where any key or pad may be played: C2 to C7. */
const GRID_RANGE: [number, number] = [36, 96];
const GRADE_NAMES = { pending: 'To play', on: 'On', close: 'Close', off: 'Off', missed: 'Missed' } as const;
/** Tempo step of the +/− keys and the tempo field, % (proposal §8). */
const TEMPO_STEP_PCT = 5;
const FOUR_FOUR = { count: 4, unit: 4 };
const ROLE_LABELS: Record<Role, string> = { play: 'Play', backing: 'Backing', mute: 'Mute' };
const SUBDIVISION_NAMES: Record<Subdivision, string> = { '8th': '8ths', '16th': '16ths', triplet: 'Triplets' };
/** Share of the browser's quota in use from which Practice says storage is nearly full (Core spec §7). */
const STORAGE_NEARLY_FULL = 0.9;

/** What the main area shows: the falling notes, or a panel in their place (DESIGN.md: states of one layout). */
type View = 'play' | 'progress' | 'packs' | 'calibrate';
/**
 * The app bar's views (ui-conventions §8.3 #1): Progress is a panel of this page, not a page of its own. Its link's
 * hash opens it when the page is loaded or the hash changes; a click shows it without touching the URL.
 */
const PROGRESS_HASH = '#progress';
/** The files Practice opens (§3.5). */
const MIDI_TYPES = ['.mid', '.midi'];
/** The why of everything that waits for the take to end. */
const NOT_DURING_TAKE = 'Not during a take.';

const VIEWS = [
  { label: 'Practise', href: './', current: true },
  { label: 'Progress', href: PROGRESS_HASH },
] as const;
/** How the part is shown in the main area (§7), switched with V and remembered per piece (§12). */
type MainView = PieceSettings['view'];
type TapState = { kind: 'idle' } | { kind: 'running'; taps: number } | { kind: 'done'; result: TapResult; saved: boolean } | { kind: 'error'; text: string };

export interface PracticeTestHook {
  /** The take the simulated player plays (a `.take.mid`'s bytes), instead of the demo take; null for the demo. */
  setTake(bytes: number[] | null): void;
  /** The last judged take's (or loop pass's) summary, or null. */
  summary(): TakeResult['summary'] | null;
  /** The finished passes of the last loop: tempo % and score of each. */
  passes(): { n: number; tempoPct: number; score: number | null; missed: number; extras: number }[];
  /** The last wait-mode take, or null. */
  wait(): Pick<WaitResult, 'advanced' | 'done' | 'wrong' | 'score' | 'notesPct'> | null;
  /** The tempo % as set. */
  tempo(): number;
  running(): boolean;
  /** Takes started since the page opened; Enter on a running take starts one more. */
  started(): number;
  /** Make the next loop pass's view update (at its tempo decision, inside the scheduler's refill) throw once. */
  failNextViewUpdate(): void;
  /** Offer a simulated MIDI output (default "Demo receiver (simulated)"), as if a device were plugged in. */
  addOutput(name?: string): void;
  /** Unplug the simulated player, as a cable pulled mid-take. */
  unplugPlayer(): void;
  /** Plug the simulated player back in. */
  replugPlayer(): void;
  /** Unplug or plug back the simulated output that addOutput offered. */
  plugOutput(connected: boolean): void;
  /** Plug in a simulated player who taps along with the clicks, hearing them `audioDelayMs` late, and choose it as input. */
  useTapper(audioDelayMs: number, offsets?: number[]): void;
  /** The current setup's audio output latency, or null. */
  latency(): number | null;
  /** Settles once every pack exercise chosen so far has finished opening (or given way to a later open). */
  exercisesOpened(): Promise<void>;
  /** Picks a port in the MIDI chip by its full name, as you would; null picks Choose… (output: browser sound). */
  pickPort(name: string | null, direction: 'input' | 'output'): void;
  /** The id of the input judged, '' when none is in use. */
  inputId(): string;
  /** The MIDI chip's state and text (ui-conventions §3.2). */
  chip(): { state: string; text: string; open: boolean };
  /** The start card as the shared state card reads it (ui-conventions §3.8), or null while it is not shown. */
  startCard(): StateCardReading | null;
  /**
   * The take panel's groove strip: the rows and beats Practice gave it (offsets rounded to whole ms) and the shared
   * part's own test hook; null without a strip.
   */
  groove(): { steps: number; beats: number[]; stepLabels: string[] | null; rows: { id: string; label: string; offsetMs: (number | null)[]; hits: (number | null)[] | null }[]; hasZone(row: string, step: number): boolean } | null;
  /** Piece time (ms at 100 %) the views rest at while no take runs. */
  restAt(): number;
  /** The shared shell's own test hook: panels collapsed, status message. */
  shell(): ShellTestHook;
}

export class App {
  readonly clock: TimerClock;
  readonly hub = new MidiHub();
  readonly player: SimulatedPlayer;
  readonly transport;
  private synth: Synth | null = null;
  private song: Song | null = null;
  private roles: Record<string, Role> = {};
  private mode: Mode = 'notes';
  private subdivision: Subdivision = '16th';
  private strictness: Strictness = 'normal';
  private countIn = 1;
  private metronome = true;
  private sendClock = false;
  /** The output Clock was turned on for, by name (Core §4.1: devices are recognised by name). */
  private clockFor: string | null = null;
  /** The test hook's simulated output, kept to unplug and plug it back. */
  private receiverOut: ReturnType<typeof createReceiver>['output'] | null = null;
  private inputId = '';
  private outputId = BROWSER;
  private lookAheadS = 3;
  private latencyMs: number | null = null;
  private floorMs = 0;
  private tempoPct = 100;
  private loopOn = false;
  /**
   * Where Home put the views (piece ms): where the next take starts. Null until Home, and again once a take starts or
   * the loop changes; the views then rest where the last take started.
   */
  private homeAt: number | null = null;
  /** Home asked for the score to scroll to its cursor once, as a take does; otherwise a stopped score stays put. */
  private homeScroll = false;
  /** The bars chosen on the strip; the whole piece is looped when none are. */
  private loopSel: StripSelection | null = null;
  private dragging = false;
  private trainer = false;
  private wait = false;
  private testTake: PlayerEvent[] | null = null;
  /**
   * The take panel's groove strip: one per take, updated in place when the panel is drawn again (a re-judge, any
   * render) so keyboard focus on a zone stays; destroyed when the panel or the strip goes.
   */
  private groove: { part: GrooveStrip; opts: GrooveStripOptions; take: number; section: HTMLElement; strip: HTMLElement } | null = null;
  /** Counts takes (a loop pass is a take), so a new take gets a new groove strip and a re-judge does not. */
  private takeNo = 0;
  /** Takes started since the page opened, a restart included: for the test hook. */
  private takesStarted = 0;
  /** Test hook: the next loop pass's view update throws. */
  private failViewUpdate = false;
  private last:
    | { kind: 'take'; result: TakeResult; partial: boolean; tempoPct: number; /** The loop pass, 1-based; null for a plain take. */ pass: number | null }
    | { kind: 'wait'; result: WaitResult; partial: boolean; tempoPct: number }
    | null = null;
  private passes: PassReport[] = [];
  /** The last loop pass that ended with nothing played (1-based), while no later pass was played. */
  private silentPass: number | null = null;
  private problem: { kind: 'unplugged'; name: string } | { kind: 'file'; text: string } | null = null;
  private view: View = 'play';
  private mainView: MainView = 'falling';
  private readonly notation = new NotationView();
  /** SHA-256 of the open file: with the rows you play, the key of the piece's history (§12). */
  private fileHash: string | null = null;
  private history: PieceHistory | null = null;
  private fullTakes: FullTake[] = [];
  /** The piece `history` and `fullTakes` were read for: until it equals historyKey(), they belong to the piece before. */
  private loadedKey: string | null = null;
  /** History or settings that can't be read (another version, damaged): shown, and the piece is not written to. */
  private historyProblem: string | null = null;
  /** The open file's saved settings can't be read: they are not saved over until deleted in the storage view. */
  private settingsProblem: string | null = null;
  private storageWarn: string | null = null;
  /** A view update during a take failed; the take went on. */
  private viewProblem: string | null = null;
  private setupInfo: { name: string; roundTripMs?: number; floorMs?: number } | null = null;
  private setupProblem: string | null = null;
  private tapper: Tapper | null = null;
  private tapTest: TapTest | null = null;
  private tapState: TapState = { kind: 'idle' };
  private openCtl!: OpenMenu;
  private exportCtl!: ExportMenu;
  private settings!: SettingsPopover;
  /** The tool bar's left part, rebuilt on each render; Open… and ⚙ stay put after the spacer, so an open popover stays. */
  private readonly toolLeft = h('span', { class: 'toolbar-left' });
  private readonly calBadge = h('span', { class: 'badge', id: 'calibration' });
  private readonly calButton = h('button', { class: 'btn', type: 'button', id: 'calibrate' }, 'Calibrate');
  /** The bundled packs, read when the Packs panel first opens. */
  private packs: LoadedPacks | null = null;
  private startCard: StateCard | null = null;
  private keys!: Keys;
  private chip!: MidiChip;
  /** The transport buttons' own box, kept across renders: Space on any of them is play / stop (§5.4). */
  private readonly transportEl = h('span', { class: 'transport' });
  private packFilter: PackFilter = NO_FILTER;
  private packMessage: string | null = null;
  /** Counts every open (file, drop, shelf, pack): an exercise still loading gives way to anything opened after it. */
  private opens = 0;
  private exercisesOpening: Promise<unknown> = Promise.resolve();
  private replay: FullTake | null = null;
  private say: { text: string; error: boolean } | null = null;
  private asZip = false;
  private columns: Column[] = [];
  private columnsWidth = 0;
  private laneNames = new Map<number, string>();
  private viewNotes: ViewNote[] = [];
  private palette: Palette | null = null;
  private frameId: number | null = null;
  /** The frame: tool bar, notice slot, main area (strip, part bar, stage), the Take panel (right), status bar. */
  private shell!: AppShell;
  /** The app bar's Practise and Progress links (VIEWS), found by their hrefs once the shell is mounted. */
  private nav: { practise: HTMLAnchorElement; progress: HTMLAnchorElement } | null = null;
  private els!: {
    strip: HTMLElement;
    bars: HTMLElement;
    head: HTMLElement;
    part: HTMLElement;
    /** The view area: falling notes or notation, with the state card and the panels over them. */
    stage: HTMLElement;
    canvas: HTMLCanvasElement;
    state: HTMLElement;
    start: HTMLElement;
    why: HTMLElement;
    panel: HTMLElement;
    importFile: HTMLInputElement;
  };

  constructor() {
    this.clock = pageClock(location.search);
    // The §3.6 demo names; Core's own defaults follow in ui-conventions §8.0 #7.
    this.player = createPlayer({ clock: this.clock, name: 'Demo player (simulated)' });
    this.hub.add(this.player);
    this.transport = new Transport(createScheduler(this.clock), this.clock);
    this.transport.onEnd = (e) => this.ended(e);
    this.transport.onPass = (p) => this.passed(p);
    this.transport.onSilent = (n) => {
      this.silentPass = n;
      this.render();
    };
    this.transport.onInput = () => this.paint();
    // Not drawn from here: the drawing may be what threw. The next render shows it.
    this.transport.onError = (err) => {
      this.viewProblem = errText(err);
    };
  }

  get testHook(): PracticeTestHook {
    return {
      setTake: (bytes) => (this.testTake = bytes ? takeEvents(Uint8Array.from(bytes)) : null),
      summary: () => (this.last?.kind === 'take' ? this.last.result.summary : null),
      passes: () => this.passes.map((p) => ({ n: p.n, tempoPct: p.tempoPct, score: p.result.summary.score, missed: p.result.summary.grades.missed, extras: p.result.summary.extras })),
      wait: () => {
        if (this.last?.kind !== 'wait') return null;
        const { advanced, done, wrong, score, notesPct } = this.last.result;
        return { advanced, done, wrong, score, notesPct };
      },
      tempo: () => this.tempoPct,
      running: () => this.transport.running,
      started: () => this.takesStarted,
      failNextViewUpdate: () => {
        this.failViewUpdate = true;
      },
      addOutput: (name = 'Demo receiver (simulated)') => {
        this.receiverOut = createReceiver({ clock: this.clock, name }).output;
        this.hub.add(this.receiverOut);
      },
      plugOutput: (connected) => {
        const out = this.receiverOut!;
        out.state = connected ? 'connected' : 'disconnected';
        if (connected) this.hub.add(out);
        else this.hub.remove(out);
      },
      useTapper: (audioDelayMs, offsets) => {
        if (this.tapper) this.hub.remove(this.tapper.input);
        this.tapper = createTapper({ clock: this.clock, audioDelayMs, offset: offsets ? { kind: 'list', values: offsets } : 0 });
        this.hub.add(this.tapper.input);
        this.chip.setSelection({ inputs: [this.tapper.input.id] });
        this.render();
        this.renderPanel();
      },
      latency: () => this.latencyMs,
      exercisesOpened: () => this.exercisesOpening.then(() => undefined),
      pickPort: (name, direction) => this.chip.test.pick(name, direction),
      inputId: () => this.inputId,
      chip: () => ({ state: this.chip.test.state(), text: this.chip.test.chipText(), open: this.chip.test.isOpen() }),
      startCard: () => (this.els.start.hidden ? null : this.startCard?.test.read() ?? null),
      groove: () => {
        const g = this.groove;
        if (!g) return null;
        const o = g.opts;
        return {
          steps: o.steps,
          beats: [...o.beats],
          stepLabels: o.stepLabels && [...o.stepLabels],
          rows: o.rows.map((r) => ({ id: r.id, label: r.label, offsetMs: r.offsetMs.map((x) => (x === null ? null : Math.round(x))), hits: r.hits && [...r.hits] })),
          hasZone: (row, step) => g.part.test.zone(row, step) !== null,
        };
      },
      unplugPlayer: () => {
        this.player.state = 'disconnected';
        this.hub.remove(this.player);
      },
      replugPlayer: () => {
        this.player.state = 'connected';
        this.hub.add(this.player);
      },
      restAt: () => this.restAt,
      shell: () => this.shell.test,
    };
  }

  async init(root: HTMLElement) {
    const importFile = h('input', { type: 'file', id: 'import-file', accept: '.mtprogress,.zip,application/json,application/zip', class: 'sr-only', tabindex: -1, 'aria-label': 'Progress file to import' });
    importFile.addEventListener('change', () => {
      const f = importFile.files?.[0];
      if (f) void this.importProgress(f);
      importFile.value = '';
    });
    const canvas = h('canvas', { id: 'falling', 'aria-label': 'Falling notes', role: 'img' });
    this.shell = mountAppShell(root, { tool: 'practice', main: { name: 'Practice' }, toolbar: true, right: { title: 'Take', id: 'take', wide: true }, views: VIEWS, midi: true, help: () => this.keys.toggleOverlay() });
    this.navLinks();
    this.els = {
      strip: h('div', { id: 'overview', tabindex: 0, role: 'group', 'aria-keyshortcuts': 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End Shift+Home Shift+End Escape' }),
      bars: h('div', { class: 'ov-bars' }),
      head: h('div', { class: 'ov-head', 'aria-hidden': 'true', hidden: true }),
      part: h('section', { id: 'partbar', 'aria-label': 'Part' }),
      stage: h('div', { id: 'stage' }),
      canvas,
      state: h('div', { id: 'view-state' }),
      start: h('div', { id: 'start', hidden: true }),
      why: h('p', { id: 'notation-why', role: 'status', hidden: true }),
      panel: h('section', { id: 'panel', hidden: true }),
      importFile,
    };
    const e = this.els;
    this.notation.el.hidden = true;
    this.notation.onChange = () => this.render();
    this.notation.busy = () => this.transport.running;
    e.stage.append(canvas, this.notation.el, e.why, e.state, e.start, e.panel);
    e.strip.append(e.bars);
    this.stripEvents();
    this.shell.main.append(e.strip, e.part, e.stage, importFile);

    this.hub.onStatusChange(() => this.render());
    this.hub.onStateChange((port) => {
      if (port.id === this.inputId && port.state === 'disconnected' && this.transport.running) {
        this.problem = { kind: 'unplugged', name: port.name };
        this.transport.abort('unplugged');
      }
      this.render();
    });
    this.keys = registerKeys({ tool: 'practice', shell: this.shell, transport: this.transportEl, keys: this.keyDefs() });
    const say = (text: string, error?: boolean) => this.shell.say(text, error);
    acceptDrop(this.shell.main, { tool: 'practice', types: MIDI_TYPES, say, onOpen: (f) => (this.transport.running ? say(NOT_DURING_TAKE) : this.openFile(f)) });
    const menus = h('span', { class: 'toolbar-menus' });
    this.shell.toolbar!.replaceChildren(this.toolLeft, h('span', { class: 'spacer' }), menus);
    this.openCtl = openMenu(menus, {
      tool: 'practice',
      types: MIDI_TYPES,
      say,
      onOpen: (f) => this.openFile(f),
      extras: () => [{ label: 'Exercise packs…', run: () => this.openPacks(), why: this.transport.running ? NOT_DURING_TAKE : null }],
    });
    this.openCtl.button.id = 'open-menu';
    this.exportCtl = exportMenu(menus, { say, items: () => this.exportItems() });
    this.exportCtl.button.id = 'export-menu';
    this.keys.link('open', this.openCtl.button);
    this.settings = settingsPopover(menus, { tool: 'practice', items: () => this.settingsItems(), say });
    this.chip = midiChip(this.shell.midi!, this.hub, {
      inputs: 'one',
      output: true,
      worksWithoutMidi: 'You can still practise here with the demo player, from MIDI files and exercise packs.',
      onChange: (sel) => this.onMidiChange(sel),
    });
    // The audio delay matters only when click and backing come through the browser's sound (§9.6), so calibration
    // sits with the ports (ui-conventions §8.3 #1).
    this.calButton.addEventListener('click', () => {
      this.chip.close();
      this.showView(this.view === 'calibrate' ? 'play' : 'calibrate');
    });
    this.chip.setup.append(
      h('p', { class: 'small dim' }, 'With no output chosen, Practice plays through the browser’s sound.'),
      h('div', { class: 'cal-row' }, this.calBadge, this.calButton),
    );
    // Until you pick an input, the demo player plays (§3.2: not asked yet, demo in use).
    this.chip.setSelection({ inputs: [this.player.id] });
    new ResizeObserver(() => {
      this.notation.relayout();
      this.paint();
    }).observe(e.stage);

    this.render();
    if (location.hash === PROGRESS_HASH) this.showView('progress');
    // Calibration lives in the shared setup: another tab (Timing, or Practice) may change it.
    onSetupChange(() => void this.loadSetup());
    await this.loadSetup();
    void this.checkStorage();
    void this.loadHistory();
  }

  /** The current setup's latency and Timing's MIDI-side figures (§9.6; Core spec §4.3). */
  private async loadSetup() {
    try {
      const setup = await currentSetup();
      this.latencyMs = setup?.audioLatencyMs ?? null;
      this.floorMs = setup?.floor?.inputMs ?? 0;
      this.setupInfo = setup ? { name: setup.name, roundTripMs: setup.roundTripMs, floorMs: setup.floor?.inputMs } : null;
      this.setupProblem = null;
    } catch (err) {
      // No setup can be read (private window, another version): not calibrated, and the calibration panel says why.
      this.latencyMs = null;
      this.setupInfo = null;
      this.setupProblem = err instanceof Error ? err.message : String(err);
    }
    this.render();
    if (this.view === 'calibrate') this.renderPanel();
  }

  // ------------------------------------------------------------------ files and the part

  async openFile(f: File) {
    await this.openBytes(new Uint8Array(await f.arrayBuffer()), f.name);
  }

  /**
   * A MIDI file as the part to practise: from a file, a drop, the shared shelf or a pack (§11.2). A pack exercise
   * names its `part`: that row plays, the others back it; saved part choices for the file still win, as for any file.
   * Returns the song once it is open with its saved settings, or null when it could not be opened or another file
   * was opened meanwhile.
   */
  async openBytes(bytes: Uint8Array, name: string, part?: Exercise['part']): Promise<Song | null> {
    this.opens++;
    if (this.transport.running) this.transport.abort('restart');
    this.homeAt = null;
    this.homeScroll = false;
    this.fileHash = null;
    this.settingsProblem = null;
    try {
      const song = readSong(bytes, name);
      const roles = part ? exerciseRoles(song.rows, part) : defaultRoles(song.rows);
      if (!roles) throw new RangeError(`its part (track ${part!.track}, channel ${part!.channel + 1}) has no notes.`);
      this.song = song;
      this.roles = roles;
      this.problem = null;
      this.loopSel = null;
      this.loopOn = false;
    } catch (err) {
      this.problem = { kind: 'file', text: `Could not open ${name}: ${err instanceof Error ? err.message : String(err)}` };
    }
    this.last = null;
    this.replay = null;
    // A part opened is a part to play: Packs and Progress give way; a calibration in progress stays.
    if (this.view === 'packs' || this.view === 'progress') this.showView('play');
    this.partChanged();
    const song = this.song;
    if (!song || this.problem) return null;
    const hash = await contentHash(song.bytes);
    if (this.song !== song) return null;
    this.fileHash = hash;
    try {
      // Part choices and strictness as last used with this file (§12).
      const saved = await loadSettings(hash);
      if (saved && this.song === song) {
        for (const r of song.rows) if (saved.roles[r.id]) this.roles[r.id] = saved.roles[r.id];
        this.strictness = saved.strictness;
        this.mainView = saved.view;
      }
    } catch (err) {
      this.settingsProblem = errText(err);
    }
    this.partChanged();
    return this.song === song ? song : null;
  }

  private setRole(id: string, role: Role) {
    // Pressing the role a track already has keeps the judged take.
    if (this.roles[id] === role) return;
    this.roles = { ...this.roles, [id]: role };
    this.last = null;
    this.partChanged();
    this.saveSettings();
  }

  private saveSettings() {
    if (!this.song || !this.fileHash || this.settingsProblem) return;
    saveSettings({ file: this.fileHash, roles: { ...this.roles }, view: this.mainView, strictness: this.strictness }).catch((err) => {
      if (err instanceof ProgressError) {
        this.settingsProblem = err.message;
        this.render();
      } else this.storageFailed(err);
    });
  }

  private get drums() {
    return !!this.song && playsDrums(this.song.rows, this.roles);
  }

  private get grid() {
    return !this.song && this.mode === 'timing';
  }

  private partChanged() {
    const song = this.song;
    this.laneNames.clear();
    if (!song) {
      this.viewNotes = [];
      this.columns = keyboard(...GRID_RANGE, this.width());
    } else {
      const expected = partNotes(song, this.roles);
      const ids = new Map(expected.map((n) => [`${n.t}|${n.key}`, n.id]));
      const seen = new Set<number>();
      const playRows = song.rows.filter((r) => this.roles[r.id] === 'play').map((r) => r.id);
      this.viewNotes = song.notes
        .filter((n) => this.roles[n.row] === 'play')
        .map((n) => {
          const id = ids.get(`${n.t}|${n.key}`) ?? null;
          const first = id !== null && !seen.has(id);
          if (first) seen.add(id);
          return { id: first ? id : null, t: n.t, end: n.end, key: n.key, track: playRows.indexOf(n.row) };
        });
      this.layoutColumns();
    }
    this.transport.showPart(this.viewNotes);
    this.notation.clear();
    if (this.mainView === 'notation') this.prepareNotation();
    this.render();
    void this.loadHistory();
  }

  /** Engrave the part for the notation view; it says why when it can't, and falling notes show instead (§16). */
  private prepareNotation() {
    void this.notation.prepare(this.song, this.roles, this.drums, this.viewNotes);
  }

  /** Falling notes or notation (§5: one key, V); remembered with the piece's settings. */
  private setMainView(v: MainView) {
    if (v === this.mainView) return;
    this.mainView = v;
    if (v === 'notation' && (this.notation.empty || this.notation.waiting)) this.prepareNotation();
    this.notation.relayout();
    this.saveSettings();
    this.render();
  }

  private layoutColumns() {
    const keys = this.viewNotes.map((n) => n.key);
    if (this.song && this.drums) {
      const ls = drumLanes(keys);
      for (const l of ls) this.laneNames.set(l.key, l.name);
      this.columns = lanes(
        ls.map((l) => l.key),
        this.width(),
      );
    } else this.columns = this.song ? keyboard(...fitRange(keys), this.width()) : keyboard(...GRID_RANGE, this.width());
  }

  private width() {
    this.columnsWidth = this.els?.stage.clientWidth || 800;
    return this.columnsWidth;
  }

  // ------------------------------------------------------------------ transport

  private canPlay(): boolean {
    if (this.grid) return true;
    return !!this.song && this.viewNotes.length > 0;
  }

  private sound(): Sound | null {
    if (this.outputId === BROWSER) {
      // Browser sound is mapped from real time; an accelerated test clock has no audio to map onto.
      if (this.clock !== performanceClock) return null;
      this.synth ??= new Synth();
      void this.synth.resume();
      return new BrowserSound(this.synth);
    }
    const out = this.hub.output(this.outputId);
    return out ? new MidiSound(this.transport.scheduler, out) : null;
  }

  /** The bars on the strip: one entry per bar of the piece. */
  private barCount(): number {
    const song = this.song;
    return song ? Math.max(1, song.barStarts.filter((t) => t < song.durationMs).length) : 0;
  }

  private meterMap() {
    const meters = this.song?.meters ?? [];
    return meters[0]?.at === 0 ? meters : [{ at: 0, meter: FOUR_FOUR }, ...meters];
  }

  /** The bars looped: those chosen on the strip, else the whole piece. */
  private loopRange(): BarRange {
    return this.loopSel ? rangeOf(this.loopSel) : { from: 0, to: this.barCount() - 1 };
  }

  private loopSpan(r: BarRange) {
    const map = this.meterMap();
    return rangeMs(r, this.song!.tempo, map, map[0].meter);
  }

  play() {
    if (!this.canPlay() || this.tapTest) return;
    const input = this.hub.input(this.inputId);
    // No input in use (one was unplugged, or Choose… was picked): the MIDI popover opens, as Score's Record does.
    if (!input || input.state !== 'connected') {
      this.chip.open();
      return;
    }
    if (this.view !== 'play') this.showView('play');
    const song = this.song;
    const expected = song ? partNotes(song, this.roles) : [];
    const grid = this.grid ? { subdivision: this.subdivision, bpm: (GRID_BPM * this.tempoPct) / 100 } : null;
    const wait = this.waitsNext();
    let loop: LoopSetup | null = null;
    if (this.loopsNext(wait)) {
      const range = this.loopRange();
      loop = {
        range,
        ...this.loopSpan(range),
        nextTempo: (score) => {
          if (this.trainer) this.tempoPct = nextTempoPct(this.tempoPct, score);
          return this.tempoPct;
        },
        onTempo: () => {
          if (this.failViewUpdate) {
            this.failViewUpdate = false;
            throw new Error('the view update failed (test hook)');
          }
          this.render();
        },
      };
    }
    const playerTake: PlayerTake | null = input !== this.player ? null : this.testTake ? { events: this.testTake } : this.demo(grid);
    const out: MidiOutputPort | null = this.outputId !== BROWSER ? this.hub.output(this.outputId) : null;
    this.problem = this.problem?.kind === 'file' ? this.problem : null;
    this.viewProblem = null;
    this.last = null;
    this.passes = [];
    this.silentPass = null;
    this.homeAt = null;
    this.homeScroll = false;
    this.transport.start(
      {
        song,
        roles: this.roles,
        expected,
        drums: this.drums,
        grid,
        strictness: this.strictness,
        countInBars: this.countIn,
        metronome: this.metronome,
        tempoPct: this.tempoPct,
        loop,
        wait,
        latencyMs: this.audioLatencyMs,
        // The simulated player's timestamps are exact.
        precisionFloorMs: input === this.player ? 0 : this.floorMs,
        input,
        sound: this.sound(),
        clockOutput: this.sendClock && !wait ? out : null,
        player: playerTake ? { port: this.player, ...playerTake } : null,
      },
      this.viewNotes,
    );
    this.takesStarted++;
    this.render();
    this.loop();
  }

  /** What the simulated player plays without a take file: against the grid a few bars on the beat, else the part. */
  private demo(grid: { subdivision: Subdivision; bpm: number } | null): PlayerTake {
    return grid ? { events: gridDemo(grid.bpm, this.subdivision) } : { demo: { drums: this.drums } };
  }

  stop() {
    this.transport.stop();
  }

  private ended(e: TakeEnd) {
    // Notation chosen during the take is engraved now that the main thread is free of it.
    if (this.mainView === 'notation' && this.notation.waiting) this.prepareNotation();
    const tempoPct = this.transport.setup?.tempoPct ?? 100;
    if (e.kind === 'judged') {
      this.takeNo++;
      this.last = { kind: 'take', result: e.result, partial: e.until !== null, tempoPct, pass: null };
      void this.keep(e.result, e.data, { tempoPct, pass: null, partial: e.until !== null });
    }
    if (e.kind === 'wait') {
      this.last = { kind: 'wait', result: e.result, partial: e.partial, tempoPct };
      void this.keep(e.result, e.data, { tempoPct, pass: null, partial: e.partial });
    }
    this.render();
  }

  /** A loop pass is over: it is a take of its own (§9.4), shown at once while the loop goes on, and kept. */
  private passed(p: PassReport) {
    this.silentPass = null;
    this.takeNo++;
    this.last = { kind: 'take', result: p.result, partial: false, tempoPct: p.tempoPct, pass: p.n };
    this.passes = this.transport.passReports();
    void this.keep(p.result, p.data, { tempoPct: p.tempoPct, pass: p.n, partial: false });
    this.render();
  }

  // ------------------------------------------------------------------ history (§10, §12)

  /** The key of the piece's history: the file and the rows you play; against the grid, the subdivision. */
  private historyKey(): string | null {
    if (this.grid) return gridKey(this.subdivision);
    if (!this.song || !this.fileHash) return null;
    return pieceKey(this.fileHash, this.song.rows.filter((r) => this.roles[r.id] === 'play').map((r) => r.id));
  }

  private pieceName(): string {
    if (this.grid) return `Against the grid, ${SUBDIVISION_NAMES[this.subdivision]}`;
    return this.song?.name ?? '';
  }

  private async loadHistory() {
    const key = this.historyKey();
    let history: PieceHistory | null = null;
    let full: FullTake[] = [];
    let problem: string | null = null;
    if (key) {
      try {
        [history, full] = await Promise.all([loadHistory(key), loadFullTakes(key)]);
      } catch (err) {
        problem = errText(err);
      }
    }
    // A later change of piece wins over this read.
    if (key !== this.historyKey()) return;
    this.history = history;
    this.fullTakes = full;
    this.loadedKey = key;
    this.historyProblem = problem;
    if (this.replay && !full.some((t) => t.id === this.replay!.id)) this.replay = null;
    this.render();
    if (this.view === 'progress') this.renderPanel();
  }

  /** Names of the voices or tracks a take's timing is split into (as in the take panel). */
  private groupNames(keys: Key[]) {
    const song = this.song;
    const drums = this.drums;
    const names = new Map(drumLanes(keys.map(Number)).map((l) => [l.key, l.name]));
    return {
      drums,
      nameOf: (k: Key) => (drums ? (names.get(Number(k)) ?? String(k)) : noteName(Number(k))),
      trackName: (t: number) => song?.rows.find((r) => r.track === t && this.roles[r.id] === 'play')?.name ?? `Track ${t + 1}`,
      precisionFloorMs: this.transport.setup?.precisionFloorMs ?? 0,
    };
  }

  /** Meter of each bar from bar 1, for `n` bars (a kept take's replay and MIDI file). */
  private barMeters(n: number): [number, number][] {
    if (!this.song) return [];
    const map = this.meterMap();
    const out: [number, number][] = [];
    for (const b of barSeries(map[0].meter, map)) {
      if (b.index >= n) break;
      out.push([b.meter.count, b.meter.unit]);
    }
    return out;
  }

  /** Every judged take and loop pass is kept: its summary, and the take in full for replay and export (§12). */
  private async keep(result: TakeResult | WaitResult, data: TakeData, t: { tempoPct: number; pass: number | null; partial: boolean }) {
    const setup = this.transport.setup;
    if (!setup) return;
    if (this.song && !this.fileHash) this.fileHash = await contentHash(this.song.bytes);
    const key = this.historyKey();
    if (!key || this.historyProblem) return;
    const meta: TakeMeta = { id: crypto.randomUUID(), date: new Date().toISOString(), mode: this.mode, wait: setup.wait, strictness: setup.strictness, tempoPct: t.tempoPct, pass: t.pass, partial: t.partial };
    const summary: TakeSummary = isWaitResult(result) ? summarizeWait(meta, result) : summarize(meta, result, this.groupNames(result.notes.map((n) => n.expected.key)));
    // The meter of every bar up to the bar after the take's last (a loop pass's end).
    const full: FullTake = { ...meta, data, drums: this.drums, meters: data.bars ? this.barMeters(data.bars.first + data.bars.starts.length) : [] };
    try {
      await saveTake(key, this.pieceName(), summary, full);
      // Another piece may be open by now: its own history is on screen, this one's stays saved.
      if (key === this.historyKey()) await this.loadHistory();
      await this.checkStorage();
    } catch (err) {
      this.storageFailed(err);
    }
  }

  private storageFailed(err: unknown) {
    if (err instanceof ProgressError) this.historyProblem = err.message;
    else if (err instanceof DOMException && err.name === 'QuotaExceededError')
      this.storageWarn = "The last take could not be saved: this browser's storage for the site is full. Export your progress, then delete old history under Progress.";
    else this.storageWarn = `The last take could not be saved: ${errText(err)}`;
    this.render();
  }

  /** Storage nearly full (Core spec §7): from the browser's own figures. */
  private async checkStorage() {
    const e = await storageEstimate();
    const full = !!e && e.quota > 0 && e.usage / e.quota >= STORAGE_NEARLY_FULL;
    const warn = full ? `All Miditools together use ${formatBytes(e.usage)} of the ${formatBytes(e.quota)} this browser allows. Export your progress and delete old history under Progress, or takes may stop being saved.` : null;
    if (warn !== this.storageWarn && (warn || this.storageWarn?.startsWith('All Miditools'))) {
      this.storageWarn = warn;
      this.render();
    }
  }

  private setTempo(pct: number) {
    this.tempoPct = clampTempoPct(pct);
    this.render();
  }

  private setLoop(on: boolean) {
    if (!this.song) return;
    this.loopOn = on;
    this.homeAt = null;
    if (on) this.wait = false;
    this.render();
  }

  private setWait(on: boolean) {
    if (!this.song || this.mode !== 'notes') return;
    this.wait = on;
    if (on) this.loopOn = false;
    this.homeAt = null;
    this.render();
  }

  private waitsNext(): boolean {
    return !!this.song && this.wait && this.mode === 'notes';
  }

  private loopsNext(wait = this.waitsNext()): boolean {
    return !!this.song && this.loopOn && !wait;
  }

  /** Where the views rest while no take runs: where Home put them, else where the last take started. */
  private get restAt(): number {
    return this.homeAt ?? this.transport.restPosition;
  }

  /**
   * The views leave out the last take's marks: Home put them where another take starts, and the take's marks (a
   * loop's passes shifted along) belong to the stretch it played. Only the drawing: the take stays judged as it was.
   */
  private get restPlain(): boolean {
    return this.homeAt !== null && this.homeAt !== this.transport.restPosition;
  }

  /** The frame the views draw while no take runs, at piece time `now`. */
  private restFrame(now: number, from: number, to: number) {
    return this.restPlain ? this.transport.partFrame(now, from, to) : this.transport.frame(now, from, to);
  }

  /**
   * Home: the views go back to where the next take starts (bar 1, or the loop's first bar). The strip's playhead
   * shows only during a take, so it has nothing to move. The judged take, its panel and a later re-judge stay as
   * they are.
   */
  private home() {
    if (this.transport.running || !this.song) return;
    const at = this.loopsNext() ? this.loopSpan(this.loopRange()).start : 0;
    this.homeAt = at;
    this.homeScroll = true;
    this.paint();
  }

  /** Tempo can change between loop passes (from the next pass); everything else waits for the take to end. */
  private get tempoLocked() {
    return this.transport.running && !this.transport.setup?.loop;
  }

  /**
   * Every key of Practice, in the overlay's order (ui-conventions §5.1, §5.2). registerKeys owns when a key runs: not
   * while typing in a field or in an open menu or dialog; Space and Enter on a focused control stay the control's,
   * except Space on the transport. The overview strip's keys act while it has the keyboard.
   */
  private keyDefs(): KeyDef[] {
    const idle = () => !this.transport.running;
    const onStrip = () => !!this.song && !this.transport.running && document.activeElement === this.els.strip;
    const strip = (key: StripKey, shift: boolean) => {
      this.loopSel = stripKey(this.loopSel, key, shift, this.barCount());
      this.setLoop(true);
    };
    return [
      { id: 'play', shared: 'play', run: () => (this.transport.running ? this.stop() : this.play()), hint: () => (this.transport.running ? 'stop' : 'play') },
      {
        id: 'escape',
        shared: 'escape',
        label: 'Stop, or clear the chosen bars',
        when: () => this.transport.running || (onStrip() && !!this.loopSel),
        run: () => {
          if (this.transport.running) this.stop();
          else {
            this.loopSel = null;
            this.setLoop(false);
          }
        },
      },
      // No `when`: during a take the key must still be ours, or the browser's own Open dialog could leave the page.
      { id: 'open', shared: 'open', run: () => (this.transport.running ? this.shell.say(NOT_DURING_TAKE) : this.openCtl.open()) },
      { id: 'loop', shared: 'loop', when: idle, run: () => this.setLoop(!this.loopOn), hint: 'loop' },
      {
        id: 'metronome',
        shared: 'metronome',
        when: idle,
        run: () => {
          this.metronome = !this.metronome;
          this.render();
        },
        hint: 'metronome',
      },
      // Home on the overview strip chooses bar 1; elsewhere the view goes back to where the next take starts.
      { id: 'home', shared: 'home', when: idle, run: () => (onStrip() ? strip('Home', false) : this.home()) },
      {
        id: 'restart',
        key: 'Enter',
        label: 'Restart the take',
        // The running take is dropped, not judged.
        run: () => {
          if (this.transport.running) this.transport.abort('restart');
          this.play();
        },
        hint: 'restart',
      },
      {
        id: 'speed',
        key: ['+', '=', '-', '_'],
        label: 'Speed up / down 5 %',
        when: () => !this.tempoLocked,
        repeat: true,
        run: (_e, k) => this.setTempo(this.tempoPct + (k === '+' || k === '=' ? TEMPO_STEP_PCT : -TEMPO_STEP_PCT)),
      },
      { id: 'wait', key: 'W', label: 'Wait for me on / off', when: idle, run: () => this.setWait(!this.wait), hint: 'wait' },
      { id: 'view', key: 'V', label: 'Notation / falling notes', run: () => this.setMainView(this.mainView === 'notation' ? 'falling' : 'notation') },
      { id: 'bars', shared: 'arrows', key: ['ArrowLeft', 'ArrowRight'], label: 'Choose a bar (overview strip)', repeat: true, when: onStrip, run: (_e, k) => strip(k as StripKey, false) },
      { id: 'bars-extend', key: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+Home', 'Shift+End'], label: 'Choose more bars (overview strip)', repeat: true, when: onStrip, run: (_e, k) => strip(k.slice(6) as StripKey, true) },
      { id: 'bars-end', key: 'End', label: 'Choose the last bar (overview strip)', when: onStrip, run: () => strip('End', false) },
    ];
  }

  // ------------------------------------------------------------------ panels in the main area

  /** The control that opened a panel, which gets the keyboard back when the panel closes. */
  private panelButton(v: View): HTMLElement | null {
    if (v === 'progress') return document.getElementById('nav-progress');
    if (v === 'packs') return this.openCtl.button;
    if (v === 'calibrate') return this.shell.midi?.querySelector('button') ?? null;
    return null;
  }

  showView(v: View) {
    if (v === this.view) return;
    const was = this.view;
    const panelFocus = !!this.els && this.els.panel.contains(document.activeElement);
    if (this.view === 'calibrate') {
      this.tapTest?.cancel();
      this.tapTest = null;
      this.tapState = { kind: 'idle' };
    }
    this.view = v;
    this.say = null;
    // Left through the page (Practise, a take, a file): the hash that opened Progress no longer says what shows.
    if (was === 'progress' && location.hash === PROGRESS_HASH) history.replaceState(history.state, '', location.pathname + location.search);
    // Opened from the page: the URL says so, as its own history entry, so a reload keeps Progress and Back returns.
    if (v === 'progress' && location.hash !== PROGRESS_HASH) history.pushState(history.state, '', PROGRESS_HASH);
    this.renderPanel();
    this.render();
    // The control that had the keyboard went with the panel: give it to the panel's own button, not the page.
    if (v === 'play' && was !== 'play' && (panelFocus || document.activeElement === document.body || document.activeElement === this.shell.main)) this.panelButton(was)?.focus();
  }

  /**
   * The shell renders the view nav once and has no call to change the current link, so Practice marks it itself
   * (renderNav). The links get ids so a closing panel can give the keyboard back to its link (panelButton).
   */
  private navLinks() {
    const link = (href: string) => this.shell.root.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
    const practise = link(VIEWS[0].href);
    const progress = link(VIEWS[1].href);
    if (!practise || !progress) return;
    practise.id = 'nav-practise';
    progress.id = 'nav-progress';
    this.nav = { practise, progress };
    const go = (v: View) => (ev: MouseEvent) => {
      // A link opened in a new tab or window goes there; this page stays as it is.
      if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      if (this.transport.running) return;
      this.showView(v);
    };
    practise.addEventListener('click', go('play'));
    progress.addEventListener('click', go('progress'));
    // Typing or going back to the hash: the panel follows it, as a click would. Only a move to or from #progress
    // counts: other hashes (the shell's skip link to #main) leave the view as it is.
    window.addEventListener('hashchange', (ev) => {
      const from = new URL(ev.oldURL).hash;
      const to = new URL(ev.newURL).hash;
      if (to !== PROGRESS_HASH && !(from === PROGRESS_HASH && to === '')) return;
      // A take keeps the page as it is, so the URL goes back to what it shows.
      if (this.transport.running) {
        history.replaceState(history.state, '', ev.oldURL);
        return;
      }
      if (to === PROGRESS_HASH) this.showView('progress');
      else if (this.view === 'progress') this.showView('play');
    });
  }

  /** Progress is current while its panel shows; every other panel is part of the Practise page. */
  private renderNav() {
    if (!this.nav) return;
    const progress = this.view === 'progress';
    for (const [a, on] of [[this.nav.practise, !progress], [this.nav.progress, progress]] as const) {
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    // A take keeps the page as it is: the panels' buttons are disabled meanwhile, and so is the Progress link.
    if (this.transport.running) this.nav.progress.setAttribute('aria-disabled', 'true');
    else this.nav.progress.removeAttribute('aria-disabled');
  }

  /** Rebuilt only when its content changes (not on every render), so a running storage view or replay stays put. */
  private renderPanel() {
    const el = this.els?.panel;
    if (!el) return;
    const focused = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) && document.activeElement.id ? document.activeElement.id : null;
    el.hidden = this.view === 'play';
    if (this.view === 'calibrate') this.renderCalibrate(el);
    else if (this.view === 'progress') this.renderProgress(el);
    else if (this.view === 'packs') {
      this.packs ??= loadPacks(bundledPacks());
      el.replaceChildren(
        ...packsPanel({
          loaded: this.packs,
          filter: this.packFilter,
          message: this.packMessage,
          disabled: this.transport.running,
          onFilter: (f) => {
            this.packFilter = f;
            this.renderPanel();
          },
          onOpen: (l) => (this.exercisesOpening = Promise.all([this.exercisesOpening, this.openExercise(l)])),
          onClose: () => this.showView('play'),
        }),
      );
    } else el.replaceChildren();
    if (focused) document.getElementById(focused)?.focus();
  }

  /**
   * The start card (ui-conventions §3.8): what you get, three steps naming the controls, the zero-setup start first,
   * then the way in from a file. It shows until there is a part (or the grid) to play; updated in place, so a button
   * keeps the keyboard across renders.
   */
  private renderStart(show: boolean) {
    this.els.start.hidden = !show;
    if (!show) return;
    const content = this.startContent();
    if (this.startCard) this.startCard.update(content);
    else {
      this.startCard = stateCard(content);
      this.els.start.append(this.startCard.el);
    }
  }

  private startContent(): StateCardContent {
    const disabled = this.transport.running;
    // With no exercise to open (no pack could be read), the zero-setup start is left out rather than doing nothing.
    const demo = this.demoExercise();
    return {
      id: 'start-card',
      heading: 'Open a part to practise.',
      steps: [
        'Open a part with Open… (a MIDI file from this computer or the shelf, or an exercise from Exercise packs…), or choose Groove to play against the grid.',
        'In the part bar, set the track you play to Play; the other tracks play along as Backing.',
        'Press Play (Space) and play along: each take’s score shows in the Take panel.',
      ],
      buttons: [
        ...(demo ? [{ id: 'try-demo', label: 'Try a demo exercise', disabled, onClick: () => this.tryDemo() }] : []),
        { id: 'start-open', label: 'Open a MIDI file…', disabled, onClick: () => this.openCtl.pick() },
      ],
      link: { label: 'Use your own device', onClick: () => this.chip.open() },
      note: 'You can also drop a .mid file anywhere on this page.',
    };
  }

  /** The zero-setup start: the first exercise of the first pack, played by the demo player. */
  private tryDemo() {
    const demo = this.demoExercise();
    if (!demo) return;
    this.chip.setSelection({ inputs: [this.player.id] });
    this.exercisesOpening = Promise.all([this.exercisesOpening, this.openExercise(demo)]);
  }

  /** The first exercise of the first pack, as the Packs panel lists them with no filter; null when there is none. */
  private demoExercise(): Listed | null {
    this.packs ??= loadPacks(bundledPacks());
    const pack = this.packs.packs[0];
    const exercise = pack?.pack.exercises[0];
    return pack && exercise ? { pack, exercise } : null;
  }

  /** Opens the Packs panel; opened, the keyboard goes to its first filter. */
  private openPacks() {
    this.packMessage = null;
    this.showView('packs');
    document.getElementById('pack-filter')?.focus();
  }

  /**
   * A pack exercise as the part to practise: its MIDI file with its part playing, its mode, and the tempo % that
   * plays it at its start tempo (100 % for the built-in packs, which are written at their start tempo).
   */
  private async openExercise({ pack, exercise }: Listed) {
    const open = ++this.opens;
    let bytes: Uint8Array;
    try {
      bytes = await pack.midi(exercise.file);
    } catch (err) {
      if (open !== this.opens) return;
      this.packMessage = `Could not open ${exercise.title}: ${errText(err)}`;
      this.renderPanel();
      return;
    }
    // Something else was opened while the file loaded: that stays open.
    if (open !== this.opens) return;
    const song = await this.openBytes(bytes, exercise.title, exercise.part);
    if (!song || this.song !== song) return;
    const set = exerciseSettings(exercise, song.tempo[0].bpm);
    this.tempoPct = set.tempoPct;
    if (this.mode !== set.mode) {
      this.mode = set.mode;
      this.partChanged();
    } else this.render();
    // Ready to play: the keyboard goes to Play.
    const active = document.activeElement;
    if (!active || active === document.body || active === this.openCtl.button) document.getElementById('play')?.focus();
  }

  // ------------------------------------------------------------------ calibration (§9.6)

  private renderCalibrate(el: HTMLElement) {
    const input = this.hub.input(this.inputId);
    const st = this.tapState;
    const info = this.setupInfo;
    const timing: string[] = [];
    if (info?.roundTripMs !== undefined) timing.push(`MIDI round trip ${info.roundTripMs.toFixed(1)} ms`);
    if (info?.floorMs !== undefined) timing.push(`precision floor ${info.floorMs.toFixed(2)} ms`);
    let status: HTMLElement;
    if (st.kind === 'running') status = h('p', { id: 'tap-status', role: 'status' }, `Tap along… ${st.taps} ${st.taps === 1 ? 'tap' : 'taps'} so far.`);
    else if (st.kind === 'done' && st.result.latencyMs === null)
      status = h('p', { id: 'tap-status', role: 'status', class: 'note warn' }, st.result.tapped === 0 ? `No tap arrived from ${input?.name ?? 'the input'}: nothing was saved. Check the input and try again.` : st.result.refused ?? '');
    else if (st.kind === 'done')
      status = h('p', { id: 'tap-status', role: 'status' }, `Saved: ${Math.round(st.result.latencyMs!)} ms, the median of ${st.result.tapped} of ${TAP_CLICKS} clicks with a tap.`);
    else if (st.kind === 'error') status = h('p', { id: 'tap-status', role: 'status', class: 'note warn' }, st.text);
    else status = h('p', { id: 'tap-status', role: 'status' });
    const running = st.kind === 'running';
    el.replaceChildren(
      ...nodes(
        h('h2', {}, 'Latency calibration'),
        h(
          'p',
          {},
          `Tap along with ${TAP_CLICKS} clicks on any key or pad of `,
          h('strong', {}, input?.name ?? 'the chosen input'),
          '. The middle offset of your taps is saved with this setup as the delay of your audio output, and subtracted from every take played with browser sound.',
        ),
        h(
          'dl',
          { class: 'kv' },
          h('dt', {}, 'Setup'),
          h('dd', {}, info ? info.name : 'None yet: calibrating saves one for this browser.'),
          h('dt', {}, 'Audio output'),
          h('dd', { id: 'tap-current' }, this.latencyMs === null ? 'Not calibrated' : `calibrated: ${Math.round(this.latencyMs)} ms`),
          h('dt', {}, 'From Timing'),
          h('dd', { class: 'small' }, timing.length ? `${timing.join(', ')} (shown only; Practice does not use them in the score)` : 'Not measured yet. Timing measures the MIDI side of a setup; the audio side is measured here.'),
        ),
        this.setupProblem ? h('p', { class: 'note warn' }, this.setupProblem) : null,
        status,
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn primary', type: 'button', id: 'tap-start', disabled: running || !input || this.transport.running, onclick: () => this.startTap() }, this.latencyMs === null && st.kind === 'idle' ? 'Start' : 'Retake'),
          running ? h('button', { class: 'btn', type: 'button', id: 'tap-cancel', onclick: () => this.cancelTap() }, 'Cancel') : null,
          h('button', { class: 'btn', type: 'button', id: 'tap-clear', disabled: running || this.latencyMs === null, onclick: () => void this.clearLatency() }, 'Clear calibration'),
          h('button', { class: 'btn', type: 'button', id: 'tap-done', onclick: () => this.showView('play') }, 'Done'),
        ),
      ),
    );
  }

  private startTap() {
    if (this.transport.running || this.tapTest) return;
    const input = this.hub.input(this.inputId);
    const sound = this.sound();
    // The simulated tapper hears every click as the player would, its delay late.
    const tapper = this.tapper && input === this.tapper.input ? this.tapper : null;
    this.tapState = { kind: 'running', taps: 0 };
    this.tapTest = new TapTest({
      clock: this.clock,
      input,
      click: (t, accent) => {
        sound?.click(t, accent);
        tapper?.click(t, accent);
      },
      onTap: (n) => {
        this.tapState = { kind: 'running', taps: n };
        this.renderPanel();
      },
      onDone: (r) => void this.tapDone(r),
    });
    this.renderPanel();
  }

  private cancelTap() {
    this.tapTest?.cancel();
    this.tapTest = null;
    this.tapState = { kind: 'idle' };
    this.renderPanel();
  }

  private async tapDone(r: TapResult) {
    this.tapTest = null;
    if (r.latencyMs === null) {
      this.tapState = { kind: 'done', result: r, saved: false };
      this.renderPanel();
      return;
    }
    const v = r.latencyMs;
    try {
      await this.saveLatency((s) => {
        s.audioLatencyMs = v;
      });
      this.tapState = { kind: 'done', result: r, saved: true };
    } catch (err) {
      this.tapState = { kind: 'error', text: `The calibration could not be saved: ${errText(err)}` };
    }
    await this.loadSetup();
    this.renderPanel();
  }

  private async clearLatency() {
    try {
      await this.saveLatency((s) => {
        delete s.audioLatencyMs;
      });
      this.tapState = { kind: 'idle' };
    } catch (err) {
      this.tapState = { kind: 'error', text: `The calibration could not be cleared: ${errText(err)}` };
    }
    await this.loadSetup();
  }

  /** Changes the current setup; without one, saves a new setup for this browser and makes it current (Core spec §4.3). */
  private async saveLatency(change: (s: Setup) => void) {
    const current = await currentSetup();
    if (current) {
      await updateSetup(current.id, change);
      return;
    }
    const s = newSetup('');
    s.name = `${s.browser} on ${s.os}`;
    change(s);
    await saveSetup(s, { makeCurrent: true });
  }

  // ------------------------------------------------------------------ progress (§10), exports and import (§12)

  private renderProgress(el: HTMLElement) {
    const piece = this.pieceName();
    const reminder = h('div', { class: 'reminder' });
    const storage = h('div', { class: 'storage' });
    const message = h('p', { id: 'progress-message', role: 'status', class: this.say?.error ? 'note warn' : 'small' }, this.say?.text ?? '');
    const body: HTMLElement[] =
      this.historyKey() === null
        ? [h('p', { class: 'dim', id: 'progress-line' }, this.song ? 'Reading this piece’s history…' : 'Open a piece, or choose the Groove mode, to see its progress.')]
        : progressSection(this.history, this.fullTakes, { replay: (t) => this.showReplay(t) });
    el.replaceChildren(
      ...nodes(
        h('h2', {}, piece ? `Progress: ${piece}` : 'Progress'),
        message,
        ...body,
        this.replay ? this.replaySection(this.replay) : null,
        h('h3', {}, 'Export and import'),
        h(
          'div',
          { class: 'actions' },
          h(
            'label',
            { class: 'check', title: 'Each download as a ZIP, so it can be attached to a GitHub issue' },
            h('input', { type: 'checkbox', id: 'as-zip', checked: this.asZip, onchange: (ev: Event) => (this.asZip = (ev.target as HTMLInputElement).checked) }),
            'Download as .zip',
          ),
          h('button', { class: 'btn', type: 'button', id: 'export-progress', onclick: () => void this.exportProgress() }, 'Export all progress (.mtprogress)'),
          h('button', { class: 'btn', type: 'button', id: 'import-progress', onclick: () => this.els.importFile.click() }, 'Import progress…'),
        ),
        h('p', { class: 'small dim' }, 'Progress lives only in this browser. Export it to keep a copy or to carry it to another computer; importing adds takes you don’t have yet.'),
        reminder,
        storage,
      ),
    );
    exportReminderBanner(reminder, 'practice', () => this.exportProgress());
    mountStorageView(storage, {
      ns: 'practice',
      onDeleted: () => {
        this.historyProblem = null;
        this.settingsProblem = null;
        this.replay = null;
        this.say = { text: 'Your practice history was deleted from this browser.', error: false };
        void this.loadHistory();
      },
    });
    if (this.replay) this.paintReplay();
  }

  private showReplay(t: FullTake) {
    this.replay = t;
    this.renderPanel();
    document.getElementById('replay')?.scrollIntoView({ block: 'nearest' });
  }

  private replaySection(t: FullTake): HTMLElement {
    const n = (this.history?.takes.findIndex((x) => x.id === t.id) ?? -1) + 1;
    const r = judgeData(t.data, t.strictness, t.drums);
    const close = h('button', { class: 'btn small', type: 'button', id: 'replay-close', onclick: () => ((this.replay = null), this.renderPanel()) }, 'Close replay');
    const head = h('div', { class: 'replay-head' }, h('h3', {}, `Replay: ${takeName(n, t)}`), close);
    const canvas = h('canvas', { id: 'replay-canvas', role: 'img', 'aria-label': 'Your notes (filled) over the expected ones (outlined), joined by their offsets; the table below lists every note.' });
    if (isWaitResult(r)) {
      // Wait mode: every played note with what it did, in the order it was stepped (as it arrived).
      const played = waitNotes(r, t.data.latencyMs);
      const names = this.groupNames(played.map((p) => p.key));
      const did = { partial: 'part of the chord', advance: 'completed the chord', wrong: 'wrong note', repeat: 'played again', done: 'after the last chord', filtered: 'dropped (double trigger or crosstalk)' } as const;
      return h(
        'section',
        { id: 'replay' },
        head,
        h('p', { class: 'small dim' }, 'Wait mode judges no timing: your notes are shown as you played them, playback waited for you.'),
        h('div', { class: 'replay-scroll' }, canvas),
        h(
          'div',
          { class: 'replay-table' },
          h(
            'table',
            { class: 'data', id: 'replay-offsets' },
            h('caption', {}, 'Your notes'),
            h('thead', {}, h('tr', {}, ...['#', 'Time', names.drums || t.drums ? 'Voice' : 'Note', 'What it did'].map((c) => h('th', { scope: 'col' }, c)))),
            h(
              'tbody',
              {},
              ...played.map((p, i) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'num' }, String(i + 1)),
                  h('td', { class: 'num' }, `${(p.t / 1000).toFixed(2)} s`),
                  h('td', {}, names.drums || t.drums ? names.nameOf(p.key) : noteName(p.key)),
                  h('td', {}, did[p.event]),
                ),
              ),
            ),
          ),
        ),
      );
    }
    const names = this.groupNames(r.notes.map((x) => x.expected.key));
    const offset = (ms: number | null) => (ms === null ? 'missed' : Math.round(ms) === 0 ? 'on time' : ms > 0 ? `${Math.round(ms)} ms late` : `${Math.round(-ms)} ms early`);
    return h(
      'section',
      { id: 'replay' },
      head,
      h('div', { class: 'replay-scroll' }, canvas),
      h('p', { class: 'small dim' }, `Filled: your notes. Outlined: the expected notes; a line joins each pair across its offset. ${r.extras.length ? `${r.extras.length} extra ${r.extras.length === 1 ? 'note' : 'notes'} outlined in red.` : 'No extra notes.'}`),
      h(
        'div',
        { class: 'replay-table' },
        h(
          'table',
          { class: 'data', id: 'replay-offsets' },
          h('caption', {}, 'Offsets'),
          h('thead', {}, h('tr', {}, ...['Bar', 'Beat', names.drums ? 'Voice' : 'Note', 'Grade', 'Offset'].map((c) => h('th', { scope: 'col' }, c)))),
          h(
            'tbody',
            {},
            ...r.notes.map((x) =>
              h(
                'tr',
                {},
                h('td', { class: 'num' }, String(x.expected.bar)),
                h('td', { class: 'num' }, x.expected.beatPos === undefined ? '' : String(Math.round(x.expected.beatPos * 100) / 100)),
                h('td', {}, names.nameOf(x.expected.key)),
                h('td', {}, GRADE_NAMES[x.grade]),
                h('td', { class: 'num' }, offset(x.offsetMs)),
              ),
            ),
          ),
        ),
      ),
    );
  }

  private paintReplay() {
    const t = this.replay;
    const canvas = document.getElementById('replay-canvas') as HTMLCanvasElement | null;
    if (!t || !canvas) return;
    const r = judgeData(t.data, t.strictness, t.drums);
    const played = playedNotes(t);
    const names = this.groupNames([...played.map((p) => p.key), ...(isWaitResult(r) ? [] : r.notes.map((x) => x.expected.key))]);
    drawReplay(canvas, {
      notes: isWaitResult(r) ? [] : r.notes,
      extras: isWaitResult(r) ? [] : r.extras,
      played,
      bars: takeBars(t, played.reduce((m, p) => Math.max(m, p.end), 0)),
      nameOf: names.drums || t.drums ? names.nameOf : (k) => noteName(Number(k)),
    });
  }

  /** File name stem of the piece: its file name without the extension. */
  private stem(): string {
    return safeName(this.pieceName().replace(/\.midi?$/i, ''));
  }

  /**
   * The take Export saves: the one replayed in Progress, else the latest kept take of this piece (the one the take
   * panel shows after playing). Its name is the one Progress lists it under.
   */
  private exportTake(): { take: FullTake; name: string; replayed: boolean } | null {
    // History still being read for another piece: nothing of this piece to save yet.
    if (this.loadedKey === null || this.loadedKey !== this.historyKey()) return null;
    // The replay counts while Progress shows it; back at play, the take you just played is the one meant.
    const replayed = this.view === 'progress' && !!this.replay;
    const take = (replayed ? this.replay : null) ?? this.fullTakes[this.fullTakes.length - 1] ?? null;
    if (!take) return null;
    const n = (this.history?.takes.findIndex((x) => x.id === take.id) ?? -1) + 1;
    return { take, name: takeName(n, take), replayed };
  }

  /** Export's items (ui-conventions §8.3 #6), asked on every opening. */
  private exportItems(): ExportItem[] {
    const target = this.exportTake();
    const why = this.transport.running
      ? NOT_DURING_TAKE
      : target
        ? null
        : this.last && this.historyProblem
          ? `This take was not kept in this browser: ${this.historyProblem}`
          : 'No take yet: play one first.';
    // Which take the items save, as Progress names it.
    const note = target ? `${target.name}${target.replayed ? ', replayed in Progress' : ''}` : undefined;
    const t = target?.take;
    const base = target ? `${this.stem()} ${target.name.replace(/ · /g, ' ')}` : '';
    const r = () => judgeData(t!.data, t!.strictness, t!.drums);
    return [
      { id: 'export-midi', label: 'Take as MIDI file', why, note, run: () => this.save(`${base}.mid`, takeMidi(t!, this.pieceName()), 'audio/midi') },
      { id: 'export-csv', label: 'Take as CSV', why, run: () => this.save(`${base}.csv`, takeCsv(r(), t!), 'text/csv') },
      { id: 'export-json', label: 'Take as JSON', why, run: () => this.save(`${base}.json`, takeJson(r(), t!, this.pieceName()), 'application/json') },
      { id: 'export-shelf', label: 'Put take on shelf', why, put: () => ({ name: `${base}.mid`, source: 'practice', data: takeMidi(t!, this.pieceName()) }) },
    ];
  }

  /** A download, or the same file inside a ZIP when "Download as .zip" is ticked (Core spec §9). */
  private async save(name: string, data: Uint8Array | string, type: string) {
    if (!this.asZip) {
      download(data, name, type);
      return;
    }
    download(await zipFiles([{ name, data }]), `${name.replace(/\.[^.]+$/, '')}.zip`, 'application/zip');
  }

  async exportProgress() {
    try {
      const data = await readAll();
      const stamp = new Date().toISOString().slice(0, 10);
      await this.save(`Practice progress ${stamp}.mtprogress`, progressFile(data), 'application/json');
      await noteExport('practice');
      this.say = { text: `Exported ${data.pieces.length} ${data.pieces.length === 1 ? 'piece' : 'pieces'}.`, error: false };
    } catch (err) {
      this.say = { text: `Progress could not be exported: ${errText(err)}`, error: true };
    }
    if (this.view === 'progress') this.renderPanel();
  }

  /** A `.mtprogress` file, or a ZIP holding one, from another machine (§12). */
  async importProgress(f: File) {
    try {
      let text: string;
      if (/\.zip$/i.test(f.name)) {
        const inside = (await unzipFiles(new Uint8Array(await f.arrayBuffer()))).find((x) => /\.mtprogress$/i.test(x.name));
        if (!inside) throw new ProgressError('This ZIP holds no .mtprogress file.');
        text = new TextDecoder().decode(inside.bytes);
      } else text = await f.text();
      const n = await mergeAll(parseProgress(text));
      this.say = { text: `Imported ${f.name}: ${n.pieces} ${n.pieces === 1 ? 'piece' : 'pieces'}, ${n.takes} new ${n.takes === 1 ? 'take' : 'takes'}.`, error: false };
      this.historyProblem = null;
      await this.loadHistory();
    } catch (err) {
      this.say = { text: `${f.name} was not imported: ${errText(err)}`, error: true };
    }
    if (this.view === 'progress') this.renderPanel();
  }

  // ------------------------------------------------------------------ the overview strip

  private stripEvents() {
    const { strip, bars } = this.els;
    const barUnder = (ev: PointerEvent) => {
      const r = bars.getBoundingClientRect();
      return barAt(ev.clientX, r.left, r.width, this.barCount());
    };
    bars.addEventListener('pointerdown', (ev) => {
      if (!this.song || this.transport.running || ev.button !== 0) return;
      ev.preventDefault();
      strip.focus();
      const b = barUnder(ev);
      this.loopSel = { anchor: b, cursor: b };
      this.dragging = true;
      bars.setPointerCapture(ev.pointerId);
      this.renderStrip();
    });
    bars.addEventListener('pointermove', (ev) => {
      if (!this.dragging || !this.loopSel) return;
      const b = barUnder(ev);
      if (b === this.loopSel.cursor) return;
      this.loopSel = { ...this.loopSel, cursor: b };
      this.renderStrip();
    });
    const end = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.setLoop(true);
    };
    bars.addEventListener('pointerup', end);
    bars.addEventListener('pointercancel', end);
  }

  /** The playhead on the strip, moved every frame of a take. */
  private paintHead(pos: number) {
    const song = this.song;
    const head = this.els.head;
    if (!song || !this.transport.running) {
      head.hidden = true;
      return;
    }
    const count = this.barCount();
    const end = this.loopSpan({ from: count - 1, to: count - 1 }).end;
    head.hidden = false;
    head.style.left = `${(stripPosition(pos, song.barStarts, count, end) * 100).toFixed(3)}%`;
  }

  // ------------------------------------------------------------------ drawing

  private loop() {
    if (this.frameId !== null) return;
    const tick = () => {
      this.frameId = null;
      this.paint();
      if (this.transport.running) this.frameId = requestAnimationFrame(tick);
    };
    this.frameId = requestAnimationFrame(tick);
  }

  private paint() {
    const c = this.els?.canvas;
    if (!c) return;
    const score = this.mainView === 'notation' && this.notation.ready;
    c.hidden = score;
    this.notation.el.hidden = !score;
    if (score) {
      const now = this.transport.running ? this.transport.position(this.clock.now()) : this.restAt;
      this.paintHead(now);
      const running = this.transport.running;
      const loop = running || !this.restPlain ? (this.transport.setup?.loop ?? null) : null;
      const follow = running || this.homeScroll;
      this.homeScroll = false;
      const frame = running ? this.transport.frame(now, -Infinity, Infinity) : this.restFrame(now, -Infinity, Infinity);
      this.notation.paint(frame, loop ? { start: loop.start, end: loop.end } : null, follow);
      return;
    }
    const w = this.els.stage.clientWidth;
    const hgt = this.els.stage.clientHeight;
    if (!w || !hgt) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hgt * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(hgt * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${hgt}px`;
    }
    if (this.columnsWidth !== w) this.layoutColumns();
    const ctx = c.getContext('2d');
    if (!ctx) return;
    this.palette ??= readPalette(this.shell.root);
    const look = this.lookAheadS * 1000;
    const now = this.transport.running ? this.transport.position(this.clock.now()) : this.restAt - look * 0.1;
    this.paintHead(now);
    const frame = this.transport.running ? this.transport.frame(now, now - 2000, now + look) : this.restFrame(now, now - 2000, now + look);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, w, hgt, frame, { columns: this.columns, lookAheadMs: look, drums: !!this.song && this.drums, laneNames: this.laneNames, palette: this.palette });
  }

  // ------------------------------------------------------------------ rendering

  render() {
    if (!this.els) return;
    // Controls are rebuilt: keep keyboard focus on the same control (Core spec §7).
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.id ? document.activeElement.id : null;
    this.renderTop();
    this.renderNav();
    this.renderNotice();
    this.renderStrip();
    this.renderPart();
    this.renderState();
    this.renderTake();
    this.renderStatus();
    if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus();
    // Stop is disabled once the take is over, however it ended: the keyboard stays in the transport, on Play.
    if (focused === 'stop' && document.activeElement?.id !== 'stop') document.getElementById('play')?.focus();
    this.paint();
  }

  /** Status bar: the input and the piece's size, and the keys that matter now (ui-conventions §2.6). */
  private renderStatus() {
    const input = this.hub.input(this.inputId);
    this.shell.setContext([`Input: ${input?.name ?? 'none'}`, ...(this.song ? [[{ num: String(this.barCount()) }, ' bars'] as const] : [])]);
    this.keys.hints(this.hintIds());
  }

  /** The keys that matter now (ui-conventions §2.6): 2–4 of them, or none; each runs in this state. */
  private hintIds(): string[] {
    if (this.transport.running) return ['play', 'restart'];
    // As play() decides: nothing to play (no file and no grid, no notes on the track) or a tap test under way.
    const play = this.canPlay() && !this.tapTest ? ['play', 'restart'] : [];
    const loop = this.song ? ['loop'] : [];
    // Wait mode is for Notes and timing only (setWait).
    const wait = this.song && this.mode === 'notes' ? ['wait'] : [];
    // At most four: the metronome goes first when the others fill them; alone it is not worth a hint.
    const ids = [...play, ...loop, ...wait, 'metronome'].slice(0, 4);
    return ids.length < 2 ? [] : ids;
  }

  private renderTop() {
    const running = this.transport.running;
    // The ports can't change under a take (ui-conventions §3.2).
    this.chip.setBusy(running);
    const field = (label: string, id: string, control: HTMLElement) => h('div', { class: 'field' }, h('label', { for: id }, label), control);
    this.renderCalibration();
    this.openCtl.button.disabled = running;
    this.settings.refresh();
    this.exportCtl.refresh();
    // ui-conventions §2.3's group order: transport · speed · practice aids · Practice's own; Open… and ⚙ stay after
    // the spacer.
    this.toolLeft.replaceChildren(...nodes(
      this.transportBox(),
      h('span', { class: 'sep' }),
      this.tempoField(),
      h('span', { class: 'sep' }),
      this.linked('metronome', h(
        'button',
        {
          class: 'btn',
          type: 'button',
          id: 'metronome',
          'aria-pressed': String(this.metronome),
          disabled: running,
          onclick: () => {
            this.metronome = !this.metronome;
            this.render();
          },
        },
        'Metronome',
      ), 'Metronome'),
      field(
        'Count-in',
        'count-in',
        select(
          [
            ['0', 'None'],
            ['1', '1 bar'],
            ['2', '2 bars'],
          ],
          String(this.countIn),
          (v) => (this.countIn = Number(v)),
          { id: 'count-in', disabled: running },
        ),
      ),
      h('span', { class: 'sep' }),
      ...this.practiceGroup(),
    ));
  }

  /** The calibration line in the MIDI popover: needed only with the browser's sound (§9.6). */
  private renderCalibration() {
    const browser = this.outputId === BROWSER;
    const b = this.calBadge;
    b.hidden = !browser;
    b.className = this.latencyMs === null ? 'badge warn' : 'badge';
    b.textContent = this.latencyMs === null ? 'Not calibrated' : `calibrated: ${Math.round(this.latencyMs)} ms`;
    b.title = this.latencyMs === null ? 'No latency calibration for this setup yet: offsets include the delay of your audio output.' : '';
    const c = this.calButton;
    c.disabled = this.transport.running || !browser;
    c.setAttribute('aria-pressed', String(this.view === 'calibrate'));
    c.title = browser ? 'Tap along with 16 clicks to measure the delay of your audio output' : 'Needed only with browser sound: MIDI gear plays what it receives without the browser’s audio delay';
  }

  /** The ⚙ popover (ui-conventions §8.3 #1): Strictness, Grid (Groove), Speed trainer and Clock. Changes apply at once. */
  private settingsItems(): SettingsItem[] {
    const running = this.transport.running;
    const waitOn = !!this.song && this.wait && this.mode === 'notes';
    const pick = (id: string, options: [string, string][], value: string, set: (v: string) => void) => select(options, value, (v) => {
      set(v);
      this.render();
    }, { id, disabled: running });
    const check = (id: string, checked: boolean, disabled: boolean, set: (on: boolean) => void) =>
      h('input', { type: 'checkbox', id, checked, disabled, onchange: (ev: Event) => {
        set((ev.target as HTMLInputElement).checked);
        this.render();
      } }) as HTMLInputElement;
    const items: SettingsItem[] = [
      { kind: 'control', label: 'Strictness', control: pick('strictness', [['relaxed', 'Relaxed'], ['normal', 'Normal'], ['strict', 'Strict']], this.strictness, (v) => this.setStrictness(v as Strictness)), why: running ? NOT_DURING_TAKE : undefined },
    ];
    if (this.grid)
      items.push({
        kind: 'control',
        label: 'Grid',
        control: pick('subdivision', [['8th', '8ths'], ['16th', '16ths'], ['triplet', 'Triplets']], this.subdivision, (v) => {
          this.subdivision = v as Subdivision;
          void this.loadHistory();
        }),
        why: running ? NOT_DURING_TAKE : undefined,
      });
    items.push({
      kind: 'control',
      label: 'Speed trainer',
      control: check('trainer', this.trainer, running || !this.loopOn, (on) => (this.trainer = on)),
      why: running ? NOT_DURING_TAKE : this.loopOn ? `After a pass scoring 90 or more the speed goes up ${TEMPO_STEP_PCT}% until 100%.` : 'Needs Loop on.',
    });
    // Wait mode holds the timeline for as long as you take: there is no steady clock to send.
    const clockWhy = running ? NOT_DURING_TAKE : this.outputId === BROWSER ? 'Needs a MIDI output: choose one in the MIDI popover.' : waitOn ? 'No clock in wait mode: playback waits for you.' : 'Sends MIDI clock and Start/Stop on the output, so a drum machine or sequencer follows.';
    items.push({
      kind: 'control',
      label: 'Clock',
      control: check('send-clock', this.sendClock && !waitOn, running || this.outputId === BROWSER || waitOn, (on) => {
        this.sendClock = on;
        this.clockFor = this.hub.output(this.outputId)?.name ?? null;
      }),
      why: clockWhy,
    });
    return items;
  }

  /** Links a control to its key (title and aria-keyshortcuts, §4) and returns it, for building in place. */
  private linked<T extends HTMLElement>(id: string, el: T, title: string): T {
    this.keys.link(id, el, title);
    return el;
  }

  /** The transport buttons in their own box, which stays across renders (registerKeys knows it). */
  private transportBox(): HTMLElement {
    this.transportEl.replaceChildren(...this.transportGroup().filter((x): x is HTMLElement => !!x));
    return this.transportEl;
  }

  /** Play, Stop and Loop as icon buttons (ui-conventions §3.4), then the looped bars as a readout. */
  private transportGroup(): (HTMLElement | null)[] {
    const running = this.transport.running;
    const song = !!this.song;
    const icon = (b: HTMLElement, svg: string) => {
      b.innerHTML = svg;
      return b;
    };
    const play = icon(
      h('button', {
        class: 'btn tbtn',
        type: 'button',
        id: 'play',
        'aria-label': 'Play',
        'aria-pressed': String(running),
        disabled: !running && !this.canPlay(),
        onclick: () => (running ? this.stop() : this.play()),
      }),
      ICON.play,
    );
    const stop = icon(
      h('button', {
        class: 'btn tbtn',
        type: 'button',
        id: 'stop',
        'aria-label': 'Stop',
        disabled: !running,
        onclick: () => this.stop(),
      }),
      ICON.stop,
    );
    const loop = icon(
      h('button', {
        class: 'btn tbtn',
        type: 'button',
        id: 'loop',
        'aria-label': 'Loop',
        'aria-pressed': String(this.loopOn),
        disabled: running || !song,
        onclick: () => this.setLoop(!this.loopOn),
      }),
      ICON.loop,
    );
    this.keys.link('play', play, 'Play / stop');
    this.keys.link('escape', stop, 'Stop');
    this.keys.link('loop', loop, 'Loop (L): the bars chosen on the overview strip, all bars when none are chosen');
    const range = song && this.loopOn ? h('span', { class: 'small num', id: 'loop-range' }, rangeText(this.loopRange())) : null;
    return [play, stop, loop, range];
  }

  /** Practice's own controls: Mode, Wait (§8) and how the part is shown (§7). */
  private practiceGroup(): (HTMLElement | null)[] {
    const running = this.transport.running;
    const song = !!this.song;
    const timing = this.mode === 'timing';
    const seg = (label: string, extra: Record<string, string>, ...buttons: HTMLElement[]) => h('div', { class: 'seg', role: 'group', 'aria-label': label, ...extra }, ...buttons);
    const modeButton = (m: Mode, label: string) =>
      h(
        'button',
        {
          type: 'button',
          id: `mode-${m}`,
          'aria-pressed': String(this.mode === m),
          disabled: running,
          onclick: () => {
            if (this.mode === m) return;
            this.mode = m;
            this.last = null;
            this.partChanged();
          },
        },
        label,
      );
    const viewButton = (v: MainView, label: string, title: string) =>
      this.linked('view', h('button', { type: 'button', id: `view-${v}`, 'aria-pressed': String(this.mainView === v), onclick: () => this.setMainView(v) }, label), title);
    const why = timing && song ? h('span', { class: 'small dim', id: 'wait-why' }, 'Wait needs Notes and timing: Groove mode judges only when you play.') : null;
    return [
      seg('Mode', {}, modeButton('notes', 'Notes and timing'), modeButton('timing', 'Groove')),
      this.linked('wait', h(
        'button',
        {
          class: 'btn',
          type: 'button',
          id: 'wait',
          'aria-pressed': String(this.wait && !timing),
          disabled: running || !song || timing,
          'aria-describedby': why ? 'wait-why' : undefined,
          onclick: () => this.setWait(!this.wait),
        },
        'Wait',
      ), 'Wait (W): playback stops at each chord until you play it; scores notes only'),
      why,
      seg(
        'View',
        {},
        viewButton('falling', 'Falling notes', 'Show the part as falling notes (V switches back and forth)'),
        viewButton('notation', 'Notation', 'Show the part as notation instead of falling notes (V switches back and forth)'),
      ),
    ];
  }

  private tempoField(): HTMLElement {
    const input = h('input', {
      type: 'number',
      id: 'tempo',
      class: 'num',
      min: TEMPO_MIN_PCT,
      max: TEMPO_MAX_PCT,
      step: TEMPO_STEP_PCT,
      value: this.tempoPct,
      disabled: this.tempoLocked,
      'aria-label': 'Speed (% of the file’s tempo)',
    });
    this.keys.link('speed', input, this.transport.running ? 'Applies from the next pass' : 'Speed of the whole take, as a share of the file’s tempo: backing, click and the notes you play. Grading windows stay in ms.');
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (Number.isFinite(v)) this.setTempo(v);
      else this.render();
    });
    return h('div', { class: 'field' }, h('label', { for: 'tempo' }, 'Speed'), input, h('span', { class: 'small dim num', id: 'speed-bpm' }, speedText(this.tempoPct, this.speedBpm())));
  }

  /** BPM at the take's start (the loop's first bar, else bar 1) at the Speed %; null with nothing to play. */
  private speedBpm(): number | null {
    if (this.song) {
      const map = this.meterMap();
      return speedBpm(this.tempoPct, this.loopOn ? this.loopRange().from : 0, this.song.tempo, map, map[0].meter);
    }
    if (this.grid) return speedBpm(this.tempoPct, 0, [{ at: 0, bpm: GRID_BPM }], [], FOUR_FOUR);
    return null;
  }

  /** Audio output latency to subtract: only with the browser's sound; MIDI gear plays what it receives (§9.6). */
  private get audioLatencyMs(): number {
    return this.outputId === BROWSER ? (this.latencyMs ?? 0) : 0;
  }

  private setStrictness(s: Strictness) {
    this.strictness = s;
    this.saveSettings();
    if (this.last?.kind === 'take') {
      const r = this.transport.rejudge(s);
      if (r) this.last = { ...this.last, result: r };
      this.passes = this.transport.passReports();
    }
    this.render();
  }

  /**
   * The chip's ports (ui-conventions §3.2): the input judged and the output played to. The demo player plays until
   * you pick an input; an unplugged input reads as none, and the chip picks it again when it comes back.
   */
  private onMidiChange(sel: MidiChipSelection) {
    const input = sel.inputs[0] ?? null;
    const id = input?.id ?? '';
    // Another input chosen: the unplugged one's notice has done its work.
    if (input && id !== this.inputId && this.problem?.kind === 'unplugged') this.problem = null;
    this.inputId = id;
    this.outputId = sel.output?.id ?? BROWSER;
    // Clock belongs to the output it was turned on for: it waits while no output is in use (unplugged, or Choose…)
    // and goes on when that output is back; another output turns it off.
    if (sel.output && sel.output.name !== this.clockFor) this.sendClock = false;
    this.render();
  }

  private renderNotice() {
    const lines: HTMLElement[] = [];
    if (this.problem?.kind === 'unplugged')
      lines.push(
        notice(
          `${this.problem.name} was unplugged during the take`,
          'The take was stopped and not judged. Plug it back in and press Enter to play the take again, or choose another input.',
          true,
        ),
      );
    if (this.problem?.kind === 'file') lines.push(notice('This file cannot be played', this.problem.text, true));
    if (this.historyProblem) lines.push(notice('Practice history can’t be read', `${this.historyProblem} Until then, takes of this piece are not saved.`, true));
    if (this.settingsProblem) lines.push(notice('Saved settings of this file can’t be read', `${this.settingsProblem} Until then, part choices and strictness are not saved for this file.`, true));
    if (this.viewProblem) lines.push(notice('The page could not be updated during the take', `${this.viewProblem} The take went on; reload the page if what it shows looks wrong.`, true));
    if (this.storageWarn) lines.push(notice(this.storageWarn.startsWith('All Miditools') ? 'Storage nearly full' : 'Take not saved', this.storageWarn, true));
    this.shell.notice.replaceChildren(...lines);
  }

  private renderStrip() {
    const song = this.song;
    const strip = this.els.strip;
    if (!song) {
      this.els.bars.replaceChildren();
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    const count = this.barCount();
    const shades = this.last?.kind === 'take' && !this.grid ? barShades(this.last.result, count) : null;
    const sel = this.loopSel ? rangeOf(this.loopSel) : null;
    const loop = this.loopOn ? this.loopRange() : sel;
    // The bar a Shift-extended range grows from, marked so it is visible which end moves.
    const anchor = this.loopSel && this.loopSel.anchor !== this.loopSel.cursor ? this.loopSel.anchor : null;
    strip.setAttribute(
      'aria-label',
      `Overview of ${count} bars. ${loop ? `${this.loopOn ? 'Looping' : 'Chosen, not looping'}: ${rangeText(loop)}. ` : ''}${anchor !== null ? `Shift extends from bar ${anchor + 1}. ` : ''}Drag across bars or use the arrow keys (Shift to extend) to choose bars to loop; Escape clears.`,
    );
    strip.classList.toggle('looping', this.loopOn);
    this.els.bars.replaceChildren(
      ...Array.from({ length: count }, (_, i) => {
        const s = shades?.[i];
        const inLoop = !!loop && i >= loop.from && i <= loop.to;
        const el = h(
          'div',
          {
            class: 'ov-bar',
            title: s?.label ?? `Bar ${i + 1}`,
            'aria-label': s?.label ?? `Bar ${i + 1}`,
            role: 'img',
            'data-bar': i + 1,
            'data-missed': s?.missed ? 'yes' : undefined,
            'data-loop': inLoop ? (i === loop!.from && i === loop!.to ? 'only' : i === loop!.from ? 'first' : i === loop!.to ? 'last' : 'in') : undefined,
          },
          i % 4 === 0 ? h('span', { class: 'ov-num' }, String(i + 1)) : null,
          i === anchor ? h('span', { class: 'ov-anchor', 'aria-hidden': 'true' }) : null,
        );
        if (s && s.score !== null) el.style.setProperty('--q', String(Math.round(s.score)));
        if (s && s.score !== null) el.classList.add('judged');
        return el;
      }),
      this.els.head,
    );
  }

  private renderPart() {
    const song = this.song;
    if (!song) {
      this.els.part.replaceChildren(
        h('span', { class: 'dim' }, this.grid ? 'Against the grid: play anything; every note is judged against the nearest grid line at 120 BPM.' : 'Open a MIDI file (type 0 or 1), or drop it on this page.'),
      );
      return;
    }
    const running = this.transport.running;
    const rows = song.rows.map((r) =>
      h(
        'div',
        { class: 'prow', 'data-row': r.id },
        h('span', { class: 'pname' }, r.name),
        h('span', { class: 'dim small num' }, r.drums ? `drums · ${r.notes} notes` : `ch ${r.channel + 1} · ${r.notes} notes`),
        h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': r.name },
          ...ROLES.map((role) =>
            h('button', { type: 'button', id: `role-${r.id}-${role}`, 'aria-pressed': String(this.roles[r.id] === role), disabled: running, onclick: () => this.setRole(r.id, role) }, ROLE_LABELS[role]),
          ),
        ),
      ),
    );
    const bpm = Math.round(song.tempo[0].bpm * 10) / 10;
    this.els.part.replaceChildren(
      h('div', { class: 'pfile' }, h('span', { class: 'ptitle' }, song.name), h('span', { class: 'dim small num' }, song.hasTempo ? `${bpm} BPM` : 'No tempo in the file: plays at 120 BPM')),
      ...rows,
    );
  }

  private renderState() {
    let msg: [string, string] | null = null;
    if (this.song && !this.viewNotes.length)
      msg = ['No notes to play on the chosen track', 'Set a track with notes to Play in the part bar. Tracks set to Backing play along; muted ones stay silent.'];
    const start = !this.song && !this.grid;
    this.renderStart(start);
    this.els.state.replaceChildren(...(msg && !start ? [h('h2', {}, msg[0]), h('p', { class: 'dim' }, msg[1])] : []));
    this.els.state.hidden = !msg || start;
    const look = h('input', { type: 'range', id: 'look-ahead', min: 1, max: 8, step: 0.5, value: this.lookAheadS });
    look.addEventListener('input', () => {
      this.lookAheadS = Number(look.value);
      out.textContent = `${this.lookAheadS} s`;
      this.paint();
    });
    const out = h('span', { class: 'num small' }, `${this.lookAheadS} s`);
    this.els.stage.querySelector('.look')?.remove();
    this.els.stage.querySelector('.legend')?.remove();
    const score = this.mainView === 'notation' && this.notation.ready;
    // In notation the fallback (or the engraving under way) is said in plain words over the falling notes (§16).
    const why = this.mainView !== 'notation' ? null : this.notation.waiting ? 'The score is written out when you stop; falling notes show until then.' : this.notation.loading ? 'Writing out the score…' : this.notation.fallback ? `Notation can’t show this part. ${this.notation.fallback} Falling notes show it instead.` : null;
    this.els.why.textContent = why ?? '';
    this.els.why.hidden = !why || !!msg;
    this.els.stage.append(
      ...(score ? [] : [h('div', { class: 'look' }, h('label', { for: 'look-ahead', class: 'small dim' }, 'Look-ahead'), look, out)]),
      h(
        'div',
        { class: score ? 'legend small on-paper' : 'legend small', 'aria-label': 'Grades' },
        ...(score ? (['on', 'close', 'off', 'missed'] as const) : (['pending', 'on', 'close', 'off', 'missed'] as const)).map((g) =>
          h('span', { class: 'lg-item' }, h('span', { class: score ? `lg lg-nt lg-nt-${NOTATION_MARK[g]}` : `lg lg-${g}`, 'aria-hidden': 'true' }), GRADE_NAMES[g]),
        ),
        score ? h('span', { class: 'lg-item' }, h('span', { class: 'lg lg-nt lg-nt-extra', 'aria-hidden': 'true' }), 'Wrong note') : null,
        score ? h('span', { class: 'lg-item' }, h('span', { class: 'lg lg-nt lg-nt-tick', 'aria-hidden': 'true' }), 'Early / late') : null,
      ),
    );
  }

  private dropGroove() {
    this.groove?.part.destroy();
    this.groove = null;
  }

  private renderTake() {
    // Rebuilding the panel detaches the strip, which drops focus: the focused zone's key is taken back after.
    const active = document.activeElement;
    const zoneKey = this.groove && active instanceof SVGElement && this.groove.strip.contains(active) ? (active.dataset.key ?? null) : null;
    this.renderTakePanel();
    const g = this.groove;
    if (zoneKey !== null && g && g.section.isConnected && !g.strip.contains(document.activeElement))
      g.strip.querySelectorAll<SVGElement>('.zone').forEach((z) => z.dataset.key === zoneKey && z.focus());
  }

  private renderTakePanel() {
    const last = this.last;
    const el = this.shell.right!;
    // A loop shows each pass as it ends; a plain take waits until it is over (§13: numbers come after the take).
    // A silent pass is not a take (§13): it is named, and the last pass played stays on screen.
    const silent = this.silentPass !== null && this.transport.setup?.loop ? h('p', { class: 'note', id: 'take-silent' }, `Nothing played in pass ${this.silentPass}.`) : null;
    if ((!last && !silent) || (this.transport.running && !this.transport.setup?.loop)) {
      this.dropGroove();
      // While a plain take runs its numbers wait for its end (§13); "Press Play" would be wrong then.
      el.replaceChildren(...(this.transport.running ? [] : [h('p', { class: 'dim', id: 'take-none' }, 'No take yet. Press Play: each take’s score, timing and worst bars show here.')]));
      return;
    }
    if (!last) {
      this.dropGroove();
      el.replaceChildren(h('h3', { id: 'take-head' }, 'Loop'), silent!);
      return;
    }
    if (last.kind === 'wait') {
      this.dropGroove();
      this.renderWaitTake(last.result, last.partial, last.tempoPct);
      return;
    }
    const song = this.song;
    const gm = drumLanes(last.result.notes.map((n) => Number(n.expected.key)));
    const names = new Map(gm.map((l) => [l.key, l.name]));
    const trackName = (t: number) => song?.rows.find((r) => r.track === t && this.roles[r.id] === 'play')?.name ?? `Track ${t + 1}`;
    const drums = this.drums;
    const rep = takeReport(last.result, {
      drums,
      nameOf: (k) => (drums ? (names.get(Number(k)) ?? String(k)) : noteName(Number(k))),
      trackName,
      precisionFloorMs: this.transport.setup?.precisionFloorMs ?? 0,
    });
    const s = last.result.summary;
    const running = this.transport.running;
    const loopThese = (r: { from: number; to: number }) =>
      song
        ? h(
            'button',
            {
              class: 'btn small',
              type: 'button',
              disabled: running,
              'aria-label': `Loop ${rangeText({ from: r.from - 1, to: r.to - 1 })}`,
              onclick: () => {
                this.loopSel = { anchor: r.from - 1, cursor: r.to - 1 };
                this.setLoop(true);
                this.play();
              },
            },
            'Loop these bars',
          )
        : null;
    el.replaceChildren(...nodes(
      // The panel's title says Take already; only a pass or an early stop needs saying.
      last.pass !== null || last.partial ? h('h3', { id: 'take-head' }, last.pass !== null ? `Pass ${last.pass}` : 'Take (stopped early)') : null,
      silent,
      h('div', { class: 'score' }, h('span', { class: 'readout num', id: 'take-score' }, rep.score), h('span', { class: 'dim' }, 'Score')),
      h('p', { class: 'small dim', id: 'take-score-why' }, EXPLAIN.score),
      h('p', { class: 'small dim' }, `${s.grades.on} On · ${s.grades.close} Close · ${s.grades.off} Off · ${s.grades.missed} missed · ${s.extras} extra`),
      h(
        'dl',
        { class: 'kv' },
        h('dt', {}, 'Speed'),
        h('dd', {}, h('span', { class: 'num', id: 'take-tempo' }, `${last.tempoPct}%`)),
        h('dt', {}, 'Notes'),
        h('dd', {}, h('span', { class: 'num', id: 'take-notes' }, rep.notes), h('div', { class: 'small dim', id: 'take-notes-why' }, EXPLAIN.notes)),
        h('dt', {}, 'Timing'),
        h('dd', {}, h('strong', { id: 'take-verdict', 'data-verdict': rep.verdict.word ?? '' }, rep.verdict.label), h('div', { class: 'small dim', id: 'take-explanation' }, rep.verdict.explanation)),
        h('dt', {}, 'Push/pull'),
        h('dd', {}, h('span', { class: 'num', id: 'take-pushpull' }, rep.pushPull), h('div', { class: 'small dim', id: 'take-pushpull-why' }, EXPLAIN.pushPull)),
      ),
      rep.verdict.reason ? h('p', { class: 'small dim' }, rep.verdict.reason) : null,
      this.passes.length
        ? h(
            'table',
            { class: 'data', id: 'take-passes' },
            h('caption', {}, 'Passes'),
            h('thead', {}, h('tr', {}, ...['Pass', 'Speed', 'Score'].map((c) => h('th', { scope: 'col' }, c)))),
            h(
              'tbody',
              {},
              ...this.passes.map((p) =>
                h('tr', {}, h('th', { scope: 'row', class: 'num' }, String(p.n)), h('td', { class: 'num' }, `${p.tempoPct}%`), h('td', { class: 'num' }, p.result.summary.score === null ? '–' : String(Math.round(p.result.summary.score)))),
              ),
            ),
          )
        : null,
      h('h3', {}, 'Worst bars'),
      rep.worst.length
        ? h('ul', { class: 'worst', id: 'take-worst' }, ...rep.worst.map((w, i) => h('li', {}, h('span', { class: 'worst-line' }, w), loopThese(rep.worstRanges[i]))))
        : h('p', { class: 'dim', id: 'take-worst' }, 'Every bar scored 100.'),
      rep.groups.length
        ? h(
            'table',
            { class: 'data' },
            h('caption', {}, rep.groupBy === 'voice' ? 'Per voice' : 'Per track'),
            h('thead', {}, h('tr', {}, ...[rep.groupBy === 'voice' ? 'Voice' : 'Track', 'Notes', 'Timing', 'Spread', 'Push/pull'].map((c) => h('th', { scope: 'col' }, c)))),
            h('tbody', {}, ...rep.groups.map((g) => h('tr', {}, h('th', { scope: 'row' }, g.name), h('td', { class: 'num' }, String(g.notes)), h('td', {}, g.tightness), h('td', { class: 'num' }, g.spread), h('td', { class: 'num' }, g.pushPull)))),
          )
        : null,
      this.grooveStripOf(last.result, (k) => (drums ? (names.get(Number(k)) ?? String(k)) : noteName(Number(k))), trackName),
    ));
  }

  /**
   * The groove strip (§6.1, §10): every Groove-mode take, and a drum part in Notes and timing; null for a keys part in
   * Notes and timing. A drum part and a take against the grid get a row per voice; any other part one row, named after
   * its tracks. Changing the mode drops the take, so the mode now is the take's.
   */
  private grooveStripOf(result: TakeResult, nameOf: (k: Key) => string, trackName: (t: number) => string): HTMLElement | null {
    const grid = this.transport.setup?.grid ?? null;
    if (!grid && !this.drums && this.mode !== 'timing') {
      this.dropGroove();
      return null;
    }
    const whole = !grid && !this.drums;
    const meters = grid ? [] : this.barMeters(Math.max(0, ...result.notes.map((n) => n.expected.bar)));
    const g = grooveSteps(result, { grid: grid?.subdivision, meterOf: (bar) => ({ count: meters[bar - 1]?.[0] ?? 4, unit: meters[bar - 1]?.[1] ?? 4 }), rows: whole ? 'part' : 'voice' });
    if (!g.voices.length) {
      this.dropGroove();
      return null;
    }
    const partName = [...new Set(result.notes.map((n) => n.expected.track ?? 0))].sort((a, b) => a - b).map(trackName).join(' + ');
    const rowName = (k: Key) => (whole ? partName : nameOf(k));
    const opts: GrooveStripOptions = {
      steps: g.steps.length,
      beats: g.steps.flatMap((s, i) => (s.beat ? [i] : [])),
      rows: g.voices.map((v) => ({ id: String(v.key), label: rowName(v.key), title: rowName(v.key), velocity: null, offsetMs: v.offsets, hits: v.hits.map((n) => n || null) })),
      show: 'timing',
      // A 16-step strip in the 320 px take panel leaves cells of about 11 px, too narrow for "+14": two lines.
      numbers: 'staggered',
      stepLabels: g.steps.map((s) => s.label),
      table: grid
        ? { caption: 'Notes against the grid per step: mean timing offset (ms) and hits', rowHeader: 'Note' }
        : whole
          ? { caption: 'Notes of the part per step: mean timing offset (ms) and hits', rowHeader: 'Part' }
          : { caption: 'Drum hits per step: mean timing offset (ms) and hits', rowHeader: 'Drum' },
      toleranceMs: GRADE_WINDOWS[0].upperMs * STRICTNESS[result.strictness],
      empty: 'No hits to show.',
    };
    if (this.groove?.take === this.takeNo) {
      this.groove.part.update(opts);
      this.groove.opts = opts;
      return this.groove.section;
    }
    this.dropGroove();
    const strip = h('div', { id: 'take-groove-strip' });
    const section = h(
      'section',
      { id: 'take-groove', 'aria-labelledby': 'take-groove-title' },
      h('h3', { id: 'take-groove-title' }, 'Groove: timing per step'),
      h('p', { class: 'small dim' }, whole ? "Mean offset of the part's notes on each step of the bar, over the whole take, in ms." : "Mean offset of each voice's hits on each step of the bar, over the whole take, in ms."),
      strip,
    );
    this.groove = { part: new GrooveStrip(strip, opts), opts, take: this.takeNo, section, strip };
    return section;
  }

  /** A wait-mode take: notes only, no timing verdict (§8). */
  private renderWaitTake(r: WaitResult, partial: boolean, tempoPct: number) {
    const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x)}`);
    this.shell.right!.replaceChildren(
      h('h3', { id: 'take-head' }, partial ? 'Take in wait mode (stopped early)' : 'Take in wait mode'),
      h('div', { class: 'score' }, h('span', { class: 'readout num', id: 'take-score' }, pct(r.score)), h('span', { class: 'dim' }, 'Score')),
      h('p', { class: 'small dim', id: 'take-score-why' }, 'Expected notes played, over all expected and wrong notes, out of 100.'),
      h('p', { class: 'small', id: 'take-wait' }, 'Wait mode scores notes only: playback waited for you, so timing is not judged.'),
      h(
        'dl',
        { class: 'kv' },
        h('dt', {}, 'Speed'),
        h('dd', {}, h('span', { class: 'num', id: 'take-tempo' }, `${tempoPct}%`)),
        h('dt', {}, 'Notes'),
        h('dd', {}, h('span', { class: 'num', id: 'take-notes' }, r.notesPct === null ? '–' : `${Math.round(r.notesPct)}%`), h('div', { class: 'small dim', id: 'take-notes-why' }, EXPLAIN.notes)),
        h('dt', {}, 'Chords'),
        h('dd', {}, h('span', { class: 'num', id: 'take-chords' }, `${r.advanced} played`), h('div', { class: 'small dim' }, 'Notes and chords completed; playback waited at each.')),
        h('dt', {}, 'Wrong'),
        h('dd', {}, h('span', { class: 'num', id: 'take-wrong' }, String(r.wrong)), h('div', { class: 'small dim' }, 'Notes played that were not in the chord being waited for; they did not move playback on.')),
      ),
    );
  }
}

const nodes = (...xs: (Node | null)[]): Node[] => xs.filter((x): x is Node => x !== null);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function notice(title: string, text: string, warn = false): HTMLElement {
  return h('div', { class: warn ? 'note warn' : 'note' }, h('strong', {}, title), ' ', h('span', { class: 'dim' }, text));
}

/** The simulated player against the grid: 4 bars on middle C in the chosen subdivision, slightly behind. */
function gridDemo(bpm: number, sub: Subdivision): PlayerEvent[] {
  const step = (60000 / bpm) * (sub === '8th' ? 0.5 : sub === '16th' ? 0.25 : 1 / 3);
  const n = Math.round((4 * 4 * 60000) / bpm / step);
  return demoTake(
    Array.from({ length: n }, (_, i) => ({ id: i, t: i * step, key: 60, bar: 1 })),
    false,
  );
}
