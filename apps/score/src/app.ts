/** Score application: state, transport, recording, transcription, score view, editing, export. */
import {
  AudioClock,
  Metronome,
  MidiHub,
  Scheduler,
  Synth,
  beatMs,
  beatsOf,
  barTicks,
  beatPhase,
  buildTimeline,
  chordText,
  download,
  extractNotes,
  fracToTicks,
  GENERAL_MIDI_ID,
  noteExport,
  profileLoader,
  rawFromMidiFile,
  readMidiFile,
  keyName,
  safeName,
  spellingText,
  type GridName,
  type KeySig,
  type Meter,
  type RawEvent,
  type RawRecording,
} from '@miditools/core';
import { InputSelection } from './input';
import { COUNT_IN_OPTIONS, countInMs } from './countin';
import {
  FALLBACK_DRUM,
  abbreviate,
  defaultChannel,
  defaultSettings,
  detectKeyChanges,
  estimateTempo,
  exportMidiNotated,
  exportMidiPlayed,
  exportMusicXml,
  loadEngraver,
  perform,
  transcribe,
  type ChannelSettings,
  type ClefName,
  type Engraver,
  type Engraving,
  type Event as ScoreEvent,
  type KeyChange,
  type ScoreModel,
  type TempoEstimate,
  type TranscriptionInfo,
  type TranscriptionSettings,
} from '@miditools/notation';
import {
  ICON,
  acceptDrop,
  clockLostNotice,
  drawRoll,
  exportMenu,
  exportReminderBanner,
  h,
  loadingLine,
  midiChip,
  mountAppShell,
  mountStorageView,
  noticeBar,
  openMenu,
  refusedNotice,
  registerKeys,
  select,
  settingsPopover,
  showNotice,
  stateCard,
  unpluggedNotice,
  type AppShell,
  type DropTarget,
  type ExportItem,
  type ExportMenu,
  type ExportReminderBanner,
  type MidiChip,
  type MidiChipSelection,
  type KeyDef,
  type Keys,
  type LiveNote,
  type OpenFiles,
  type OpenMenu,
  type SettingsPopover,
  type StateCard,
  type StorageView,
} from '@miditools/ui';
import { isMusicXml, readMusicXml } from './musicxml';
import { deviceOf, drumMapFor, setDevice } from './devices';
import * as C from './editor/commands';
import { Player, soundingAt } from './player';
import { Autosaver, PROJECT_EXTENSION, loadAutosave, makeProject, parseProject } from './project';

type Transport = 'idle' | 'countin' | 'armed' | 'recording' | 'playing';
type Side = 'inspect' | 'pdf' | 'about';
/** The right panel's title for each of its views (ui-conventions §2.4: a panel whose content switches says which). */
const SIDE_TITLES: Record<Side, string> = { inspect: 'Selection', pdf: 'PDF', about: 'About' };
/** Everything Score opens, from Open…, the shelf and a drop alike (ui-conventions §3.5). */
const OPEN_TYPES = ['.mid', '.midi', '.musicxml', '.mxl', '.xml', '.mtproj'] as const;

const MAX_RECORDING_MS = 30 * 60 * 1000;
const METERS: [string, string][] = ['4/4', '3/4', '2/4', '6/8', '9/8', '12/8', '5/4', '7/8', '2/2'].map((m) => [m, m]);
const GRIDS: [GridName, string][] = [
  ['auto', 'Auto'],
  ['16', '16ths'],
  ['8', '8ths'],
  ['8t', '8th triplets'],
  ['32', '32nds'],
  ['16t', '16th triplets'],
];
const CLEFS: [ClefName, string][] = [
  ['treble', 'Treble'],
  ['treble8va', 'Treble 8va'],
  ['treble8vb', 'Treble 8vb'],
  ['bass', 'Bass'],
  ['bass8vb', 'Bass 8vb'],
];
/** The duration keys and buttons, shortest first: base (1 = whole), the button's word, its key (ui-conventions §5.2). */
const DURATIONS: [number, string, string][] = [[16, '16th', '1'], [8, '8th', '2'], [4, 'Quarter', '3'], [2, 'Half', '4'], [1, 'Whole', '5']];
const DUR_NAMES: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: '8th', 16: '16th', 32: '32nd' };

const parseMeter = (s: string): Meter => {
  const [c, u] = s.split('/').map(Number);
  return { count: c, unit: u };
};
/** The picked input and output are kept by port name (Core §4.1: devices are recognised by name, ids change). */
const INPUT_KEY = 'miditools.score.input';
const OUTPUT_KEY = 'miditools.score.output';
/** The MIDI popover's line under the no-Web-MIDI text: what Score still does without it (ui-conventions §3.2). */
const WORKS_WITHOUT_MIDI = 'You can still open a MIDI file here, edit it and export PDF, MIDI or MusicXML.';
const meterStr = (m: Meter) => `${m.count}/${m.unit}`;

interface Recording {
  events: RawEvent[];
  clock: boolean;
  origin?: number;
  startPulse?: number;
  phaseUnknown?: boolean;
  /** No note yet: a Start from the sequencer restarts the take at bar 1 (and its Stop does not end it). */
  awaitStart?: boolean;
  startT: number;
  clockTimes: number[];
  live: LiveNote[];
  open: Map<number, LiveNote>;
  lastBarRendered: number;
}

export class App {
  hub = new MidiHub();
  input = new InputSelection(this.hub, (t, b) => {
    this.onMidi(t, b);
    if (this.input.isDemo) this.monitor(t, b);
  });
  synth: Synth | null = null;
  audio: AudioClock | null = null;
  player: Player | null = null;
  engraver: Engraver | null = null;
  /** The engraver's error card, once loading failed; kept so each render shows the same card. */
  engraverCard: StateCard | null = null;
  private start: StateCard | null = null;
  /**
   * ? → Getting started asked for the start card over this score: it shows until Esc, or until another score or a
   * take replaces this one (a new History), so the score itself is never cleared by asking.
   */
  private startOver: C.History | null | undefined = undefined;
  /** Holds the loading line across renders, which empty the score area. */
  private engraverLoading = h('div', {});
  /** The clock-lost notice is up for this take, so its return is news (`Clock back.`). */
  private clockLost = false;

  raw: RawRecording | null = null;
  channels: ChannelSettings[] = [];
  settings: TranscriptionSettings = defaultSettings();
  history: C.History | null = null;
  info: TranscriptionInfo | null = null;
  /**
   * A take without clock as recorded, and as re-timed from the notes once the user takes the estimate, so the
   * recorded timing can come back (the editor's undo covers the score, not the take). The estimate is kept per meter.
   */
  retime: { recorded: RawRecording; used: RawRecording | null; meter: string; est: TempoEstimate | null } | null = null;
  selection: string | null = null;
  view: 'page' | 'scroll' = 'page';
  zoom = 40;
  side: Side = 'inspect';
  outputId = '';
  playSource: 'score' | 'raw' = 'score';
  transport: Transport = 'idle';
  rec: Recording | null = null;
  /** Bars of count-in before a take without clock (the Count-in select). */
  countInBars = 1;
  /** Metronome: clicks along while recording and playing (the count-in always clicks). */
  metronome = localStorage.getItem('miditools.score.metronome') === '1';
  scheduler = new Scheduler();
  /** Count-in and the metronome while recording without clock. */
  metro = new Metronome(this.scheduler, (t, accent) => {
    if (this.synth && this.audio) this.synth.click(this.audio.toAudio(t), accent);
  });
  recordOnStart = true;
  startBar = 0;
  loop: { from: number; to: number } | null = null;
  rangeFrom = 1;
  rangeTo = 1;
  engraving: Engraving | null = null;
  clockMon = { times: [] as number[], songPos: 0, sawStart: false, posKnown: false, running: false };
  userOrdered = false;
  // The storage view shows the saved size, so an open ⚙ popover follows each save.
  private readonly saver = new Autosaver(
    () => makeProject(this.raw, this.channels, this.settings, this.userOrdered, this.score),
    () => void (this.gear?.button.getAttribute('aria-expanded') === 'true' && this.storageView?.refresh()),
  );
  private liveBusy = false;
  private cursorFrame: number | null = null;

  /** The frame: tool bar, Voices (left), the score (main), Selection and its other views (right), status bar. */
  shell!: AppShell;
  /** The MIDI chip in the app bar: permission, the input Score records from and the playback output. */
  chip!: MidiChip;
  /** The picked input is unplugged: its name, for the status bar and to keep the clock-lost notice away. */
  private unpluggedInput: string | null = null;
  /** Record was pressed with no input: a refusal now concerns a take (ui-conventions §3.7). */
  private takeWaitsForMidi = false;
  /** Score's keys (ui-conventions §5): run, titles, status-bar hints and the `?` overlay; tests read `keys.test`. */
  keys!: Keys;
  /** Record, play, stop and loop: kept across renders, so Space on one of them stays play / stop (§5.4). */
  private transportGroup = h('div', { class: 'tgroup' });
  /** Tool-bar group 7 (ui-conventions §2.3): Open…, Export, ⚙. Kept across renders, so an open popover stays open. */
  private group7 = h('div', { class: 'tgroup' });
  /** Open… (§3.5): a file from this computer or the shelf. Tests read `openMenu.test`. */
  openMenu!: OpenMenu;
  /** Export (§3.5): Score's files and Put score on shelf. Tests read `exportMenu.test`. */
  exportMenu!: ExportMenu;
  /** ⚙ (`Score settings`): New and what Score keeps in this browser. Tests read `gear.test`. */
  gear!: SettingsPopover;
  /** The page-wide drop target (§3.5). Tests read `drop.test`. */
  drop!: DropTarget;
  el = {
    score: h('div', { id: 'score' }),
    // Mounted once and shown in the ⚙ popover, so they keep their state and listeners.
    storage: h('div'),
    reminder: h('div'),
  };
  private storageView?: StorageView;
  private profiles = profileLoader();
  /** Devices to pick per voice: General MIDI until the published index has loaded (or when it can't be). */
  private devices: [string, string][] = [[GENERAL_MIDI_ID, 'General MIDI']];
  private reminder?: ExportReminderBanner;

  async init(root: HTMLElement) {
    const { score } = this.el;
    this.shell = mountAppShell(root, {
      tool: 'score',
      main: { name: 'Score' },
      toolbar: true,
      midi: true,
      left: { title: 'Voices', id: 'channels' },
      right: { title: SIDE_TITLES.inspect, id: 'inspector' },
      help: () => this.keys.toggleOverlay(),
    });
    this.keys = registerKeys({ tool: 'score', shell: this.shell, transport: this.transportGroup, keys: this.keyDefs(), start: () => this.showStart() });
    this.shell.main.append(score);
    this.shell.setFacts([h('button', { class: 'linkbtn', onclick: () => this.toggleSide('about') }, 'About & licences')]);
    this.setupFiles();
    this.chip = midiChip(this.shell.midi!, this.hub, {
      inputs: 'one',
      output: true,
      worksWithoutMidi: WORKS_WITHOUT_MIDI,
      onChange: (sel) => this.onMidiChange(sel),
    });
    const savedInput = localStorage.getItem(INPUT_KEY);
    const savedOutput = localStorage.getItem(OUTPUT_KEY);
    // A saved port not plugged in yet stays pending in the chip and is picked once it appears.
    if (savedInput || savedOutput) this.chip.setSelection({ ...(savedInput ? { inputs: [savedInput] } : {}), output: savedOutput });
    this.profiles
      .index()
      .then((idx) => {
        this.devices = [[GENERAL_MIDI_ID, 'General MIDI'], ...idx.profiles.filter((p) => p.id !== GENERAL_MIDI_ID).map((p): [string, string] => [p.id, `${p.manufacturer} ${p.model}`])];
        this.renderChannels();
      })
      .catch(() => undefined);
    this.storageView = mountStorageView(this.el.storage, { ns: 'score', onDeleted: (ns) => ns === 'score' && this.forgetSaved() });
    this.reminder = exportReminderBanner(this.el.reminder, 'score', () => this.downloadProject());
    this.el.score.addEventListener('click', (e) => this.onScoreClick(e as MouseEvent));
    setInterval(() => this.tick(), 250);
    this.metro.enabled = this.metronome;
    window.addEventListener('resize', () => this.transport === 'recording' && this.drawLive());

    const { project: saved, notice } = await loadAutosave();
    if (notice) this.flash(notice, true);
    if (saved && (saved.raw || saved.score)) {
      this.raw = saved.raw;
      this.channels = saved.channels;
      this.settings = saved.settings;
      this.userOrdered = saved.userOrdered;
      if (saved.score) {
        this.history = new C.History(saved.score);
        if (this.raw) this.info = transcribe(this.raw, this.channels, this.settings).info;
      }
      this.flash(`Restored your last session (${new Date(saved.created).toLocaleString()}).`);
    }
    this.renderAll();
    const loading = loadingLine(this.engraverLoading, 'Loading the engraver…');
    loadEngraver()
      .then((e) => {
        loading.done();
        this.engraver = e;
        this.renderScore();
      })
      .catch((err) => {
        loading.done();
        this.engraverCard = stateCard({
          heading: 'The engraver could not load.',
          lines: [String(err), 'Reload the page. Playback and export of MIDI and MusicXML still work.'],
          buttons: [{ label: 'Reload', onClick: () => location.reload() }],
        });
        this.renderScore();
      });
  }

  get score(): ScoreModel | null {
    return this.history?.current ?? null;
  }

  // ------------------------------------------------------------------ audio
  private ensureAudio(): Synth {
    if (!this.synth) {
      const synth = (this.synth = new Synth());
      const audio = (this.audio = new AudioClock(synth.ctx));
      this.player = new Player(this.scheduler, {
        note: (pitch, vel, t, durMs, low) => synth.note(pitch, vel, audio.toAudio(t), durMs / 1000, low),
        drum: (pitch, vel, t) => synth.drum(pitch, vel, audio.toAudio(t)),
        click: (t, accent) => synth.click(audio.toAudio(t), accent),
        stopAll: () => synth.stopAll(),
      });
    }
    void this.synth.resume();
    return this.synth;
  }

  private monitor(t: number, b: number[]) {
    if (!this.synth || this.outputId) return;
    const type = b[0] & 0xf0;
    if (type !== 0x90 || b[2] === 0) return;
    const when = this.synth.ctx.currentTime + Math.max(0, (t - performance.now()) / 1000);
    if ((b[0] & 15) === 9) this.synth.drum(b[1], b[2], when);
    else this.synth.note(b[1], b[2], when, 0.18, b[1] < 48);
  }

  // ------------------------------------------------------------------ MIDI input
  private clockPresent(): boolean {
    const t = this.clockMon.times;
    return t.length > 2 && performance.now() - t[t.length - 1] < 400;
  }

  private clockBpm(): number | null {
    const t = this.clockMon.times;
    if (t.length < 12) return null;
    const iv = (t[t.length - 1] - t[0]) / (t.length - 1);
    return Math.round((60000 / (iv * 24)) * 10) / 10;
  }

  private onMidi(t: number, b: number[]) {
    const s = b[0];
    if (s === 0xf8) {
      this.clockMon.times.push(t);
      if (this.clockMon.times.length > 25) this.clockMon.times.shift();
      // Clock keeps running while a sequencer is stopped; the song position only moves while it plays.
      if (this.clockMon.running || !this.clockMon.posKnown) this.clockMon.songPos++;
      if (this.metronome && this.transport === 'recording' && this.rec?.clock) this.metroClock(t);
    } else if (s === 0xfa) {
      this.clockMon.songPos = -1; // the next pulse is 0
      this.clockMon.sawStart = true;
      this.clockMon.posKnown = true;
      this.clockMon.running = true;
      const waiting = this.transport === 'recording' && this.rec?.awaitStart;
      if (this.transport === 'armed' || waiting || (this.recordOnStart && this.transport === 'idle')) {
        // Start before any note (or while armed): bar 1 is exactly this Start.
        this.beginRecording(t, true);
      }
    } else if (s === 0xfb) {
      this.clockMon.running = true;
    } else if (s === 0xf2) {
      this.clockMon.songPos = ((b[2] << 7) | b[1]) * 6 - 1;
      this.clockMon.posKnown = true;
    } else if (s === 0xfc) {
      this.clockMon.running = false;
      if (this.transport === 'recording' && this.rec?.clock && !this.rec.awaitStart) this.stopRecording();
    }
    const rec = this.rec;
    if (!rec || (this.transport !== 'recording' && this.transport !== 'countin')) return;
    rec.events.push({ t, bytes: b });
    if (s === 0xf8) rec.clockTimes.push(t);
    const type = s & 0xf0;
    const ch = s & 15;
    if (type === 0x90 || type === 0x80) {
      if (!this.channels.some((c) => c.channel === ch)) {
        this.channels.push(defaultChannel(ch));
        this.renderChannels();
      }
      const key = ch * 128 + b[1];
      const beat = this.beatsAt(t);
      if (type === 0x90 && b[2] > 0) {
        rec.awaitStart = false;
        const n: LiveNote = { ch, pitch: b[1], vel: b[2], start: beat, end: null };
        rec.live.push(n);
        rec.open.set(key, n);
      } else {
        const n = rec.open.get(key);
        if (n) n.end = beat;
        rec.open.delete(key);
      }
    }
  }

  /** Position in quarter beats from bar 1 during a recording (live view only; notation uses the full timeline). */
  private beatsAt(t: number): number {
    const rec = this.rec;
    if (!rec) return 0;
    if (rec.clock) {
      const ct = rec.clockTimes;
      if (!ct.length) return 0;
      const k = ct.length - 1;
      const iv = ct.length > 1 ? (ct[k] - ct[Math.max(0, k - 24)]) / Math.min(24, k) : 20;
      return (k + (t - ct[k]) / iv) / 24 + (rec.startPulse ?? 0) / 24;
    }
    return ((t - (rec.origin ?? rec.startT)) * this.settings.bpm) / 60000;
  }

  // ------------------------------------------------------------------ transport
  private hasEdits(): boolean {
    return !!this.score?.measures.some((m) => m.edited);
  }

  record() {
    if (this.transport === 'recording' || this.transport === 'countin') return this.stopRecording();
    if (this.transport === 'playing') this.stopPlayback();
    if (!this.input.currentId) {
      // Never fall back to the demo and never ask silently: the MIDI popover opens, and it asks on the user's press.
      if (this.hub.status === 'denied') showNotice(this.shell.notice, refusedNotice(this.hub));
      else this.takeWaitsForMidi = true;
      this.chip.open();
      return;
    }
    if ((this.raw || this.score) && !confirm('Start a new take? The current recording and score will be replaced (download the project first to keep it).')) return;
    this.ensureAudio();
    if (this.transport === 'armed') {
      // second press while waiting for Start: start now. The song position is only known after a Start or Song
      // Position Pointer; otherwise the transcriber finds the beat from the notes.
      if (this.clockMon.posKnown) this.beginRecording(performance.now(), true, Math.max(0, this.clockMon.songPos + 1));
      else this.beginRecording(performance.now(), true, undefined, true);
      return;
    }
    if (this.input.isDemo && !this.input.demo.running) {
      this.transport = 'armed';
      this.renderTransport();
      this.input.demo.bpm = this.settings.bpm;
      this.input.demo.start();
      return;
    }
    if (this.clockPresent()) {
      // Record straight away. If the sequencer then sends Start before any note, the take restarts there (bar 1 =
      // Start). If notes come first, it was already playing: the position comes from the song pointer when known,
      // otherwise the transcriber finds the beat from the notes.
      const { posKnown, running, songPos } = this.clockMon;
      if (posKnown && running) this.beginRecording(performance.now(), true, Math.max(0, songPos + 1));
      else this.beginRecording(performance.now(), true, undefined, true);
      if (this.rec) this.rec.awaitStart = true;
      this.flash('Recording, following MIDI clock. Start your sequencer or play: bar 1 is its Start, or found from the notes.');
      return;
    }
    // no clock: count-in, then bar 1
    this.ensureAudio();
    const now = performance.now();
    const countMs = countInMs(this.countInBars, this.settings.bpm, this.settings.meter);
    this.rec = this.newRec(now, false);
    this.rec.origin = now + countMs + 50;
    this.metro.start({ segments: [{ at: this.rec.origin, from: 0, to: Infinity, rate: 1 }], tempo: [{ at: 0, bpm: this.settings.bpm }], meterMap: [{ at: 0, meter: this.settings.meter }], countInBars: this.countInBars });
    this.transport = this.countInBars ? 'countin' : 'recording';
    this.resetForTake();
    if (this.countInBars) setTimeout(() => {
      if (this.transport === 'countin') {
        this.transport = 'recording';
        this.renderAll();
      }
    }, countMs + 50);
    this.renderAll();
  }

  private newRec(t: number, clock: boolean): Recording {
    return { events: [], clock, startT: t, clockTimes: [], live: [], open: new Map(), lastBarRendered: -1 };
  }

  private resetForTake() {
    this.raw = null;
    this.history = null;
    this.info = null;
    this.selection = null;
    this.channels = [];
    this.startBar = 0;
    this.loop = null;
    this.userOrdered = false;
  }

  private beginRecording(t: number, clock: boolean, startPulse?: number, phaseUnknown = false) {
    if ((this.raw || this.score) && this.transport === 'idle' && !confirm('Your sequencer sent Start. Record a new take and replace the current one?')) return;
    this.metro.stop();
    this.rec = this.newRec(t, clock);
    if (startPulse !== undefined && startPulse > 0) this.rec.startPulse = startPulse;
    if (phaseUnknown) this.rec.phaseUnknown = true;
    // No synthetic Start here: a real Start is recorded by onMidi, and a fake one would reset the song position.
    this.resetForTake();
    this.transport = 'recording';
    this.flash(clock ? 'Recording, following MIDI clock.' : 'Recording.');
    this.renderAll();
  }

  stopRecording() {
    const rec = this.rec;
    if (!rec) return;
    const stop = performance.now();
    this.transport = 'idle';
    this.rec = null;
    this.endClockLost();
    this.metro.stop();
    if (this.input.isDemo && this.input.demo.running) this.input.demo.stop();
    const hasNotes = rec.events.some((e) => (e.bytes[0] & 0xf0) === 0x90 && e.bytes[2] > 0);
    if (!hasNotes) {
      this.flash('Nothing was recorded: no notes arrived. Check the input and the MIDI channel of your device.', true);
      this.renderAll();
      return;
    }
    const usedClock = rec.clock && rec.clockTimes.length > 24;
    this.raw = {
      source: 'live',
      events: rec.events,
      timing: { clock: usedClock, bpm: this.settings.bpm, origin: usedClock ? undefined : rec.origin ?? rec.startT, startPulse: rec.startPulse, phaseUnknown: rec.phaseUnknown, stop },
      label: new Date().toLocaleString(),
    };
    if (usedClock) {
      const bpm = this.clockBpm();
      if (bpm) this.settings.bpm = bpm;
    } else this.estimateTempo(this.raw);
    this.retranscribe(true);
    this.flash(`Recorded ${Math.round((stop - rec.startT) / 1000)} s. Transcribed ${this.score?.measures.length ?? 0} bars.`);
  }

  /** A take without clock gets an estimate from its notes (§6.2), worked out when the inspector first shows it. */
  private estimateTempo(raw: RawRecording) {
    this.retime = { recorded: raw, used: null, meter: '', est: null };
  }

  /**
   * The estimate for the recorded take in the current meter. Without clock, the take's timing is the BPM setting and
   * the moment Record was pressed (or the count-in's end); the estimate is offered only when it tells something else.
   */
  private tempoOffer(): { est: TempoEstimate; tempo: boolean; bar: boolean } | null {
    const r = this.retime;
    if (!r || this.raw !== r.recorded) return null;
    const meter = meterStr(this.settings.meter);
    if (r.meter !== meter) {
      r.meter = meter;
      r.est = estimateTempo(r.recorded, this.settings.meter, this.channels.filter((c) => c.drum).map((c) => c.channel));
    }
    const est = r.est;
    if (!est) return null;
    const timing = r.recorded.timing;
    const beat = beatMs(timing.bpm ?? this.settings.bpm, this.settings.meter);
    const barMs = beatsOf(this.settings.meter).beats * beat;
    const shift = (((est.origin - (timing.origin ?? 0)) % barMs) + barMs) % barMs;
    const tempo = Math.abs(est.bpm - (timing.bpm ?? 0)) > 1;
    const bar = Math.min(shift, barMs - shift) >= beat / 8;
    return tempo || bar ? { est, tempo, bar } : null;
  }

  /** Re-time the take: the notes stay as captured, only where the beat is changes. */
  private useTempo(bpm: number, origin: number) {
    const r = this.retime;
    if (!r) return;
    this.changeTranscription(() => {
      r.used = { ...r.recorded, timing: { ...r.recorded.timing, bpm, origin } };
      this.raw = r.used;
      this.settings.bpm = bpm;
    });
  }

  private useRecordedTiming() {
    const r = this.retime;
    if (!r || this.raw !== r.used) return;
    this.changeTranscription(() => {
      this.raw = r.recorded;
      r.used = null;
      if (r.recorded.timing.bpm) this.settings.bpm = r.recorded.timing.bpm;
    });
  }

  private keyChangeCache: { score: ScoreModel; opening: KeySig; changes: KeyChange[] } | null = null;
  /** Detection on the score as it stands, once per version of it: the inspector redraws on every click. */
  private keyChangesOf(score: ScoreModel, opening: KeySig): KeyChange[] {
    const c = this.keyChangeCache;
    if (c && c.score === score && c.opening.fifths === opening.fifths && c.opening.mode === opening.mode) return c.changes;
    const changes = detectKeyChanges(score, opening);
    this.keyChangeCache = { score, opening, changes };
    return changes;
  }

  play() {
    this.dismissStart();
    if (this.transport === 'playing') return this.stopPlayback();
    if (this.transport !== 'idle') return;
    const score = this.score;
    if (!score) return this.flash('Nothing to play yet.', true);
    this.ensureAudio();
    let perfData = perform(score);
    if (this.playSource === 'raw' && this.raw) {
      const tl = buildTimeline(this.raw, this.settings.bpm);
      const notes = extractNotes(this.raw, tl).filter((n) => n.on >= -240);
      const drumCh = new Set(this.channels.filter((c) => c.drum).map((c) => c.channel));
      perfData = {
        ...perfData,
        notes: notes.map((n) => ({ partId: '', channel: n.ch, drum: drumCh.has(n.ch), pitch: n.pitch, vel: n.vel, start: Math.max(0, n.on), end: Math.max(0, n.off), ids: [] })),
      };
    }
    const from = this.loop ? perfData.barStarts[this.loop.from] : perfData.barStarts[Math.min(this.startBar, perfData.barStarts.length - 1)] ?? 0;
    const loop = this.loop ? { from: perfData.barStarts[this.loop.from], to: perfData.barStarts[this.loop.to + 1] ?? perfData.end } : undefined;
    this.transport = 'playing';
    let lastIds = new Set<string>();
    let lastScroll = 0;
    const player = this.player!;
    player.metronome = this.metronome;
    player.play(perfData, {
      fromTick: from,
      loop,
      output: this.hub.output(this.outputId),
      onEnd: () => this.stopPlayback(),
    });
    // The cursor follows what is heard, read from the player each frame; it only matters while the page is visible.
    const frame = () => {
      if (!player.playing) return;
      const tick = player.currentTick();
      const ids = soundingAt(perfData, tick);
      this.posText(tick, perfData.barStarts);
      for (const id of lastIds) if (!ids.has(id)) this.el.score.querySelector(`[data-id="${id}"]`)?.classList.remove('playing');
      for (const id of ids) if (!lastIds.has(id)) {
        const el = this.el.score.querySelector(`[data-id="${id}"]`);
        el?.classList.add('playing');
        if (el && performance.now() - lastScroll > 400) {
          lastScroll = performance.now();
          (el as Element).scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
      lastIds = ids;
      this.cursorFrame = requestAnimationFrame(frame);
    };
    this.cursorFrame = requestAnimationFrame(frame);
    this.renderTransport();
  }

  /** Loop on / off (L): on, it covers the start bar and the next one until a shift-click sets another range. */
  toggleLoop() {
    if (this.loop) this.loop = null;
    else if (this.score) this.loop = { from: this.startBar, to: Math.min(this.score.measures.length - 1, this.startBar + 1) };
    this.renderTransport();
  }

  /** Back to the start (Home): play from bar 1, or from the loop's start while a loop is set. Not while running. */
  toStart() {
    if (this.transport !== 'idle' || !this.score) return;
    this.startBar = 0;
    this.flash(this.loop ? `Play from bar ${this.loop.from + 1}, the start of the loop.` : 'Play from bar 1.');
    this.renderTransport();
  }

  stopPlayback() {
    this.player?.stop();
    if (this.cursorFrame !== null) cancelAnimationFrame(this.cursorFrame);
    this.cursorFrame = null;
    this.el.score.querySelectorAll('.playing').forEach((e) => e.classList.remove('playing'));
    if (this.transport === 'playing') this.transport = 'idle';
    this.renderTransport();
  }

  stop() {
    if (this.transport === 'recording' || this.transport === 'countin') this.stopRecording();
    else if (this.transport === 'playing') this.stopPlayback();
    else if (this.transport === 'armed') {
      this.transport = 'idle';
      if (this.input.demo.running) this.input.demo.stop();
      this.flash('');
      this.renderAll();
    }
  }

  // ------------------------------------------------------------------ transcription
  /** Re-run transcription on the raw recording. fresh = new take (default staff order). */
  retranscribe(fresh = false, range?: { from: number; to: number; overwrite: boolean }) {
    if (!this.raw) return;
    for (const ch of [...new Set(this.raw.events.filter((e) => (e.bytes[0] & 0xf0) === 0x90).map((e) => e.bytes[0] & 15))]) {
      if (!this.channels.some((c) => c.channel === ch)) this.channels.push(defaultChannel(ch, this.raw.names?.[ch]));
    }
    if (fresh && !this.userOrdered) this.defaultOrder();
    const t0 = performance.now();
    const res = transcribe(this.raw, this.channels, this.settings);
    this.info = res.info;
    if (range && this.history) {
      this.history.apply(C.mergeRetranscribed(this.history.current, res.score, range.from, range.to, range.overwrite));
    } else if (this.history && !fresh) {
      this.history.apply(res.score);
    } else this.history = new C.History(res.score);
    if (this.selection && !C.locate(this.history.current, this.selection)) this.selection = null;
    this.rangeTo = Math.min(Math.max(this.rangeTo, 1), this.history.current.measures.length);
    console.debug(`transcribed in ${(performance.now() - t0).toFixed(0)} ms`);
    this.renderAll();
    this.queueSave();
  }

  /** Staves melodic high-to-low, drums at the bottom (§5.4). */
  private defaultOrder() {
    if (!this.raw) return;
    const tl = buildTimeline(this.raw, this.settings.bpm);
    const notes = extractNotes(this.raw, tl);
    const med = (ch: number) => {
      const p = notes.filter((n) => n.ch === ch).map((n) => n.pitch).sort((a, b) => a - b);
      return p.length ? p[Math.floor(p.length / 2)] : 0;
    };
    const sorted = [...this.channels].sort((a, b) => Number(a.drum) - Number(b.drum) || med(b.channel) - med(a.channel));
    sorted.forEach((c, i) => (c.order = i));
  }

  /** Settings that change the transcription: warn when manual edits would be lost. */
  private changeTranscription(mutate: () => void) {
    // Without a recording (an opened MusicXML score) nothing is re-transcribed, so no edit is at risk.
    if (this.raw && this.hasEdits() && !confirm('Re-transcribing replaces your manual edits. Continue?')) {
      this.renderAll();
      return;
    }
    mutate();
    if (this.raw) this.retranscribe();
    else this.renderAll();
    this.queueSave();
  }

  private edit(next: ScoreModel | string) {
    if (typeof next === 'string') return this.flash(next, true);
    if (!this.history) return;
    if (this.history.apply(next)) {
      this.renderScore();
      this.renderInspector();
      this.renderTransport();
      this.queueSave();
    }
  }

  // ------------------------------------------------------------------ files
  /** Opens a MIDI file's bytes, from disk or from the shelf alike; a damaged file opens as far as it can be read. */
  openMidi(buf: Uint8Array, fileName: string) {
    let raw: RawRecording;
    let skipped: string[];
    try {
      const read = readMidiFile(buf);
      skipped = read.skipped;
      raw = rawFromMidiFile(read.file, fileName);
    } catch (err) {
      return this.flash(`Could not open ${fileName}: ${(err as Error).message}`, true);
    }
    if ((this.raw || this.score) && !confirm(`Open ${fileName}? The current recording and score will be replaced.`)) return;
    this.resetForTake();
    this.raw = raw;
    const s = defaultSettings();
    s.title = fileName.replace(/\.(mid|midi)$/i, '');
    s.pageSize = this.settings.pageSize;
    s.chordStyle = this.settings.chordStyle;
    const m0 = raw.timing.meterMap?.find((m) => m.at === 0);
    if (m0) s.meter = m0.meter;
    const t0 = raw.timing.tempoMap?.[0];
    if (t0) s.bpm = Math.round(t0.bpm * 10) / 10;
    this.settings = s;
    this.setSide('inspect');
    this.retranscribe(true);
    if (skipped.length) this.flash(`Opened ${fileName} as far as it could be read; skipped: ${skipped.join('; ')}`, true);
    else this.flash(`Opened ${fileName}.`);
  }

  /** Opens a MusicXML score: it becomes the score model directly, with no recording behind it. */
  async openMusicXml(buf: Uint8Array, fileName: string) {
    let score: ScoreModel;
    let report: string[];
    try {
      ({ score, report } = await readMusicXml(buf));
    } catch (err) {
      return this.flash(`Could not open ${fileName}: ${(err as Error).message}`, true);
    }
    if ((this.raw || this.score) && !confirm(`Open ${fileName}? The current recording and score will be replaced.`)) return;
    this.resetForTake();
    this.raw = null;
    this.channels = [];
    this.userOrdered = true;
    // The reader has no page size and says "Untitled" without a <work-title>, which other editors often leave out.
    if (score.meta.title === 'Untitled') score.meta.title = fileName.replace(/\.(musicxml|mxl|xml)$/i, '');
    score.meta.pageSize = this.settings.pageSize;
    const s = defaultSettings();
    s.title = score.meta.title;
    s.composer = score.meta.composer ?? '';
    s.pageSize = score.meta.pageSize;
    s.chordStyle = score.meta.chordStyle;
    if (score.measures[0]) s.meter = score.measures[0].meter;
    if (score.measures[0]?.tempo) s.bpm = score.measures[0].tempo;
    this.settings = s;
    this.history = new C.History(score);
    this.setSide('inspect');
    this.renderAll();
    this.queueSave();
    const opened = `Opened ${fileName}: ${score.parts.length} part${score.parts.length === 1 ? '' : 's'}, ${score.measures.length} bars.`;
    // Like a MIDI file's skipped parts: what the score cannot show or edit is said, not dropped silently; it is a
    // warning only when something was left out, since what is kept as written goes back out on export.
    this.flash(report.length ? `${opened} ${report.join(' ')}` : opened, report.some((l) => l.startsWith('Not imported')));
  }

  async downloadProject() {
    download(JSON.stringify(makeProject(this.raw, this.channels, this.settings, this.userOrdered, this.score)), `${safeName(this.score?.meta.title ?? this.settings.title)}${PROJECT_EXTENSION}`, 'application/json');
    await noteExport('score').catch(() => undefined);
    void this.reminder?.refresh();
  }

  /** The saved project was deleted in the storage view: Score's own saves must not write it back. */
  private forgetSaved() {
    void this.saver.forget().then(() => {
      void this.reminder?.refresh();
      void this.storageView?.refresh();
    });
    this.flash('Deleted the saved project. The score on screen stays; your next edit saves it again.');
  }

  async openFile(f: File) {
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      // The shared Open… and drop let only Score's extensions through, so the name decides.
      if (/\.(mid|midi)$/i.test(f.name)) {
        this.openMidi(buf, f.name);
      } else if (isMusicXml(f.name, buf)) {
        await this.openMusicXml(buf, f.name);
      } else {
        const p = parseProject(new TextDecoder().decode(buf));
        if ((this.raw || this.score) && !confirm(`Open project ${f.name}? The current recording and score will be replaced.`)) return;
        this.resetForTake();
        this.raw = p.raw;
        this.channels = p.channels;
        this.settings = p.settings;
        this.userOrdered = p.userOrdered;
        this.history = p.score ? new C.History(p.score) : null;
        if (this.raw) this.info = transcribe(this.raw, this.channels, this.settings).info;
        if (!this.history && this.raw) this.retranscribe(true);
        this.renderAll();
        this.flash(`Opened project ${f.name}.`);
      }
    } catch (err) {
      this.flash(`Could not open ${f.name}: ${(err as Error).message}`, true);
    }
  }

  /** Group 7 and the drop target: Open…, the shelf and a drop all open through `openFile`. */
  private setupFiles() {
    const files: OpenFiles = { tool: 'score', types: OPEN_TYPES, say: (text, err) => this.flash(text, err), onOpen: (f) => this.openFile(f) };
    this.openMenu = openMenu(this.group7, files);
    this.keys.link('open', this.openMenu.button);
    this.exportMenu = exportMenu(this.group7, { say: (text, err) => this.flash(text, err), items: () => this.exportItems() });
    this.gear = settingsPopover(this.group7, {
      tool: 'score',
      say: (text, err) => this.flash(text, err),
      items: () => [
        { kind: 'action', label: 'New', run: () => this.newScore(), disabled: !this.raw && !this.score, title: 'Clear the recording and score and go back to the start screen' },
        { kind: 'block', el: this.savedBlock },
      ],
    });
    // After the popover's own click handler has opened it; only on opening, as a refresh on every render would pull
    // focus while a delete is being confirmed.
    this.gear.button.addEventListener('click', () => {
      if (this.gear.button.getAttribute('aria-expanded') !== 'true') return;
      void this.storageView?.refresh();
      void this.reminder?.refresh();
    });
    this.drop = acceptDrop(this.shell.main, files);
  }

  /** What Score keeps in this browser, at the end of the ⚙ popover (ui-conventions §3.7: deleted in <Tool> settings). */
  private savedBlock = h('div', {}, this.el.reminder, this.el.storage);

  /** Export's items (§3.5), asked on every opening; the menu button itself is disabled with no score. */
  private exportItems(): ExportItem[] {
    const s = this.score;
    if (!s) return [];
    const title = safeName(s.meta.title);
    return [
      { label: 'Score as PDF…', run: () => this.showSide('pdf') },
      { label: 'Score as MIDI file', run: () => download(exportMidiNotated(s), `${title}.mid`, 'audio/midi') },
      {
        label: 'Recording as MIDI file',
        why: this.raw ? null : 'No recording behind this score: it was opened as notation.',
        run: () => download(exportMidiPlayed(this.raw, s, this.channels, this.settings.bpm), `${title} (as played).mid`, 'audio/midi'),
      },
      { label: 'Score as MusicXML', note: 'MusicXML: for MuseScore, Sibelius, Dorico and other editors.', run: () => download(exportMusicXml(s), `${title}.musicxml`, 'application/vnd.recordare.musicxml+xml') },
      { label: `Project (${PROJECT_EXTENSION})`, note: 'Project: recording, settings, score and edits. Your work is also saved in this browser automatically.', run: () => this.downloadProject() },
      // With its extension, so the shelf lists it for every tool that opens MIDI files, Score's own Open… included.
      { label: 'Put score on shelf', put: () => ({ name: `${title}.mid`, source: 'score', data: exportMidiNotated(s) }) },
    ];
  }

  toggleMetronome() {
    this.metronome = !this.metronome;
    localStorage.setItem('miditools.score.metronome', this.metronome ? '1' : '0');
    if (this.player) this.player.metronome = this.metronome;
    this.metro.enabled = this.metronome;
    if (this.metronome) this.ensureAudio();
    this.flash(this.metronome ? 'Metronome on: clicks while recording and playing.' : 'Metronome off.');
    this.renderTransport();
  }

  /**
   * Metronome while recording with MIDI clock: click on the beat pulses. The beat is known from Start or the song
   * position; after joining a running sequence it is found from the notes so far (silent until then).
   */
  private metroClock(t: number) {
    const rec = this.rec!;
    const synth = this.ensureAudio();
    const { beats, len } = beatsOf(this.settings.meter);
    const beatP = len / 20; // 20 ticks per clock pulse
    let pos: number;
    let accentKnown = true;
    if (this.clockMon.posKnown && this.clockMon.running) pos = this.clockMon.songPos;
    else {
      const phase = beatPhase(rec.live.map((n) => ({ p: n.start * 24, vel: n.vel })));
      if (phase === null) return;
      pos = rec.clockTimes.length - Math.round(phase);
      accentKnown = false;
    }
    if (((pos % beatP) + beatP) % beatP !== 0) return;
    // Fixed 30 ms after the pulse's own timestamp: steadier than "now", which jitters with the event loop.
    const when = synth.ctx.currentTime + Math.max(0, (t + 30 - performance.now()) / 1000);
    synth.click(when, accentKnown && ((pos / beatP) % beats + beats) % beats === 0);
  }

  /** Click on the title, composer or a staff name on the page: edit it in place. True when handled. */
  private editTextOnPage(t: Element): boolean {
    const score = this.score;
    if (!score || this.transport !== 'idle') return false;
    const head = t.closest('g.pgHead');
    if (head) {
      // Verovio marks each header line with a <title> naming its source (title, composer).
      let field: 'title' | 'composer' = 'title';
      for (let e: Element | null = t; e && e !== head; e = e.parentElement) {
        const tag = e.querySelector(':scope > title')?.textContent?.trim();
        if (tag === 'composer' || tag === 'title') {
          field = tag;
          break;
        }
      }
      const target = (t.closest('text') ?? head) as Element;
      this.inlineEdit(target, field === 'title' ? score.meta.title : score.meta.composer ?? '', (v) => {
        if (field === 'title') this.settings.title = v;
        else this.settings.composer = v;
        this.edit(C.setTitle(this.score!, this.settings.title, this.settings.composer));
      });
      return true;
    }
    const label = t.closest('g.label, g.labelAbbr');
    if (label) {
      // Labels are not linked to their staff in the SVG: take the staff at the same height in this system.
      const staves = [...(label.closest('g.system')?.querySelector('g.measure')?.querySelectorAll(':scope > g.staff') ?? [])];
      const r = label.getBoundingClientRect();
      const y = r.top + r.height / 2;
      let best = -1;
      let bestD = Infinity;
      staves.forEach((st, i) => {
        const b = st.getBoundingClientRect();
        const d = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      // A grand staff draws two staves for one part.
      const part = score.parts.flatMap((p) => p.staves.map(() => p))[best];
      if (!part) return false;
      const abbr = label.classList.contains('labelAbbr');
      this.inlineEdit(label, abbr ? part.abbr : part.name, (v) => {
        const c = this.channels.find((x) => x.channel === part.channel);
        if (c) {
          if (abbr) c.abbr = v;
          else this.setVoiceName(c, v);
          this.renamePart(c);
          this.renderChannels();
        } else {
          const s = C.clone(this.history!.current);
          const p = s.parts.find((x) => x.id === part.id);
          if (p) {
            if (abbr) p.abbr = v;
            else p.name = v || p.name;
            this.edit(s);
          }
        }
      });
      return true;
    }
    return false;
  }

  /** A text field over an element of the page; Enter or clicking elsewhere saves, Esc cancels. */
  private inlineEdit(over: Element, value: string, commit: (v: string) => void) {
    document.querySelector('.inline-edit')?.remove();
    const r = over.getBoundingClientRect();
    const input = h('input', { type: 'text', class: 'inline-edit', value, 'aria-label': 'Edit text' }) as HTMLInputElement;
    const fs = Math.max(13, Math.min(32, r.height * 0.8));
    Object.assign(input.style, {
      left: `${Math.max(4, r.left - 6)}px`,
      top: `${r.top + r.height / 2 - fs * 0.8}px`,
      width: `${Math.max(160, r.width + 40)}px`,
      fontSize: `${fs}px`,
    });
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      input.remove();
      if (save && v !== value.trim()) commit(v);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    document.body.append(input);
    input.focus();
    input.select();
  }

  /** Clear the recording and score (after confirmation) and show the start screen again. */
  newScore() {
    if (!this.raw && !this.score) return;
    if (!confirm('Clear the recording and the score and go back to the start screen? Download the project first (Export) if you want to keep it.')) return;
    if (this.transport === 'recording' || this.transport === 'countin') this.stopRecording();
    if (this.transport === 'playing') this.stopPlayback();
    if (this.input.demo.running) this.input.demo.stop();
    this.transport = 'idle';
    this.rec = null;
    this.resetForTake();
    const s = defaultSettings();
    s.pageSize = this.settings.pageSize;
    s.chordStyle = this.settings.chordStyle;
    s.meter = this.settings.meter;
    s.bpm = this.settings.bpm;
    this.settings = s;
    this.setSide('inspect');
    this.queueSave();
    this.flash('Cleared. Ready for a new recording.');
    this.renderAll();
  }

  private queueSave() {
    this.saver.queue();
  }

  async exportPdf() {
    const score = this.score;
    if (!score || !this.engraver) return;
    this.flash('Making PDF…');
    try {
      const { exportPdf } = await import('./pdf');
      const eng = this.engraver.render(score, { pageSize: this.settings.pageSize, view: 'page' });
      const blob = await exportPdf(eng, score.meta.title);
      download(blob, `${safeName(score.meta.title)}.pdf`, 'application/pdf');
      this.flash(`PDF saved (${eng.pages.length} page${eng.pages.length > 1 ? 's' : ''}, ${this.settings.pageSize}).`);
    } catch (err) {
      this.flash(`PDF export failed: ${(err as Error).message}`, true);
    }
    this.renderScore();
  }

  // ------------------------------------------------------------------ keyboard
  /**
   * Every key of Score, in the overlay's order. registerKeys owns when a key runs: not while typing in a field or in an
   * open menu or dialog, Space and Enter on a focused control stay the control's (Space on the transport plays), and
   * a select keeps its arrows and Home. A held arrow steps on through the notes or pitches; other keys run once.
   * `when` lets the press go on to the page when there is nothing to act on.
   */
  private keyDefs(): KeyDef[] {
    const sel = () => !!this.score && !!this.selection;
    /** A key that edits the selected note or rest with a command. */
    const edit = (id: string, key: string, label: string, fn: (s: ScoreModel, sel: string) => ScoreModel | string, repeat = false): KeyDef => ({
      id, key, label, when: sel, repeat, run: () => this.edit(fn(this.score!, this.selection!)),
    });
    return [
      { id: 'play', shared: 'play', run: () => this.play(), hint: () => (this.transport === 'playing' ? 'stop' : 'play') },
      { id: 'record', shared: 'record', run: () => this.record(), hint: 'record' },
      { id: 'escape', shared: 'escape', run: () => this.escape(), hint: 'stop' },
      { id: 'loop', shared: 'loop', run: () => this.toggleLoop() },
      { id: 'metronome', shared: 'metronome', run: () => this.toggleMetronome(), hint: 'metronome' },
      { id: 'home', shared: 'home', run: () => this.toStart() },
      { id: 'undo', shared: 'undo', run: () => this.undo(), hint: 'undo' },
      { id: 'redo', shared: 'redo', run: () => this.redo() },
      { id: 'open', shared: 'open', run: () => this.openMenu.open() },
      { id: 'select', shared: 'arrows', key: ['ArrowLeft', 'ArrowRight'], label: 'Select note', repeat: true, when: () => !!this.score, run: (_e, k) => this.selectNext(k === 'ArrowRight' ? 1 : -1), hint: 'select note' },
      { id: 'semitone-up', shared: 'arrows', key: 'ArrowUp', label: 'Semitone up', repeat: true, when: sel, run: () => this.edit(C.changePitch(this.score!, this.selection!, 1)) },
      { id: 'semitone-down', shared: 'arrows', key: 'ArrowDown', label: 'Semitone down', repeat: true, when: sel, run: () => this.edit(C.changePitch(this.score!, this.selection!, -1)) },
      { id: 'delete', shared: 'delete', label: 'Turn into a rest', when: sel, run: () => this.deleteSelected() },
      edit('octave-up', 'Mod+ArrowUp', 'Octave up', (s, id) => C.changePitch(s, id, 12), true),
      edit('octave-down', 'Mod+ArrowDown', 'Octave down', (s, id) => C.changePitch(s, id, -12), true),
      {
        id: 'staff', key: ['Alt+ArrowUp', 'Alt+ArrowDown'], label: 'Staff', repeat: true, when: sel,
        run: (_e, k) => this.setSelection(C.staffNeighbour(this.score!, this.selection!, k === 'Alt+ArrowUp' ? -1 : 1) ?? this.selection),
      },
      ...DURATIONS.map(([v, label, key]) => edit(`duration-${v}`, key, label, (s, id) => C.setDuration(s, id, v))),
      edit('dot', '.', 'Dot', (s, id) => C.toggleDot(s, id)),
      edit('tie', 'T', 'Tie', (s, id) => C.toggleTie(s, id)),
      edit('respell', 'J', 'Respell', (s, id) => C.respellNote(s, id)),
      { id: 'enter-note', key: 'N', label: 'Enter note', when: sel, run: () => this.enterNoteSelected() },
      edit('accent', 'A', 'Accent', (s, id) => C.toggleMark(s, id, 'accent')),
      edit('staccato', 'S', 'Staccato', (s, id) => C.toggleMark(s, id, 'staccato')),
      edit('trill', 'W', 'Trill', (s, id) => C.toggleMark(s, id, 'trill')),
      edit('ghost', 'G', 'Ghost', (s, id) => C.toggleGhost(s, id)),
      { id: 'voice', key: 'V', label: 'Voice', when: sel, run: () => this.moveVoice(this.selection!) },
    ];
  }

  /** Esc (§5.1): the open panel view first, then the selection, then the transport. */
  private escape() {
    if (this.dismissStart()) return;
    if (this.side !== 'inspect') this.toggleSide(this.side);
    else if (this.selection) this.setSelection(null);
    else if (this.transport !== 'idle') this.stop();
  }

  /** ←/→: the next or previous note or rest; with nothing selected, the first one. */
  private selectNext(dir: 1 | -1) {
    this.dismissStart();
    const s = this.score!;
    const sel = this.selection;
    if (!sel) this.setSelection(s.parts[0]?.staves[0].measures[0].voices[0].events[0]?.id ?? null);
    else this.setSelection(C.neighbour(s, sel, dir) ?? sel);
  }

  private deleteSelected() {
    const s = this.score!;
    const sel = this.selection!;
    const loc = C.locate(s, sel);
    this.edit(C.deleteNote(s, sel));
    if (loc && loc.event.kind === 'note' && loc.event.notes.length === 1) {
      const bar = this.score!.parts[loc.pi].staves[loc.si].measures[loc.mi];
      // Select what now stands at that place: the rest left by a note (graces before it go too, so indexes shift),
      // or the main note of a deleted grace. The last note of a lower voice takes the voice with it: the selection
      // then goes to the upper voice there.
      const at = fracToTicks(loc.event.at);
      const ev = bar.voices[loc.vi]?.events.find((x) => !x.grace && fracToTicks(x.at) === at) ?? [...bar.voices[0].events].reverse().find((x) => !x.grace && fracToTicks(x.at) <= at);
      this.setSelection(ev?.id ?? null);
    } else if (loc) this.setSelection(loc.event.id);
  }

  private enterNoteSelected() {
    const s = this.score!;
    const sel = this.selection!;
    const loc = C.locate(s, sel);
    this.edit(C.enterNote(s, sel));
    if (loc) this.setSelection(this.score!.parts[loc.pi].staves[loc.si].measures[loc.mi].voices[loc.vi]?.events[loc.ei]?.id ?? null);
  }

  /**
   * Move the selection to the other voice and keep it selected: by its event, or, when it joined a chord there or
   * was one note of a chord, by its note, drawn on its own as an event when it stands alone.
   */
  private moveVoice(id: string) {
    const before = this.score;
    const loc = before && C.locate(before, id);
    if (!before || !loc) return;
    this.edit(C.moveToVoice(before, id));
    const now = this.score;
    if (!now || now === before) return;
    const notes = loc.event.kind === 'note' ? (loc.note && loc.event.notes.length > 1 ? [loc.note.id] : loc.event.notes.map((n) => n.id)) : [];
    for (const cand of [id, ...notes]) {
      const l = C.locate(now, cand);
      if (l) return this.setSelection(l.event.kind === 'note' && l.event.notes.length === 1 ? l.event.id : cand);
    }
    // A unison joined a chord that already had its pitch: select that chord.
    const at = fracToTicks(loc.event.at);
    const bar = now.parts[loc.pi].staves[loc.si].measures[loc.mi];
    // The other voice: the lower one when moving down; when moving up, the upper one, and it is index 0 either way
    // once an emptied lower voice is gone.
    const other = bar.voices[loc.vi === 0 ? 1 : 0] ?? bar.voices[0];
    const there = other.events.find((x) => x.kind === 'note' && fracToTicks(x.at) === at);
    this.setSelection(there?.id ?? null);
  }

  undo() {
    this.dismissStart();
    if (this.history?.undo()) {
      if (this.selection && !C.locate(this.history.current, this.selection)) this.selection = null;
      this.renderAll();
      this.queueSave();
    }
  }

  redo() {
    this.dismissStart();
    if (this.history?.redo()) {
      this.renderAll();
      this.queueSave();
    }
  }

  setSelection(id: string | null) {
    this.selection = id;
    this.el.score.querySelectorAll('.sel').forEach((e) => e.classList.remove('sel'));
    if (id) {
      const el = this.el.score.querySelector(`[data-id="${id}"]`);
      el?.classList.add('sel');
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const loc = this.score && C.locate(this.score, id);
      if (loc) {
        this.rangeFrom = this.rangeTo = loc.mi + 1;
        this.startBar = loc.mi;
      }
    }
    this.renderInspector();
  }

  private onScoreClick(e: MouseEvent) {
    const t = e.target as Element;
    if (t.closest('button, input, select, a')) return;
    if (this.editTextOnPage(t)) return;
    const item = t.closest('g.note, g.chord, g.rest, g.mRest');
    if (item) {
      // a note inside a chord selects that note; otherwise the event
      const id = item.getAttribute('data-id');
      if (id) {
        this.setSelection(id);
        return;
      }
    }
    const measure = t.closest('g.measure');
    if (measure && this.score) {
      const n = Number(measure.getAttribute('data-id')?.replace('m', '')) - 1;
      if (Number.isFinite(n) && n >= 0) {
        if (e.shiftKey) {
          const a = Math.min(this.startBar, n);
          const b = Math.max(this.startBar, n);
          this.loop = { from: a, to: b };
          this.flash(`Loop bars ${a + 1}–${b + 1}.`);
        } else {
          this.startBar = n;
          this.loop = null;
          this.flash(`Play from bar ${n + 1}. Shift-click another bar to loop.`);
        }
        this.setSelection(null);
        this.renderTransport();
      }
    }
  }

  // ------------------------------------------------------------------ periodic
  private tick() {
    this.renderClock();
    if (this.transport === 'recording' || this.transport === 'countin') {
      const rec = this.rec!;
      const now = performance.now();
      if (now - rec.startT > MAX_RECORDING_MS) {
        this.stopRecording();
        this.flash('Recording stopped at the 30-minute limit.', true);
        return;
      }
      if (rec.clock && rec.clockTimes.length && now - rec.clockTimes[rec.clockTimes.length - 1] > 500) {
        // Shown again on every tick: the same notice changes nothing, and one the user dismissed stays away. An
        // unplugged input explains the silence better: its notice stays, and Clock back. still follows the replug.
        const port = this.hub.input(this.input.currentId);
        if (port && !this.unpluggedInput) showNotice(this.shell.notice, clockLostNotice(port.name, 'Still recording at the last tempo.'));
        this.clockLost = true;
      } else if (this.clockLost) {
        this.endClockLost();
        this.flash('Clock back.');
      }
      this.drawLive();
      const beats = this.beatsAt(now);
      const bpb = (barTicks(this.settings.meter) / 480) || 4;
      this.posText(beats * 480, null);
      const complete = Math.floor(beats / bpb) - 1;
      if (complete > rec.lastBarRendered && complete >= 0) {
        rec.lastBarRendered = complete;
        void this.liveNotation(complete);
      }
    }
  }

  private posText(tick: number, barStarts: number[] | null) {
    const el = this.shell.toolbar!.querySelector('.pos');
    if (!el) return;
    let bar = 0;
    let rel = tick;
    if (barStarts) {
      for (let i = 0; i < barStarts.length; i++) if (barStarts[i] <= tick) bar = i;
      rel = tick - barStarts[bar];
    } else {
      const bl = barTicks(this.settings.meter);
      bar = Math.floor(Math.max(0, tick) / bl);
      rel = Math.max(0, tick) - bar * bl;
    }
    const beatLen = 1920 / this.settings.meter.unit;
    el.textContent = `${bar + 1}:${Math.floor(rel / beatLen) + 1}`;
  }

  // ------------------------------------------------------------------ live view
  private drawLive() {
    const canvas = this.el.score.querySelector('#roll') as HTMLCanvasElement | null;
    const rec = this.rec;
    if (!canvas || !rec) return;
    const known = rec.clock || rec.origin !== undefined;
    drawRoll(canvas, {
      notes: rec.live,
      now: this.beatsAt(performance.now()),
      beatsPerBar: known ? barTicks(this.settings.meter) / 480 : null,
      channels: [...this.channels].sort((a, b) => a.order - b.order).map((c) => ({ ch: c.channel, name: c.name })),
    });
  }

  /** Phase 2: provisional notation of completed bars, one bar behind (§5.3). */
  private async liveNotation(upTo: number) {
    const rec = this.rec;
    if (!rec || !this.engraver || this.liveBusy) return;
    this.liveBusy = true;
    try {
      const raw: RawRecording = {
        source: 'live',
        events: rec.events.slice(),
        timing: { clock: rec.clock && rec.clockTimes.length > 24, bpm: this.settings.bpm, origin: rec.origin ?? rec.startT, startPulse: rec.startPulse, phaseUnknown: rec.phaseUnknown, stop: performance.now() },
      };
      const { score } = transcribe(raw, this.channels, { ...this.settings, chordSymbols: false });
      const last = Math.min(upTo, score.measures.length - 1);
      if (last < 0) return;
      const eng = this.engraver.render(score, { pageSize: 'A4', view: 'scroll', zoom: 30 }, { upTo: last });
      const box = this.el.score.querySelector('.livescore');
      if (box && this.rec === rec) {
        box.innerHTML = eng.pages[0];
        box.scrollLeft = box.scrollWidth;
      }
    } catch (err) {
      console.warn('live notation', err);
    } finally {
      this.liveBusy = false;
    }
  }

  // ------------------------------------------------------------------ messages
  /** The MIDI chip changed: the permission, the picked ports, an unplug or a replug. */
  private onMidiChange(sel: MidiChipSelection) {
    const input = sel.inputs[0];
    // An unplugged input reads as no input in use; Score keeps listening to it, so a take goes on once it is back.
    const gone = sel.unplugged?.direction === 'input' && !input && !!this.input.currentId ? sel.unplugged.name : null;
    if (gone) {
      if (this.unpluggedInput !== gone) showNotice(this.shell.notice, unpluggedNotice(gone, 'Plug it back in or pick another input.'));
      this.unpluggedInput = gone;
    } else {
      if (this.unpluggedInput) noticeBar(this.shell.notice).clear('unplugged');
      this.unpluggedInput = null;
      const id = input?.id ?? '';
      if (id !== this.input.currentId) {
        this.input.select(id);
        this.clockMon.times = [];
        // Kept by name for the next visit; an unplug or a saved port still pending keeps what was saved.
        if (input) localStorage.setItem(INPUT_KEY, input.name);
        else localStorage.removeItem(INPUT_KEY);
      }
    }
    if (input) this.takeWaitsForMidi = false;
    if (sel.output) localStorage.setItem(OUTPUT_KEY, sel.output.name);
    // No output in use: unplugged keeps the saved name for the replug; Choose… forgets it.
    else if (sel.unplugged?.direction !== 'output') localStorage.removeItem(OUTPUT_KEY);
    // While the picked output is unplugged, playback uses the built-in sounds.
    this.outputId = sel.output?.id ?? '';
    if (sel.state === 'refused' && this.takeWaitsForMidi) {
      this.takeWaitsForMidi = false;
      showNotice(this.shell.notice, refusedNotice(this.hub));
    } else if (sel.state !== 'refused') noticeBar(this.shell.notice).clear('midi-refused');
    this.renderAll();
  }

  private endClockLost() {
    this.clockLost = false;
    noticeBar(this.shell.notice).clear('clock-lost');
  }

  flash(text: string, err = false) {
    this.shell.say(text, err);
  }

  // ================================================================== rendering
  renderAll() {
    this.renderTransport();
    this.renderChannels();
    this.renderInspector();
    this.renderScore();
  }

  private renderClock() {
    const el = this.shell.toolbar!.querySelector('.clock');
    if (!el) return;
    const present = this.clockPresent();
    const lost = this.transport === 'recording' && this.rec?.clock && !present;
    el.className = `clock ${lost ? 'lost' : present ? 'ok' : ''}`;
    el.textContent = lost ? 'Clock lost' : present ? `Clock ${this.clockBpm()?.toFixed(1) ?? '…'}` : 'No clock';
    const bpm = this.shell.toolbar!.querySelector('.bpm') as HTMLInputElement | null;
    if (bpm) bpm.disabled = present;
  }

  renderTransport() {
    const t = this.shell.toolbar!;
    // Everything but group 7 is rebuilt: its popovers keep their state and focus across renders.
    for (const c of [...t.children]) if (c !== this.group7) c.remove();
    if (this.group7.parentElement !== t) t.append(this.group7);
    this.exportMenu.button.disabled = !this.score;
    const recState = this.transport === 'recording' || this.transport === 'countin' ? 'on' : this.transport === 'armed' ? 'armed' : '';
    const recBtn = h('button', { class: `btn tbtn rec ${recState === 'armed' ? 'armed' : ''}`, 'aria-label': 'Record', 'aria-pressed': String(!!recState), onclick: () => this.record() });
    recBtn.innerHTML = ICON.rec;
    const playBtn = h('button', { class: 'btn tbtn', 'aria-pressed': String(this.transport === 'playing'), 'aria-label': 'Play', disabled: !this.score || this.transport === 'recording', onclick: () => this.play() });
    playBtn.innerHTML = ICON.play;
    const stopBtn = h('button', { class: 'btn tbtn', 'aria-label': 'Stop', onclick: () => this.stop() });
    stopBtn.innerHTML = ICON.stop;
    const loopBtn = h('button', {
      class: 'btn tbtn', 'aria-pressed': String(!!this.loop),
      'aria-label': 'Loop',
      onclick: () => this.toggleLoop(),
    });
    loopBtn.innerHTML = ICON.loop;
    this.transportGroup.replaceChildren(recBtn, playBtn, stopBtn, loopBtn);
    const bpm = h('input', {
      type: 'number',
      class: 'bpm num',
      min: 20,
      max: 300,
      step: 0.1,
      value: this.settings.bpm,
      'aria-label': 'Tempo (BPM)',
      title: 'Tempo when no MIDI clock is coming in',
      onchange: (e: Event) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (v >= 20 && v <= 300) this.changeTranscription(() => (this.settings.bpm = v));
      },
    });
    const meter = select(METERS, meterStr(this.settings.meter), (v) => this.changeTranscription(() => (this.settings.meter = parseMeter(v))), { 'aria-label': 'Time signature' });
    const tap = h('button', { class: 'btn', title: 'Tap tempo', onclick: () => this.tapTempo() }, 'Tap');
    const metronomeBtn = h('button', { class: 'btn', 'aria-pressed': String(this.metronome), onclick: () => this.toggleMetronome() }, 'Metronome');
    const undoBtn = h('button', { class: 'btn', disabled: !this.history?.canUndo, onclick: () => this.undo() }, 'Undo');
    const redoBtn = h('button', { class: 'btn', disabled: !this.history?.canRedo, onclick: () => this.redo() }, 'Redo');
    this.group7.before(
      this.transportGroup,
      h('div', { class: 'pos num', 'aria-label': 'Position (bar:beat)' }, '1:1'),
      h('div', { class: 'sep' }),
      h('div', { class: 'tgroup' }, h('span', { class: 'clock' }, 'No clock'), h('label', { class: 'field' }, h('span', { class: 'lbl' }, 'BPM'), bpm), tap, meter),
      metronomeBtn,
      h('label', { class: 'field', title: 'Bars of clicks before recording without clock' }, h('span', { class: 'lbl' }, 'Count-in'), select(COUNT_IN_OPTIONS, String(this.countInBars), (v) => (this.countInBars = Number(v)))),
      h('div', { class: 'spacer' }),
      h('div', { class: 'tgroup' },
        undoBtn,
        redoBtn,
      ),
    );
    // Linked once in the page, so each render's link drops the controls the last render threw away.
    this.keys.link('record', recBtn);
    this.keys.link('play', playBtn, 'Play / stop');
    this.keys.link('escape', stopBtn);
    this.keys.link('loop', loopBtn, this.loop ? `Loop bars ${this.loop.from + 1}–${this.loop.to + 1} (L or click to clear)` : 'Loop: shift-click a bar in the score to set the range');
    this.keys.link('metronome', metronomeBtn, 'Metronome: clicks while recording and playing');
    this.keys.link('undo', undoBtn);
    this.keys.link('redo', redoBtn);
    this.renderClock();
    // Transport state and the score's size both live in the status bar.
    this.renderStatus();
  }

  private taps: number[] = [];
  private tapTempo() {
    const now = performance.now();
    this.taps = this.taps.filter((t) => now - t < 2500);
    this.taps.push(now);
    if (this.taps.length >= 3) {
      const iv = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
      const bpm = Math.round(60000 / iv);
      if (bpm >= 20 && bpm <= 300) {
        this.settings.bpm = bpm;
        const el = this.shell.toolbar!.querySelector('.bpm') as HTMLInputElement | null;
        if (el) el.value = String(bpm);
      }
    }
  }

  /** The right panel's view and its title change together. */
  private setSide(s: Side) {
    this.side = s;
    this.shell.setPanelTitle('right', SIDE_TITLES[s]);
  }

  private toggleSide(s: Side) {
    this.showSide(this.side === s ? 'inspect' : s);
  }

  private showSide(s: Side) {
    this.setSide(s);
    this.renderInspector();
    // A view opened from a menu or the status bar must be seen: the panel opens, or below 1100px its tab comes
    // forward. After filling it, so focus moves into its new content.
    if (this.side !== 'inspect') this.shell.reveal('right');
  }

  // ------------------------------------------------------------------ channel panel
  renderChannels() {
    const root = this.shell.left!;
    root.innerHTML = '';
    if (!this.channels.length) {
      root.append(h('p', { class: 'dim' }, 'Every MIDI channel that sends notes gets a voice here.'));
      return;
    }
    const list = [...this.channels].sort((a, b) => a.order - b.order);
    const reorder = (from: number, to: number) => {
      const arr = list.slice();
      const [m] = arr.splice(from, 1);
      arr.splice(to, 0, m);
      arr.forEach((c, i) => (c.order = i));
      this.userOrdered = true;
      this.changeTranscription(() => {});
    };
    list.forEach((c, idx) => {
      const change = (fn: () => void, needsTranscribe = true) => {
        if (needsTranscribe) this.changeTranscription(fn);
        else {
          fn();
          this.queueSave();
        }
      };
      const row = h('div', { class: 'voice', draggable: 'true', 'data-idx': idx });
      row.addEventListener('dragstart', (e) => e.dataTransfer?.setData('text/plain', String(idx)));
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        row.classList.add('drop');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drop'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const from = Number(e.dataTransfer?.getData('text/plain'));
        if (Number.isFinite(from) && from !== idx) reorder(from, idx);
      });
      const nameIn = h('input', { type: 'text', class: 'name', value: c.name, 'aria-label': `Name of channel ${c.channel + 1}` });
      nameIn.addEventListener('change', () => change(() => {
        this.setVoiceName(c, nameIn.value.trim());
        this.renamePart(c);
      }, false));
      const abbrIn = h('input', { type: 'text', class: 'abbr', value: c.abbr, 'aria-label': 'Abbreviation', title: 'Abbreviation (shown after the first system)' });
      abbrIn.addEventListener('change', () => change(() => {
        c.abbr = abbrIn.value.trim();
        this.renamePart(c);
      }, false));
      const chk = (label: string, val: boolean, set: (v: boolean) => void, title?: string) =>
        h('label', { class: 'chk', title: title ?? label }, h('input', { type: 'checkbox', checked: val, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), label);
      row.append(
        h('div', { class: 'row' },
          h('span', { class: 'ch num', title: 'MIDI channel' }, String(c.channel + 1)),
          nameIn,
          h('span', { class: 'order' },
            h('button', { class: 'btn small', title: 'Move up', 'aria-label': 'Move voice up', disabled: idx === 0, onclick: () => reorder(idx, idx - 1) }, '▲'),
            h('button', { class: 'btn small', title: 'Move down', 'aria-label': 'Move voice down', disabled: idx === list.length - 1, onclick: () => reorder(idx, idx + 1) }, '▼'),
          ),
        ),
        h('div', { class: 'row' },
          h('span', { class: 'ch' }),
          select(this.devices, deviceOf(c), (id) => void this.pickDevice(c, id), { class: 'device', 'aria-label': `Device on channel ${c.channel + 1}`, title: 'The device that plays this voice: its drum sounds and names' }),
        ),
        h('div', { class: 'row' },
          h('span', { class: 'ch' }),
          abbrIn,
          chk('Drums', c.drum, (v) => void this.setDrum(c, v)),
          chk('Show', c.visible, (v) => change(() => (c.visible = v))),
        ),
        h('div', { class: 'row' },
          h('span', { class: 'ch' }),
          !c.drum && chk('Chords', c.useForChords, (v) => change(() => (c.useForChords = v)), 'Use this voice for chord symbols'),
          !c.drum && chk('Grand', c.grandStaff, (v) => change(() => (c.grandStaff = v)), 'Grand staff: treble and bass, split at middle C'),
          !c.drum && chk('Two voices', c.twoVoices, (v) => change(() => (c.twoVoices = v)), 'Split independent lines on each staff into an upper and a lower voice'),
          chk('Marks', c.articulations, (v) => change(() => (c.articulations = v)), 'Accents, staccato, ghost notes, slurs'),
          chk('Dyn.', c.dynamics, (v) => change(() => (c.dynamics = v)), 'Dynamics and hairpins'),
        ),
      );
      if (c.drum) row.append(this.drumMapEditor(c));
      root.append(row);
    });
  }

  /** The latest device pick per voice, so a profile that loads late can't overwrite a newer pick. */
  private devicePicks = new WeakMap<ChannelSettings, number>();

  /** Sets the device that plays a voice; a drum voice takes its drum sounds and names (§5.2). */
  private async pickDevice(c: ChannelSettings, id: string) {
    const pick = (this.devicePicks.get(c) ?? 0) + 1;
    this.devicePicks.set(c, pick);
    try {
      const p = await this.profiles.profile(id);
      if (this.devicePicks.get(c) !== pick) return;
      // Only a drum voice's notation depends on the device; a melodic voice just records it.
      if (c.drum) this.changeTranscription(() => setDevice(c, p));
      else {
        setDevice(c, p);
        this.queueSave();
      }
    } catch (e) {
      this.flash(`Could not load the device: ${(e as Error).message}`, true);
      this.renderChannels();
    }
  }

  /** Marks a voice as drums or not; a voice becoming drums takes its device's drum sounds. */
  private async setDrum(c: ChannelSettings, drum: boolean) {
    let map = c.drumMap;
    if (drum) {
      try {
        map = drumMapFor(await this.profiles.profile(deviceOf(c)));
      } catch {
        /* the device can't be loaded: keep the map the voice has */
      }
    }
    this.changeTranscription(() => {
      c.drum = drum;
      c.drumMap = map;
    });
  }

  /** Rename a voice; an abbreviation that was derived from the old name follows the new one. */
  private setVoiceName(c: ChannelSettings, name: string) {
    if (!name || name === c.name) return;
    if (c.abbr === abbreviate(c.name)) c.abbr = abbreviate(name);
    c.name = name;
  }

  private renamePart(c: ChannelSettings) {
    if (!this.history) return;
    const s = C.clone(this.history.current);
    const p = s.parts.find((x) => x.channel === c.channel);
    if (p) {
      p.name = c.name;
      p.abbr = c.abbr;
      this.edit(s);
    }
  }

  private drumMapEditor(c: ChannelSettings): HTMLElement {
    const det = h('details', {}, h('summary', { class: 'lbl' }, 'Drum map'));
    const used = new Set<number>();
    if (this.raw) for (const e of this.raw.events) if ((e.bytes[0] & 0xf0) === 0x90 && (e.bytes[0] & 15) === c.channel) used.add(e.bytes[1]);
    const unmapped = [...used].filter((n) => !c.drumMap.some((d) => d.notes.includes(n)));
    const table = h('table', { class: 'drummap' }, h('tr', {}, h('td', { class: 'lbl' }, 'Name'), h('td', { class: 'lbl' }, 'Notes'), h('td', { class: 'lbl', title: 'Steps above the bottom line' }, 'Pos'), h('td', { class: 'lbl' }, 'Head')));
    const apply = () => this.changeTranscription(() => {});
    c.drumMap.forEach((d, i) => {
      const name = h('input', { type: 'text', value: d.name, 'aria-label': 'Instrument name' });
      name.addEventListener('change', () => {
        d.name = name.value;
        this.queueSave();
      });
      const notes = h('input', { type: 'text', class: 'n', value: d.notes.join(','), 'aria-label': 'MIDI notes' });
      notes.addEventListener('change', () => {
        d.notes = notes.value.split(/[ ,]+/).map(Number).filter((n) => n >= 0 && n < 128);
        apply();
      });
      const pos = h('input', { type: 'number', value: d.position, min: -4, max: 14, style: 'width:44px', 'aria-label': 'Staff position' });
      pos.addEventListener('change', () => {
        d.position = Number(pos.value);
        apply();
      });
      const head = select([['normal', '●'], ['x', '×']], d.head, (v) => {
        d.head = v as 'normal' | 'x';
        apply();
      }, { 'aria-label': 'Notehead' });
      table.append(h('tr', { 'data-i': i }, h('td', {}, name), h('td', {}, notes), h('td', {}, pos), h('td', {}, head)));
    });
    det.append(table);
    if (unmapped.length) det.append(h('p', { class: 'lbl' }, `Not in the map (drawn on the middle line): ${unmapped.join(', ')}`));
    det.append(
      h('div', { class: 'btnrow' },
        h('button', { class: 'btn', onclick: () => {
          c.drumMap.push({ notes: unmapped.length ? [unmapped[0]] : [], name: 'New', position: FALLBACK_DRUM.position, head: 'normal' });
          apply();
        } }, 'Add instrument'),
      ),
    );
    return det;
  }

  // ------------------------------------------------------------------ inspector
  renderInspector() {
    const root = this.shell.right!;
    root.innerHTML = '';
    if (this.side === 'pdf' && this.score) return this.renderPdf(root, this.score);
    if (this.side === 'about') return this.renderAbout(root);
    const s = this.score;
    if (!s) {
      root.append(h('p', { class: 'dim' }, 'Once there is a score, its settings and the selected note or rest show here.'));
      return;
    }
    // selection
    const loc = this.selection ? C.locate(s, this.selection) : null;
    if (loc) {
      root.append(this.selectionPanel(s, loc));
      // Titles and aria-keyshortcuts from the key map (ui-conventions §5.3), once the buttons are in the page.
      for (const el of root.querySelectorAll<HTMLElement>('[data-key]')) this.keys.link(el.dataset.key!, el, el.title || undefined);
    }
    else root.append(h('p', { class: 'dim' }, 'Click a note or rest. Click a bar to play from there; shift-click to loop.'));

    // staff
    const pi = loc?.pi ?? 0;
    const part = s.parts[pi];
    if (part) {
      root.append(h('h3', {}, `Staff: ${part.name}`));
      if (!part.drum) {
        // A grand staff has a clef per staff.
        part.staves.forEach((st, si) => {
          const label = part.staves.length === 1 ? 'Clef' : si === 0 ? 'Upper clef' : 'Lower clef';
          root.append(h('div', { class: 'kv' }, h('span', {}, label), select(CLEFS, st.clefs[0].clef, (v) => this.edit(C.setClef(s, part.id, si, v as ClefName)), { 'aria-label': label })));
        });
      }
      const ch = this.channels.find((c) => c.channel === part.channel);
      if (ch && this.info?.grandStaff.includes(ch.channel)) {
        root.append(
          h('p', { class: 'suggest' }, 'This part covers a wide range. ',
            h('button', { class: 'btn', onclick: () => this.changeTranscription(() => (ch.grandStaff = true)) }, 'Use a grand staff')),
        );
      }
    }

    // score
    root.append(h('h3', {}, 'Score'));
    const title = h('input', { type: 'text', value: s.meta.title, 'aria-label': 'Title' });
    title.addEventListener('change', () => {
      this.settings.title = title.value;
      this.edit(C.setTitle(this.score!, title.value, this.settings.composer));
    });
    const composer = h('input', { type: 'text', value: s.meta.composer ?? '', 'aria-label': 'Composer' });
    composer.addEventListener('change', () => {
      this.settings.composer = composer.value;
      this.edit(C.setTitle(this.score!, this.settings.title, composer.value));
    });
    root.append(h('div', { class: 'kv' }, h('span', {}, 'Title'), title), h('div', { class: 'kv' }, h('span', {}, 'Composer'), composer));
    const key = s.measures[0].key ?? { fifths: 0, mode: 'major' };
    const keyOpts: [string, string][] = [];
    for (let f = -7; f <= 7; f++) for (const m of ['major', 'minor'] as const) keyOpts.push([`${f}${m}`, keyName({ fifths: f, mode: m })]);
    const setKey = (k: KeySig) => {
      this.settings.key = k;
      this.edit(C.setKey(this.score!, k));
    };
    const keyOf = (v: string): KeySig => ({ fifths: parseInt(v, 10), mode: v.endsWith('minor') ? 'minor' : 'major' });
    root.append(h('div', { class: 'kv' }, h('span', {}, 'Key'), select(keyOpts, `${key.fifths}${key.mode}`, (v) => setKey(keyOf(v)), { 'aria-label': 'Key' })));
    // A key change starts at the selected bar and runs to the next change; picking the key before it removes it.
    if (loc && loc.mi > 0) {
      const here = C.keyAt(s, loc.mi);
      const label = `Key from bar ${loc.mi + 1}`;
      root.append(h('div', { class: 'kv' }, h('span', {}, label), select(keyOpts, `${here.fifths}${here.mode}`, (v) => this.edit(C.setKey(this.score!, keyOf(v), loc.mi)), { 'aria-label': label, title: 'Key change at the selected bar, up to the next change' })));
      if (s.measures[loc.mi].key) {
        const before = C.keyAt(s, loc.mi - 1);
        root.append(h('p', { class: 'lbl' }, `Key changes here. `, h('button', { class: 'linkbtn', onclick: () => this.edit(C.setKey(this.score!, before, loc.mi)) }, `Back to ${keyName(before)}`)));
      }
    }
    // A tempo change at the selected bar, shown as the marking shows it: a dotted quarter in compound meters.
    if (loc && loc.mi > 0) {
      const meter = s.measures[loc.mi].meter;
      const compound = meter.unit >= 8 && meter.count % 3 === 0;
      const toShown = (bpm: number) => Math.round((compound ? (bpm * 2) / 3 : bpm) * 10) / 10;
      const label = `Tempo from bar ${loc.mi + 1}`;
      const [lo, hi] = [toShown(20), toShown(400)];
      const input = h('input', { type: 'number', min: String(lo), max: String(hi), step: 'any', value: String(toShown(C.tempoAt(s, loc.mi))), 'aria-label': label, title: compound ? 'Dotted quarter notes per minute' : 'Quarter notes per minute' });
      input.addEventListener('change', () => {
        const v = Number(input.value);
        // Checked in the unit the field shows; setTempo checks again in quarter notes.
        if (!input.value || !(v >= lo && v <= hi)) return this.flash(`Tempo must be between ${lo} and ${hi}.`, true);
        this.edit(C.setTempo(this.score!, Math.round((compound ? (v * 3) / 2 : v) * 10) / 10, loc.mi));
      });
      root.append(h('div', { class: 'kv' }, h('span', {}, `${label} (${compound ? '♩.' : '♩'})`), input));
      if (s.measures[loc.mi].tempo !== undefined) {
        const before = C.tempoAt(s, loc.mi - 1);
        root.append(h('p', { class: 'lbl' }, 'Tempo changes here. ', h('button', { class: 'linkbtn', onclick: () => this.edit(C.setTempo(this.score!, before, loc.mi)) }, `Back to ${toShown(before)}`)));
      }
    }
    const cands = this.info?.keyCandidates;
    if (cands && cands.length === 2 && cands[0].score > 0) {
      const alt = cands.find((c) => c.fifths !== key.fifths || c.mode !== key.mode);
      if (alt) root.append(h('p', { class: 'lbl' }, `Detected: ${keyName(cands[0])} — or `, h('button', { class: 'linkbtn', onclick: () => setKey({ fifths: alt.fifths, mode: alt.mode }) }, `${keyName(alt)}?`)));
    }
    const offer = this.tempoOffer();
    if (offer) {
      const { est } = offer;
      // A take can't tell eighths at 72 from quarters at 144: half and double are one click away.
      const others = est.alternatives.filter((x) => x >= 30 && x <= 300);
      root.append(h('p', { class: 'suggest' }, `From the notes: ♩ = ${est.bpm}${offer.bar ? ', bar 1 on the first strong beat' : ''}. `,
        h('button', { class: 'btn', onclick: () => this.useTempo(est.bpm, est.origin) }, 'Use this tempo'),
        ...others.map((x) => h('button', { class: 'linkbtn', onclick: () => this.useTempo(x, est.origin) }, ` or ♩ = ${x}`))));
    } else if (this.retime?.used && this.raw === this.retime.used) {
      root.append(h('p', { class: 'lbl' }, `Timed from the notes (♩ = ${this.retime.used.timing.bpm}). `,
        h('button', { class: 'linkbtn', onclick: () => this.useRecordedTiming() }, 'Use the recorded timing')));
    }
    // Detected key changes (§6.8) are proposals, as the detected key is: one click applies each. For anything
    // transcribed (a take or a MIDI file); a MusicXML score has its key changes written in it.
    if (this.raw) {
      for (const c of this.keyChangesOf(s, key).filter((c) => C.keyAt(s, c.measure).fifths !== c.key.fifths)) {
        root.append(h('p', { class: 'suggest' }, `Key change at bar ${c.measure + 1}: ${keyName(c.key)}? `,
          h('button', { class: 'btn', onclick: () => this.edit(C.setKey(this.score!, c.key, c.measure)) }, `Change to ${keyName(c.key)}`)));
      }
    }
    const mg = this.info?.meterGuess;
    if (mg && meterStr(mg) !== meterStr(this.settings.meter)) {
      root.append(h('div', { class: 'suggest' }, `This looks like ${meterStr(mg)}. `, h('button', { class: 'btn', onclick: () => this.changeTranscription(() => (this.settings.meter = mg)) }, `Switch to ${meterStr(mg)}`)));
    }
    // Grid, swing and chord detection shape the transcription; a score without a recording has none.
    if (this.raw) root.append(
      h('div', { class: 'kv' }, h('span', {}, 'Grid'), select(GRIDS, this.settings.grid, (v) => this.changeTranscription(() => (this.settings.grid = v as GridName)), { title: 'Quantization grid; Auto picks per beat' })),
      h('div', { class: 'kv' }, h('span', {}, 'Swing'), select([['auto', 'Detect'], ['off', 'Off']], this.settings.swing, (v) => this.changeTranscription(() => (this.settings.swing = v as 'auto' | 'off'))),
      ),
    );
    if (s.meta.swing) root.append(h('p', { class: 'lbl' }, `Swing ${Math.round(s.meta.swing * 100)}% detected; written straight with a “Swing” mark.`));
    root.append(
      this.raw ? h('div', { class: 'kv' }, h('span', {}, 'Chords'), select([['on', 'Show symbols'], ['off', 'Off']], this.settings.chordSymbols ? 'on' : 'off', (v) => this.changeTranscription(() => (this.settings.chordSymbols = v === 'on')))) : '',
      h('div', { class: 'kv' }, h('span', {}, 'Chord style'), select([['standard', 'Am7, Cmaj7'], ['jazz', 'A–7, C△7']], s.meta.chordStyle, (v) => {
        this.settings.chordStyle = v as 'standard' | 'jazz';
        const n = C.clone(s);
        n.meta.chordStyle = this.settings.chordStyle;
        this.edit(n);
      })),
      h('div', { class: 'kv' }, h('span', {}, 'Page'), select([['A4', 'A4'], ['Letter', 'Letter']], this.settings.pageSize, (v) => {
        this.settings.pageSize = v as 'A4' | 'Letter';
        const n = C.clone(s);
        n.meta.pageSize = this.settings.pageSize;
        this.edit(n);
      })),
      h('div', { class: 'kv' }, h('span', {}, 'View'), select([['page', 'Pages (as printed)'], ['scroll', 'One long line']], this.view, (v) => {
        this.view = v as 'page' | 'scroll';
        this.renderScore();
      })),
      h('div', { class: 'kv' }, h('span', {}, 'Zoom'), h('div', { class: 'btnrow', style: 'margin:0' },
        h('button', { class: 'btn', 'aria-label': 'Zoom out', onclick: () => { this.zoom = Math.max(25, this.zoom - 5); this.renderScore(); } }, '−'),
        h('span', { class: 'num', style: 'align-self:center' }, `${Math.round((this.zoom / 40) * 100)}%`),
        h('button', { class: 'btn', 'aria-label': 'Zoom in', onclick: () => { this.zoom = Math.min(80, this.zoom + 5); this.renderScore(); } }, '+'),
      )),
      this.raw ? h('div', { class: 'kv' }, h('span', {}, 'Play'), select([['score', 'Score (with edits)'], ['raw', 'Recording (as played)']], this.playSource, (v) => (this.playSource = v as 'score' | 'raw'))) : '',
    );

    // bar range
    if (this.raw) {
      root.append(h('h3', {}, 'Bars'));
      const n = s.measures.length;
      const from = h('input', { type: 'number', min: 1, max: n, value: this.rangeFrom, 'aria-label': 'From bar' });
      const to = h('input', { type: 'number', min: 1, max: n, value: this.rangeTo, 'aria-label': 'To bar' });
      from.addEventListener('change', () => (this.rangeFrom = Math.max(1, Math.min(n, Number(from.value)))));
      to.addEventListener('change', () => (this.rangeTo = Math.max(1, Math.min(n, Number(to.value)))));
      const ov = this.settings.overrides.find((o) => o.from === this.rangeFrom - 1 && o.to === this.rangeTo - 1);
      let meterVal = ov?.meter ? meterStr(ov.meter) : '';
      let gridVal: string = ov?.grid ?? '';
      root.append(
        h('div', { class: 'kv' }, h('span', {}, 'Bars'), h('div', { class: 'field' }, from, h('span', { class: 'dim' }, 'to'), to)),
        h('div', { class: 'kv' }, h('span', {}, 'Meter'), select([['', 'As score'], ...METERS], meterVal, (v) => (meterVal = v))),
        h('div', { class: 'kv' }, h('span', {}, 'Grid'), select([['', 'As score'], ...GRIDS], gridVal, (v) => (gridVal = v))),
        h('div', { class: 'btnrow' }, h('button', { class: 'btn', onclick: () => {
          const a = Math.min(this.rangeFrom, this.rangeTo) - 1;
          const b = Math.max(this.rangeFrom, this.rangeTo) - 1;
          const edited = s.measures.slice(a, b + 1).some((m) => m.edited);
          const overwrite = edited ? confirm('Some of these bars have manual edits. Replace them too? (Cancel keeps the edited bars.)') : false;
          this.settings.overrides = this.settings.overrides.filter((o) => !(o.from === a && o.to === b));
          if (meterVal || gridVal) this.settings.overrides.push({ from: a, to: b, meter: meterVal ? parseMeter(meterVal) : undefined, grid: (gridVal || undefined) as GridName | undefined });
          this.retranscribe(false, meterVal ? undefined : { from: a, to: b, overwrite });
        } }, 'Re-transcribe bars')),
        h('div', { class: 'btnrow' }, h('button', { class: 'btn', onclick: () => {
          if (this.hasEdits() && !confirm('Re-transcribe all replaces every manual edit. Continue?')) return;
          this.history = null;
          this.retranscribe(true);
        } }, 'Re-transcribe all')),
      );
    }
  }

  private selectionPanel(s: ScoreModel, loc: C.Loc): HTMLElement {
    const box = h('div', {});
    const e: ScoreEvent = loc.event;
    const part = s.parts[loc.pi];
    const beatLen = 1920 / s.measures[loc.mi].meter.unit;
    const at = fracToTicks(e.at);
    const beat = Math.round((at / beatLen + 1) * 100) / 100;
    const dname = e.grace ? 'grace note' : `${e.dur.dots ? 'dotted ' : ''}${DUR_NAMES[e.dur.base] ?? ''}${e.dur.tuplet ? ' (triplet)' : ''}`;
    let what = '';
    if (e.kind === 'rest') what = e.measureRest ? 'Bar rest' : `Rest, ${dname}`;
    else if (loc.note && e.notes.length > 1) what = `${this.noteName(part.drum, loc.note)} in a chord, ${dname}`;
    else if (e.notes.length > 1) what = `Chord ${e.notes.map((n) => this.noteName(part.drum, n)).join(' ')}, ${dname}`;
    else what = `${this.noteName(part.drum, e.notes[0])}, ${dname}`;
    const twoVoices = part.staves[loc.si].measures[loc.mi].voices.length > 1;
    const voice = twoVoices ? (loc.vi ? ' · lower voice' : ' · upper voice') : '';
    box.append(h('p', {}, what), h('p', { class: 'lbl' }, `${part.name} · bar ${loc.mi + 1}, beat ${beat}${voice}`));
    const id = this.selection!;
    // `data-key` names the key the button does too: linked once the panel is in the page (linkPanelKeys).
    const b = (label: string, key: string, title: string, fn: () => ScoreModel | string) => h('button', { class: 'btn', title, 'data-key': key, onclick: () => this.edit(fn()) }, label);
    if (e.kind === 'note') {
      box.append(
        h('div', { class: 'btnrow' },
          b('↑', 'semitone-up', 'Semitone up', () => C.changePitch(s, id, 1)),
          b('↓', 'semitone-down', 'Semitone down', () => C.changePitch(s, id, -1)),
          !part.drum && b('Oct ↑', 'octave-up', 'Octave up', () => C.changePitch(s, id, 12)),
          !part.drum && b('Oct ↓', 'octave-down', 'Octave down', () => C.changePitch(s, id, -12)),
          !part.drum && b('Respell', 'respell', 'F♯ ↔ G♭', () => C.respellNote(s, id)),
          !part.drum && !e.grace && h('button', { class: 'btn', title: 'Move to the other voice on this staff', 'data-key': 'voice', onclick: () => this.moveVoice(id) }, loc.vi ? 'To upper voice' : 'To lower voice'),
        ),
      );
    }
    if (!(e.kind === 'rest' && e.measureRest) && !e.dur.tuplet && !e.grace) {
      box.append(h('div', { class: 'btnrow' }, ...DURATIONS.map(([v, l]) => h('button', { class: 'btn', 'aria-pressed': String(e.dur.base === v), 'data-key': `duration-${v}`, onclick: () => this.edit(C.setDuration(s, id, v)) }, l)), b('Dot', 'dot', 'Dot', () => C.toggleDot(s, id))));
    }
    if (e.kind === 'note') {
      const has = (m: string) => e.marks.includes(m as never);
      box.append(
        h('div', { class: 'btnrow' },
          !part.drum && !e.grace && h('button', { class: 'btn', 'aria-pressed': String(e.notes.some((n) => n.tieToNext)), 'data-key': 'tie', onclick: () => this.edit(C.toggleTie(s, id)) }, 'Tie'),
          h('button', { class: 'btn', 'aria-pressed': String(has('accent')), 'data-key': 'accent', onclick: () => this.edit(C.toggleMark(s, id, 'accent')) }, 'Accent'),
          h('button', { class: 'btn', 'aria-pressed': String(has('staccato')), 'data-key': 'staccato', onclick: () => this.edit(C.toggleMark(s, id, 'staccato')) }, 'Staccato'),
          !part.drum && !e.grace && h('button', { class: 'btn', 'aria-pressed': String(this.trilled(s, id)), title: 'Trill, over the whole tied note', 'data-key': 'trill', onclick: () => this.edit(C.toggleMark(s, id, 'trill')) }, 'Trill'),
          part.drum && h('button', { class: 'btn', 'aria-pressed': String(e.notes.some((n) => n.ghost)), title: 'Ghost note', 'data-key': 'ghost', onclick: () => this.edit(C.toggleGhost(s, id)) }, 'Ghost'),
          b('Delete', 'delete', e.grace ? 'Remove the grace note' : 'Make it a rest', () => C.deleteNote(s, id)),
        ),
      );
    } else box.append(h('div', { class: 'btnrow' }, b('Enter note', 'enter-note', 'Put a note on this rest', () => C.enterNote(s, id))));
    // chord symbol at this position
    const existing = s.harmony.find((x) => x.measure === loc.mi && fracToTicks(x.at) === at);
    const chordIn = h('input', { type: 'text', value: existing ? chordText(existing.symbol, s.meta.chordStyle) : '', placeholder: 'e.g. Am7', 'aria-label': 'Chord symbol at this position', style: 'width:100px' });
    const setC = () => this.edit(C.setChord(s, loc.mi, at, chordIn.value));
    chordIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') setC();
    });
    box.append(h('div', { class: 'kv' }, h('span', {}, 'Chord'), h('div', { class: 'field' }, chordIn, h('button', { class: 'btn', onclick: setC }, 'Set'))));
    return box;
  }

  /** Whether the selected note is trilled: the trill sits on the first note of its tie chain. */
  private trilled(s: ScoreModel, id: string) {
    return C.tieChainStart(s, id)?.e.marks.includes('trill') === true;
  }

  private noteName(drum: boolean, n: { pitch: number; spelling: { step: string; alter: number; octave: number } }) {
    if (drum) {
      const ch = this.channels.find((c) => c.drum);
      return ch?.drumMap.find((d) => d.notes.includes(n.pitch))?.name ?? `Drum ${n.pitch}`;
    }
    return `${spellingText(n.spelling)}${n.spelling.octave}`;
  }

  /** `Score as PDF…`'s options (ui-conventions §3.5): the page size, `Save PDF`, and `Back` (or Esc) to the score. */
  private renderPdf(root: HTMLElement, s: ScoreModel) {
    root.append(
      h('div', { class: 'kv' }, h('span', {}, 'Page size'), select([['A4', 'A4 (210 × 297 mm)'], ['Letter', 'Letter (8.5 × 11 in)']], this.settings.pageSize, (v) => {
        this.settings.pageSize = v as 'A4' | 'Letter';
        const n = C.clone(s);
        n.meta.pageSize = this.settings.pageSize;
        this.edit(n);
      })),
      h('div', { class: 'btnrow' },
        h('button', { class: 'btn primary', disabled: !this.engraver, onclick: () => void this.exportPdf() }, 'Save PDF'),
        h('button', { class: 'btn', onclick: () => this.showSide('inspect') }, 'Back'),
      ),
    );
  }

  private renderAbout(root: HTMLElement) {
    root.append(
      h('div', { class: 'about' },
        h('h3', {}, 'About Miditools Score'),
        h('p', {}, 'Turns MIDI from sequencers, drum machines and keyboards into editable sheet music. Runs entirely in your browser; nothing is uploaded.'),
        h('p', { class: 'lbl' }, `Engraving: Verovio ${this.engraver?.version() ?? ''}`),
        h('h3', {}, 'Licences'),
        h('table', {},
          h('tr', {}, h('td', {}, 'Miditools'), h('td', {}, 'MIT')),
          h('tr', {}, h('td', {}, 'Verovio'), h('td', {}, 'LGPL-3.0. Loaded unmodified as a separate file. Source: ', h('a', { href: 'https://github.com/rism-digital/verovio', target: '_blank', rel: 'noopener' }, 'github.com/rism-digital/verovio'))),
          h('tr', {}, h('td', {}, 'jsPDF, svg2pdf.js, midi-file'), h('td', {}, 'MIT')),
        ),
        h('p', { class: 'lbl' }, 'Full list: THIRD_PARTY_NOTICES.md in the repository.'),
        h('div', { class: 'btnrow' }, h('button', { class: 'btn', onclick: () => this.toggleSide('about') }, 'Close')),
      ),
    );
  }

  // ------------------------------------------------------------------ score area
  renderScore() {
    const root = this.el.score;
    root.innerHTML = '';
    if (this.transport === 'recording' || this.transport === 'countin' || (this.transport === 'armed' && this.rec)) {
      root.append(
        h('div', { id: 'live' },
          h('canvas', { id: 'roll', 'aria-label': 'Live piano roll' }),
          h('div', { class: 'lbl' }, this.transport === 'countin' ? 'Count-in…' : 'Notation of completed bars (provisional, one bar behind):'),
          h('div', { class: 'livescore' }),
        ),
      );
      this.drawLive();
      return;
    }
    const sheet = (...c: (Node | string | false | null)[]) => root.append(h('div', { class: 'sheet' }, ...c));
    if (this.transport === 'armed') {
      sheet(h('p', { class: 'big' }, 'Waiting for Start…'), h('p', {}, this.input.isDemo ? 'Starting the demo sequencer.' : 'Start your sequencer: recording begins at bar 1.'));
      return;
    }
    if (!this.score || this.startOver === this.history) return void root.append(this.startCard().el);
    if (this.engraverCard) {
      root.append(this.engraverCard.el);
      return;
    }
    if (!this.engraver) {
      root.append(this.engraverLoading);
      return;
    }
    const t0 = performance.now();
    try {
      const eng = this.engraver.render(this.score, { pageSize: this.settings.pageSize, view: this.view, zoom: this.zoom });
      this.engraving = eng;
      for (const svg of eng.pages) root.append(h('div', { class: this.view === 'page' ? 'page' : 'scrollview', html: svg }));
      if (this.view === 'page') root.querySelectorAll('.page').forEach((p) => ((p as HTMLElement).style.width = `${Math.round(eng.widthMm * 10 * (this.zoom / 100))}px`));
    } catch (err) {
      sheet(h('p', { class: 'warn' }, `Could not draw the score: ${(err as Error).message}`));
    }
    if (this.selection) root.querySelector(`[data-id="${this.selection}"]`)?.classList.add('sel');
    console.debug(`rendered in ${(performance.now() - t0).toFixed(0)} ms`);
  }

  /** ? → Getting started (ui-conventions §3.8): the start card in the main area, its heading focused. */
  private showStart() {
    // A take keeps its live view; the card can wait until it ends.
    if (this.transport === 'recording' || this.transport === 'countin' || this.transport === 'armed') return;
    // Playback follows the engraved score, which the card replaces.
    if (this.transport === 'playing') this.stopPlayback();
    if (this.score) {
      this.startOver = this.history;
      // Nothing selected, so no note key edits the score behind the card.
      this.setSelection(null);
      this.flash('Esc goes back to the score.');
    }
    this.renderScore();
    this.startCard().focus();
  }

  /**
   * The score comes back from behind the start card: Esc, and every action that plays, undoes or moves through it, so
   * nothing acts on a score the user cannot see. True when the card was up.
   */
  private dismissStart(): boolean {
    if (!this.score || this.startOver !== this.history) return false;
    this.startOver = undefined;
    this.renderScore();
    return true;
  }

  /** The start card (ui-conventions §3.8), built once: renders put the same element back, so focus and handlers stay. */
  private startCard(): StateCard {
    // Permission, refusal and a missing Web MIDI are the chip's to show (§3.2): step 1 points there.
    return (this.start ??= stateCard({
      heading: 'Record MIDI, get sheet music.',
      steps: [
        'Connect your sequencer, drum machine or keyboard, then pick it as Input under MIDI.',
        'Without MIDI clock from your device, set BPM and Time signature first; with clock, both come from the device.',
        'Press Record (R) or start your sequencer, then Esc or Stop to finish.',
      ],
      buttons: [
        { label: 'Try the demo sequencer', onClick: () => {
          this.chip.setSelection({ inputs: [this.input.demo.id] });
          this.record();
        } },
        { label: 'Open a MIDI file…', onClick: () => this.openMenu.pick() },
      ],
      link: { label: 'Use your own device', onClick: () => this.chip.open() },
      note: 'You can also drop a .mid file or a Score project anywhere on this page.',
    }));
  }

  renderStatus() {
    // An unplugged input reads as the popover lists it (ui-conventions §3.2).
    const dev = this.chip.selection().inputs[0]?.name ?? (this.unpluggedInput ? `${this.unpluggedInput} (unplugged)` : 'no input');
    const s = this.score;
    this.shell.setContext([
      `Input: ${dev}`,
      ...(s ? [[{ num: String(s.measures.length) }, ' bars'], [{ num: String(s.parts.reduce((n, p) => n + p.staves.length, 0)) }, ' staves']] : []),
    ]);
    this.keys.hints(this.hintIds());
  }

  /** The 2–4 keys that matter now (ui-conventions §2.6, §5.3); the overlay lists the rest. */
  private hintIds(): string[] {
    switch (this.transport) {
      case 'recording':
      case 'countin':
      case 'armed':
        return ['escape', 'metronome'];
      case 'playing':
        return ['play', 'metronome'];
      case 'idle':
        return this.score ? ['play', 'record', 'select', 'undo'] : ['record', 'metronome'];
    }
  }

}
