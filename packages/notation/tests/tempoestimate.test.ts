import { describe, expect, test } from 'vitest';
import type { RawRecording } from '@miditools/core';
import { estimateTempo, type TempoWork } from '../src/transcribe/tempoestimate';

/** Deterministic jitter in ±ms, so a human-like take is the same on every run. */
function jitter(ms: number) {
  let s = 12345;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return ((s / 2 ** 31) * 2 - 1) * ms;
  };
}
type N = { beat: number; ch?: number; p?: number; v?: number };
/** A live take: notes at beat positions, `bpm` beats per minute, bar 1 at `origin` ms, with jitter. */
function take(notes: N[], bpm: number, origin: number, j = 12): RawRecording {
  const r = jitter(j);
  const beat = 60000 / bpm;
  const events = notes
    .flatMap(({ beat: b, ch = 0, p = 64, v = 80 }) => {
      const t = origin + b * beat + r();
      return [{ t, bytes: [0x90 | ch, p, v] }, { t: t + beat * 0.4, bytes: [0x80 | ch, p, 0] }];
    })
    .sort((a, b) => a.t - b.t);
  return { source: 'live', events, timing: { clock: false } };
}
/** A take whose beat times come from `at(beat)` (ms), for drift and rubato. */
function curve(notes: N[], at: (beat: number) => number): RawRecording {
  const events = notes
    .flatMap(({ beat: b, ch = 0, p = 64, v = 80 }) => [{ t: at(b), bytes: [0x90 | ch, p, v] }, { t: at(b) + 150, bytes: [0x80 | ch, p, 0] }])
    .sort((a, b) => a.t - b.t);
  return { source: 'live', events, timing: { clock: false } };
}
const range = (n: number, f: (i: number) => N | N[]) => Array.from({ length: n }, (_, i) => f(i)).flat();
const FOUR = { count: 4, unit: 4 };

describe('tempo estimation without clock (§6.2, phase 3)', () => {
  test('a melody of quarters and eighths at 96 BPM, bass on the downbeats', () => {
    // 16 bars: bass on beat 1, a melody on every beat and the "and" of 2 and 4.
    const notes = range(16, (bar) => [
      { beat: bar * 4, p: 40, v: 100 },
      ...[0, 1, 1.5, 2, 3, 3.5].map((b) => ({ beat: bar * 4 + b, p: 64 + (b * 2) % 7 })),
    ]);
    const e = estimateTempo(take(notes, 96, 5000), FOUR)!;
    expect(e.bpm).toBeGreaterThan(95);
    expect(e.bpm).toBeLessThan(97);
    expect(Math.abs(e.origin - 5000)).toBeLessThan(20);
    expect(e.alternatives).toEqual([48, 192, 64]);
  });

  test('the take starts with a pickup: bar 1 is the kick, not the first note', () => {
    // Drums: kick on 1 and 3 of 12 bars, hi-hat on every eighth; the take starts on beat 4 of the bar before.
    const notes = [
      { beat: -1, ch: 9, p: 42 },
      ...range(12, (bar) => [
        ...[0, 2].map((b) => ({ beat: bar * 4 + b, ch: 9, p: 36, v: 110 })),
        ...range(8, (i) => ({ beat: bar * 4 + i / 2, ch: 9, p: 42, v: 60 })),
      ]),
    ];
    const e = estimateTempo(take(notes, 124, 8000), FOUR)!;
    expect(Math.abs(e.bpm - 124)).toBeLessThan(1);
    // The first downbeat at or before the pickup: one bar before bar 1 of the take.
    expect(Math.abs(e.origin - (8000 - 4 * (60000 / 124)))).toBeLessThan(20);
  });

  test('16ths at 90 BPM come out as 90, not 180 or 360', () => {
    const notes = range(8 * 16, (i) => ({ beat: i / 4, p: 60 + (i % 5), v: i % 4 === 0 ? 105 : 70 }));
    expect(Math.abs(estimateTempo(take(notes, 90, 1000, 6), FOUR)!.bpm - 90)).toBeLessThan(1);
  });

  test('3/4 with accents on beat 1, counted in quarters', () => {
    const notes = range(12, (bar) => [0, 1, 2].map((b) => ({ beat: bar * 3 + b, v: b === 0 ? 115 : 70 })));
    const e = estimateTempo(take(notes, 140, 3000), { count: 3, unit: 4 })!;
    expect(Math.abs(e.bpm - 140)).toBeLessThan(1);
    expect(Math.abs(e.origin - 3000)).toBeLessThan(20);
  });

  test('6/8: the beat is the dotted quarter, the bpm counts quarters', () => {
    // 72 dotted quarters per minute = 108 quarters; eighths on every eighth, accent on 1.
    const notes = range(12 * 6, (i) => ({ beat: i / 3, v: i % 6 === 0 ? 115 : 70 }));
    const e = estimateTempo(take(notes, 72, 2000, 8), { count: 6, unit: 8 })!;
    expect(Math.abs(e.bpm - 108)).toBeLessThan(1.5);
  });

  test('a take that drifts from 120 to 123 over 32 bars: the average, with bar 1 in place', () => {
    const notes = range(32, (bar) => [0, 1, 1.5, 2, 3, 3.5].map((b) => ({ beat: bar * 4 + b, p: b === 0 ? 40 : 64, v: b === 0 ? 110 : 80 })));
    // Tempo rises linearly in beats: bpm(b) = 120 + 3 * b / 128; time is the integral of 60000 / bpm.
    const at = (b: number) => 4000 + (60000 * 128 / 3) * Math.log((120 + (3 * b) / 128) / 120);
    const e = estimateTempo(curve(notes, at), FOUR)!;
    expect(e.bpm).toBeGreaterThan(120.5);
    expect(e.bpm).toBeLessThan(123);
    expect(Math.abs(e.origin - 4000)).toBeLessThan(25);
  });

  test('rubato: each beat up to 4 % longer or shorter, around 100', () => {
    const r = jitter(0.04);
    const times = [2000];
    for (let b = 1; b <= 16 * 4 + 1; b++) times.push(times[b - 1] + 600 * (1 + r()));
    const at = (b: number) => times[Math.floor(b)] + (b % 1) * (times[Math.floor(b) + 1] - times[Math.floor(b)]);
    const notes = range(16, (bar) => [0, 1, 2, 2.5, 3].map((b) => ({ beat: bar * 4 + b, p: b === 0 ? 40 : 64, v: b === 0 ? 110 : 80 })));
    const e = estimateTempo(curve(notes, at), FOUR)!;
    expect(Math.abs(e.bpm - 100)).toBeLessThan(3);
    expect(Math.abs(e.origin - 2000)).toBeLessThan(40);
  });

  // Speed is counted, not timed, so a busy machine can't fail it: the work must grow with the take's length, not its
  // square. The 300 ms wall-clock figure is the opt-in tempoestimate.bench.test.ts (BENCH=1).
  test('five minutes of steady 16ths at 140: found, with work in proportion to the take', () => {
    const n = 175 * 16;
    const notes = range(n, (i) => ({ beat: i / 4, p: i % 16 === 0 ? 40 : 60 + (i % 5), v: i % 4 === 0 ? 105 : 70 }));
    const counts: TempoWork = { pairs: 0, tracked: 0 };
    const e = estimateTempo(take(notes, 140, 1000, 4), FOUR, [9], counts)!;
    expect(Math.abs(e.bpm - 140)).toBeLessThan(0.5);
    // A 16th at 140 is 107.1 ms, so with ±4 ms jitter each onset has 14 or 15 later onsets within the 1600 ms window:
    // at most 15 × 2800 = 42 000 pairs, against 2800 × 2799 / 2 = 3 918 600 for every pair.
    expect(counts.pairs).toBeGreaterThanOrEqual(14 * (n - 15));
    expect(counts.pairs).toBeLessThanOrEqual(15 * n);
    // Three tracker starts (no swing on a steady grid). Each moves forward over the 2800 onsets once and looks at
    // most one onset per pulse, since its ±⅓-pulse window (71 ms) is narrower than a 16th; about 2800 pulses in the
    // 300 s take, with a few to spare for the period's drift: at most 3 × (2800 + 2850).
    expect(counts.tracked).toBeLessThanOrEqual(3 * (n + 2850));
  });

  test('6/8 at a slow dotted quarter of 60 with running eighths: 90 quarters per minute, not 270', () => {
    const notes = range(12 * 6, (i) => ({ beat: i / 2, v: i % 6 === 0 ? 115 : 70, p: i % 6 === 0 ? 40 : 64 }));
    // 60 dotted quarters per minute = 180 eighths = 90 quarters; `take` counts in its own beats, here eighths at 180.
    const e = estimateTempo(take(notes.map((n) => ({ ...n, beat: n.beat * 2 })), 180, 2000, 8), { count: 6, unit: 8 })!;
    expect(Math.abs(e.bpm - 90)).toBeLessThan(1.5);
    expect(Math.abs(e.origin - 2000)).toBeLessThan(25);
  });

  test('swung eighths at 120 come out as 120, not 90 or 180', () => {
    const notes = range(16 * 4, (i) => [{ beat: i, p: i % 4 === 0 ? 40 : 64, v: i % 4 === 0 ? 110 : 85 }, { beat: i + 2 / 3, p: 62, v: 70 }]);
    expect(Math.abs(estimateTempo(take(notes, 120, 1500, 8), FOUR)!.bpm - 120)).toBeLessThan(1.5);
  });

  test('triplet eighths at 100 with the beat note a little louder come out as 100, not 150', () => {
    const notes = range(12 * 12, (i) => ({ beat: i / 3, p: 60 + (i % 5), v: i % 3 === 0 ? 96 : 78 }));
    const e = estimateTempo(take(notes, 100, 1000, 6), FOUR)!;
    expect(Math.abs(e.bpm - 100)).toBeLessThan(1);
    expect(Math.abs(e.origin - 1000)).toBeLessThan(20);
  });

  test('triplet eighths at 100 over a bass on each beat come out as 100', () => {
    const notes = range(12 * 12, (i) => [
      { beat: i / 3, p: 64 + (i % 5) },
      ...(i % 3 === 0 ? [{ beat: i / 3, p: 40 }] : []),
    ]);
    expect(Math.abs(estimateTempo(take(notes, 100, 1000, 6), FOUR)!.bpm - 100)).toBeLessThan(1);
  });

  test('evenly played triplets at 100 sound like eighths at 150: 150, with 100 offered', () => {
    // Nothing in the notes groups them in threes rather than twos, so the likelier tempo wins.
    const notes = range(12 * 12, (i) => ({ beat: i / 3, p: 60 + (i % 5) }));
    const e = estimateTempo(take(notes, 100, 1000, 6), FOUR)!;
    expect(Math.abs(e.bpm - 150)).toBeLessThan(1.5);
    expect(e.alternatives.some((x) => Math.abs(x - 100) < 1)).toBe(true);
  });

  test('straight eighths at 150 stay 150, 16ths at 100 stay 100', () => {
    const eighths = range(12 * 8, (i) => ({ beat: i / 2, p: 60 + (i % 5), v: i % 2 === 0 ? 96 : 78 }));
    expect(Math.abs(estimateTempo(take(eighths, 150, 1000, 6), FOUR)!.bpm - 150)).toBeLessThan(1);
    const sixteenths = range(12 * 16, (i) => ({ beat: i / 4, p: 60 + (i % 5), v: i % 4 === 0 ? 96 : 78 }));
    expect(Math.abs(estimateTempo(take(sixteenths, 100, 1000, 6), FOUR)!.bpm - 100)).toBeLessThan(1);
  });

  test('eighths at 72 may read as 144: half and double are offered', () => {
    const notes = range(16 * 8, (i) => ({ beat: i / 2, p: i % 8 === 0 ? 40 : 64, v: i % 8 === 0 ? 110 : 80 }));
    const e = estimateTempo(take(notes, 72, 1000, 8), FOUR)!;
    expect([e.bpm, ...e.alternatives].some((x) => Math.abs(x - 72) < 1)).toBe(true);
  });

  test('a stray soft note well before the first downbeat: still found, the stray in a pickup bar', () => {
    const notes = range(16, (bar) => [
      { beat: bar * 4, p: 40, v: 100 },
      ...[0, 1, 1.5, 2, 3, 3.5].map((b) => ({ beat: bar * 4 + b, p: 64 + (b * 2) % 7 })),
    ]);
    // 96 BPM: the pulse is an eighth of 312 ms; the stray is 400 ms early, off that grid.
    const e = estimateTempo(take([{ beat: -400 / 625, v: 30 }, ...notes], 96, 5000), FOUR)!;
    expect(e).not.toBeNull();
    expect(Math.abs(e.bpm - 96)).toBeLessThan(1);
    expect(Math.abs(e.origin - (5000 - 4 * 625))).toBeLessThan(20);
  });

  test('a first note 60 ms early does not move bar 1', () => {
    const notes = range(16, (bar) => [
      { beat: bar * 4, p: 40, v: 100 },
      ...[0, 1, 1.5, 2, 3, 3.5].map((b) => ({ beat: bar * 4 + b, p: 64 + (b * 2) % 7 })),
    ]);
    const raw = take(notes, 96, 5000, 0);
    // The bass and melody of bar 1 beat 1 come together, 60 ms early.
    raw.events.forEach((e) => { if (e.t < 5001) e.t -= 60; });
    const e = estimateTempo(raw, FOUR)!;
    expect(Math.abs(e.origin - 5000)).toBeLessThan(15);
  });

  test('too few notes, or no steady beat: no estimate', () => {
    expect(estimateTempo(take(range(5, (i) => ({ beat: i })), 100, 0), FOUR)).toBeNull();
    const r = jitter(1);
    const random = range(40, () => ({ beat: Math.abs(r()) * 37 }));
    expect(estimateTempo(take(random, 100, 0, 0), FOUR)).toBeNull();
  });
});

/**
 * Swung eighths: per beat a beat note (bass and accent on beat 1 of the bar) and, where `hasOff`, an off-beat at
 * long:short = `ratio`, i.e. at ratio / (ratio + 1) of the beat.
 */
const swung = (bars: number, ratio: number, perBar = 4, hasOff = (_beat: number) => true) =>
  range(bars * perBar, (i) => [
    { beat: i, p: i % perBar === 0 ? 40 : 64 + (i % 5), v: i % perBar === 0 ? 110 : 85 },
    ...(hasOff(i) ? [{ beat: i + ratio / (ratio + 1), p: 62, v: 70 }] : []),
  ]);
type Estimate = ReturnType<typeof estimateTempo>;
/** The tempo within `tol`, bar 1 at 1000 ms, and each of `alts` offered. */
function expectSwing(e: Estimate, bpm: number, tol: number, alts: number[], exact = false) {
  expect(e).not.toBeNull();
  expect(Math.abs(e!.bpm - bpm)).toBeLessThan(tol);
  expect(Math.abs(e!.origin - 1000)).toBeLessThan(20);
  if (exact) {
    expect(e!.alternatives).toHaveLength(alts.length);
    alts.forEach((a, k) => expect(Math.abs(e!.alternatives[k] - a)).toBeLessThan(1));
  } else for (const a of alts) expect(e!.alternatives.some((x) => Math.abs(x - a) < 1)).toBe(true);
}

describe('tempo estimation without clock on swung takes', () => {
  test('01 straight eighths at 100: 100, with half, double and 2/3', () => {
    expectSwing(estimateTempo(take(swung(8, 1), 100, 1000, 8), FOUR), 100, 1, [50, 200, 66.7], true);
  });

  test('02 light swing 1.5:1 at 100: 100, with half and double only', () => {
    expectSwing(estimateTempo(take(swung(8, 1.5), 100, 1000, 8), FOUR), 100, 1, [50, 200], true);
  });

  test('03 light swing 1.5:1 at 120: 120', () => {
    expectSwing(estimateTempo(take(swung(8, 1.5), 120, 1000, 8), FOUR), 120, 1, [60, 240]);
  });

  test('04 light swing 1.5:1 at 90: 90', () => {
    expectSwing(estimateTempo(take(swung(8, 1.5), 90, 1000, 8), FOUR), 90, 1, [45, 180]);
  });

  test('05 triplet swing 2:1 at 100: 100, with half, double and 3/2', () => {
    expectSwing(estimateTempo(take(swung(8, 2), 100, 1000, 8), FOUR), 100, 1, [50, 200, 150], true);
  });

  test('06 hard swing 3:1 at 100: 100, with half, double and 2/3', () => {
    expectSwing(estimateTempo(take(swung(8, 3), 100, 1000, 8), FOUR), 100, 1, [50, 200, 66.7], true);
  });

  test('07 light swing 1.5:1 at 100 with 10 ms jitter: 100', () => {
    expectSwing(estimateTempo(take(swung(8, 1.5), 100, 1000, 10), FOUR), 100, 1.5, []);
  });

  test('08 light swing 1.5:1 at 100, off-beats on beats 2 and 4 only: 100', () => {
    expectSwing(estimateTempo(take(swung(8, 1.5, 4, (i) => i % 2 === 1), 100, 1000, 8), FOUR), 100, 1, []);
  });

  test('09 swung 16ths 1.5:1 at 80: the beat is the quarter, 80', () => {
    // Each eighth split 1.5:1: notes at 0, 0.3, 0.5 and 0.8 of the beat.
    const notes = range(8 * 4, (i) =>
      [0, 0.3, 0.5, 0.8].map((x, k) => ({ beat: i + x, p: i % 4 === 0 && k === 0 ? 40 : 62 + k, v: k === 0 ? (i % 4 === 0 ? 110 : 90) : 70 })),
    );
    expectSwing(estimateTempo(take(notes, 80, 1000, 6), FOUR), 80, 1, [40, 160]);
  });

  test('10 light swing 1.5:1 in 3/4 at 120: 120', () => {
    expectSwing(estimateTempo(take(swung(12, 1.5, 3), 120, 1000, 8), { count: 3, unit: 4 }), 120, 1.5, [60, 240]);
  });

  test('11 swung rubato, each beat up to 20 % longer or shorter: no estimate', () => {
    const r = jitter(0.2);
    const times = [2000];
    for (let b = 1; b <= 16 * 4 + 2; b++) times.push(times[b - 1] + 600 * (1 + r()));
    const at = (b: number) => times[Math.floor(b)] + (b % 1) * (times[Math.floor(b) + 1] - times[Math.floor(b)]);
    expect(estimateTempo(curve(swung(16, 1.5), at), FOUR)).toBeNull();
  });

  test('12 accented triplet eighths at 100: 100, with half, double and 3/2', () => {
    const notes = range(12 * 12, (i) => ({ beat: i / 3, p: 60 + (i % 5), v: i % 3 === 0 ? 96 : 78 }));
    expectSwing(estimateTempo(take(notes, 100, 1000, 6), FOUR), 100, 1, [50, 200, 150], true);
  });

  test('13 light swing 1.5:1 at 100 over a bass on every beat: 100, bar 1 on a beat', () => {
    const notes = range(32, (i) => [
      { beat: i, p: 40, v: 90 },
      { beat: i, p: 64 + (i % 5), v: 85 },
      { beat: i + 0.6, p: 62, v: 70 },
    ]);
    const e = estimateTempo(take(notes, 100, 1000, 8), FOUR)!;
    expect(e).not.toBeNull();
    expect(Math.abs(e.bpm - 100)).toBeLessThan(1.5);
    // No bar cue: any beat may be bar 1.
    const phase = (((e.origin - 1000) % 600) + 600) % 600;
    expect(Math.min(phase, 600 - phase)).toBeLessThan(20);
    for (const a of [50, 200]) expect(e.alternatives.some((x) => Math.abs(x - a) < 1)).toBe(true);
  });

  test('14 lightest swing 1.3:1 at 100: 100', () => {
    expectSwing(estimateTempo(take(swung(8, 1.3), 100, 1000, 8), FOUR), 100, 1, []);
  });

  test('15 swing 2.5:1 at 100: 100', () => {
    expectSwing(estimateTempo(take(swung(8, 2.5), 100, 1000, 8), FOUR), 100, 1, []);
  });
});
