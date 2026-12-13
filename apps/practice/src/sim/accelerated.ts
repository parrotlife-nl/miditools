/**
 * Running the page on a clock faster than real time (?simspeed=N), so end-to-end tests of a take never wait on
 * real time. Only meaningful with simulated ports; a local copy of Timing's, to move to core with it.
 */
import { Scheduler, clockTicks, performanceClock, type TimerClock } from '@miditools/core';

/** now = t0 + (performance.now() − t0) × speed. */
export class AcceleratedClock implements TimerClock {
  private readonly t0 = performance.now();

  constructor(readonly speed: number) {
    if (!(speed > 0)) throw new RangeError(`AcceleratedClock: speed must be > 0 (got ${speed})`);
  }

  now() {
    return this.t0 + (performance.now() - this.t0) * this.speed;
  }

  at(t: number, fn: () => void): () => void {
    let id: ReturnType<typeof setTimeout>;
    // Timers may fire a fraction of a ms early, which the speed-up turns into whole ms: wait again until `t`.
    const arm = () => {
      const wait = (t - this.now()) / this.speed;
      if (wait <= 0) fn();
      else id = setTimeout(arm, Math.max(1, wait));
    };
    id = setTimeout(arm, Math.max(0, (t - this.now()) / this.speed));
    return () => clearTimeout(id);
  }
}

/**
 * The page's one scheduler on its clock: the default worker ticks on real time; on an accelerated clock the
 * look-ahead and refill interval scale with its speed, so they stay 200 ms and 25 ms of real time.
 */
export function createScheduler(clock: TimerClock): Scheduler {
  if (clock === performanceClock) return new Scheduler();
  const k = clock instanceof AcceleratedClock ? clock.speed : 1;
  return new Scheduler({ clock, ticks: clockTicks(clock), lookAheadMs: 200 * k, intervalMs: 25 * k });
}
