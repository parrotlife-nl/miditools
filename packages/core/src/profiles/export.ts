/**
 * A resolved profile taken apart again: its rows as MIDI Guide rows and CSV, the extension it was built from, its
 * attribution as text, and the lines still marked TODO (Profiles proposal §7, §11). Profiles uses these to copy a
 * device into My devices and to export a contribution; any tool that writes a profile back out uses the same.
 */
import { writeMidiGuideControls, writeMidiGuideTriggers } from './csv';
import type { Attribution, DeviceExtension, DeviceProfile, ExtensionVoice, MidiGuideControl, MidiGuideTrigger, ProfileControl, ProfileTrigger } from './types';

export interface DeviceRows {
  controls: MidiGuideControl[];
  triggers: MidiGuideTrigger[];
}

const ownRows = <T extends { origin?: unknown }>(r: T): Omit<T, 'origin'> => {
  const { origin: _origin, ...row } = r;
  return row;
};

/** A resolved profile's rows as MIDI Guide rows (without where each came from). */
export function profileRows(p: DeviceProfile): DeviceRows {
  return { controls: p.controls.map((r: ProfileControl) => ownRows(r)), triggers: p.triggers.map((r: ProfileTrigger) => ownRows(r)) };
}

/** The profile's CC rows as a MIDI Guide `<Device>.csv`; null when it has none. */
export function controlsCsvOf(p: DeviceProfile): string | null {
  const { controls } = profileRows(p);
  return controls.length ? writeMidiGuideControls({ manufacturer: p.manufacturer, device: p.model, rows: controls }) : null;
}

/** The profile's note rows as a MIDI Guide `<Device>.triggers.csv`; null when it has none. */
export function triggersCsvOf(p: DeviceProfile): string | null {
  const { triggers } = profileRows(p);
  return triggers.length ? writeMidiGuideTriggers({ manufacturer: p.manufacturer, device: p.model, rows: triggers }) : null;
}

/** "name" when unique among the rows, else "section/name" (resolveProfile's reference rule); null when even that is ambiguous. */
function rowRef<T>(rows: readonly T[], row: T, name: (r: T) => string, section: (r: T) => string | undefined): string | null {
  if (rows.filter((r) => name(r) === name(row)).length === 1) return name(row);
  const ref = `${section(row) ?? ''}/${name(row)}`;
  return rows.filter((r) => `${section(r) ?? ''}/${name(r)}` === ref).length === 1 ? ref : null;
}

const trigName = (r: MidiGuideTrigger) => r.sound_name;
const trigSection = (r: MidiGuideTrigger) => r.section;
const ctlName = (r: MidiGuideControl) => r.parameter_name;
const ctlSection = (r: MidiGuideControl) => r.section;

/**
 * The extension a resolved profile was built from, as far as the profile shows it: identity, sections, sources and
 * notes as they are; each voice points at its MIDI Guide note row when exactly one row plays its note on its channel
 * (else it keeps the note number), and at its control rows by reference. Resolving the profile's rows with it gives
 * the same voices again.
 */
export function extensionFromProfile(p: DeviceProfile): DeviceExtension {
  const voices: Record<string, ExtensionVoice> = {};
  for (const [id, v] of Object.entries(p.voices)) {
    const def: ExtensionVoice = {};
    let defaultName = id;
    if (v.note !== null) {
      const plays = p.triggers.filter((t) => (t.note_number_default_value ?? t.note_number_min_value) === v.note && t.midi_channel === v.channel);
      const row = plays.length === 1 ? plays[0] : plays.find((t) => t.sound_name === v.name);
      const ref = row ? rowRef(p.triggers, row, trigName, trigSection) : null;
      if (row && ref) {
        def.trigger = ref;
        defaultName = row.sound_name;
      } else def.note = v.note;
    }
    const controls = v.controls.flatMap((c) => {
      const row = p.controls.find((r) => r.parameter_name === c.name && r.cc_msb === c.cc && (c.nrpn ? r.nrpn_msb === c.nrpn[0] && r.nrpn_lsb === c.nrpn[1] : true));
      const ref = row ? rowRef(p.controls, row, ctlName, ctlSection) : null;
      return ref ? [ref] : [];
    });
    voices[id] = { ...(v.name !== defaultName ? { name: v.name } : {}), ...def, ...(controls.length ? { controls } : {}) };
  }
  return {
    app: 'miditools',
    kind: 'device-extension',
    schemaVersion: 1,
    identity: { ...p.identity },
    ...(Object.keys(voices).length ? { voices } : {}),
    ...(p.engine ? { engine: structuredClone(p.engine) } : {}),
    ...(p.sequencer ? { sequencer: structuredClone(p.sequencer) } : {}),
    ...(p.storage ? { storage: structuredClone(p.storage) } : {}),
    ...(p.timing ? { timing: structuredClone(p.timing) } : {}),
    ...(p.sources.length ? { sources: structuredClone(p.sources) } : {}),
    ...(p.notes.length ? { notes: [...p.notes] } : {}),
  };
}

/** The attribution as text, one block per work, from the profile's attribution data (CC BY-SA 4.0 §3(a)). */
export function attributionText(list: readonly Attribution[]): string {
  return (
    list
      .map((a) =>
        [`${a.work}`, `Creator: ${a.creator}`, `Licence: ${a.licence} (${a.licence_url})`, `Source: ${a.source}`, `Changes: ${a.changes}`, ...(a.notice ? [`Licence text: ${a.notice}`] : [])].join('\n'),
      )
      .join('\n\n') + '\n'
  );
}

export interface TodoLine {
  /** Where in the profile the line is: "notes", "storage route 1", "storage route 1, program storage recipe", "timing hints". */
  where: string;
  text: string;
}

const isTodo = (n: string) => n.startsWith('TODO');

/**
 * Every line that starts with TODO, wherever the profile keeps notes: its top-level notes, its storage routes' and
 * their recipes' notes, its timing hints. A superset of `profileTodos(p)` (top-level notes only, as plain strings),
 * which is also what the index's `todo` count counts; this one is the full list for a contribution checklist.
 */
export function todoLines(p: DeviceProfile): TodoLine[] {
  const out: TodoLine[] = p.notes.filter(isTodo).map((text) => ({ where: 'notes', text }));
  (p.storage?.routes ?? []).forEach((r, i) => {
    for (const text of (r.notes ?? []).filter(isTodo)) out.push({ where: `storage route ${i + 1}`, text });
    for (const [item, rec] of [...Object.entries(r.sysex_storage_recipes ?? {}), ...Object.entries(r.file_storage_recipes ?? {})]) {
      for (const text of (rec?.notes ?? []).filter(isTodo)) out.push({ where: `storage route ${i + 1}, ${item} storage recipe`, text });
    }
  });
  for (const text of (p.timing?.hints ?? []).filter(isTodo)) out.push({ where: 'timing hints', text });
  return out;
}
