/**
 * My devices (Profiles proposal §7): profiles the user made or changed, kept in this browser in core's `profiles`
 * storage namespace (Core spec §4.7). A device is a MIDI Guide CSV part (CC and note rows, as MIDI Guide CSV text) plus
 * an extension (`.mtdevice`), resolved in the browser exactly as the build resolves the repository's devices. Its
 * attribution comes from its record: where it started and whether it was changed here (CC BY-SA 4.0 §3(a)). Records
 * carry a schema version; another version is refused with a notice, never migrated.
 */
import {
  EXTENSIONS_ATTRIBUTION,
  generalMidi,
  midiGuideAttribution,
  parseCsvRecords,
  parseMidiGuideControls,
  parseMidiGuideTriggers,
  ProfileError,
  profileIdFor,
  PROFILES_VERSION,
  storeDelete,
  storeGet,
  storeKeys,
  storePut,
  validateExtension,
  validateProfile,
  writeMidiGuideControls,
  writeMidiGuideTriggers,
} from '@miditools/core';
import type { Attribution, DeviceExtension, DeviceIdentity, DeviceProfile, ExtensionVoice, MidiGuideControl, MidiGuidePin, MidiGuideTrigger, ProfileControl, ProfileTrigger } from '@miditools/core';
import { deviceName } from './model';
import { resolveProfile } from './resolve';

export const MY_DEVICE_KIND = 'profiles-my-device';
export const MY_DEVICE_VERSION = 1;
const NS = 'profiles';
const PREFIX = 'mine:';

/** Where the CC and note rows of imported files come from, as the user said at import. */
export type RowsFrom = { from: 'midi-guide'; repository?: string; commit?: string } | { from: 'own' };

/** How a device started, kept for its attribution. */
export type MyDeviceSource =
  /** A copy of a device in the list, with that profile's attribution as it was. */
  | { kind: 'built-in'; attribution: Attribution[] }
  /** A similar device's extension; `from` names that device. */
  | { kind: 'similar'; from: string }
  | { kind: 'general-midi' }
  | { kind: 'files'; rows: RowsFrom };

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
  /** When its rows or extension were last changed in My devices; null while they are as it started. */
  changed: string | null;
  /** How it was started, in words, for the list and the device page. */
  started: string;
  source: MyDeviceSource;
  /** The MIDI Guide copy the rows come from; null for rows from no known copy. */
  pin: MidiGuidePin | null;
  /** MIDI Guide `<Device>.csv` text; '' when the device has no CC rows. */
  controlsCsv: string;
  /** MIDI Guide `<Device>.triggers.csv` text; '' when it has no note rows. */
  triggersCsv: string;
  extension: DeviceExtension;
}

export interface DeviceRows {
  controls: MidiGuideControl[];
  triggers: MidiGuideTrigger[];
}

/** A stored record that is not opened: another schema version, or not a My device record at all. */
export interface RefusedRecord {
  key: string;
  reason: string;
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

const ownRows = <T extends { origin?: unknown }>(r: T): Omit<T, 'origin'> => {
  const { origin: _origin, ...row } = r;
  return row;
};

/** A resolved profile's rows as MIDI Guide rows (without where each came from). */
export function profileRows(p: DeviceProfile): DeviceRows {
  return { controls: p.controls.map((r: ProfileControl) => ownRows(r)), triggers: p.triggers.map((r: ProfileTrigger) => ownRows(r)) };
}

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

/** Whether two versions of a device differ in what makes its profile (rows or extension), not in name or times. */
export const dataChanged = (a: Pick<MyDevice, 'controlsCsv' | 'triggersCsv' | 'extension'>, b: Pick<MyDevice, 'controlsCsv' | 'triggersCsv' | 'extension'>): boolean =>
  a.controlsCsv !== b.controlsCsv || a.triggersCsv !== b.triggersCsv || JSON.stringify(a.extension) !== JSON.stringify(b.extension);

// ---- attribution ----

const day = (iso: string) => iso.slice(0, 10);
const changedLine = (iso: string) => `Changed in My devices on ${day(iso)}`;
// Work, creator, licence, link and licence-text name of MIDI Guide, as core credits it.
const MIDI_GUIDE = midiGuideAttribution({ repository: '', commit: '', path: '' });

/** Where imported MIDI Guide rows come from, as far as the user said: a commit link, the repository, or neither. */
export function midiGuideSource(rows: { repository?: string; commit?: string }): string {
  const repo = rows.repository?.trim();
  const commit = rows.commit?.trim();
  if (repo && commit) return `${repo}/tree/${commit}`;
  return repo ? `${repo} (version unknown)` : 'version unknown';
}

/**
 * The works a My device credits: a copy of a list device credits what that profile credited (MIDI Guide, Miditools
 * device extensions); a similar device's extension credits Miditools device extensions, naming the device; imported
 * MIDI Guide rows credit MIDI Guide in the version the user gave. General MIDI (CC0) and the user's own data credit
 * nothing. A work's `changes` says when the device was changed here.
 */
export function myDeviceAttribution(d: Pick<MyDevice, 'source' | 'changed' | 'created'>): Attribution[] {
  const s = d.source;
  switch (s.kind) {
    case 'built-in':
      return s.attribution.map((a) => (d.changed ? { ...a, changes: changedLine(d.changed) } : a));
    case 'similar':
      return [{ ...EXTENSIONS_ATTRIBUTION, changes: `Adapted from ${s.from}${d.changed ? `; ${changedLine(d.changed).toLowerCase()}` : ''}` }];
    case 'files':
      if (s.rows.from === 'own') return [];
      return [{ ...MIDI_GUIDE, source: midiGuideSource(s.rows), changes: d.changed ? changedLine(d.changed) : `Imported into My devices on ${day(d.created)}` }];
    case 'general-midi':
      return [];
  }
}

// ---- resolving ----

/** The device resolved as every tool reads a profile, with its own attribution. Throws ProfileError listing every problem. */
export function resolveMyDevice(d: Pick<MyDevice, 'pin' | 'controlsCsv' | 'triggersCsv' | 'extension' | 'source' | 'changed' | 'created'>): DeviceProfile {
  const attribution = myDeviceAttribution(d);
  const rows = d.controlsCsv || d.triggersCsv ? { controlsCsv: d.controlsCsv || undefined, triggersCsv: d.triggersCsv || undefined, pin: d.pin } : {};
  const p = resolveProfile({ ...rows, extension: d.extension, attribution });
  // The record's credits are the whole list: its MIDI Guide credit says when the rows were changed here, so it
  // replaces the one the resolver adds from the pin.
  return validateProfile({ ...p, attribution }, `Profile ${p.id}`);
}

export interface FieldProblem {
  /** The form field it belongs to (`identity.id`, `controls.3.cc_msb`, `voices.kick`, `sources.1`, `engine.polyphony`), or null. */
  field: string | null;
  message: string;
}

/** Which field a problem from core's validator or resolver speaks about. */
export function problemField(m: string): string | null {
  let r: RegExpExecArray | null;
  if ((r = /^\/(controls|triggers)\[(\d+)\](?:\/(\w+))?/.exec(m))) return r[3] ? `${r[1]}.${r[2]}.${r[3]}` : `${r[1]}.${r[2]}`;
  if ((r = /^\/identity(?:\/(\w+))?/.exec(m))) return r[1] ? `identity.${r[1]}` : 'identity';
  if ((r = /^\/id\b/.exec(m))) return 'identity.id';
  if ((r = /^voice ([a-z][a-z0-9_]*):/.exec(m)) || (r = /^\/voices\/([^/:\s]+)/.exec(m))) return `voices.${r[1]}`;
  if ((r = /^\/?sources\[(\d+)\]/.exec(m))) return `sources.${r[1]}`;
  if ((r = /^\/?engine[./](\w+)/.exec(m))) return `engine.${r[1]}`;
  if (/^\/engine\b/.test(m)) return 'engine';
  if (/^\/notes\b/.test(m)) return 'notes';
  return null;
}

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
    const lines = e.problems.length ? e.problems : [e.message];
    out.push(...lines.map((message) => ({ field: problemField(message), message })));
  }
  return out;
}

// ---- an extension from a resolved profile ----

/** "name" when unique among the rows, else "section/name" (core's reference rule); null when even that is ambiguous. */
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

/** The notes line a bare `.mtdevice` export carries its attribution in; dropped again when the file is imported. */
export const ATTRIBUTION_NOTE = 'Attribution: ';

const isMtdevice = (f: CsvFile) => /\.mtdevice$/i.test(f.name) || f.text.trimStart().startsWith('{');
const MIDI_GUIDE_COMMIT = /^[0-9a-f]{40}$/;

/**
 * (d) A device from files: MIDI Guide CSV (a `<Device>.csv` for CCs, a `<Device>.triggers.csv` for notes, told apart
 * by their header) and at most one `.mtdevice` extension, as Contribute exports them. Where the rows come from is the
 * user's answer (`rows`), needed whenever there are rows: it decides the attribution. Every problem is listed (wrong
 * header, a number that isn't whole, rows for two devices, an extension core's schema refuses, a row it refuses); a
 * device is only made from files without problems.
 */
export function fromFiles(files: readonly CsvFile[], rows: RowsFrom | null, opts: StartOptions): { device: MyDevice } | { problems: ImportProblem[] } {
  const problems: ImportProblem[] = [];
  if (!files.length) return { problems: [{ file: null, message: 'No file chosen.' }] };
  let controls: { file: string; manufacturer: string; device: string; rows: MidiGuideControl[] } | null = null;
  let triggers: { file: string; manufacturer: string; device: string; rows: MidiGuideTrigger[] } | null = null;
  let ext: { file: string; value: DeviceExtension } | null = null;
  for (const f of files) {
    const text = f.text.replace(/^﻿/, '');
    try {
      if (isMtdevice(f)) {
        if (ext) throw new Error(`a second .mtdevice file (${ext.file} is one already)`);
        let value: DeviceExtension;
        try {
          value = JSON.parse(text) as DeviceExtension;
        } catch {
          throw new Error('not a .mtdevice file: it is not JSON');
        }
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
  if (parts.length && !rows) problems.push({ file: null, message: 'Say where the CC and note rows come from: MIDI Guide, or your own data.' });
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
  const from: RowsFrom = rows ?? { from: 'own' };
  const commit = from.from === 'midi-guide' ? from.commit?.trim() : undefined;
  const repo = from.from === 'midi-guide' ? from.repository?.trim() : undefined;
  const { manufacturer, model } = extension.identity;
  // A full commit of a named repository is a MIDI Guide pin, as the build's devices have.
  const pin = parts.length && repo && commit && MIDI_GUIDE_COMMIT.test(commit) ? { repository: repo, commit, path: `${manufacturer}/${model}` } : null;
  const d: MyDevice = {
    app: 'miditools',
    kind: MY_DEVICE_KIND,
    schemaVersion: MY_DEVICE_VERSION,
    key: opts.key,
    label: deviceName(manufacturer, model),
    created: opts.now.toISOString(),
    modified: opts.now.toISOString(),
    changed: null,
    started,
    source: { kind: 'files', rows: parts.length ? from : { from: 'own' } },
    pin,
    controlsCsv: '',
    triggersCsv: '',
    extension,
  };
  // The CSV text is kept as read (no rewrite): the device column must already match the extension's identity.
  const out: MyDevice = { ...d, controlsCsv: controls ? writeMidiGuideControls(controls) : '', triggersCsv: triggers ? writeMidiGuideTriggers(triggers) : '' };
  try {
    resolveMyDevice(out);
  } catch (e) {
    if (!(e instanceof ProfileError)) throw e;
    const rowFile = (m: string) => (/^\/triggers/.test(m) ? triggers?.file : /^\/controls/.test(m) ? controls?.file : undefined) ?? null;
    return { problems: (e.problems.length ? e.problems : [e.message]).map((message) => ({ file: rowFile(message), message: rowMessage(message) })) };
  }
  return { device: out };
}

/** "/controls[2]/cc_msb: above 127" → "CSV row 4, cc_msb: above 127" (the header is row 1). */
function rowMessage(m: string): string {
  const r = /^\/(?:controls|triggers)\[(\d+)\](?:\/(\w+))?:\s*(.*)$/.exec(m);
  return r ? `CSV row ${Number(r[1]) + 2}${r[2] ? `, ${r[2]}` : ''}: ${r[3]}` : m;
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
      const lines = err instanceof ProfileError && err.problems.length ? err.problems : [(err as Error).message];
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
      out.refused.push({ key, reason: (e as Error).message });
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
 * Saves an edit of a stored device: when its rows or extension differ from `before`, `changed` is set to now, so its
 * attribution says it was changed here.
 */
export function saveEdit(before: MyDevice, after: MyDevice, now = new Date()): Promise<MyDevice> {
  return saveMyDevice({ ...after, changed: dataChanged(before, after) ? now.toISOString() : before.changed }, now);
}

export const deleteMyDevice = (key: string): Promise<void> => storeDelete(NS, PREFIX + key);

/** Renames a device in My devices (its label; the profile's maker and model stay MIDI Guide's). */
export async function renameMyDevice(key: string, label: string, now = new Date()): Promise<MyDevice> {
  const d = await loadMyDevice(key);
  if (!d) throw new Error('This device is no longer in My devices.');
  return saveMyDevice({ ...d, label: label.trim() || d.label }, now);
}
