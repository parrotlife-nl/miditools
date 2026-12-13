/**
 * One take on the shared timeline (proposal §8, §14; Core spec §4.2): count-in and metronome, backing, MIDI clock,
 * the simulated player, live input with core's corrected timestamps, and judging. Everything runs on the page's
 * scheduler and clock; the view only reads `frame()`, it never decides a grade. While a take runs it is graded
 * live (LiveJudge, flat cost per note); when it ends the full judge gives the result.
 */
import {
  Metronome,
  beatsOf,
  tickToMs,
  type MidiClock,
  type MidiInputPort,
  type MidiMessage,
  type MidiOutputPort,
  type PlayerEvent,
  type ScheduledEvent,
  type Scheduler,
  type SimulatedPlayer,
  type Strictness,
  type TempoMap,
  type TimerClock,
} from '@miditools/core';
import { LiveGrid, LiveJudge, calibrate, judge, judgeGrid, offWindowMs, type ExpectedNote, type NoteResult, type PlayedNote, type Subdivision, type TakeResult } from './judge';
import type { Role, Song } from './song';
import { GuardedOutput } from './sound/guard';
import type { Sound } from './sound/sound';

/** Time from pressing play to the first count-in click, ms of the page clock, so the first events are not late. */
export const LEAD_MS = 300;
/** After the last note's Off window: the take ends this much later, so a late last note still counts. */
export const END_TAIL_MS = 500;

export interface TakeSetup {
  /** The file; null for a take against the grid (§6.1). */
  song: Song | null;
  roles: Readonly<Record<string, Role>>;
  expected: readonly ExpectedNote[];
  /** Against the grid: subdivision and tempo. */
  grid: { subdivision: Subdivision; bpm: number } | null;
  strictness: Strictness;
  countInBars: number;
  metronome: boolean;
  /** Measured latency, subtracted once from played times (§9.6). */
  latencyMs: number;
  precisionFloorMs: number;
  input: MidiInputPort | null;
  sound: Sound | null;
  /** MIDI clock and Start/Stop go here when set. */
  clockOutput: MidiOutputPort | null;
  /** The simulated player and the take it plays, from bar 1, beat 1. */
  player: { port: SimulatedPlayer; events: readonly PlayerEvent[] } | null;
}

export type TakeEnd =
  | { kind: 'judged'; result: TakeResult; played: PlayedNote[]; /** ms of the take it was judged up to, when stopped early. */ until: number | null }
  | { kind: 'aborted'; reason: 'restart' | 'unplugged' | 'nothing-played' };

/** What a note shows in the view: not yet due, its grade, or missed. */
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
  /** ms from bar 1, beat 1 (negative during the count-in). */
  now: number;
  notes: (ViewNote & { status: LiveStatus; offsetMs: number | null })[];
  /** Played notes that matched nothing (so far): wrong or extra notes, on the calibrated timeline. */
  extras: { t: number; key: number }[];
  /** Grid-mode notes as played, with their grade. */
  graded: { t: number; key: number; status: LiveStatus }[];
  pressed: ReadonlySet<number>;
}

const FOUR_FOUR = { count: 4, unit: 4 };

export class Transport {
  running = false;
  /** Time of bar 1, beat 1 on the page clock. */
  origin = 0;
  setup: TakeSetup | null = null;
  private played: PlayedNote[] = [];
  private pressed = new Set<number>();
  private live: LiveJudge | null = null;
  private liveGrid: LiveGrid | null = null;
  private final: TakeResult | null = null;
  private finalById = new Map<number, NoteResult>();
  private viewNotes: ViewNote[] = [];
  private metronome: Metronome;
  private midiClock: MidiClock | null = null;
  private clockGuard: GuardedOutput | null = null;
  private stopListening: (() => void) | null = null;
  private cancelEnd: (() => void) | null = null;
  private sound: Sound | null = null;
  onEnd: (end: TakeEnd) => void = () => {};
  /** A played note-on or note-off, for redrawing between frames. */
  onInput: () => void = () => {};

  constructor(
    readonly scheduler: Scheduler,
    readonly clock: TimerClock,
  ) {
    this.metronome = new Metronome(scheduler, (t, accent) => this.sound?.click(t, accent));
  }

  /** The part the view shows while no take runs; a judged take's grades are dropped with the old part. */
  showPart(viewNotes: ViewNote[]) {
    if (this.running) return;
    this.viewNotes = viewNotes;
    this.live = null;
    this.liveGrid = null;
    this.final = null;
    this.finalById.clear();
  }

  start(setup: TakeSetup, viewNotes: ViewNote[]) {
    if (this.running) this.abort('restart');
    this.setup = setup;
    this.viewNotes = viewNotes;
    this.played = [];
    this.pressed.clear();
    this.final = null;
    this.finalById.clear();
    const liveOpts = { strictness: setup.strictness, latencyMs: setup.latencyMs };
    this.live = setup.grid ? null : new LiveJudge(setup.expected, liveOpts);
    this.liveGrid = setup.grid ? new LiveGrid({ ...liveOpts, ...setup.grid }) : null;
    this.sound = setup.sound;
    const song = setup.song;
    const tempo: TempoMap = setup.grid ? [{ at: 0, bpm: setup.grid.bpm }] : song!.tempo;
    // Core's plan wants an entry at tick 0; before a file's first meter it is 4/4.
    const meters = song?.meters ?? [];
    const meterMap = meters[0]?.at === 0 ? meters : [{ at: 0, meter: FOUR_FOUR }, ...meters];
    const countIn = Math.max(0, Math.round(setup.countInBars));
    // The count-in runs at the tempo and meter of tick 0.
    const m0 = song?.meter ?? FOUR_FOUR;
    const bar0 = tickToMs(beatsOf(m0).len * beatsOf(m0).beats, tempo);
    this.origin = this.clock.now() + LEAD_MS + countIn * bar0;
    const origin = this.origin;
    this.running = true;

    this.metronome.enabled = setup.metronome;
    this.metronome.start({ origin, tempo, meterMap, countInBars: countIn });
    if (song && setup.sound) this.scheduler.add(backing(song, setup.roles, setup.sound, origin));
    if (setup.clockOutput) {
      this.clockGuard = new GuardedOutput(setup.clockOutput, () => this.clock.now());
      this.midiClock = this.scheduler.midiClock(this.clockGuard, { bpm: tempo[0].bpm });
      for (const x of tempo.slice(1)) this.midiClock.setTempo(x.bpm, origin + tickToMs(x.at, tempo));
      this.midiClock.start(origin);
    }
    if (setup.input) this.stopListening = setup.input.addListener((m) => this.receive(m));
    setup.player?.port.play(setup.player.events, origin);
    if (song) {
      const last = setup.expected.length ? setup.expected[setup.expected.length - 1].t : 0;
      const endAt = origin + Math.max(song.durationMs, last + offWindowMs(setup.strictness)) + END_TAIL_MS;
      this.cancelEnd = this.clock.at(endAt, () => this.finish(endAt, false));
    }
  }

  /** Stop pressed: a take against the grid ends here; a take of a part is judged up to here. */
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

  /** Judge the last take again at another strictness (the played notes are kept). */
  rejudge(strictness: Strictness, played: readonly PlayedNote[], partialUntil: number | null): TakeResult | null {
    if (!this.setup) return null;
    this.setup = { ...this.setup, strictness };
    const r = this.judgeAll(played, partialUntil);
    this.setFinal(r);
    return r;
  }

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
      this.live?.add(p);
      this.liveGrid?.add(p);
    } else this.pressed.delete(d[1]);
    this.onInput();
  }

  private judgeAll(played: readonly PlayedNote[], until: number | null): TakeResult {
    const s = this.setup!;
    const take = calibrate(until === null ? played.slice() : played.filter((p) => p.t <= until), s.latencyMs);
    if (s.grid) return judgeGrid(take, { subdivision: s.grid.subdivision, tempoMap: [{ at: 0, bpm: s.grid.bpm }], strictness: s.strictness, precisionFloorMs: s.precisionFloorMs });
    const expected = until === null ? s.expected : s.expected.filter((e) => e.t <= until);
    return judge(expected, take, { strictness: s.strictness, precisionFloorMs: s.precisionFloorMs, barStarts: s.song!.barStarts });
  }

  private setFinal(r: TakeResult) {
    this.final = r;
    this.finalById = new Map(r.notes.map((n) => [n.expected.id, n]));
  }

  private finish(at: number, partial: boolean) {
    if (!this.running) return;
    this.halt(at);
    const until = partial ? at - this.origin : null;
    const s = this.setup!;
    if (s.grid ? !this.played.length : !s.expected.some((e) => until === null || e.t <= until)) {
      this.onEnd({ kind: 'aborted', reason: 'nothing-played' });
      return;
    }
    const result = this.judgeAll(this.played, until);
    this.setFinal(result);
    this.onEnd({ kind: 'judged', result, played: this.played.slice(), until });
  }

  private halt(at: number) {
    this.running = false;
    this.cancelEnd?.();
    this.cancelEnd = null;
    this.metronome.stop();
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

  /** What the view draws at `now` ms of the take (from bar 1, beat 1), notes between `from` and `to`. */
  frame(now: number, from: number, to: number): Frame {
    const s = this.setup;
    const off = s ? offWindowMs(s.strictness) : 0;
    // Played times are judged with the latency subtracted, so "now" on that timeline is now − latency.
    const judgedNow = now - (s?.latencyMs ?? 0);
    const notes: Frame['notes'] = [];
    for (const n of this.viewNotes) {
      if (n.end < from || n.t > to) continue;
      let status: LiveStatus = 'pending';
      let offsetMs: number | null = null;
      if (this.final) {
        const r = n.id === null ? undefined : this.finalById.get(n.id);
        status = r?.grade ?? 'missed';
        offsetMs = r?.offsetMs ?? null;
      } else {
        const g = n.id === null ? null : (this.live?.grade(n.id) ?? null);
        if (g) {
          status = g.grade;
          offsetMs = g.offsetMs;
        } else if (s && !s.grid && judgedNow > n.t + off) status = 'missed';
      }
      notes.push({ ...n, status, offsetMs });
    }
    const extras = (this.final ? this.final.extras.filter((x) => x.t >= from && x.t <= to) : (this.live?.extras(from, to) ?? [])).map((x) => ({ t: x.t, key: Number(x.key) }));
    const graded = this.final
      ? s?.grid
        ? this.final.notes.filter((n) => n.played && n.played.t >= from && n.played.t <= to).map((n) => ({ t: n.played!.t, key: Number(n.played!.key), status: n.grade as LiveStatus }))
        : []
      : (this.liveGrid?.graded ?? []).filter((g) => g.t >= from && g.t <= to).map((g) => ({ t: g.t, key: Number(g.key), status: g.grade as LiveStatus }));
    return { now, notes, extras, graded, pressed: this.pressed };
  }

  /** Raw played notes of the take so far (before calibration). */
  get playedNotes(): readonly PlayedNote[] {
    return this.played;
  }
}

/** The backing rows' notes and messages as one time-ordered scheduler source. */
function backing(song: Song, roles: Readonly<Record<string, Role>>, sound: Sound, origin: number) {
  const events: ScheduledEvent[] = [];
  for (const n of song.notes) {
    if (roles[n.row] !== 'backing') continue;
    events.push({ t: origin + n.t, call: (t) => sound.note(n.key, n.velocity, t, n.end - n.t, n.channel) });
  }
  for (const m of song.messages) {
    if (roles[m.row] !== 'backing') continue;
    events.push({ t: origin + m.t, call: (t) => sound.message(m.data, t) });
  }
  events.sort((a, b) => a.t - b.t);
  let i = 0;
  return {
    get done() {
      return i >= events.length;
    },
    pull(before: number) {
      const out: ScheduledEvent[] = [];
      while (i < events.length && events[i].t < before) out.push(events[i++]);
      return out;
    },
  };
}
