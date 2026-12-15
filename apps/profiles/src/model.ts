/**
 * Browse and Device logic (Profiles proposal §7) without the DOM: filters over the index, and the groupings the device
 * page shows. Device data is read only through core's profile API (Core spec §3).
 */
import { searchProfiles } from '@miditools/core';
import type { DeviceProfile, DeviceType, MidiGuideControl, MidiGuideTrigger, ProfileIndexEntry, VerificationStatus } from '@miditools/core';

export type KnownKey = keyof ProfileIndexEntry['known'];

export interface BrowseState {
  query: string;
  /** '' for any type. */
  type: DeviceType | '';
  known: KnownKey[];
  /** '' for any status. */
  verification: VerificationStatus | '';
}

export const EMPTY_BROWSE: BrowseState = { query: '', type: '', known: [], verification: '' };

const TYPE_ORDER: DeviceType[] = ['drum_machine', 'groovebox', 'synth', 'sampler', 'other'];
const STATUS_ORDER: VerificationStatus[] = ['hardware', 'documentation', 'community', 'untested'];
/** The order the known-filters are offered in: the proposal's five first, then the rest of the index's flags. */
export const KNOWN_ORDER: KnownKey[] = ['notes', 'controls', 'engine', 'storage', 'timing', 'voices', 'sequencer'];

export const TYPE_LABEL: Record<DeviceType, string> = {
  drum_machine: 'Drum machine',
  groovebox: 'Groovebox',
  synth: 'Synth',
  sampler: 'Sampler',
  other: 'Other',
};
export const STATUS_LABEL: Record<VerificationStatus, string> = {
  hardware: 'Checked on hardware',
  documentation: 'From documentation',
  community: 'Community data, not checked',
  untested: 'Untested',
};
/** The Verification filter keeps a device with any fact of a status, so its choices say "has", unlike the one overall chip. */
export const FILTER_LABEL: Record<VerificationStatus, string> = {
  hardware: 'Has facts checked on hardware',
  documentation: 'Has facts from documentation',
  community: 'Has community data, not checked',
  untested: 'Has untested facts',
};
export const KNOWN_LABEL: Record<KnownKey, string> = {
  notes: 'Notes',
  controls: 'CCs',
  voices: 'Voices',
  engine: 'Engine',
  sequencer: 'Sequencer',
  storage: 'Storage',
  timing: 'Timing',
};

/** Statuses that need a warning next to the fact: nobody has checked them against a manual or a unit. */
export const isWeakStatus = (s: VerificationStatus): boolean => s === 'community' || s === 'untested';

/** The index entries that pass the browse state, in index order. */
export function browse(entries: readonly ProfileIndexEntry[], s: BrowseState): ProfileIndexEntry[] {
  return searchProfiles(entries, s.query, {
    ...(s.type ? { device_type: s.type } : {}),
    ...(s.verification ? { verification: s.verification } : {}),
    known: s.known,
  });
}

/** Device types the index actually has, in a fixed musical order, with how many devices each. */
export function deviceTypes(entries: readonly ProfileIndexEntry[]): [DeviceType, number][] {
  return TYPE_ORDER.map((t) => [t, entries.filter((e) => e.device_type === t).length] as [DeviceType, number]).filter(([, n]) => n > 0);
}

/** Verification statuses that occur in the index, strongest first, with how many devices carry each. */
export function statusesPresent(entries: readonly ProfileIndexEntry[]): [VerificationStatus, number][] {
  return STATUS_ORDER.map((s) => [s, entries.filter((e) => e.verification?.includes(s)).length] as [VerificationStatus, number]).filter(([, n]) => n > 0);
}

/** Voice ids that use a MIDI Guide control row (by name plus CC or NRPN), primary voices first. */
export function voicesForControl(p: DeviceProfile, row: MidiGuideControl): string[] {
  const ids = Object.entries(p.voices)
    .filter(([, v]) =>
      v.controls.some(
        (c) =>
          c.name === row.parameter_name &&
          c.cc === row.cc_msb &&
          (c.nrpn ? c.nrpn[0] === row.nrpn_msb && c.nrpn[1] === row.nrpn_lsb : row.nrpn_msb === undefined || row.nrpn_lsb === undefined),
      ),
    )
    .map(([id]) => id);
  return [...ids.filter((id) => !id.endsWith('_alt')), ...ids.filter((id) => id.endsWith('_alt'))];
}

export interface ControlGroup {
  /** MIDI Guide's section, else the name of the voice the rows belong to, else null (neither is known). */
  title: string | null;
  by: 'section' | 'voice' | 'none';
  rows: { row: MidiGuideControl; voices: string[] }[];
}

/**
 * CC and NRPN rows grouped by MIDI Guide section, in the order the sections first appear. A row without a section goes
 * under the first (primary) voice that uses it, so a drum machine without sections still reads per instrument; rows
 * with neither come last, in one group without a title.
 */
export function controlGroups(p: DeviceProfile): ControlGroup[] {
  const groups = new Map<string, ControlGroup>();
  const loose: ControlGroup = { title: null, by: 'none', rows: [] };
  for (const row of p.controls) {
    const voices = voicesForControl(p, row);
    const section = row.section?.trim();
    let g: ControlGroup;
    if (section) {
      const key = `s:${section}`;
      g = groups.get(key) ?? { title: section, by: 'section', rows: [] };
      groups.set(key, g);
    } else if (voices.length) {
      const key = `v:${voices[0]}`;
      g = groups.get(key) ?? { title: p.voices[voices[0]].name, by: 'voice', rows: [] };
      groups.set(key, g);
    } else g = loose;
    g.rows.push({ row, voices });
  }
  return [...groups.values(), ...(loose.rows.length ? [loose] : [])];
}

/** MIDI Guide note rows grouped by section (General MIDI's drum map, a device's default and alternate note maps). */
export function triggerGroups(p: DeviceProfile): { title: string | null; rows: MidiGuideTrigger[] }[] {
  const groups = new Map<string, { title: string | null; rows: MidiGuideTrigger[] }>();
  for (const row of p.triggers) {
    const title = row.section?.trim() || null;
    const g = groups.get(title ?? '') ?? { title, rows: [] };
    groups.set(title ?? '', g);
    g.rows.push(row);
  }
  return [...groups.values()];
}

/** The note a MIDI Guide note row plays, written as "36" or "36–40" for a range. */
export function triggerNotes(t: MidiGuideTrigger): string {
  const lo = t.note_number_min_value ?? t.note_number_default_value;
  const hi = t.note_number_max_value ?? lo;
  if (lo === undefined) return '';
  return hi !== undefined && hi !== lo ? `${lo}–${hi}` : String(lo);
}

/** "CC 20", "CC 0/32" (MSB/LSB), "NRPN 1/5" or both, for one control row. */
export function controlAddress(r: MidiGuideControl): string {
  const parts: string[] = [];
  if (r.cc_msb !== undefined) parts.push(r.cc_lsb !== undefined ? `CC ${r.cc_msb}/${r.cc_lsb}` : `CC ${r.cc_msb}`);
  if (r.nrpn_msb !== undefined) parts.push(r.nrpn_lsb !== undefined ? `NRPN ${r.nrpn_msb}/${r.nrpn_lsb}` : `NRPN ${r.nrpn_msb}`);
  return parts.join(', ');
}

/** "0–127" (min–max), or '' when MIDI Guide gives neither. */
export function controlRange(r: MidiGuideControl): string {
  const min = r.cc_min_value ?? r.nrpn_min_value;
  const max = r.cc_max_value ?? r.nrpn_max_value;
  return min === undefined && max === undefined ? '' : `${min ?? '?'}–${max ?? '?'}`;
}

/** Maker and model as a musician says them: "Roland TR-8S", but "General MIDI Level 1" rather than the maker twice. */
export const deviceName = (manufacturer: string, model: string): string =>
  model.toLowerCase().startsWith(manufacturer.toLowerCase()) ? model : `${manufacturer} ${model}`;

/** Bytes as the MIDI world writes them: "41", "00 20 33". */
export const hexBytes = (bytes: readonly number[]): string => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
