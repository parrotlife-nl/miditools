/**
 * The backup library (Librarian proposal §9): every backup kept in core's storage, namespace 'librarian', and opened
 * without the device connected. A backup is two records, so listing reads only the small one: `meta:<id>` (the
 * manifest) and `raw:<id>` (the raw files, base64). Records of another schema version are not loaded (Core spec §4.7).
 */
import { storeGet, storeKeys, storePut } from '@miditools/core';
import { checkManifest, type Backup, type BackupManifest } from './mtlib';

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
  skipped: number;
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

function parseMeta(text: string): BackupManifest | null {
  try {
    const v = JSON.parse(text) as { schemaVersion?: unknown; manifest?: unknown };
    if (v.schemaVersion !== RECORD_SCHEMA_VERSION) return null;
    return checkManifest(v.manifest);
  } catch {
    return null;
  }
}

/** All backups, newest first. */
export async function listBackups(): Promise<LibraryList> {
  const keys = (await storeKeys(NS)).filter((k) => k.startsWith(META));
  const entries: LibraryEntry[] = [];
  let skipped = 0;
  for (const k of keys) {
    const text = await storeGet(NS, k);
    const manifest = text === undefined ? null : parseMeta(text);
    if (manifest) entries.push({ id: k.slice(META.length), manifest });
    else skipped++;
  }
  entries.sort((a, b) => b.manifest.created.localeCompare(a.manifest.created) || b.id.localeCompare(a.id));
  return { entries, skipped };
}

/** One backup with its raw files; null when it is gone or of another version. */
export async function loadBackup(id: string): Promise<Backup | null> {
  const [meta, raw] = await Promise.all([storeGet(NS, META + id), storeGet(NS, RAW + id)]);
  const manifest = meta === undefined ? null : parseMeta(meta);
  if (!manifest || raw === undefined) return null;
  const v = JSON.parse(raw) as { schemaVersion?: unknown; files?: Record<string, string> };
  if (v.schemaVersion !== RECORD_SCHEMA_VERSION || !v.files) return null;
  return { manifest, raw: new Map(Object.entries(v.files).map(([name, text]) => [name, fromBase64(text)])) };
}

/** Changes a backup's note and tags (the only things a musician edits; the dump itself never changes). */
export async function updateBackup(id: string, change: { note?: string; tags?: string[] }): Promise<BackupManifest | null> {
  const meta = await storeGet(NS, META + id);
  const manifest = meta === undefined ? null : parseMeta(meta);
  if (!manifest) return null;
  const next: BackupManifest = { ...manifest, ...(change.note !== undefined ? { note: change.note } : {}), ...(change.tags ? { tags: change.tags } : {}) };
  await storePut(NS, META + id, JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, manifest: next }));
  return next;
}

/** Tags typed as one line: split at commas, trimmed, empty and repeated ones dropped. */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(',').map((s) => s.trim())) if (t && !out.includes(t)) out.push(t);
  return out;
}
