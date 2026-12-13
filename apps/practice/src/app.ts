/**
 * The Practice page (proposal §5): top bar, overview strip, part bar, falling notes and the take panel, wired to
 * one MidiHub, one scheduler and one clock. The page clock is performance.now(); ?simspeed=N runs it faster for
 * end-to-end tests with the simulated player (hardware timestamps are real time, so that is for simulated ports only).
 */
import {
  MidiHub,
  SimulatedPlayer,
  Synth,
  createPlayer,
  createScheduler,
  pageClock,
  createReceiver,
  currentSetup,
  performanceClock,
  type MidiInputPort,
  type MidiOutputPort,
  type PlayerEvent,
  type Strictness,
  type TimerClock,
} from '@miditools/core';
import { h, noteName, select } from '@miditools/ui';
import { takeEvents } from './files';
import { TEMPO_MAX_PCT, TEMPO_MIN_PCT, atTempo, clampTempoPct, nextTempoPct, type Subdivision, type TakeResult, type WaitResult } from './judge';
import { STRIP_KEYS, barAt, loopPart, rangeMs, rangeOf, rangeText, stripKey, stripPosition, type BarRange, type StripKey, type StripSelection } from './loop';
import { demoTake } from './sim/demotake';
import { ROLES, defaultRoles, drumLanes, partNotes, playsDrums, readSong, type Role, type Song } from './song';
import { BrowserSound, MidiSound, type Sound } from './sound/sound';
import { EXPLAIN, barShades, takeReport } from './take/report';
import { Transport, type LoopSetup, type PassReport, type TakeEnd, type ViewNote } from './transport';
import { draw, readPalette, type Palette } from './view/falling';
import { fitRange, keyboard, lanes, type Column } from './view/geometry';

type Mode = 'notes' | 'timing';
const BROWSER = 'browser';
/** Against the grid without a file: 120 BPM (§11.1's default tempo). */
const GRID_BPM = 120;
/** Keyboard shown against the grid, where any key or pad may be played: C2 to C7. */
const GRID_RANGE: [number, number] = [36, 96];
const GRADE_NAMES = { pending: 'To play', on: 'On', close: 'Close', off: 'Off', missed: 'Missed' } as const;
/** Tempo step of the +/− keys and the tempo field, % (proposal §8). */
const TEMPO_STEP_PCT = 5;
/** Loop passes the simulated player's demo take plays. */
const DEMO_PASSES = 4;
const FOUR_FOUR = { count: 4, unit: 4 };
const ROLE_LABELS: Record<Role, string> = { play: 'Play', backing: 'Backing', mute: 'Mute' };

export interface PracticeTestHook {
  /** The take the simulated player plays (a `.take.mid`'s bytes), instead of the demo take; null for the demo. */
  setTake(bytes: number[] | null): void;
  /** The last judged take's (or loop pass's) summary, or null. */
  summary(): TakeResult['summary'] | null;
  /** The finished passes of the last loop: tempo % and score of each. */
  passes(): { n: number; tempoPct: number; score: number | null }[];
  /** The last wait-mode take, or null. */
  wait(): Pick<WaitResult, 'advanced' | 'done' | 'wrong' | 'score' | 'notesPct'> | null;
  /** The tempo % as set. */
  tempo(): number;
  running(): boolean;
  /** Offer a simulated MIDI output ("Receiver (simulated)"), as if a device were plugged in. */
  addOutput(): void;
  /** Unplug the simulated player, as a cable pulled mid-take. */
  unplugPlayer(): void;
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
  private inputId = '';
  private inputChosen = false;
  private outputId = BROWSER;
  private lookAheadS = 3;
  private latencyMs: number | null = null;
  private floorMs = 0;
  private tempoPct = 100;
  private loopOn = false;
  /** The bars chosen on the strip; the whole piece is looped when none are. */
  private loopSel: StripSelection | null = null;
  private dragging = false;
  private trainer = false;
  private wait = false;
  private testTake: PlayerEvent[] | null = null;
  private last:
    | { kind: 'take'; result: TakeResult; partial: boolean; tempoPct: number; /** The loop pass, 1-based; null for a plain take. */ pass: number | null }
    | { kind: 'wait'; result: WaitResult; partial: boolean; tempoPct: number }
    | null = null;
  private passes: PassReport[] = [];
  /** The last loop pass that ended with nothing played (1-based), while no later pass was played. */
  private silentPass: number | null = null;
  private problem: { kind: 'unplugged'; name: string } | { kind: 'file'; text: string } | null = null;
  private columns: Column[] = [];
  private columnsWidth = 0;
  private laneNames = new Map<number, string>();
  private viewNotes: ViewNote[] = [];
  private palette: Palette | null = null;
  private frameId: number | null = null;
  private els!: {
    app: HTMLElement;
    top: HTMLElement;
    notice: HTMLElement;
    strip: HTMLElement;
    bars: HTMLElement;
    head: HTMLElement;
    part: HTMLElement;
    main: HTMLElement;
    canvas: HTMLCanvasElement;
    state: HTMLElement;
    take: HTMLElement;
    file: HTMLInputElement;
  };

  constructor() {
    this.clock = pageClock(location.search);
    this.player = createPlayer({ clock: this.clock });
    this.hub.add(this.player);
    this.transport = new Transport(createScheduler(this.clock), this.clock);
    this.transport.onEnd = (e) => this.ended(e);
    this.transport.onPass = (p) => this.passed(p);
    this.transport.onSilent = (n) => {
      this.silentPass = n;
      this.render();
    };
    this.transport.onInput = () => this.paint();
  }

  get testHook(): PracticeTestHook {
    return {
      setTake: (bytes) => (this.testTake = bytes ? takeEvents(Uint8Array.from(bytes)) : null),
      summary: () => (this.last?.kind === 'take' ? this.last.result.summary : null),
      passes: () => this.passes.map((p) => ({ n: p.n, tempoPct: p.tempoPct, score: p.result.summary.score })),
      wait: () => {
        if (this.last?.kind !== 'wait') return null;
        const { advanced, done, wrong, score, notesPct } = this.last.result;
        return { advanced, done, wrong, score, notesPct };
      },
      tempo: () => this.tempoPct,
      running: () => this.transport.running,
      addOutput: () => this.hub.add(createReceiver({ clock: this.clock }).output),
      unplugPlayer: () => {
        this.player.state = 'disconnected';
        this.hub.remove(this.player);
      },
    };
  }

  async init(root: HTMLElement) {
    const file = h('input', { type: 'file', id: 'file', accept: '.mid,.midi,audio/midi', class: 'sr-only', tabindex: -1 });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (f) void this.openFile(f);
      file.value = '';
    });
    const canvas = h('canvas', { id: 'falling', 'aria-label': 'Falling notes', role: 'img' });
    this.els = {
      app: h('div', { id: 'app' }),
      top: h('header', { class: 'top' }),
      notice: h('div', { id: 'notice', role: 'status' }),
      strip: h('div', { id: 'overview', tabindex: 0, role: 'group', 'aria-keyshortcuts': 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End Escape' }),
      bars: h('div', { class: 'ov-bars' }),
      head: h('div', { class: 'ov-head', 'aria-hidden': 'true', hidden: true }),
      part: h('section', { id: 'partbar', 'aria-label': 'Part' }),
      main: h('main', { id: 'main' }),
      canvas,
      state: h('div', { id: 'view-state' }),
      take: h('aside', { id: 'take', 'aria-label': 'Take', hidden: true }),
      file,
    };
    const e = this.els;
    e.main.append(canvas, e.state);
    e.strip.append(e.bars);
    this.stripEvents();
    e.app.append(e.top, e.notice, e.strip, e.part, e.main, e.take, file);
    root.append(e.app);

    this.hub.onStatusChange(() => this.render());
    this.hub.onStateChange((port) => {
      if (port.id === this.inputId && port.state === 'disconnected' && this.transport.running) {
        this.problem = { kind: 'unplugged', name: port.name };
        this.transport.abort('unplugged');
      }
      this.render();
    });
    document.addEventListener('keydown', (ev) => this.onKey(ev));
    e.app.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer?.types.includes('Files')) ev.preventDefault();
    });
    e.app.addEventListener('drop', (ev) => {
      const f = ev.dataTransfer?.files[0];
      if (!f) return;
      ev.preventDefault();
      void this.openFile(f);
    });
    new ResizeObserver(() => this.paint()).observe(e.main);

    this.render();
    void this.hub.requestIfGranted();
    try {
      const setup = await currentSetup();
      this.latencyMs = setup?.audioLatencyMs ?? null;
      this.floorMs = setup?.floor?.inputMs ?? 0;
    } catch {
      // No stored setup to read: not calibrated.
    }
    this.render();
  }

  // ------------------------------------------------------------------ files and the part

  async openFile(f: File) {
    if (this.transport.running) this.transport.abort('restart');
    try {
      this.song = readSong(new Uint8Array(await f.arrayBuffer()), f.name);
      this.roles = defaultRoles(this.song.rows);
      this.problem = null;
      this.loopSel = null;
      this.loopOn = false;
    } catch (err) {
      this.problem = { kind: 'file', text: `Could not open ${f.name}: ${err instanceof Error ? err.message : String(err)}` };
    }
    this.last = null;
    this.partChanged();
  }

  private setRole(id: string, role: Role) {
    this.roles = { ...this.roles, [id]: role };
    this.last = null;
    this.partChanged();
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
    this.columnsWidth = this.els?.main.clientWidth || 800;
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
    if (!this.canPlay()) return;
    const input = this.hub.input(this.inputId);
    const song = this.song;
    const expected = song ? partNotes(song, this.roles) : [];
    const grid = this.grid ? { subdivision: this.subdivision, bpm: (GRID_BPM * this.tempoPct) / 100 } : null;
    const wait = !!song && this.wait && this.mode === 'notes';
    let loop: LoopSetup | null = null;
    if (song && this.loopOn && !wait) {
      const range = this.loopRange();
      loop = {
        range,
        ...this.loopSpan(range),
        nextTempo: (score) => {
          if (this.trainer) this.tempoPct = nextTempoPct(this.tempoPct, score);
          this.render();
          return this.tempoPct;
        },
      };
    }
    let playerEvents: PlayerEvent[] | null = null;
    if (input === this.player) playerEvents = this.testTake ?? this.demo(expected, grid, loop);
    const out: MidiOutputPort | null = this.outputId !== BROWSER ? this.hub.output(this.outputId) : null;
    this.problem = this.problem?.kind === 'file' ? this.problem : null;
    this.last = null;
    this.passes = [];
    this.silentPass = null;
    this.transport.start(
      {
        song,
        roles: this.roles,
        expected,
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
        player: playerEvents ? { port: this.player, events: playerEvents } : null,
      },
      this.viewNotes,
    );
    this.render();
    this.loop();
  }

  /** The simulated player's demo take: the part (or a few passes of the loop) at the tempo %, a little behind. */
  private demo(expected: ReturnType<typeof partNotes>, grid: { subdivision: Subdivision; bpm: number } | null, loop: LoopSetup | null): PlayerEvent[] {
    if (grid) return gridDemo(grid.bpm, this.subdivision);
    if (loop) {
      const part = loopPart(expected, this.song!.barStarts, loop.range, loop);
      const len = loop.end - loop.start;
      const passes = Array.from({ length: DEMO_PASSES }, (_, k) => part.expected.map((n) => ({ ...n, t: n.t + k * len }))).flat();
      return demoTake(atTempo(passes, this.tempoPct), this.drums);
    }
    return demoTake(atTempo(expected, this.wait ? 100 : this.tempoPct), this.drums);
  }

  stop() {
    this.transport.stop();
  }

  private ended(e: TakeEnd) {
    if (e.kind === 'judged') this.last = { kind: 'take', result: e.result, partial: e.until !== null, tempoPct: this.transport.setup?.tempoPct ?? 100, pass: null };
    if (e.kind === 'wait') this.last = { kind: 'wait', result: e.result, partial: e.partial, tempoPct: this.transport.setup?.tempoPct ?? 100 };
    this.render();
  }

  /** A loop pass is over: it is a take of its own (§9.4), shown at once while the loop goes on. */
  private passed(p: PassReport) {
    this.silentPass = null;
    this.last = { kind: 'take', result: p.result, partial: false, tempoPct: p.tempoPct, pass: p.n };
    this.passes = this.transport.passReports();
    this.render();
  }

  private setTempo(pct: number) {
    this.tempoPct = clampTempoPct(pct);
    this.render();
  }

  private setLoop(on: boolean) {
    if (!this.song) return;
    this.loopOn = on;
    if (on) this.wait = false;
    this.render();
  }

  private setWait(on: boolean) {
    if (!this.song || this.mode !== 'notes') return;
    this.wait = on;
    if (on) this.loopOn = false;
    this.render();
  }

  /** Tempo can change between loop passes (from the next pass); everything else waits for the take to end. */
  private get tempoLocked() {
    return this.transport.running && !this.transport.setup?.loop;
  }

  private onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    // Space and Enter keep their own meaning on controls (they press the focused button, tick the box), as in Timing.
    if (t?.closest?.('input, select, textarea, button, summary, a, label, [contenteditable]')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (this.transport.running) this.stop();
      else this.play();
    } else if (e.key === 'Enter') {
      // Restart the take: the running one is dropped, not judged.
      e.preventDefault();
      if (this.transport.running) this.transport.abort('restart');
      this.play();
    } else if (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') {
      if (this.tempoLocked) return;
      e.preventDefault();
      this.setTempo(this.tempoPct + (e.key === '+' || e.key === '=' ? TEMPO_STEP_PCT : -TEMPO_STEP_PCT));
    } else if (e.key === 'l' || e.key === 'L') {
      if (this.transport.running) return;
      e.preventDefault();
      this.setLoop(!this.loopOn);
    } else if (e.key === 'w' || e.key === 'W') {
      if (this.transport.running) return;
      e.preventDefault();
      this.setWait(!this.wait);
    }
    // V stays free for switching the view (proposal §8); R and M are core's record and marker (Core spec §7).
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
    strip.addEventListener('keydown', (ev) => {
      if (!this.song || this.transport.running || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (STRIP_KEYS.includes(ev.key)) {
        ev.preventDefault();
        this.loopSel = stripKey(this.loopSel, ev.key as StripKey, ev.shiftKey, this.barCount());
        this.setLoop(true);
      } else if (ev.key === 'Escape' && this.loopSel) {
        ev.preventDefault();
        this.loopSel = null;
        this.setLoop(false);
      }
    });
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
    const w = this.els.main.clientWidth;
    const hgt = this.els.main.clientHeight;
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
    this.palette ??= readPalette(this.els.app);
    const look = this.lookAheadS * 1000;
    const now = this.transport.running ? this.transport.position(this.clock.now()) : this.transport.restPosition - look * 0.1;
    this.paintHead(now);
    const frame = this.transport.frame(now, now - 2000, now + look);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(ctx, w, hgt, frame, { columns: this.columns, lookAheadMs: look, drums: !!this.song && this.drums, laneNames: this.laneNames, palette: this.palette });
  }

  // ------------------------------------------------------------------ rendering

  render() {
    if (!this.els) return;
    // Controls are rebuilt: keep keyboard focus on the same control (Core spec §7).
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.id ? document.activeElement.id : null;
    this.renderTop();
    this.renderNotice();
    this.renderStrip();
    this.renderPart();
    this.renderState();
    this.renderTake();
    if (focused && document.activeElement?.id !== focused) document.getElementById(focused)?.focus();
    this.paint();
  }

  private inputs(): MidiInputPort[] {
    return this.hub.inputs().filter((p) => p.state === 'connected');
  }

  private renderTop() {
    const running = this.transport.running;
    const waitOn = !!this.song && this.wait && this.mode === 'notes';
    // Wait mode holds the timeline for as long as you take: there is no steady clock to send. Said as text, so the
    // reason reaches the keyboard and screen readers, not only a mouse hovering.
    const clockWhy = waitOn && this.outputId !== BROWSER ? h('span', { class: 'small dim', id: 'clock-why' }, 'No clock in wait mode: playback waits for you.') : null;
    const hw = this.inputs().filter((p) => p.kind !== 'simulated');
    if (!this.inputChosen || !this.hub.input(this.inputId)) this.inputId = (hw[0] ?? this.player).id;
    const outputs = this.hub.outputs().filter((p) => p.state === 'connected');
    if (this.outputId !== BROWSER && !this.hub.output(this.outputId)) this.outputId = BROWSER;
    const status = this.hub.status;
    const field = (label: string, id: string, control: HTMLElement) => h('div', { class: 'field' }, h('label', { for: id }, label), control);
    const inputSel = select(
      this.inputs().map((p) => [p.id, p.name]),
      this.inputId,
      (v) => {
        this.inputId = v;
        this.inputChosen = true;
        if (this.problem?.kind === 'unplugged') this.problem = null;
        this.render();
      },
      { id: 'input', disabled: running },
    );
    const outputSel = select(
      [[BROWSER, 'Browser sound'], ...outputs.map((p): [string, string] => [p.id, p.name])],
      this.outputId,
      (v) => {
        this.outputId = v;
        if (v === BROWSER) this.sendClock = false;
        this.render();
      },
      { id: 'output', disabled: running },
    );
    const connect =
      status === 'idle' || status === 'denied' ? h('button', { class: 'btn', type: 'button', id: 'connect', onclick: () => void this.hub.request() }, 'Use MIDI devices') : null;
    // The audio delay matters only when click and backing come through the browser's sound (§9.6).
    const calibrated =
      this.outputId !== BROWSER
        ? null
        : this.latencyMs === null
        ? h('span', { class: 'badge warn', id: 'calibration', title: 'No latency calibration for this setup yet: offsets include the delay of your audio output.' }, 'Not calibrated')
        : h('span', { class: 'badge', id: 'calibration' }, `calibrated: ${Math.round(this.latencyMs)} ms`);
    const play = h(
      'button',
      { class: 'btn big primary', type: 'button', id: 'play', disabled: !running && !this.canPlay(), 'aria-keyshortcuts': 'Space', onclick: () => (running ? this.stop() : this.play()) },
      running ? 'Stop' : 'Play',
    );
    this.els.top.replaceChildren(...nodes(
      h('a', { class: 'brand', href: '/' }, 'Miditools'),
      h('h1', { class: 'tool' }, 'Practice'),
      h('span', { class: 'sep' }),
      play,
      h('span', { class: 'sep' }),
      field('Input', 'input', inputSel),
      connect,
      field('Output', 'output', outputSel),
      h(
        'label',
        { class: 'check', title: 'Send MIDI clock and Start/Stop on the output, so a drum machine or sequencer follows' },
        h('input', {
          type: 'checkbox',
          id: 'send-clock',
          checked: this.sendClock && !waitOn,
          disabled: running || this.outputId === BROWSER || waitOn,
          'aria-describedby': clockWhy ? 'clock-why' : undefined,
          onchange:(ev: Event) => (this.sendClock = (ev.target as HTMLInputElement).checked) }),
        'Clock',
      ),
      clockWhy,
      h('span', { class: 'sep' }),
      field(
        'Mode',
        'mode',
        select(
          [
            ['notes', 'Notes + timing'],
            ['timing', 'Timing'],
          ],
          this.mode,
          (v) => {
            this.mode = v as Mode;
            this.last = null;
            this.partChanged();
          },
          { id: 'mode', disabled: running },
        ),
      ),
      this.grid
        ? field(
            'Grid',
            'subdivision',
            select(
              [
                ['8th', '8ths'],
                ['16th', '16ths'],
                ['triplet', 'Triplets'],
              ],
              this.subdivision,
              (v) => (this.subdivision = v as Subdivision),
              { id: 'subdivision', disabled: running },
            ),
          )
        : null,
      field(
        'Strictness',
        'strictness',
        select(
          [
            ['relaxed', 'Relaxed'],
            ['normal', 'Normal'],
            ['strict', 'Strict'],
          ],
          this.strictness,
          (v) => this.setStrictness(v as Strictness),
          { id: 'strictness', disabled: running },
        ),
      ),
      h(
        'label',
        { class: 'check' },
        h('input', { type: 'checkbox', id: 'metronome', checked: this.metronome, disabled: running, onchange: (ev: Event) => (this.metronome = (ev.target as HTMLInputElement).checked) }),
        'Metronome',
      ),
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
      this.tempoField(),
      this.aidsFields(),
      h('span', { class: 'sep' }),
      h(
        'button',
        { class: 'btn', type: 'button', id: 'open-file', disabled: running, onclick: () => this.els.file.click() },
        'Open file…',
      ),
      h('span', { class: 'spacer' }),
      calibrated,
    ));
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
      'aria-keyshortcuts': '+ -',
      title: this.transport.running ? 'Applies from the next pass' : 'Tempo of the whole take: backing, click and the notes you play. Grading windows stay in ms.',
    });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (Number.isFinite(v)) this.setTempo(v);
      else this.render();
    });
    return h('div', { class: 'field' }, h('label', { for: 'tempo' }, 'Tempo'), input, h('span', { class: 'small dim' }, '%'));
  }

  /** Loop, speed trainer and wait mode (§8). */
  private aidsFields(): HTMLElement {
    const running = this.transport.running;
    const song = !!this.song;
    const timing = this.mode === 'timing';
    const check = (id: string, label: string, checked: boolean, disabled: boolean, onchange: (v: boolean) => void, extra: Record<string, string> = {}) =>
      h(
        'label',
        { class: 'check', ...extra },
        h('input', { type: 'checkbox', id, checked, disabled, onchange: (ev: Event) => onchange((ev.target as HTMLInputElement).checked) }),
        label,
      );
    const range = song && this.loopOn ? h('span', { class: 'small num', id: 'loop-range' }, rangeText(this.loopRange())) : null;
    return h(
      'div',
      { class: 'aids' },
      check('loop', 'Loop', this.loopOn, running || !song, (v) => this.setLoop(v), { 'aria-keyshortcuts': 'L', title: 'Loop the bars chosen on the overview strip (all bars when none are chosen)' }),
      range,
      check('trainer', 'Speed trainer', this.trainer, running || !this.loopOn, (v) => {
        this.trainer = v;
        this.render();
      }, { title: `After a pass scoring 90 or more the tempo goes up ${TEMPO_STEP_PCT}% until 100%` }),
      check('wait', 'Wait', this.wait && !timing, running || !song || timing, (v) => this.setWait(v), { 'aria-keyshortcuts': 'W', title: 'Playback stops at each chord until you play it; scores notes only' }),
      timing && song ? h('span', { class: 'small dim', id: 'wait-why' }, 'Wait needs Notes + timing: Timing mode judges only when you play.') : null,
    );
  }

  /** Audio output latency to subtract: only with the browser's sound; MIDI gear plays what it receives (§9.6). */
  private get audioLatencyMs(): number {
    return this.outputId === BROWSER ? (this.latencyMs ?? 0) : 0;
  }

  private setStrictness(s: Strictness) {
    this.strictness = s;
    if (this.last?.kind === 'take') {
      const r = this.transport.rejudge(s);
      if (r) this.last = { ...this.last, result: r };
      this.passes = this.transport.passReports();
    }
    this.render();
  }

  private renderNotice() {
    const lines: HTMLElement[] = [];
    const status = this.hub.status;
    const hw = this.inputs().filter((p) => p.kind !== 'simulated');
    if (this.problem?.kind === 'unplugged')
      lines.push(
        notice(
          `${this.problem.name} was unplugged during the take`,
          'The take was stopped and not judged. Plug it back in and press Enter to play the take again, or choose another input.',
          true,
        ),
      );
    if (this.problem?.kind === 'file') lines.push(notice('This file cannot be played', this.problem.text, true));
    if (status === 'unsupported')
      lines.push(notice('Web MIDI is not available in this browser', 'Safari and iOS have no Web MIDI: open Practice in Chrome, Edge or Firefox to play from your own keyboard or pads. The simulated player works here.'));
    else if (status === 'denied')
      lines.push(
        notice(
          'MIDI permission was denied',
          'Allow MIDI devices for this site (the icon left of the address bar), then press Use MIDI devices again. Firefox asks for its site-permission add-on first.',
          true,
        ),
      );
    else if (status === 'idle') lines.push(notice('No MIDI device connected yet', 'Press Use MIDI devices to play from your own keyboard or pads. The simulated player works without one.'));
    else if (status === 'ready' && !hw.length)
      lines.push(notice('No MIDI devices found', 'Check the USB cable and that the device is switched on; the list updates by itself. The simulated player works without hardware.'));
    this.els.notice.replaceChildren(...lines);
    this.els.notice.hidden = !lines.length;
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
        { class: 'prow', role: 'radiogroup', 'aria-label': r.name, 'data-row': r.id },
        h('span', { class: 'pname' }, r.name),
        h('span', { class: 'dim small num' }, r.drums ? `drums · ${r.notes} notes` : `ch ${r.channel + 1} · ${r.notes} notes`),
        ...ROLES.map((role) =>
          h(
            'label',
            { class: 'seg' },
            h('input', { type: 'radio', id: `role-${r.id}-${role}`, name: `role-${r.id}`, value: role, checked: this.roles[r.id] === role, disabled: running, onchange: () => this.setRole(r.id, role) }),
            ROLE_LABELS[role],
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
    else if (!this.song && !this.grid) msg = ['Open a part to practise', 'Open a MIDI file, or drop one here. Or choose the Timing mode to play against the grid.'];
    this.els.state.replaceChildren(...(msg ? [h('h2', {}, msg[0]), h('p', { class: 'dim' }, msg[1])] : []));
    this.els.state.hidden = !msg;
    const look = h('input', { type: 'range', id: 'look-ahead', min: 1, max: 8, step: 0.5, value: this.lookAheadS });
    look.addEventListener('input', () => {
      this.lookAheadS = Number(look.value);
      out.textContent = `${this.lookAheadS} s`;
      this.paint();
    });
    const out = h('span', { class: 'num small' }, `${this.lookAheadS} s`);
    this.els.main.querySelector('.look')?.remove();
    this.els.main.querySelector('.legend')?.remove();
    this.els.main.append(
      h('div', { class: 'look' }, h('label', { for: 'look-ahead', class: 'small dim' }, 'Look-ahead'), look, out),
      h(
        'div',
        { class: 'legend small', 'aria-label': 'Grades' },
        ...(['pending', 'on', 'close', 'off', 'missed'] as const).map((g) => h('span', { class: 'lg-item' }, h('span', { class: `lg lg-${g}`, 'aria-hidden': 'true' }), GRADE_NAMES[g])),
      ),
    );
  }

  private renderTake() {
    const last = this.last;
    const el = this.els.take;
    // A loop shows each pass as it ends; a plain take waits until it is over (§13: numbers come after the take).
    // A silent pass is not a take (§13): it is named, and the last pass played stays on screen.
    const silent = this.silentPass !== null && this.transport.setup?.loop ? h('p', { class: 'note', id: 'take-silent' }, `Nothing played in pass ${this.silentPass}.`) : null;
    if ((!last && !silent) || (this.transport.running && !this.transport.setup?.loop)) {
      el.hidden = true;
      el.replaceChildren();
      this.els.app.classList.remove('with-take');
      return;
    }
    el.hidden = false;
    this.els.app.classList.add('with-take');
    if (!last) {
      el.replaceChildren(h('h2', {}, 'Loop'), silent!);
      return;
    }
    if (last.kind === 'wait') {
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
              class: 'btn small-btn',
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
      h('h2', {}, last.pass !== null ? `Pass ${last.pass}` : last.partial ? 'Take (stopped early)' : 'Take'),
      silent,
      h('div', { class: 'score' }, h('span', { class: 'readout num', id: 'take-score' }, rep.score), h('span', { class: 'dim' }, 'Score')),
      h('p', { class: 'small dim', id: 'take-score-why' }, EXPLAIN.score),
      h('p', { class: 'small dim' }, `${s.grades.on} On · ${s.grades.close} Close · ${s.grades.off} Off · ${s.grades.missed} missed · ${s.extras} extra`),
      h(
        'dl',
        { class: 'kv' },
        h('dt', {}, 'Tempo'),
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
            h('thead', {}, h('tr', {}, ...['Pass', 'Tempo', 'Score'].map((c) => h('th', { scope: 'col' }, c)))),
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
    ));
  }

  /** A wait-mode take: notes only, no timing verdict (§8). */
  private renderWaitTake(r: WaitResult, partial: boolean, tempoPct: number) {
    const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x)}`);
    this.els.take.replaceChildren(
      h('h2', {}, partial ? 'Take in wait mode (stopped early)' : 'Take in wait mode'),
      h('div', { class: 'score' }, h('span', { class: 'readout num', id: 'take-score' }, pct(r.score)), h('span', { class: 'dim' }, 'Score')),
      h('p', { class: 'small dim', id: 'take-score-why' }, 'Expected notes played, over all expected and wrong notes, out of 100.'),
      h('p', { class: 'small', id: 'take-wait' }, 'Wait mode scores notes only: playback waited for you, so timing is not judged.'),
      h(
        'dl',
        { class: 'kv' },
        h('dt', {}, 'Tempo'),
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
