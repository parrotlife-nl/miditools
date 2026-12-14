/**
 * Practice packs (proposal §11.2): a folder with one `pack.mtpack` (the shared envelope, kind `pack`, Core spec §5.2;
 * schema profiles/schemas/mtpack.schema.json) and the exercises' MIDI files beside it. Read here before use: another
 * kind or schemaVersion is refused, saying which, and a damaged pack says what is wrong with it.
 */
import { ProfileError, validateFile } from '@miditools/core';
import { clampTempoPct } from '../judge';

export const PACK_KIND = 'pack';
export const PACK_SCHEMA_VERSION = 1;
export const PACK_FILE = 'pack.mtpack';

export type PackMode = 'notes' | 'timing';
/** Mode ids of profiles/vocabulary/vocabulary.json. */
export const KEY_MODES = ['major', 'minor', 'harmonic_minor', 'ionian', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'aeolian', 'locrian'] as const;
export type KeyModeId = (typeof KEY_MODES)[number];

export interface PackKey {
  tonic: string;
  mode: KeyModeId;
}

export interface Exercise {
  /** Path of the MIDI file inside the pack folder. */
  file: string;
  title: string;
  key: PackKey | null;
  difficulty: 1 | 2 | 3 | 4 | 5;
  /** BPM of a quarter note; min <= start <= max. */
  tempo: { min: number; max: number; start: number };
  mode: PackMode;
  /** The track and channel the player plays; other tracks with notes are backing. */
  part: { track: number; channel: number };
  tags: string[];
}

export interface PackFile {
  app: 'miditools';
  kind: 'pack';
  schemaVersion: 1;
  created: string;
  id: string;
  title: string;
  description: string;
  licence: 'CC0-1.0';
  exercises: Exercise[];
}

export class PackError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const summary = (found: string[]) => `${found.slice(0, 3).join('; ')}${found.length > 3 ? ` (and ${found.length - 3} more)` : ''}`;

/**
 * A pack file's text as a pack. `where` names it in messages ("keys/pack.mtpack"). Throws PackError: not JSON,
 * not a Miditools file, another kind, another schemaVersion, or damaged (the first problems found).
 */
export function parsePack(text: string, where: string): PackFile {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new PackError(`${where} is not a pack: it is not JSON.`);
  }
  if (!isObj(v) || v.app !== 'miditools') throw new PackError(`${where} is not a Miditools file.`);
  if (v.kind !== PACK_KIND) throw new PackError(`${where} is a Miditools file of another kind (${String(v.kind)}), not a pack.`);
  if (v.schemaVersion !== PACK_SCHEMA_VERSION)
    throw new PackError(`${where} is a pack of schema version ${String(v.schemaVersion)}; this version of Practice reads version ${PACK_SCHEMA_VERSION} only.`);
  try {
    validateFile(v, 'mtpack.schema.json', [PACK_KIND], 'Practice pack');
  } catch (e) {
    if (!(e instanceof ProfileError)) throw e;
    throw new PackError(`${where} is damaged: ${summary(e.problems.map((p) => p.message))}.`);
  }
  // What the schema cannot say: relations between fields and between exercises.
  const pack = v as unknown as PackFile;
  const out: string[] = [];
  pack.exercises.forEach((e, i) => {
    if (!(e.tempo.min <= e.tempo.start && e.tempo.start <= e.tempo.max)) out.push(`exercises[${i}].tempo must have min ≤ start ≤ max`);
  });
  const files = pack.exercises.map((e) => e.file);
  const twice = files.find((f, i) => files.indexOf(f) !== i);
  if (twice) out.push(`${twice} is listed twice`);
  if (out.length) throw new PackError(`${where} is damaged: ${summary(out)}.`);
  return pack;
}

/** A pack ready to offer: its file, where it came from, and a loader per exercise's MIDI file. */
export interface Pack {
  /** The pack folder's name. */
  folder: string;
  pack: PackFile;
  midi: (file: string) => Promise<Uint8Array>;
}

export interface PackSources {
  /** Text of each pack file, by path; the folder is the path's second-to-last segment. */
  packs: Record<string, string>;
  /** A loader of each MIDI file's bytes, by path, in the same folders as the pack files. */
  mids: Record<string, () => Promise<Uint8Array>>;
}

export interface LoadedPacks {
  packs: Pack[];
  /** One message per pack that could not be used; the others still load. */
  problems: string[];
}

const folderOf = (path: string) => {
  const parts = path.split('/');
  return { dir: parts.slice(0, -1).join('/'), name: parts[parts.length - 2] ?? '' };
};

/**
 * Every pack among `sources`, checked: each must be a pack Practice reads, with an id no other pack has and every
 * exercise's MIDI file present. A pack that fails is reported in `problems` and left out; the others load.
 */
export function loadPacks(sources: PackSources): LoadedPacks {
  const packs: Pack[] = [];
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const path of Object.keys(sources.packs).sort()) {
    const { dir, name } = folderOf(path);
    const where = `${name}/${PACK_FILE}`;
    try {
      const pack = parsePack(sources.packs[path], where);
      if (ids.has(pack.id)) throw new PackError(`${where} uses the id ${pack.id}, which another pack has.`);
      const missing = pack.exercises.map((e) => e.file).filter((f) => !sources.mids[`${dir}/${f}`]);
      if (missing.length) throw new PackError(`${where} lists ${missing.length === 1 ? 'a file that is' : `${missing.length} files that are`} not in the pack: ${missing.slice(0, 3).join(', ')}.`);
      ids.add(pack.id);
      packs.push({ folder: name, pack, midi: (file) => sources.mids[`${dir}/${file}`]() });
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  return { packs, problems };
}

/** Tempo % that plays a file whose first tempo is `fileBpm` at `startBpm`, rounded to whole %. */
export const startTempoPct = (startBpm: number, fileBpm: number) => Math.round((startBpm / fileBpm) * 100);

/**
 * What opening an exercise sets besides the part: its mode, and the tempo % that plays its file (first tempo
 * `fileBpm`) at the start tempo, within the tempo control's range.
 */
export function exerciseSettings(e: Pick<Exercise, 'mode' | 'tempo'>, fileBpm: number): { mode: PackMode; tempoPct: number } {
  return { mode: e.mode, tempoPct: clampTempoPct(startTempoPct(e.tempo.start, fileBpm)) };
}
