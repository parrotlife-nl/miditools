/**
 * Contribute (Profiles proposal §7, §11): CC and note rows as MIDI Guide CSV for an upstream pull request or an email
 * to MIDI Guide, the extension as a `.mtdevice` file for a pull request to Miditools, the attribution CC BY-SA 4.0
 * asks to travel with both, and a checklist of what is still missing. Everything is read from the profile's data.
 */
import { MIDI_GUIDE_NOTICE, PROFILES_PATH, safeName, validateExtension, writeMidiGuideControls, writeMidiGuideTriggers, zipFiles } from '@miditools/core';
import type { Attribution, DeviceExtension, DeviceProfile, NamedFile } from '@miditools/core';
import { ATTRIBUTION_NOTE, profileRows } from './mine';
import { profileSectionSources, sectionHasData, type ProfileSection } from './provenance';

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

/** The attribution in one line: each work, its creator, licence and link, source and changes. */
export const attributionLine = (list: readonly Attribution[]): string =>
  ATTRIBUTION_NOTE + list.map((a) => `${a.work}, ${a.creator}, ${a.licence} (${a.licence_url}), source ${a.source}, changes: ${a.changes}`).join('; ');

/**
 * The extension as `.mtdevice` text: the envelope with today's `created`, checked with core's schema first. With
 * `attribution` (a bare file, outside the ZIP that carries ATTRIBUTION.txt), one notes line says it.
 */
export function mtdeviceText(ext: DeviceExtension, now: Date, attribution: readonly Attribution[] = []): string {
  const { app, kind, schemaVersion, created: _old, notes, ...rest } = ext;
  const all = [...(notes ?? []).filter((n) => !n.startsWith(ATTRIBUTION_NOTE)), ...(attribution.length ? [attributionLine(attribution)] : [])];
  return JSON.stringify(validateExtension({ app, kind, schemaVersion, created: now.toISOString(), ...rest, ...(all.length ? { notes: all } : {}) }), null, 2) + '\n';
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

/** File names as MIDI Guide and profiles/ lay them out: `<Manufacturer>/<Device>.csv`. */
export function contributionNames(p: Pick<DeviceProfile, 'manufacturer' | 'model'>) {
  const stem = `${safeName(p.manufacturer)}/${safeName(p.model)}`;
  return { csv: `${stem}.csv`, triggers: `${stem}.triggers.csv`, mtdevice: `${stem}.mtdevice`, attribution: `${stem} ATTRIBUTION.txt`, upstream: `${stem} UPSTREAM-TODO.txt` };
}

/**
 * Every contribution file of one device, for a ZIP: CSV parts it has, the extension, the attribution when it credits
 * anything, and its known upstream corrections when it has some.
 */
export function contributionFiles(p: DeviceProfile, ext: DeviceExtension, now: Date): NamedFile[] {
  const names = contributionNames(p);
  const csv = controlsCsvOf(p);
  const trig = triggersCsvOf(p);
  const upstream = upstreamCorrections(p);
  return [
    ...(csv ? [{ name: names.csv, data: csv }] : []),
    ...(trig ? [{ name: names.triggers, data: trig }] : []),
    { name: names.mtdevice, data: mtdeviceText(ext, now) },
    ...(p.attribution.length ? [{ name: names.attribution, data: attributionText(p.attribution) }] : []),
    ...(upstream.length ? [{ name: names.upstream, data: upstream.map((t) => `${t.text} (${t.where})`).join('\n') + '\n' }] : []),
  ];
}

/** Whether any work credited names a licence text published next to the profiles (MIDI Guide's). */
export const needsNotice = (attribution: readonly Attribution[]): boolean => attribution.some((a) => a.notice === MIDI_GUIDE_NOTICE);

export type FetchText = (url: string) => Promise<string>;

/** MIDI Guide's licence text as published next to the resolved profiles. Rejects when it can't be loaded. */
export async function midiGuideNotice(get: FetchText = defaultFetch): Promise<string> {
  return get(PROFILES_PATH + MIDI_GUIDE_NOTICE);
}

async function defaultFetch(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`the MIDI Guide licence text could not be loaded (HTTP ${r.status})`);
  return r.text();
}

/** A ZIP of contribution files plus, once, the MIDI Guide licence text when any work credits MIDI Guide. */
export async function contributionZip(files: readonly NamedFile[], attribution: readonly Attribution[], get?: FetchText): Promise<Blob> {
  const notice = needsNotice(attribution) ? [{ name: MIDI_GUIDE_NOTICE, data: await midiGuideNotice(get) }] : [];
  return zipFiles([...files, ...notice]);
}

// ---- what is missing ----

export interface TodoLine {
  /** Where in the profile the line is: "notes", "storage route 1", "timing hints". */
  where: string;
  text: string;
}

const isTodo = (n: string) => n.startsWith('TODO');
/** The marker of a TODO line that asks for a correction upstream (PM decision, #149). */
export const UPSTREAM_TODO = 'TODO(upstream):';
/** A TODO line without its marker, as shown. */
export const todoText = (n: string) => n.replace(/^TODO(\(upstream\))?:?\s*/, '');

/** Every line that starts with TODO: the profile's notes, its storage routes' and recipes' notes, its timing hints. */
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

/** TODO lines marked `TODO(upstream):` (PM decision #149: listed here, no upstream PRs). */
export const upstreamCorrections = (p: DeviceProfile): TodoLine[] => todoLines(p).filter((t) => t.text.startsWith(UPSTREAM_TODO));

export interface MissingItem {
  /** Stable id for tests and the list's keys. */
  id: string;
  text: string;
}

const ENGINE_FIELDS: [keyof NonNullable<DeviceProfile['engine']>, string][] = [
  ['device_type', 'device type'],
  ['pitch_mode', 'pitch mode'],
  ['polyphony', 'polyphony'],
  ['note_range', 'note range'],
  ['clock_sync', 'clock sync'],
  ['velocity_response', 'velocity response'],
];

const SOURCED: ProfileSection[] = ['voices', 'engine', 'sequencer', 'storage', 'timing'];

/**
 * What the profile still lacks for a contribution: SysEx identity, voices, engine facts, sources, sections with data
 * that no source speaks for, and each TODO line. MIDI Guide rows are sourced by their pin; the user's own rows are not.
 */
export function missingFacts(p: DeviceProfile): MissingItem[] {
  const out: MissingItem[] = [];
  const id = p.identity;
  if (!id.sysex_manufacturer_id?.length) out.push({ id: 'identity.sysex_manufacturer_id', text: 'Identity: SysEx manufacturer id' });
  if (!id.sysex_model_id?.length) out.push({ id: 'identity.sysex_model_id', text: 'Identity: SysEx model id' });
  if (!id.identity_reply) out.push({ id: 'identity.identity_reply', text: 'Identity: Identity Reply pattern' });
  if (!Object.keys(p.voices).length) out.push({ id: 'voices', text: 'Voices: none mapped (kick, snare, bass…)' });
  if (!p.controls.length) out.push({ id: 'controls', text: 'CCs: no CC or NRPN rows' });
  if (!p.engine) out.push({ id: 'engine', text: 'Engine: no engine facts' });
  else {
    const gone = ENGINE_FIELDS.filter(([k]) => p.engine![k] === undefined).map(([, label]) => label);
    if (gone.length) out.push({ id: 'engine.fields', text: `Engine: ${gone.join(', ')}` });
  }
  if (!p.sources.length) out.push({ id: 'sources', text: 'Sources: none listed, so every fact is untested' });
  const rowSections: ProfileSection[] = p.base.midi_guide ? [] : ['controls', 'triggers'];
  const identitySourced = !(id.sysex_manufacturer_id || id.sysex_model_id || id.identity_reply || id.firmware) || profileSectionSources(p, 'identity').length > 0;
  const unsourced = [...(identitySourced ? [] : ['identity' as ProfileSection]), ...rowSections, ...SOURCED].filter(
    (s) => s === 'identity' || (sectionHasData(p, s) && profileSectionSources(p, s).length === 0),
  );
  if (unsourced.length) out.push({ id: 'unsourced', text: `No source for: ${unsourced.join(', ')}` });
  todoLines(p).forEach((t, i) => out.push({ id: `todo.${i}`, text: `To do (${t.where}): ${todoText(t.text)}` }));
  return out;
}
