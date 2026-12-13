/**
 * Practice packs (proposal §11.2): a folder with one `pack.mtpack` (the shared envelope, kind `pack`, Core spec §5.2;
 * schema profiles/schemas/mtpack.schema.json) and the exercises' MIDI files beside it. Read here before use: another
 * kind or schemaVersion is refused, saying which, and a damaged pack says what is wrong with it.
 */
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
const isInt = (v: unknown, min: number, max = Infinity): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isBpm = (v: unknown): v is number => typeof v === 'number' && v >= 20 && v <= 300;
const TONIC = /^[A-G](#|b)?$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
/** Forward slashes, every segment starting with a letter or digit (so never '.' or '..'), ending in .mid. */
const FILE = /^[A-Za-z0-9][A-Za-z0-9._ -]*(\/[A-Za-z0-9][A-Za-z0-9._ -]*)*\.mid$/;
const EXERCISE_KEYS = new Set(['file', 'title', 'key', 'difficulty', 'tempo', 'mode', 'part', 'tags']);
const PACK_KEYS = new Set(['app', 'kind', 'schemaVersion', 'created', 'id', 'title', 'description', 'licence', 'exercises']);

/** What is wrong with one exercise, at `at` ("exercises[3]"); empty when it is fine. */
function exerciseProblems(e: unknown, at: string): string[] {
  if (!isObj(e)) return [`${at} is not an object`];
  const out: string[] = [];
  for (const k of EXERCISE_KEYS) if (!(k in e)) out.push(`${at} has no ${k}`);
  for (const k of Object.keys(e)) if (!EXERCISE_KEYS.has(k)) out.push(`${at} has an unknown key ${k}`);
  if ('file' in e && !(typeof e.file === 'string' && FILE.test(e.file))) out.push(`${at}.file must be a path inside the pack ending in .mid`);
  if ('title' in e && !(typeof e.title === 'string' && e.title.length > 0)) out.push(`${at}.title must be text`);
  if ('key' in e && e.key !== null) {
    const k = e.key;
    if (!isObj(k) || typeof k.tonic !== 'string' || !TONIC.test(k.tonic) || !(KEY_MODES as readonly unknown[]).includes(k.mode) || Object.keys(k).length !== 2)
      out.push(`${at}.key must be null or a tonic (C, F#, Bb…) and a mode`);
  }
  if ('difficulty' in e && !isInt(e.difficulty, 1, 5)) out.push(`${at}.difficulty must be 1 to 5`);
  if ('tempo' in e) {
    const t = e.tempo;
    if (!isObj(t) || !isBpm(t.min) || !isBpm(t.max) || !isBpm(t.start) || Object.keys(t).length !== 3) out.push(`${at}.tempo must be min, max and start in BPM (20–300)`);
    else if (!(t.min <= t.start && t.start <= t.max)) out.push(`${at}.tempo must have min ≤ start ≤ max`);
  }
  if ('mode' in e && e.mode !== 'notes' && e.mode !== 'timing') out.push(`${at}.mode must be notes or timing`);
  if ('part' in e) {
    const p = e.part;
    if (!isObj(p) || !isInt(p.track, 0) || !isInt(p.channel, 0, 15) || Object.keys(p).length !== 2) out.push(`${at}.part must be a track and a channel (0–15)`);
  }
  if ('tags' in e && !(Array.isArray(e.tags) && e.tags.every((x) => typeof x === 'string' && ID.test(x)))) out.push(`${at}.tags must be lower-case words`);
  return out;
}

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
  const out: string[] = [];
  for (const k of PACK_KEYS) if (!(k in v)) out.push(`it has no ${k}`);
  for (const k of Object.keys(v)) if (!PACK_KEYS.has(k)) out.push(`it has an unknown key ${k}`);
  if ('created' in v && !(typeof v.created === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.created))) out.push('created must be a date');
  if ('id' in v && !(typeof v.id === 'string' && ID.test(v.id))) out.push('id must be lower case (letters, digits, -)');
  if ('title' in v && !(typeof v.title === 'string' && v.title.length > 0)) out.push('title must be text');
  if ('description' in v && typeof v.description !== 'string') out.push('description must be text');
  if ('licence' in v && v.licence !== 'CC0-1.0') out.push('licence must be CC0-1.0');
  if ('exercises' in v) {
    if (!Array.isArray(v.exercises) || !v.exercises.length) out.push('exercises must be a list of at least one');
    else {
      v.exercises.forEach((e, i) => out.push(...exerciseProblems(e, `exercises[${i}]`)));
      const files = v.exercises.map((e) => (isObj(e) ? e.file : null));
      const twice = files.find((f, i) => typeof f === 'string' && files.indexOf(f) !== i);
      if (twice) out.push(`${String(twice)} is listed twice`);
    }
  }
  if (out.length) throw new PackError(`${where} is damaged: ${out.slice(0, 3).join('; ')}${out.length > 3 ? ` (and ${out.length - 3} more)` : ''}.`);
  return v as unknown as PackFile;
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
