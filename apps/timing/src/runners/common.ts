/**
 * The run loop every runner shares: progress about four times a second on the run's own clock, an end time, and
 * stop() that ends early and still analyses what was collected. Everything is timed with ctx.clock, so a run behaves
 * the same on a VirtualClock (tests), an AcceleratedClock (simulated ports in the UI) and real time.
 */
import type { MidiClock, Scheduler } from '@miditools/core';
import { inlineAnalyser, type Analysed } from '../analysis/analyser';
import type { AnalyseContext } from '../analysis/index';
import type { Length, RawData, TestId } from '../types';
import type { Progress, RunContext, RunHandle, RunOutcome } from './api';

export const PROGRESS_MS = 250;
/** Lead time before the first scheduled message, so it is handed to the port well ahead. */
export const LEAD_MS = 200;
/** Most chart points sent with one progress report. */
const MAX_POINTS = 1500;

export interface RunControl {
  /** Run start on ctx.clock. */
  t0: number;
  /** End now as a complete run (not stopped early). */
  end(): void;
  /** Change the planned end, ms after t0. */
  setTotal(ms: number): void;
}

export interface RunBody {
  totalMs: number;
  progress(elapsedMs: number): Omit<Progress, 'elapsedMs' | 'totalMs'>;
  /** Unhook ports and stop sending; called once, before finish. */
  cleanup(): void;
  finish(stoppedEarly: boolean, elapsedMs: number): Promise<Pick<RunOutcome, 'raw' | 'result' | 'judgement'>>;
}

export function timedRun(ctx: RunContext, test: TestId, setup: (control: RunControl) => RunBody): RunHandle {
  const clock = ctx.clock;
  const t0 = clock.now();
  let finished = false;
  let cancelTick: (() => void) | null = null;
  let cancelEnd: (() => void) | null = null;
  let resolve!: (o: RunOutcome) => void;
  let reject!: (e: unknown) => void;
  const done = new Promise<RunOutcome>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const finish = (stoppedEarly: boolean) => {
    if (finished) return;
    finished = true;
    cancelTick?.();
    cancelEnd?.();
    try {
      body.cleanup();
      const elapsed = clock.now() - t0;
      ctx.onAnalysing?.();
      body.finish(stoppedEarly, elapsed).then((out) => resolve({ test, ...out, durationMs: elapsed, stoppedEarly }), reject);
    } catch (e) {
      reject(e);
    }
  };
  const armEnd = () => {
    cancelEnd?.();
    cancelEnd = clock.at(t0 + body.totalMs, () => finish(false));
  };
  const control: RunControl = {
    t0,
    end: () => finish(false),
    setTotal(ms) {
      body.totalMs = ms;
      if (!finished) armEnd();
    },
  };
  const body = setup(control);
  armEnd();
  const tick = () => {
    if (finished) return;
    cancelTick = clock.at(clock.now() + PROGRESS_MS, tick);
    if (!ctx.onProgress) return;
    const elapsed = clock.now() - t0;
    ctx.onProgress({ elapsedMs: elapsed, totalMs: body.totalMs, ...body.progress(elapsed) });
  };
  cancelTick = clock.at(t0 + PROGRESS_MS, tick);
  return { stop: () => finish(true), done };
}

/** At most MAX_POINTS points, evenly picked, the last one always kept. */
export function decimate(points: [number, number][]): [number, number][] {
  if (points.length <= MAX_POINTS) return points;
  const step = points.length / MAX_POINTS;
  const out: [number, number][] = [];
  for (let i = 0; i < MAX_POINTS - 1; i++) out.push(points[Math.floor(i * step)]!);
  out.push(points[points.length - 1]!);
  return out;
}

/** The final statistics of a run's raw data, through the context's analyser (inline without one). */
export async function analysed(ctx: RunContext, test: TestId, raw: RawData, actx: Omit<AnalyseContext, 'settings' | 'floor'> & Partial<Pick<AnalyseContext, 'floor'>>): Promise<Analysed> {
  const out = await (ctx.analyser ?? inlineAnalyser)(test, raw, { settings: ctx.settings, floor: actx.floor ?? ctx.floor, stoppedEarly: actx.stoppedEarly });
  if (!out) throw new Error(`Timing: ${test} cannot be analysed from ${raw.kind} data`);
  return out;
}

export const fmtMs = (v: number) => `${v.toFixed(2)} ms`;

export const isNoteOn = (d: Uint8Array) => (d[0]! & 0xf0) === 0x90 && (d[2] ?? 0) > 0;

export function byLength(length: Length, quick: number, normal: number, long: number): number {
  return length === 'quick' ? quick : length === 'long' ? long : normal;
}

/**
 * End a run's output at `t`: MIDI Stop at `t`, then nothing more. The scheduler clears the ports of what it handed
 * over early; a port that cannot clear (Chrome) still sends up to the look-ahead of pulses after Stop.
 */
export function endClock(scheduler: Scheduler | null, midiClock: MidiClock | null, t: number) {
  midiClock?.stop(t);
  scheduler?.stop(t);
}
