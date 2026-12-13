/**
 * Metronome and count-in (Core spec §4.6): a click on every beat of the meter in force, accent on beat 1 of each
 * bar, following a tempo map and a meter map, scheduled on the shared scheduler. The beats are the piece's, played
 * through the take's segments (a loop pass, a slower tempo, a wait), so the accents stay on the piece's own bar lines
 * wherever a segment starts. The caller makes the sound (the built-in synth, or a MIDI note), so this stays testable
 * without audio.
 */
import { PPQ } from '../model/fraction';
import { beatsOf } from '../model/music';
import type { Meter } from '../model/raw';
import type { Scheduler, ScheduleHandle, ScheduledEvent } from '../scheduler/scheduler';
import { barSeries } from '../timeline/bars';
import { SegmentFeed, beatsFrom, type PieceEvent, type Segment } from '../timeline/segments';
import { tickToMs, type TempoMap } from '../timeline/tempo';

/** Play one click at `t` (performance.now() ms, up to the scheduler's look-ahead from now). */
export type ClickFn = (t: number, accent: boolean) => void;

export interface MetronomePlan {
  /**
   * The take's timeline, at least one segment; a plain run from bar 1 is `[{ at: origin, from: 0, to: Infinity,
   * rate: 1 }]`. Read live: the caller may grow the last segment's `to` or push segments while running, as long as
   * what it adds starts after what the scheduler has already been handed.
   */
  segments: readonly Segment[];
  /** Tempo changes in ticks; the first entry is at tick 0. A fixed tempo is `[{ at: 0, bpm }]`. */
  tempo: TempoMap;
  /** Meter changes in ticks; the first entry is at tick 0. A change takes effect at the next bar line, as in `buildBars`. */
  meterMap: { at: number; meter: Meter }[];
  /**
   * Bars of count-in before the first segment's `at` (0, 1 or 2), once, not per pass: at the tempo and meter of the
   * bar the first segment starts in, scaled by its rate. The count-in always clicks, whatever `enabled` says.
   */
  countInBars?: number;
}

/** Length of one metronome beat in ms at a fixed tempo. */
export function beatMs(bpm: number, meter: Meter): number {
  return (beatsOf(meter).len / PPQ) * (60000 / bpm);
}

/** Times this close count as equal (float rounding of tempo maths), as in `beatsFrom`. */
const EPS = 1e-6;

export class Metronome {
  /** Whether beats after the count-in click; read as each click fires, so it can change while running. */
  enabled = false;
  /** A click this late is skipped rather than played out of time, ms. */
  maxLateMs = 15;
  private handle: ScheduleHandle | null = null;

  constructor(
    private scheduler: Scheduler,
    private click: ClickFn,
  ) {}

  /** Count-in, then a click on every beat of the piece through the segments until stopped. Replaces a running plan. */
  start(plan: MetronomePlan) {
    this.stop();
    const tempo = plan.tempo;
    const meters = [...plan.meterMap].sort((a, b) => a.at - b.at);
    if (!tempo.length || tempo[0].at !== 0) throw new Error('Metronome: the tempo map needs an entry at tick 0.');
    if (!meters.length || meters[0].at !== 0) throw new Error('Metronome: the meter map needs an entry at tick 0.');
    const seg0 = plan.segments[0];
    if (!seg0) throw new Error('Metronome: the plan needs at least one segment.');
    const meter0 = meters[0].meter;

    const fire = (accent: boolean, countIn: boolean) => (at: number) => {
      if (!countIn && !this.enabled) return;
      if (this.scheduler.now() - at > this.maxLateMs) return;
      this.click(at, accent);
    };

    // The bar the first segment starts in sets the count-in: its length in ms over its beats, at the segment's rate.
    let bar = { startMs: 0, endMs: 0, beats: 4 };
    for (const b of barSeries(meter0, meters)) {
      const endMs = tickToMs(b.start + b.length, tempo);
      if (endMs <= seg0.from + EPS) continue;
      bar = { startMs: tickToMs(b.start, tempo), endMs, beats: beatsOf(b.meter).beats };
      break;
    }
    const countBeat = (bar.endMs - bar.startMs) / bar.beats / seg0.rate;
    const countBeats = Math.max(0, Math.round(plan.countInBars ?? 0)) * bar.beats;
    const countIn: ScheduledEvent[] = Array.from({ length: countBeats }, (_, k) => ({ t: seg0.at - (countBeats - k) * countBeat, call: fire(k % bar.beats === 0, true) }));

    const beats = function* (from: number): Generator<PieceEvent> {
      for (const b of beatsFrom(from, tempo, meters, meter0)) yield { s: b.s, call: fire(b.accent, false) };
    };
    this.handle = this.scheduler.add(new SegmentFeed(plan.segments, beats, countIn));
  }

  stop() {
    this.handle?.cancel();
    this.handle = null;
  }

  get running() {
    return this.handle !== null;
  }
}
