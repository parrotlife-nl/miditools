import { describe, expect, test } from 'vitest';
import { AudioClock, type AudioTimeSource } from '../src/index';

/** A fake context whose output timestamp and state the test sets between calls. */
function fakeContext(init: { state?: AudioContextState; currentTime?: number; contextTime?: number; performanceTime?: number; noTimestamp?: boolean }) {
  const ctx = { state: init.state ?? 'running', currentTime: init.currentTime ?? 0, contextTime: init.contextTime ?? 0, performanceTime: init.performanceTime ?? 0 };
  const source: AudioTimeSource = {
    get state() {
      return ctx.state;
    },
    get currentTime() {
      return ctx.currentTime;
    },
    ...(init.noTimestamp ? {} : { getOutputTimestamp: () => ({ contextTime: ctx.contextTime, performanceTime: ctx.performanceTime }) }),
  };
  return { ctx, source };
}

describe('AudioClock', () => {
  test('maps through the output timestamp, so output latency is included', () => {
    // currentTime runs 20 ms ahead of what is heard; the mapping must not use it.
    const { source } = fakeContext({ contextTime: 10, performanceTime: 5000, currentTime: 10.02 });
    const c = new AudioClock(source, () => 5010);
    // The sample heard at performance time 5000 ms is context time 10 s; t = 5100 ms is 100 ms later.
    expect(c.toAudio(5100)).toBeCloseTo(10.1, 9);
    expect(c.toAudio(5000)).toBeCloseTo(10, 9);
  });

  test('smooths jitter by a tenth of each reading, resyncs at once on a jump past 20 ms', () => {
    const { ctx, source } = fakeContext({ contextTime: 10, performanceTime: 5000 });
    const c = new AudioClock(source, () => 0);
    expect(c.toAudio(6000)).toBeCloseTo(11, 9); // offset 5000 ms
    ctx.contextTime = 10.004; // reading 5004: 4 ms of jitter, offset 5000 + 0.4
    expect(c.toAudio(6000)).toBeCloseTo(11.0004, 9);
    ctx.contextTime = 10.0204; // reading 5020.4: 20 ms from 5000.4, still averaged: 5000.4 + 2 = 5002.4
    expect(c.toAudio(6000)).toBeCloseTo(11.0024, 9);
    ctx.contextTime = 20; // reading 15000: resumed after a pause, taken at once
    expect(c.toAudio(6000)).toBeCloseTo(21, 9);
  });

  test('re-reads the pair on every call, so drift is followed', () => {
    // The audio clock gains 1 ms on performance.now() between readings.
    const { ctx, source } = fakeContext({ contextTime: 5, performanceTime: 1000 });
    const c = new AudioClock(source, () => 0);
    expect(c.toAudio(0)).toBeCloseTo(4, 9); // offset 4000
    ctx.contextTime = 6.001;
    ctx.performanceTime = 2000; // reading 4001: offset 4000.1
    expect(c.toAudio(0)).toBeCloseTo(4.0001, 9);
    ctx.contextTime = 7.002;
    ctx.performanceTime = 3000; // reading 4002: offset 4000.1 + 0.19 = 4000.29
    expect(c.toAudio(0)).toBeCloseTo(4.00029, 9);
  });

  test('without getOutputTimestamp (Safari) it schedules from currentTime', () => {
    const { source } = fakeContext({ currentTime: 7, noTimestamp: true });
    const c = new AudioClock(source, () => 2000);
    expect(c.toAudio(2100)).toBeCloseTo(7.1, 9);
  });

  test('a suspended context schedules from currentTime', () => {
    const { source } = fakeContext({ state: 'suspended', currentTime: 3 });
    const c = new AudioClock(source, () => 1000);
    expect(c.toAudio(1050)).toBeCloseTo(3.05, 9);
  });

  test('a timestamp with performanceTime 0 (no output yet) schedules from currentTime', () => {
    const { source } = fakeContext({ currentTime: 4, contextTime: 0, performanceTime: 0 });
    const c = new AudioClock(source, () => 500);
    expect(c.toAudio(400)).toBeCloseTo(3.9, 9);
  });

  test('after a suspend the first reading is taken as is, not averaged with the old offset', () => {
    const { ctx, source } = fakeContext({ contextTime: 10, performanceTime: 5000, currentTime: 10 });
    const c = new AudioClock(source, () => 5000);
    expect(c.toAudio(5000)).toBeCloseTo(10, 9); // offset 5000
    ctx.state = 'suspended';
    c.toAudio(5000);
    ctx.state = 'running';
    ctx.contextTime = 10.01; // reading 5010: within 20 ms, but the old offset was dropped
    expect(c.toAudio(5000)).toBeCloseTo(10.01, 9);
  });
});
