/** The notation view's pure parts (proposal §7.2, §16): placing played notes on the score, cursor, scroll, fallback. */
import { describe, expect, test } from 'vitest';
import { msToTick } from '@miditools/core';
import { defaultDrumMap } from '@miditools/notation';
import { engraver } from '../../../tests/helpers';
import { defaultRoles, partNotes, readSong } from '../src/song';
import {
  NOTATION_MAX_NOTES,
  anchorsFrom,
  keyPlace,
  notationFallback,
  partScore,
  placeNotes,
  scoreLayout,
  scrollFor,
  staffStep,
  timingTick,
  worstStatus,
  xAt,
  type ScoreNote,
} from '../src/view/notation';
import { conductor, note, practiceCases, smf } from './fixtures.build';

const sn = (id: string, tick: number, pitch: number): ScoreNote => ({ id, tick, ms: tick, pitch, staff: 0 });
const keys = { drum: false, drumMap: defaultDrumMap() };

describe('placing played notes on the written score', () => {
  test('each note takes the nearest written note of its pitch within an eighth', () => {
    const notes = [sn('a', 0, 60), sn('b', 480, 62), sn('c', 480, 64)];
    // 64 at 470 sits on c (10 ticks away), not b (another pitch); 60 at 2000 is 2000 ticks from a: no place.
    expect(placeNotes([{ tick: 10, key: 60 }, { tick: 470, key: 64 }, { tick: 2000, key: 60 }], { ...keys, notes })).toEqual(['a', 'c', null]);
  });

  test('the tolerance is inclusive at an eighth (240 ticks) and excludes beyond it', () => {
    const notes = [sn('a', 0, 60)];
    expect(placeNotes([{ tick: 240, key: 60 }], { ...keys, notes })).toEqual(['a']);
    expect(placeNotes([{ tick: 241, key: 60 }], { ...keys, notes })).toEqual([null]);
  });

  test('repeated notes each take their own; a trill written as one note takes all of its played notes', () => {
    expect(placeNotes([{ tick: 120, key: 60 }, { tick: 0, key: 60 }], { ...keys, notes: [sn('a', 0, 60), sn('b', 120, 60)] })).toEqual(['b', 'a']);
    expect(placeNotes([{ tick: 0, key: 72 }, { tick: 60, key: 72 }], { ...keys, notes: [sn('t', 0, 72)] })).toEqual(['t', 't']);
  });

  test('drums: keys of one drum-map voice share its written note; other voices do not', () => {
    // General MIDI map: 42 and 44 are both the hi-hat; 38 is the snare.
    const layout = { drum: true, drumMap: defaultDrumMap(), notes: [sn('h', 0, 42)] };
    expect(placeNotes([{ tick: 0, key: 44 }, { tick: 0, key: 38 }], layout)).toEqual(['h', null]);
  });

  test('the worst status shows when several played notes share a written note', () => {
    expect(worstStatus('on', 'close')).toBe('close');
    expect(worstStatus('missed', 'on')).toBe('missed');
    expect(worstStatus('pending', 'on')).toBe('on');
    expect(worstStatus('off', 'close')).toBe('off');
  });

  test('early or late ticks only for Close and Off hits, from the sign of the offset', () => {
    expect(timingTick('close', 30)).toBe('late');
    expect(timingTick('off', -60)).toBe('early');
    expect(timingTick('on', 10)).toBeNull();
    expect(timingTick('missed', null)).toBeNull();
    expect(timingTick('pending', null)).toBeNull();
  });
});

describe('the score of the part', () => {
  test('a tied note is one written note; bars and notes in ms of the piece', () => {
    // 125 BPM (one tick = 1 ms): four quarters in bar 1, then G4 held two whole bars (tied over the barline).
    const bytes = smf([conductor(), [...note(0, 470, 60), ...note(480, 470, 62), ...note(960, 470, 64), ...note(1440, 470, 65), ...note(1920, 3840, 67)]]);
    const song = readSong(bytes, 'tie.mid');
    const roles = defaultRoles(song.rows);
    const score = partScore(song, roles, false);
    const layout = scoreLayout(score, song.tempo);
    expect(layout.notes.map((n) => [n.ms, n.pitch])).toEqual([
      [0, 60],
      [480, 62],
      [960, 64],
      [1440, 65],
      [1920, 67],
    ]);
    expect(layout.barMs.slice(0, 3)).toEqual([0, 1920, 3840]);
    expect(layout.clefs).toEqual(['treble']);
    const part = partNotes(song, roles).map((n) => ({ tick: msToTick(n.t, song.tempo), key: Number(n.key) }));
    const ids = placeNotes(part, layout);
    expect(new Set(ids).size).toBe(5);
    expect(ids).not.toContain(null);
  });

  test('scale-late: one treble staff, all 16 notes placed, every place an element of the engraved score', async () => {
    const song = readSong(practiceCases['scale-late'].input(), 'scale-late.mid');
    const roles = defaultRoles(song.rows);
    const score = partScore(song, roles, false);
    const layout = scoreLayout(score, song.tempo);
    // B3 to C6 (59–84): 16 notes over two octaves is not a grand staff (notation proposes one past 2.5 octaves).
    expect(layout.clefs).toEqual(['treble']);
    const part = partNotes(song, roles).map((n) => ({ tick: msToTick(n.t, song.tempo), key: Number(n.key) }));
    const ids = placeNotes(part, layout);
    expect(ids.filter((x) => x !== null)).toHaveLength(16);
    expect(new Set(ids).size).toBe(16);
    const svg = (await engraver()).render(score, { pageSize: 'A4', view: 'scroll' }).pages[0];
    for (const id of ids) expect(svg).toContain(`data-id="${id}"`);
  });

  test('a part over two and a half octaves gets a grand staff', () => {
    // 16 eighths alternating C2 and C6 (36 / 84): 48 semitones between the 10th and 90th percentile.
    const notes = Array.from({ length: 16 }, (_, i) => note(240 * i, 200, i % 2 ? 84 : 36)).flat();
    const song = readSong(smf([conductor(), notes]), 'wide.mid');
    const layout = scoreLayout(partScore(song, defaultRoles(song.rows), false), song.tempo);
    expect(layout.clefs).toEqual(['treble', 'bass']);
  });

  test('drums: a drum staff, every note of the groove placed (a flam shares its snare)', () => {
    const song = readSong(practiceCases['drum-groove-flams-crosstalk'].input(), 'drums.mid');
    const roles = defaultRoles(song.rows);
    const layout = scoreLayout(partScore(song, roles, true), song.tempo);
    expect(layout.drum).toBe(true);
    expect(layout.clefs).toEqual(['perc']);
    const part = partNotes(song, roles).map((n) => ({ tick: msToTick(n.t, song.tempo), key: Number(n.key) }));
    // 16 hats, 4 kicks, 6 snares (two of them flam graces 20 ms before their snare).
    expect(part).toHaveLength(26);
    expect(placeNotes(part, layout).filter((x) => x !== null)).toHaveLength(26);
  });
});

describe('cursor and scroll', () => {
  const anchors = [
    { ms: 0, x: 100 },
    { ms: 500, x: 200 },
    { ms: 1000, x: 400 },
  ];
  test('x is linear between anchors and held before the first and after the last', () => {
    expect(xAt(anchors, -100)).toBe(100);
    expect(xAt(anchors, 250)).toBe(150);
    expect(xAt(anchors, 750)).toBe(300);
    expect(xAt(anchors, 1000)).toBe(400);
    expect(xAt(anchors, 2000)).toBe(400);
    expect(xAt([], 10)).toBe(0);
  });

  test('anchors: the leftmost x per time, and none that would go back', () => {
    expect(
      anchorsFrom([
        { ms: 0, x: 105 },
        { ms: 0, x: 100 },
        { ms: 500, x: 90 },
        { ms: 1000, x: 300 },
      ]),
    ).toEqual([
      { ms: 0, x: 100 },
      { ms: 1000, x: 300 },
    ]);
  });

  test('the cursor stays a third from the left, within the score', () => {
    // 600 px wide: a third is 200 px.
    expect(scrollFor(700, 600, 3000)).toBe(500);
    expect(scrollFor(100, 600, 3000)).toBe(0);
    expect(scrollFor(2900, 600, 3000)).toBe(2400);
    expect(scrollFor(300, 600, 500)).toBe(0);
  });
});

describe('where a played key is written', () => {
  test('steps above the bottom line per clef', () => {
    // Treble: bottom line E4 (64), G4 on the second line, C4 one ledger line below, F5 the top line.
    expect([64, 67, 60, 77].map((p) => staffStep(p, 'treble'))).toEqual([0, 2, -2, 8]);
    // Bass: bottom line G2 (43), top line A3 (57).
    expect([43, 57].map((p) => staffStep(p, 'bass'))).toEqual([0, 8]);
  });

  test('a grand staff splits at middle C; drums go by their drum-map position', () => {
    const grand = { clefs: ['treble', 'bass'] as const, drum: false, drumMap: defaultDrumMap() };
    expect(keyPlace({ ...grand, clefs: [...grand.clefs] }, 60)).toEqual({ staff: 0, step: -2 });
    expect(keyPlace({ ...grand, clefs: [...grand.clefs] }, 59)).toEqual({ staff: 1, step: 9 });
    const drums = { clefs: ['perc' as const], drum: true, drumMap: defaultDrumMap() };
    // Snare at position 5, closed hi-hat 9; a key the map lacks at the fallback position 4.
    expect([38, 42, 99].map((k) => keyPlace(drums, k).step)).toEqual([5, 9, 4]);
  });
});

describe('falling back to falling notes', () => {
  test('a reason when there is no file, too many notes, an engraving error or too few notes placed', () => {
    expect(notationFallback({ song: true, notes: 16, placed: 16 })).toBeNull();
    expect(notationFallback({ song: false, notes: 0 })).toMatch(/MIDI file/);
    expect(notationFallback({ song: true, notes: NOTATION_MAX_NOTES })).toBeNull();
    expect(notationFallback({ song: true, notes: 3001 })).toContain('3001 notes');
    expect(notationFallback({ song: true, notes: 16, error: 'bad MEI' })).toContain('bad MEI');
    // 90 % must be placed: 9 of 10 is enough, 8 of 10 is not.
    expect(notationFallback({ song: true, notes: 10, placed: 9 })).toBeNull();
    expect(notationFallback({ song: true, notes: 10, placed: 8 })).toContain('Only 8 of the part’s 10 notes');
  });
});
