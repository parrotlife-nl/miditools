/**
 * The backup library (Librarian proposal §9): every backup kept in core's storage, namespace 'librarian', and opened
 * without the device connected. A backup is two records, so listing reads only the small one: `meta:<id>` (the
 * manifest) and `raw:<id>` (the raw files, base64). Records of another schema version are not loaded (Core spec §4.7).
 */
import { storeDelete, storeGet, storeKeys, storePut } from '@miditools/core';
import { checkManifest, EarlierBackupError, MTLIB_SCHEMA_VERSION, type Backup, type BackupManifest } from './mtlib';

const NS = 'librarian';
export const RECORD_SCHEMA_VERSION = 1;

export interface LibraryEntry {
  id: string;
  manifest: BackupManifest;
}

export interface LibraryList {
  /** Newest first. */
  entries: LibraryEntry[];
  /** Backups saved by another version of the Librarian, not shown. */
  otherVersion: number;
  /** Records that can't be read as a backup, not shown. */
  damaged: number;
  /** Card backups made by an earlier version in a way this one no longer reads (EarlierBackupError), not shown. */
  earlier: number;
}

const META = 'meta:';
const RAW = 'raw:';

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** An id that sorts by time and never collides within a page. */
let seq = 0;
export const newBackupId = (created: string) => `${created.replace(/[^0-9]/g, '')}-${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Saves a backup; resolves to its id. */
export async function saveBackup(b: Backup, id = newBackupId(b.manifest.created)): Promise<string> {
  const files: Record<string, string> = {};
  for (const [name, bytes] of b.raw) files[name] = toBase64(bytes);
  await storePut(NS, RAW + id, JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, files }));
  await storePut(NS, META + id, JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, manifest: b.manifest }));
  return id;
}

/**
 * Why a record can't be loaded: saved by another version of the Librarian, made by an earlier version in a way this one
 * no longer reads (EARLIER_CASE_CLASH_TEXT), or damaged (not readable as a backup).
 */
export type RecordProblem = 'other-version' | 'earlier' | 'damaged';

type Parsed<T> = { ok: T } | { problem: RecordProblem };

function parseMeta(text: string): Parsed<BackupManifest> {
  let v: { schemaVersion?: unknown; manifest?: unknown };
  try {
    v = JSON.parse(text) as typeof v;
  } catch {
    return { problem: 'damaged' };
  }
  if (typeof v !== 'object' || v === null) return { problem: 'damaged' };
  if (v.schemaVersion !== RECORD_SCHEMA_VERSION) return { problem: 'other-version' };
  const m = v.manifest as { schemaVersion?: unknown } | undefined;
  if (m && typeof m === 'object' && m.schemaVersion !== undefined && m.schemaVersion !== MTLIB_SCHEMA_VERSION) return { problem: 'other-version' };
  try {
    return { ok: checkManifest(v.manifest) };
  } catch (e) {
    return { problem: e instanceof EarlierBackupError ? 'earlier' : 'damaged' };
  }
}

function parseRaw(text: string, manifest: BackupManifest): Parsed<Map<string, Uint8Array>> {
  try {
    const v = JSON.parse(text) as { schemaVersion?: unknown; files?: unknown };
    if (v.schemaVersion !== RECORD_SCHEMA_VERSION) return { problem: 'other-version' };
    const files = v.files as Record<string, unknown>;
    if (typeof files !== 'object' || files === null) return { problem: 'damaged' };
    const raw = new Map<string, Uint8Array>();
    for (const it of [...manifest.items, ...(manifest.originals ?? []), ...(manifest.files ?? [])]) {
      const b64 = files[it.file];
      if (typeof b64 !== 'string') return { problem: 'damaged' };
      raw.set(it.file, fromBase64(b64));
    }
    return { ok: raw };
  } catch {
    return { problem: 'damaged' };
  }
}

/** All backups, newest first, and how many records could not be shown, by why. */
export async function listBackups(): Promise<LibraryList> {
  const keys = (await storeKeys(NS)).filter((k) => k.startsWith(META));
  const out: LibraryList = { entries: [], otherVersion: 0, damaged: 0, earlier: 0 };
  for (const k of keys) {
    const text = await storeGet(NS, k);
    const r: Parsed<BackupManifest> = text === undefined ? { problem: 'damaged' } : parseMeta(text);
    if ('ok' in r) out.entries.push({ id: k.slice(META.length), manifest: r.ok });
    else if (r.problem === 'other-version') out.otherVersion++;
    else if (r.problem === 'earlier') out.earlier++;
    else out.damaged++;
  }
  out.entries.sort((a, b) => b.manifest.created.localeCompare(a.manifest.created) || b.id.localeCompare(a.id));
  return out;
}

export type Loaded = { backup: Backup } | { problem: RecordProblem | 'missing' };

/** One backup with its raw files, or why it can't be opened. Never throws for a damaged record. */
export async function loadBackup(id: string): Promise<Loaded> {
  const [meta, raw] = await Promise.all([storeGet(NS, META + id), storeGet(NS, RAW + id)]);
  if (meta === undefined) return { problem: 'missing' };
  const m = parseMeta(meta);
  if (!('ok' in m)) return m;
  if (raw === undefined) return { problem: 'damaged' };
  const r = parseRaw(raw, m.ok);
  if (!('ok' in r)) return r;
  return { backup: { manifest: m.ok, raw: r.ok } };
}

/**
 * Changes a backup's note and tags (the only things a musician edits; the dump itself never changes). Rejects when the
 * backup is gone or can't be read, or the browser refuses to store.
 */
export async function updateBackup(id: string, change: { note?: string; tags?: string[] }): Promise<BackupManifest> {
  const meta = await storeGet(NS, META + id);
  const r: Parsed<BackupManifest> = meta === undefined ? { problem: 'damaged' } : parseMeta(meta);
  if (!('ok' in r)) throw new Error(meta === undefined ? 'This backup is no longer in the library.' : 'This backup can’t be read, so its note and tags can’t be changed.');
  const next: BackupManifest = { ...r.ok, ...(change.note !== undefined ? { note: change.note } : {}), ...(change.tags ? { tags: change.tags } : {}) };
  await storePut(NS, META + id, JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, manifest: next }));
  return next;
}

/**
 * Deletes a backup for good; the caller asks the musician first. The raw files go first: should the second delete
 * fail, what is left is a listed backup that opens as damaged and can be deleted again, never raw files nothing lists.
 */
export async function deleteBackup(id: string): Promise<void> {
  await storeDelete(NS, RAW + id);
  await storeDelete(NS, META + id);
}

/** Tags typed as one line: split at commas, trimmed, empty and repeated ones dropped. */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(',').map((s) => s.trim())) if (t && !out.includes(t)) out.push(t);
  return out;
}
