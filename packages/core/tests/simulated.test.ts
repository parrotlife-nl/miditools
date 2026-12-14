import { describe, expect, test } from 'vitest';
import {
  clockJitter,
  createClockSource,
  createFollower,
  createLoopback,
  createSysexDevice,
  SIMULATED_DEVICE_ID,
  DemoSequencer,
  formatBytes,
  IDENTITY_REQUEST,
  intervalJitter,
  median,
  MidiHub,
  parseBytes,
  sampler,
  Scheduler,
  seededRandom,
  standardDeviation,
  tempoAccuracy,
  VirtualClock,
  type MidiInputPort,
  type MidiMessage,
} from '../src/index';

function collect(port: MidiInputPort) {
  const got: MidiMessage[] = [];
  port.addListener((m) => got.push(m));
  return got;
}

describe('seeded randomness', () => {
  test('the same seed gives the same draws', () => {
    const a = sampler({ kind: 'normal', mean: 0, sd: 1 }, seededRandom(42));
    const b = sampler({ kind: 'normal', mean: 0, sd: 1 }, seededRandom(42));
    const xs = Array.from({ length: 5 }, a);
    expect(Array.from({ length: 5 }, b)).toEqual(xs);
    expect(Array.from({ length: 5 }, sampler({ kind: 'normal', mean: 0, sd: 1 }, seededRandom(43)))).not.toEqual(xs);
  });

  test('distributions have their configured shape', () => {
    const rng = seededRandom(7);
    const n = 20000;
    const normal = Array.from({ length: n }, sampler({ kind: 'normal', mean: 5, sd: 0.5 }, rng));
    expect(median(normal)).toBeCloseTo(5, 1);
    expect(standardDeviation(normal)).toBeCloseTo(0.5, 1);
    const uniform = Array.from({ length: n }, sampler({ kind: 'uniform', min: 2, max: 4 }, rng));
    expect(Math.min(...uniform)).toBeGreaterThanOrEqual(2);
    expect(Math.max(...uniform)).toBeLessThan(4);
    expect(median(uniform)).toBeCloseTo(3, 1);
    expect(Array.from({ length: 5 }, sampler({ kind: 'list', values: [1, 2] }, rng))).toEqual([1, 2, 1, 2, 1]);
    const tail = Array.from({ length: n }, sampler({ kind: 'mixture', parts: [{ weight: 0.9, dist: 7 }, { weight: 0.1, dist: 20 }] }, rng));
    expect(tail.filter((x) => x === 20).length / n).toBeCloseTo(0.1, 1);
  });
});

describe('bytes', () => {
  test('hex text round-trips', () => {
    expect(Array.from(parseBytes('F0 7E 7F 06 01 F7'))).toEqual(IDENTITY_REQUEST);
    expect(Array.from(parseBytes('0xf0,0x7e'))).toEqual([0xf0, 0x7e]);
    expect(formatBytes(IDENTITY_REQUEST)).toBe('F0 7E 7F 06 01 F7');
    expect(() => parseBytes('F0 7')).toThrow();
  });
});

describe('loopback', () => {
  test('normal(5, 0.5) delay and 5 % loss over 2,000 messages', () => {
    const clock = new VirtualClock();
    const lb = createLoopback({ clock, delay: { kind: 'normal', mean: 5, sd: 0.5 }, loss: 0.05, seed: 3 });
    const got = collect(lb.input);
    const sentAt = new Map<number, number>();
    for (let i = 0; i < 2000; i++) {
      const t = 100 + i * 20;
      sentAt.set(i, t);
      lb.output.send([0x9f, i & 0x7f, (i >> 7) + 1], t); // the message says which one it is
    }
    clock.advanceTo(100 + 2000 * 20 + 100);
    expect(lb.sent).toBe(2000);
    expect(got.length + lb.lost).toBe(2000);
    expect(lb.lost / 2000).toBeGreaterThan(0.035);
    expect(lb.lost / 2000).toBeLessThan(0.065);
    const delays = got.map((m) => m.timeStamp - sentAt.get(m.data[1] | ((m.data[2] - 1) << 7))!);
    expect(median(delays)).toBeCloseTo(5, 1);
    expect(standardDeviation(delays)).toBeGreaterThan(0.45);
    expect(standardDeviation(delays)).toBeLessThan(0.55);
  });

  test('switching loss on keeps the delays of the messages that arrive', () => {
    const run = (loss: number) => {
      const clock = new VirtualClock();
      const lb = createLoopback({ clock, delay: { kind: 'normal', mean: 5, sd: 2 }, loss, seed: 3 });
      const got = collect(lb.input);
      for (let i = 0; i < 200; i++) lb.output.send([0x9f, i, 1], 100 + i * 50);
      clock.advanceTo(100 + 200 * 50 + 100);
      return new Map(got.map((m) => [m.data[1], m.timeStamp]));
    };
    const all = run(0);
    const some = run(0.2);
    expect(some.size).toBeLessThan(200);
    for (const [i, t] of some) expect(t).toBe(all.get(i));
  });

  test('respects send timestamps, never reorders, and clear() drops what has not left', () => {
    const clock = new VirtualClock();
    const lb = createLoopback({ clock, delay: { kind: 'list', values: [10, 1] } });
    const got = collect(lb.input);
    lb.output.send([1], 50);
    lb.output.send([2], 51); // would arrive at 52, before message 1 at 60
    lb.output.send([3], 500);
    clock.advanceTo(100);
    lb.output.clear();
    clock.advanceTo(1000);
    expect(got.map((m) => [m.data[0], m.timeStamp])).toEqual([
      [1, 60],
      [2, 60],
    ]);
  });
});

describe('clock source', () => {
  test('jitter, tempo error and dropped pulses as configured', () => {
    const clock = new VirtualClock();
    const src = createClockSource({ clock, bpm: 120, seed: 11, tempoErrorPpm: 2000, jitter: { kind: 'normal', mean: 0, sd: 0.5 }, drop: { pulses: [100, 1000] } });
    const got = collect(src);
    src.start(10);
    clock.advanceTo(10 + 2002 * (500 / 24) * 1.002);
    src.stop();
    clock.advance(1);
    expect(got[0].data[0]).toBe(0xfa);
    expect(got[got.length - 1].data[0]).toBe(0xfc);
    const times = got.filter((m) => m.data[0] === 0xf8).map((m) => m.timeStamp);
    expect(src.dropped).toEqual([100, 1000]);
    // Keep dropped pulses out, but at their true positions (what Timing does after detecting them).
    const numbers = src.idealTimes.map((_, k) => k).filter((k) => !src.dropped.includes(k)).slice(0, times.length);
    const cj = clockJitter(times, numbers);
    expect(standardDeviation(cj.residuals)).toBeGreaterThan(0.45);
    expect(standardDeviation(cj.residuals)).toBeLessThan(0.55);
    expect(cj.p99).toBeGreaterThan(1.1);
    expect(cj.p99).toBeLessThan(1.5);
    expect(tempoAccuracy(times, 120, numbers).ppm).toBeGreaterThan(1900);
    expect(tempoAccuracy(times, 120, numbers).ppm).toBeLessThan(2100);
    // The two gaps show up as intervals of about two pulses.
    const iv = intervalJitter(times);
    const gaps = times.slice(1).filter((t, i) => t - times[i] > 1.5 * iv.medianInterval);
    expect(gaps).toHaveLength(2);
  });

  test('drift: the tempo error grows by the configured ppm per minute', () => {
    const clock = new VirtualClock();
    const src = createClockSource({ clock, bpm: 120, driftPpmPerMinute: 600 });
    const got = collect(src);
    src.start(0);
    clock.advanceTo(3 * 60000);
    const times = got.filter((m) => m.data[0] === 0xf8).map((m) => m.timeStamp);
    const minute = (m: number) => times.filter((t) => t >= m * 60000 && t < (m + 1) * 60000);
    const ppm0 = tempoAccuracy(minute(0), 120).ppm;
    const ppm2 = tempoAccuracy(minute(2), 120).ppm;
    expect(ppm0).toBeCloseTo(300, -1); // average over the first minute
    expect(ppm2 - ppm0).toBeCloseTo(1200, -1);
  });

  test('a drop probability drops about that share', () => {
    const clock = new VirtualClock();
    const src = createClockSource({ clock, bpm: 120, seed: 5, drop: { probability: 0.01 } });
    collect(src);
    src.start(0);
    clock.advanceTo(5000 * (500 / 24));
    expect(src.dropped.length).toBeGreaterThan(30);
    expect(src.dropped.length).toBeLessThan(75);
  });
});

describe('SysEx device', () => {
  test('answers an Identity Request after the reply delay', () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, deviceId: 0x10, replyDelay: 8, identity: { manufacturer: [0x00, 0x20, 0x32], family: 0x1234, model: 2, version: [1, 2, 3, 4] } });
    const got = collect(dev.input);
    dev.output.send(IDENTITY_REQUEST, 100);
    clock.advanceTo(200);
    expect(got).toHaveLength(1);
    expect(got[0].timeStamp).toBe(108);
    expect(formatBytes(got[0].data)).toBe('F0 7E 10 06 02 00 20 32 34 24 02 00 01 02 03 04 F7');
    expect(dev.requests).toHaveLength(1);
  });

  test('without deviceId it answers on SIMULATED_DEVICE_ID, 0x10, and ignores a request for another id', () => {
    expect(SIMULATED_DEVICE_ID).toBe(0x10);
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, replyDelay: 0, identity: { manufacturer: [0x41], family: 1, model: 2, version: [0, 0, 0, 0] } });
    const got = collect(dev.input);
    dev.output.send([0xf0, 0x7e, 0x11, 0x06, 0x01, 0xf7], 0);
    dev.output.send([0xf0, 0x7e, 0x10, 0x06, 0x01, 0xf7], 10);
    clock.advanceTo(100);
    expect(got.map((m) => formatBytes(m.data))).toEqual(['F0 7E 10 06 02 41 01 00 02 00 00 00 00 00 F7']);
  });

  test('answers from a fixture table with wildcards and multi-message replies; ignores the rest', () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({
      clock,
      sysex: true,
      writable: false,
      replyDelay: { kind: 'uniform', min: 2, max: 3 },
      gapMs: 50,
      rules: [{ match: 'F0 41 ?? 11 F7', reply: ['F0 41 10 12 01 F7', 'F0 41 10 12 02 F7'] }],
    });
    const got = collect(dev.input);
    dev.output.send([0xf0, 0x41, 0x05, 0x11, 0xf7]);
    dev.output.send([0xf0, 0x42, 0x05, 0x11, 0xf7]);
    clock.advanceTo(1000);
    expect(got.map((m) => formatBytes(m.data))).toEqual(['F0 41 10 12 01 F7', 'F0 41 10 12 02 F7']);
    expect(got[1].timeStamp - got[0].timeStamp).toBe(50);
    expect(got[0].timeStamp).toBeGreaterThanOrEqual(2);
    expect(got[0].timeStamp).toBeLessThan(3);
  });
});

describe('SysEx permission', () => {
  test('a simulated port refuses SysEx unless it was requested, like Web MIDI', () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, writable: false });
    const refused = (fn: () => void) => {
      try {
        fn();
      } catch (e) {
        return (e as DOMException).name;
      }
      return 'sent';
    };
    expect(refused(() => dev.output.send(IDENTITY_REQUEST))).toBe('InvalidAccessError');
    expect(refused(() => dev.input.emitAt(0, [0xf0, 0x7e, 0x10, 0x06, 0x02, 0xf7]))).toBe('InvalidAccessError');
    // Other messages pass as always.
    expect(refused(() => dev.output.send([0x90, 60, 100]))).toBe('sent');
    expect(dev.requests).toHaveLength(1);
  });

  test("MidiHub.add gives a simulated port the hub's SysEx permission", () => {
    const clock = new VirtualClock();
    const asked = new MidiHub({ sysex: true });
    const dev = createSysexDevice({ clock, writable: false });
    asked.add(dev.output);
    asked.add(dev.input);
    const got = collect(dev.input);
    dev.output.send(IDENTITY_REQUEST);
    clock.advance(100);
    expect(got).toHaveLength(1);
    const plain = new MidiHub();
    const granted = createSysexDevice({ clock, sysex: true, writable: false });
    plain.add(granted.output);
    expect(() => granted.output.send(IDENTITY_REQUEST)).toThrow(/SysEx was not requested/);
  });
});

describe('follower', () => {
  test('plays a note every sixteenth while running, offset as configured', () => {
    const clock = new VirtualClock();
    const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
    const f = createFollower({ clock, offset: { kind: 'normal', mean: 6, sd: 1 }, seed: 9 });
    const got = collect(f.input);
    const pulses: number[] = [];
    scheduler.onSent((e) => e.data?.[0] === 0xf8 && pulses.push(e.t));
    const clk = scheduler.midiClock(f.output, { bpm: 125, runWhileStopped: true });
    clk.run(0);
    clk.start(1000);
    clk.stop(1000 + 480 * 300); // 300 beats
    clock.advanceTo(1000 + 480 * 301);
    const ons = got.filter((m) => m.data[0] === 0x99).map((m) => m.timeStamp);
    expect(ons).toHaveLength(1200);
    const grid = pulses.filter((t) => t >= 1000 - 1e-9).filter((_, i) => i % 6 === 0);
    const offsets = ons.map((t, i) => t - grid[i]);
    expect(median(offsets)).toBeCloseTo(6, 0);
    expect(standardDeviation(offsets)).toBeGreaterThan(0.9);
    expect(standardDeviation(offsets)).toBeLessThan(1.1);
  });
});

describe('demo sequencer', () => {
  test('a simulated input: Start, clock at its tempo and the 4-bar pattern; Stop sends note-offs and 0xFC', () => {
    const clock = new VirtualClock(1000);
    const demo = new DemoSequencer({ clock });
    expect(demo).toMatchObject({ id: 'demo', name: 'Demo sequencer (simulated)', kind: 'simulated', direction: 'input' });
    demo.start(); // no listener: nothing happens, like hardware without a cable
    expect(demo.running).toBe(false);
    const got = collect(demo);
    demo.bpm = 120;
    demo.start();
    const loopMs = 16 * 500; // 4 bars of 4/4 at 120
    clock.advance(100 + 2 * loopMs + 300);
    expect(got[0]).toMatchObject({ timeStamp: 1098 });
    expect(got[0].data[0]).toBe(0xfa);
    const pulses = got.filter((m) => m.data[0] === 0xf8).map((m) => m.timeStamp);
    pulses.forEach((t, i) => expect(t).toBeCloseTo(1100 + (i * 500) / 24, 6));
    const ons = got.filter((m) => (m.data[0] & 0xf0) === 0x90);
    const perLoop = ons.filter((m) => m.timeStamp < 1100 + loopMs).length;
    expect(ons.filter((m) => m.timeStamp >= 1100 + loopMs && m.timeStamp < 1100 + 2 * loopMs)).toHaveLength(perLoop);
    expect(new Set(ons.map((m) => m.data[0] & 15))).toEqual(new Set([0, 1, 2, 9]));
    // Timestamps never go backwards, and a pulse comes before a note at the same time.
    for (let i = 1; i < got.length; i++) expect(got[i].timeStamp).toBeGreaterThanOrEqual(got[i - 1].timeStamp);
    const firstNote = got.findIndex((m) => (m.data[0] & 0xf0) === 0x90);
    expect(got[firstNote - 1].data[0]).toBe(0xf8);
    const n = got.length;
    demo.stop();
    const tail = got.slice(n);
    expect(tail[tail.length - 1].data[0]).toBe(0xfc);
    expect(tail.slice(0, -1).every((m) => (m.data[0] & 0xf0) === 0x80)).toBe(true);
    clock.advance(5000);
    expect(got.length).toBe(n + tail.length);
  });
});

describe('MidiHub', () => {
  test('merges simulated ports into one list and reports changes', () => {
    const hub = new MidiHub();
    expect(hub.status).toBe('unsupported'); // no Web MIDI in Node
    const events: string[] = [];
    hub.onStateChange((p) => events.push(`${p.direction}:${p.id}`));
    const clock = new VirtualClock();
    const demo = new DemoSequencer({ clock });
    const lb = createLoopback({ clock, id: 'lb' });
    hub.add(demo);
    hub.add(lb.input);
    hub.add(lb.output);
    expect(hub.inputs().map((p) => p.id)).toEqual(['demo', 'lb-in']);
    expect(hub.outputs().map((p) => p.id)).toEqual(['lb-out']);
    expect(hub.input('lb-in')).toBe(lb.input);
    expect(hub.output('nope')).toBeNull();
    hub.remove(lb.input);
    expect(hub.inputs().map((p) => p.id)).toEqual(['demo']);
    expect(events).toEqual(['input:demo', 'input:lb-in', 'output:lb-out', 'input:lb-in']);
  });
});
