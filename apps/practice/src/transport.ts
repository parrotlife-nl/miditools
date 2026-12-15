/**
 * One take on the shared timeline (proposal §8, §9.4, §14; Core spec §4.2): count-in and metronome, backing, MIDI
 * clock, the simulated player, live input with core's corrected timestamps, and judging. Everything runs on the
 * page's scheduler and clock; the view only reads `frame()`, it never decides a grade. While a take runs it is graded
 * live (LiveJudge, flat cost per note); when it ends the full judge gives the result.
 *
 * The take plays the piece as segments (timeline.ts) at the tempo %: one for a plain take, one per loop pass, one per
 * stretch between chords in wait mode. Times of the take's timeline are ms of the clock from the take's start (bar 1,
 * or the loop's first bar), so windows stay in ms at every tempo (§9.4); the view draws in piece time (ms at 100 %).
 */
import {
  MidiClock,
  Metronome,
  PPQ,
  SegmentFeed,
  barSeries,
  clockOf,
  listStream,
  pieceAt,
  segmentAt,
  tickToMs,
  type MidiInputPort,
  type MidiMessage,
  type MidiOutputPort,
  type PieceEvent,
  type PlayerEvent,
  type ScheduleHandle,
  type Scheduler,
  type Segment,
  type SimulatedPlayer,
  type Strictness,
  type TempoMap,
  type TimerClock,
} from '@miditools/core';
import {
  LiveGrid,
  LiveJudge,
  SPEED_TRAINER_PASS_SCORE,
  WaitPads,
  atTempo,
  calibrate,
  chordsOf,
  clampTempoPct,
  judge,
  judgeGrid,
  judgeWait,
  loopPass,
  offWindowMs,
  passCutoff,
  percent,
  sliceTake,
  startWait,
  type Chord,
  type ExpectedNote,
  type LoopPass,
  type NoteResult,
  type PlayedNote,
  type Subdivision,
  type TakeResult,
  type WaitResult,
  type WaitState,
} from './judge';
import { loopPart, passBarStarts, rangeMs, type BarRange } from './loop';
import type { Role, Song } from './song';
import { demoStream, demoTake } from './sim/demotake';
import { GuardedOutput } from './sound/guard';
import type { Sound } from './sound/sound';

/** Time from pressing play to the first count-in click, ms of the page clock, so the first events are not late. */
export const LEAD_MS = 300;
/** After the last note's Off window: the take ends this much later, so a late last note still counts. */
export const END_TAIL_MS = 500;
/** A pass is judged this long after its cutoff, so a note stamped just before it has surely arrived. */
export const PASS_GRACE_MS = 50;
/**
 * The next pass's tempo is settled at least this long before it starts, within the scheduler's look-ahead (200 ms), so
 * its backing, click and clock events go out on time.
 */
export const PASS_LEAD_MS = 100;
/** A click this late is skipped rather than played out of time, ms. */
const CLICK_MAX_LATE_MS = 15;

export interface LoopSetup {
  /** Bars looped, 0-based, and their span in ms of the piece at 100 %. */
  range: BarRange;
  start: number;
  end: number;
  /**
   * The tempo % of the next pass, asked once a pass is over with its score: the speed trainer, or the tempo as set.
   * It runs in the scheduler's refill, before that refill's events go out: no drawing here, that is onTempo's.
   */
  nextTempo: (score: number | null) => number;
  /** The next pass's tempo is settled, for the view. A throw is reported (Transport.onError); the timeline goes on. */
  onTempo: (pct: number) => void;
}

export interface TakeSetup {
  /** The file; null for a take against the grid (§6.1). */
  song: Song | null;
  roles: Readonly<Record<string, Role>>;
  /** The part's expected notes, ms of the piece at 100 %. */
  expected: readonly ExpectedNote[];
  /** The part played is drums: judging drops crosstalk onto another voice (§9.3). */
  drums: boolean;
  /** Against the grid: subdivision and tempo (the tempo % already applied). */
  grid: { subdivision: Subdivision; bpm: number } | null;
  strictness: Strictness;
  countInBars: number;
  metronome: boolean;
  /** Tempo % for a part (25–120); a loop's first pass. */
  tempoPct: number;
  /** Loop passes over a range of bars, each judged as a take of its own (§9.4); null for a plain take. */
  loop: LoopSetup | null;
  /** Wait mode (§8): the timeline holds at each chord until it is played; notes only, no timing. */
  wait: boolean;
  /** Measured latency, subtracted once from played times (§9.6). */
  latencyMs: number;
  precisionFloorMs: number;
  input: MidiInputPort | null;
  sound: Sound | null;
  /** MIDI clock and Start/Stop go here when set (not in wait mode). */
  clockOutput: MidiOutputPort | null;
  /** The simulated player and what it plays. */
  player: (PlayerTake & { port: SimulatedPlayer }) | null;
}

/** A key let go, ms of the take (before calibration): the end of the played note before it on that key. */
export interface Release {
  t: number;
  key: number;
}

/** What a take was judged from, kept so it can be judged again, replayed and exported (§10, §12). */
export type JudgeInput =
  /** A part (a plain take or a loop pass): played notes judged in [from, to) after calibration, up to `until`. */
  | { kind: 'part'; expected: ExpectedNote[]; barStarts: number[]; from: number; to: number; until: number | null }
  | { kind: 'grid'; subdivision: Subdivision; bpm: number }
  /** Wait mode: the part's notes at 100 % and how many of its chords were judged. */
  | { kind: 'wait'; expected: ExpectedNote[]; chords: number };

/**
 * Where the take's bars are on its timeline, for the replay and the MIDI file: the start of each bar from bar `first`
 * (1-based, the piece's own numbering), ms of the take, and the end of the last one when known (a loop pass's end).
 * Judging keeps its own bar starts, where bars before a loop start at −∞.
 */
export interface TakeBars {
  first: number;
  starts: number[];
  end: number | null;
}

export interface TakeData {
  input: JudgeInput;
  /** Null against the grid (its bars follow from the BPM) and in wait mode (playback waited: no steady timeline). */
  bars: TakeBars | null;
  /** Played notes as received (before calibration), ms of the take. */
  played: PlayedNote[];
  releases: Release[];
  /** The latency subtracted when it was judged. */
  latencyMs: number;
  precisionFloorMs: number;
}

/** Releases kept after a loop pass's window, so its last notes keep their length. */
const RELEASE_TAIL_MS = 5000;

/** What the simulated player plays: a take (times ms from the take's start), or the demo of the part. */
export type PlayerTake = { events: readonly PlayerEvent[] } | { demo: { drums: boolean } };

export type TakeEnd =
  | { kind: 'judged'; result: TakeResult; played: PlayedNote[]; /** ms of the take it was judged up to, when stopped early. */ until: number | null; data: TakeData }
  /** A loop stopped: its finished passes were reported one by one; the unfinished one is dropped. */
  | { kind: 'loop'; passes: number }
  | { kind: 'wait'; result: WaitResult; /** Stopped before the last chord. */ partial: boolean; data: TakeData }
  | { kind: 'aborted'; reason: 'restart' | 'unplugged' | 'nothing-played' };

/** A finished loop pass. */
export interface PassReport {
  /** 1-based. */
  n: number;
  tempoPct: number;
  result: TakeResult;
  data: TakeData;
}

/** What a note shows in the view: not yet due, its grade, or missed. In wait mode a played note shows On. */
export type LiveStatus = 'pending' | NoteResult['grade'];

export interface ViewNote {
  /** Expected note id, or null for a note of the part the judge folded into a unison. */
  id: number | null;
  t: number;
  end: number;
  key: number;
  /** Which of the played tracks it is from (0 = the first), for telling tracks apart. */
  track: number;
}

export interface Frame {
  /** ms of the piece at 100 % (negative during the count-in). */
  now: number;
  /** Tempo % ÷ 100 at `now`: offsets (ms of the clock) are drawn as offset × rate in piece time. */
  rate: number;
  notes: (ViewNote & { status: LiveStatus; offsetMs: number | null })[];
  /** Played notes that matched nothing (so far): wrong or extra notes, in piece time. */
  extras: { t: number; key: number }[];
  /** Grid-mode notes as played, with their grade. */
  graded: { t: number; key: number; status: LiveStatus }[];
  pressed: ReadonlySet<number>;
}

interface Pass {
  n: number;
  tempoPct: number;
  seg: Segment;
  plan: LoopPass;
  byId: Map<number, ExpectedNote>;
  barStarts: number[];
  /** Played notes (calibrated, take time) from ≤ t < to are this pass's. */
  from: number;
  to: number;
  live: LiveJudge;
  result: TakeResult | null;
  /** Over with no note played in its window: not a take (§13), not reported. */
  silent: boolean;
  /** Its score sets the tempo of the pass after next: it could not be known in time for the next one. */
  deferred: boolean;
}

const FOUR_FOUR = { count: 4, unit: 4 };

export class Transport {
  running = false;
  /** Clock time of the take's start: bar 1, beat 1, or the loop's first bar. */
  origin = 0;
  setup: TakeSetup | null = null;
  private played: PlayedNote[] = [];
  private releases: Release[] = [];
  private pressed = new Set<number>();
  private segs: Segment[] = [];
  private passes: Pass[] = [];
  private liveGrid: LiveGrid | null = null;
  private final: TakeResult | null = null;
  private finalById = new Map<number, NoteResult>();
  private until: number | null = null;
  /** End of the piece's last bar on a plain take's timeline (ms at the tempo %), for its bars in the exported file. */
  private lastBarEnd: number | null = null;
  private chords: Chord[] = [];
  private waitState: WaitState = startWait();
  private waitPads: WaitPads | null = null;
  private wrongAt: { t: number; key: number }[] = [];
  private viewNotes: ViewNote[] = [];
  private handles: ScheduleHandle[] = [];
  private metronome: Metronome | null = null;
  private timers: (() => void)[] = [];
  private midiClock: MidiClock | null = null;
  private clockGuard: GuardedOutput | null = null;
  private stopListening: (() => void) | null = null;
  private sound: Sound | null = null;
  private tempo: TempoMap = [];
  /** Tick of the take's first bar (a loop's start), for Song Position at each jump back. */
  private startTick = 0;
  /** MIDI clock pulses are handed over only up to here: the end of the last pass planned, so a jump comes first. */
  private clockUntil = Infinity;
  /** The loop pass whose successor is planned next, and the clock time from which that can be decided. */
  private nextDecision: { pass: Pass; at: number } | null = null;
  onEnd: (end: TakeEnd) => void = () => {};
  /** A loop pass is over and judged. */
  onPass: (pass: PassReport) => void = () => {};
  /** A loop pass is over with nothing played in it (1-based): not a take, so not reported or scored. */
  onSilent: (n: number) => void = () => {};
  /** A played note-on or note-off, for redrawing between frames. */
  onInput: () => void = () => {};
  /** A loop callback threw inside the scheduler's refill: caught there, so that refill's events still go out. */
  onError: (err: unknown) => void = () => {};

  constructor(
    readonly scheduler: Scheduler,
    readonly clock: TimerClock,
  ) {}

  /** The part the view shows while no take runs; a judged take's grades are dropped with the old part. */
  showPart(viewNotes: ViewNote[]) {
    if (this.running) return;
    this.viewNotes = viewNotes;
    this.passes = [];
    this.liveGrid = null;
    this.final = null;
    this.finalById.clear();
    this.segs = [];
    this.wrongAt = [];
    this.chords = [];
    this.waitState = startWait();
    this.waitPads = null;
  }

  start(setup: TakeSetup, viewNotes: ViewNote[]) {
    if (this.running) this.abort('restart');
    if (setup.wait && (!setup.song || setup.loop)) throw new Error('Wait mode needs a part and no loop');
    this.setup = setup;
    this.viewNotes = viewNotes;
    this.played = [];
    this.releases = [];
    this.pressed.clear();
    this.final = null;
    this.finalById.clear();
    this.until = null;
    this.passes = [];
    this.segs = [];
    this.wrongAt = [];
    this.sound = setup.sound;
    this.lastBarEnd = null;
    const song = setup.song;
    const rate = setup.grid ? 1 : clampTempoPct(setup.tempoPct) / 100;
    this.liveGrid = setup.grid ? new LiveGrid({ strictness: setup.strictness, latencyMs: setup.latencyMs, ...setup.grid }) : null;
    const tempo: TempoMap = setup.grid ? [{ at: 0, bpm: setup.grid.bpm }] : song!.tempo;
    this.tempo = tempo;
    // Core's bar series wants an entry at tick 0; before a file's first meter it is 4/4.
    const meters = song?.meters ?? [];
    const meterMap = meters[0]?.at === 0 ? meters : [{ at: 0, meter: FOUR_FOUR }, ...meters];
    const meter0 = meterMap[0].meter;

    // The count-in runs at the tempo and meter of the bar the take starts in, at the tempo %.
    const startBar = setup.loop?.range.from ?? 0;
    let first = { start: 0, length: 0 };
    for (const bar of barSeries(meter0, meterMap)) {
      if (bar.index < startBar) continue;
      first = { start: bar.start, length: bar.length };
      break;
    }
    this.startTick = first.start;
    const barMs = (tickToMs(first.start + first.length, tempo) - tickToMs(first.start, tempo)) / rate;
    this.origin = this.clock.now() + LEAD_MS + Math.max(0, Math.round(setup.countInBars)) * barMs;
    const origin = this.origin;
    this.running = true;

    if (setup.loop) this.segs.push({ at: origin, from: setup.loop.start, to: setup.loop.end, rate });
    else if (setup.wait) {
      this.chords = chordsOf(setup.expected);
      this.waitState = startWait();
      this.waitPads = new WaitPads(this.chords, { drums: setup.drums, strictness: setup.strictness, part: setup.expected });
      this.segs.push({ at: origin, from: 0, to: this.chords[0]?.t ?? song!.durationMs, rate });
    } else this.segs.push({ at: origin, from: 0, to: Infinity, rate });

    this.nextDecision = null;
    // The next pass is planned in the scheduler's refill, not a main-thread timer: the refill runs on worker ticks, so
    // a stalled timer (a hidden tab) cannot delay the next pass's events. Added first, so the click, backing, clock
    // and player sources pulled after it in the same refill already see the new pass.
    if (setup.loop) {
      const loop = setup.loop;
      this.handles.push(this.scheduler.add({ done: false, pull: () => (this.planNext(loop), []) }));
    }
    const sound = this.sound;
    const metronome = new Metronome(this.scheduler, (t, accent) => sound?.click(t, accent));
    metronome.enabled = setup.metronome;
    metronome.maxLateMs = CLICK_MAX_LATE_MS;
    metronome.start({ segments: this.segs, tempo, meterMap, countInBars: setup.countInBars });
    this.metronome = metronome;
    if (song && setup.sound) this.handles.push(this.scheduler.add(new SegmentFeed(this.segs, listStream(backing(song, setup.roles, setup.sound)))));
    if (setup.clockOutput && !setup.wait) {
      this.clockGuard = new GuardedOutput(setup.clockOutput, () => this.clock.now());
      const mc = new MidiClock([this.clockGuard], { bpm: this.bpmAt(this.segs[0].from) * rate }, () => this.clock.now(), () => this.scheduler.refill());
      this.midiClock = mc;
      this.clockUntil = setup.loop ? clockOf(this.segs[0], this.segs[0].to) : Infinity;
      // Gated at the last planned pass's end: the next pass's Stop, Song Position and Continue go before its pulses.
      this.handles.push(this.scheduler.add({ get done() { return mc.done; }, pull: (before: number) => mc.pull(Math.min(before, this.clockUntil)) }));
      this.clockTempos(this.segs[0]);
      // Start means bar 1: a take from a later bar (a loop) sets Song Position there and continues instead.
      if (this.startTick > 0) {
        mc.songPosition(this.startTick / (PPQ / 4), origin);
        mc.continue(origin);
      } else mc.start(origin);
    }
    if (setup.input) this.stopListening = setup.input.addListener((m) => this.receive(m));
    this.startPlayer(setup, origin);

    if (setup.loop) this.addPass(setup.loop, rate * 100);
    else if (song && !setup.wait) {
      const expected = atTempo(setup.expected, rate * 100);
      this.passes.push(this.pass(1, rate * 100, this.segs[0], { tempoPct: rate * 100, origin: 0, end: Infinity, expected, barStarts: song.barStarts.map((b) => b / rate) }, -Infinity, Infinity));
      // The exported MIDI file times its last bar from this end; without it a one-bar file has no tempo to keep.
      if (song.barStarts.length) this.lastBarEnd = rangeMs({ from: 0, to: song.barStarts.length - 1 }, tempo, meterMap, meter0).end / rate;
      const last = expected.length ? expected[expected.length - 1].t : 0;
      const endAt = origin + Math.max(song.durationMs / rate, last + offWindowMs(setup.strictness)) + END_TAIL_MS;
      this.timers.push(this.clock.at(endAt, () => this.finish(endAt, false)));
    }
  }

  /**
   * A take file plays as recorded. The demo follows the timeline like backing, so a loop pass at a new tempo is
   * played at that tempo; the player gets each note as its segment is planned (emitAt adds to what is queued, where
   * play() would drop the previous pass's notes still pending). In wait mode the segments hold at each chord until it
   * is played, so a demo fed through them would never reach it: there the demo plays the part as a fixed take at 100 %.
   */
  private startPlayer(setup: TakeSetup, origin: number) {
    const pl = setup.player;
    if (!pl) return;
    if ('events' in pl) pl.port.play(pl.events, origin);
    else if (setup.wait) pl.port.play(demoTake(setup.expected, pl.demo.drums), origin);
    else {
      pl.port.stop();
      const send = (e: PlayerEvent) => pl.port.emitAt(e.t, e.data);
      this.handles.push(this.scheduler.add(new SegmentFeed(this.segs, demoStream(setup.expected, pl.demo.drums, send, origin))));
    }
  }

  /** Stop pressed: a take against the grid ends here; a take of a part is judged up to here; a loop keeps its passes. */
  stop() {
    if (!this.running) return;
    this.finish(this.clock.now(), !!this.setup?.song);
  }

  /** End without judging. */
  abort(reason: 'restart' | 'unplugged') {
    if (!this.running) return;
    this.halt(this.clock.now());
    this.onEnd({ kind: 'aborted', reason });
  }

  /** Judge the last take again at another strictness (the played notes are kept): every pass of a loop. */
  rejudge(strictness: Strictness): TakeResult | null {
    const s = this.setup;
    if (!s || this.running || s.wait) return null;
    this.setup = { ...s, strictness };
    if (s.loop) {
      for (const p of this.passes) if (p.result) p.result = this.judgePass(p);
      const r = this.lastPass()?.result ?? null;
      if (r) this.setFinal(r);
      return r;
    }
    const r = this.judgeAll(this.until);
    this.setFinal(r);
    return r;
  }

  /** The finished passes of the last loop, first to last. */
  passReports(): PassReport[] {
    return this.passes.filter((p) => p.result).map((p) => ({ n: p.n, tempoPct: p.tempoPct, result: p.result!, data: this.passData(p) }));
  }

  /** Piece time (ms at 100 %) at clock time `t` of the running take. */
  position(t: number): number {
    return pieceAt(this.segs, t);
  }

  /** Where the view rests when no take runs: the loop's start, else bar 1. */
  get restPosition(): number {
    return this.setup?.loop?.start ?? 0;
  }

  // ------------------------------------------------------------------ passes

  private pass(n: number, tempoPct: number, seg: Segment, plan: LoopPass, from: number, to: number): Pass {
    const s = this.setup!;
    return {
      n,
      tempoPct,
      seg,
      plan,
      byId: new Map(plan.expected.map((e) => [e.id, e])),
      barStarts: s.loop ? passBarStarts(s.loop.range.from, plan.barStarts) : plan.barStarts,
      from,
      to,
      live: new LiveJudge(plan.expected, { strictness: s.strictness, latencyMs: s.latencyMs, drums: s.drums }),
      result: null,
      silent: false,
      deferred: false,
    };
  }

  /** The next loop pass at `pct`, starting where the last one ends; judged at its cutoff (§9.4). */
  private addPass(loop: LoopSetup, pct: number) {
    const prev = this.passes[this.passes.length - 1];
    const at = prev ? prev.seg.at + (loop.end - loop.start) / prev.seg.rate : this.origin;
    const part = loopPart(this.setup!.expected, this.setup!.song!.barStarts, loop.range, loop);
    const plan = loopPass(part, loop.end - loop.start, pct, at - this.origin);
    const seg = prev ? { at, from: loop.start, to: loop.end, rate: plan.tempoPct / 100 } : this.segs[0];
    if (prev) this.segs.push(seg);
    const cutoff = passCutoff(plan);
    const p = this.pass(this.passes.length + 1, plan.tempoPct, seg, plan, prev ? prev.to : -Infinity, cutoff);
    this.passes.push(p);
    if (prev) {
      this.clockTempos(seg);
      // The piece jumps back: a sequencer following the clock jumps with it (Stop, Song Position, Continue).
      const mc = this.midiClock;
      if (mc) {
        mc.stop(seg.at);
        mc.songPosition(this.startTick / (PPQ / 4), seg.at);
        mc.continue(seg.at);
      }
    }
    if (this.midiClock) this.clockUntil = clockOf(seg, seg.to);
    // The next tempo needs this pass's score; it is settled before the pass ends even when the cutoff is later.
    const decideAt = this.origin + Math.min(cutoff + PASS_GRACE_MS, plan.end - PASS_LEAD_MS);
    this.nextDecision = { pass: p, at: decideAt };
    // Reporting the pass is for the view only: a timer, late in a stalled tab, delays nothing on the timeline.
    const closeAt = Math.max(decideAt, this.origin + cutoff + PASS_GRACE_MS);
    this.timers.push(
      this.clock.at(closeAt, () => {
        if (!this.running) return;
        if (!this.passTake(p).notes.length) {
          p.silent = true;
          this.onSilent(p.n);
          return;
        }
        p.result = this.judgePass(p);
        this.setFinal(p.result);
        this.onPass({ n: p.n, tempoPct: p.tempoPct, result: p.result, data: this.passData(p) });
      }),
    );
  }

  /** On a refill from the time the next pass can be decided: its tempo from the speed trainer, then the pass itself. */
  private planNext(loop: LoopSetup) {
    const d = this.nextDecision;
    if (!this.running || !d || this.scheduler.now() < d.at) return;
    this.nextDecision = null;
    const p = d.pass;
    // Once one pass is late, every later one is too, so each pass's score is used once and in order. The late pass is
    // judged here, past its cutoff, rather than read from its report, which a stalled timer may not have made yet.
    const prev = this.passes[this.passes.indexOf(p) - 1];
    let score: number | null;
    if (prev?.deferred) {
      score = this.decision(prev, d.at) ?? null;
      p.deferred = true;
    } else {
      const s = this.decision(p, d.at);
      p.deferred = s === undefined;
      score = s ?? null;
    }
    // The app's callbacks run inside the refill: one that throws must not keep this refill's events from going out.
    let pct = p.tempoPct;
    try {
      pct = loop.nextTempo(score);
    } catch (err) {
      this.onError(err);
    }
    this.addPass(loop, pct);
    try {
      loop.onTempo(pct);
    } catch (err) {
      this.onError(err);
    }
  }

  /** The pass's played notes (as arrived so far), calibrated, within its window. */
  private passTake(p: Pass) {
    return sliceTake(calibrate(this.played.slice(), this.setup!.latencyMs), p.from, p.to);
  }

  /** A pass's own played notes and releases (as received), with what it was judged against. */
  private passData(p: Pass): TakeData {
    const s = this.setup!;
    const lo = p.from + s.latencyMs;
    const hi = p.to + s.latencyMs;
    return {
      input: { kind: 'part', expected: [...p.plan.expected], barStarts: [...p.barStarts], from: p.from, to: p.to, until: null },
      bars: { first: (s.loop?.range.from ?? 0) + 1, starts: [...p.plan.barStarts], end: s.loop ? p.plan.end : null },
      played: this.played.filter((n) => n.t >= lo && n.t < hi),
      releases: this.releases.filter((r) => r.t >= lo && r.t < hi + RELEASE_TAIL_MS),
      latencyMs: s.latencyMs,
      precisionFloorMs: s.precisionFloorMs,
    };
  }

  private judgePass(p: Pass): TakeResult {
    const s = this.setup!;
    return judge(p.plan.expected, this.passTake(p), { strictness: s.strictness, drums: s.drums, precisionFloorMs: s.precisionFloorMs, barStarts: p.barStarts });
  }

  /**
   * The score the speed trainer goes by at clock time `at` (§8), or undefined when it is not known yet. Once the whole
   * pass can be judged (its cutoff and the arrival margin have passed) it is the pass's score. Before that it is known
   * only when it is below 90 even with every open note On (expected notes whose Off window closed by `at` − latency −
   * margin are settled, the rest open; every played note that has arrived counts): notes still to come can only add
   * extras, which lower it. A raise is never decided early, since those extras have no bound. Null when nothing was
   * played.
   */
  private decision(p: Pass, at: number): number | null | undefined {
    if (!this.passTake(p).notes.length) return null;
    const r = this.judgePass(p);
    const s = this.setup!;
    if (at >= this.origin + p.to + PASS_GRACE_MS) return r.summary.score;
    const settledBy = at - this.origin - s.latencyMs - PASS_GRACE_MS;
    const off = offWindowMs(s.strictness);
    const settled = r.notes.filter((n) => n.expected.t + off <= settledBy);
    const open = r.notes.length - settled.length;
    const denom = r.notes.length + r.extras.length;
    if (!denom) return null;
    const high = percent(settled.reduce((c, n) => c + n.credit, 0) + open, denom);
    if (high < SPEED_TRAINER_PASS_SCORE) return high;
    return undefined;
  }

  private lastPass(): Pass | null {
    for (let i = this.passes.length - 1; i >= 0; i--) if (this.passes[i].result) return this.passes[i];
    return null;
  }

  /** The tempo in force at piece time `s`, BPM at 100 %. */
  private bpmAt(s: number): number {
    let bpm = this.tempo[0].bpm;
    for (const x of this.tempo) if (tickToMs(x.at, this.tempo) <= s) bpm = x.bpm;
    return bpm;
  }

  /** MIDI clock tempo for a segment: at its start, then the file's changes within it. */
  private clockTempos(seg: Segment) {
    if (!this.midiClock) return;
    this.midiClock.setTempo(this.bpmAt(seg.from) * seg.rate, seg.at);
    for (const x of this.tempo) {
      const s = tickToMs(x.at, this.tempo);
      if (s > seg.from && s < seg.to) this.midiClock.setTempo(x.bpm * seg.rate, clockOf(seg, s));
    }
  }

  // ------------------------------------------------------------------ input

  private receive(m: MidiMessage) {
    const d = m.data;
    const type = d[0] & 0xf0;
    if (type !== 0x90 && type !== 0x80) return;
    // The message's own (core-corrected) timestamp, never the time the listener runs (Core spec §4.1).
    const t = m.timeStamp - this.origin;
    if (type === 0x90 && d[2] > 0) {
      const p = { t, key: d[1], velocity: d[2] };
      this.played.push(p);
      this.pressed.add(d[1]);
      const s = this.setup!;
      if (s.wait) this.waitInput(p, m.timeStamp);
      else if (this.liveGrid) this.liveGrid.add(p);
      else {
        const c = t - s.latencyMs;
        this.passes.find((x) => !x.result && c >= x.from && c < x.to)?.live.add(p);
      }
    } else {
      this.pressed.delete(d[1]);
      this.releases.push({ t, key: d[1] });
    }
    this.onInput();
  }

  /** Wait mode: a played note steps the chord; a finished chord lets the timeline run on to the next one. */
  private waitInput(p: PlayedNote, at: number) {
    const r = this.waitPads!.step(this.waitState, p);
    this.waitState = r.state;
    if (r.event.kind === 'wrong') this.wrongAt.push({ t: this.position(at), key: Number(p.key) });
    if (r.event.kind !== 'advance') return;
    const song = this.setup!.song!;
    const done = this.waitState.index >= this.chords.length;
    const next = done ? song.durationMs : this.chords[this.waitState.index].t;
    const cur = this.segs[this.segs.length - 1];
    const hold = clockOf(cur, cur.to);
    let seg = cur;
    // Played before the timeline reached the chord: it runs on without stopping.
    if (at < hold) cur.to = Math.max(cur.to, next);
    else {
      seg = { at, from: cur.to, to: Math.max(cur.to, next), rate: cur.rate };
      this.segs.push(seg);
    }
    this.scheduler.refill();
    if (done) {
      const endAt = clockOf(seg, seg.to) + END_TAIL_MS;
      this.timers.push(this.clock.at(endAt, () => this.finish(endAt, false)));
    }
  }

  // ------------------------------------------------------------------ ending

  private judgeAll(until: number | null): TakeResult {
    const s = this.setup!;
    const played = this.played;
    const take = calibrate(until === null ? played.slice() : played.filter((p) => p.t <= until), s.latencyMs);
    if (s.grid) return judgeGrid(take, { subdivision: s.grid.subdivision, tempoMap: [{ at: 0, bpm: s.grid.bpm }], strictness: s.strictness, precisionFloorMs: s.precisionFloorMs });
    const p = this.passes[0];
    const expected = until === null ? p.plan.expected : p.plan.expected.filter((e) => e.t <= until);
    return judge(expected, take, { strictness: s.strictness, drums: s.drums, precisionFloorMs: s.precisionFloorMs, barStarts: p.barStarts });
  }

  private setFinal(r: TakeResult) {
    this.final = r;
    this.finalById = new Map(r.notes.map((n) => [n.expected.id, n]));
  }

  private finish(at: number, partial: boolean) {
    if (!this.running) return;
    this.halt(at);
    const s = this.setup!;
    if (s.loop) {
      // A pass stopped halfway is not a pass: the finished ones were reported as they ended.
      this.passes = this.passes.filter((p) => p.result);
      this.onEnd({ kind: 'loop', passes: this.passes.length });
      return;
    }
    if (s.wait) {
      const done = this.waitState.index >= this.chords.length;
      const chords = done ? this.chords : this.chords.slice(0, this.waitState.index);
      if (!chords.length) {
        this.onEnd({ kind: 'aborted', reason: 'nothing-played' });
        return;
      }
      const data: TakeData = { input: { kind: 'wait', expected: [...s.expected], chords: chords.length }, bars: null, played: this.played.slice(), releases: this.releases.slice(), latencyMs: s.latencyMs, precisionFloorMs: s.precisionFloorMs };
      this.onEnd({ kind: 'wait', result: judgeWait(chords, this.played, { drums: s.drums, strictness: s.strictness, part: s.expected }), partial: !done, data });
      return;
    }
    const until = partial ? at - this.origin : null;
    if (s.grid ? !this.played.length : !this.passes[0].plan.expected.some((e) => until === null || e.t <= until)) {
      this.onEnd({ kind: 'aborted', reason: 'nothing-played' });
      return;
    }
    this.until = until;
    const result = this.judgeAll(until);
    this.setFinal(result);
    const p = this.passes[0];
    const input: JudgeInput = s.grid
      ? { kind: 'grid', subdivision: s.grid.subdivision, bpm: s.grid.bpm }
      : { kind: 'part', expected: [...p.plan.expected], barStarts: [...p.barStarts], from: -Infinity, to: Infinity, until };
    const bars = s.grid ? null : { first: 1, starts: [...p.plan.barStarts], end: this.lastBarEnd };
    const data: TakeData = { input, bars, played: this.played.slice(), releases: this.releases.slice(), latencyMs: s.latencyMs, precisionFloorMs: s.precisionFloorMs };
    this.onEnd({ kind: 'judged', result, played: this.played.slice(), until, data });
  }

  private halt(at: number) {
    this.running = false;
    this.nextDecision = null;
    this.metronome?.stop();
    this.metronome = null;
    for (const cancel of this.timers) cancel();
    this.timers = [];
    for (const h of this.handles) h.cancel();
    this.handles = [];
    this.scheduler.stop(at);
    this.midiClock?.dispose();
    this.midiClock = null;
    // Notes and pulses already handed to a port that cannot clear still go out: end after them.
    this.sound?.silence(at);
    this.clockGuard?.finish(at, true);
    this.clockGuard = null;
    this.setup?.player?.port.stop();
    this.stopListening?.();
    this.stopListening = null;
    this.pressed.clear();
  }

  // ------------------------------------------------------------------ the view

  /** The part's notes between `from` and `to`, none judged: a frame that leaves out the take. */
  partFrame(now: number, from: number, to: number): Frame {
    const rate = this.segs.length ? this.segs[this.running ? segmentAt(this.segs, this.clock.now()) : this.segs.length - 1].rate : 1;
    const notes: Frame['notes'] = [];
    for (const n of this.viewNotes) if (n.end >= from && n.t <= to) notes.push({ ...n, status: 'pending', offsetMs: null });
    return { now, rate, notes, extras: [], graded: [], pressed: this.pressed };
  }

  /** What the view draws at piece time `now` (ms at 100 %), notes between `from` and `to`. */
  frame(now: number, from: number, to: number): Frame {
    const s = this.setup;
    const extras: Frame['extras'] = [];
    const notes: Frame['notes'] = [];
    const rate = this.segs.length ? this.segs[this.running ? segmentAt(this.segs, this.clock.now()) : this.segs.length - 1].rate : 1;
    const inView = (n: { t: number; end: number }) => n.end >= from && n.t <= to;
    if (s?.wait && this.chords.length) {
      const played = new Set<number>();
      this.chords.slice(0, this.waitState.index).forEach((c) => c.notes.forEach((n) => played.add(n.id)));
      const cur = this.chords[this.waitState.index];
      if (cur) for (const n of cur.notes) if (this.waitState.held.includes(n.key)) played.add(n.id);
      for (const n of this.viewNotes) if (inView(n)) notes.push({ ...n, status: n.id !== null && played.has(n.id) ? 'on' : 'pending', offsetMs: null });
      for (const x of this.wrongAt) if (x.t >= from && x.t <= to) extras.push(x);
      return { now, rate, notes, extras, graded: [], pressed: this.pressed };
    }
    if (s?.grid) {
      const graded = this.final
        ? this.final.notes.filter((n) => n.played && n.played.t >= from && n.played.t <= to).map((n) => ({ t: n.played!.t, key: Number(n.played!.key), status: n.grade as LiveStatus }))
        : (this.liveGrid?.graded ?? []).filter((g) => g.t >= from && g.t <= to).map((g) => ({ t: g.t, key: Number(g.key), status: g.grade as LiveStatus }));
      const xs = this.final ? this.final.extras : [];
      return { now, rate, notes, extras: xs.filter((x) => x.t >= from && x.t <= to).map((x) => ({ t: x.t, key: Number(x.key) })), graded, pressed: this.pressed };
    }
    if (!s || !this.passes.length) return this.partFrame(now, from, to);
    const off = offWindowMs(s.strictness);
    const loop = s.loop;
    // The pass on screen: the one playing, or after the take the last one judged.
    const cur = this.running ? Math.max(0, this.passes.findIndex((p) => p.seg === this.segs[segmentAt(this.segs, this.clock.now())])) : this.passes.indexOf(this.lastPass() ?? this.passes[0]);
    const span = loop ? loop.end - loop.start : 0;
    const shown = loop ? [cur - 1, cur, cur + 1] : [0];
    for (const k of shown) {
      if (k < 0) continue;
      const p = this.passes[k] ?? null;
      const shift = (k - cur) * span;
      // Take time of piece time x in this pass; the pass after the current one may not be planned yet.
      const seg = p?.seg ?? null;
      const takeOf = (x: number) => (seg ? seg.at - this.origin + (x - seg.from) / seg.rate : Infinity);
      const judgedNow = seg ? takeOf(now - shift) - s.latencyMs : -Infinity;
      // A loop pass has its own result once judged; a plain take has the take's, once it is over.
      const final = p?.result ?? (!loop && !this.running ? this.final : null);
      const finalById = p?.result ? new Map(p.result.notes.map((n) => [n.expected.id, n])) : this.finalById;
      for (const n of this.viewNotes) {
        if (loop && (n.t < loop.start || n.t >= loop.end)) continue;
        const v = { ...n, t: n.t + shift, end: n.end + shift };
        if (!inView(v)) continue;
        let status: LiveStatus = 'pending';
        let offsetMs: number | null = null;
        if (p && final) {
          const r = n.id === null ? undefined : finalById.get(n.id);
          status = r?.grade ?? 'missed';
          offsetMs = r?.offsetMs ?? null;
        } else if (p) {
          const g = n.id === null ? null : p.live.grade(n.id);
          if (g) {
            status = g.grade;
            offsetMs = g.offsetMs;
          } else if (judgedNow > (n.id !== null ? (p.byId.get(n.id)?.t ?? takeOf(n.t)) : takeOf(n.t)) + off) status = 'missed';
        }
        notes.push({ ...v, status, offsetMs });
      }
      if (!p || !seg) continue;
      const xs = final ? final.extras : p.live.extras();
      for (const x of xs) {
        const t = seg.from + (x.t - (seg.at - this.origin)) * seg.rate + shift;
        if (t >= from && t <= to) extras.push({ t, key: Number(x.key) });
      }
    }
    return { now, rate, notes, extras, graded: [], pressed: this.pressed };
  }

  /** Raw played notes of the take so far (before calibration). */
  get playedNotes(): readonly PlayedNote[] {
    return this.played;
  }
}

/** The backing rows' notes and messages as piece events, in time order. */
function backing(song: Song, roles: Readonly<Record<string, Role>>, sound: Sound): PieceEvent[] {
  const events: PieceEvent[] = [];
  for (const n of song.notes) {
    if (roles[n.row] !== 'backing') continue;
    // Lengths are ms of the piece at 100 %: at the tempo % a note lasts length ÷ rate of the clock.
    events.push({ s: n.t, call: (t, rate) => sound.note(n.key, n.velocity, t, (n.end - n.t) / rate, n.channel) });
  }
  for (const m of song.messages) {
    if (roles[m.row] !== 'backing') continue;
    events.push({ s: m.t, call: (t) => sound.message(m.data, t) });
  }
  return events.sort((a, b) => a.s - b.s);
}
