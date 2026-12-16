/**
 * Resolving (Profiles proposal §4, §6): MIDI Guide base + extension + overrides → one device profile. Runs at build time
 * for the repository's devices and in the browser for user-made ones, so it is pure: callers hand in file contents.
 */
import { parseMidiGuideControls, parseMidiGuideTriggers } from './csv';
import { locatedSchemaProblems, ProfileError, sourcePathProblems, validateFile, type ProfileProblem } from './schema';
import { storageRecipeProblems } from './storage';
import { MIDITOOLS_REPOSITORY } from '../repository';
import type { Attribution, DeviceExtension, DeviceProfile, ProfileIndex, MidiGuidePin, ProfileControl, ProfileSource, ProfileTrigger, ResolvedVoice, RowOrigin, UpstreamTodo } from './types';

export const PROFILE_SCHEMA_VERSION = 1;

/** Every `sources[].about` path that names no place in a profile. */
const sourcesProblems = (sources: readonly ProfileSource[] | undefined): ProfileProblem[] =>
  (sources ?? []).flatMap((s, i) => s.about.flatMap((path) => sourcePathProblems(path).map((p) => ({ path: `sources[${i}].about`, message: `sources[${i}].about: ${p}` }))));

/** Checks a parsed `.mtdevice` file (extension or override) against its schema and the rules the schema can't express. */
export function validateExtension(value: unknown, what = 'Device extension'): DeviceExtension {
  const ext = validateFile<DeviceExtension>(value, 'device-extension.schema.json', ['device-extension', 'device-override'], what);
  const problems: ProfileProblem[] = [];
  if (ext.kind === 'device-override' && !ext.upstream) problems.push({ path: null, message: 'an override needs upstream: the MIDI Guide pull request that carries the correction' });
  if (ext.kind === 'device-extension' && (ext.controls || ext.triggers)) {
    problems.push({ path: ext.controls ? 'controls' : 'triggers', message: 'controls and triggers belong in MIDI Guide; only an override (with its upstream pull request) may carry rows' });
  }
  for (const [id, v] of Object.entries(ext.voices ?? {})) {
    if (v.trigger !== undefined && v.note !== undefined) problems.push({ path: `voices.${id}`, message: `voice ${id}: give trigger or note, not both` });
  }
  problems.push(...storageRecipeProblems(ext.storage), ...sourcesProblems(ext.sources));
  if (problems.length) throw new ProfileError(`${what} is refused`, problems);
  return ext;
}

/** Checks a resolved profile (a published file, General MIDI, or one resolved in the browser). */
export function validateProfile(value: unknown, what = 'Device profile'): DeviceProfile {
  const profile = validateFile<DeviceProfile>(value, 'device-profile.schema.json', ['device-profile'], what);
  const problems = [...storageRecipeProblems(profile.storage), ...sourcesProblems(profile.sources)];
  if (problems.length) throw new ProfileError(`${what} is refused`, problems);
  return profile;
}

const BY_SA = { licence: 'CC BY-SA 4.0', licence_url: 'https://creativecommons.org/licenses/by-sa/4.0/' };
/** File name of MIDI Guide's licence text, published next to the resolved profiles. */
export const MIDI_GUIDE_NOTICE = 'LICENSE-midi-guide.txt';

export const midiGuideAttribution = (pin: MidiGuidePin): Attribution => ({
  work: 'MIDI Guide',
  creator: 'Pencil Research and contributors',
  ...BY_SA,
  source: `${pin.repository}/tree/${pin.commit}`,
  changes: 'CSV rows converted to JSON and combined with Miditools device extensions; rows replaced by overrides are listed in base.overrides.',
  notice: MIDI_GUIDE_NOTICE,
});

/**
 * The notes line a bare `.mtdevice` export carries its credits in, as JSON after this prefix: a file shared alone must
 * carry its CC BY-SA credit. Reserved for exports; the repository's own extensions and overrides may not use it,
 * because their credit is derived when they are resolved.
 */
export const ATTRIBUTION_NOTE = 'Attribution: ';

export const EXTENSIONS_ATTRIBUTION: Attribution = {
  work: 'Miditools device extensions',
  creator: 'Miditools contributors',
  ...BY_SA,
  source: `${MIDITOOLS_REPOSITORY.url}/tree/${MIDITOOLS_REPOSITORY.branch}/profiles`,
  changes: 'Resolved into one file per device.',
};

/** Checks a published index.json. */
export function validateProfileIndex(value: unknown, what = 'Profile index'): ProfileIndex {
  return validateFile<ProfileIndex>(value, 'device-profile-index.schema.json', ['device-profile-index'], what);
}

/** Checks profiles/upstream-todo.json (as published). */
export function validateUpstreamTodo(value: unknown, what = 'Upstream to-do list'): UpstreamTodo {
  return validateFile<UpstreamTodo>(value, 'upstream-todo.schema.json', ['upstream-todo'], what);
}

/** File name of the upstream to-do list under PROFILES_PATH. */
export const UPSTREAM_TODO_FILE = 'upstream-todo.json';

/** Profile id for a MIDI Guide device without an extension: lower-case letters and digits of the model, at most 16. */
export const profileIdFor = (model: string) => (model.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '') || 'device').slice(0, 16);

/**
 * What a profile is resolved from. A CSV forces `pin` (the compiler finds every caller): a missing pin must never be
 * read as "not from MIDI Guide", so `pin: undefined` with a CSV is also refused at run time. An extension or overrides
 * force `attribution` the same way, because only the caller knows whose they are.
 */
export type ProfileInputs = (
  | { extension?: undefined; overrides?: undefined; attribution?: undefined }
  | {
      extension?: unknown;
      overrides?: unknown[];
      /** Credits for the extension and overrides, after the MIDI Guide credit the resolver adds from `pin`. */
      attribution: Attribution[];
    }
) & (
  | { controlsCsv?: undefined; triggersCsv?: undefined; pin?: undefined }
  | {
      /** Text of a `<Device>.csv` in MIDI Guide's format. */
      controlsCsv?: string;
      /** Text of a `<Device>.triggers.csv` in MIDI Guide's format. */
      triggersCsv?: string;
      /** The MIDI Guide copy the CSV came from, so the profile credits it; `null`: the rows are the user's own. */
      pin: MidiGuidePin | null;
    }
);

const controlKey = (r: { section?: string; parameter_name: string }) => `${r.section ?? ''}/${r.parameter_name}`;
const triggerKey = (r: { section?: string; sound_name: string }) => `${r.section ?? ''}/${r.sound_name}`;

/** Rows matching a reference: "name" alone, or "section/name" when the name repeats across sections. */
function findRows<T>(rows: T[], ref: string, name: (r: T) => string, section: (r: T) => string | undefined): T[] {
  const exact = rows.filter((r) => name(r) === ref);
  if (exact.length) return exact;
  return rows.filter((r) => `${section(r) ?? ''}/${name(r)}` === ref);
}

function merge<T>(base: T[], replacements: T[], key: (r: T) => string): T[] {
  const out = [...base];
  for (const r of replacements) {
    const i = out.findIndex((b) => key(b) === key(r));
    if (i >= 0) out[i] = r;
    else out.push(r);
  }
  return out;
}

/** Resolves one device. Throws ProfileError listing every broken reference (a voice pointing at a row that moved, ...). */
export function resolveProfile(inputs: ProfileInputs): DeviceProfile {
  const controlsFile = inputs.controlsCsv ? parseMidiGuideControls(inputs.controlsCsv) : null;
  const triggersFile = inputs.triggersCsv ? parseMidiGuideTriggers(inputs.triggersCsv) : null;
  if ((inputs.extension !== undefined || inputs.overrides !== undefined) && inputs.attribution === undefined) {
    throw new ProfileError('An extension or overrides need attribution: only the caller knows whose they are');
  }
  const ext = inputs.extension === undefined ? null : validateExtension(inputs.extension);
  const overrides = (inputs.overrides ?? []).map((o, i) => validateExtension(o, `Override ${i + 1}`));
  for (const o of overrides) if (o.kind !== 'device-override') throw new ProfileError(`An extension was given as an override (${o.identity.id})`);

  const manufacturer = ext?.identity.manufacturer ?? controlsFile?.manufacturer ?? triggersFile?.manufacturer;
  const model = ext?.identity.model ?? controlsFile?.device ?? triggersFile?.device;
  if (!manufacturer || !model) throw new ProfileError('A profile needs MIDI Guide data or an extension with an identity');
  const csvRows = !!(controlsFile || triggersFile);
  if (csvRows && inputs.pin === undefined) {
    throw new ProfileError('CSV rows need a pin: the MIDI Guide copy they came from, so the profile can credit it, or null for the user\'s own rows');
  }
  const guidePin = csvRows ? (inputs.pin ?? null) : null;
  const id = ext?.identity.id ?? profileIdFor(model);
  // Problems that come from combining the inputs belong to no one place in the profile: their path is null.
  const problems: ProfileProblem[] = [];
  const problem = (path: string | null, message: string) => problems.push({ path, message });
  for (const f of [controlsFile, triggersFile]) {
    if (f && (f.manufacturer !== manufacturer || f.device !== model)) problem(null, `CSV rows are for ${f.manufacturer} ${f.device}, the identity says ${manufacturer} ${model}`);
  }
  for (const o of overrides) if (o.identity.id !== id) problem(null, `override for ${o.identity.id} applied to ${id}`);

  const from = (origin: RowOrigin) => <T>(r: T) => ({ ...r, origin });
  const csvOrigin: RowOrigin = guidePin ? 'midi_guide' : 'extension';
  let controls: ProfileControl[] = (controlsFile?.rows ?? []).map(from(csvOrigin));
  let triggers: ProfileTrigger[] = (triggersFile?.rows ?? []).map(from(csvOrigin));
  for (const o of overrides) {
    controls = merge(controls, (o.controls ?? []).map(from('override')), controlKey);
    triggers = merge(triggers, (o.triggers ?? []).map(from('override')), triggerKey);
  }

  // Later layers win per section: overrides correct the extension the same way they correct MIDI Guide.
  const layers = [ext, ...overrides].filter((l): l is DeviceExtension => l !== null);
  const pick = <K extends 'engine' | 'sequencer' | 'storage' | 'timing'>(k: K): DeviceExtension[K] => {
    let v: DeviceExtension[K] = undefined;
    for (const l of layers) if (l[k] !== undefined) v = v && typeof v === 'object' ? { ...v, ...l[k] } : l[k];
    return v;
  };
  const voiceDefs = Object.assign({}, ...layers.map((l) => l.voices ?? {})) as NonNullable<DeviceExtension['voices']>;

  const voices: Record<string, ResolvedVoice> = {};
  for (const [vid, def] of Object.entries(voiceDefs)) {
    let note: number | null = def.note ?? null;
    let channel: number | undefined;
    let name = def.name;
    if (def.trigger !== undefined) {
      const rows = findRows(triggers, def.trigger, (r) => r.sound_name, (r) => r.section);
      if (rows.length !== 1) problem(`voices.${vid}.trigger`, `voice ${vid}: trigger "${def.trigger}" matches ${rows.length} MIDI Guide note rows, needs exactly 1`);
      else {
        note = rows[0].note_number_default_value ?? rows[0].note_number_min_value ?? null;
        channel = rows[0].midi_channel;
        name ??= rows[0].sound_name;
        if (note === null) problem(`voices.${vid}.trigger`, `voice ${vid}: trigger "${def.trigger}" has no note number`);
      }
    }
    const vcontrols = (def.controls ?? []).flatMap((ref, j) => {
      const rows = findRows(controls, ref, (r) => r.parameter_name, (r) => r.section);
      if (rows.length !== 1) {
        problem(`voices.${vid}.controls[${j}]`, `voice ${vid}: control "${ref}" matches ${rows.length} MIDI Guide rows, needs exactly 1`);
        return [];
      }
      const r = rows[0];
      return [{
        name: r.parameter_name,
        ...(r.cc_msb !== undefined ? { cc: r.cc_msb } : {}),
        ...(r.nrpn_msb !== undefined && r.nrpn_lsb !== undefined ? { nrpn: [r.nrpn_msb, r.nrpn_lsb] as [number, number] } : {}),
      }];
    });
    voices[vid] = { name: name ?? vid, note, ...(channel !== undefined ? { channel } : {}), controls: vcontrols };
  }

  const engine = pick('engine');
  for (const ref of Object.keys(engine?.cc_types ?? {})) {
    const n = findRows(controls, ref, (r) => r.parameter_name, (r) => r.section).length;
    if (n !== 1) problem(`engine.cc_types.${ref}`, `engine.cc_types: "${ref}" matches ${n} MIDI Guide rows, needs exactly 1`);
  }
  const range = engine?.note_range;
  if (range && range[0] > range[1]) problem('engine.note_range', 'engine.note_range: low above high');
  for (const [reg, r] of Object.entries(engine?.registers ?? {})) {
    if (r && range && (r[0] < range[0] || r[1] > range[1])) problem(`engine.registers.${reg}`, `engine.registers.${reg} lies outside note_range`);
  }

  const profile: DeviceProfile = {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: PROFILE_SCHEMA_VERSION,
    id,
    manufacturer,
    model,
    identity: ext?.identity ?? { id, manufacturer, model },
    controls,
    triggers,
    voices,
    ...(engine ? { engine } : {}),
    ...(pick('sequencer') ? { sequencer: pick('sequencer') } : {}),
    ...(pick('storage') ? { storage: pick('storage') } : {}),
    ...(pick('timing') ? { timing: pick('timing') } : {}),
    sources: layers.flatMap((l) => l.sources ?? []),
    notes: layers.flatMap((l) => l.notes ?? []),
    base: { midi_guide: guidePin, overrides: overrides.map((o) => o.upstream!) },
    layers: { midi_guide: guidePin !== null, extension: ext !== null, overrides: overrides.length },
    attribution: [...(guidePin ? [midiGuideAttribution(guidePin)] : []), ...(inputs.attribution ?? [])],
  };
  problems.push(...locatedSchemaProblems(profile, 'device-profile.schema.json'));
  if (problems.length) throw new ProfileError(`Profile ${id} does not resolve`, problems);
  return profile;
}
