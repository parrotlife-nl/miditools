import { describe, expect, test } from 'vitest';
import { plannedDuration, RUNNERS } from '../src/runners';
import { AcceleratedClock, createClockSource, createScheduler, createFollower, createLoopback, MidiHub, seededRandom, VirtualClock, type TimerClock } from '@miditools/core';
import { createDriftPair } from '../src/sim/driftpair';
import { createSimulatedRig, isSimulated, SIMULATED_PORT_NAMES } from '../src/sim/rig';
import type { ClockStabilityResult, DriftResult, FollowResult, RoundTripResult, SelfTestResult } from '../src/types';
import { FINE_FLOOR, runVirtual } from './helpers';
import { inlineAnalyser, type Analyser } from '../src/analysis/analyser';

describe('runners on a VirtualClock', () => {
  test('the final statistics come from the context’s analyser, announced once', async () => {
    const clock = new VirtualClock();
    const input = createClockSource({ clock, bpm: 120, autoStartMs: 50 });
    const calls: string[] = [];
    const analyser: Analyser = async (test, raw, actx) => {
      calls.push(`${test}:${raw.kind}:${actx.stoppedEarly}`);
      return inlineAnalyser(test, raw, actx);
    };
    let analysing = 0;
    const { outcome } = await runVirtual(
      clock,
      RUNNERS['clock-stability'],
      { settings: { length: 'quick', bpm: 120 }, input, floor: FINE_FLOOR, analyser, onAnalysing: () => analysing++ },
      { stopAfterMs: 5_000 },
    );
    expect(calls).toEqual(['clock-stability:clock:true']);
    expect(analysing).toBe(1);
    expect(outcome.judgement?.verdict).toBe('short');
  });

  test('clock stability stopped early is short and keeps what it collected', async () => {
    const clock = new VirtualClock();
    const input = createClockSource({ clock, bpm: 120, autoStartMs: 50 });
    const { outcome, progress } = await runVirtual(clock, RUNNERS['clock-stability'], { settings: { length: 'default', bpm: 120 }, input, floor: FINE_FLOOR }, { stopAfterMs: 30_000 });
    expect(outcome.stoppedEarly).toBe(true);
    expect(outcome.judgement?.verdict).toBe('short');
    expect(outcome.judgement?.stoppedEarly).toBe(true);
    expect((outcome.result as ClockStabilityResult).pulses).toBeGreaterThan(1400);
    expect(outcome.durationMs).toBeCloseTo(30_000, -3);
    // About four progress reports per second of run time.
    expect(progress.length).toBeGreaterThanOrEqual(115);
    expect(progress.at(-1)!.numbers.map((n) => n[0])).toContain('Phase jitter P99');
  });

  test('no clock: the designed state shows after 2 s', async () => {
    const clock = new VirtualClock();
    const silent = createLoopback({ clock }).input;
    const { outcome, progress } = await runVirtual(clock, RUNNERS['clock-stability'], { settings: { length: 'quick' }, input: silent, floor: FINE_FLOOR }, { stopAfterMs: 5000 });
    expect(progress.find((p) => p.elapsedMs < 2000)?.state).toBeUndefined();
    expect(progress.at(-1)!.state).toBe('no-clock');
    expect(outcome.judgement?.verdict).toBe('short');
  });

  test('round trip with nothing connected: loopback-not-connected', async () => {
    const clock = new VirtualClock();
    const a = createLoopback({ clock });
    const b = createLoopback({ clock });
    const { progress, outcome } = await runVirtual(clock, RUNNERS['round-trip'], { settings: { length: 'quick' }, input: a.input, output: b.output, floor: FINE_FLOOR }, { stopAfterMs: 3000 });
    expect(progress.at(-1)!.state).toBe('loopback-not-connected');
    expect(outcome.judgement?.advice).toMatch(/loopback/);
  });

  test('own clock through a loopback', async () => {
    const clock = new VirtualClock();
    const l = createLoopback({ clock, delay: { kind: 'normal', mean: 2, sd: 0.1 } });
    const { outcome } = await runVirtual(clock, RUNNERS['own-clock'], { settings: { length: 'quick', bpm: 120 }, input: l.input, output: l.output, floor: FINE_FLOOR });
    const r = outcome.result as ClockStabilityResult;
    expect(r.test).toBe('own-clock');
    expect(r.pulses).toBeGreaterThan(2870);
    expect(r.tempoAccuracy!.ppm).toBeCloseTo(0, 0);
    expect(outcome.judgement?.verdict).toBe('tight');
  });

  test('self-test with a loopback: input floor, output jitter and own clock', async () => {
    const clock = new VirtualClock();
    const l = createLoopback({ clock, delay: { kind: 'normal', mean: 2, sd: 0.1 } });
    const { outcome } = await runVirtual(clock, RUNNERS['self-test'], { settings: { length: 'default' }, input: l.input, output: l.output, floor: FINE_FLOOR });
    const r = outcome.result as SelfTestResult;
    expect(r.input.method).toBe('performance-now+midi-input');
    expect(r.input.eventSamples).toBe(64);
    expect(r.output!.method).toBe('loopback');
    expect(r.output!.p99Ms).toBeGreaterThan(0.15);
    expect(r.output!.p99Ms).toBeLessThan(0.4);
    expect(r.ownClock!.pulses).toBeGreaterThan(1400);
  });

  test('self-test after a stall during the burst still runs its own clock for the full 30 s', async () => {
    // A page frozen from 0.5 s to 60 s (an accelerated clock behind a stalled tab): every callback due then runs at
    // 60 s, still in time order. The burst is back by then, but the run's planned end (~33 s) is already past.
    const virtual = new VirtualClock();
    const STALL_FROM = 500;
    const STALL_TO = 60_000;
    const stalled: TimerClock = {
      now: () => virtual.now(),
      at: (t, fn) => virtual.at(t >= STALL_FROM && t < STALL_TO ? STALL_TO + t / 1e6 : t, fn),
    };
    const l = createLoopback({ clock: stalled, delay: { kind: 'normal', mean: 2, sd: 0.1 } });
    const handle = RUNNERS['self-test']({ clock: stalled, scheduler: createScheduler(stalled), settings: { length: 'default' }, input: l.input, output: l.output, floor: FINE_FLOOR });
    let done = false;
    void handle.done.then(() => (done = true));
    while (!done && virtual.now() < 200_000) {
      virtual.advance(500);
      await Promise.resolve();
      await Promise.resolve();
    }
    const r = (await handle.done).result as SelfTestResult;
    expect(r.input.eventSamples).toBe(64);
    expect(r.output?.method).toBe('loopback');
    // 30 s of pulses at 120 BPM is 1440.
    expect(r.ownClock!.pulses).toBeGreaterThan(1400);
  });

  test('self-test without a loopback ends after the burst window', async () => {
    const clock = new VirtualClock();
    const input = createClockSource({ clock, bpm: 120, autoStartMs: 50 });
    const { outcome } = await runVirtual(clock, RUNNERS['self-test'], { settings: { length: 'default' }, input, floor: FINE_FLOOR });
    const r = outcome.result as SelfTestResult;
    expect(outcome.durationMs).toBeLessThan(3000);
    expect(r.output).toBeUndefined();
    expect(r.input.eventSamples).toBeGreaterThan(50);
  });

  test('clock follow with a tempo step: the lagging follower settles after a couple of beats', async () => {
    const clock = new VirtualClock();
    const f = createFollower({ clock, offset: { kind: 'normal', mean: 4, sd: 0.2 }, tempoLagBeats: 2 });
    const { outcome } = await runVirtual(clock, RUNNERS['clock-follow'], { settings: { length: 'quick', bpm: 120, tempoStep: true }, input: f.input, output: f.output, floor: FINE_FLOOR });
    const r = outcome.result as FollowResult;
    expect(r.tempoChangeBeats).not.toBeNull();
    expect(r.tempoChangeBeats!).toBeGreaterThanOrEqual(1);
    expect(r.tempoChangeBeats!).toBeLessThanOrEqual(4);
    expect(r.offset).toBeCloseTo(4, 1);
  });

  test('drift with Timing as clock, B on channel 2 of a merged port', async () => {
    const clock = new VirtualClock();
    const pair = createDriftPair({ clock, mode: 'timing', a: { offset: 1 }, b: { offset: 3 } });
    const { outcome } = await runVirtual(clock, RUNNERS.drift, { settings: { length: 'quick', driftClock: 'timing', driftSplit: 'channels' }, input: pair.merged, output: pair.output, floor: FINE_FLOOR }, { stepMs: 2000 });
    const r = outcome.result as DriftResult;
    expect(r.beats).toBeGreaterThan(350);
    expect(r.meanOffset).toBeCloseTo(2, 6);
    expect(r.trendMsPerMinute).toBeCloseTo(0, 6);
    expect(outcome.judgement?.verdict).toBe('tight');
  });

  test('drift with device A as master', async () => {
    const clock = new VirtualClock();
    const pair = createDriftPair({ clock, mode: 'device-a', a: { offset: 0, tempoErrorPpm: 300 }, b: { offset: 4 } });
    const { outcome } = await runVirtual(clock, RUNNERS.drift, { settings: { length: 'quick', driftClock: 'device-a', driftSplit: 'ports' }, input: pair.inputA, inputB: pair.inputB, floor: FINE_FLOOR }, { stepMs: 2000 });
    const r = outcome.result as DriftResult;
    expect(r.meanOffset).toBeCloseTo(4, 6);
    expect(outcome.judgement?.verdict).toBe('acceptable');
    expect(outcome.judgement?.advice).toMatch(/B plays 4 ms behind A/);
  });

  test('planned durations', () => {
    expect(plannedDuration('clock-stability', { length: 'quick' })).toBe(60_000);
    expect(plannedDuration('clock-stability', { length: 'long' })).toBe(600_000);
    expect(plannedDuration('drift', { length: 'long' })).toBeGreaterThanOrEqual(1_800_000);
    expect(plannedDuration('round-trip', { length: 'default' })).toBeGreaterThan(500 * 40);
  });
});

describe('sim', () => {
  test('scheduler: onSent gives the scheduled time of every pulse, and a tempo step changes the spacing', () => {
    const clock = new VirtualClock();
    const received: [number, number][] = [];
    const l = createLoopback({ clock });
    l.input.addListener((m) => received.push([m.timeStamp, m.data[0]!]));
    const s = createScheduler(clock);
    const pulses: number[] = [];
    s.onSent((e) => e.data?.[0] === 0xf8 && pulses.push(e.t));
    const c = s.midiClock(l.output, { bpm: 120 });
    c.start(100);
    c.setTempo(125, 1100);
    clock.advanceTo(2000);
    // Pulses up to the look-ahead are already in the port: Stop, then the scheduler clears them, as the runners do.
    c.stop(2000);
    s.stop(2000);
    clock.advanceTo(2500);
    expect(received[0]).toEqual([100, 0xfa]);
    expect(pulses[1]! - pulses[0]!).toBeCloseTo(60000 / (120 * 24), 9);
    expect(pulses.at(-1)! - pulses.at(-2)!).toBeCloseTo(60000 / (125 * 24), 9);
    expect(received.filter((r) => r[1] === 0xf8).map((r) => r[0])).toEqual(pulses.filter((t) => t <= 2000));
    expect(received.at(-1)).toEqual([2000, 0xfc]);
  });

  /** An own-clock run where every timer callback runs up to 150 ms late (an accelerated clock behind throttled browser timers). */
  async function lateOwnClock() {
    const virtual = new VirtualClock();
    const rng = seededRandom(9);
    const laggy: TimerClock = { now: () => virtual.now(), at: (t, fn) => virtual.at(t + 150 * rng.next(), fn) };
    const l = createLoopback({ clock: laggy, delay: { kind: 'normal', mean: 2, sd: 0.1 } });
    const handle = RUNNERS['own-clock']({ clock: laggy, scheduler: createScheduler(laggy), settings: { length: 'quick', bpm: 120 }, input: l.input, output: l.output, floor: FINE_FLOOR });
    let done = false;
    void handle.done.then(() => (done = true));
    while (!done) {
      virtual.advance(500);
      await Promise.resolve();
      await Promise.resolve();
    }
    return (await handle.done).result as ClockStabilityResult;
  }

  test('timers that fire late never leak into simulated timing', async () => {
    // As the UI runs simulated ports on an accelerated clock behind throttled browser timers.
    const r = await lateOwnClock();
    expect(r).toMatchObject({ dropped: 0, extra: 0 });
    expect(r.phaseJitter.p99).toBeLessThan(0.4);
  });

  test('accelerated clock runs faster than real time', async () => {
    const clock = new AcceleratedClock(50);
    const t0 = clock.now();
    await new Promise<void>((resolve) => clock.at(t0 + 500, resolve));
    expect(clock.now() - t0).toBeGreaterThanOrEqual(499);
  });

  test('one scheduler serves run after run, and each run leaves it clean (Core spec §4.2)', async () => {
    const clock = new VirtualClock();
    const scheduler = createScheduler(clock);
    // Count the onSent listeners the runs leave behind on the page-lifetime scheduler.
    let listening = 0;
    const onSent = scheduler.onSent.bind(scheduler);
    scheduler.onSent = (fn) => {
      listening++;
      const off = onSent(fn);
      return () => {
        listening--;
        off();
      };
    };
    const f = createFollower({ clock, offset: 3 });
    const follow = { scheduler, settings: { length: 'quick' as const, bpm: 120 }, input: f.input, output: f.output, floor: FINE_FLOOR };
    const l = createLoopback({ clock, delay: 2 });
    const roundTrip = { scheduler, settings: { length: 'quick' as const }, input: l.input, output: l.output, floor: FINE_FLOOR };
    const first = (await runVirtual(clock, RUNNERS['clock-follow'], follow)).outcome.result as FollowResult;
    expect(listening).toBe(0);
    for (let i = 0; i < 2; i++) {
      const r = (await runVirtual(clock, RUNNERS['round-trip'], roundTrip)).outcome.result as RoundTripResult;
      expect(r.lost).toBe(0);
      expect(r.median).toBeCloseTo(2, 1);
      expect(listening).toBe(0);
    }
    const again = (await runVirtual(clock, RUNNERS['clock-follow'], follow)).outcome.result as FollowResult;
    expect(listening).toBe(0);
    expect(again.notes).toBe(first.notes);
    expect(again.offset).toBeCloseTo(first.offset, 1);
  });

  test('rig: a round trip on an AcceleratedClock, as the UI runs it', async () => {
    const clock = new AcceleratedClock(10);
    const rig = createSimulatedRig(clock);
    const port = SIMULATED_PORT_NAMES.loopback;
    const outcome = await RUNNERS['round-trip']({
      clock,
      scheduler: createScheduler(clock),
      settings: { length: 'quick' },
      input: rig.inputs.find((p) => p.name === port),
      output: rig.outputs.find((p) => p.name === port),
      floor: FINE_FLOOR,
    }).done;
    const r = outcome.result as RoundTripResult;
    expect(r.lost).toBe(0);
    expect(r.median).toBeGreaterThan(2.5);
    expect(r.median).toBeLessThan(3.5);
  });

  test('rig: named ports, all simulated, configured per run', () => {
    const clock = new VirtualClock();
    const rig = createSimulatedRig(clock);
    const names = rig.inputs.map((p) => p.name);
    for (const n of [SIMULATED_PORT_NAMES.clock, SIMULATED_PORT_NAMES.loopback, SIMULATED_PORT_NAMES.follower, SIMULATED_PORT_NAMES.driftA, SIMULATED_PORT_NAMES.driftB, SIMULATED_PORT_NAMES.coarse]) {
      expect(names).toContain(n);
    }
    expect(rig.outputs.map((p) => p.name)).toContain(SIMULATED_PORT_NAMES.loopback);
    expect([...rig.inputs, ...rig.outputs].every(isSimulated)).toBe(true);
    expect(new Set(rig.inputs.map((p) => p.id)).size).toBe(rig.inputs.length);
    // One hub lists them, as in the app.
    const hub = new MidiHub();
    for (const p of [...rig.inputs, ...rig.outputs]) hub.add(p);
    expect(hub.inputs().map((p) => p.name)).toEqual(names);
    rig.configure({ length: 'default', noteEvery: 'beat', driftClock: 'free-run' });
  });

  test('rig: every test runs on its ports', async () => {
    const clock = new VirtualClock();
    const rig = createSimulatedRig(clock);
    const inp = (n: string) => rig.inputs.find((p) => p.name === n)!;
    const out = (n: string) => rig.outputs.find((p) => p.name === n)!;
    const settings = { length: 'quick' as const, bpm: 120 };
    const clockRun = await runVirtual(clock, RUNNERS['clock-stability'], { settings, input: inp(SIMULATED_PORT_NAMES.clock), floor: FINE_FLOOR });
    expect(clockRun.outcome.judgement?.verdict).toBe('tight');
    const rt = await runVirtual(clock, RUNNERS['round-trip'], { settings: { ...settings, loadPerSecond: 500 }, input: inp(SIMULATED_PORT_NAMES.loopback), output: out(SIMULATED_PORT_NAMES.loopback), floor: FINE_FLOOR });
    expect(rt.outcome.judgement?.verdict).toBe('acceptable');
    rig.configure({ ...settings, noteEvery: 'beat' });
    const fol = await runVirtual(clock, RUNNERS['clock-follow'], { settings: { ...settings, noteEvery: 'beat' }, input: inp(SIMULATED_PORT_NAMES.follower), output: out(SIMULATED_PORT_NAMES.follower), floor: FINE_FLOOR });
    expect((fol.outcome.result as FollowResult).notes).toBeGreaterThan(110);
    expect((fol.outcome.result as FollowResult).offset).toBeCloseTo(6, 0);
    rig.configure({ ...settings, driftClock: 'free-run' });
    const dr = await runVirtual(clock, RUNNERS.drift, { settings: { ...settings, driftClock: 'free-run', driftSplit: 'ports' }, input: inp(SIMULATED_PORT_NAMES.driftA), inputB: inp(SIMULATED_PORT_NAMES.driftB), floor: FINE_FLOOR }, { stepMs: 2000 });
    expect((dr.outcome.result as DriftResult).trendMsPerMinute).toBeCloseTo(3, 0);
  });
});
