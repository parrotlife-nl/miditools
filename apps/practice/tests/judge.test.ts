/** Judging (proposal §9): matching, grades, score, verdict, retrigger filter, calibration, against the grid, aggregates. */
import { describe, expect, test } from 'vitest';
import {
  calibrate,
  chordSpreads,
  filterPads,
  checkRetriggerMs,
  judge,
  judgeGrid,
  LiveGrid,
  LiveJudge,
  matchNotes,
  nextTempoPct,
  nearestGridLine,
  perBar,
  perKey,
  sliceTake,
  windows,
  worstBars,
  type ExpectedNote,
  type PlayedNote,
} from '../src/judge';

const ex = (t: number, key: number | string = 60, bar = 1): ExpectedNote => ({ id: 0, t, key, bar });
const exs = (list: [number, number | string, number?][]) => list.map(([t, key, bar], id) => ({ id, t, key, bar: bar ?? 1 }));
const pl = (t: number, key: number | string = 60, velocity = 100): PlayedNote => ({ t, key, velocity });
const opts = { drums: false, precisionFloorMs: 0, barStarts: [0] };
const run = (expected: ExpectedNote[], played: PlayedNote[], extra: Partial<Parameters<typeof judge>[2]> = {}) =>
  judge(expected, calibrate(played, 0), { ...opts, ...extra, drums: extra.drums ?? false });

describe('grades at the boundaries (§9.1), inclusive', () => {
  // Hand values: Normal 20 / 45 / 90; Relaxed × 1.5 = 30 / 67.5 / 135; Strict × 0.6 = 12 / 27 / 54.
  const cases: ['relaxed' | 'normal' | 'strict', number, string][] = [
    ['normal', 20, 'on'], ['normal', 21, 'close'], ['normal', 45, 'close'], ['normal', 46, 'off'], ['normal', 90, 'off'], ['normal', 91, 'missed'],
    ['relaxed', 30, 'on'], ['relaxed', 31, 'close'], ['relaxed', 67.5, 'close'], ['relaxed', 68, 'off'], ['relaxed', 135, 'off'], ['relaxed', 136, 'missed'],
    ['strict', 12, 'on'], ['strict', 13, 'close'], ['strict', 27, 'close'], ['strict', 28, 'off'], ['strict', 54, 'off'], ['strict', 55, 'missed'],
  ];
  test.each(cases)('%s, %d ms late and early → %s', (strictness, d, grade) => {
    for (const sign of [1, -1]) {
      const r = run([ex(1000)], [pl(1000 + sign * d)], { strictness });
      expect(r.notes[0].grade).toBe(grade);
      // A note beyond the Off window is missed and its played note is an extra.
      expect(r.extras.length).toBe(grade === 'missed' ? 1 : 0);
    }
  });
});

describe('matching (§9.3)', () => {
  test('pairs with the closest played note of the same key only', () => {
    const r = run([ex(1000, 60)], [pl(1005, 62), pl(1030, 60), pl(1010, 60)]);
    expect(r.notes[0].offsetMs).toBe(10);
    expect(r.extras.map((x) => [x.t, x.key])).toEqual([[1005, 62], [1030, 60]]);
  });

  test('one played note pairs with at most one expected note', () => {
    // Two expected notes 200 ms apart (windows ±90), one played note between them, 10 ms after the first.
    const r = run(exs([[1000, 60], [1200, 60]]), [pl(1010)]);
    expect(r.notes.map((n) => n.grade)).toEqual(['on', 'missed']);
  });

  test('half-distance rule: windows shrink to half the gap to the neighbour on the same key', () => {
    // 60 at 0, 100, 400: gaps 100 and 300 → halves 50 and 150 (capped at 90). Another key does not count.
    const w = windows(exs([[0, 60], [100, 60], [400, 60], [110, 62]]), 'normal');
    expect(w).toEqual([{ before: 90, after: 50 }, { before: 50, after: 90 }, { before: 90, after: 90 }, { before: 90, after: 90 }]);
    // 55 ms after the note at 0 is beyond its after-window (50); 45 before the note at 100 fits that one's.
    expect(matchNotes(exs([[0, 60], [100, 60]]), [pl(55)], 'normal')).toEqual([{ e: 1, p: 0, offsetMs: -45 }]);
    // 51 ms after the note at 0, with 100 already taken by an exact note: no window reaches it, so it is an extra.
    const r = run(exs([[0, 60], [100, 60]]), [pl(51), pl(100)]);
    expect(r.notes.map((n) => n.grade)).toEqual(['missed', 'on']);
    expect(r.extras.map((x) => x.t)).toEqual([51]);
  });

  test('half-distance bound is inclusive and a tie goes to the earlier expected note', () => {
    expect(matchNotes(exs([[0, 60], [100, 60]]), [pl(50)], 'normal')).toEqual([{ e: 0, p: 0, offsetMs: 50 }]);
  });

  test('trill: a played note at the exact midpoint goes to the free neighbour', () => {
    // 72 expected at 0, 120, 240 (windows ±60, so only a note exactly at a midpoint is a candidate for two).
    // Played 60 (midpoint of 0 and 120) and 0: 0→0 (0) is taken first, then 60 can only go to 120 (−60).
    expect(matchNotes(exs([[0, 72], [120, 72], [240, 72]]), [pl(60, 72), pl(0, 72)], 'normal')).toEqual([
      { e: 0, p: 1, offsetMs: 0 },
      { e: 1, p: 0, offsetMs: -60 },
    ]);
    // Played 60 and 120: 120→120 first, then 60→0 (+60).
    expect(matchNotes(exs([[0, 72], [120, 72], [240, 72]]), [pl(60, 72), pl(120, 72)], 'normal')).toEqual([
      { e: 0, p: 0, offsetMs: 60 },
      { e: 1, p: 1, offsetMs: 0 },
    ]);
  });

  test('a unison doubled in two tracks is one note to play', () => {
    // 60 expected twice at 1000 (two tracks), one press at 1005: one note, on, notes 100 %, nothing missed.
    const r = run([{ id: 0, t: 1000, key: 60, bar: 1, track: 1 }, { id: 1, t: 1000, key: 60, bar: 1, track: 2 }], [pl(1005)]);
    expect(r.notes.map((n) => [n.grade, n.offsetMs])).toEqual([['on', 5]]);
    expect(r.summary.notesPct).toBe(100);
    expect(r.summary.score).toBe(100);
  });

  test('a tie at the exact midpoint goes to the note with fewer options, so no pair is lost', () => {
    // 72 at 0 and 120 (windows ±60, 0's before-window 90). Played −70 (only 0 can take it) and 60 (midpoint).
    // 60 goes to 120 (−60, off), −70 to 0 (off): two offs, no extras, score 100 × 0.8 / 2 = 40.
    const r = run(exs([[0, 72], [120, 72]]), [pl(-70, 72), pl(60, 72)]);
    expect(r.notes.map((n) => [n.grade, n.offsetMs])).toEqual([['off', -70], ['off', -60]]);
    expect(r.summary.extras).toBe(0);
    expect(r.summary.score).toBeCloseTo(40, 10);
    expect(run(exs([[0, 72], [120, 72]]), [pl(60, 72), pl(-70, 72)]).notes.map((n) => n.offsetMs)).toEqual([-70, -60]);
  });

  test('the result does not depend on the order the played notes arrive in', () => {
    const e = exs([[0, 72], [60, 74], [120, 72], [180, 74], [240, 72]]);
    const p = [pl(10, 72), pl(70, 74), pl(100, 72), pl(150, 72), pl(185, 74), pl(250, 72)];
    const a = run(e, p).notes.map((n) => n.offsetMs);
    const b = run(e, [...p].reverse()).notes.map((n) => n.offsetMs);
    expect(a).toEqual(b);
  });

  test('drum voices as string keys', () => {
    const r = run(exs([[0, 'kick'], [0, 'hat']]), [pl(5, 'hat'), pl(-3, 'kick')]);
    expect(r.notes.map((n) => n.offsetMs)).toEqual([-3, 5]);
  });
});

describe('score, notes %, push/pull, spread, verdict (§9.2)', () => {
  test('score = 100 × credit / (expected + extras)', () => {
    // On (1) + close (0.7) + off (0.4) + missed (0) = 2.1; one extra: 100 × 2.1 / 5 = 42.
    const r = run(exs([[0, 60], [1000, 62], [2000, 64], [3000, 65]]), [pl(0, 60), pl(1030, 62), pl(2060, 64), pl(500, 67)]);
    expect(r.summary.grades).toEqual({ on: 1, close: 1, off: 1, missed: 1 });
    expect(r.summary.score).toBeCloseTo(42, 10);
    expect(r.summary.notesPct).toBe(75);
    // Offsets 0, 30, 60: mean 30; deviations −30, 0, 30 → variance 600, SD √600 = 24.4949.
    expect(r.summary.pushPullMs).toBe(30);
    expect(r.summary.spreadMs).toBeCloseTo(24.4949, 4);
  });

  test('verdict comes from the performance-spread row: tight ≤ 15, acceptable ≤ 30, short below 16 samples', () => {
    const take = (offsets: number[]) => run(exs(offsets.map((_, i) => [1000 * i + 500, 60])), offsets.map((d, i) => pl(1000 * i + 500 + d)));
    // 16 notes alternating ±15: mean 0, SD 15 → tight (inclusive). ±16 → acceptable; ±31 → loose.
    const alt = (a: number) => Array.from({ length: 16 }, (_, i) => (i % 2 ? a : -a));
    expect(take(alt(15)).summary.verdict?.verdict).toBe('tight');
    expect(take(alt(16)).summary.verdict?.verdict).toBe('acceptable');
    expect(take(alt(30)).summary.verdict?.verdict).toBe('acceptable');
    expect(take(alt(31)).summary.verdict?.verdict).toBe('loose');
    expect(take(alt(15).slice(0, 15)).summary.verdict?.verdict).toBe('short');
  });

  test('a whole score is exact: 10 On + 5 Close of 15 is 90, and the speed trainer raises on it (§8)', () => {
    // Credit 10 × 1 + 5 × 0.7 = 13.5; 100 × 13.5 / 15 = 90. Close = 30 ms late (20 < 30 ≤ 45).
    // Closes on notes 1–3, 10 and 11: summed in this order the credits give 89.99999999999999 in floating point.
    const late = [0, 1, 2, 9, 10];
    const expected = exs(Array.from({ length: 15 }, (_, i) => [500 * i, 60] as [number, number]));
    const r = run(expected, expected.map((e, i) => pl(e.t + (late.includes(i) ? 30 : 0))));
    expect(r.summary.grades).toEqual({ on: 10, close: 5, off: 0, missed: 0 });
    expect(r.summary.score).toBe(90);
    expect(nextTempoPct(80, r.summary.score)).toBe(85);
  });

  test('nothing to judge', () => {
    const r = run([], []);
    expect(r.summary.score).toBeNull();
    expect(r.summary.verdict).toBeNull();
  });
});

describe('retrigger filter (§9.3)', () => {
  test('drops a second hit on the same key within the window (inclusive), measured from the last kept hit', () => {
    // 0 kept, 8 dropped (8 ≤ 8), 9 kept (9 after the kept 0), 15 dropped (6 after 9); the other key at 3 kept.
    const { kept, dropped } = filterPads([pl(0), pl(3, 62), pl(8), pl(9), pl(15)], null);
    expect(kept.map((n) => n.t)).toEqual([0, 3, 9]);
    expect(dropped.map((n) => n.t)).toEqual([8, 15]);
  });

  test('a flam (10 ms or more apart) is kept', () => {
    expect(filterPads([pl(0), pl(10)], null).kept.length).toBe(2);
  });

  test('the window can change but must stay below the flam window', () => {
    expect(filterPads([pl(0), pl(5)], null, 4).kept.length).toBe(2);
    expect(filterPads([pl(0), pl(9.9)], null, 9.9).kept.length).toBe(1);
    expect(() => checkRetriggerMs(10)).toThrow(RangeError);
    expect(() => checkRetriggerMs(-1)).toThrow(RangeError);
    expect(() => run([ex(0)], [pl(0)], { retriggerMs: 12 })).toThrow(RangeError);
  });

  test.todo(
    'soft crosstalk ghost before the real hit keeps the ghost and drops the real hit (spec §9.3 says the second hit is ignored; revisit in the real-gear test)',
  );

  test('a double trigger is neither matched nor extra', () => {
    const r = run([ex(100)], [pl(97), pl(101)]);
    expect(r.notes[0].offsetMs).toBe(-3);
    expect(r.extras).toEqual([]);
    expect(r.summary.filtered).toBe(1);
  });
});

describe('crosstalk onto another voice (§9.3, drum parts)', () => {
  // Kick 36 at 1000 expected and played at velocity 100; a soft snare (38) hit just after it, no snare written.
  const KICK = [ex(1000, 36)];
  const drums = (expected: ExpectedNote[], played: PlayedNote[], extra: Partial<Parameters<typeof judge>[2]> = {}) =>
    run(expected, played, { ...extra, drums: true });
  const counts = (r: ReturnType<typeof run>) => [r.summary.extras, r.summary.filtered];

  test('8 ms after the kept hit is dropped; 8.1 ms is an extra', () => {
    expect(counts(drums(KICK, [pl(1000, 36), pl(1008, 38, 50)]))).toEqual([0, 1]);
    expect(counts(drums(KICK, [pl(1000, 36), pl(1008.1, 38, 50)]))).toEqual([1, 0]);
    // The window follows the retrigger setting: at 4 ms, a hit 5 ms after is an extra.
    expect(counts(drums(KICK, [pl(1000, 36), pl(1005, 38, 50)], { retriggerMs: 4 }))).toEqual([1, 0]);
  });

  test('at most 50 % of the source velocity is dropped; above is an extra', () => {
    expect(counts(drums(KICK, [pl(1000, 36), pl(1004, 38, 50)]))).toEqual([0, 1]);
    expect(counts(drums(KICK, [pl(1000, 36), pl(1004, 38, 51)]))).toEqual([1, 0]);
    // Source 101: 50 is 49.5 % (dropped), 51 is 50.5 % (an extra).
    expect(counts(drums([ex(1000, 36)], [pl(1000, 36, 101), pl(1004, 38, 50)]))).toEqual([0, 1]);
    expect(counts(drums([ex(1000, 36)], [pl(1000, 36, 101), pl(1004, 38, 51)]))).toEqual([1, 0]);
  });

  test('an expected note on that voice within its Close window keeps the hit (a written ghost note)', () => {
    // Snare played at 1004. Normal Close 45: snare written at 1049 (45 away) keeps it, matched −45 (close);
    // written at 1050 (46 away) it is dropped and the snare is missed.
    const near = drums(exs([[1000, 36], [1049, 38]]), [pl(1000, 36), pl(1004, 38, 40)]);
    expect(near.notes.map((n) => [n.grade, n.offsetMs])).toEqual([['on', 0], ['close', -45]]);
    expect(counts(near)).toEqual([0, 0]);
    const far = drums(exs([[1000, 36], [1050, 38]]), [pl(1000, 36), pl(1004, 38, 40)]);
    expect(far.notes.map((n) => n.grade)).toEqual(['on', 'missed']);
    expect(counts(far)).toEqual([0, 1]);
    // Before the hit counts too: written at 959 (45 before) keeps it, matched +45.
    expect(drums(exs([[1000, 36], [959, 38]]), [pl(1000, 36), pl(1004, 38, 40)]).notes[1].offsetMs).toBe(45);
    // At the take's strictness: Strict Close 0.6 × 45 = 27 (1031 keeps, 1032 drops); Relaxed 67.5 (1071.5 keeps, 1072 drops).
    expect(counts(drums(exs([[1000, 36], [1031, 38]]), [pl(1000, 36), pl(1004, 38, 40)], { strictness: 'strict' }))).toEqual([0, 0]);
    expect(counts(drums(exs([[1000, 36], [1032, 38]]), [pl(1000, 36), pl(1004, 38, 40)], { strictness: 'strict' }))).toEqual([0, 1]);
    expect(counts(drums(exs([[1000, 36], [1071.5, 38]]), [pl(1000, 36), pl(1004, 38, 40)], { strictness: 'relaxed' }))).toEqual([0, 0]);
    expect(counts(drums(exs([[1000, 36], [1072, 38]]), [pl(1000, 36), pl(1004, 38, 40)], { strictness: 'relaxed' }))).toEqual([0, 1]);
  });

  test('hits on the same voice are left to the retrigger filter', () => {
    // A soft kick 4 ms after the kick: the retrigger filter drops it, drum part or not.
    expect(counts(drums(KICK, [pl(1000, 36), pl(1004, 36, 40)]))).toEqual([0, 1]);
    expect(counts(run(KICK, [pl(1000, 36), pl(1004, 36, 40)]))).toEqual([0, 1]);
    // 9 ms after: past the retrigger window, and the crosstalk rule needs another voice, so an extra.
    expect(counts(drums(KICK, [pl(1000, 36), pl(1009, 36, 40)]))).toEqual([1, 0]);
  });

  test('only a kept hit is a source: a dropped crosstalk hit does not drop the next one', () => {
    // Snare at 1003 (40) dropped as crosstalk of the kick; hat at 1010 (20) is 10 ms after the kick, 7 after the
    // dropped snare: kept, an extra.
    const r = drums(KICK, [pl(1000, 36), pl(1003, 38, 40), pl(1010, 42, 20)]);
    expect(r.filtered.map((n) => n.key)).toEqual([38]);
    expect(r.extras.map((n) => n.key)).toEqual([42]);
  });

  test('a keys part is unaffected', () => {
    expect(counts(run(KICK, [pl(1000, 36), pl(1004, 38, 40)]))).toEqual([1, 0]);
    // C at 1000, a soft E 4 ms after with no E written: an extra on keys.
    expect(counts(run([ex(1000, 60)], [pl(1000, 60), pl(1004, 64, 40)]))).toEqual([1, 0]);
  });

  test('live grading drops the same hits as the whole-take judge (the drum-crosstalk-voices case)', () => {
    // The case's notes as they arrive (tests/fixtures/practice/drum-crosstalk-voices): kicks, snares (one +30),
    // hats (the first soft at 5), the player's crosstalk snares at kick + 4 and tom at 2886.
    const expected = exs([
      [0, 36], [960, 36], [1920, 36], [2880, 36], [480, 38], [1440, 38], [2400, 38], [3360, 38],
      ...[0, 480, 960, 1440, 1920, 2400, 2880, 3360].map((t) => [t, 42] as [number, number]),
    ]);
    const played = [
      pl(0, 36, 120), pl(4, 38, 36), pl(5, 42, 40), pl(480, 38), pl(480, 42, 80), pl(960, 36, 120), pl(960, 42, 80), pl(964, 38, 36),
      pl(1440, 42, 80), pl(1470, 38), pl(1920, 36, 120), pl(1920, 42, 80), pl(1924, 38, 36), pl(2400, 38), pl(2400, 42, 80),
      pl(2880, 36, 127), pl(2880, 42, 80), pl(2884, 38, 38), pl(2886, 45, 76), pl(3360, 38), pl(3360, 42, 80),
    ];
    const whole = drums(expected, played, { barStarts: [0, 1920] });
    const live = new LiveJudge(expected, { strictness: 'normal', latencyMs: 0, drums: true });
    for (const p of played) live.add(p);
    expect(expected.map((e) => live.grade(e.id))).toEqual(whole.notes.map((n) => ({ grade: n.grade, offsetMs: n.offsetMs })));
    expect(live.extras().map((x) => [x.t, x.key])).toEqual(whole.extras.map((x) => [x.t, x.key]));
    // Hand values (fixture comments): 15 On, 1 Close, the tom the one extra, the 4 crosstalk snares filtered.
    expect(whole.summary.grades).toEqual({ on: 15, close: 1, off: 0, missed: 0 });
    expect(whole.extras.map((x) => [x.t, x.key])).toEqual([[2886, 45]]);
    expect(whole.filtered.map((x) => x.t)).toEqual([4, 964, 1924, 2884]);
  });

  test('live, a note arriving after a later-stamped one (two ports): graded as the whole-take judge', () => {
    // Kick 36 and hat 42 written at 0, snare 38 at 480. Arrival: kick 0 (120), snare 9 (20), hat 5 (40). In time order
    // the hat at 5 is kept (a hat is written within 45 ms of it); the snare at 9 is 9 ms after the kick (> 8) but 4 ms
    // after the hat at 20 ≤ 50 % of 40, no snare written within 45 ms: crosstalk, dropped. Kick On 0, hat On +5, the
    // snare at 480 missed, no extra.
    const expected = exs([[0, 36], [0, 42], [480, 38]]);
    const played = [pl(0, 36, 120), pl(9, 38, 20), pl(5, 42, 40)];
    const whole = drums(expected, played);
    expect(whole.notes.map((n) => [n.grade, n.offsetMs])).toEqual([['on', 0], ['on', 5], ['missed', null]]);
    expect(whole.extras).toEqual([]);
    expect(whole.filtered.map((x) => [x.t, x.key])).toEqual([[9, 38]]);
    const live = new LiveJudge(expected, { strictness: 'normal', latencyMs: 0, drums: true });
    for (const p of played) live.add(p);
    expect([0, 1, 2].map((id) => live.grade(id))).toEqual([{ grade: 'on', offsetMs: 0 }, { grade: 'on', offsetMs: 5 }, null]);
    expect(live.extras()).toEqual([]);
  });
});

describe('latency calibration (§9.6): applied once and only once', () => {
  const expected = exs([[0, 60], [500, 62], [1000, 64]]);
  const raw = [pl(23, 60), pl(540, 62), pl(1013, 64)];

  test('judging raw with latency equals judging an already-corrected take with latency 0', () => {
    const corrected = raw.map((p) => ({ ...p, t: p.t - 23 }));
    const a = judge(expected, calibrate(raw, 23), opts);
    const b = judge(expected, calibrate(corrected, 0), opts);
    expect(a.notes.map((n) => n.offsetMs)).toEqual([0, 17, -10]);
    expect(a.notes).toEqual(b.notes);
    expect(a.summary).toEqual(b.summary);
  });

  test('it cannot be applied twice through the API', () => {
    const once = calibrate(raw, 23);
    // @ts-expect-error a calibrated take is not raw notes
    expect(() => calibrate(once, 23)).toThrow(TypeError);
    // @ts-expect-error the judge only takes a calibrated take
    expect(() => judge(expected, raw, opts)).toThrow(TypeError);
    // A copy of a calibrated take is not calibrated.
    expect(() => judge(expected, { ...once }, opts)).toThrow(TypeError);
    // Slicing keeps it calibrated once.
    expect(judge(expected, sliceTake(once, -Infinity, Infinity), opts).notes).toEqual(judge(expected, once, opts).notes);
  });

  test('the notes of a calibrated or sliced take cannot be calibrated again', () => {
    const once = calibrate([pl(1030, 60)], 30);
    expect(() => calibrate(once.notes, 30)).toThrow(TypeError);
    expect(() => calibrate(sliceTake(once, -Infinity, Infinity).notes, 30)).toThrow(TypeError);
  });

  test('a copy of calibrated notes, or raw notes mixed with one, cannot be calibrated again', () => {
    const once = calibrate([pl(1030, 60)], 30);
    expect(() => calibrate(once.notes.slice(), 30)).toThrow(TypeError);
    expect(() => calibrate([pl(2000, 62), ...once.notes], 30)).toThrow(TypeError);
  });

  test('the raw notes are not changed', () => {
    calibrate(raw, 23);
    expect(raw[0].t).toBe(23);
  });
});

describe('against the grid (§6.1)', () => {
  const tempoMap = [{ at: 0, bpm: 125 }]; // 16th = 120 ms, 8th = 240, eighth triplet = 160
  const grid = (played: PlayedNote[], subdivision: '8th' | '16th' | 'triplet', strictness?: 'strict') =>
    judgeGrid(calibrate(played, 0), { ...opts, tempoMap, subdivision, strictness });

  test('live, a note arriving after a later-stamped one (two ports): graded as the whole-take judge', () => {
    // Snare hits stamped 5 and 0 arrive in that order. In time order the hit at 0 is kept, On the line at 0; the one at
    // 5 is 5 ms after it on the same key (≤ 8): a double trigger, dropped.
    const played = [pl(5, 38), pl(0, 38)];
    const whole = grid(played, '16th');
    expect(whole.notes.map((n) => [n.played!.t, n.grade])).toEqual([[0, 'on']]);
    expect(whole.filtered.map((n) => n.t)).toEqual([5]);
    const live = new LiveGrid({ strictness: 'normal', latencyMs: 0, subdivision: '16th', bpm: 125 });
    for (const p of played) live.add(p);
    expect(live.graded).toEqual([{ t: 0, key: 38, grade: 'on' }]);
  });

  test('nearest line, ties to the earlier line', () => {
    expect(nearestGridLine(170, '16th', tempoMap).t).toBe(120);
    expect(nearestGridLine(180, '16th', tempoMap).t).toBe(120);
    expect(nearestGridLine(181, '16th', tempoMap).t).toBe(240);
    expect(nearestGridLine(300, 'triplet', tempoMap).t).toBe(320);
    expect(nearestGridLine(300, '8th', tempoMap).t).toBe(240);
  });

  test('follows a tempo change', () => {
    // 125 BPM for one quarter (480 ticks = 480 ms), then 62.5 BPM: a 16th (120 ticks) lasts 240 ms.
    const map = [{ at: 0, bpm: 125 }, { at: 480, bpm: 62.5 }];
    expect(nearestGridLine(700, '16th', map).t).toBe(720);
  });

  test('no misses or extras and no Notes %; score is 100 × average credit', () => {
    // Lines 0, 120, 240, 360. Offsets 0, +30 (close), −50 (off: 360 is nearer than 240), +10 (on):
    // credit 1 + 0.7 + 0.4 + 1 = 3.1; 100 × 3.1 / 4 = 77.5.
    const r = grid([pl(0), pl(150), pl(310), pl(370)], '16th');
    expect(r.notes.map((n) => n.offsetMs)).toEqual([0, 30, -50, 10]);
    expect(r.summary.extras).toBe(0);
    expect(r.summary.score).toBeCloseTo(77.5, 10);
    expect(r.summary.notesPct).toBeNull();
  });

  test('a note further than the Off window from every line gets no credit', () => {
    // 8ths at Strict: Off window 54; 120 ms from both 0 and 240 → earlier line, offset 120.
    const r = grid([pl(120)], '8th', 'strict');
    expect(r.notes[0].grade).toBe('missed');
    expect(r.summary.score).toBe(0);
  });

  test('bars and beats of grid lines', () => {
    const r = grid([pl(1920 + 600)], '8th');
    // 2520 ms = tick 2520 = 10.5 eighths: a tie, so the line at 2400, which is bar 2 (from 1920), beat 2.
    expect(r.notes[0].expected.t).toBe(2400);
    expect(r.notes[0].expected.bar).toBe(2);
    expect(r.notes[0].expected.beatPos).toBe(2);
  });
});

describe('aggregates', () => {
  // Bar 1: two notes on time; bar 2: one 30 late, one missed, an extra; bar 3: one 10 early.
  const expected = exs([[0, 60, 1], [480, 62, 1], [1920, 60, 2], [2400, 62, 2], [3840, 64, 3]]);
  const played = [pl(0, 60, 100), pl(480, 62, 80), pl(1950, 60, 60), pl(2000, 65, 40), pl(3830, 64, 90)];
  const r = run(expected, played, { barStarts: [0, 1920, 3840] });

  test('per bar', () => {
    expect(perBar(r)).toEqual([
      { bar: 1, expected: 2, matched: 2, missed: 0, extras: 0, credit: 2, meanOffsetMs: 0, early: 0, late: 0 },
      { bar: 2, expected: 2, matched: 1, missed: 1, extras: 1, credit: 0.7, meanOffsetMs: 30, early: 0, late: 1 },
      { bar: 3, expected: 1, matched: 1, missed: 0, extras: 0, credit: 1, meanOffsetMs: -10, early: 1, late: 0 },
    ]);
  });

  test('per key', () => {
    const k = perKey(r);
    expect(k.map((x) => [x.key, x.expected, x.matched, x.missed, x.extras, x.pushPullMs, x.meanVelocity])).toEqual([
      [60, 2, 2, 0, 0, 15, 80],
      [62, 2, 1, 1, 0, 0, 80],
      [64, 1, 1, 0, 0, -10, 90],
      [65, 0, 0, 0, 1, null, 40],
    ]);
    // Key 60: offsets 0 and 30 → SD 15.
    expect(k[0].spreadMs).toBe(15);
  });

  test('worst bars', () => {
    // Bar scores: 100, 100 × 0.7 / 3 = 23.33, 100. Two-bar windows: 1–2 = 2.7 / 5 = 54, 2–3 = 1.7 / 4 = 42.5.
    expect(worstBars(r, 1).map((b) => [b.from, b.to, b.missed, b.extras, b.meanOffsetMs])).toEqual([[2, 2, 1, 1, 30]]);
    const two = worstBars(r, 2, 3);
    expect(two.map((b) => [b.from, b.to])).toEqual([[2, 3]]);
    expect(two[0].score).toBeCloseTo(42.5, 10);
    // A take shorter than n bars gives one range over all of it.
    expect(worstBars(r, 8).map((b) => [b.from, b.to])).toEqual([[1, 3]]);
    expect(() => worstBars(r, 0)).toThrow(RangeError);
  });

  test('chord spreads: first to last played note of notes sharing a time', () => {
    const c = run(exs([[0, 60], [0, 64], [0, 67], [1000, 60], [1000, 64]]), [pl(0, 60), pl(12, 64), pl(25, 67), pl(1003, 60)]);
    expect(chordSpreads(c, 'drums')).toEqual([]);
    expect(chordSpreads(c, 'keys')).toEqual([{ t: 0, bar: 1, spreadMs: 25 }, { t: 1000, bar: 1, spreadMs: null }]);
  });
});
