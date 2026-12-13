import { describe, expect, test } from 'vitest';
import { AcceleratedClock, createScheduler, pageClock, performanceClock, simSpeed, VirtualClock, type TimerClock } from '../src/index';

describe('AcceleratedClock', () => {
  test('runs `speed` times faster than its base clock, from the base time it was made at', () => {
    const base = new VirtualClock(1000);
    const clock = new AcceleratedClock(10, base);
    expect(clock.now()).toBe(1000);
    base.advance(100);
    expect(clock.now()).toBe(2000);
    base.advance(0.5);
    expect(clock.now()).toBe(2005);
  });

  test('fires a timer at the scaled time', () => {
    const base = new VirtualClock(0);
    const clock = new AcceleratedClock(50, base);
    const fired: number[] = [];
    clock.at(500, () => fired.push(clock.now())); // 10 ms of base time
    clock.at(100, () => fired.push(clock.now())); // 2 ms
    base.advanceTo(1.9);
    expect(fired).toEqual([]);
    base.advanceTo(2);
    expect(fired).toEqual([100]);
    base.advanceTo(9.9);
    expect(fired).toEqual([100]);
    base.advanceTo(10);
    expect(fired).toEqual([100, 500]);
  });

  test('a timer for a time that has passed fires on the next base tick', () => {
    const base = new VirtualClock(0);
    const clock = new AcceleratedClock(4, base);
    base.advance(10); // accelerated now 40
    let fired = false;
    clock.at(20, () => (fired = true));
    expect(fired).toBe(false);
    base.advance(0);
    expect(fired).toBe(true);
  });

  test('a base timer that fires early waits again, never runs the callback before its time', () => {
    const v = new VirtualClock(0);
    // A browser timer firing 0.05 ms early: at speed 100 that would be 5 ms early.
    const early: TimerClock = { now: () => v.now(), at: (t, fn) => v.at(t - 0.05, fn) };
    const clock = new AcceleratedClock(100, early);
    let firedAt: number | null = null;
    clock.at(1000, () => (firedAt = clock.now())); // 10 ms of base time
    v.advanceTo(9.95); // the base timer fires; accelerated now 995: waits again, at least 1 ms of base time
    expect(firedAt).toBeNull();
    v.advanceTo(10.89);
    expect(firedAt).toBeNull();
    v.advanceTo(10.9); // re-armed for 9.95 + 1, again firing 0.05 early: accelerated 1090, past 1000
    expect(firedAt).toBeCloseTo(1090, 6);
  });

  test('cancel stops a timer, also after it has waited again', () => {
    const v = new VirtualClock(0);
    const early: TimerClock = { now: () => v.now(), at: (t, fn) => v.at(t - 0.05, fn) };
    const clock = new AcceleratedClock(100, early);
    let fired = 0;
    const cancelFirst = clock.at(1000, () => fired++);
    cancelFirst();
    const cancelSecond = clock.at(1000, () => fired++);
    v.advanceTo(9.95); // re-armed
    cancelSecond();
    v.advanceTo(100);
    expect(fired).toBe(0);
  });

  test('speed must be > 0', () => {
    expect(() => new AcceleratedClock(0)).toThrow(RangeError);
    expect(() => new AcceleratedClock(-2)).toThrow(RangeError);
    expect(() => new AcceleratedClock(NaN)).toThrow(RangeError);
  });
});

describe('simSpeed and pageClock', () => {
  test('reads ?simspeed=N; absent, empty, 0 or not a number is 1', () => {
    expect(simSpeed('?simspeed=20')).toBe(20);
    expect(simSpeed('?port=x&simspeed=2.5')).toBe(2.5);
    expect(simSpeed('')).toBe(1);
    expect(simSpeed('?simspeed=')).toBe(1);
    expect(simSpeed('?simspeed=0')).toBe(1);
    expect(simSpeed('?simspeed=fast')).toBe(1);
    expect(simSpeed('?simspeed=-3')).toBe(-3);
  });

  test('the page clock is real time unless ?simspeed asks for another speed', () => {
    expect(pageClock('')).toBe(performanceClock);
    expect(pageClock('?simspeed=1')).toBe(performanceClock);
    expect(pageClock('?simspeed=abc')).toBe(performanceClock);
    const fast = pageClock('?simspeed=20');
    expect(fast).toBeInstanceOf(AcceleratedClock);
    expect((fast as AcceleratedClock).speed).toBe(20);
    expect(() => pageClock('?simspeed=-3')).toThrow(RangeError);
  });
});

describe('createScheduler', () => {
  test('on real time: the default scheduler (200 ms look-ahead, 25 ms refill)', () => {
    const s = createScheduler(performanceClock);
    expect(s.clock).toBe(performanceClock);
    expect([s.lookAheadMs, s.intervalMs]).toEqual([200, 25]);
  });

  test('on an accelerated clock: look-ahead and refill scaled by its speed', () => {
    const s = createScheduler(new AcceleratedClock(50, new VirtualClock()));
    expect([s.lookAheadMs, s.intervalMs]).toEqual([10000, 1250]);
  });

  test('on a virtual clock: unscaled, and ticks on that clock', () => {
    const clock = new VirtualClock(0);
    const s = createScheduler(clock);
    expect(s.clock).toBe(clock);
    expect([s.lookAheadMs, s.intervalMs]).toEqual([200, 25]);
    const calls: number[] = [];
    s.at(1000, (t) => calls.push(t));
    clock.advanceTo(700);
    expect(calls).toEqual([]);
    clock.advanceTo(1000); // handed over within the 200 ms look-ahead, so by 1000 at the latest
    expect(calls).toEqual([1000]);
    s.stop();
  });

  test('on an accelerated clock over a virtual base: callbacks run before their time, at scaled times', () => {
    const base = new VirtualClock(0);
    const clock = new AcceleratedClock(10, base);
    const s = createScheduler(clock);
    const calls: { t: number; at: number }[] = [];
    s.at(5000, (t) => calls.push({ t, at: clock.now() })); // 500 ms of base time
    base.advanceTo(480); // accelerated 4800: the look-ahead (2000) has reached 5000
    expect(calls).toHaveLength(1);
    expect(calls[0].t).toBe(5000);
    expect(calls[0].at).toBeLessThanOrEqual(5000);
    expect(calls[0].at).toBeGreaterThanOrEqual(3000);
    s.stop();
  });
});

/** A base clock like the browser's: a timer may fire a little early, and after a stall every overdue timer fires at once, at the stall's end. */
class StallingBase implements TimerClock {
  private t = 0;
  private timers: { t: number; fn: () => void; live: boolean }[] = [];
  now() {
    return this.t;
  }
  at(t: number, fn: () => void) {
    const timer = { t, fn, live: true };
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  }
  private take(upTo: number) {
    const due = this.timers.filter((x) => x.live && x.t <= upTo).sort((a, b) => a.t - b.t)[0];
    if (due) due.live = false;
    return due;
  }
  /** Fires the earliest timer now, at `t`, before its time. */
  fireEarly(t: number) {
    this.t = t;
    this.take(Infinity)?.fn();
  }
  /** Time jumps to `t`; then every timer due by then fires, earliest deadline first. */
  stallTo(t: number) {
    this.t = t;
    for (let due = this.take(t); due; due = this.take(t)) due.fn();
  }
}

describe('AcceleratedClock callback order', () => {
  test('after a stall, overdue callbacks run in time order, even when one was re-armed after firing early', () => {
    const base = new StallingBase();
    const clock = new AcceleratedClock(20, base);
    const order: string[] = [];
    clock.at(100, () => order.push('a')); // base 5 ms
    clock.at(105, () => order.push('b')); // base 5.25 ms
    base.fireEarly(4.9); // a's timer, 0.1 ms early: 2 simulated ms short
    base.stallTo(20);
    expect(order).toEqual(['a', 'b']);
  });

  test('callbacks registered out of order and passed in one advance run in time order', () => {
    const base = new VirtualClock(0);
    const clock = new AcceleratedClock(10, base);
    const order: number[] = [];
    for (const t of [300, 100, 250, 200, 100.5]) clock.at(t, () => order.push(t));
    base.advance(100);
    expect(order).toEqual([100, 100.5, 200, 250, 300]);
  });

  test('a callback added while others run, already due, runs in its place in time order', () => {
    const base = new StallingBase();
    const clock = new AcceleratedClock(10, base);
    const order: number[] = [];
    clock.at(100, () => {
      order.push(100);
      clock.at(150, () => order.push(150));
    });
    clock.at(200, () => order.push(200));
    base.stallTo(50);
    expect(order).toEqual([100, 150, 200]);
  });

  test('a cancelled callback never runs, and the others still do', () => {
    const base = new VirtualClock(0);
    const clock = new AcceleratedClock(10, base);
    const order: number[] = [];
    const cancel = clock.at(100, () => order.push(100));
    clock.at(200, () => order.push(200));
    cancel();
    base.advance(30);
    expect(order).toEqual([200]);
  });
});
