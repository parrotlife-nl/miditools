/**
 * Material for Practice's user-goal end-to-end tests (proposal §17, "User goals"): one full song of four tracks and
 * 3 min 50 s, and performances of it with known errors in known bars. Like fixtures.build.ts, files are written from
 * note lists with `midi-file`'s writer, and every expected value is worked out by hand in the comment next to it;
 * none comes from running the judge. Set FIXTURES_WRITE=1 when running apps/practice/tests/goals.test.ts to rewrite.
 *
 * The song (every goal case's `<case>.mid`, the same bytes; 480 PPQ, 4/4): 112 bars, 120 BPM for bars 1–96 (a bar is 2000 ms, an eighth 250 ms), then
 * 100 BPM for bars 97–112 (a bar 2400 ms, an eighth 300 ms): 96 × 2000 + 16 × 2400 = 230,400 ms.
 * - Drums (channel 10): kick 36 on beats 1 and 3, snare 38 on 2 and 4, closed hat 42 on every eighth: 12 hits a bar.
 * - Keys (channel 1): two half-note triads a bar.
 * - Bass (channel 2): eighths alternating the root and its octave; the last eighth of every fourth bar (4, 8, … 112)
 *   is a rest, so a 4-bar phrase has 8 + 8 + 8 + 7 = 31 notes and the piece 112 × 8 − 28 = 868.
 * - Lead (channel 3): quarters, bars 9–96 and 105–112.
 * The chords go C, Am, F, G, one a bar, bar 1 on C.
 *
 * Performances are written in ms on their own timeline (tick 0 = bar 1, beat 1 of the take, after the count-in), at
 * 10,000 PPQ and 60 BPM, so one tick is 0.1 ms: a time is rounded to the nearest 0.1 ms. Grades and scores don't
 * feel that; push/pull and spread carry it in their tolerances (0.05 ms). Offset = played − expected: positive is late.
 */
import { writeMidi, type MidiEvent } from 'midi-file';

type Ev = [tick: number, e: Record<string, unknown> & { type: string }];

function smf(tracks: Ev[][], ppq: number): Uint8Array {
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

const name = (text: string): Ev => [0, { meta: true, type: 'trackName', text }];
const tempo = (t: number, microsecondsPerBeat: number): Ev => [t, { meta: true, type: 'setTempo', microsecondsPerBeat }];
const meter: Ev = [0, { meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 }];
const program = (ch: number, p: number): Ev => [0, { type: 'programChange', channel: ch, programNumber: p }];
const note = (t: number, len: number, p: number, v: number, ch: number): Ev[] => [
  [t, { type: 'noteOn', channel: ch, noteNumber: p, velocity: v }],
  [t + len, { type: 'noteOff', channel: ch, noteNumber: p, velocity: 0 }],
];

// ---- the song ----

export const BARS = 112;
/** The tempo change: bar 97 starts at 100 BPM. */
const SLOW_FROM = 97;
const BAR_TICKS = 1920;
const EIGHTH_TICKS = 240;
export const DRUMS_CH = 9;
const KEYS_CH = 0;
export const BASS_CH = 1;
const LEAD_CH = 2;
/** Track index of each part in the file (track 0 is the conductor). */
export const TRACKS = { drums: 1, keys: 2, bass: 3, lead: 4 } as const;

/** Bar start in ms of the piece at 100 %, worked out from the two tempos (not read from the file). */
export const barStartMs = (bar: number) => (bar <= SLOW_FROM ? (bar - 1) * 2000 : 192000 + (bar - SLOW_FROM) * 2400);
export const eighthMs = (bar: number) => (bar < SLOW_FROM ? 250 : 300);

/** Bass roots per chord, C2 A1 F1 G1. */
const ROOTS = [36, 33, 29, 31];
const TRIADS = [
  [60, 64, 67],
  [57, 60, 64],
  [53, 57, 60],
  [55, 59, 62],
];
const LEAD = [
  [72, 76, 79, 76],
  [69, 72, 76, 72],
  [65, 69, 72, 69],
  [67, 71, 74, 71],
];
const chord = (bar: number) => (bar - 1) % 4;
const leadPlays = (bar: number) => (bar >= 9 && bar <= 96) || bar >= 105;

/** The bass notes of a bar: eighth index and key; the fourth bar of each phrase rests on its last eighth. */
export function bassBar(bar: number): { i: number; key: number }[] {
  const r = ROOTS[chord(bar)];
  const n = bar % 4 === 0 ? 7 : 8;
  return Array.from({ length: n }, (_, i) => ({ i, key: i % 2 ? r + 12 : r }));
}

/** Drum hits of a bar: eighth index and voice. Hats on every eighth; kick on 0 and 4, snare on 2 and 6. */
export function drumBar(): { i: number; key: number }[] {
  const hits: { i: number; key: number }[] = [];
  for (let i = 0; i < 8; i++) {
    hits.push({ i, key: 42 });
    if (i === 0 || i === 4) hits.push({ i, key: 36 });
    if (i === 2 || i === 6) hits.push({ i, key: 38 });
  }
  return hits;
}

export function goalSong(): Uint8Array {
  const bars = Array.from({ length: BARS }, (_, k) => k + 1);
  const at = (bar: number, i: number) => (bar - 1) * BAR_TICKS + i * EIGHTH_TICKS;
  return smf(
    [
      [name('Tempo'), tempo(0, 500000), meter, tempo((SLOW_FROM - 1) * BAR_TICKS, 600000)],
      [name('Drums'), ...bars.flatMap((b) => drumBar().flatMap((h) => note(at(b, h.i), 30, h.key, h.key === 42 ? 80 : 110, DRUMS_CH)))],
      [name('Keys'), program(KEYS_CH, 0), ...bars.flatMap((b) => [0, 4].flatMap((i) => TRIADS[chord(b)].flatMap((p) => note(at(b, i), 900, p, 70, KEYS_CH))))],
      [name('Bass'), program(BASS_CH, 33), ...bars.flatMap((b) => bassBar(b).flatMap((n) => note(at(b, n.i), 200, n.key, 96, BASS_CH)))],
      [name('Lead'), program(LEAD_CH, 81), ...bars.filter(leadPlays).flatMap((b) => LEAD[chord(b)].flatMap((p, q) => note(at(b, 2 * q), 400, p, 90, LEAD_CH)))],
    ],
    480,
  );
}

// ---- performances ----

/** A played note on the take's timeline, ms. */
interface Hit {
  t: number;
  key: number;
  ch: number;
  len: number;
}

/** 60 BPM at 10,000 PPQ: one tick is 0.1 ms. */
function takeFile(hits: Hit[]): Uint8Array {
  const tick = (ms: number) => Math.round(ms * 10);
  return smf([[name('Tempo'), tempo(0, 1000000), meter], [name('Take'), ...hits.flatMap((h) => note(tick(h.t), tick(h.len), h.key, 96, h.ch))]], 10000);
}

/** What the player does to one expected note: leave it out, play it late or early by `dt` ms, or play another key. */
type Edit = { skip: true } | { dt?: number; key?: number };
type Edits = Record<number, Record<number, Edit>>;

/**
 * The bass part played at `pct` %, every note on time unless `edits[bar][i]` says otherwise, `late` ms after the
 * click as heard through browser audio (the latency calibration takes it off again).
 */
function bassTake(pct: number, edits: Edits, late = 0): Hit[] {
  const k = 100 / pct;
  const hits: Hit[] = [];
  for (let bar = 1; bar <= BARS; bar++)
    for (const n of bassBar(bar)) {
      const e = edits[bar]?.[n.i] ?? {};
      if ('skip' in e) continue;
      hits.push({ t: (barStartMs(bar) + n.i * eighthMs(bar)) * k + (e.dt ?? 0) + late, key: e.key ?? n.key, ch: BASS_CH, len: 150 });
    }
  return hits;
}

/** The loop of goal 3: bars 57–60 (120 BPM), 8000 ms at 100 %. */
export const LOOP = { from: 57, to: 60, ms: 8000 } as const;

/** One pass of the loop at `pct` %, starting `origin` ms into the take. */
function loopPassHits(pct: number, origin: number, edits: Edits): Hit[] {
  const k = 100 / pct;
  const hits: Hit[] = [];
  for (let bar = LOOP.from; bar <= LOOP.to; bar++)
    for (const n of bassBar(bar)) {
      const e = edits[bar]?.[n.i] ?? {};
      if ('skip' in e) continue;
      hits.push({ t: origin + (barStartMs(bar) - barStartMs(LOOP.from) + n.i * eighthMs(bar)) * k + (e.dt ?? 0), key: e.key ?? n.key, ch: BASS_CH, len: 120 });
    }
  return hits;
}

/** The loop passes as played, with the tempo each is at: the speed trainer's steps, worked out in goal3-loop. */
const PASSES: { pct: number; edits: Edits }[] = [
  // 4 misses of 31.
  { pct: 70, edits: { 57: { 1: { skip: true }, 5: { skip: true } }, 59: { 2: { skip: true }, 3: { skip: true } } } },
  // 1 miss.
  { pct: 70, edits: { 58: { 4: { skip: true } } } },
  { pct: 75, edits: {} },
  // A wrong note (B♭1 for A1, a key the loop doesn't have: a miss plus an extra) and a miss.
  { pct: 80, edits: { 58: { 2: { key: 34 } }, 60: { 5: { skip: true } } } },
  // 4 misses.
  { pct: 85, edits: { 58: { 0: { skip: true }, 1: { skip: true } }, 60: { 3: { skip: true }, 4: { skip: true } } } },
  { pct: 85, edits: {} },
  { pct: 90, edits: {} },
  // One note 30 ms late: Close.
  { pct: 95, edits: { 59: { 6: { dt: 30 } } } },
  { pct: 100, edits: {} },
];

function loopTake(): Hit[] {
  let origin = 0;
  const hits: Hit[] = [];
  for (const p of PASSES) {
    hits.push(...loopPassHits(p.pct, origin, p.edits));
    origin += (LOOP.ms * 100) / p.pct;
  }
  return hits;
}

/** Drums: kick 10/14 ms late (beats 1/3), snare 6/10 ms early (beats 2/4), hats +2/−2 on even/odd eighths. */
export const DRUM_OFFSETS = { kick: [10, 14], snare: [-6, -10], hat: [2, -2] } as const;

function drumTake(): Hit[] {
  const hits: Hit[] = [];
  for (let bar = 1; bar <= BARS; bar++)
    for (const h of drumBar()) {
      const dt = h.key === 36 ? DRUM_OFFSETS.kick[h.i === 0 ? 0 : 1] : h.key === 38 ? DRUM_OFFSETS.snare[h.i === 2 ? 0 : 1] : DRUM_OFFSETS.hat[h.i % 2];
      hits.push({ t: barStartMs(bar) + h.i * eighthMs(bar) + dt, key: h.key, ch: DRUMS_CH, len: 30 });
    }
  return hits;
}

// ---- cases ----

const t = (value: number, tolerance: number) => ({ value, tolerance });
/** Take times are rounded to 0.1 ms: a mean or SD of offsets moves by at most 0.05 ms. */
const ROUND = 0.05;

export interface GoalSettings {
  /** Rows of the part bar: Play, Backing or Mute, by track name. */
  roles: Record<'Drums' | 'Keys' | 'Bass' | 'Lead', 'play' | 'backing' | 'mute'>;
  mode: 'notes' | 'timing';
  tempo_pct: number;
  /** Audio output latency from the tap test, ms; 0 without calibration. */
  latency_ms: number;
  /** A loop over these bars with the speed trainer, starting at tempo_pct. */
  loop?: { from: number; to: number; ms: number };
  /** The tap test before the take: the click heard audio_delay_ms late, the player's own error per tap. */
  calibration?: { audio_delay_ms: number; tap_offsets: number[] };
}

export interface GoalCase {
  goal: 1 | 2 | 3 | 4;
  description: string;
  take: () => Uint8Array;
  settings: GoalSettings;
  expect: Record<string, unknown>;
}

const BASS_PART = { Drums: 'backing', Keys: 'backing', Bass: 'play', Lead: 'backing' } as const;
// The player's own error per tap: sorted −5 −4 −3 −2 −1 −1 0 0 | 0 0 1 1 2 3 5 6, median (0 + 0) / 2 = 0, so the
// median offset of the taps is the audio delay itself.
const TAPS = [2, -3, 0, 5, -1, 1, -4, 0, 3, -2, 0, 6, -5, 1, -1, 0];

export const goalCases: Record<string, GoalCase> = {
  'goal1-bass': {
    goal: 1,
    description:
      'The bass of the song at 70 %: two wrong notes in bar 9, three left out in bar 42, all of bar 77 30 ms late, one ' +
      'wrong note in bar 103 (after the tempo change); every other note on time.',
    take: () =>
      takeFile(
        bassTake(70, {
          9: { 2: { key: 37 }, 3: { key: 49 } },
          42: { 0: { skip: true }, 4: { skip: true }, 5: { skip: true } },
          77: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, { dt: 30 }])),
          103: { 6: { key: 30 } },
        }),
      ),
    settings: { roles: BASS_PART, mode: 'notes', tempo_pct: 70, latency_ms: 0 },
    expect: {
      // 868 bass notes. Wrong keys (37, 49, 30) are no key of the bass part, so each is a miss plus an extra:
      // missed 2 + 3 + 1 = 6, extras 2 + 1 = 3; close: bar 77's 8 (30 ≤ 45); on 868 − 6 − 8 = 854.
      on: 854, close: 8, off: 0, missed: 6, extras: 3,
      // Credit 854 + 8 × 0.7 = 859.6; 100 × 859.6 / (868 + 3) = 98.6912.
      score: t(98.6912, 0.01),
      // 862 / 868.
      notes_pct: t(99.3088, 0.01),
      // 8 × 30 / 862 = 0.2784.
      push_pull_ms: t(0.2784, ROUND),
      // E[x²] = 8 × 900 / 862 = 8.3527; minus 0.2784² = 8.2752; SD 2.8767.
      spread_ms: t(2.8767, ROUND),
      verdict: 'tight',
      bars: 112,
      // Per bar, 100 × credit / (expected + extras): bar 9 6 / (8 + 2) = 60; bar 42 5 / 8 = 62.5; bar 77
      // 5.6 / 8 = 70; bar 103 7 / (8 + 1) = 77.7778. Every other bar 100.
      bars_below_100: {
        '9': { score: t(60, 0.01), missed: 2 },
        '42': { score: t(62.5, 0.01), missed: 3 },
        '77': { score: t(70, 0.01), missed: 0 },
        '103': { score: t(77.7778, 0.01), missed: 1 },
      },
      // Any 4 bars in a row hold 31 notes (one phrase end). Ranges with bar 9: 29 / (31 + 2) = 87.88, the earliest
      // is 6–9; with bar 42: 28 / 31 = 90.32 → 39–42; bar 77: (23 + 5.6) / 31 = 92.26 → 74–77; bar 103: 30 / 32 =
      // 93.75, fourth, so not named (three at most).
      worst_ranges: [[6, 9], [39, 42], [74, 77]],
    },
  },
  'goal2-drums': {
    goal: 2,
    description:
      'The drum part in Timing mode against the click, the other tracks muted: kick 10/14 ms late on beats 1/3, ' +
      'snare 6/10 ms early on beats 2/4, hats 2 ms late and early in turn. Every hit played.',
    take: () => takeFile(drumTake()),
    settings: { roles: { Drums: 'play', Keys: 'mute', Bass: 'mute', Lead: 'mute' }, mode: 'timing', tempo_pct: 100, latency_ms: 0 },
    expect: {
      // 112 bars × 12 = 1344 hits: 224 kicks, 224 snares, 896 hats; every offset ≤ 14 ms, so all On.
      on: 1344, close: 0, off: 0, missed: 0, extras: 0,
      score: t(100, 0.01),
      notes_pct: t(100, 0.01),
      // (224 × 12 − 224 × 8 + 0) / 1344 = 0.6667. Times are whole ms here, so no rounding.
      push_pull_ms: t(0.6667, 0.001),
      // E[x²] = (112 × (100 + 196 + 36 + 100) + 896 × 4) / 1344 = 51968 / 1344 = 38.6667; minus 0.4444 = 38.2222;
      // SD 6.1824.
      spread_ms: t(6.1824, 0.001),
      verdict: 'tight',
      notes_by_key: { '36': 224, '38': 224, '42': 896 },
      push_pull_by_key: { '36': t(12, 0.001), '38': t(-8, 0.001), '42': t(0, 0.001) },
      // Each voice alternates ±2 around its mean: SD 2.
      spread_by_key: { '36': t(2, 0.001), '38': t(2, 0.001), '42': t(2, 0.001) },
      // Spread 2 ≤ 15 with 224 or more hits each.
      verdict_by_key: { '36': 'tight', '38': 'tight', '42': 'tight' },
    },
  },
  'goal3-worst': {
    goal: 3,
    description: 'The bass at 100 % with two notes left out in each of bars 57–60 and one in bar 20: bars 57–60 are the worst four.',
    take: () =>
      takeFile(
        bassTake(100, {
          20: { 3: { skip: true } },
          57: { 1: { skip: true }, 6: { skip: true } },
          58: { 0: { skip: true }, 3: { skip: true } },
          59: { 2: { skip: true }, 7: { skip: true } },
          60: { 1: { skip: true }, 4: { skip: true } },
        }),
      ),
    settings: { roles: BASS_PART, mode: 'notes', tempo_pct: 100, latency_ms: 0 },
    expect: {
      // 868 notes, 9 missed, the rest exact.
      on: 859, close: 0, off: 0, missed: 9, extras: 0,
      // 100 × 859 / 868.
      score: t(98.9631, 0.01),
      notes_pct: t(98.9631, 0.01),
      push_pull_ms: t(0, 0.001),
      spread_ms: t(0, 0.001),
      verdict: 'tight',
      bars: 112,
      // Bars 57–59: 6 / 8 = 75; bar 60 (7 notes): 5 / 7 = 71.4286; bar 20 (7 notes): 6 / 7 = 85.7143.
      bars_below_100: {
        '20': { score: t(85.7143, 0.01), missed: 1 },
        '57': { score: t(75, 0.01), missed: 2 },
        '58': { score: t(75, 0.01), missed: 2 },
        '59': { score: t(75, 0.01), missed: 2 },
        '60': { score: t(71.4286, 0.01), missed: 2 },
      },
      // 57–60: 23 / 31 = 74.19, the worst; any other range with one of those bars holds at most 6 misses. Then bar
      // 20: 30 / 31 = 96.77, the earliest range with it is 17–20.
      worst_ranges: [[57, 60], [17, 20]],
    },
  },
  'goal3-loop': {
    goal: 3,
    description:
      'Bars 57–60 looped with the speed trainer from 70 %, nine passes, each at its own tempo: misses early on, ' +
      'then right at every step up to 100 %.',
    take: () => takeFile(loopTake()),
    settings: { roles: BASS_PART, mode: 'notes', tempo_pct: 70, latency_ms: 0, loop: LOOP },
    expect: {
      // 31 notes a pass; ≥ 90 raises the tempo 5 % up to 100 %.
      tempo_pcts: [70, 70, 75, 80, 85, 85, 90, 95, 100],
      // 27 / 31 = 87.10 (stays 70).
      score_pass1: t(87.0968, 0.01),
      // 30 / 31 = 96.77 (→ 75).
      score_pass2: t(96.7742, 0.01),
      // 31 / 31 (→ 80).
      score_pass3: t(100, 0.01),
      // 29 / (31 + 1) = 90.625 (→ 85).
      score_pass4: t(90.625, 0.01),
      // 27 / 31 = 87.10 (stays 85).
      score_pass5: t(87.0968, 0.01),
      // (→ 90), (→ 95).
      score_pass6: t(100, 0.01),
      score_pass7: t(100, 0.01),
      // (30 + 0.7) / 31 = 99.03 (→ 100).
      score_pass8: t(99.0323, 0.01),
      // At 100 % the trainer stops raising.
      score_pass9: t(100, 0.01),
      next_tempo_pct: 100,
      missed: 11,
      extras: 1,
    },
  },
  'goal4-visit1': {
    goal: 4,
    description:
      'After the tap test (click heard 31 ms late through browser audio), the bass at 80 %: every note 25 ms late as ' +
      'the player meant it, plus the 31 ms of audio delay; four notes of bar 33 left out.',
    take: () => {
      const edits = lateAll(25);
      for (const i of [0, 2, 5, 7]) edits[33][i] = { skip: true };
      return takeFile(bassTake(80, edits, 31));
    },
    settings: { roles: BASS_PART, mode: 'notes', tempo_pct: 80, latency_ms: 31, calibration: { audio_delay_ms: 31, tap_offsets: TAPS } },
    expect: {
      // After calibration every offset is 25 (Close): 864 close, 4 missed.
      on: 0, close: 864, off: 0, missed: 4, extras: 0,
      // 100 × 864 × 0.7 / 868 = 69.6774.
      score: t(69.6774, 0.01),
      // 864 / 868.
      notes_pct: t(99.5392, 0.01),
      push_pull_ms: t(25, ROUND),
      spread_ms: t(0, ROUND),
      verdict: 'tight',
    },
  },
  'goal4-visit2': {
    goal: 4,
    description:
      'The same piece, part and tempo after a reload: on time but for bar 90 (30 ms late) and two notes of bar 5 left ' +
      'out, still 31 ms of audio delay.',
    take: () => takeFile(bassTake(80, { 5: { 1: { skip: true }, 6: { skip: true } }, 90: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, { dt: 30 }])) }, 31)),
    settings: { roles: BASS_PART, mode: 'notes', tempo_pct: 80, latency_ms: 31 },
    expect: {
      // 866 matched: 858 on, 8 close; 2 missed.
      on: 858, close: 8, off: 0, missed: 2, extras: 0,
      // 100 × (858 + 5.6) / 868 = 99.4931.
      score: t(99.4931, 0.01),
      notes_pct: t(99.7696, 0.01),
      // 240 / 866 = 0.2771.
      push_pull_ms: t(0.2771, ROUND),
      // 7200 / 866 = 8.3141, minus 0.0768 = 8.2373, SD 2.8701.
      spread_ms: t(2.8701, ROUND),
      verdict: 'tight',
    },
  },
};

/** Every bass note `dt` ms late, as edits. */
function lateAll(dt: number): Edits {
  return Object.fromEntries(Array.from({ length: BARS }, (_, b) => [b + 1, Object.fromEntries(bassBar(b + 1).map((n) => [n.i, { dt }]))]));
}

/**
 * Core spec §5.5: each case's expected.json checked against the material it needs before it is rendered. Returns
 * what is wrong, empty when the material fits.
 */
export function materialProblems(c: GoalCase): string[] {
  const p: string[] = [];
  const s = c.settings;
  if (s.tempo_pct < 25 || s.tempo_pct > 120) p.push(`tempo ${s.tempo_pct} % is outside 25–120`);
  if (barStartMs(BARS + 1) !== 230400) p.push('the song is not 230,400 ms long');
  // A user goal needs a real-size song: 3 to 5 minutes.
  if (barStartMs(BARS + 1) < 180000 || barStartMs(BARS + 1) > 300000) p.push('the song is not 3–5 minutes');
  const below = (c.expect.bars_below_100 ?? {}) as Record<string, unknown>;
  for (const b of Object.keys(below)) if (Number(b) < 1 || Number(b) > BARS) p.push(`bar ${b} is not in the song`);
  for (const [a, b] of (c.expect.worst_ranges ?? []) as [number, number][]) if (b - a + 1 !== 4 || a < 1 || b > BARS) p.push(`range ${a}–${b} is not 4 bars of the song`);
  if (s.loop) {
    if (s.loop.to - s.loop.from + 1 !== 4) p.push('the loop is not 4 bars');
    if (s.loop.to >= SLOW_FROM) p.push('the loop crosses the tempo change');
    if (barStartMs(s.loop.to + 1) - barStartMs(s.loop.from) !== s.loop.ms) p.push(`the loop is not ${s.loop.ms} ms`);
    // A pass must end on a rest, so its score is settled before the next tempo is chosen (transport.ts).
    if ((s.loop.to % 4) !== 0) p.push('the loop does not end on a phrase end (a rest)');
    const pcts = c.expect.tempo_pcts as number[];
    if (pcts.length !== PASSES.length || pcts.some((x, i) => x !== PASSES[i].pct)) p.push('tempo_pcts differ from the passes played');
  }
  if (s.calibration) {
    const sorted = [...s.calibration.tap_offsets].sort((a, b) => a - b);
    if (sorted.length !== 16) p.push('the tap test needs 16 taps');
    if ((sorted[7] + sorted[8]) / 2 !== 0) p.push('tap offsets do not have median 0');
    if (s.latency_ms !== s.calibration.audio_delay_ms) p.push('latency differs from the audio delay');
  }
  return p;
}
