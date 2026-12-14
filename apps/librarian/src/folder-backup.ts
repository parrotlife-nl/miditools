/**
 * Backing up a card or drive folder at Keep level (Librarian proposal §6, §7.6): every file copied byte for byte with
 * its SHA-256, no format knowledge needed. Without the DOM. Files are read and hashed one at a time, so a full card
 * of hundreds of files never holds more than the backup itself; Stop ends the run after the file being read.
 */
import { MAX_ZIP_BYTES, readFolderTree, type FolderPicker, type TreeFile } from '@miditools/core';
import { nameKey } from './layout';
import { FILES_DIR, MTLIB_KIND, MTLIB_MAX_ENTRIES, MTLIB_SCHEMA_VERSION, pathProblem, sha256Hex, type Backup, type BackupDevice, type ManifestFailedFile, type ManifestFile } from './mtlib';

/** A folder the musician picked: its name and every file under it. */
export interface PickedFolder {
  name: string;
  files: TreeFile[];
}

/** Paths named in the refusal of a folder with unreadable parts; the rest are counted. */
const FAILED_SHOWN = 5;

/**
 * Core's readFolderTree; call it from a user gesture. Null when the musician cancels. A folder in which any file or
 * subfolder can't be read is refused, naming them, so no backup silently leaves part of a card out; an empty folder
 * picked through the input is refused by core (EmptyFolderError).
 */
export async function pickFolder(picker?: FolderPicker): Promise<PickedFolder | null> {
  const tree = await readFolderTree(picker);
  if (!tree) return null;
  if (tree.failed.length) {
    const shown = tree.failed.slice(0, FAILED_SHOWN).map((f) => f.path);
    const more = tree.failed.length - shown.length;
    throw new Error(`The browser could not read ${tree.failed.length === 1 ? 'this part' : `${tree.failed.length} parts`} of the folder: ${shown.join(', ')}${more ? ` and ${more} more` : ''}. Check the card, then open it again.`);
  }
  return { name: tree.name, files: tree.files };
}

export interface FolderProgress {
  /** 0-based position of the file being read. */
  index: number;
  total: number;
  path: string;
  /** Bytes read so far, of `bytesTotal` (the sizes the browser gave). */
  bytesDone: number;
  bytesTotal: number;
}

export interface FolderFileRead extends ManifestFile {
  data: Uint8Array;
}

export interface FolderBackupResult {
  files: FolderFileRead[];
  /** Files not read: the browser refused, a name clashed ignoring case, or the run was stopped first. */
  failed: ManifestFailedFile[];
  /** Files whose path can't be kept (see pathProblem), with why; not in the backup at all. */
  skipped: ManifestFailedFile[];
  /** The sizes the browser gave for the whole folder, before reading. */
  bytes: number;
  /** too-big: the folder is over MAX_FOLDER_BYTES or MAX_FOLDER_FILES, so nothing was read; `limit` says which. */
  end: 'finished' | 'stopped' | 'too-big';
  /** With too-big: what the screen says (see folderLimitText). */
  limit?: string;
}

/**
 * Most bytes a card backup may hold: core's limit for the ZIPs it reads back, less room for manifest.json (core counts
 * it against the same limit; 20,000 files of a few hundred bytes each stay well under 16 MiB), so every backup kept can
 * also be imported again. The whole folder sits in memory while it is backed up and saved, so this also keeps that in
 * bounds.
 */
export const MANIFEST_ROOM = 16 * 1048576;
export const MAX_FOLDER_BYTES = MAX_ZIP_BYTES - MANIFEST_ROOM;

/** Most files a card backup may hold: every file is a ZIP entry, and so is manifest.json, against readMtlib's limit. */
export const MAX_FOLDER_FILES = MTLIB_MAX_ENTRIES - 1;

/** Sum of the sizes the browser gives, before anything is read. */
export const folderBytes = (tree: readonly TreeFile[]) => tree.reduce((n, t) => n + t.file.size, 0);

/** Whole MiB, rounded up, so a folder just over the limit never reads as the limit itself. */
const mib = (bytes: number) => Math.ceil(bytes / 1048576);

/** What the screen says for a folder over MAX_FOLDER_BYTES. */
export function tooBigText(bytes: number): string {
  return `This folder holds ${mib(bytes)} MB; the Librarian keeps card backups up to ${MAX_FOLDER_BYTES / 1048576} MB for now. Pick a smaller folder, e.g. the device’s backup folder.`;
}

/** What the screen says for a folder with more than MAX_FOLDER_FILES files. */
export function tooManyText(count: number): string {
  return `This folder holds ${count} files; the Librarian keeps card backups of up to ${MAX_FOLDER_FILES} files. Pick a smaller folder, e.g. the device’s backup folder.`;
}

/** Why this folder can't be backed up before anything is read, or null when it fits; checked on open and again on start. */
export function folderLimitText(tree: readonly TreeFile[]): string | null {
  const bytes = folderBytes(tree);
  if (bytes > MAX_FOLDER_BYTES) return tooBigText(bytes);
  if (tree.length > MAX_FOLDER_FILES) return tooManyText(tree.length);
  return null;
}

/** Why a backup could not be saved, naming the real cause where the browser gives it. */
export function saveFailureText(e: unknown, bytes: number): string {
  const name = (e as { name?: string })?.name;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof RangeError || /invalid string length|array buffer allocation/i.test(msg)) return `This backup (${mib(bytes)} MB) is too large for this browser to store in one piece. Pick a smaller folder, e.g. the device’s backup folder.`;
  if (name === 'QuotaExceededError') return 'This browser’s storage for this site is full. Export and delete older backups in the Library, then try again.';
  return `This browser refused to store it (a private window can do that): ${msg}`;
}

/** Why the browser could not read a file, in the musician's words. */
function readReason(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotFoundError' || name === 'NotReadableError') return 'it changed or went away while it was being read';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'the browser was not allowed to read it';
  return 'the browser could not read it';
}

export const STOPPED_REASON = 'not read: the backup was stopped first';
export const CASE_CLASH_REASON = 'another file here has the same name but for upper and lower case, which a memory card can’t tell apart';

/**
 * Reads and hashes every file of the tree, in path order. A file the browser can't read goes to `failed` with why,
 * and the run goes on; after Stop the files not yet read go to `failed` too, so the backup still lists every file.
 */
export async function backUpFolder(tree: readonly TreeFile[], opts: { signal?: AbortSignal; onProgress?: (p: FolderProgress) => void } = {}): Promise<FolderBackupResult> {
  const bytesTotal = folderBytes(tree);
  const out: FolderBackupResult = { files: [], failed: [], skipped: [], end: 'finished', bytes: bytesTotal };
  const seen = new Set<string>();
  const limit = folderLimitText(tree);
  if (limit) return { ...out, end: 'too-big', limit };
  let bytesDone = 0;
  for (let i = 0; i < tree.length; i++) {
    const { path, file } = tree[i]!;
    const why = pathProblem(path);
    if (why) {
      out.skipped.push({ path, reason: why });
      continue;
    }
    if (opts.signal?.aborted) {
      out.end = 'stopped';
      out.failed.push({ path, reason: STOPPED_REASON });
      continue;
    }
    const key = nameKey(path);
    if (seen.has(key)) {
      out.failed.push({ path, reason: CASE_CLASH_REASON });
      continue;
    }
    seen.add(key);
    opts.onProgress?.({ index: i, total: tree.length, path, bytesDone, bytesTotal });
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      out.files.push({ path, size: data.length, sha256: await sha256Hex(data), file: FILES_DIR + path, data });
    } catch (e) {
      out.failed.push({ path, reason: readReason(e) });
    }
    bytesDone += file.size;
  }
  return out;
}

export interface NewFolderBackup {
  created: string;
  device: BackupDevice;
  folder: string;
  result: Pick<FolderBackupResult, 'files' | 'failed'>;
  note?: string;
  tags?: string[];
}

/** The backup of a folder run: route files, no slots, the files under raw/files/ at their path. */
export function makeFolderBackup(b: NewFolderBackup): Backup {
  const raw = new Map<string, Uint8Array>();
  for (const f of b.result.files) raw.set(f.file, f.data);
  return {
    manifest: {
      app: 'miditools',
      kind: MTLIB_KIND,
      schemaVersion: MTLIB_SCHEMA_VERSION,
      created: b.created,
      device: b.device,
      route: 'files',
      note: b.note ?? '',
      tags: b.tags ?? [],
      items: [],
      folder: b.folder,
      files: b.result.files.map(({ path, size, sha256, file }) => ({ path, size, sha256, file })),
      ...(b.result.failed.length ? { failedFiles: b.result.failed.map(({ path, reason }) => ({ path, reason })) } : {}),
    },
    raw,
  };
}

/** "312 bytes", "4.2 KB", "3.1 MB" (1 KB = 1000 bytes, one decimal). */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** "297 files, 4.1 MB". */
export function filesText(files: readonly { size: number }[]): string {
  return `${files.length} file${files.length === 1 ? '' : 's'}, ${sizeText(files.reduce((n, f) => n + f.size, 0))}`;
}
