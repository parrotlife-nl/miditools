/**
 * My devices (Profiles proposal §7): profiles the user made or changed, kept in this browser in core's `profiles`
 * storage namespace (Core spec §4.7). A device is a MIDI Guide CSV part (CC and note rows, as MIDI Guide CSV text) plus
 * an extension (`.mtdevice`), resolved in the browser exactly as the build resolves the repository's devices. Its
 * attribution comes from its record: where it started and whether it was changed here (CC BY-SA 4.0 §3(a)). Records
 * carry a schema version; another version is refused with a notice, never migrated.
 */
import {
  EXTENSIONS_ATTRIBUTION,
  extensionFromProfile,
  generalMidi,
  midiGuideAttribution,
  parseCsvRecords,
  parseMidiGuideControls,
  parseMidiGuideTriggers,
  ProfileError,
  profileIdFor,
  PROFILES_VERSION,
  profileRows,
  resolveProfile,
  storeDelete,
  storeGet,
  storeKeys,
  storePut,
  validateExtension,
  writeMidiGuideControls,
  writeMidiGuideTriggers,
} from '@miditools/core';
import type { Attribution, DeviceExtension, DeviceIdentity, DeviceProfile, DeviceRows, ExtensionVoice, MidiGuideControl, MidiGuidePin, MidiGuideTrigger } from '@miditools/core';
import { deviceName } from './model';

export const MY_DEVICE_KIND = 'profiles-my-device';
export const MY_DEVICE_VERSION = 2;
const NS = 'profiles';
const PREFIX = 'mine:';

/** Where the CC and note rows of imported files come from, as the user said at import. */
export type RowsFrom = { from: 'midi-guide'; repository?: string; commit?: string } | { from: 'own' };

/** Where an imported `.mtdevice` comes from, as the user said at import when the files carried no credits. */
export type ExtensionFrom = { from: 'miditools' } | { from: 'own' };

/** How a device started, kept for its attribution. */
export type MyDeviceSource =
  /** A copy of a device in the list, with that profile's attribution as it was. */
  | { kind: 'built-in'; attribution: Attribution[] }
  /** A similar device's extension; `from` names that device. */
  | { kind: 'similar'; from: string }
  | { kind: 'general-midi' }
  /**
   * Imported files. `credits`: the credits the files carried (a contribution's ATTRIBUTION.json, or a `.mtdevice`'s
   * Attribution line), which then stand for everything in them; otherwise the user's answers decide.
   */
  | { kind: 'files'; rows: RowsFrom; extension: ExtensionFrom; credits: Attribution[] | null };

export interface MyDevice {
  app: 'miditools';
  kind: typeof MY_DEVICE_KIND;
  schemaVersion: typeof MY_DEVICE_VERSION;
  /** Storage key and route (`#/mine/<key>`): its own namespace, so a My device never collides with a built-in id. */
  key: string;
  /** The user's name for it in My devices; the profile keeps MIDI Guide's maker and model. */
  label: string;
  created: string;
  modified: string;
  /** When its extension was last changed in My devices; null while it is as it started. */
  changed: string | null;
  /** When its CC or note rows were last changed in My devices; null while they are as they started. */
  rowsChanged: string | null;
  /** How it was started, in words, for the list and the device page. */
  started: string;
  source: MyDeviceSource;
  /** The MIDI Guide copy the rows started from; null for rows from no known copy. Once the rows are changed here they resolve as the user's own (`pin: null`), credited to this copy with the change. */
  pin: MidiGuidePin | null;
  /** MIDI Guide `<Device>.csv` text; '' when the device has no CC rows. */
  controlsCsv: string;
  /** MIDI Guide `<Device>.triggers.csv` text; '' when it has no note rows. */
  triggersCsv: string;
  extension: DeviceExtension;
}

/** A stored record that is not opened: another schema version, or not a My device record at all. */
export interface RefusedRecord {
  key: string;
  reason: string;
  /** The record as stored, unconverted, to download and keep. */
  text: string;
}

export class MyDeviceVersionError extends Error {
  constructor(readonly key: string, found: unknown) {
    super(`Saved by another version of Profiles (My devices format version ${String(found)}); this version reads version ${MY_DEVICE_VERSION} only, so it is not opened.`);
    this.name = 'MyDeviceVersionError';
  }
}

/** A short key of lower-case letters and digits, new for every device. */
export const newKey = (now = Date.now(), rand = Math.random): string => `d${now.toString(36)}${Math.floor(rand() * 36 ** 4).toString(36).padStart(4, '0')}`;

// ---- rows ----

export function deviceRows(d: Pick<MyDevice, 'controlsCsv' | 'triggersCsv'>): DeviceRows {
  return {
    controls: d.controlsCsv ? parseMidiGuideControls(d.controlsCsv).rows : [],
    triggers: d.triggersCsv ? parseMidiGuideTriggers(d.triggersCsv).rows : [],
  };
}

/** The device with these rows, written as MIDI Guide CSV under the extension's maker and model. */
export function withRows<D extends Pick<MyDevice, 'extension' | 'controlsCsv' | 'triggersCsv'>>(d: D, rows: DeviceRows): D {
  const { manufacturer, model: device } = d.extension.identity;
  return {
    ...d,
    controlsCsv: rows.controls.length ? writeMidiGuideControls({ manufacturer, device, rows: rows.controls }) : '',
    triggersCsv: rows.triggers.length ? writeMidiGuideTriggers({ manufacturer, device, rows: rows.triggers }) : '',
  };
}

type Data = Pick<MyDevice, 'controlsCsv' | 'triggersCsv' | 'extension'>;
/** Whether two versions of a device differ in their CC or note rows. */
export const rowsDiffer = (a: Data, b: Data): boolean => a.controlsCsv !== b.controlsCsv || a.triggersCsv !== b.triggersCsv;
/** Whether two versions of a device differ in their extension. */
export const extensionDiffers = (a: Data, b: Data): boolean => JSON.stringify(a.extension) !== JSON.stringify(b.extension);

// ---- attribution ----

const day = (iso: string) => iso.slice(0, 10);
/** A work's changes text with the date it was changed in My devices after it. */
const withChange = (changes: string, iso: string | null) => (iso ? `${changes.replace(/\.\s*$/, '')}; changed in My devices on ${day(iso)}` : changes);
// Work, creator, licence, link and licence-text name of MIDI Guide, as core credits it.
const MIDI_GUIDE = midiGuideAttribution({ repository: '', commit: '', path: '' });

/** Where imported MIDI Guide rows come from, as far as the user said: a commit link, the repository, or neither. */
export function midiGuideSource(rows: { repository?: string; commit?: string }): string {
  const repo = rows.repository?.trim();
  const commit = rows.commit?.trim();
  if (repo && commit) return `${repo}/tree/${commit}`;
  return repo ? `${repo} (version unknown)` : 'version unknown';
}

type Credited = Pick<MyDevice, 'source' | 'changed' | 'rowsChanged' | 'created' | 'pin' | 'controlsCsv' | 'triggersCsv'>;

const isGuide = (a: Attribution) => a.work === MIDI_GUIDE.work;

/** The MIDI Guide credit of the device's rows as they started, or null when they owe MIDI Guide nothing. */
function guideCredit(d: Credited): Attribution | null {
  const s = d.source;
  if (s.kind === 'built-in') return s.attribution.find(isGuide) ?? null;
  if (s.kind !== 'files') return null;
  if (s.credits) return s.credits.find(isGuide) ?? null;
  if (s.rows.from !== 'midi-guide') return null;
  return d.pin ? midiGuideAttribution(d.pin) : { ...MIDI_GUIDE, source: midiGuideSource(s.rows), changes: `Imported into My devices on ${day(d.created)}` };
}

/** The credits of the extension as it started: Miditools device extensions, when it comes from them. */
function extensionCredits(d: Credited): Attribution[] {
  const s = d.source;
  switch (s.kind) {
    case 'built-in':
      return s.attribution.filter((a) => !isGuide(a));
    case 'similar':
      return [{ ...EXTENSIONS_ATTRIBUTION, changes: `Adapted from ${s.from}` }];
    case 'files':
      if (s.credits) return s.credits.filter((a) => !isGuide(a));
      return s.extension.from === 'miditools' ? [{ ...EXTENSIONS_ATTRIBUTION, changes: `Imported into My devices on ${day(d.created)}` }] : [];
    case 'general-midi':
      return [];
  }
}

const sameCredit = (a: Attribution, b: Attribution) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * What the device is resolved with: rows still as MIDI Guide's pinned copy has them go in with their `pin`, and core
 * adds MIDI Guide's credit; rows changed here (or from a copy core can't credit as is) go in with `pin: null` and their
 * MIDI Guide credit is in `attribution`, saying when they were changed. The extension's credits follow, dated when the
 * extension was changed. General MIDI (CC0) and the user's own data credit nothing.
 */
export function myDeviceInputs(d: Credited): { pin: MidiGuidePin | null; attribution: Attribution[] } {
  const ext = extensionCredits(d).map((a) => ({ ...a, changes: withChange(a.changes, d.changed) }));
  const guide = guideCredit(d);
  const rows = !!(d.controlsCsv || d.triggersCsv);
  if (rows && d.pin && !d.rowsChanged && guide && sameCredit(guide, midiGuideAttribution(d.pin))) return { pin: d.pin, attribution: ext };
  return { pin: null, attribution: [...(guide ? [{ ...guide, changes: withChange(guide.changes, d.rowsChanged) }] : []), ...ext] };
}

/** The works a My device credits, as its resolved profile lists them. */
export function myDeviceAttribution(d: Credited): Attribution[] {
  const { pin, attribution } = myDeviceInputs(d);
  return [...(pin ? [midiGuideAttribution(pin)] : []), ...attribution];
}

const isCredit = (a: unknown): a is Attribution => {
  if (!a || typeof a !== 'object') return false;
  const o = a as Record<string, unknown>;
  const keys = Object.keys(o);
  const text = ['work', 'creator', 'licence', 'licence_url', 'source', 'changes'];
  return text.every((k) => typeof o[k] === 'string' && o[k] !== '') && (o.notice === undefined || typeof o.notice === 'string') && keys.every((k) => text.includes(k) || k === 'notice');
};

/** Credits written as JSON (a contribution's ATTRIBUTION.json, a `.mtdevice`'s Attribution line); null when they aren't. */
export function parseCredits(text: string): Attribution[] | null {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) && v.length > 0 && v.every(isCredit) ? v.map((a) => ({ ...a })) : null;
  } catch {
    return null;
  }
}

// ---- resolving ----

/** Where a My device's rows come from, for its page: a MIDI Guide copy (pinned or not), the user's own, or none yet. */
export type RowsOrigin =
  | { kind: 'midi-guide'; pin: MidiGuidePin; changed: string | null }
  | { kind: 'midi-guide-unpinned'; source: string; changed: string | null }
  | { kind: 'own' }
  | { kind: 'none' };

export function rowsOrigin(d: Credited): RowsOrigin {
  const guide = guideCredit(d);
  if (guide) return d.pin ? { kind: 'midi-guide', pin: d.pin, changed: d.rowsChanged } : { kind: 'midi-guide-unpinned', source: guide.source, changed: d.rowsChanged };
  return d.controlsCsv || d.triggersCsv ? { kind: 'own' } : { kind: 'none' };
}

/** The device resolved as every tool reads a profile, with its own credits. Throws ProfileError listing every problem. */
export function resolveMyDevice(d: Credited & Pick<MyDevice, 'extension'>): DeviceProfile {
  const { pin, attribution } = myDeviceInputs(d);
  const rows = d.controlsCsv || d.triggersCsv ? { controlsCsv: d.controlsCsv || undefined, triggersCsv: d.triggersCsv || undefined, pin } : {};
  return resolveProfile({ ...rows, extension: d.extension, attribution });
}

export interface FieldProblem {
  /** The form field it belongs to (`identity.id`, `controls.3.cc_msb`, `voices.kick.trigger`, `sources.1.about`, `engine.polyphony`), or null. */
  field: string | null;
  message: string;
}

/** The form field of a problem's JSON path (core's ProfileError.problems): `controls[3].cc_msb` → `controls.3.cc_msb`. */
export const fieldOf = (path: string | null): string | null => (path === null ? null : path.replace(/\[(\d+)\]/g, '.$1'));

type Resolvable = Parameters<typeof resolveMyDevice>[0];

/** Every problem with the device, each with its field; empty when it resolves. Voice ids must be vocabulary ids. */
export function deviceProblems(d: Resolvable, isVoiceId: (id: string) => boolean): FieldProblem[] {
  const out: FieldProblem[] = Object.keys(d.extension.voices ?? {})
    .filter((id) => !isVoiceId(id))
    .map((id) => ({ field: `voices.${id}`, message: `voice ${id}: not a voice id of the vocabulary` }));
  try {
    resolveMyDevice(d);
  } catch (e) {
    if (!(e instanceof ProfileError)) throw e;
    out.push(...e.problems.map((p) => ({ field: fieldOf(p.path), message: p.message })));
  }
  return out;
}

// ---- starting a device ----

export interface StartOptions {
  key: string;
  now: Date;
}

function record(opts: StartOptions, started: string, source: MyDeviceSource, pin: MidiGuidePin | null, extension: DeviceExtension, rows: DeviceRows): MyDevice {
  const at = opts.now.toISOString();
  const base: MyDevice = {
    app: 'miditools',
    kind: MY_DEVICE_KIND,
    schemaVersion: MY_DEVICE_VERSION,
    key: opts.key,
    label: deviceName(extension.identity.manufacturer, extension.identity.model),
    created: at,
    modified: at,
    changed: null,
    rowsChanged: null,
    started,
    source,
    pin,
    controlsCsv: '',
    triggersCsv: '',
    extension: validateExtension(extension),
  };
  return withRows(base, rows);
}

const idFor = (manufacturer: string, model: string): DeviceIdentity => ({ id: profileIdFor(model), manufacturer: manufacturer.trim(), model: model.trim() });

/** (a) A copy of a device in the index, to change: its MIDI Guide rows, its extension, its sources, notes and attribution. */
export function fromBuiltIn(p: DeviceProfile, opts: StartOptions): MyDevice {
  return record(opts, `Copy of ${deviceName(p.manufacturer, p.model)} (profile data ${PROFILES_VERSION})`, { kind: 'built-in', attribution: structuredClone(p.attribution) }, p.base.midi_guide, extensionFromProfile(p), profileRows(p));
}

/** The sections of an extension that hold data, as source paths. */
const sectionsOf = (ext: DeviceExtension) => (['voices', 'engine', 'sequencer', 'storage', 'timing'] as const).filter((s) => ext[s] !== undefined);

/**
 * (b) A new device that works like General MIDI: its CC and note rows, voices and engine under the new maker and
 * model. General MIDI's sources speak about General MIDI, not this device, so its facts start untested.
 */
export function fromGeneralMidi(identity: { manufacturer: string; model: string }, opts: StartOptions, gm: DeviceProfile = generalMidi()): MyDevice {
  const { sources: _s, notes: _n, ...rest } = extensionFromProfile(gm);
  const ext: DeviceExtension = { ...rest, identity: idFor(identity.manufacturer, identity.model) };
  const started = `Started from ${gm.model}`;
  const about = [...(gm.controls.length ? ['controls'] : []), ...(gm.triggers.length ? ['triggers'] : []), ...sectionsOf(ext)];
  ext.sources = [{ about, source: started, status: 'untested' }];
  return record(opts, started, { kind: 'general-midi' }, null, ext, profileRows(gm));
}

/**
 * (c) A new device with a similar device's extension: voices (by note number, since its note rows stay behind),
 * engine without CC types (they name its CC rows), sequencer, storage and timing. No rows, sources or notes: those
 * are about the other device. What was copied is one untested source.
 */
export function fromSimilar(p: DeviceProfile, identity: { manufacturer: string; model: string }, opts: StartOptions): MyDevice {
  const voices: Record<string, ExtensionVoice> = {};
  for (const [id, v] of Object.entries(p.voices)) voices[id] = { ...(v.name !== id ? { name: v.name } : {}), ...(v.note !== null ? { note: v.note } : {}) };
  const engine = p.engine ? (({ cc_types: _c, ...e }) => e)(structuredClone(p.engine)) : undefined;
  const ext: DeviceExtension = {
    app: 'miditools',
    kind: 'device-extension',
    schemaVersion: 1,
    identity: idFor(identity.manufacturer, identity.model),
    ...(Object.keys(voices).length ? { voices } : {}),
    ...(engine && Object.keys(engine).length ? { engine } : {}),
    ...(p.sequencer ? { sequencer: structuredClone(p.sequencer) } : {}),
    ...(p.storage ? { storage: structuredClone(p.storage) } : {}),
    ...(p.timing ? { timing: structuredClone(p.timing) } : {}),
  };
  const from = deviceName(p.manufacturer, p.model);
  const started = `Extension copied from ${from} (profile data ${PROFILES_VERSION})`;
  const about = sectionsOf(ext);
  if (about.length) ext.sources = [{ about, source: started, status: 'untested' }];
  return record(opts, started, { kind: 'similar', from }, null, ext, { controls: [], triggers: [] });
}

export interface CsvFile {
  name: string;
  text: string;
}

export interface ImportProblem {
  file: string | null;
  message: string;
}

/**
 * The notes line a bare `.mtdevice` export carries its credits in, as JSON after this prefix; read back and dropped
 * when the file is imported.
 */
export const ATTRIBUTION_NOTE = 'Attribution: ';
/** The end of a contribution's machine-readable credits file name, next to ATTRIBUTION.txt. */
export const CREDITS_FILE = 'ATTRIBUTION.json';

const isMtdevice = (f: CsvFile) => /\.mtdevice$/i.test(f.name) || f.text.trimStart().startsWith('{');
const isCredits = (f: CsvFile) => f.name.endsWith(CREDITS_FILE);

/** The credits on a `.mtdevice`'s Attribution line; undefined without one, null when it can't be read. */
function lineCredits(notes: readonly string[] | undefined): Attribution[] | null | undefined {
  const line = (notes ?? []).find((n) => n.startsWith(ATTRIBUTION_NOTE));
  return line === undefined ? undefined : parseCredits(line.slice(ATTRIBUTION_NOTE.length));
}

/** The answers an import needs from the user, given the files: records restore as they are; credits answer both. */
export interface ImportNeeds {
  /** Export all records: they restore exactly, and no question applies. */
  records: boolean;
  /** Where the CSV rows come from. */
  rows: boolean;
  /** Where the `.mtdevice` comes from. */
  extension: boolean;
}

export function importNeeds(files: readonly CsvFile[]): ImportNeeds {
  const records = files.some((f) => f.name.startsWith(`${RECORDS_FOLDER}/`) && f.name.endsWith('.json'));
  const mtdevices = files.filter((f) => /\.mtdevice$/i.test(f.name));
  const credited =
    files.some(isCredits) ||
    mtdevices.some((f) => {
      try {
        return !!lineCredits((JSON.parse(f.text) as DeviceExtension).notes);
      } catch {
        return false;
      }
    });
  return { records, rows: !records && !credited && files.some((f) => /\.csv$/i.test(f.name)), extension: !records && !credited && mtdevices.length > 0 };
}

/** The answers to the import's questions; null where the user gave none. */
export interface ImportAnswers {
  rows: RowsFrom | null;
  extension: ExtensionFrom | null;
}
const MIDI_GUIDE_COMMIT = /^[0-9a-f]{40}$/;

/**
 * (d) A device from files: MIDI Guide CSV (a `<Device>.csv` for CCs, a `<Device>.triggers.csv` for notes, told apart
 * by their header), at most one `.mtdevice` extension and the credits they carry, as Contribute exports them. The
 * credits decide the attribution; without them the user's answers do, needed for rows and for a `.mtdevice`. Every
 * problem is listed (wrong header, a number that isn't whole, rows for two devices, an extension core's schema
 * refuses, a row it refuses); a device is only made from files without problems.
 */
export function fromFiles(files: readonly CsvFile[], answers: ImportAnswers, opts: StartOptions): { device: MyDevice } | { problems: ImportProblem[] } {
  const problems: ImportProblem[] = [];
  if (!files.length) return { problems: [{ file: null, message: 'No file chosen.' }] };
  const { rows } = answers;
  let credits: Attribution[] | null = null;
  let carried: Attribution[] | null = null;
  let controls: { file: string; manufacturer: string; device: string; rows: MidiGuideControl[] } | null = null;
  let triggers: { file: string; manufacturer: string; device: string; rows: MidiGuideTrigger[] } | null = null;
  let ext: { file: string; value: DeviceExtension } | null = null;
  for (const f of files) {
    const text = f.text.replace(/^﻿/, '');
    try {
      if (isCredits(f)) {
        if (credits) throw new Error('a second credits file');
        credits = parseCredits(text);
        if (!credits) throw new Error('not a list of credits: the file can’t be read, so the credits would be lost');
        continue;
      }
      if (isMtdevice(f)) {
        if (ext) throw new Error(`a second .mtdevice file (${ext.file} is one already)`);
        let value: DeviceExtension;
        try {
          value = JSON.parse(text) as DeviceExtension;
        } catch {
          throw new Error('not a .mtdevice file: it is not JSON');
        }
        const line = lineCredits(value.notes);
        if (line === null) throw new Error('its Attribution line can’t be read, so the credits would be lost');
        carried = line ?? null;
        const notes = (value.notes ?? []).filter((n) => !n.startsWith(ATTRIBUTION_NOTE));
        const { notes: _n, created: _c, ...rest } = value;
        const checked = validateExtension({ ...rest, ...(notes.length ? { notes } : {}) }, f.name);
        if (checked.kind !== 'device-extension') throw new Error('an override, not a device extension: overrides belong in the repository with their upstream pull request');
        ext = { file: f.name, value: checked };
        continue;
      }
      const devices = new Set(parseCsvRecords(text).slice(1).filter((r) => r.some((x) => x !== '')).map((r) => `${(r[0] ?? '').trim()} ${(r[1] ?? '').trim()}`.trim()));
      if (devices.size > 1) throw new Error(`rows for more than one device (${[...devices].join(', ')}); a MIDI Guide CSV holds one device`);
      if (text.split(/\r?\n/, 1)[0]?.includes('sound_name')) {
        if (triggers) throw new Error(`a second note CSV (${triggers.file} is one already)`);
        triggers = { file: f.name, ...parseMidiGuideTriggers(text) };
      } else {
        if (controls) throw new Error(`a second CC CSV (${controls.file} is one already)`);
        controls = { file: f.name, ...parseMidiGuideControls(text) };
      }
    } catch (e) {
      problems.push({ file: f.name, message: e instanceof Error ? e.message : String(e) });
    }
  }
  if (problems.length) return { problems };
  const parts = [controls, triggers].filter((x): x is NonNullable<typeof x> => x !== null);
  for (const part of parts) {
    if (!part.manufacturer || !part.device) problems.push({ file: part.file, message: 'The manufacturer and device columns are empty: MIDI Guide CSV names the device on every row.' });
    if (!part.rows.length) problems.push({ file: part.file, message: 'The file has a header but no rows.' });
  }
  if (controls && triggers && (controls.manufacturer !== triggers.manufacturer || controls.device !== triggers.device)) {
    problems.push({ file: triggers.file, message: `This file is for ${triggers.manufacturer} ${triggers.device}, ${controls.file} for ${controls.manufacturer} ${controls.device}.` });
  }
  credits ??= carried;
  if (parts.length && !rows && !credits) problems.push({ file: null, message: 'Say where the CC and note rows come from: MIDI Guide, or your own data.' });
  if (ext && !answers.extension && !credits) problems.push({ file: ext.file, message: 'Say where the extension comes from: Miditools device extensions, or your own data.' });
  if (rows?.from === 'midi-guide' && rows.repository?.trim() && !/^https:\/\//.test(rows.repository.trim())) problems.push({ file: null, message: 'The MIDI Guide repository is a link starting with https://.' });
  if (problems.length) return { problems };
  if (!parts.length && !ext) return { problems: [{ file: null, message: 'No CSV or .mtdevice file among the files chosen.' }] };

  const names = [...parts.map((x) => x.file), ...(ext ? [ext.file] : [])];
  const started = `Imported from ${names.join(' and ')}`;
  const extension: DeviceExtension = ext?.value ?? {
    app: 'miditools',
    kind: 'device-extension',
    schemaVersion: 1,
    identity: idFor(parts[0].manufacturer, parts[0].device),
    sources: [{ about: [...(controls ? ['controls'] : []), ...(triggers ? ['triggers'] : [])], source: started, status: 'untested' }],
  };
  // Carried credits stand for the rows too: a MIDI Guide credit there gives the version.
  const guide = credits?.find((a) => a.work === MIDI_GUIDE.work);
  const fromCredit = guide && /^(https:\/\/\S+)\/tree\/([0-9a-f]{40})$/.exec(guide.source);
  const from: RowsFrom = credits ? (guide ? { from: 'midi-guide', ...(fromCredit ? { repository: fromCredit[1], commit: fromCredit[2] } : {}) } : { from: 'own' }) : (rows ?? { from: 'own' });
  const commit = from.from === 'midi-guide' ? from.commit?.trim() : undefined;
  const repo = from.from === 'midi-guide' ? from.repository?.trim() : undefined;
  const { manufacturer, model } = extension.identity;
  // A full commit of a named repository is a MIDI Guide pin, as the build's devices have.
  const pin = parts.length && repo && commit && MIDI_GUIDE_COMMIT.test(commit) ? { repository: repo, commit, path: `${manufacturer}/${model}` } : null;
  const extFrom: ExtensionFrom = ext ? (answers.extension ?? { from: 'own' }) : { from: 'own' };
  const d: MyDevice = {
    app: 'miditools',
    kind: MY_DEVICE_KIND,
    schemaVersion: MY_DEVICE_VERSION,
    key: opts.key,
    label: deviceName(manufacturer, model),
    created: opts.now.toISOString(),
    modified: opts.now.toISOString(),
    changed: null,
    rowsChanged: null,
    started,
    source: { kind: 'files', rows: parts.length ? from : { from: 'own' }, extension: extFrom, credits },
    pin,
    controlsCsv: '',
    triggersCsv: '',
    extension,
  };
  // The CSV is written again from its parsed rows (the same rows, LF line endings); its device column must match the
  // extension's identity.
  const out: MyDevice = { ...d, controlsCsv: controls ? writeMidiGuideControls(controls) : '', triggersCsv: triggers ? writeMidiGuideTriggers(triggers) : '' };
  try {
    resolveMyDevice(out);
  } catch (e) {
    if (!(e instanceof ProfileError)) throw e;
    return {
      problems: e.problems.map((p) => {
        // A row problem is said as the CSV numbers it: the header is row 1.
        const r = p.path === null ? null : /^(controls|triggers)\[(\d+)\](?:\.(\w+))?/.exec(p.path);
        if (!r) return { file: null, message: p.message };
        return { file: (r[1] === 'controls' ? controls?.file : triggers?.file) ?? null, message: `CSV row ${Number(r[2]) + 2}${r[3] ? `, ${r[3]}` : ''}: ${p.message.replace(/^\S+:\s*/, '')}` };
      }),
    };
  }
  return { device: out };
}

// ---- storage ----

function readRecord(key: string, text: string): MyDevice {
  let rec: Partial<MyDevice>;
  try {
    rec = JSON.parse(text) as Partial<MyDevice>;
  } catch {
    throw new MyDeviceVersionError(key, 'unknown (not readable)');
  }
  if (rec.kind !== MY_DEVICE_KIND || rec.schemaVersion !== MY_DEVICE_VERSION) throw new MyDeviceVersionError(key, rec.schemaVersion);
  return rec as MyDevice;
}

/** Folder of the device records in an Export all ZIP, from which the devices are restored exactly. */
export const RECORDS_FOLDER = 'My devices records';

/** A record as written into an Export all ZIP. */
export const recordFile = (d: MyDevice) => ({ name: `${RECORDS_FOLDER}/${d.key}.json`, data: JSON.stringify(d, null, 2) + '\n' });

/**
 * The devices of an Export all ZIP's records, each checked (version, and that it still resolves). A key already
 * taken (the device is still here) gets a new one, so restoring never overwrites.
 */
export function restoreRecords(entries: readonly CsvFile[], taken: ReadonlySet<string>, key: () => string): { devices: MyDevice[]; problems: ImportProblem[] } {
  const devices: MyDevice[] = [];
  const problems: ImportProblem[] = [];
  const used = new Set(taken);
  for (const e of entries.filter((x) => x.name.startsWith(`${RECORDS_FOLDER}/`) && x.name.endsWith('.json'))) {
    try {
      const d = readRecord(e.name, e.text);
      resolveMyDevice(d);
      let k = d.key;
      while (used.has(k)) k = key();
      used.add(k);
      devices.push({ ...d, key: k });
    } catch (err) {
      const lines = err instanceof ProfileError ? err.problems.map((p) => p.message) : [(err as Error).message];
      problems.push(...lines.map((message) => ({ file: e.name, message })));
    }
  }
  return { devices, problems };
}

export interface MyDeviceList {
  devices: MyDevice[];
  refused: RefusedRecord[];
}

/** Every My device, newest change first, and the records refused (another version). Rejects when storage is unavailable. */
export async function listMyDevices(): Promise<MyDeviceList> {
  const keys = (await storeKeys(NS)).filter((k) => k.startsWith(PREFIX));
  const out: MyDeviceList = { devices: [], refused: [] };
  for (const k of keys) {
    const text = await storeGet(NS, k);
    if (text === undefined) continue;
    const key = k.slice(PREFIX.length);
    try {
      out.devices.push(readRecord(key, text));
    } catch (e) {
      out.refused.push({ key, reason: (e as Error).message, text });
    }
  }
  out.devices.sort((a, b) => b.modified.localeCompare(a.modified));
  return out;
}

/** One My device; undefined when there is none; throws MyDeviceVersionError for another version. */
export async function loadMyDevice(key: string): Promise<MyDevice | undefined> {
  const text = await storeGet(NS, PREFIX + key);
  return text === undefined ? undefined : readRecord(key, text);
}

/** Saves a device that resolves (ProfileError otherwise: nothing invalid is stored) with its modified time. */
export async function saveMyDevice(d: MyDevice, now = new Date()): Promise<MyDevice> {
  resolveMyDevice(d);
  const out = { ...d, modified: now.toISOString() };
  await storePut(NS, PREFIX + d.key, JSON.stringify(out));
  return out;
}

/**
 * Saves an edit of a stored device: rows that differ from `before` set `rowsChanged`, an extension that differs sets
 * `changed`, so the credits of just those works say they were changed here.
 */
export function saveEdit(before: MyDevice, after: MyDevice, now = new Date()): Promise<MyDevice> {
  const at = now.toISOString();
  return saveMyDevice({ ...after, changed: extensionDiffers(before, after) ? at : before.changed, rowsChanged: rowsDiffer(before, after) ? at : before.rowsChanged }, now);
}

export const deleteMyDevice = (key: string): Promise<void> => storeDelete(NS, PREFIX + key);

/** Renames a device in My devices (its label; the profile's maker and model stay MIDI Guide's). */
export async function renameMyDevice(key: string, label: string, now = new Date()): Promise<MyDevice> {
  const d = await loadMyDevice(key);
  if (!d) throw new Error('This device is no longer in My devices.');
  return saveMyDevice({ ...d, label: label.trim() || d.label }, now);
}
