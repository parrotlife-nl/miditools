/**
 * The page clock faster than real time (?simspeed=N), so end-to-end tests of simulated ports never wait on real
 * time. Only meaningful with simulated ports; hardware always runs on performanceClock.
 */
import { clockTicks, performanceClock, type TimerClock } from './clock';
import { Scheduler } from './scheduler';

/**
 * Time sped up: now = t0 + (base.now() − t0) × speed, so a 2-minute simulated run takes 2 / speed minutes.
 * Timestamps stay on one timeline because the simulated ports and the scheduler share this clock. Timers the
 * browser fires late are fine: simulated ports deliver in time order with their scheduled timestamps.
 * `base` is real time (performanceClock); tests pass a VirtualClock.
 */
export class AcceleratedClock implements TimerClock {
  private readonly t0: number;

  constructor(
    readonly speed: number,
    private readonly base: TimerClock = performanceClock,
  ) {
    if (!(speed > 0)) throw new RangeError(`AcceleratedClock: speed must be > 0 (got ${speed})`);
    this.t0 = base.now();
  }

  now() {
    return this.t0 + (this.base.now() - this.t0) * this.speed;
  }

  at(t: number, fn: () => void): () => void {
    let cancel: () => void;
    // Timers may fire a fraction of a ms early, which the speed-up turns into whole ms: wait again until `t`.
    const arm = () => {
      const wait = (t - this.now()) / this.speed;
      if (wait <= 0) fn();
      else cancel = this.base.at(this.base.now() + Math.max(1, wait), arm);
    };
    cancel = this.base.at(this.base.now() + Math.max(0, (t - this.now()) / this.speed), arm);
    return () => cancel();
  }
}

/** The ?simspeed=N of a page's query string (`location.search`); 1 when absent, empty, 0 or not a number. */
export function simSpeed(search: string): number {
  return Number(new URLSearchParams(search).get('simspeed')) || 1;
}

/**
 * The page clock for a query string: performanceClock, or an AcceleratedClock at ?simspeed=N. A negative N throws
 * the AcceleratedClock's RangeError.
 */
export function pageClock(search: string): TimerClock {
  const speed = simSpeed(search);
  return speed === 1 ? performanceClock : new AcceleratedClock(speed);
}

/**
 * A scheduler on a clock, made once per page (and per test): on performanceClock the default worker ticks;
 * otherwise ticks on the clock itself (virtual in tests, accelerated for simulated ports). On an accelerated clock
 * the look-ahead and refill interval scale with its speed, so they stay 200 ms and 25 ms of real time: a browser
 * timer that fires a few ms late is then still well inside the look-ahead.
 */
export function createScheduler(clock: TimerClock): Scheduler {
  if (clock === performanceClock) return new Scheduler();
  const k = clock instanceof AcceleratedClock ? clock.speed : 1;
  return new Scheduler({ clock, ticks: clockTicks(clock), lookAheadMs: 200 * k, intervalMs: 25 * k });
}
