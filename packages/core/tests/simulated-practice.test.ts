/** The simulated devices Practice needs: a player with exact timestamps and pad crosstalk, a tapper, a receiver. */
import { afterEach, describe, expect, test } from 'vitest';
import { createPlayer, createReceiver, createTapper, VirtualClock, type MidiInputPort, type MidiMessage, type TimerClock } from '../src/index';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const off of cleanups.splice(0)) off();
});

function collect(port: MidiInputPort) {
  const got: { t: number; data: number[] }[] = [];
  cleanups.push(port.addListener((m: MidiMessage) => got.push({ t: m.timeStamp, data: [...m.data] })));
  return got;
}

/** A VirtualClock that counts its timers not yet run or cancelled. */
function countingClock() {
  const clock = new VirtualClock();
  let live = 0;
  const counted: TimerClock = {
    now: () => clock.now(),
    at(t, fn) {
      live++;
      let open = true;
      const close = () => {
        if (open) live--;
        open = false;
      };
      const cancel = clock.at(t, () => {
        close();
        fn();
      });
      return () => {
        close();
        cancel();
      };
    },
  };
  return { clock, counted, pending: () => live };
}

describe('player', () => {
  test('each message arrives with timeStamp origin + t exactly', () => {
    const clock = new VirtualClock();
    const player = createPlayer({ clock });
    expect(player.name).toBe('Demo player (simulated)');
    const got = collect(player);
    player.play(
      [
        { t: 0, data: [0x90, 60, 100] },
        { t: 123.375, data: [0x80, 60, 0] },
        { t: 500, data: [0x91, 64, 80] },
        { t: 750.5, data: [0x81, 64, 0] },
      ],
      1000.25,
    );
    clock.advanceTo(3000);
    expect(got).toEqual([
      { t: 1000.25, data: [0x90, 60, 100] },
      { t: 1123.625, data: [0x80, 60, 0] },
      { t: 1500.25, data: [0x91, 64, 80] },
      { t: 1750.75, data: [0x81, 64, 0] },
    ]);
  });

  test('play() replaces a running play: the old queue is dropped and held notes end at once', () => {
    const clock = new VirtualClock();
    const player = createPlayer({ clock });
    const got = collect(player);
    player.play(
      [
        { t: 0, data: [0x90, 36, 100] },
        { t: 300, data: [0x80, 36, 0] },
        { t: 400, data: [0x90, 38, 100] },
      ],
      0,
    );
    clock.advanceTo(100);
    player.play([{ t: 0, data: [0x90, 40, 90] }], 200);
    clock.advanceTo(1000);
    expect(got).toEqual([
      { t: 0, data: [0x90, 36, 100] },
      { t: 100, data: [0x80, 36, 0] },
      { t: 200, data: [0x90, 40, 90] },
    ]);
  });

  test('stop() sends note-offs for held notes and nothing after', () => {
    const clock = new VirtualClock();
    const player = createPlayer({ clock });
    const got = collect(player);
    player.play(
      [
        { t: 0, data: [0x90, 36, 100] },
        { t: 200, data: [0x90, 38, 0] }, // velocity 0 = note-off: 38 is not held after this
        { t: 100, data: [0x90, 38, 70] },
        { t: 500, data: [0x92, 42, 90] },
        { t: 1000, data: [0x80, 36, 0] },
        { t: 1200, data: [0x90, 44, 100] },
      ],
      0,
    );
    clock.advanceTo(600);
    player.stop();
    clock.advanceTo(5000);
    expect(got).toEqual([
      { t: 0, data: [0x90, 36, 100] },
      { t: 100, data: [0x90, 38, 70] },
      { t: 200, data: [0x90, 38, 0] },
      { t: 500, data: [0x92, 42, 90] },
      { t: 600, data: [0x80, 36, 0] },
      { t: 600, data: [0x82, 42, 0] },
    ]);
  });

  test('stop() during a crosstalk hit ends it and leaves no timer pending', () => {
    const { clock, counted, pending } = countingClock();
    // Delay fixed at 4 ms: the hit on 48 sounds from 4 to 14 (CROSSTALK_GATE_MS 10).
    const player = createPlayer({ clock: counted, crosstalk: [{ from: 38, to: 48, minVelocity: 80, afterMs: 4, level: 0.5 }] });
    const got = collect(player);
    player.play(
      [
        { t: 0, data: [0x99, 38, 100] },
        { t: 2, data: [0x89, 38, 0] },
        { t: 500, data: [0x99, 38, 100] },
      ],
      0,
    );
    clock.advanceTo(8);
    expect(pending()).toBeGreaterThan(0);
    player.stop();
    expect(pending()).toBe(0);
    clock.advanceTo(10_000);
    expect(got).toEqual([
      { t: 0, data: [0x99, 38, 100] },
      { t: 2, data: [0x89, 38, 0] },
      { t: 4, data: [0x99, 48, 50] },
      { t: 8, data: [0x89, 48, 0] },
    ]);
  });

  describe('crosstalk', () => {
    const snareToTom = { from: 38, to: 48, minVelocity: 80, afterMs: { kind: 'uniform', min: 2, max: 8 } as const, level: 0.5 };
    const hits = [
      { t: 0, data: [0x99, 38, 100] },
      { t: 30, data: [0x89, 38, 0] },
      { t: 500, data: [0x99, 38, 79] },
      { t: 530, data: [0x89, 38, 0] },
      { t: 1000, data: [0x99, 38, 127] },
      { t: 1030, data: [0x89, 38, 0] },
      { t: 1500, data: [0x99, 36, 127] },
    ];
    const run = (seed: number, channel?: number) => {
      const clock = new VirtualClock();
      const player = createPlayer({ clock, seed, crosstalk: [{ ...snareToTom, channel }] });
      const got = collect(player);
      player.play(hits, 0);
      clock.advanceTo(3000);
      return got;
    };

    test('a hit at or above minVelocity on `from` gives one on `to` 2–8 ms later at velocity × level, with a 10 ms gate', () => {
      const got = run(7);
      const ons = got.filter((m) => m.data[1] === 48 && m.data[0] === 0x99);
      const offs = got.filter((m) => m.data[1] === 48 && m.data[0] === 0x89);
      // Velocity 100 → 50; 79 is below minVelocity 80; 127 × 0.5 = 63.5 → 64; note 36 is not a source.
      expect(ons.map((m) => m.data[2])).toEqual([50, 64]);
      expect(ons[0].t).toBeGreaterThanOrEqual(2);
      expect(ons[0].t).toBeLessThan(8);
      expect(ons[1].t).toBeGreaterThanOrEqual(1002);
      expect(ons[1].t).toBeLessThan(1008);
      expect(offs.map((m) => m.t)).toEqual([ons[0].t + 10, ons[1].t + 10]);
      expect(got).toHaveLength(hits.length + 4);
    });

    test('the same seed gives the same hits; another seed other delays', () => {
      expect(run(7)).toEqual(run(7));
      const delays = (got: { t: number; data: number[] }[]) => got.filter((m) => m.data[1] === 48).map((m) => m.t);
      expect(delays(run(8))).not.toEqual(delays(run(7)));
    });

    test('channel defaults to the source hit’s and can be set', () => {
      expect(run(7, 3).filter((m) => m.data[1] === 48).map((m) => m.data[0])).toEqual([0x93, 0x83, 0x93, 0x83]);
    });
  });
});

describe('tapper', () => {
  test('audioDelayMs 37, no offset: each tap exactly 37 ms after its click', () => {
    const clock = new VirtualClock();
    const tapper = createTapper({ clock, audioDelayMs: 37 });
    const got = collect(tapper.input);
    for (const t of [0, 500, 1000, 1500]) tapper.click(t, t === 0);
    clock.advanceTo(2000);
    const ons = got.filter((m) => (m.data[0] & 0xf0) === 0x90);
    expect(ons.map((m) => m.t)).toEqual([37, 537, 1037, 1537]);
    expect(ons[0].data).toEqual([0x99, 37, 100]);
    expect(got.filter((m) => (m.data[0] & 0xf0) === 0x80).map((m) => m.t)).toEqual([57, 557, 1057, 1557]);
  });

  test('with an offset distribution the mean error is near its centre', () => {
    const clock = new VirtualClock();
    const tapper = createTapper({ clock, audioDelayMs: 20, offset: { kind: 'normal', mean: 5, sd: 2 }, seed: 3 });
    const got = collect(tapper.input);
    const n = 400;
    for (let k = 0; k < n; k++) tapper.click(k * 500, false);
    clock.advanceTo(n * 500 + 100);
    const ons = got.filter((m) => (m.data[0] & 0xf0) === 0x90);
    expect(ons).toHaveLength(n);
    const errors = ons.map((m, k) => m.t - k * 500 - 20);
    const mean = errors.reduce((s, e) => s + e, 0) / n;
    // Standard error of the mean: sd / √n = 2 / 20 = 0.1 ms; 0.5 ms is 5 standard errors.
    expect(Math.abs(mean - 5)).toBeLessThan(0.5);
  });

  test('the same seed and offset give the same tap times; another seed other times', () => {
    const taps = (seed: number) => {
      const clock = new VirtualClock();
      const tapper = createTapper({ clock, audioDelayMs: 20, offset: { kind: 'uniform', min: -10, max: 10 }, seed });
      const got = collect(tapper.input);
      for (let k = 0; k < 8; k++) tapper.click(k * 500, false);
      clock.advanceTo(5000);
      return got.filter((m) => (m.data[0] & 0xf0) === 0x90).map((m) => m.t);
    };
    const first = taps(11);
    expect(first).toHaveLength(8);
    expect(taps(11)).toEqual(first);
    expect(taps(12)).not.toEqual(first);
  });

  test('stop() drops queued taps and ends a sounding one now, leaving no timer pending', () => {
    const { clock, counted, pending } = countingClock();
    const tapper = createTapper({ clock: counted, audioDelayMs: 30 });
    const got = collect(tapper.input);
    // Taps at 30, 530, 1030; each sounds for TAP_GATE_MS 20.
    for (const t of [0, 500, 1000]) tapper.click(t, false);
    clock.advanceTo(540);
    tapper.stop();
    expect(pending()).toBe(0);
    clock.advanceTo(10_000);
    expect(got).toEqual([
      { t: 30, data: [0x99, 37, 100] },
      { t: 50, data: [0x89, 37, 0] },
      { t: 530, data: [0x99, 37, 100] },
      { t: 540, data: [0x89, 37, 0] },
    ]);
    // A stop with nothing sounding sends nothing.
    tapper.stop();
    expect(got).toHaveLength(4);
  });
});

describe('receiver', () => {
  test('keeps note on/off, clock, Start and Stop with their scheduled times; clear() forgets them', () => {
    const clock = new VirtualClock();
    const rx = createReceiver({ clock });
    expect(rx.output.name).toBe('Demo receiver (simulated)');
    rx.output.send([0xf8], 10);
    rx.output.send([0xfa], 5);
    rx.output.send([0x90, 60, 100], 20);
    rx.output.send([0x80, 60, 0], 30);
    rx.output.send([0xfc]); // no timestamp: received now, at 0
    expect(rx.received).toEqual([{ t: 0, data: [0xfc] }]);
    clock.advanceTo(100);
    expect(rx.received).toEqual([
      { t: 0, data: [0xfc] },
      { t: 5, data: [0xfa] },
      { t: 10, data: [0xf8] },
      { t: 20, data: [0x90, 60, 100] },
      { t: 30, data: [0x80, 60, 0] },
    ]);
    rx.clear();
    expect(rx.received).toEqual([]);
    rx.output.send([0xf8]);
    rx.output.send([0xf8], 40); // in the past: out at once, keeping the time asked for
    expect(rx.received).toEqual([
      { t: 100, data: [0xf8] },
      { t: 40, data: [0xf8] },
    ]);
  });
});
