/**
 * The backup file (Librarian proposal §10, Core spec §5.2): a ZIP `.mtlib` with manifest.json, carrying the shared
 * envelope, and raw/<type>-<slot>.syx per slot, the messages exactly as the device sent them. Each slot's SHA-256 is
 * of its unpacked data, so two dumps of the same sound packed differently still compare as the same.
 */
import { unzipFiles, zipFiles } from '@miditools/core';
import type { StorageItemType, StorageRouteType } from '@miditools/core';
import type { BackedUpSlot, FailedSlot } from './backup';
import { slotStem } from './slots';

export const MTLIB_KIND = 'device-backup';
export const MTLIB_SCHEMA_VERSION = 1;

export interface BackupDevice {
  /** Profile id. */
  profile: string;
  manufacturer: string;
  model: string;
  /** As the device reported it in its Identity Reply. */
  firmware?: string;
  /** The published profile data version the recipes came from; absent for a built-in profile. */
  profileVersion?: string;
}

export interface ManifestItem {
  type: StorageItemType;
  /** 0-based. */
  slot: number;
  /** 0-based. */
  bank?: number;
  name: string | null;
  /** Bytes of unpacked data. */
  size: number;
  /** SHA-256 of the unpacked data, lowercase hex. */
  sha256: string;
  /** Path of the raw messages in the ZIP. */
  file: string;
}

/**
 * A file kept exactly as it came in (a .syx sent to a receive-only device), beside the items read from it. The items
 * stay the source for browsing and compare; the original is what is sent again, byte for byte.
 */
export interface ManifestOriginal {
  /** raw/originals/<name>.syx */
  file: string;
  /** SHA-256 of the file, lowercase hex. */
  sha256: string;
  /** Bytes. */
  size: number;
}

export interface ManifestFailed {
  type: StorageItemType;
  slot: number;
  bank?: number;
  reason: string;
}

export interface BackupManifest {
  app: 'miditools';
  kind: typeof MTLIB_KIND;
  schemaVersion: typeof MTLIB_SCHEMA_VERSION;
  /** ISO time the backup was made. */
  created: string;
  device: BackupDevice;
  route: StorageRouteType;
  note: string;
  tags: string[];
  items: ManifestItem[];
  /** Slots the backup could not read; present only when there were any, so a partial backup says so. */
  failed?: ManifestFailed[];
  /** Files kept as they came in; present only when there are any. */
  originals?: ManifestOriginal[];
}

/** One backup: its manifest and the raw files it names. */
export interface Backup {
  manifest: BackupManifest;
  /** ZIP path → bytes, e.g. raw/program-3.syx. */
  raw: Map<string, Uint8Array>;
}

/** A file that is not a backup this Librarian can read; the message says why, for the musician. */
export class MtlibError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MtlibError';
  }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface NewBackup {
  created: string;
  device: BackupDevice;
  route: StorageRouteType;
  done: readonly BackedUpSlot[];
  failed: readonly FailedSlot[];
  note?: string;
  tags?: string[];
  /** Files to keep as they came in: a name (any path dropped) and the bytes. */
  originals?: { name: string; data: Uint8Array }[];
}

const ORIGINAL_FILE = /^raw\/originals\/[^/]+\.syx$/;

/** Where an original is kept: raw/originals/<name>.syx, the name without folders, ending in .syx. */
export function originalPath(name: string, taken: ReadonlySet<string> = new Set()): string {
  const base = (name.split(/[\\/]/).pop() || 'file').replace(/\.syx$/i, '') || 'file';
  let path = `raw/originals/${base}.syx`;
  for (let n = 2; taken.has(path); n++) path = `raw/originals/${base} (${n}).syx`;
  return path;
}

const ref = <T extends { type: StorageItemType; slot: number; bank?: number }>(r: T) => ({ type: r.type, slot: r.slot, ...(r.bank !== undefined ? { bank: r.bank } : {}) });

/** The backup of a run: one raw file and manifest entry per slot read, the failed slots listed with why. */
export async function makeBackup(b: NewBackup): Promise<Backup> {
  const raw = new Map<string, Uint8Array>();
  const items: ManifestItem[] = [];
  for (const s of b.done) {
    const file = `raw/${slotStem(s)}.syx`;
    raw.set(file, s.raw);
    items.push({ ...ref(s), name: s.name, size: s.data.length, sha256: await sha256Hex(s.data), file });
  }
  const originals: ManifestOriginal[] = [];
  for (const o of b.originals ?? []) {
    const file = originalPath(o.name, new Set(originals.map((x) => x.file)));
    raw.set(file, o.data);
    originals.push({ file, sha256: await sha256Hex(o.data), size: o.data.length });
  }
  const manifest: BackupManifest = {
    app: 'miditools',
    kind: MTLIB_KIND,
    schemaVersion: MTLIB_SCHEMA_VERSION,
    created: b.created,
    device: b.device,
    route: b.route,
    note: b.note ?? '',
    tags: b.tags ?? [],
    items,
    ...(b.failed.length ? { failed: b.failed.map((f) => ({ ...ref(f), reason: f.reason })) } : {}),
    ...(originals.length ? { originals } : {}),
  };
  return { manifest, raw };
}

/** The .mtlib ZIP of a backup. */
export function writeMtlib(b: Backup): Promise<Blob> {
  return zipFiles([{ name: 'manifest.json', data: JSON.stringify(b.manifest, null, 2) }, ...[...b.raw].map(([name, data]) => ({ name, data }))]);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ITEM_TYPES = ['sound', 'program', 'kit', 'pattern', 'song', 'project', 'system'];
const ROUTES = ['sysex', 'files', 'receive_only'];
const slotOk = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;

/**
 * Checks a manifest's envelope and shape. Another kind or schema version is refused with a message, never converted
 * (Core spec §4.7: no migrations).
 */
export function checkManifest(v: unknown): BackupManifest {
  if (!isObj(v) || v.app !== 'miditools') throw new MtlibError('This is not a Miditools file.');
  if (v.kind !== MTLIB_KIND) throw new MtlibError(`This Miditools file is a ${String(v.kind)}, not a device backup.`);
  if (v.schemaVersion !== MTLIB_SCHEMA_VERSION) {
    throw new MtlibError(`This backup has format version ${String(v.schemaVersion)}; this Librarian reads version ${MTLIB_SCHEMA_VERSION} only.`);
  }
  const bad = (what: string): never => {
    throw new MtlibError(`This backup's manifest is damaged: ${what}.`);
  };
  if (typeof v.created !== 'string' || Number.isNaN(Date.parse(v.created))) bad('no date');
  const d = v.device;
  if (!isObj(d) || typeof d.profile !== 'string' || typeof d.manufacturer !== 'string' || typeof d.model !== 'string') bad('no device');
  const dev = d as Record<string, unknown>;
  if ((dev.firmware !== undefined && typeof dev.firmware !== 'string') || (dev.profileVersion !== undefined && typeof dev.profileVersion !== 'string')) bad('the device is not described in text');
  if (!ROUTES.includes(v.route as string)) bad('no route');
  if (typeof v.note !== 'string') bad('no note');
  if (!Array.isArray(v.tags) || !v.tags.every((t) => typeof t === 'string')) bad('tags are not text');
  if (!Array.isArray(v.items)) bad('no list of slots');
  (v.items as unknown[]).forEach((it, i) => {
    if (!isObj(it) || !ITEM_TYPES.includes(it.type as string) || !slotOk(it.slot) || (it.bank !== undefined && !slotOk(it.bank))) bad(`slot entry ${i + 1}`);
    const x = it as Record<string, unknown>;
    if (typeof x.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha256) || typeof x.file !== 'string' || !Number.isInteger(x.size)) bad(`slot entry ${i + 1}`);
    if (x.name !== null && typeof x.name !== 'string') bad(`slot entry ${i + 1}`);
  });
  // One entry per slot and per file, each file in raw/: a ZIP path elsewhere could shadow the manifest or a later
  // decoded/ file, and two entries for one slot leave no way to tell which one the device held.
  const items = v.items as ManifestItem[];
  const seenSlot = new Set<string>();
  const seenFile = new Set<string>();
  items.forEach((it, i) => {
    const key = `${it.type}:${it.bank ?? '-'}:${it.slot}`;
    if (seenSlot.has(key)) bad(`slot entry ${i + 1} repeats a slot listed before it`);
    seenSlot.add(key);
    if (!/^raw\/[^/]+\.syx$/.test(it.file)) bad(`slot entry ${i + 1} names a file outside raw/ (${it.file})`);
    if (seenFile.has(it.file)) bad(`slot entry ${i + 1} names a file listed before it (${it.file})`);
    seenFile.add(it.file);
  });
  if (v.failed !== undefined) {
    if (!Array.isArray(v.failed)) bad('the failed slots are not a list');
    (v.failed as unknown[]).forEach((f, i) => {
      if (!isObj(f) || !ITEM_TYPES.includes(f.type as string) || !slotOk(f.slot) || typeof f.reason !== 'string') bad(`failed slot ${i + 1}`);
    });
  }
  if (v.originals !== undefined) {
    if (!Array.isArray(v.originals)) bad('the kept originals are not a list');
    const seen = new Set<string>();
    (v.originals as unknown[]).forEach((o, i) => {
      if (!isObj(o) || typeof o.file !== 'string' || !ORIGINAL_FILE.test(o.file) || typeof o.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(o.sha256) || !Number.isInteger(o.size)) bad(`kept original ${i + 1}`);
      const file = (o as { file: string }).file;
      if (seen.has(file)) bad(`kept original ${i + 1} names a file listed before it (${file})`);
      seen.add(file);
    });
  }
  return v as unknown as BackupManifest;
}

/** Reads a .mtlib. Refuses another kind or version, and a manifest naming a raw file the ZIP lacks. */
export async function readMtlib(data: Blob | Uint8Array): Promise<Backup> {
  const files = await unzipFiles(data);
  const entry = files.find((f) => f.name === 'manifest.json');
  if (!entry) throw new MtlibError('This file has no manifest.json, so it is not a Miditools backup.');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(entry.bytes));
  } catch {
    throw new MtlibError('This backup\'s manifest.json is not readable JSON.');
  }
  const manifest = checkManifest(json);
  const raw = new Map<string, Uint8Array>();
  for (const it of manifest.items) {
    const f = files.find((x) => x.name === it.file);
    if (!f) throw new MtlibError(`This backup is missing ${it.file}.`);
    raw.set(it.file, f.bytes);
  }
  for (const o of manifest.originals ?? []) {
    const f = files.find((x) => x.name === o.file);
    if (!f) throw new MtlibError(`This backup is missing ${o.file}.`);
    if (f.bytes.length !== o.size || (await sha256Hex(f.bytes)) !== o.sha256) throw new MtlibError(`${o.file} in this backup is not the file its manifest describes: its size or fingerprint differs.`);
    raw.set(o.file, f.bytes);
  }
  return { manifest, raw };
}
