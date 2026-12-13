/**
 * The drums pack (General MIDI, channel 10): grooves per style and difficulty, and fills. A groove is a two-bar
 * pattern played twice; a fill comes after a bar and a half of groove and lands on a crash.
 */
import type { Exercise } from '../src/packs/pack';
import { BAR, DRUMS, STEP16, STEP8T, VEL, exerciseMidi, repeat, type Note } from './midi';
import type { Rendered } from './keys';

/** General MIDI drum notes. */
export const GM = {
  kick: 36,
  sideStick: 37,
  snare: 38,
  clap: 39,
  floorTom: 41,
  hat: 42,
  lowTom: 45,
  openHat: 46,
  midTom: 47,
  highTom: 50,
  crash: 49,
  cowbell: 56,
  openConga: 63,
  lowConga: 64,
  maracas: 70,
  claves: 75,
} as const;

const HIT = 60;

/** Hits on a grid: for each voice the steps it plays in a bar (or two), `unit` ticks per step. */
type Hits = [voice: number, stepsOn: number[], vel?: number][];
const hits = (unit: number, h: Hits, from = 0): Note[] => h.flatMap(([key, s, vel]) => s.map((i) => ({ at: from + i * unit, len: HIT, key, vel: vel ?? VEL.normal })));
const range = (a: number, b: number, by = 1) => Array.from({ length: Math.floor((b - a) / by) + 1 }, (_, i) => a + i * by);
const EIGHTHS = range(0, 14, 2);
const SIXTEENTHS = range(0, 15);

interface GrooveDef {
  id: string;
  title: string;
  style: string;
  difficulty: Exercise['difficulty'];
  tempo: Exercise['tempo'];
  /** Steps of a 16th (or of a triplet 8th, `triplet`) over two bars. */
  triplet?: boolean;
  hits: Hits;
  tags: string[];
}

/** The steps of a one-bar pattern in both bars of two (16 steps a bar, or 12 for triplets). */
const both = (perBar: number, s: number[]) => [...s, ...s.map((x) => x + perBar)];

const GROOVES: GrooveDef[] = [
  {
    id: 'four-on-the-floor-1',
    title: 'Four on the floor: kick and off-beat hat',
    style: 'four-on-the-floor',
    difficulty: 1,
    tempo: { min: 80, max: 128, start: 96 },
    hits: [[GM.kick, both(16, [0, 4, 8, 12])], [GM.openHat, both(16, [2, 6, 10, 14])]],
    tags: ['groove', 'four-on-the-floor', 'house'],
  },
  {
    id: 'four-on-the-floor-2',
    title: 'Four on the floor: clap on 2 and 4',
    style: 'four-on-the-floor',
    difficulty: 2,
    tempo: { min: 90, max: 128, start: 100 },
    hits: [[GM.kick, both(16, [0, 4, 8, 12])], [GM.clap, both(16, [4, 12])], [GM.hat, both(16, EIGHTHS)]],
    tags: ['groove', 'four-on-the-floor', 'house', 'disco'],
  },
  {
    id: 'four-on-the-floor-3',
    title: 'Four on the floor: 16th hats, open on the off-beat',
    style: 'four-on-the-floor',
    difficulty: 3,
    tempo: { min: 100, max: 132, start: 110 },
    hits: [
      [GM.kick, both(16, [0, 4, 8, 12])],
      [GM.clap, both(16, [4, 12])],
      [GM.hat, both(16, [0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15]), VEL.ghost + 24],
      [GM.openHat, both(16, [2, 6, 10, 14])],
    ],
    tags: ['groove', 'four-on-the-floor', 'techno', '16ths'],
  },
  {
    id: 'breakbeat-2',
    title: 'Breakbeat: kick on 1 and the "and" of 3',
    style: 'breakbeat',
    difficulty: 2,
    tempo: { min: 80, max: 120, start: 90 },
    hits: [[GM.kick, both(16, [0, 10])], [GM.snare, both(16, [4, 12])], [GM.hat, both(16, EIGHTHS)]],
    tags: ['groove', 'breakbeat'],
  },
  {
    id: 'breakbeat-3',
    title: 'Breakbeat: syncopated kick over two bars',
    style: 'breakbeat',
    difficulty: 3,
    tempo: { min: 80, max: 130, start: 92 },
    hits: [[GM.kick, [0, 6, 10, 16, 18, 26]], [GM.snare, both(16, [4, 12])], [GM.hat, both(16, EIGHTHS)]],
    tags: ['groove', 'breakbeat', 'syncopation'],
  },
  {
    id: 'breakbeat-4',
    title: 'Breakbeat: ghost notes and 16th hats',
    style: 'breakbeat',
    difficulty: 4,
    tempo: { min: 80, max: 130, start: 90 },
    hits: [
      [GM.kick, [0, 6, 10, 16, 18, 26]],
      [GM.snare, both(16, [4, 12])],
      [GM.snare, [7, 9, 15, 23, 25, 30], VEL.ghost],
      [GM.hat, both(16, SIXTEENTHS), VEL.ghost + 24],
    ],
    tags: ['groove', 'breakbeat', 'ghost-notes', '16ths'],
  },
  {
    id: 'half-time-2',
    title: 'Half-time: snare on 3',
    style: 'half-time',
    difficulty: 2,
    tempo: { min: 70, max: 140, start: 80 },
    hits: [[GM.kick, both(16, [0])], [GM.snare, both(16, [8])], [GM.hat, both(16, EIGHTHS)]],
    tags: ['groove', 'half-time'],
  },
  {
    id: 'half-time-3',
    title: 'Half-time: pushed kicks and 16th hats',
    style: 'half-time',
    difficulty: 3,
    tempo: { min: 70, max: 140, start: 80 },
    hits: [[GM.kick, both(16, [0, 3, 14])], [GM.snare, both(16, [8])], [GM.hat, both(16, SIXTEENTHS), VEL.ghost + 24]],
    tags: ['groove', 'half-time', '16ths'],
  },
  {
    id: 'shuffle-2',
    title: 'Shuffle: hats on the triplet',
    style: 'shuffle',
    difficulty: 2,
    tempo: { min: 70, max: 120, start: 84 },
    triplet: true,
    hits: [[GM.kick, both(12, [0, 6])], [GM.snare, both(12, [3, 9])], [GM.hat, both(12, [0, 2, 3, 5, 6, 8, 9, 11])]],
    tags: ['groove', 'shuffle', 'triplets'],
  },
  {
    id: 'shuffle-4',
    title: 'Half-time shuffle with ghost notes',
    style: 'shuffle',
    difficulty: 4,
    tempo: { min: 70, max: 110, start: 76 },
    triplet: true,
    hits: [
      [GM.kick, both(12, [0, 11])],
      [GM.snare, both(12, [6])],
      [GM.snare, both(12, [2, 5, 8]), VEL.ghost],
      [GM.hat, both(12, [0, 2, 3, 5, 6, 8, 9, 11]), VEL.ghost + 24],
    ],
    tags: ['groove', 'shuffle', 'half-time', 'triplets', 'ghost-notes'],
  },
  {
    id: 'son-clave-2',
    title: 'Son clave 3-2 with maracas',
    style: 'afro-latin',
    difficulty: 2,
    tempo: { min: 80, max: 120, start: 90 },
    hits: [[GM.claves, [0, 6, 12, 20, 24]], [GM.maracas, both(16, EIGHTHS), VEL.ghost + 24]],
    tags: ['groove', 'afro-latin', 'clave'],
  },
  {
    id: 'afro-bell-3',
    title: 'Afro bell pattern in triplets with kick and conga',
    style: 'afro-latin',
    difficulty: 3,
    tempo: { min: 70, max: 120, start: 80 },
    triplet: true,
    hits: [[GM.cowbell, both(12, [0, 2, 4, 5, 7, 9, 11])], [GM.kick, both(12, [0, 6])], [GM.lowConga, both(12, [3, 9])]],
    tags: ['groove', 'afro-latin', 'bell', 'triplets'],
  },
  {
    id: 'afrobeat-3',
    title: 'Afrobeat: side stick, open hat and congas',
    style: 'afro-latin',
    difficulty: 3,
    tempo: { min: 90, max: 120, start: 100 },
    hits: [
      [GM.kick, both(16, [0, 7, 10])],
      [GM.sideStick, both(16, [4, 12])],
      [GM.hat, both(16, [0, 2, 4, 8, 10, 12])],
      [GM.openHat, both(16, [6, 14])],
      [GM.openConga, both(16, [3, 11])],
      [GM.lowConga, both(16, [7, 15])],
    ],
    tags: ['groove', 'afro-latin', 'afrobeat', '16ths'],
  },
];

function grooves(): Rendered[] {
  return GROOVES.map((g) => {
    const notes = hits(g.triplet ? STEP8T : STEP16, g.hits);
    return {
      exercise: { file: `grooves/${g.id}.mid`, title: g.title, key: null, difficulty: g.difficulty, tempo: g.tempo, mode: 'notes', part: { track: 1, channel: DRUMS }, tags: g.tags },
      midi: exerciseMidi(g.tempo.start, 4, [{ name: 'Drums', channel: DRUMS, notes: repeat(notes, 2 * BAR, 2) }]),
    };
  });
}

/** A bar and a half of the basic rock beat before every fill. */
const LEAD_IN: Hits = [
  [GM.kick, [0, 8, 16]],
  [GM.snare, [4, 12, 20]],
  [GM.hat, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]],
];
/** The landing: crash and kick on bar 3, beat 1. */
const LANDING: Hits = [[GM.crash, [32]], [GM.kick, [32]]];

interface FillDef {
  id: string;
  title: string;
  difficulty: Exercise['difficulty'];
  tempo: Exercise['tempo'];
  /** The fill's hits in 16ths from bar 1 (step 24 is bar 2, beat 3). */
  fill: Hits;
  /** The fill takes the whole of bar 2. */
  wholeBar?: boolean;
  tags: string[];
}

const FILLS: FillDef[] = [
  {
    id: 'fill-snare-8ths',
    title: 'Fill: snare 8ths on beats 3 and 4',
    difficulty: 2,
    tempo: { min: 70, max: 130, start: 90 },
    fill: [[GM.snare, [24, 26, 28, 30]]],
    tags: ['fill', 'snare', '8ths'],
  },
  {
    id: 'fill-snare-16ths',
    title: 'Fill: snare 16ths on beats 3 and 4',
    difficulty: 3,
    tempo: { min: 70, max: 130, start: 84 },
    fill: [[GM.snare, range(24, 31)]],
    tags: ['fill', 'snare', '16ths'],
  },
  {
    id: 'fill-toms-down',
    title: 'Fill: down the toms in 16ths',
    difficulty: 3,
    tempo: { min: 70, max: 130, start: 84 },
    fill: [[GM.highTom, [24, 25]], [GM.midTom, [26, 27]], [GM.lowTom, [28, 29]], [GM.floorTom, [30, 31]]],
    tags: ['fill', 'toms', '16ths'],
  },
  {
    id: 'fill-whole-bar',
    title: 'Fill: a whole bar, snare to floor tom',
    difficulty: 4,
    tempo: { min: 70, max: 130, start: 80 },
    fill: [[GM.snare, range(16, 19)], [GM.highTom, range(20, 23)], [GM.midTom, range(24, 27)], [GM.floorTom, range(28, 31)]],
    wholeBar: true,
    tags: ['fill', 'snare', 'toms', '16ths'],
  },
];

function fills(): Rendered[] {
  return FILLS.map((f) => {
    const lead: Hits = f.wholeBar ? LEAD_IN.map(([v, s]) => [v, s.filter((x) => x < 16)]) : LEAD_IN;
    const notes = hits(STEP16, [...lead, ...f.fill, ...LANDING]);
    return {
      exercise: { file: `fills/${f.id}.mid`, title: f.title, key: null, difficulty: f.difficulty, tempo: f.tempo, mode: 'notes', part: { track: 1, channel: DRUMS }, tags: f.tags },
      midi: exerciseMidi(f.tempo.start, 3, [{ name: 'Drums', channel: DRUMS, notes }]),
    };
  });
}

export const drumsPack = (): Rendered[] => [...grooves(), ...fills()];
