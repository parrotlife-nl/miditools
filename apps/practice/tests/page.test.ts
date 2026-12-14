/**
 * The page's pure parts: the part bar model (rows, roles, expected notes, drum lanes), the falling-notes geometry,
 * the take panel's words, and the demo take. Every expected value is worked out by hand in the comment next to it.
 */
import { VERDICT_EXPLANATIONS, type DeviceProfile } from '@miditools/core';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { LiveJudge, calibrate, judge, type ExpectedNote, type PlayedNote, type TakeResult } from '../src/judge';
import { demoTake } from '../src/sim/demotake';
import { defaultRoles, drumLanes, partNotes, playsDrums, readSong, rowName } from '../src/song';
import { EXPLAIN, barShades, pushPullText, rangeSize, takeReport } from '../src/take/report';
import { GRADE_MARK, NOTE_STYLE, trackPattern } from '../src/view/falling';
import { fitRange, keyboard, lanes, mix, noteRect, timeY } from '../src/view/geometry';
import { conductor, note, smf } from './fixtures.build';

type Ev = Parameters<typeof smf>[0][number][number];
const path = (rel: string) => decodeURIComponent(new URL(rel, import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
/** General MIDI's name for program 33, read from the profile itself: the wording is the profile's. */
const GM_PROGRAM_33 = (JSON.parse(readFileSync(path('../../../profiles/general-midi/general-midi.json'), 'utf8')).programs as { program: number; name: string }[]).find(
  (p) => p.program === 33,
)!.name;
const trackName = (text: string): Ev => [0, { meta: true, type: 'trackName', text }];

describe('part bar model', () => {
  // 125 BPM, 480 PPQ: one tick is one ms.
  const file = smf([
    conductor(),
    [trackName('Piano'), ...note(0, 240, 60), ...note(480, 240, 64)],
    [trackName('Kit'), ...note(0, 30, 36, 100, 9), ...note(480, 30, 38, 100, 9), ...note(960, 30, 36, 100, 9)],
    // A track with a program change only: a row without notes.
    [[0, { type: 'programChange', channel: 2, programNumber: 33 }]],
  ]);
  const song = readSong(file, 'a.mid');

  test('one row per track and channel with channel messages, named from the file', () => {
    expect(song.rows.map((r) => [r.id, r.name, r.drums, r.notes])).toEqual([
      ['1:0', 'Piano', false, 2],
      ['2:9', 'Kit', true, 3],
      ['3:2', GM_PROGRAM_33, false, 0],
    ]);
    expect(song.hasTempo).toBe(true);
    expect(song.tempo[0].bpm).toBe(125);
    expect(song.meter).toEqual({ count: 4, unit: 4 });
    // Last note: the kick at 960 for 30 ms.
    expect(song.durationMs).toBe(990);
    expect(song.notes.filter((n) => n.row === '1:0').map((n) => [n.t, n.end, n.key])).toEqual([
      [0, 240, 60],
      [480, 720, 64],
    ]);
  });

  test('the first track with notes that is not drums plays; other tracks with notes back; empty ones are muted', () => {
    expect(defaultRoles(song.rows)).toEqual({ '1:0': 'play', '2:9': 'backing', '3:2': 'mute' });
    expect(playsDrums(song.rows, defaultRoles(song.rows))).toBe(false);
    expect(playsDrums(song.rows, { '1:0': 'mute', '2:9': 'play', '3:2': 'mute' })).toBe(true);
    // A drums-only file plays its drums.
    const drums = readSong(smf([conductor(), [trackName('Kit'), ...note(0, 30, 36, 100, 9)]]), 'd.mid');
    expect(defaultRoles(drums.rows)).toEqual({ '1:9': 'play' });
  });

  test('the expected notes are those of the rows you play; a unison in two played rows is one note', () => {
    expect(partNotes(song, defaultRoles(song.rows)).map((n) => [n.id, n.t, n.key, n.bar])).toEqual([
      [0, 0, 60, 1],
      [1, 480, 64, 1],
    ]);
    expect(partNotes(song, { '1:0': 'mute', '2:9': 'mute', '3:2': 'play' })).toEqual([]);
    const doubled = readSong(smf([conductor(), [trackName('A'), ...note(0, 240, 60)], [trackName('B'), ...note(0, 240, 60), ...note(240, 240, 62)]]), 'u.mid');
    expect(partNotes(doubled, { '1:0': 'play', '2:0': 'play' }).map((n) => [n.id, n.t, n.key])).toEqual([
      [0, 0, 60],
      [1, 240, 62],
    ]);
  });

  test('a file without a tempo plays at 120 BPM', () => {
    const plain = readSong(smf([[...note(480, 240, 60)]]), 'p.mid');
    expect(plain.hasTempo).toBe(false);
    expect(plain.tempo[0].bpm).toBe(120);
    // At 120 BPM a quarter (480 ticks) is 500 ms.
    expect(plain.notes[0].t).toBe(500);
  });

  test('a track with several channels names each; drums and empty tracks get names of their own', () => {
    expect(rowName('Piano', 0, 1, 5, true)).toBe('Piano · ch 2');
    expect(rowName('', 1, 9, undefined, false)).toBe('Drums');
    expect(rowName('', 3, 2, undefined, false)).toBe('Track 4');
  });

  test('drum lanes: one per voice played, in note order, named from the profile', () => {
    const profile = { voices: { kick: { name: 'K', note: 36, controls: [] }, snare: { name: 'S', note: 38, controls: [] } }, triggers: [] } as unknown as DeviceProfile;
    expect(drumLanes([42, 36, 38, 36], profile)).toEqual([
      { key: 36, name: 'K' },
      { key: 38, name: 'S' },
      { key: 42, name: 'Note 42' },
    ]);
  });
});

describe('falling-notes geometry', () => {
  test('the keyboard runs from the C below the part to the B above it, two octaves at least', () => {
    // The fixture scale: 59 (B3) … 84 (C6) → C3 (48) … B6 (95).
    expect(fitRange([59, 60, 72, 84])).toEqual([48, 95]);
    // 60 … 64 → C4 … B4 is one octave, grown to two: 60 … 83.
    expect(fitRange([60, 64])).toEqual([60, 83]);
    expect(fitRange([])).toEqual([60, 83]);
    // Near the top: 120 → 120 … 143, clamped to 127 and shifted down to keep 24 keys: 104 … 127.
    expect(fitRange([120])).toEqual([104, 127]);
  });

  test('white keys share the width; a black key is 0.6 wide, centred on the line between its neighbours', () => {
    // 60 … 71: 7 white keys across 700 px → 100 each; black 60, centred on x = 100, 200, 400, 500, 600.
    const k = keyboard(60, 71, 700);
    expect(k.map((c) => [c.key, c.x, c.w, c.black])).toEqual([
      [60, 0, 100, false],
      [61, 70, 60, true],
      [62, 100, 100, false],
      [63, 170, 60, true],
      [64, 200, 100, false],
      [65, 300, 100, false],
      [66, 370, 60, true],
      [67, 400, 100, false],
      [68, 470, 60, true],
      [69, 500, 100, false],
      [70, 570, 60, true],
      [71, 600, 100, false],
    ]);
    expect(lanes([36, 38, 42], 300).map((c) => [c.key, c.x, c.w])).toEqual([
      [36, 0, 100],
      [38, 100, 100],
      [42, 200, 100],
    ]);
  });

  test('a note sits on the hit line when due and rises with its length; off-view notes are not drawn', () => {
    const cols = new Map(keyboard(60, 71, 700).map((c) => [c.key, c]));
    // Look-ahead 2000 ms over 400 px: 1000 ms ahead is halfway up.
    expect(timeY(1000, 0, 2000, 400)).toBe(200);
    expect(timeY(0, 0, 2000, 400)).toBe(400);
    // t 1000–1500 on C4: y 200 (start) up to 100 (end); white key inset 2 px each side.
    expect(noteRect({ t: 1000, end: 1500, key: 60 }, cols, 0, 2000, 400, 400)).toEqual({ x: 2, y: 100, w: 96, h: 100 });
    // A note without length is drawn 6 px tall.
    expect(noteRect({ t: 1000, end: 1000, key: 60 }, cols, 0, 2000, 400, 400)).toEqual({ x: 2, y: 194, w: 96, h: 6 });
    // Black key: no inset.
    expect(noteRect({ t: 1000, end: 1500, key: 61 }, cols, 0, 2000, 400, 400)).toEqual({ x: 70, y: 100, w: 60, h: 100 });
    // Beyond the look-ahead, below the bottom, or on a key off the keyboard.
    expect(noteRect({ t: 2500, end: 2600, key: 60 }, cols, 0, 2000, 400, 400)).toBeNull();
    expect(noteRect({ t: 1000, end: 1500, key: 60 }, cols, 3000, 2000, 400, 400)).toBeNull();
    expect(noteRect({ t: 1000, end: 1500, key: 72 }, cols, 0, 2000, 400, 400)).toBeNull();
  });

  test('colours mix in sRGB', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#4ea1ff', '#e6e7e9', 0)).toBe('#4ea1ff');
    expect(mix('#4ea1ff', '#e6e7e9', 1)).toBe('#e6e7e9');
  });
});

describe('take panel', () => {
  const BARS = Array.from({ length: 13 }, (_, i) => i * 1920);
  const exp = (list: [t: number, key: number, bar: number][], track = 1): ExpectedNote[] => list.map(([t, key, bar], id) => ({ id, t, key, bar, track }));
  const pl = (t: number, key: number): PlayedNote => ({ t, key, velocity: 90 });
  const run = (e: ExpectedNote[], p: PlayedNote[], strictness: 'normal' | 'relaxed' = 'normal'): TakeResult =>
    judge(e, calibrate(p, 0), { drums: false, precisionFloorMs: 0, barStarts: BARS, strictness });
  const opts = { drums: false, nameOf: (k: number | string) => `key ${k}`, trackName: (t: number) => (t === 1 ? 'Keys' : `T${t}`), precisionFloorMs: 0 };

  // Two bars of eighths (8 per bar), keys 60 … 75.
  const eighths = exp(Array.from({ length: 16 }, (_, i) => [i * 240, 60 + i, i < 8 ? 1 : 2]));

  test('every note 30 ms late: Close everywhere, both bars named late', () => {
    const r = takeReport(run(eighths, eighths.map((e) => pl(e.t + 30, Number(e.key)))), opts);
    // 16 × 0.7 / 16 = 70; spread 0 over 16 samples: tight.
    expect(r.score).toBe('70');
    expect(r.notes).toBe('100%');
    expect(r.verdict).toEqual({ word: 'tight', label: 'Tight', explanation: VERDICT_EXPLANATIONS.tight, reason: expect.any(String) });
    expect(r.pushPull).toBe('30 ms behind');
    // Mean 30 > the On window (20): late.
    expect(r.worst).toEqual(['bar 1: late', 'bar 2: late']);
    expect(r.groupBy).toBe('track');
    expect(r.groups).toEqual([{ name: 'Keys', notes: 16, tightness: 'Tight', spread: '0.0 ms', pushPull: '30 ms behind' }]);
  });

  test('misses and extras: the bar is named with its counts', () => {
    // Bar 1 all on time; bar 2: only the first 4 played, plus 2 wrong notes on key 100.
    const played = [...eighths.slice(0, 12).map((e) => pl(e.t, Number(e.key))), pl(3000, 100), pl(3300, 100)];
    const result = run(eighths, played);
    const r = takeReport(result, opts);
    // Credit 12 ÷ (16 + 2) = 66.7 → 67; 12 of 16 played = 75 %.
    expect(r.score).toBe('67');
    expect(r.notes).toBe('75%');
    // 12 samples, fewer than the row's 16: short.
    expect(r.verdict.word).toBe('short');
    expect(r.verdict.label).toBe('Short');
    expect(r.pushPull).toBe('on the beat');
    // Bar 1 is perfect and left out.
    expect(r.worst).toEqual(['bar 2: 4 misses, 2 extra notes']);
    // Its "Loop these bars" button loops bar 2.
    expect(r.worstRanges).toEqual([{ from: 2, to: 2 }]);
    // Bar 2: credit 4 ÷ (8 + 2) = 40.
    expect(barShades(result, 3)).toEqual([
      { bar: 1, score: 100, missed: 0, label: 'Bar 1: 100' },
      { bar: 2, score: 40, missed: 4, label: 'Bar 2: 40, 4 misses' },
      { bar: 3, score: null, missed: 0, label: 'Bar 3: nothing to play' },
    ]);
  });

  test('early and late notes that cancel out: the bar names how many were Close or Off', () => {
    // Kick 30 ms early, snare 30 ms late: mean 0.
    const e = exp([
      [0, 36, 1],
      [480, 38, 1],
    ]);
    const r = takeReport(run(e, [pl(-30, 36), pl(510, 38)]), { ...opts, drums: true, nameOf: (k) => (k === 36 ? 'Kick' : 'Snare') });
    expect(r.worst).toEqual(['bar 1: 2 notes Close or Off']);
    expect(r.groupBy).toBe('voice');
    expect(r.groups).toEqual([
      { name: 'Kick', notes: 1, tightness: 'Short', spread: '0.0 ms', pushPull: '30 ms ahead' },
      { name: 'Snare', notes: 1, tightness: 'Short', spread: '0.0 ms', pushPull: '30 ms behind' },
    ]);
  });

  test('a piece of 12 bars or more is named in ranges of 4 bars', () => {
    expect(rangeSize(11)).toBe(1);
    expect(rangeSize(12)).toBe(4);
    // One note on beat 1 of each of 12 bars; bars 9–12 not played.
    const e = exp(Array.from({ length: 12 }, (_, i) => [i * 1920, 60, i + 1]));
    const r = takeReport(run(e, e.slice(0, 8).map((x) => pl(x.t, 60))), opts);
    // Ranges 6–9 (75), 7–10 (50), 8–11 (25) overlap 9–12 (0), the worst.
    expect(r.worst).toEqual(['bars 9–12: 4 misses']);
  });

  test('nothing matched: no timing to judge', () => {
    const r = takeReport(run(eighths.slice(0, 2), []), opts);
    expect(r.score).toBe('0');
    expect(r.verdict.word).toBeNull();
    expect(r.pushPull).toBe('–');
  });

  test('push/pull in musician words', () => {
    expect(pushPullText(-12.4)).toBe('12 ms ahead');
    expect(pushPullText(0.4)).toBe('on the beat');
    expect(pushPullText(30)).toBe('30 ms behind');
    expect(pushPullText(null)).toBe('–');
  });
});

describe('demo take', () => {
  const e: ExpectedNote[] = [
    { id: 0, t: 1000, key: 38, bar: 1 },
    { id: 1, t: 1001, key: 38, bar: 1 },
    { id: 2, t: 2000, key: 36, bar: 2 },
  ];

  test('a note-on and a note-off per note, on channel 10 for drums, the same every time', () => {
    const take = demoTake(e, true);
    expect(take).toHaveLength(6);
    expect(take.filter((x) => x.data[0] === 0x99)).toHaveLength(3);
    expect(take.filter((x) => x.data[0] === 0x89)).toHaveLength(3);
    expect(demoTake(e, true)).toEqual(take);
  });

  test('a note never falls within the retrigger filter (8 ms) of the previous one on its key', () => {
    const ons = demoTake(e, true).filter((x) => x.data[0] === 0x99 && x.data[1] === 38).map((x) => x.t);
    expect(ons[1] - ons[0]).toBeGreaterThan(8);
  });
});

describe('grade marks and track patterns', () => {
  test('every grade has its own mark, so none rests on colour alone', () => {
    expect(GRADE_MARK).toEqual({ pending: 'pending', on: 'fill', close: 'tick', off: 'hollow', missed: 'cross' });
    expect(new Set(Object.values(GRADE_MARK)).size).toBe(5);
  });

  test('a note still to play and an Off note differ in shape: a solid block with its hit edge against a ring', () => {
    expect(NOTE_STYLE[GRADE_MARK.pending]).toEqual({ fill: 'dim', ring: 0, onset: true });
    expect(NOTE_STYLE[GRADE_MARK.off]).toEqual({ fill: 'none', ring: 2, onset: false });
  });

  test('played tracks get a pattern each, the first none', () => {
    expect([0, 1, 2, 3, 4].map(trackPattern)).toEqual(['none', 'diagonal', 'horizontal', 'vertical', 'none']);
  });

  test('the score’s explanation names the credits', () => {
    expect(EXPLAIN.score).toBe('Credit per note (On 1, Close 0.7, Off 0.4, missed 0) over all expected and extra notes, out of 100.');
  });
});

describe('live grading where windows touch', () => {
  const ex = (ts: number[]): ExpectedNote[] => ts.map((t, id) => ({ id, t, key: 72, bar: 1 }));
  const grades = (live: LiveJudge, n: number) => Array.from({ length: n }, (_, id) => live.grade(id));

  test('72 at 0 and 120, played −70 then 60: −70 pairs with 0, 60 with 120 (both Off)', () => {
    const live = new LiveJudge(ex([0, 120]), { strictness: 'normal', latencyMs: 0, drums: false });
    live.add({ t: -70, key: 72, velocity: 90 });
    live.add({ t: 60, key: 72, velocity: 90 });
    expect(grades(live, 2)).toEqual([
      { grade: 'off', offsetMs: -70 },
      { grade: 'off', offsetMs: -60 },
    ]);
  });

  test('72 at 0, 120, 240, played 60 and 180 on the midpoints: the earlier notes take them, 240 stays open', () => {
    // Every candidate is ±60; fewest options first, then the earlier expected note: 0 ← 60, 120 ← 180.
    const live = new LiveJudge(ex([0, 120, 240]), { strictness: 'normal', latencyMs: 0, drums: false });
    live.add({ t: 60, key: 72, velocity: 90 });
    live.add({ t: 180, key: 72, velocity: 90 });
    expect(grades(live, 3)).toEqual([{ grade: 'off', offsetMs: 60 }, { grade: 'off', offsetMs: 60 }, null]);
    expect(live.extras()).toEqual([]);
  });

  test('latency is subtracted once and a retrigger within 8 ms is dropped', () => {
    const live = new LiveJudge(ex([0]), { strictness: 'normal', latencyMs: 30, drums: false });
    live.add({ t: 30, key: 72, velocity: 90 });
    live.add({ t: 37, key: 72, velocity: 40 });
    expect(live.grade(0)).toEqual({ grade: 'on', offsetMs: 0 });
    expect(live.extras()).toEqual([]);
  });
});
