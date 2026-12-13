/** Reading parts and performances from MIDI files. */
import { describe, expect, test } from 'vitest';
import { barStarts, expectedNotes, playedFromMessages, takeEvents } from '../src/files';
import { conductor, note, practiceCases, smf } from './fixtures.build';

describe('files', () => {
  const c = practiceCases['drum-groove-flams-crosstalk'];
  test('takeEvents turns ticks into ms through the tempo map', () => {
    // Loop take: 100 BPM for the first pass (600 ms per quarter), so tick 240 is 300 ms and tick 3840 is 4800 ms.
    const ev = takeEvents(practiceCases['loop-speed-trainer'].take()).filter((e) => e.data[0] === 0x90);
    expect(ev.slice(0, 2).map((e) => e.t)).toEqual([0, 300]);
    // Pass 1 has 15 notes: the 16th note-on starts pass 2.
    expect(ev[15].t).toBe(4800);
  });

  test('expectedNotes and barStarts read the part', () => {
    const e = expectedNotes(c.input());
    expect(e.length).toBe(26);
    expect(e.filter((n) => n.key === 38).map((n) => [n.t, n.bar, n.beatPos])).toEqual([
      [480, 1, 2],
      [1420, 1, 3.9583333333333335],
      [1440, 1, 4],
      [2400, 2, 2],
      [3340, 2, 3.9583333333333335],
      [3360, 2, 4],
    ]);
    expect(expectedNotes(c.input(), { channels: [0] })).toEqual([]);
    expect(barStarts(c.input())).toEqual([0, 1920]);
  });

  test('expectedNotes keeps one note for a unison doubled in two tracks', () => {
    const bytes = smf([conductor(), note(0, 100, 60), [...note(0, 100, 60), ...note(0, 100, 64)]]);
    expect(expectedNotes(bytes).map((n) => [n.id, n.t, n.key, n.track])).toEqual([
      [0, 0, 60, 1],
      [1, 0, 64, 2],
    ]);
  });

  test('playedFromMessages keeps note-ons only', () => {
    expect(playedFromMessages([{ t: 1, data: [0x90, 60, 0] }, { t: 2, data: [0x80, 60, 0] }, { t: 3, data: [0x99, 36, 50] }])).toEqual([{ t: 3, key: 36, velocity: 50 }]);
  });
});
