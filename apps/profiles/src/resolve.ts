/**
 * Local copy of core's `resolveProfile` as core PR #209 changes it (Core spec §3: same name and signature, so switching
 * is an import change): `pin: MidiGuidePin | null` with CSV rows, `null` meaning the user's own rows (origin
 * `extension`, no `base.midi_guide`, no MIDI Guide credit), and a required `attribution` for an extension or
 * overrides, after the MIDI Guide credit taken from the pin. With a pin, or without rows, core's current resolver does
 * the work and only the credits are set; own rows resolve with core's body below, apart from their origin and credit.
 */
import {
  midiGuideAttribution,
  parseMidiGuideControls,
  parseMidiGuideTriggers,
  PROFILE_SCHEMA_VERSION,
  ProfileError,
  profileIdFor,
  resolveProfile as coreResolveProfile,
  schemaProblems,
  validateExtension,
  validateProfile,
} from '@miditools/core';
import type { Attribution, DeviceExtension, DeviceProfile, MidiGuidePin, ProfileControl, ProfileTrigger, ResolvedVoice, RowOrigin } from '@miditools/core';

/** What a profile is resolved from, as in core PR #209. */
export type ProfileInputs = (
  | { extension?: undefined; overrides?: undefined; attribution?: undefined }
  | {
      extension?: unknown;
      overrides?: unknown[];
      /** Credits for the extension and overrides, after the MIDI Guide credit the resolver adds from `pin`. */
      attribution: Attribution[];
    }
) &
  (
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

export function resolveProfile(inputs: ProfileInputs): DeviceProfile {
  if ((inputs.extension !== undefined || inputs.overrides !== undefined) && inputs.attribution === undefined) {
    throw new ProfileError('An extension or overrides need attribution: only the caller knows whose they are');
  }
  const rows = !!(inputs.controlsCsv || inputs.triggersCsv);
  if (rows && inputs.pin === undefined) {
    throw new ProfileError("CSV rows need a pin: the MIDI Guide copy they came from, so the profile can credit it, or null for the user's own rows");
  }
  const credits = inputs.attribution ?? [];
  if (rows && !inputs.pin) return resolveOwnRows(inputs, credits);
  const pin = rows ? inputs.pin! : undefined;
  const p = coreResolveProfile({ controlsCsv: inputs.controlsCsv, triggersCsv: inputs.triggersCsv, extension: inputs.extension, overrides: inputs.overrides, pin });
  return validateProfile({ ...p, attribution: [...(pin ? [midiGuideAttribution(pin)] : []), ...credits] }, `Profile ${p.id}`);
}

/** Core's resolver body for rows that come from no MIDI Guide copy (kept line for line apart from the row origin and credit). */
function resolveOwnRows(inputs: ProfileInputs, credits: Attribution[]): DeviceProfile {
  const controlsFile = inputs.controlsCsv ? parseMidiGuideControls(inputs.controlsCsv) : null;
  const triggersFile = inputs.triggersCsv ? parseMidiGuideTriggers(inputs.triggersCsv) : null;
  const ext = inputs.extension === undefined ? null : validateExtension(inputs.extension);
  const overrides = (inputs.overrides ?? []).map((o, i) => validateExtension(o, `Override ${i + 1}`));
  for (const o of overrides) if (o.kind !== 'device-override') throw new ProfileError(`An extension was given as an override (${o.identity.id})`);

  const manufacturer = ext?.identity.manufacturer ?? controlsFile?.manufacturer ?? triggersFile?.manufacturer;
  const model = ext?.identity.model ?? controlsFile?.device ?? triggersFile?.device;
  if (!manufacturer || !model) throw new ProfileError('A profile needs MIDI Guide data or an extension with an identity');
  const id = ext?.identity.id ?? profileIdFor(model);
  const problems: string[] = [];
  for (const f of [controlsFile, triggersFile]) {
    if (f && (f.manufacturer !== manufacturer || f.device !== model)) problems.push(`CSV rows are for ${f.manufacturer} ${f.device}, the identity says ${manufacturer} ${model}`);
  }
  for (const o of overrides) if (o.identity.id !== id) problems.push(`override for ${o.identity.id} applied to ${id}`);

  const from = (origin: RowOrigin) => <T>(r: T) => ({ ...r, origin });
  let controls: ProfileControl[] = (controlsFile?.rows ?? []).map(from('extension'));
  let triggers: ProfileTrigger[] = (triggersFile?.rows ?? []).map(from('extension'));
  for (const o of overrides) {
    controls = merge(controls, (o.controls ?? []).map(from('override')), controlKey);
    triggers = merge(triggers, (o.triggers ?? []).map(from('override')), triggerKey);
  }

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
      if (rows.length !== 1) problems.push(`voice ${vid}: trigger "${def.trigger}" matches ${rows.length} MIDI Guide note rows, needs exactly 1`);
      else {
        note = rows[0].note_number_default_value ?? rows[0].note_number_min_value ?? null;
        channel = rows[0].midi_channel;
        name ??= rows[0].sound_name;
        if (note === null) problems.push(`voice ${vid}: trigger "${def.trigger}" has no note number`);
      }
    }
    const vcontrols = (def.controls ?? []).flatMap((ref) => {
      const rows = findRows(controls, ref, (r) => r.parameter_name, (r) => r.section);
      if (rows.length !== 1) {
        problems.push(`voice ${vid}: control "${ref}" matches ${rows.length} MIDI Guide rows, needs exactly 1`);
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
    if (n !== 1) problems.push(`engine.cc_types: "${ref}" matches ${n} MIDI Guide rows, needs exactly 1`);
  }
  const range = engine?.note_range;
  if (range && range[0] > range[1]) problems.push('engine.note_range: low above high');
  for (const [reg, r] of Object.entries(engine?.registers ?? {})) {
    if (r && range && (r[0] < range[0] || r[1] > range[1])) problems.push(`engine.registers.${reg} lies outside note_range`);
  }

  const profile: DeviceProfile = {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: PROFILE_SCHEMA_VERSION as 1,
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
    base: { midi_guide: null, overrides: overrides.map((o) => o.upstream!) },
    layers: { midi_guide: false, extension: ext !== null, overrides: overrides.length },
    attribution: credits,
  };
  problems.push(...schemaProblems(profile, 'device-profile.schema.json'));
  if (problems.length) throw new ProfileError(`Profile ${id} does not resolve`, problems);
  return profile;
}
