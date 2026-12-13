/**
 * The pack generator (apps/practice/packgen/) against music worked out by hand: scale and chord notes are spelled in
 * the comments, ticks are 480 per quarter (an 8th is 240, a 16th 120, a bar of 4/4 1920).
 */
import { readMidiFile } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { drumsPack } from '../packgen/drums';
import { arpeggioNotes, inversion, keysPack, scaleNotes } from '../packgen/keys';
import { renderPacks } from '../packgen/render';
import { timingPack } from '../packgen/timing';

/** Note-ons of a rendered file: [tick, key, channel], by track. */
function noteOns(bytes: Uint8Array, track: number): [number, number, number][] {
  const { file } = readMidiFile(bytes);
  return file.tracks[track].events.flatMap(({ tick, ev }) => (ev.type === 'noteOn' && ev.velocity > 0 ? [[tick, ev.noteNumber, ev.channel] as [number, number, number]] : []));
}
const exercise = (all: ReturnType<typeof keysPack>, file: string) => {
  const r = all.find((x) => x.exercise.file === file);
  if (!r) throw new Error(`no ${file}`);
  return r;
};

describe('scales', () => {
  test('D Dorian: D4 E F G A B C D5 and back down, in 8ths', () => {
    // D Dorian = D E F G A B C: D4 62, E4 64, F4 65, G4 67, A4 69, B4 71, C5 72, D5 74.
    const n = scaleNotes(2, 'dorian');
    expect(n.map((x) => x.key)).toEqual([62, 64, 65, 67, 69, 71, 72, 74, 72, 71, 69, 67, 65, 64, 62]);
    expect(n.map((x) => x.at)).toEqual([0, 240, 480, 720, 960, 1200, 1440, 1680, 1920, 2160, 2400, 2640, 2880, 3120, 3360]);
    // The last note is a quarter (480) less 24 ticks of air; the others an 8th less 24.
    expect(n[14].len).toBe(456);
    expect(n[0].len).toBe(216);
  });

  test('G harmonic minor starts on G3 and has F#', () => {
    // G A Bb C D Eb F#: G3 55, A3 57, Bb3 58, C4 60, D4 62, Eb4 63, F#4 66, G4 67.
    expect(scaleNotes(7, 'harmonic_minor').slice(0, 8).map((x) => x.key)).toEqual([55, 57, 58, 60, 62, 63, 66, 67]);
  });

  test('the file of Gb Lydian: its title, key and the notes on track 1', () => {
    const r = exercise(keysPack(), 'scales/g-flat-lydian.mid');
    expect(r.exercise.title).toBe('Gb Lydian mode');
    expect(r.exercise.key).toEqual({ tonic: 'Gb', mode: 'lydian' });
    // Gb Ab Bb C Db Eb F (5 flats; F# Lydian would need 7 sharps): Gb4 66, 68, 70, 72, 73, 75, 77, Gb5 78.
    expect(noteOns(r.midi, 1).slice(0, 8).map((x) => x[1])).toEqual([66, 68, 70, 72, 73, 75, 77, 78]);
  });

  test('tonics are spelled so no key needs more than six sharps or flats', () => {
    const tonics = (mode: string) => keysPack().filter((r) => r.exercise.tags.includes('scale') && r.exercise.key!.mode === mode).map((r) => r.exercise.key!.tonic);
    // Locrian: D# (4 sharps) not Eb (8 flats), A# (5 sharps) not Bb (7 flats).
    expect(tonics('locrian')).toEqual(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']);
    // Phrygian: D# (5 sharps) not Eb (7 flats); Bb Phrygian has 6 flats and stays.
    expect(tonics('phrygian')).toEqual(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']);
    // Lydian: Gb (5 flats) not F# (7 sharps); B Lydian has 6 sharps and stays.
    expect(tonics('lydian')).toEqual(['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']);
    expect(exercise(keysPack(), 'scales/d-sharp-locrian.mid').exercise.title).toBe('D# Locrian mode');
    expect(exercise(keysPack(), 'scales/a-sharp-locrian.mid').exercise.title).toBe('A# Locrian mode');
    expect(exercise(keysPack(), 'scales/d-sharp-phrygian.mid').exercise.title).toBe('D# Phrygian mode');
  });

  test('96 scales: 8 scales and modes in 12 keys', () => {
    expect(keysPack().filter((r) => r.exercise.tags.includes('scale'))).toHaveLength(96);
  });
});

describe('arpeggios', () => {
  test('inversions: C major first inversion is E G C, G7 second inversion is D F G B', () => {
    expect(inversion(60, [0, 4, 7], 1)).toEqual([64, 67, 72]);
    // G7 = G B D F on G3 (55); second inversion starts on D4: D4 62, F4 65, G4 67, B4 71.
    expect(inversion(55, [0, 4, 7, 10], 2)).toEqual([62, 65, 67, 71]);
    expect(inversion(55, [0, 4, 7, 10], 3)).toEqual([65, 67, 71, 74]);
  });

  test('C major arpeggio: each inversion up to its octave and back, then C4 as a half note', () => {
    const n = arpeggioNotes(60, [0, 4, 7]);
    // Bar 1 root position: C E G C' G E C; bar 2: E G C' E' C' G E; bar 3: G C' E' G' E' C' G; bar 4: C.
    expect(n.map((x) => x.key)).toEqual([60, 64, 67, 72, 67, 64, 60, 64, 67, 72, 76, 72, 67, 64, 67, 72, 76, 79, 76, 72, 67, 60]);
    expect(n.slice(7, 14).map((x) => x.at)).toEqual([1920, 2160, 2400, 2640, 2880, 3120, 3360]);
    expect(n[21]).toEqual({ at: 5760, len: 936, key: 60 });
  });

  test('a seventh chord fills each bar with 8 notes', () => {
    // Cmaj7 root position: C E G B C' B G E.
    expect(arpeggioNotes(60, [0, 4, 7, 11]).slice(0, 8).map((x) => x.key)).toEqual([60, 64, 67, 71, 72, 71, 67, 64]);
  });
});

describe('drums', () => {
  test('four on the floor: a kick on every beat of all 4 bars, on channel 10', () => {
    const r = drumsPack().find((x) => x.exercise.file === 'grooves/four-on-the-floor-1.mid')!;
    const kicks = noteOns(r.midi, 1).filter(([, key]) => key === 36);
    expect(kicks.map(([t]) => t)).toEqual([0, 480, 960, 1440, 1920, 2400, 2880, 3360, 3840, 4320, 4800, 5280, 5760, 6240, 6720, 7200]);
    expect(new Set(kicks.map(([, , ch]) => ch))).toEqual(new Set([9]));
    expect(r.exercise.part).toEqual({ track: 1, channel: 9 });
  });

  test('a shuffle puts the snare on beats 2 and 4 of the triplet grid', () => {
    const r = drumsPack().find((x) => x.exercise.file === 'grooves/shuffle-2.mid')!;
    // Triplet 8ths are 160 ticks: beat 2 is 480, beat 4 1440, then +1920 per bar.
    expect(noteOns(r.midi, 1).filter(([, key]) => key === 38).map(([t]) => t).slice(0, 4)).toEqual([480, 1440, 2400, 3360]);
  });

  test('a fill lands on a crash and a kick at bar 3, beat 1', () => {
    const r = drumsPack().find((x) => x.exercise.file === 'fills/fill-snare-8ths.mid')!;
    const on = noteOns(r.midi, 1);
    expect(on.filter(([t]) => t === 3840).map(([, k]) => k).sort()).toEqual([36, 49]);
    // Snare 8ths on beats 3 and 4 of bar 2: 1920 + 960, + 1200, + 1440, + 1680.
    expect(on.filter(([t, k]) => k === 38 && t >= 2880).map(([t]) => t)).toEqual([2880, 3120, 3360, 3600]);
  });
});

describe('timing drills', () => {
  test('off-beats: only the "and" of each beat; pads on the snare, channel 10', () => {
    const r = timingPack().find((x) => x.exercise.file === 'pads/off-beats.mid')!;
    const on = noteOns(r.midi, 1);
    expect(on.slice(0, 5)).toEqual([[240, 38, 9], [720, 38, 9], [1200, 38, 9], [1680, 38, 9], [2160, 38, 9]]);
    expect(on).toHaveLength(16);
    expect(r.exercise.mode).toBe('timing');
  });

  test('triplets: 12 to a bar, 160 ticks apart, on middle C for keys', () => {
    const r = timingPack().find((x) => x.exercise.file === 'keys/triplets.mid')!;
    const on = noteOns(r.midi, 1);
    expect(on).toHaveLength(48);
    expect(on.slice(0, 4)).toEqual([[0, 60, 0], [160, 60, 0], [320, 60, 0], [480, 60, 0]]);
  });

  test('the file plays at the start tempo: 80 BPM is 750,000 µs a quarter', () => {
    const r = timingPack().find((x) => x.exercise.file === 'keys/8ths.mid')!;
    expect(r.exercise.tempo.start).toBe(80);
    const tempo = readMidiFile(r.midi).file.tracks[0].events.find((e) => e.ev.type === 'setTempo')!.ev;
    expect(tempo).toMatchObject({ microsecondsPerBeat: 750000 });
  });
});

test('the render is deterministic: two renders are byte-identical', () => {
  const a = renderPacks();
  const b = renderPacks();
  expect([...a.keys()]).toEqual([...b.keys()]);
  for (const [path, data] of a) expect(b.get(path), path).toEqual(data);
});
