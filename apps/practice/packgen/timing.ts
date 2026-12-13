/**
 * The timing pack: one note repeated on a subdivision, four bars, played against Practice's click in Timing mode.
 * Each drill comes for keys (middle C, channel 1) and for pads (snare, channel 10).
 */
import type { Exercise } from '../src/packs/pack';
import { BAR, DRUMS, PPQ, STEP16, STEP8, STEP8T, VEL, exerciseMidi, type Note } from './midi';
import type { Rendered } from './keys';

const KEYS_NOTE = 60;
const PAD_NOTE = 38;
const BARS = 4;

interface DrillDef {
  id: string;
  title: string;
  difficulty: Exercise['difficulty'];
  tempo: Exercise['tempo'];
  /** One bar: [tick, velocity]. */
  bar: [number, number][];
  tags: string[];
}

const every = (unit: number, from = 0): number[] => Array.from({ length: Math.round((BAR - from) / unit) }, (_, i) => from + i * unit).filter((t) => t < BAR);
const plain = (ticks: number[]): [number, number][] => ticks.map((t) => [t, VEL.normal]);

const DRILLS: DrillDef[] = [
  { id: '8ths', title: '8ths against the click', difficulty: 1, tempo: { min: 60, max: 160, start: 80 }, bar: plain(every(STEP8)), tags: ['drill', '8ths'] },
  { id: 'off-beats', title: 'Off-beat 8ths: only the "and"', difficulty: 2, tempo: { min: 60, max: 150, start: 80 }, bar: plain(every(PPQ, STEP8)), tags: ['drill', 'off-beats', '8ths'] },
  { id: '16ths', title: '16ths against the click', difficulty: 3, tempo: { min: 50, max: 130, start: 70 }, bar: plain(every(STEP16)), tags: ['drill', '16ths'] },
  { id: 'triplets', title: '8th-note triplets against the click', difficulty: 3, tempo: { min: 50, max: 140, start: 70 }, bar: plain(every(STEP8T)), tags: ['drill', 'triplets'] },
  {
    id: 'accents',
    title: '16ths with an accent every third note',
    difficulty: 4,
    tempo: { min: 50, max: 120, start: 66 },
    // 3 + 3 + 3 + 3 + 4 sixteenths: accents on 16ths 1, 4, 7, 10 and 13 of the bar.
    bar: every(STEP16).map((t, i) => [t, [0, 3, 6, 9, 12].includes(i) ? VEL.accent : VEL.ghost + 24]),
    tags: ['drill', '16ths', 'accents'],
  },
];

const VARIANTS = [
  { id: 'keys', name: 'Keys', channel: 0, key: KEYS_NOTE, len: (unit: number) => unit / 2, tag: 'keys' },
  { id: 'pads', name: 'Pads', channel: DRUMS, key: PAD_NOTE, len: () => 60, tag: 'pads' },
] as const;

/** The smallest gap between two notes of a bar, ticks: notes are held half of it on keys. */
const unitOf = (bar: [number, number][]) => Math.min(...bar.slice(1).map(([t], i) => t - bar[i][0]), BAR);

export const timingPack = (): Rendered[] =>
  DRILLS.flatMap((d) =>
    VARIANTS.map((v) => {
      const len = v.len(unitOf(d.bar));
      const notes: Note[] = [];
      for (let b = 0; b < BARS; b++) for (const [t, vel] of d.bar) notes.push({ at: b * BAR + t, len, key: v.key, vel });
      return {
        exercise: {
          file: `${v.id}/${d.id}.mid`,
          title: `${d.title} (${v.name.toLowerCase()})`,
          key: null,
          difficulty: d.difficulty,
          tempo: d.tempo,
          mode: 'timing',
          part: { track: 1, channel: v.channel },
          tags: [...d.tags, v.tag],
        },
        midi: exerciseMidi(d.tempo.start, BARS, [{ name: v.name, channel: v.channel, notes }]),
      };
    }),
  );
