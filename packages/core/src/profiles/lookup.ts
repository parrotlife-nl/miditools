/**
 * What tools ask of a device profile (Profiles proposal §8), and loading the published profiles. General MIDI is
 * bundled as the default (Core spec §5.3), so a tool always has a profile, even offline or before a fetch returns.
 */
import gmData from '../../../../profiles/general-midi/general-midi.json';
import { version } from '../../../../package.json';
import { UPSTREAM_TODO_FILE, validateProfile, validateProfileIndex, validateUpstreamTodo } from './resolve';
import type { CcType, DeviceProfile, MidiGuideControl, ProfileIndex, ResolvedVoice, UpstreamTodo } from './types';
import { ProfileError } from './schema';
import { vocabulary } from './vocabulary';

/** Version of the profile data, schemas and vocabulary: the repository's release version (Profiles proposal §9). */
export const PROFILES_VERSION: string = version;
/** Where this build publishes its resolved profiles. */
export const PROFILES_PATH = `/data/profiles/${PROFILES_VERSION}/`;
export const GENERAL_MIDI_ID = 'gm';

let gm: DeviceProfile | null = null;
/** The built-in General MIDI profile: 128 programs, the drum map on channel 10, the standard controller names. */
export function generalMidi(): DeviceProfile {
  return (gm ??= validateProfile(gmData, 'General MIDI profile'));
}

/** The profile to use: the given one, or General MIDI when a device has none. */
export const profileOrDefault = (p: DeviceProfile | null | undefined): DeviceProfile => p ?? generalMidi();

/** The MIDI Guide row for a CC number (MSB), or undefined. */
export const controlForCc = (p: DeviceProfile, cc: number): MidiGuideControl | undefined => p.controls.find((c) => c.cc_msb === cc);

/**
 * Name of a CC on this device. With `fallback` (the default) a CC the device doesn't list gets its standard General
 * MIDI name, so Analyzer can label any controller; null when neither knows it.
 */
export function ccName(p: DeviceProfile, cc: number, fallback = true): string | null {
  const own = controlForCc(p, cc)?.parameter_name;
  if (own) return own;
  return fallback && p.id !== GENERAL_MIDI_ID ? (controlForCc(generalMidi(), cc)?.parameter_name ?? null) : null;
}

/** CC type from the engine section (offset with centre, choice, switch, level); level when the profile says nothing. */
export function ccType(p: DeviceProfile, cc: number): CcType {
  const row = controlForCc(p, cc);
  if (!row) return { type: 'level' };
  const types = p.engine?.cc_types ?? {};
  const t = types[row.parameter_name] ?? types[`${row.section ?? ''}/${row.parameter_name}`];
  if (t) return t;
  return row.orientation === 'centered' ? { type: 'offset', centre: 64 } : { type: 'level' };
}

/** Program name for a 0-based Program Change value, or null. */
export const programName = (p: DeviceProfile, program: number): string | null => p.programs?.find((x) => x.program === program)?.name ?? null;

/** The note a voice plays (kick → 36), or null for a melodic or unknown voice. */
export const voiceNote = (p: DeviceProfile, id: string): number | null => p.voices[id]?.note ?? null;

/** The voice id a note plays on this device, or null. Primary voices win over _alt voices on a shared note. */
export function voiceForNote(p: DeviceProfile, note: number): string | null {
  let alt: string | null = null;
  for (const [id, v] of Object.entries(p.voices)) {
    if (v.note !== note) continue;
    if (!id.endsWith('_alt')) return id;
    alt ??= id;
  }
  return alt;
}

/**
 * The voice on this device closest to `id`: the voice itself, else (for an _alt voice) its primary voice, else the
 * first of the vocabulary's `fallback` voices the device has (hihat_closed → hihat_pedal, then hihat_open). One hop:
 * a stand-in's own stand-ins are never tried, so a voice never leaves its family (clave → rimshot, never snare).
 * Null when none exists here; the voice is then left unmapped and reported.
 */
export function closestVoice(p: DeviceProfile, id: string): string | null {
  if (p.voices[id]) return id;
  const alt = vocabulary().voices.alt_suffix;
  const base = id.endsWith(alt) ? id.slice(0, -alt.length) : id;
  if (p.voices[base]) return base;
  return vocabulary().voices.drums[base]?.fallback?.find((v) => p.voices[v]) ?? null;
}

/** Display name of a note on this device: its voice, else its MIDI Guide note row (General MIDI's drum map), else null. */
export function noteName(p: DeviceProfile, note: number): string | null {
  const v = voiceForNote(p, note);
  if (v) return p.voices[v].name;
  return p.triggers.find((t) => t.note_number_min_value !== undefined && t.note_number_min_value <= note && note <= (t.note_number_max_value ?? t.note_number_min_value))?.sound_name ?? null;
}

/** Drum voices (those with a note), in note order. */
export const drumVoices = (p: DeviceProfile): [string, ResolvedVoice][] =>
  Object.entries(p.voices).filter(([, v]) => v.note !== null).sort((a, b) => a[1].note! - b[1].note!);

/** Note range the device plays; 0–127 when the profile gives none. */
export const noteRange = (p: DeviceProfile): [number, number] => p.engine?.note_range ?? [0, 127];
/** Polyphony from the profile, or null when unknown (a setup's override wins over both, Core spec §4.3). */
export const polyphony = (p: DeviceProfile): number | null => p.engine?.polyphony ?? null;
/** Top-level notes lines that start with TODO (what the index's `todo` counts); `todoLines` also lists route, recipe and timing notes. */
export const profileTodos = (p: DeviceProfile): string[] => p.notes.filter((n) => n.startsWith('TODO'));

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ProfileLoader {
  index(): Promise<ProfileIndex>;
  /** A published profile by id; General MIDI without a fetch. */
  profile(id: string): Promise<DeviceProfile>;
}

/** Loads published profiles from `base` (default PROFILES_PATH), validating and caching each. */
export function profileLoader(opts: { base?: string; fetch?: Fetch } = {}): ProfileLoader {
  const base = opts.base ?? PROFILES_PATH;
  const get = opts.fetch ?? ((url: string) => fetch(url));
  const cache = new Map<string, Promise<DeviceProfile>>();
  let idx: Promise<ProfileIndex> | null = null;
  const load = async (file: string) => {
    const res = await get(base + file);
    if (!res.ok) throw new ProfileError(`Could not load ${base + file} (HTTP ${res.status})`);
    return res.json();
  };
  return {
    index() {
      if (!idx) {
        const p = load('index.json').then((v) => validateProfileIndex(v));
        // A failed load is not kept, so "Try again" fetches again.
        p.catch(() => {
          if (idx === p) idx = null;
        });
        idx = p;
      }
      return idx;
    },
    profile(id) {
      if (id === GENERAL_MIDI_ID) return Promise.resolve(generalMidi());
      if (!/^[a-z][a-z0-9]{0,15}$/.test(id)) return Promise.reject(new ProfileError(`Not a profile id: ${id}`));
      let p = cache.get(id);
      if (!p) {
        p = load(`${id}.json`).then((v) => validateProfile(v, `Profile ${id}`));
        p.catch(() => cache.delete(id));
        cache.set(id, p);
      }
      return p;
    },
  };
}

/** Fetches and validates the published list of devices not in MIDI Guide yet (what Contribute lists beside the TODO(upstream) notes). */
export async function loadUpstreamTodo(opts: { base?: string; fetch?: Fetch } = {}): Promise<UpstreamTodo> {
  const url = (opts.base ?? PROFILES_PATH) + UPSTREAM_TODO_FILE;
  const res = await (opts.fetch ?? ((u: string) => fetch(u)))(url);
  if (!res.ok) throw new ProfileError(`Could not load ${url} (HTTP ${res.status})`);
  return validateUpstreamTodo(await res.json());
}
