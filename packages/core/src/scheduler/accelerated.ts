/**
 * The page clock faster than real time (?simspeed=N), so end-to-end tests of simulated ports never wait on real
 * time. Only meaningful with simulated ports; hardware always runs on performanceClock.
 */
import { clockTicks, performanceClock, type TimerClock } from './clock';
import { TimeQueue } from './queue';
import { Scheduler } from './scheduler';

/**
 * Time sped up: now = t0 + (base.now() − t0) × speed, so a 2-minute simulated run takes 2 / speed minutes.
 * Timestamps stay on one timeline because the simulated ports and the scheduler share this clock. Timers the
 * browser fires late are fine: simulated ports deliver in time order with their scheduled timestamps.
 * `base` is real time (performanceClock); tests pass a VirtualClock.
 */
export class AcceleratedClock implements TimerClock {
  private readonly t0: number;
  private readonly queue = new TimeQueue<{ fn: () => void; cancelled: boolean }>();
  private armed: { t: number; cancel: () => void } | null = null;
  private running = false;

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
    const timer = { fn, cancelled: false };
    this.queue.push(t, timer);
    this.arm(0);
    return () => {
      timer.cancelled = true;
    };
  }

  // One base timer, for the earliest callback: timers armed one per callback fire in the browser's order after a
  // stall, and one that fired early and was armed again would run after later callbacks.
  private arm(minWait: number) {
    if (this.running) return;
    const next = this.queue.peekTime();
    if (this.armed && this.armed.t <= next) return;
    this.armed?.cancel();
    this.armed = null;
    if (next === Infinity) return;
    const wait = Math.max(minWait, (next - this.now()) / this.speed);
    this.armed = {
      t: next,
      cancel: this.base.at(this.base.now() + wait, () => {
        this.armed = null;
        this.run();
      }),
    };
  }

  /** Runs every callback that is due, in time order, including ones they add; then arms for the next. */
  private run() {
    this.running = true;
    let ran = false;
    try {
      while (this.queue.peekTime() <= this.now()) {
        const { item } = this.queue.pop()!;
        ran = true;
        if (!item.cancelled) item.fn();
      }
    } finally {
      this.running = false;
    }
    // Timers may fire a fraction of a ms early, which the speed-up turns into whole ms: wait again, at least 1 ms.
    this.arm(ran ? 0 : 1);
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
