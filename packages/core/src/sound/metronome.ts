/**
 * Metronome and count-in (Core spec §4.6): a click on every beat of the meter in force, accent on beat 1 of each
 * bar, following a tempo map and a meter map, scheduled on the shared scheduler. The caller makes the sound (the
 * built-in synth, or a MIDI note), so this stays testable without audio.
 */
import { PPQ } from '../model/fraction';
import { beatsOf } from '../model/music';
import type { Meter } from '../model/raw';
import type { EventSource, Scheduler, ScheduleHandle, ScheduledEvent } from '../scheduler/scheduler';
import { barSeries } from '../timeline/bars';
import { tickToMs, type TempoMap } from '../timeline/tempo';

/** Play one click at `t` (performance.now() ms, up to the scheduler's look-ahead from now). */
export type ClickFn = (t: number, accent: boolean) => void;

export interface MetronomePlan {
  /** Time of tick 0 (bar 1, beat 1), ms on the performance.now() timeline. */
  origin: number;
  /** Tempo changes in ticks; the first entry is at tick 0. A fixed tempo is `[{ at: 0, bpm }]`. */
  tempo: TempoMap;
  /** Meter changes in ticks; the first entry is at tick 0. A change takes effect at the next bar line, as in `buildBars`. */
  meterMap: { at: number; meter: Meter }[];
  /** Bars of count-in before `origin` (0, 1 or 2), at the tempo and meter of tick 0. The count-in always clicks, whatever `enabled` says. */
  countInBars?: number;
}

/** Length of one metronome beat in ms at a fixed tempo. */
export function beatMs(bpm: number, meter: Meter): number {
  return (beatsOf(meter).len / PPQ) * (60000 / bpm);
}

interface Click {
  t: number;
  accent: boolean;
  countIn: boolean;
}

/** Every click of a plan in time order: the count-in, then every beat from `origin` on, without end. */
function* clicks(plan: MetronomePlan): Generator<Click, void> {
  const meters = [...plan.meterMap].sort((a, b) => a.at - b.at);
  if (!plan.tempo.length || plan.tempo[0].at !== 0) throw new Error('Metronome: the tempo map needs an entry at tick 0.');
  if (!meters.length || meters[0].at !== 0) throw new Error('Metronome: the meter map needs an entry at tick 0.');
  const meter0 = meters[0].meter;
  const { beats } = beatsOf(meter0);
  const len0 = beatMs(plan.tempo[0].bpm, meter0);
  const countIn = Math.max(0, Math.round(plan.countInBars ?? 0)) * beats;
  for (let k = 0; k < countIn; k++) yield { t: plan.origin - (countIn - k) * len0, accent: k % beats === 0, countIn: true };
  for (const bar of barSeries(meter0, meters)) {
    const { beats: n, len } = beatsOf(bar.meter);
    for (let j = 0; j < n; j++) yield { t: plan.origin + tickToMs(bar.start + j * len, plan.tempo), accent: j === 0, countIn: false };
  }
}

export class Metronome {
  /** Whether beats after the count-in click; can change while running. */
  enabled = false;
  /** A click this late is skipped rather than played out of time, ms. */
  maxLateMs = 15;
  private handle: ScheduleHandle | null = null;

  constructor(
    private scheduler: Scheduler,
    private click: ClickFn,
  ) {}

  /** Count-in, then a click on every beat from `origin` until stopped. Replaces a running plan. */
  start(plan: MetronomePlan) {
    this.stop();
    const series = clicks(plan);
    // Pulled lazily: the series has no end, and only what falls within the look-ahead is handed over.
    let next: Click | void = series.next().value;
    const src: EventSource = {
      get done() {
        return !next;
      },
      pull: (before) => {
        const out: ScheduledEvent[] = [];
        while (next && next.t < before) {
          const c = next;
          out.push({
            t: c.t,
            call: (at) => {
              if (!c.countIn && !this.enabled) return;
              if (this.scheduler.now() - at > this.maxLateMs) return;
              this.click(at, c.accent);
            },
          });
          next = series.next().value;
        }
        return out;
      },
    };
    this.handle = this.scheduler.add(src);
  }

  stop() {
    this.handle?.cancel();
    this.handle = null;
  }

  get running() {
    return this.handle !== null;
  }
}
