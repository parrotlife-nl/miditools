/**
 * Contribute (Profiles proposal §7, §11): CC and note rows as MIDI Guide CSV for an upstream pull request or an email
 * to MIDI Guide, the extension as a `.mtdevice` file for a pull request to Miditools, the attribution CC BY-SA 4.0
 * asks to travel with both, and a checklist of what is still missing. Everything is read from the profile's data.
 */
import { ATTRIBUTION_NOTE, attributionText, controlsCsvOf, MIDI_GUIDE_NOTICE, PROFILES_PATH, safeName, todoLines, triggersCsvOf, validateExtension, zipFiles } from '@miditools/core';
import type { Attribution, DeviceExtension, DeviceProfile, NamedFile, TodoLine, UpstreamTodoDevice } from '@miditools/core';
import { CREDITS_FILE } from './mine';
import { profileSectionSources, sectionHasData, type ProfileSection } from './provenance';

/** The credits as one notes line: the prefix, then the credits as JSON, so an import reads them back exactly. */
export const attributionLine = (list: readonly Attribution[]): string => ATTRIBUTION_NOTE + JSON.stringify(list);

/**
 * The extension as `.mtdevice` text: the envelope with today's `created`, checked with core's schema first. With
 * `attribution` (a bare file, outside the ZIP that carries ATTRIBUTION.txt), one notes line says it.
 */
export function mtdeviceText(ext: DeviceExtension, now: Date, attribution: readonly Attribution[] = []): string {
  const { app, kind, schemaVersion, created: _old, notes, ...rest } = ext;
  const all = [...(notes ?? []).filter((n) => !n.startsWith(ATTRIBUTION_NOTE)), ...(attribution.length ? [attributionLine(attribution)] : [])];
  return JSON.stringify(validateExtension({ app, kind, schemaVersion, created: now.toISOString(), ...rest, ...(all.length ? { notes: all } : {}) }), null, 2) + '\n';
}

/** File names as MIDI Guide and profiles/ lay them out: `<Manufacturer>/<Device>.csv`. */
export function contributionNames(p: Pick<DeviceProfile, 'manufacturer' | 'model'>) {
  const stem = `${safeName(p.manufacturer)}/${safeName(p.model)}`;
  return { csv: `${stem}.csv`, triggers: `${stem}.triggers.csv`, mtdevice: `${stem}.mtdevice`, attribution: `${stem} ATTRIBUTION.txt`, credits: `${stem} ${CREDITS_FILE}`, upstream: `${stem} UPSTREAM-TODO.txt` };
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
    // The text for people, the JSON for an import, which keeps the credits exactly.
    ...(p.attribution.length ? [{ name: names.attribution, data: attributionText(p.attribution) }, { name: names.credits, data: JSON.stringify(p.attribution, null, 2) + '\n' }] : []),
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

/** The marker of a TODO line that asks for a correction upstream (PM decision, #149). */
export const UPSTREAM_TODO = 'TODO(upstream):';
/** A TODO line without its marker, as shown. */
export const todoText = (n: string) => n.replace(/^TODO(\(upstream\))?:?\s*/, '');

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

/** Where a device not in MIDI Guide yet has its MIDI chart: the manual, its edition, revision or firmware version in brackets, and PDF pages, or that it has none. */
export function chartText(chart: UpstreamTodoDevice['chart']): string {
  const manual = chart.edition ? `${chart.manual} (${chart.edition})` : chart.manual;
  return chart.pages ? `${manual}, PDF pages ${chart.pages}` : `${manual}; this manual has no MIDI chart`;
}

/** `load` run once and its result kept; a failure is not kept, so the next call loads again. */
export function onceUntilFailure<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | null = null;
  return () => {
    if (!kept) {
      const p = load();
      p.catch(() => {
        if (kept === p) kept = null;
      });
      kept = p;
    }
    return kept;
  };
}
