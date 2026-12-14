/**
 * The groove strip's figures (proposal §6.1, §10): mean offset and hits per step of the bar, per voice. Every expected
 * value is worked out by hand in the comment next to it. Tempo 125 BPM: a beat is 480 ms, a 16th 120 ms, an eighth
 * triplet 160 ms, a 4/4 bar 1920 ms.
 */
// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { calibrate, grooveSteps, judge, judgeGrid, stepGrid, type ExpectedNote, type PlayedNote } from '../src/judge';
import { grooveStrip, signedMs, stepText } from '../src/view/groovestrip';

const BEAT = 480;
const BAR = 1920;
/** An expected note at bar `bar`, beat position `beatPos` (1-based, in the meter's beats; 4/4 unless `beatMs` says). */
const at = (key: number, bar: number, beatPos: number, beatMs = BEAT, barMs = BAR): Omit<ExpectedNote, 'id'> => ({ t: (bar - 1) * barMs + (beatPos - 1) * beatMs, key, bar, beatPos });
const ids = (xs: Omit<ExpectedNote, 'id'>[]): ExpectedNote[] => xs.map((x, id) => ({ id, ...x }));
const play = (e: Omit<ExpectedNote, 'id'>, dt: number): PlayedNote => ({ t: e.t + dt, key: e.key, velocity: 100 });
const opts = { precisionFloorMs: 0, barStarts: [0, BAR, 2 * BAR] };
/** 16 steps, with `vals` at the given 1-based steps and null elsewhere. */
const only = (n: number, vals: Record<number, number>) => Array.from({ length: n }, (_, i) => vals[i + 1] ?? null);
const counts = (n: number, vals: Record<number, number>) => Array.from({ length: n }, (_, i) => vals[i + 1] ?? 0);

describe('grooveSteps on a part', () => {
  test('kick on every beat, 12 ms late, over 2 bars: steps 1, 5, 9, 13 = +12 with 2 hits each, the rest empty', () => {
    const part = [1, 2].flatMap((bar) => [1, 2, 3, 4].map((b) => at(36, bar, b)));
    const r = judge(ids(part), calibrate(part.map((e) => play(e, 12)), 0), opts);
    const g = grooveSteps(r);
    expect(g.grid).toBe('16th');
    expect(g.steps.map((s) => s.label)).toEqual(['1', '1e', '1&', '1a', '2', '2e', '2&', '2a', '3', '3e', '3&', '3a', '4', '4e', '4&', '4a']);
    expect(g.steps.filter((s) => s.beat).map((s) => s.label)).toEqual(['1', '2', '3', '4']);
    expect(g.voices).toHaveLength(1);
    expect(g.voices[0].key).toBe(36);
    expect(g.voices[0].offsets).toEqual(only(16, { 1: 12, 5: 12, 9: 12, 13: 12 }));
    expect(g.voices[0].hits).toEqual(counts(16, { 1: 2, 5: 2, 9: 2, 13: 2 }));
  });

  test('calibration is applied once: played 22 ms late with 10 ms of latency is +12', () => {
    const part = [1, 2, 3, 4].map((b) => at(36, 1, b));
    const r = judge(ids(part), calibrate(part.map((e) => play(e, 22)), 10), opts);
    expect(grooveSteps(r).voices[0].offsets).toEqual(only(16, { 1: 12, 5: 12, 9: 12, 13: 12 }));
  });

  test('swung hats written as triplets: triplet grid of 12 steps, on-beats 0 ms, swung notes +5', () => {
    // Per beat a note on the beat and one on its third triplet (beatPos b and b + 2/3): 8 notes, 4 on 16ths, 8 on
    // triplets → triplets. Steps: beat b's start is step 3(b−1)+1, its "let" 3(b−1)+3.
    const part = [1, 2, 3, 4].flatMap((b) => [at(42, 1, b), at(42, 1, b + 2 / 3)]);
    const played = part.map((e, i) => play(e, i % 2 ? 5 : 0));
    const r = judge(ids(part), calibrate(played, 0), opts);
    expect(stepGrid(r)).toBe('triplet');
    const g = grooveSteps(r);
    expect(g.grid).toBe('triplet');
    expect(g.steps.map((s) => s.label)).toEqual(['1', '1 trip', '1 let', '2', '2 trip', '2 let', '3', '3 trip', '3 let', '4', '4 trip', '4 let']);
    expect(g.voices[0].offsets.map((x) => (x === null ? null : Math.round(x * 1000) / 1000))).toEqual(only(12, { 1: 0, 3: 5, 4: 0, 6: 5, 7: 0, 9: 5, 10: 0, 12: 5 }));
    expect(g.voices[0].hits).toEqual(counts(12, { 1: 1, 3: 1, 4: 1, 6: 1, 7: 1, 9: 1, 10: 1, 12: 1 }));
  });

  test('a part on quarters only fits both grids equally: 16ths', () => {
    const part = [1, 2, 3, 4].map((b) => at(36, 1, b));
    expect(stepGrid(judge(ids(part), calibrate(part.map((e) => play(e, 0)), 0), opts))).toBe('16th');
  });

  test('a voice with misses: the step means only the hits played; a voice never played stays empty', () => {
    // Snare on 2 and 4 in bars 1 and 2: bar 1 beat 2 −6, bar 2 beat 2 −10 → step 5 = −8 (2 hits); bar 1 beat 4 −8,
    // bar 2 beat 4 not played → step 13 = −8 (1 hit). A crash on bar 1 beat 1, not played: its row is all empty.
    const snare = [at(38, 1, 2), at(38, 1, 4), at(38, 2, 2), at(38, 2, 4)];
    const crash = at(49, 1, 1);
    const played = [play(snare[0], -6), play(snare[1], -8), play(snare[2], -10)];
    const r = judge(ids([crash, ...snare].sort((a, b) => a.t - b.t)), calibrate(played, 0), opts);
    expect(r.summary.grades.missed).toBe(2);
    const g = grooveSteps(r);
    expect(g.voices.map((v) => v.key)).toEqual([38, 49]);
    expect(g.voices[0].offsets).toEqual(only(16, { 5: -8, 13: -8 }));
    expect(g.voices[0].hits).toEqual(counts(16, { 5: 2, 13: 1 }));
    expect(g.voices[1].offsets).toEqual(only(16, {}));
    expect(g.voices[1].hits).toEqual(counts(16, {}));
  });

  test('extra notes are not in the strip', () => {
    const part = [at(36, 1, 1)];
    const r = judge(ids(part), calibrate([play(part[0], 4), { t: 1000, key: 40, velocity: 90 }], 0), opts);
    expect(r.summary.extras).toBe(1);
    const g = grooveSteps(r);
    expect(g.voices.map((v) => v.key)).toEqual([36]);
    expect(g.voices[0].offsets).toEqual(only(16, { 1: 4 }));
  });

  test('6/8: beats are eighths, 12 sixteenth steps counted 1 & 2 & …; beat 4 is step 7', () => {
    // 6/8 at 125 BPM (quarter): an eighth is 240 ms, a bar 1440 ms. beatPos 4 = 3 eighths in = 1.5 quarters = 16th 6 → step 7.
    const part = [at(36, 1, 1, 240, 1440), at(38, 1, 4, 240, 1440)];
    const r = judge(ids(part), calibrate([play(part[0], 3), play(part[1], -4)], 0), { ...opts, barStarts: [0, 1440] });
    const g = grooveSteps(r, { meterOf: () => ({ count: 6, unit: 8 }) });
    expect(g.steps.map((s) => s.label)).toEqual(['1', '1&', '2', '2&', '3', '3&', '4', '4&', '5', '5&', '6', '6&']);
    expect(g.voices[0].offsets).toEqual(only(12, { 1: 3 }));
    expect(g.voices[1].offsets).toEqual(only(12, { 7: -4 }));
  });
});

describe('grooveSteps against the grid', () => {
  const tempoMap = [{ at: 0, bpm: 125 }];
  const grid = (played: PlayedNote[], subdivision: '8th' | '16th' | 'triplet') =>
    judgeGrid(calibrate(played, 0), { precisionFloorMs: 0, tempoMap, subdivision });
  const pl = (t: number, key = 42): PlayedNote => ({ t, key, velocity: 100 });

  test('16ths: each note at its nearest line, folded over the bars', () => {
    // 3 → line 0 (step 1, +3); 118 → 120 (step 2, −2); 244 → 240 (step 3, +4); 361 → 360 (step 4, +1);
    // 483 → 480 (step 5, +3); 1925 → 1920 = bar 2 beat 1 (step 1, +5). Step 1: (3 + 5) / 2 = 4, 2 hits.
    const g = grooveSteps(grid([pl(3), pl(118), pl(244), pl(361), pl(483), pl(1925)], '16th'), { grid: '16th' });
    expect(g.steps).toHaveLength(16);
    expect(g.voices[0].offsets).toEqual(only(16, { 1: 4, 2: -2, 3: 4, 4: 1, 5: 3 }));
    expect(g.voices[0].hits).toEqual(counts(16, { 1: 2, 2: 1, 3: 1, 4: 1, 5: 1 }));
  });

  test('triplets: 12 steps; 164 is the "trip" of beat 1 at +4, 805 the "let" of beat 2 at +5', () => {
    // 164 → line 160 (triplet 1 = step 2); 805 → line 800 (triplet 5 = step 6) → +5. Two keys: two voices.
    const g = grooveSteps(grid([pl(164), pl(805, 60)], 'triplet'), { grid: 'triplet' });
    expect(g.steps.map((s) => s.label).slice(0, 3)).toEqual(['1', '1 trip', '1 let']);
    expect(g.voices.map((v) => v.key)).toEqual([42, 60]);
    expect(g.voices[0].offsets).toEqual(only(12, { 2: 4 }));
    expect(g.voices[1].offsets).toEqual(only(12, { 6: 5 }));
  });

  test('8ths: 8 steps counted 1 & 2 & …', () => {
    const g = grooveSteps(grid([pl(245)], '8th'), { grid: '8th' });
    expect(g.steps.map((s) => s.label)).toEqual(['1', '1&', '2', '2&', '3', '3&', '4', '4&']);
    expect(g.voices[0].offsets).toEqual(only(8, { 2: 5 }));
  });
});

describe('grooveStrip', () => {
  const steps = [
    { label: '1', beat: true },
    { label: '1e', beat: false },
  ];
  const draw = () => {
    const el = document.createElement('div');
    grooveStrip(el, { steps, voices: [{ id: '36', label: 'Kick', offsets: [12, null], hits: [112, 0] }, { id: '38', label: 'Snare', offsets: [-30.4, 0.2], hits: [3, 1] }], toleranceMs: 20 });
    return el;
  };

  test('signed numbers and spoken text say the direction', () => {
    expect([signedMs(12), signedMs(-8.4), signedMs(0.4), signedMs(-0.4)]).toEqual(['+12', '−8', '0', '0']);
    expect(stepText(12, 112)).toBe('12 ms late, 112 hits');
    expect(stepText(-8, 1)).toBe('8 ms early, 1 hit');
    expect(stepText(0.3, 2)).toBe('on time, 2 hits');
    expect(stepText(null, 0)).toBe('no hits');
  });

  test('a table: voices as column headers, steps as row headers, one cell per step and voice', () => {
    const t = draw().querySelector('table')!;
    expect([...t.querySelectorAll('thead th')].map((x) => [x.textContent, x.getAttribute('scope')])).toEqual([['Step', 'col'], ['Kick', 'col'], ['Snare', 'col']]);
    const rows = [...t.querySelectorAll('tbody tr')];
    expect(rows.map((r) => [r.querySelector('th')!.textContent, r.querySelector('th')!.getAttribute('scope'), r.classList.contains('gs-beat')])).toEqual([['1', 'row', true], ['1e', 'row', false]]);
    const cells = rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.querySelector('.sr-only')!.textContent));
    expect(cells).toEqual([['12 ms late, 112 hits', '30 ms early, 3 hits'], ['no hits', 'on time, 1 hit']]);
  });

  test('a cell shows the signed ms and the hits; beyond the tolerance it is marked; the tick sits left when early', () => {
    const tds = [...draw().querySelectorAll('tbody td')] as HTMLElement[];
    // Kick step 1: +12 within ±20; tick at 50 + 12/40 × 50 = 65 %.
    expect(tds[0].querySelector('.gs-ms')!.textContent).toBe('+12');
    expect(tds[0].querySelector('.gs-hits')!.textContent).toBe('×112');
    expect(tds[0].classList.contains('gs-out')).toBe(false);
    expect((tds[0].querySelector('.gs-tick') as HTMLElement).style.left).toBe('65%');
    // Snare step 1: −30 beyond ±20: marked; tick at 50 − 30.4/40 × 50 = 12 %.
    expect(tds[1].querySelector('.gs-ms')!.textContent).toBe('−30');
    expect(tds[1].classList.contains('gs-out')).toBe(true);
    expect((tds[1].querySelector('.gs-tick') as HTMLElement).style.left).toBe('12%');
    // Kick step 2: empty.
    expect(tds[2].querySelector('.gs-ms')).toBeNull();
    expect(tds[2].textContent).toBe('no hits');
  });
});
