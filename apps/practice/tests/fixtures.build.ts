/**
 * Practice fixtures (tests/fixtures/practice/, proposal §17): each case is an expected part (`<case>.mid`), a
 * performance of it (`<case>.take.mid`) with known offsets, misses, extras and double triggers, and the expected
 * judgments (`<case>.expected.json`). Files are written from note lists with `midi-file`'s writer, so they do not
 * depend on Practice's own code. Every expected value below is worked out by hand in the comment next to it; none
 * comes from running the judge. Set FIXTURES_WRITE=1 when running apps/practice/tests/fixtures.test.ts to rewrite.
 *
 * Every case runs at 125 BPM, 480 PPQ, 4/4: one tick is exactly 1 ms, a quarter 480 ms, a bar 1920 ms, so offsets
 * written in ticks are offsets in ms. Offset = played − expected: positive is late.
 */
import { writeMidi, type MidiEvent } from 'midi-file';
import type { PlayerOptions } from '@miditools/core';
import type { Subdivision } from '../src/judge/grid';

type Ev = [tick: number, e: Record<string, unknown> & { type: string }];

export function smf(tracks: Ev[][], ppq = 480): Uint8Array {
  const out = tracks.map((evs) => {
    const sorted = evs.map((e, i) => ({ e, i })).sort((a, b) => a.e[0] - b.e[0] || a.i - b.i).map((x) => x.e);
    let last = 0;
    const track = sorted.map(([t, e]) => {
      const d = t - last;
      last = t;
      return { ...e, deltaTime: d } as unknown as MidiEvent;
    });
    track.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
    return track;
  });
  return new Uint8Array(writeMidi({ header: { format: 1, numTracks: out.length, ticksPerBeat: ppq }, tracks: out }));
}

const tempo = (t: number, microsecondsPerBeat: number): Ev => [t, { meta: true, type: 'setTempo', microsecondsPerBeat }];
const meter: Ev = [0, { meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 }];
const name = (text: string): Ev => [0, { meta: true, type: 'trackName', text }];
/** 125 BPM = 480,000 µs per quarter. */
export const conductor = (): Ev[] => [name('Tempo'), tempo(0, 480000), meter];
export const note = (t: number, len: number, p: number, v = 90, ch = 0): Ev[] => [
  [t, { type: 'noteOn', channel: ch, noteNumber: p, velocity: v }],
  [t + len, { type: 'noteOff', channel: ch, noteNumber: p, velocity: 0 }],
];
const part = (label: string, notes: Ev[]): Ev[][] => [conductor(), [name(label), ...notes]];

export type CaseMode =
  /** A part to play; `drums` for a drum part (no chord spreads). */
  | { kind: 'part'; drums?: boolean }
  | { kind: 'grid'; subdivision: Subdivision }
  | { kind: 'wait' }
  /** Loop passes over the whole part, `loopMs` long at 100 %, starting at `startPct`, with the speed trainer. */
  | { kind: 'loop'; loopMs: number; startPct: number; passes: number };

export interface PracticeCase {
  description: string;
  input: () => Uint8Array;
  take: () => Uint8Array;
  mode: CaseMode;
  player?: Omit<PlayerOptions, 'clock'>;
  expect: Record<string, unknown>;
}

const t = (value: number, tolerance: number) => ({ value, tolerance });

// The scale: 16 eighths, all different pitches, bars 1–2.
const SCALE = [59, 60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84];
const scale = (offsets: number[]) => SCALE.flatMap((p, i) => note(240 * i + offsets[i], 200, p));
const zeros = SCALE.map(() => 0);

// scale-spread offsets: mean 0; squares 0,100,100,400,400,100,100,0,900,900,100,100,400,400,0,0 sum 4000;
// SD = √(4000/16) = √250 = 15.8114. |d| ≤ 20 → on (14, the two ±20 on the boundary), 30 → close (2).
const SPREAD = [0, 10, -10, 20, -20, 10, -10, 0, 30, -30, 10, -10, 20, -20, 0, 0];

// Chords (half notes at 0, 960, 1920, 2880) and their played offsets per note, low to high.
const CHORDS: [number, number[], number[]][] = [
  [0, [60, 64, 67, 72], [0, 8, 16, 24]],
  [960, [60, 65, 69, 72], [-12, -4, 4, 12]],
  [1920, [59, 62, 67, 71], [30, 30, 30, 30]],
  [2880, [60, 64, 67, 72], [-20, 0, 20, 40]],
];

// Trill 72/74 in 32nds (60 ms): 72 on even steps, 74 on odd; same-key neighbours 120 ms apart, so windows are ±60.
const TRILL_72_PLAYED = [0, 160, 300, 365, 545, 590, 720, 850];

// Drum groove, 2 bars: hats (42) on eighths, kick (36) on 1 and 3, snare (38) on 2 and 4 with a flam (grace 20 ms
// before) on beat 4 of each bar.
const HATS = Array.from({ length: 16 }, (_, k) => 240 * k);
const KICKS = [0, 960, 1920, 2880];
const SNARES = [480, 1420, 1440, 2400, 3340, 3360];

// Crosstalk onto another voice, 2 bars: kick (36) on 1 and 3, snare (38) on 2 and 4, closed hat (42) on every beat.
const VOICE_KICKS = [0, 960, 1920, 2880];
const VOICE_SNARES = [480, 1440, 2400, 3360];
const VOICE_HATS = Array.from({ length: 8 }, (_, k) => 480 * k);

// Against the grid: 16 sixteenths (120 ms apart) with these offsets.
const GRID = [0, 5, -5, 10, -10, 15, -15, 20, -20, 25, -25, 30, -30, 50, -50, 0];

// Loop: 2 bars of eighths with the last eighth a rest: 15 notes, the last at 3360, 480 ms before the loop's end at
// 100 %. A pass's cutoff is then (3360 + 3840) / 2 = 3600 at 100 %, i.e. 240 ms before its end, 240 / r at tempo
// rate r; the pass is judged in full (cutoff + 50) before the next tempo must be settled (end − 100) whenever
// 240 / r ≥ 150, i.e. at every tempo up to 160 %, so the trainer always goes by the whole pass.
const LOOP = [60, 62, 64, 65, 67, 69, 71, 72, 74, 72, 71, 69, 67, 65, 64];

export const practiceCases: Record<string, PracticeCase> = {
  'scale-perfect': {
    description: 'A 16-note scale in eighths, every note exactly on time.',
    input: () => smf(part('Keys', scale(zeros))),
    take: () => smf(part('Take', scale(zeros))),
    mode: { kind: 'part' },
    expect: {
      // 16 notes, offset 0: all on, credit 16, score 100 × 16 / 16.
      on: 16, close: 0, off: 0, missed: 0, extras: 0, filtered: 0,
      score: t(100, 0.01),
      notes_pct: t(100, 0.01),
      push_pull_ms: t(0, 0.001),
      spread_ms: t(0, 0.001),
      // 16 samples (the row's minimum), spread 0 ≤ 15.
      verdict: 'tight',
    },
  },
  'scale-late': {
    description: 'The same scale with every note 30 ms late: Close grades, push/pull +30, no spread.',
    input: () => smf(part('Keys', scale(zeros))),
    take: () => smf(part('Take', scale(SCALE.map(() => 30)))),
    mode: { kind: 'part' },
    expect: {
      // 30 ≤ 45 → close (0.7 each): credit 11.2, score 100 × 11.2 / 16 = 70.
      on: 0, close: 16, off: 0, missed: 0, extras: 0, filtered: 0,
      score: t(70, 0.01),
      notes_pct: t(100, 0.01),
      push_pull_ms: t(30, 0.001),
      spread_ms: t(0, 0.001),
      verdict: 'tight',
    },
  },
  'scale-spread': {
    description: 'The scale with known offsets of mean 0 (0, ±10, ±20, ±30 ms): spread √250 ms, just acceptable.',
    input: () => smf(part('Keys', scale(zeros))),
    take: () => smf(part('Take', scale(SPREAD))),
    mode: { kind: 'part' },
    expect: {
      // 14 on + 2 close: credit 14 + 1.4 = 15.4, score 96.25.
      on: 14, close: 2, off: 0, missed: 0, extras: 0, filtered: 0,
      score: t(96.25, 0.01),
      notes_pct: t(100, 0.01),
      push_pull_ms: t(0, 0.001),
      spread_ms: t(15.8114, 0.001),
      // 15 < 15.81 ≤ 30.
      verdict: 'acceptable',
    },
  },
  'chords-spread': {
    description: 'Four 4-note chords, rolled or late by known amounts; chord spread shown per chord.',
    input: () => smf(part('Keys', CHORDS.flatMap(([at, ps]) => ps.flatMap((p) => note(at, 800, p))))),
    take: () => smf(part('Take', CHORDS.flatMap(([at, ps, ds]) => ps.flatMap((p, i) => note(at + ds[i], 800, p))))),
    mode: { kind: 'part' },
    expect: {
      // Offsets 0,8,16,24 | −12,−4,4,12 | 30,30,30,30 | −20,0,20,40.
      // On (|d| ≤ 20): 3 + 4 + 0 + 3 = 10; close: 24, 30×4, 40 = 6. Credit 10 + 4.2 = 14.2, score 88.75.
      on: 10, close: 6, off: 0, missed: 0, extras: 0, filtered: 0,
      score: t(88.75, 0.01),
      notes_pct: t(100, 0.01),
      // Sum 48 + 0 + 120 + 40 = 208, mean 13.
      push_pull_ms: t(13, 0.001),
      // Squared deviations sum 4512, variance 4512 / 16 = 282, SD √282 = 16.7929.
      spread_ms: t(16.7929, 0.001),
      verdict: 'acceptable',
      // Last − first played note per chord: 24, 24, 0, 60.
      chord_spreads_ms: [24, 24, 0, 60],
    },
  },
  'trill-fast': {
    description:
      'A 72/74 trill in 32nds at 125 BPM: same-key notes 120 ms apart, so windows shrink to ±60 ms. One played 72 sits ' +
      'exactly between two expected 72s, one is 65 ms after its note (beyond half the distance) and becomes an extra.',
    input: () => smf(part('Keys', Array.from({ length: 16 }, (_, i) => note(60 * i, 50, i % 2 ? 74 : 72)).flat())),
    take: () =>
      smf(
        part('Take', [
          ...TRILL_72_PLAYED.flatMap((at) => note(at, 30, 72)),
          ...Array.from({ length: 8 }, (_, k) => note(60 + 120 * k, 30, 74)).flat(),
        ]),
      ),
    mode: { kind: 'part' },
    expect: {
      // 72s expected at 0,120,…,840; played 0,160,300,365,545,590,720,850.
      // Greedy by |offset|: 0→0 (0), 720→720 (0), 365→360 (+5), 590→600 (−10), 850→840 (+10), 160→120 (+40),
      // 545→600 (−55) skipped (600 taken; 545−480 = +65 > 60), 300→240 (+60, tie with 360 at −60: earlier wins).
      // 480 missed, 545 extra. 74s all exact (8 on).
      // On 5 + 8 = 13, close 1 (+40), off 1 (+60), missed 1, extras 1.
      on: 13, close: 1, off: 1, missed: 1, extras: 1, filtered: 0,
      // Credit 13 + 0.7 + 0.4 = 14.1; score 100 × 14.1 / (16 + 1) = 82.9412.
      score: t(82.9412, 0.01),
      // 15 / 16.
      notes_pct: t(93.75, 0.01),
      // Offsets 0,40,60,5,−10,0,10 and eight 0: sum 105, mean 7.
      push_pull_ms: t(7, 0.001),
      // Squared deviations 49,1089,2809,4,289,49,9 + 8 × 49 = 4690; variance 4690 / 15; SD 17.6824.
      spread_ms: t(17.6824, 0.001),
      // 15 matched notes < the row's 16.
      verdict: 'short',
    },
  },
  'drum-groove-flams-crosstalk': {
    description:
      'Two bars of hats, kick and snare with a flam on each beat 4. Double triggers on two hats and a snare, and kick ' +
      'crosstalk onto the hat 3 ms after each kick (player option, level 0.25), all for the retrigger filter to drop; ' +
      'the flams (19 and 24 ms apart) must count. One hat missed, one stray soft kick as an extra.',
    input: () =>
      smf([
        conductor(),
        [name('Drums'), ...HATS.flatMap((at) => note(at, 30, 42, 80, 9)), ...KICKS.flatMap((at) => note(at, 30, 36, 120, 9)), ...SNARES.flatMap((at) => note(at, 30, 38, 100, 9))],
      ]),
    take: () =>
      smf([
        conductor(),
        [
          name('Take'),
          // Hats: exact on the kick beats (0, 960, 1920, 2880), 6 ms early elsewhere, the one at 3120 missed.
          ...HATS.filter((at) => at !== 3120).flatMap((at) => note(KICKS.includes(at) ? at : at - 6, 30, 42, 80, 9)),
          // Double triggers: 4 ms after the hat at 714, 6 ms after the hat at 2154.
          ...note(718, 3, 42, 40, 9),
          ...note(2160, 3, 42, 40, 9),
          // Kicks exact and hard (crosstalk), plus a stray soft kick at 3600 (below the crosstalk's minimum velocity).
          ...KICKS.flatMap((at) => note(at, 30, 36, 120, 9)),
          ...note(3600, 30, 36, 90, 9),
          // Snares: 480 → 490, flam 1420/1440 → 1422/1441, 2400 → 2395 with a double trigger at 2401, flam 3340/3360 → 3338/3362.
          ...note(490, 30, 38, 100, 9),
          ...note(1422, 15, 38, 60, 9),
          ...note(1441, 30, 38, 100, 9),
          ...note(2395, 30, 38, 100, 9),
          ...note(2401, 3, 38, 40, 9),
          ...note(3338, 15, 38, 60, 9),
          ...note(3362, 30, 38, 100, 9),
        ],
      ]),
    mode: { kind: 'part', drums: true },
    player: { crosstalk: [{ from: 36, to: 42, minVelocity: 100, afterMs: 3, level: 0.25 }] },
    expect: {
      // Expected 16 hats + 4 kicks + 6 snares = 26. Filtered: hat 718 (4 ms), hat 2160 (6 ms), snare 2401 (6 ms),
      // crosstalk hats at 3, 963, 1923, 2883 (3 ms after the exact hats) = 7. Matched 15 + 4 + 6 = 25, all |d| ≤ 10.
      on: 25, close: 0, off: 0, missed: 1, extras: 1, filtered: 7,
      // 100 × 25 / (26 + 1) = 92.5926.
      score: t(92.5926, 0.01),
      // 25 / 26.
      notes_pct: t(96.1538, 0.01),
      // Offsets: hats 4 × 0, 11 × −6 (−66); kicks 0; snares 10, 2, 1, −5, −2, 2 (+8). Sum −58 / 25 = −2.32.
      push_pull_ms: t(-2.32, 0.001),
      // Sum of squares 396 + 138 = 534; variance 534 / 25 − 2.32² = 15.9776; SD 3.9972.
      spread_ms: t(3.9972, 0.001),
      verdict: 'tight',
      // Hats −66 / 15 = −4.4; kick 0; snare 8 / 6 = 1.3333.
      push_pull_by_key: { '36': t(0, 0.001), '38': t(1.3333, 0.001), '42': t(-4.4, 0.001) },
      // Hats: 11 × 36 / 15 − 4.4² = 7.04, √ = 2.6533; snare: 138 / 6 − 1.3333² = 21.2222, √ = 4.6068.
      spread_by_key: { '36': t(0, 0.001), '38': t(4.6068, 0.001), '42': t(2.6533, 0.001) },
      // Kept hits: kicks 4 × 120 + 90 → 114; snares 100,60,100,100,60,100 → 86.6667; hats 15 × 80 → 80.
      velocity_by_key: { '36': t(114, 0.001), '38': t(86.6667, 0.001), '42': t(80, 0.001) },
      // Bar 1 is perfect; bar 2 holds the miss (hat 3120) and the extra (kick 3600).
      worst_bar: 2,
    },
  },
  'drum-crosstalk-voices': {
    description:
      'Two bars of kick on 1 and 3, snare on 2 and 4, hats on every beat. Kick crosstalk onto the snare 4 ms after ' +
      'each kick at level 0.3 (player option), where no snare is written: dropped. The first hat, written with the ' +
      'kick, is played soft 5 ms after it: kept. The last kick is harder and also crosstalks onto a tom 6 ms later at ' +
      'level 0.6 (player option): too loud for crosstalk, so an extra. One snare 30 ms late.',
    input: () =>
      smf([
        conductor(),
        [
          name('Drums'),
          ...VOICE_KICKS.flatMap((at) => note(at, 30, 36, 120, 9)),
          ...VOICE_SNARES.flatMap((at) => note(at, 30, 38, 100, 9)),
          ...VOICE_HATS.flatMap((at) => note(at, 30, 42, 80, 9)),
        ],
      ]),
    take: () =>
      smf([
        conductor(),
        [
          name('Take'),
          // Kicks exact: 120 (crosstalk onto the snare only), the last 127 (onto the snare and the tom).
          ...VOICE_KICKS.flatMap((at) => note(at, 30, 36, at === 2880 ? 127 : 120, 9)),
          // Snares exact but the one at 1440, played at 1470.
          ...VOICE_SNARES.flatMap((at) => note(at === 1440 ? 1470 : at, 30, 38, 100, 9)),
          // Hats exact at 80, but the first: a soft 40 at 5, 5 ms after the kick at 0.
          ...VOICE_HATS.flatMap((at) => (at === 0 ? note(5, 30, 42, 40, 9) : note(at, 30, 42, 80, 9))),
        ],
      ]),
    mode: { kind: 'part', drums: true },
    player: {
      crosstalk: [
        { from: 36, to: 38, minVelocity: 100, afterMs: 4, level: 0.3 },
        { from: 36, to: 45, minVelocity: 125, afterMs: 6, level: 0.6 },
      ],
    },
    expect: {
      // Expected 4 kicks + 4 snares + 8 hats = 16, all played.
      // Crosstalk snares at 4, 964, 1924 (round(120 × 0.3) = 36) and 2884 (round(127 × 0.3) = 38): each ≤ 8 ms after
      // a kept kick, ≤ 50 % of it (36 ≤ 60, 38 ≤ 63.5), the nearest written snare ≥ 476 ms away (Close is 45): filtered 4.
      // Hat at 5 (40): 5 ms after the kick (40 ≤ 60), but the hat written at 0 is within 45 ms: kept, +5, On.
      // Tom at 2886 (round(127 × 0.6) = 76): 6 ms after the kick (76 > 63.5) and the hat at 2880 (76 > 40): kept;
      // no tom is written, so it is the one extra.
      on: 15, close: 1, off: 0, missed: 0, extras: 1, filtered: 4,
      // Credit 15 + 0.7 (snare +30: 20 < 30 ≤ 45) = 15.7; 100 × 15.7 / (16 + 1) = 92.3529.
      score: t(92.3529, 0.01),
      notes_pct: t(100, 0.001),
      // Offsets: hat +5, snare +30, 14 × 0. Mean 35 / 16 = 2.1875.
      push_pull_ms: t(2.1875, 0.001),
      // Sum of squares 25 + 900 = 925; variance 925 / 16 − 2.1875² = 53.0273; SD 7.2820. 16 samples, ≤ 15 → tight.
      spread_ms: t(7.282, 0.001),
      verdict: 'tight',
      // Kick 0; snare 30 / 4 = 7.5; hat 5 / 8 = 0.625; tom only an extra.
      push_pull_by_key: { '36': t(0, 0.001), '38': t(7.5, 0.001), '42': t(0.625, 0.001), '45': null },
      // Snare: 900 / 4 − 7.5² = 168.75, √ = 12.9904; hat: 25 / 8 − 0.625² = 2.7344, √ = 1.6536.
      spread_by_key: { '36': t(0, 0.001), '38': t(12.9904, 0.001), '42': t(1.6536, 0.001), '45': null },
      // Kept hits: kicks (3 × 120 + 127) / 4 = 121.75; snares 4 × 100 (crosstalk filtered) = 100;
      // hats (40 + 7 × 80) / 8 = 75; tom 76.
      velocity_by_key: { '36': t(121.75, 0.001), '38': t(100, 0.001), '42': t(75, 0.001), '45': t(76, 0.001) },
      // Bar 1: credit 7.7 of 8 = 96.25; bar 2: 8 of 8 + the tom extra = 88.89.
      worst_bar: 2,
    },
  },
  'grid-16ths': {
    description: 'Against the grid in 16ths: 16 hat hits with offsets 0, ±5 … ±30, ±50 from the nearest line; no misses or extras.',
    input: () => smf([conductor()]),
    take: () => smf(part('Take', GRID.flatMap((d, k) => note(120 * k + d, 30, 42, 80, 9)))),
    mode: { kind: 'grid', subdivision: '16th' },
    expect: {
      // On (|d| ≤ 20): 0,5,5,10,10,15,15,20,20,0 = 10; close: 25,25,30,30 = 4; off: 50,50 = 2.
      on: 10, close: 4, off: 2, missed: 0, extras: 0, filtered: 0,
      // Credit 10 + 2.8 + 0.8 = 13.6; 100 × 13.6 / 16 = 85.
      score: t(85, 0.01),
      push_pull_ms: t(0, 0.001),
      // Squares sum 9550; 9550 / 16 = 596.875; SD 24.4310.
      spread_ms: t(24.431, 0.001),
      verdict: 'acceptable',
    },
  },
  'loop-speed-trainer': {
    description:
      'A 2-bar loop (15 eighths, a rest at the end) played four times with the speed trainer from 80 %: perfect (→ 85), ' +
      'a miss and an extra (87.5, stays 85), a miss (93.33 → 90), perfect (→ 95). The take carries each pass at its own tempo.',
    input: () => smf(part('Keys', LOOP.flatMap((p, i) => note(240 * i, 200, p)))),
    take: () => {
      // Passes at 100, 106.25, 106.25, 112.5 BPM (80, 85, 85, 90 % of 125): µs per quarter rounded as SMF stores them.
      const us = [600000, 564706, 564706, 533333];
      const pass = (k: number, skip: number | null) => LOOP.flatMap((p, i) => (i === skip ? [] : note(3840 * k + 240 * i, 200, p)));
      return smf([
        [name('Tempo'), ...us.map((u, k) => tempo(3840 * k, u)), meter],
        [name('Take'), ...pass(0, null), ...pass(1, 5), ...note(3840 + 600, 100, 61), ...pass(2, 10), ...pass(3, null)],
      ]);
    },
    mode: { kind: 'loop', loopMs: 3840, startPct: 80, passes: 4 },
    expect: {
      tempo_pcts: [80, 85, 85, 90],
      next_tempo_pct: 95,
      // Pass 1: 15 of 15 On = 100 (≥ 90: 80 → 85).
      score_pass1: t(100, 0.01),
      // Pass 2: 14 On, 1 missed, 1 extra (61): 100 × 14 / (15 + 1) = 87.5 (< 90: stays 85).
      score_pass2: t(87.5, 0.01),
      // Pass 3: 14 On, 1 missed: 100 × 14 / 15 = 93.3333 (≥ 90: 85 → 90).
      score_pass3: t(93.3333, 0.01),
      // Pass 4: 15 of 15 On = 100 (≥ 90: 90 → 95).
      score_pass4: t(100, 0.01),
      missed: 2,
      extras: 1,
    },
  },
  'wait-mode': {
    description: 'Wait mode over 60 | 64+67 | 65 | 62+65+69 with two wrong notes (61, 70): every chord completes.',
    input: () => smf(part('Keys', [...note(0, 400, 60), ...note(480, 400, 64), ...note(480, 400, 67), ...note(960, 400, 65), ...note(1440, 400, 62), ...note(1440, 400, 65), ...note(1440, 400, 69)])),
    take: () =>
      smf(
        part('Take', [
          ...note(0, 100, 60),
          ...note(300, 100, 61),
          ...note(600, 100, 64),
          ...note(610, 100, 67),
          ...note(1200, 100, 65),
          ...note(1800, 100, 62),
          ...note(1805, 100, 69),
          ...note(2100, 100, 70),
          ...note(2400, 100, 65),
        ]),
      ),
    mode: { kind: 'wait' },
    expect: {
      // 4 chords, 7 notes, all played; wrong 61 and 70. Score 100 × 7 / (7 + 2) = 77.7778.
      advanced: 4,
      done: true,
      wrong: 2,
      notes_pct: t(100, 0.01),
      score: t(77.7778, 0.01),
    },
  },
};
