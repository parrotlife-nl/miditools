/** Running a runner on a VirtualClock: virtual time is advanced in steps until the run is done. */
import type { Progress, RunContext, Runner, RunOutcome } from '../src/runners/api';
import { createScheduler } from '@miditools/core';
import type { VirtualClock } from '@miditools/core';

export interface VirtualRunOptions {
  /** Virtual ms per step. Default 500. */
  stepMs?: number;
  /** Call stop() once this much virtual time has passed. */
  stopAfterMs?: number;
  /** Give up after this much virtual time. Default 2 hours. */
  maxMs?: number;
}

export async function runVirtual(
  clock: VirtualClock,
  runner: Runner,
  ctx: Omit<RunContext, 'clock' | 'onProgress' | 'scheduler'> & { scheduler?: RunContext['scheduler'] },
  options: VirtualRunOptions = {},
): Promise<{ outcome: RunOutcome; progress: Progress[] }> {
  const progress: Progress[] = [];
  const handle = runner({ ...ctx, clock, scheduler: ctx.scheduler ?? createScheduler(clock), onProgress: (p) => progress.push(p) });
  let done = false;
  handle.done.then(
    () => (done = true),
    () => (done = true),
  );
  const start = clock.now();
  const step = options.stepMs ?? 500;
  const max = options.maxMs ?? 7_200_000;
  let stopped = false;
  while (!done) {
    if (clock.now() - start > max) throw new Error('runVirtual: the run did not end');
    clock.advance(step);
    if (!stopped && options.stopAfterMs !== undefined && clock.now() - start >= options.stopAfterMs) {
      stopped = true;
      handle.stop();
    }
    // Let the done handler run.
    await Promise.resolve();
    await Promise.resolve();
  }
  return { outcome: await handle.done, progress };
}

/** A precision floor fine enough never to matter. */
export const FINE_FLOOR = { inputMs: 0.001, outputMs: 0.001 };
