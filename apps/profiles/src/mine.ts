/**
 * My devices (Profiles proposal §7): profiles the user made or changed, kept in this browser in core's `profiles`
 * storage namespace (Core spec §4.7). A device is a MIDI Guide CSV part (CC and note rows, as MIDI Guide CSV text) plus
 * an extension (`.mtdevice`), resolved in the browser with core's resolveProfile, exactly as the build resolves the
 * repository's devices. Records carry a schema version; another version is refused with a notice, never migrated.
 */
import {
  generalMidi,
  midiGuideAttribution,
  parseMidiGuideControls,
  parseMidiGuideTriggers,
  ProfileError,
  profileIdFor,
  PROFILES_VERSION,
  resolveProfile,
  storeDelete,
  storeGet,
  storeKeys,
  storePut,
  validateExtension,
  validateProfile,
  writeMidiGuideControls,
  writeMidiGuideTriggers,
} from '@miditools/core';
import type { DeviceExtension, DeviceIdentity, DeviceProfile, ExtensionVoice, MidiGuideControl, MidiGuidePin, MidiGuideTrigger, ProfileControl, ProfileTrigger } from '@miditools/core';
import { deviceName } from './model';

export const MY_DEVICE_KIND = 'profiles-my-device';
export const MY_DEVICE_VERSION = 1;
const NS = 'profiles';
const PREFIX = 'mine:';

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
  /** How it was started, in words, for the list and the device page. */
  started: string;
  /** The MIDI Guide copy the rows started from; null for the user's own rows (General MIDI, an imported file, typed in). */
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

// ---- resolving ----

/**
 * Core's resolver credits a MIDI Guide copy for every CSV it is given. The user's own rows come from no MIDI Guide
 * copy, so they are resolved with this stand-in pin, which is taken out again before anyone sees the profile.
 */
const OWN_ROWS_PIN: MidiGuidePin = { repository: 'own rows', commit: '0'.repeat(40), path: 'own rows' };

/** The device resolved as every tool reads a profile. Throws ProfileError listing every problem. */
export function resolveMyDevice(d: Pick<MyDevice, 'pin' | 'controlsCsv' | 'triggersCsv' | 'extension'>): DeviceProfile {
  const p = resolveProfile({ controlsCsv: d.controlsCsv || undefined, triggersCsv: d.triggersCsv || undefined, pin: d.pin ?? OWN_ROWS_PIN, extension: d.extension });
  if (d.pin || !p.layers.midi_guide) return p;
  const standIn = midiGuideAttribution(OWN_ROWS_PIN).source;
  return validateProfile(
    {
      ...p,
      controls: p.controls.map((r) => ({ ...r, origin: 'extension' })),
      triggers: p.triggers.map((r) => ({ ...r, origin: 'extension' })),
      base: { ...p.base, midi_guide: null },
      layers: { ...p.layers, midi_guide: false },
      attribution: p.attribution.filter((a) => a.source !== standIn),
    },
    `Profile ${p.id}`,
  );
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

/** Every problem with the device, each with its field; empty when it resolves. Voice ids must be vocabulary ids. */
export function deviceProblems(d: Pick<MyDevice, 'pin' | 'controlsCsv' | 'triggersCsv' | 'extension'>, isVoiceId: (id: string) => boolean): FieldProblem[] {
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

function record(opts: StartOptions, started: string, pin: MidiGuidePin | null, extension: DeviceExtension, rows: DeviceRows): MyDevice {
  const at = opts.now.toISOString();
  const base: MyDevice = {
    app: 'miditools',
    kind: MY_DEVICE_KIND,
    schemaVersion: MY_DEVICE_VERSION,
    key: opts.key,
    label: deviceName(extension.identity.manufacturer, extension.identity.model),
    created: at,
    modified: at,
    started,
    pin,
    controlsCsv: '',
    triggersCsv: '',
    extension: validateExtension(extension),
  };
  return withRows(base, rows);
}

const idFor = (manufacturer: string, model: string): DeviceIdentity => ({ id: profileIdFor(model), manufacturer: manufacturer.trim(), model: model.trim() });

/** (a) A copy of a device in the index, to change: its MIDI Guide rows, its extension, its sources and notes. */
export function fromBuiltIn(p: DeviceProfile, opts: StartOptions): MyDevice {
  return record(opts, `Copy of ${deviceName(p.manufacturer, p.model)} (profile data ${PROFILES_VERSION})`, p.base.midi_guide, extensionFromProfile(p), profileRows(p));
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
  return record(opts, started, null, ext, profileRows(gm));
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
  const started = `Extension copied from ${deviceName(p.manufacturer, p.model)} (profile data ${PROFILES_VERSION})`;
  const about = sectionsOf(ext);
  if (about.length) ext.sources = [{ about, source: started, status: 'untested' }];
  return record(opts, started, null, ext, { controls: [], triggers: [] });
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
 * (d) A device from MIDI Guide CSV files: a `<Device>.csv` (CCs), a `<Device>.triggers.csv` (notes), or both, told
 * apart by their header. Every problem is listed (wrong header, a number that isn't whole, two devices, a row core's
 * schema refuses); a device is only made from files without problems. Its rows are the user's own: nothing says which
 * MIDI Guide copy they came from, so they are untested until a source says otherwise.
 */
export function fromCsvFiles(files: readonly CsvFile[], opts: StartOptions): { device: MyDevice } | { problems: ImportProblem[] } {
  const problems: ImportProblem[] = [];
  if (!files.length) return { problems: [{ file: null, message: 'No file chosen.' }] };
  let controls: { file: string; manufacturer: string; device: string; rows: MidiGuideControl[] } | null = null;
  let triggers: { file: string; manufacturer: string; device: string; rows: MidiGuideTrigger[] } | null = null;
  for (const f of files) {
    const text = f.text.replace(/^﻿/, '');
    const first = text.split(/\r?\n/, 1)[0] ?? '';
    const isTriggers = first.includes('sound_name');
    try {
      if (isTriggers) {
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
  if (problems.length) return { problems };
  const { manufacturer, device } = parts[0];
  const ext: DeviceExtension = {
    app: 'miditools',
    kind: 'device-extension',
    schemaVersion: 1,
    identity: idFor(manufacturer, device),
    sources: [{ about: [...(controls ? ['controls'] : []), ...(triggers ? ['triggers'] : [])], source: `Imported from ${parts.map((x) => x.file).join(' and ')}`, status: 'untested' }],
  };
  const d: MyDevice = {
    app: 'miditools',
    kind: MY_DEVICE_KIND,
    schemaVersion: MY_DEVICE_VERSION,
    key: opts.key,
    label: deviceName(manufacturer, device),
    created: opts.now.toISOString(),
    modified: opts.now.toISOString(),
    started: `Imported from ${parts.map((x) => x.file).join(' and ')}`,
    pin: null,
    controlsCsv: '',
    triggersCsv: '',
    extension: ext,
  };
  const out = withRows(d, { controls: controls?.rows ?? [], triggers: triggers?.rows ?? [] });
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

export const deleteMyDevice = (key: string): Promise<void> => storeDelete(NS, PREFIX + key);

/** Renames a device in My devices (its label; the profile's maker and model stay MIDI Guide's). */
export async function renameMyDevice(key: string, label: string, now = new Date()): Promise<MyDevice> {
  const d = await loadMyDevice(key);
  if (!d) throw new Error('This device is no longer in My devices.');
  return saveMyDevice({ ...d, label: label.trim() || d.label }, now);
}
