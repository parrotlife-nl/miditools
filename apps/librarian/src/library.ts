/**
 * The backup library (Librarian proposal §9): every backup kept in core's storage, namespace 'librarian', and opened
 * without the device connected. A backup is two records, so listing reads only the small one: `meta:<id>` (the
 * manifest) and the data. A MIDI backup's data is `raw:<id>`, its few small raw files in base64. A card backup's is
 * `zip:<id>`, its whole .mtlib as one Blob (core stores Blobs as they are, without a copy in JS memory): the archive is
 * laid out around the picked Files when saved, and opened again with openZip, its files slices of it, never read whole.
 * The meta record of a card backup says `archive: true`; one without it was saved with base64 files by an earlier
 * version and is refused (OLD_CARD_TEXT). Records of another schema version are not loaded (Core spec §4.7).
 */
import { crc32Blob, openZip, storeDelete, storeGet, storeGetBlob, storeKeys, storePut, storeWrite } from '@miditools/core';
import { ChangedFileError } from './folder-backup';
import { cardFilesOf, checkManifest, MTLIB_SCHEMA_VERSION, MTLIB_ZIP_LIMITS, writeMtlib, type Backup, type BackupManifest } from './mtlib';

export const OLD_CARD_TEXT = 'This card backup was saved by an earlier version of the Librarian, which kept its files in a way this version no longer reads. Make the backup again from the card.';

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
  /** Card backups saved by an earlier version with their files in base64 (OLD_CARD_TEXT), not shown: their ids, to delete. */
  oldCards: string[];
}

const META = 'meta:';
const RAW = 'raw:';
const ZIP = 'zip:';

const metaText = (manifest: BackupManifest) => JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, manifest, ...(manifest.route === 'files' ? { archive: true } : {}) });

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

/**
 * Saves a backup; resolves to its id. A card backup goes in one write, its .mtlib Blob and its meta record together;
 * core refuses it with StorageFullError, writing nothing, when the browser says there is no room. Then what was stored
 * is read back and each file's CRC-32 and size compared with those taken when it was read (`onCheck` gets the bytes
 * so far, of all): a picked file that changed in between would otherwise be kept with the old file's hash. A CRC-32
 * catches any change of a few bytes and costs a fraction of a SHA-256; import checks the SHA-256 itself, where the
 * file comes from outside. On a mismatch the backup is deleted and it rejects with ChangedFileError.
 */
export async function saveBackup(b: Backup, opts: { id?: string; onCheck?: (bytesDone: number, bytesTotal: number) => void } = {}): Promise<string> {
  const id = opts.id ?? newBackupId(b.manifest.created);
  if (b.manifest.route === 'files') {
    await storeWrite(NS, { put: { [ZIP + id]: await writeMtlib(b), [META + id]: metaText(b.manifest) } });
    try {
      await checkStored(id, b, opts.onCheck);
    } catch (e) {
      await deleteBackup(id).catch(() => {});
      throw e;
    }
    changed();
    return id;
  }
  const files: Record<string, string> = {};
  for (const [name, bytes] of b.raw) files[name] = toBase64(bytes);
  await storePut(NS, RAW + id, JSON.stringify({ schemaVersion: RECORD_SCHEMA_VERSION, files }));
  await storePut(NS, META + id, metaText(b.manifest));
  changed();
  return id;
}

const changeListeners = new Set<() => void>();

/** Runs `fn` after a backup is saved or deleted in this page; returns the function that stops it. */
export function onLibraryChange(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

function changed(): void {
  for (const fn of [...changeListeners]) fn();
}

/**
 * Why a record can't be loaded: saved by another version of the Librarian, a card backup saved by an earlier version
 * with its files in base64 (OLD_CARD_TEXT), or damaged (not readable as a backup).
 */
export type RecordProblem = 'other-version' | 'old-card' | 'damaged';

type Parsed<T> = { ok: T } | { problem: RecordProblem };

function parseMeta(text: string): Parsed<BackupManifest> {
  let v: { schemaVersion?: unknown; manifest?: unknown; archive?: unknown };
  try {
    v = JSON.parse(text) as typeof v;
  } catch {
    return { problem: 'damaged' };
  }
  if (typeof v !== 'object' || v === null) return { problem: 'damaged' };
  if (v.schemaVersion !== RECORD_SCHEMA_VERSION) return { problem: 'other-version' };
  const m = v.manifest as { schemaVersion?: unknown } | undefined;
  if (m && typeof m === 'object' && m.schemaVersion !== undefined && m.schemaVersion !== MTLIB_SCHEMA_VERSION) return { problem: 'other-version' };
  if (m && typeof m === 'object' && (m as { route?: unknown }).route === 'files' && v.archive !== true) return { problem: 'old-card' };
  try {
    return { ok: checkManifest(v.manifest) };
  } catch {
    return { problem: 'damaged' };
  }
}

function parseRaw(text: string, manifest: BackupManifest): Parsed<Map<string, Uint8Array>> {
  try {
    const v = JSON.parse(text) as { schemaVersion?: unknown; files?: unknown };
    if (v.schemaVersion !== RECORD_SCHEMA_VERSION) return { problem: 'other-version' };
    const files = v.files as Record<string, unknown>;
    if (typeof files !== 'object' || files === null) return { problem: 'damaged' };
    const raw = new Map<string, Uint8Array>();
    for (const it of [...manifest.items, ...(manifest.originals ?? [])]) {
      const b64 = files[it.file];
      if (typeof b64 !== 'string') return { problem: 'damaged' };
      raw.set(it.file, fromBase64(b64));
    }
    return { ok: raw };
  } catch {
    return { problem: 'damaged' };
  }
}

/** Each card file as stored, streamed through crc32Blob and compared with the CRC-32 and size it was backed up with. */
async function checkStored(id: string, b: Backup, onCheck?: (bytesDone: number, bytesTotal: number) => void): Promise<void> {
  const zip = await storeGetBlob(NS, ZIP + id);
  if (!zip) throw new Error('This backup was not found in storage right after it was saved.');
  const stored = await cardFilesOf(await openZip(zip, MTLIB_ZIP_LIMITS), b.manifest, false);
  const total = [...stored.values()].reduce((n, f) => n + f.data.size, 0);
  let done = 0;
  for (const f of b.manifest.files ?? []) {
    const want = b.cards.get(f.file)?.digest;
    const data = stored.get(f.file)!.data;
    const crc = await crc32Blob(data, {
      onBytes: (n) => {
        done += n;
        onCheck?.(done, total);
      },
    });
    if (!want || crc !== want.crc32 || data.size !== want.size) throw new ChangedFileError(f.path);
  }
}

/** All backups, newest first, and how many records could not be shown, by why. */
export async function listBackups(): Promise<LibraryList> {
  const keys = (await storeKeys(NS)).filter((k) => k.startsWith(META));
  const out: LibraryList = { entries: [], otherVersion: 0, damaged: 0, oldCards: [] };
  for (const k of keys) {
    const text = await storeGet(NS, k);
    const r: Parsed<BackupManifest> = text === undefined ? { problem: 'damaged' } : parseMeta(text);
    if ('ok' in r) out.entries.push({ id: k.slice(META.length), manifest: r.ok });
    else if (r.problem === 'other-version') out.otherVersion++;
    else if (r.problem === 'old-card') out.oldCards.push(k.slice(META.length));
    else out.damaged++;
  }
  out.entries.sort((a, b) => b.manifest.created.localeCompare(a.manifest.created) || b.id.localeCompare(a.id));
  return out;
}

export type Loaded = { backup: Backup } | { problem: RecordProblem | 'missing' };

/** One backup with its raw files, or why it can't be opened. Never throws for a damaged record. */
export async function loadBackup(id: string): Promise<Loaded> {
  const meta = await storeGet(NS, META + id);
  if (meta === undefined) return { problem: 'missing' };
  const m = parseMeta(meta);
  if (!('ok' in m)) return m;
  if (m.ok.route === 'files') {
    try {
      const zip = await storeGetBlob(NS, ZIP + id);
      if (!zip) return { problem: 'damaged' };
      // The Librarian wrote this archive itself and hashed every file then: it is opened, not read again.
      return { backup: { manifest: m.ok, raw: new Map(), cards: await cardFilesOf(await openZip(zip, MTLIB_ZIP_LIMITS), m.ok, false) } };
    } catch {
      return { problem: 'damaged' };
    }
  }
  const raw = await storeGet(NS, RAW + id).catch(() => undefined);
  if (raw === undefined) return { problem: 'damaged' };
  const r = parseRaw(raw, m.ok);
  if (!('ok' in r)) return r;
  return { backup: { manifest: m.ok, raw: r.ok, cards: new Map() } };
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
  await storePut(NS, META + id, metaText(next));
  return next;
}

/**
 * Deletes a backup for good; the caller asks the musician first. Its data (raw: or zip:, whichever it has) goes first: should the second delete
 * fail, what is left is a listed backup that opens as damaged and can be deleted again, never raw files nothing lists.
 */
export async function deleteBackup(id: string): Promise<void> {
  await storeDelete(NS, RAW + id);
  await storeDelete(NS, ZIP + id);
  await storeDelete(NS, META + id);
  changed();
}

/** Tags typed as one line: split at commas, trimmed, empty and repeated ones dropped. */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(',').map((s) => s.trim())) if (t && !out.includes(t)) out.push(t);
  return out;
}
