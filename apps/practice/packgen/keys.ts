/**
 * The keys pack: scales and modes in all 12 keys, arpeggios with their inversions in all 12 keys, short original
 * melodies, and basslines per style over a drum backing. Scale intervals come from the shared vocabulary.
 */
import { vocabularyMode } from '@miditools/core';
import type { Exercise, KeyModeId } from '../src/packs/pack';
import { BAR, DRUMS, PPQ, STEP16, STEP8, VEL, exerciseMidi, repeat, steps, type Note } from './midi';

export interface Rendered {
  exercise: Exercise;
  midi: Uint8Array;
}

const minorThird = (mode: KeyModeId) => vocabularyMode(mode)!.intervals[2] === 3;
/** Pitch classes 0–11 spelled for keys with a major third (major, Lydian, Mixolydian, major chords) … */
const MAJOR_SPELLING = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** … and for keys with a minor third (minor, Dorian, Phrygian, Locrian, minor chords), as usually written. */
const MINOR_SPELLING = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
/** Sharps (+) or flats (−) of each tonic's major key, and how far each mode moves that signature. */
const TONIC_FIFTHS: Record<string, number> = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, 'G#': 8, 'D#': 9, 'A#': 10, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6 };
const MODE_FIFTHS: Record<KeyModeId, number> = { major: 0, ionian: 0, lydian: 1, mixolydian: -1, dorian: -2, minor: -3, aeolian: -3, harmonic_minor: -3, phrygian: -4, locrian: -5 };
const ENHARMONIC: Record<string, string> = { 'C#': 'Db', Db: 'C#', 'D#': 'Eb', Eb: 'D#', 'F#': 'Gb', Gb: 'F#', 'G#': 'Ab', Ab: 'G#', 'A#': 'Bb', Bb: 'A#' };
/** Sharps (+) or flats (−) in the signature of `tonic` in `mode`. */
export const keyFifths = (tonic: string, mode: KeyModeId) => TONIC_FIFTHS[tonic] + MODE_FIFTHS[mode];

/**
 * How a scale's tonic is written: the usual spelling for its third, unless that key would need more than six sharps
 * or flats (E♭ Locrian, F♯ Lydian); then the other name of the same note (D♯ Locrian, G♭ Lydian).
 */
export function scaleTonic(pc: number, mode: KeyModeId): string {
  const usual = (minorThird(mode) ? MINOR_SPELLING : MAJOR_SPELLING)[pc];
  return Math.abs(keyFifths(usual, mode)) > 6 && ENHARMONIC[usual] ? ENHARMONIC[usual] : usual;
}

const slug = (tonic: string) => tonic.toLowerCase().replace('#', '-sharp').replace(/^([a-g])b$/, '$1-flat');

/** The tonic's MIDI note: C4 (60) up to F#4 (66), G3 (55) up to B3 (59), so every exercise sits round middle C. */
export const tonicNote = (pc: number) => (pc <= 6 ? 60 + pc : 48 + pc);

// ------------------------------------------------------------------ scales

interface ScaleDef {
  mode: KeyModeId;
  name: string;
  difficulty: Exercise['difficulty'];
}

const SCALES: ScaleDef[] = [
  { mode: 'major', name: 'major scale', difficulty: 1 },
  { mode: 'minor', name: 'natural minor scale', difficulty: 2 },
  { mode: 'harmonic_minor', name: 'harmonic minor scale', difficulty: 3 },
  { mode: 'dorian', name: 'Dorian mode', difficulty: 2 },
  { mode: 'mixolydian', name: 'Mixolydian mode', difficulty: 2 },
  { mode: 'lydian', name: 'Lydian mode', difficulty: 3 },
  { mode: 'phrygian', name: 'Phrygian mode', difficulty: 3 },
  { mode: 'locrian', name: 'Locrian mode', difficulty: 4 },
];


/** One octave up and down in 8ths from the tonic: 8 notes up, 7 down, the last a quarter; two bars. */
export function scaleNotes(pc: number, mode: KeyModeId): Note[] {
  const iv = vocabularyMode(mode)?.intervals;
  if (!iv) throw new RangeError(`no mode ${mode} in the vocabulary`);
  const t = tonicNote(pc);
  const up = [...iv.map((i) => t + i), t + 12];
  const line = [...up, ...up.slice(0, -1).reverse()];
  return line.map((key, i) => ({ at: i * STEP8, len: i === line.length - 1 ? PPQ - 24 : STEP8 - 24, key }));
}

function scales(): Rendered[] {
  const out: Rendered[] = [];
  for (const s of SCALES)
    for (let pc = 0; pc < 12; pc++) {
      const tonic = scaleTonic(pc, s.mode);
      const tempo = { min: 60, max: 160, start: 80 };
      out.push({
        exercise: {
          file: `scales/${slug(tonic)}-${s.mode.replace('_', '-')}.mid`,
          title: `${tonic} ${s.name}`,
          key: { tonic, mode: s.mode },
          difficulty: s.difficulty,
          tempo,
          mode: 'notes',
          part: { track: 1, channel: 0 },
          tags: ['scale', s.mode.replace('_', '-'), 'one-octave', '8ths'],
        },
        midi: exerciseMidi(tempo.start, 2, [{ name: 'Keys', channel: 0, notes: scaleNotes(pc, s.mode) }]),
      });
    }
  return out;
}

// ------------------------------------------------------------------ arpeggios

interface ChordDef {
  id: string;
  /** As written after the root: "C major", "Cm7". */
  name: string;
  intervals: number[];
  minor: boolean;
  /** The key the chord is the tonic chord of. */
  mode: KeyModeId;
  difficulty: Exercise['difficulty'];
}

const CHORDS: ChordDef[] = [
  { id: 'major', name: ' major', intervals: [0, 4, 7], minor: false, mode: 'major', difficulty: 2 },
  { id: 'minor', name: ' minor', intervals: [0, 3, 7], minor: true, mode: 'minor', difficulty: 2 },
  { id: 'maj7', name: 'maj7', intervals: [0, 4, 7, 11], minor: false, mode: 'major', difficulty: 3 },
  { id: 'min7', name: 'm7', intervals: [0, 3, 7, 10], minor: true, mode: 'dorian', difficulty: 3 },
  { id: 'dom7', name: '7', intervals: [0, 4, 7, 10], minor: false, mode: 'mixolydian', difficulty: 3 },
];

/** The notes of a chord's inversion, lowest first: inversion k starts on the k-th chord tone above `root`. */
export function inversion(root: number, intervals: readonly number[], k: number): number[] {
  return [...intervals.slice(k).map((i) => root + i), ...intervals.slice(0, k).map((i) => root + 12 + i)];
}

/**
 * Each inversion in one bar of 8ths: up through its notes to the octave of its lowest note and back down (a triad
 * ends on its lowest note, a quarter; a seventh fills the bar with 8 notes), then the root position's lowest note as a
 * half note to end.
 */
export function arpeggioNotes(root: number, intervals: readonly number[]): Note[] {
  const out: Note[] = [];
  for (let k = 0; k < intervals.length; k++) {
    const inv = inversion(root, intervals, k);
    const up = [...inv, inv[0] + 12];
    const line = intervals.length === 3 ? [...up, ...inv.slice().reverse()] : [...up, ...inv.slice(1).reverse()];
    line.forEach((key, i) => out.push({ at: k * BAR + i * STEP8, len: (i === 6 && line.length === 7 ? PPQ : STEP8) - 24, key }));
  }
  out.push({ at: intervals.length * BAR, len: 2 * PPQ - 24, key: root });
  return out;
}

function arpeggios(): Rendered[] {
  const out: Rendered[] = [];
  for (const c of CHORDS)
    for (let pc = 0; pc < 12; pc++) {
      const tonic = (c.minor ? MINOR_SPELLING : MAJOR_SPELLING)[pc];
      const tempo = { min: 60, max: 150, start: 80 };
      out.push({
        exercise: {
          file: `arpeggios/${slug(tonic)}-${c.id}.mid`,
          title: `${tonic}${c.name} arpeggio, ${c.intervals.length === 3 ? 'root position and two inversions' : 'root position and three inversions'}`,
          key: { tonic, mode: c.mode },
          difficulty: c.difficulty,
          tempo,
          mode: 'notes',
          part: { track: 1, channel: 0 },
          tags: ['arpeggio', c.intervals.length === 3 ? 'triad' : 'seventh', c.id, 'inversions', '8ths'],
        },
        midi: exerciseMidi(tempo.start, c.intervals.length + 1, [{ name: 'Keys', channel: 0, notes: arpeggioNotes(tonicNote(pc), c.intervals) }]),
      });
    }
  return out;
}

// ------------------------------------------------------------------ melodies (original, written for this pack)

/** A melody as [start in 8ths, length in 8ths, MIDI note]. */
type Line = [number, number, number][];
const line = (l: Line): Note[] => l.map(([at, len, key]) => ({ at: at * STEP8, len: len * STEP8 - 24, key }));

interface MelodyDef {
  id: string;
  title: string;
  key: { tonic: string; mode: KeyModeId };
  difficulty: Exercise['difficulty'];
  tempo: Exercise['tempo'];
  bars: number;
  tags: string[];
  notes: Line;
}

const MELODIES: MelodyDef[] = [
  {
    id: 'morning-walk',
    title: 'Morning walk',
    key: { tonic: 'C', mode: 'major' },
    difficulty: 1,
    tempo: { min: 60, max: 120, start: 80 },
    bars: 4,
    tags: ['melody', 'quarters'],
    // C E G E | F A G– | E F D G | C–––
    notes: [[0, 2, 60], [2, 2, 64], [4, 2, 67], [6, 2, 64], [8, 2, 65], [10, 2, 69], [12, 4, 67], [16, 2, 64], [18, 2, 65], [20, 2, 62], [22, 2, 67], [24, 8, 60]],
  },
  {
    id: 'low-tide',
    title: 'Low tide',
    key: { tonic: 'A', mode: 'minor' },
    difficulty: 2,
    tempo: { min: 60, max: 120, start: 76 },
    bars: 4,
    tags: ['melody', '8ths'],
    // A C E D-C | B E A– | C-D E F E | D B A–
    notes: [[0, 2, 57], [2, 2, 60], [4, 2, 64], [6, 1, 62], [7, 1, 60], [8, 2, 59], [10, 2, 52], [12, 4, 57], [16, 1, 60], [17, 1, 62], [18, 2, 64], [20, 2, 65], [22, 2, 64], [24, 2, 62], [26, 2, 59], [28, 4, 57]],
  },
  {
    id: 'lantern',
    title: 'Lantern',
    key: { tonic: 'F', mode: 'major' },
    difficulty: 2,
    tempo: { min: 60, max: 120, start: 72 },
    bars: 4,
    tags: ['melody', 'quarters', 'halves'],
    // F– A | C Bb A G | Bb– A G | F–––
    notes: [[0, 4, 65], [4, 4, 69], [8, 2, 72], [10, 2, 70], [12, 2, 69], [14, 2, 67], [16, 4, 70], [20, 2, 69], [22, 2, 67], [24, 8, 65]],
  },
  {
    id: 'night-bus',
    title: 'Night bus',
    key: { tonic: 'D', mode: 'dorian' },
    difficulty: 3,
    tempo: { min: 70, max: 120, start: 84 },
    bars: 4,
    tags: ['melody', '8ths', 'syncopation'],
    // Off-beat 8ths: the B natural in bar 3 is Dorian's sixth.
    notes: [[0, 1, 62], [1, 1, 65], [3, 2, 69], [5, 1, 67], [6, 2, 65], [8, 2, 64], [10, 1, 62], [11, 1, 60], [12, 4, 62], [16, 1, 62], [17, 1, 65], [19, 2, 69], [21, 1, 71], [22, 2, 72], [24, 2, 71], [26, 2, 69], [28, 4, 62]],
  },
  {
    id: 'paper-boats',
    title: 'Paper boats',
    key: { tonic: 'G', mode: 'major' },
    difficulty: 3,
    tempo: { min: 70, max: 132, start: 88 },
    bars: 4,
    tags: ['melody', '8ths'],
    // G B-A G D | C-B A-B G– | E D-C B A | B-A F#-A G–
    notes: [[0, 2, 67], [2, 1, 71], [3, 1, 69], [4, 2, 67], [6, 2, 74], [8, 1, 72], [9, 1, 71], [10, 1, 69], [11, 1, 71], [12, 4, 67], [16, 2, 76], [18, 1, 74], [19, 1, 72], [20, 2, 71], [22, 2, 69], [24, 1, 71], [25, 1, 69], [26, 1, 66], [27, 1, 69], [28, 4, 67]],
  },
];

function melodies(): Rendered[] {
  return MELODIES.map((m) => ({
    exercise: { file: `melodies/${m.id}.mid`, title: m.title, key: m.key, difficulty: m.difficulty, tempo: m.tempo, mode: 'notes', part: { track: 1, channel: 0 }, tags: m.tags },
    midi: exerciseMidi(m.tempo.start, m.bars, [{ name: 'Melody', channel: 0, notes: line(m.notes) }]),
  }));
}

// ------------------------------------------------------------------ basslines over a drum backing

const KICK = 36;
const CLAP = 39;
const SNARE = 38;
const HAT = 42;
const OPEN_HAT = 46;

/** A bass note per 16th step: [step, length in 16ths, MIDI note, velocity?]. */
type Steps = [number, number, number, number?][];
const bass = (bars: Steps[]): Note[] =>
  bars.flatMap((b, i) => b.map(([s, len, key, vel]) => ({ at: i * BAR + s * STEP16, len: len * STEP16 - 12, key, vel: vel ?? VEL.normal })));

const fourKick = steps([0, 4, 8, 12], KICK, STEP16, 0, 60);
const offHats = steps([2, 6, 10, 14], OPEN_HAT, STEP16, 0, 60);

interface BassDef {
  style: string;
  title: string;
  key: { tonic: string; mode: KeyModeId };
  difficulty: Exercise['difficulty'];
  tempo: Exercise['tempo'];
  /** Four bars of bass. */
  bars: Steps[];
  /** One bar of drums, repeated under all four. */
  drums: Note[];
  tags: string[];
}

/** House: off-beat 8ths with the octave on the "and" of 3, over Am, Am, F, G. */
const houseBar = (root: number): Steps => [[2, 2, root], [6, 2, root], [10, 2, root + 12], [14, 2, root]];
/** Techno: two 16ths after each beat, rolling on one note. */
const technoBar = (root: number, last = root): Steps => [[2, 1, root], [3, 1, root], [6, 1, root], [7, 1, root], [10, 1, root], [11, 1, root], [14, 1, last], [15, 1, last]];
/** Disco: root and octave in 8ths. */
const discoBar = (root: number): Steps => [0, 2, 4, 6, 8, 10, 12, 14].map((s, i) => [s, 2, i % 2 ? root + 12 : root]);
/** Funk: a syncopated 16th line in E Dorian. */
const FUNK_A: Steps = [[0, 2, 40], [3, 1, 40], [6, 1, 52], [7, 1, 50], [10, 1, 40], [11, 1, 43], [13, 1, 45], [14, 2, 40]];
const FUNK_B: Steps = [[0, 2, 40], [3, 1, 40], [6, 1, 52], [7, 1, 50], [9, 1, 47], [10, 1, 45], [12, 2, 43], [14, 1, 42]];
/** Acid: every 16th, octave jumps and accents. */
const A = VEL.accent;
const ACID_A: Steps = [[0, 1, 45, A], [1, 1, 45], [2, 1, 57, A], [3, 1, 45], [4, 1, 48], [5, 1, 45], [6, 1, 57, A], [7, 1, 55], [8, 1, 45, A], [9, 1, 52], [10, 1, 45], [11, 1, 57, A], [12, 1, 43], [13, 1, 45], [14, 1, 57, A], [15, 1, 60]];
const ACID_B: Steps = [[0, 1, 45, A], [1, 1, 45], [2, 1, 57, A], [3, 1, 45], [4, 1, 48], [5, 1, 45], [6, 1, 57, A], [7, 1, 55], [8, 1, 41, A], [9, 1, 41], [10, 1, 53, A], [11, 1, 41], [12, 1, 43, A], [13, 1, 43], [14, 1, 55, A], [15, 1, 52]];

const BASSLINES: BassDef[] = [
  {
    style: 'house',
    title: 'House bass: off-beat 8ths',
    key: { tonic: 'A', mode: 'minor' },
    difficulty: 2,
    tempo: { min: 90, max: 126, start: 100 },
    bars: [houseBar(45), houseBar(45), houseBar(41), houseBar(43)],
    drums: [...fourKick, ...steps([4, 12], CLAP, STEP16, 0, 60)],
    tags: ['bassline', 'house', 'off-beats', '8ths'],
  },
  {
    style: 'techno',
    title: 'Techno bass: rolling 16ths',
    key: { tonic: 'E', mode: 'minor' },
    difficulty: 3,
    tempo: { min: 100, max: 135, start: 110 },
    bars: [technoBar(40), technoBar(40), technoBar(40), technoBar(40, 43)],
    drums: [...fourKick, ...steps([2, 6, 10, 14], HAT, STEP16, 0, 60)],
    tags: ['bassline', 'techno', '16ths'],
  },
  {
    style: 'funk',
    title: 'Funk bass: syncopated 16ths',
    key: { tonic: 'E', mode: 'dorian' },
    difficulty: 4,
    tempo: { min: 76, max: 110, start: 86 },
    bars: [FUNK_A, FUNK_B, FUNK_A, FUNK_B],
    drums: [...steps([0, 10], KICK, STEP16, 0, 60), ...steps([4, 12], SNARE, STEP16, 0, 60), ...steps([0, 2, 4, 6, 8, 10, 12, 14], HAT, STEP16, 0, 60)],
    tags: ['bassline', 'funk', '16ths', 'syncopation'],
  },
  {
    style: 'disco',
    title: 'Disco bass: octaves',
    key: { tonic: 'A', mode: 'dorian' },
    difficulty: 2,
    tempo: { min: 90, max: 124, start: 100 },
    bars: [discoBar(45), discoBar(38), discoBar(45), discoBar(40)],
    drums: [...fourKick, ...offHats, ...steps([4, 12], SNARE, STEP16, 0, 60)],
    tags: ['bassline', 'disco', 'octaves', '8ths'],
  },
  {
    style: 'acid',
    title: 'Acid bass: 16ths with accents',
    key: { tonic: 'A', mode: 'minor' },
    difficulty: 4,
    tempo: { min: 100, max: 135, start: 110 },
    bars: [ACID_A, ACID_B, ACID_A, ACID_B],
    drums: [...fourKick, ...steps([4, 12], CLAP, STEP16, 0, 60), ...offHats],
    tags: ['bassline', 'acid', '16ths', 'accents'],
  },
];

function basslines(): Rendered[] {
  return BASSLINES.map((b) => ({
    exercise: { file: `basslines/${b.style}.mid`, title: b.title, key: b.key, difficulty: b.difficulty, tempo: b.tempo, mode: 'notes', part: { track: 1, channel: 0 }, tags: b.tags },
    midi: exerciseMidi(b.tempo.start, 4, [
      { name: 'Bass', channel: 0, notes: bass(b.bars) },
      { name: 'Drums', channel: DRUMS, notes: repeat(b.drums, BAR, 4) },
    ]),
  }));
}

export const keysPack = (): Rendered[] => [...scales(), ...arpeggios(), ...melodies(), ...basslines()];
