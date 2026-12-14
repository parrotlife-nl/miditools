/**
 * Backing up a card or drive folder at Keep level (Librarian proposal §6, §7.6): every file copied byte for byte with
 * its SHA-256, no format knowledge needed. Without the DOM. A few files are hashed at once (READ_POOL files, READ_BYTES
 * held), and kept as the Files themselves: a card of gigabytes is never in memory, only the files being hashed. Stop
 * lets the reads already started finish (but cuts a big file's streamed hash) and starts no more.
 */
import { hashBlob, NATIVE_HASH_MAX, StorageFullError, zipBlob, type Digest, type TreeFailure, type TreeFile } from '@miditools/core';
import { nameKey } from './layout';
import { FILES_DIR, FOLDER_NOT_LISTED, MTLIB_KIND, MTLIB_MAX_BYTES, MTLIB_MAX_ENTRIES, MTLIB_SCHEMA_VERSION, MTLIB_ZIP_LIMITS, pathProblem, type Backup, type BackupDevice, type ManifestFailedFile, type ManifestFile, type ManifestSkippedFile, type SkipReason } from './mtlib';

export interface FolderProgress {
  /** Files read (or failed) so far, of `total` (the files to read: those left out are not counted); never goes back. */
  done: number;
  total: number;
  /** The file just finished. */
  path: string;
  /** Bytes read so far, of `bytesTotal` (the sizes the browser gave). */
  bytesDone: number;
  bytesTotal: number;
}

export interface FolderFileRead extends ManifestFile {
  /** The picked file itself, never read whole: the backup's archive references it. */
  data: Blob;
  digest: Digest;
}

/** A file left out, with why in the musician's words for the run summary; the manifest keeps only the reason. */
export interface FolderSkip extends ManifestSkippedFile {
  detail: string;
}

export interface FolderBackupResult {
  files: FolderFileRead[];
  /** Files not read: the browser refused or could not list their folder, or the run was stopped first. */
  failed: ManifestFailedFile[];
  /** Files left out: a path that can't be kept (see pathProblem) or a name that clashes ignoring case; never read. */
  skipped: FolderSkip[];
  /** The sizes the browser gave for the whole folder, before reading. */
  bytes: number;
  /** too-big: the folder is over MAX_FOLDER_BYTES or MAX_FOLDER_FILES, so nothing was read; `limit` says which. */
  end: 'finished' | 'stopped' | 'too-big';
  /** With too-big: what the screen says (see folderLimitText). */
  limit?: string;
}

/**
 * Room in a .mtlib for what is not a card file: manifest.json (20,000 entries stay well under 16 MiB) and the ZIP's
 * headers (76 bytes and the name twice per file: 20,000 names of 1 KB are about 42 MB).
 */
export const ARCHIVE_ROOM = 64 * 1048576;
/**
 * Most bytes a card backup may hold: a .mtlib stays under 4 GiB (MTLIB_MAX_BYTES, core's ZIP files have no ZIP64)
 * with ARCHIVE_ROOM to spare, in whole MiB: 4031 MiB (4,226,809,856 bytes). Files are kept as Blobs, never all in memory.
 */
export const MAX_FOLDER_BYTES = Math.floor((MTLIB_MAX_BYTES - ARCHIVE_ROOM) / 1048576) * 1048576;

/** Most files a card backup may hold: every file is a ZIP entry, and so is manifest.json, against readMtlib's limit. */
export const MAX_FOLDER_FILES = MTLIB_MAX_ENTRIES - 1;

/** Sum of the sizes the browser gives, before anything is read. */
export const folderBytes = (tree: readonly TreeFile[]) => tree.reduce((n, t) => n + t.file.size, 0);

/** Whole MiB, rounded up, so a folder just over the limit never reads as the limit itself. */
const mib = (bytes: number) => Math.ceil(bytes / 1048576);

/** What the screen says for a folder over MAX_FOLDER_BYTES. */
export function tooBigText(bytes: number): string {
  return `This folder holds ${mib(bytes)} MB; the Librarian keeps card backups up to ${MAX_FOLDER_BYTES / 1048576} MB. Pick a smaller folder, e.g. the device’s backup folder.`;
}

/** What the screen says for a folder with more than MAX_FOLDER_FILES files. */
export function tooManyText(count: number): string {
  return `This folder holds ${count} files; the Librarian keeps card backups of up to ${MAX_FOLDER_FILES} files. Pick a smaller folder, e.g. the device’s backup folder.`;
}

/**
 * Why this folder can't be backed up before anything is read, or null when it fits; checked on open and again on start.
 * Each of the `failed` parts counts as a file, as a file that fails while it is read does, so the manifest's room holds.
 */
export function folderLimitText(tree: readonly TreeFile[], failed: readonly TreeFailure[] = []): string | null {
  const bytes = folderBytes(tree);
  if (bytes > MAX_FOLDER_BYTES) return tooBigText(bytes);
  const count = tree.length + failed.length;
  if (count > MAX_FOLDER_FILES) return tooManyText(count);
  return null;
}

/**
 * Why a backup could not be saved, naming the real cause where the browser gives it. Card files are stored as Blobs,
 * never as one string, so the browser's string limit no longer applies; room does, said before anything is written.
 */
export function saveFailureText(e: unknown): string {
  const name = (e as { name?: string })?.name;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof StorageFullError) {
    return Number.isNaN(e.free)
      ? `This backup needs ${mib(e.needed)} MB of storage, and this browser has run out of room for this site. Export and delete older backups in the Library, then try again.`
      : `This backup needs ${mib(e.needed)} MB of storage, but only ${Math.floor(e.free / 1048576)} MB is free for this site. Export and delete older backups in the Library, then try again.`;
  }
  if (name === 'QuotaExceededError') return 'This browser’s storage for this site is full. Export and delete older backups in the Library, then try again.';
  return `This browser refused to store it (a private window can do that): ${msg}`;
}

/** Why the browser could not read a file, in the musician's words, from the error's name (a DOMException's). */
function readReason(name: string | undefined): string {
  if (name === 'NotFoundError' || name === 'NotReadableError') return 'it changed or went away while it was being read';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'the browser was not allowed to read it';
  return 'the browser could not read it';
}

export const STOPPED_REASON = 'not read: the backup was stopped first';
export const CASE_CLASH_REASON = 'another file here has the same name but for upper and lower case, which a memory card can’t tell apart';
export const UNSAFE_NAME_REASON = 'its name can’t be kept in a backup';

/** Why a file was left out, as the backup's screen says it. */
export const skipReasonText = (r: SkipReason) => (r === 'case-clash' ? CASE_CLASH_REASON : UNSAFE_NAME_REASON);

/** Most characters of a left-out file's path kept (mtlib.schema.json's limit). */
const SKIPPED_PATH_MAX = 1024;

/**
 * A left-out file's path as the manifest can keep it, for display only: control characters become U+FFFD, an empty
 * path is U+FFFD, and a path over 1024 characters is cut, ending in "…".
 */
export function skippedPath(path: string): string {
  const clean = path.replace(/[\u0000-\u001f\u007f]/g, '\ufffd') || '\ufffd';
  const chars = [...clean];
  return chars.length <= SKIPPED_PATH_MAX ? clean : chars.slice(0, SKIPPED_PATH_MAX - 1).join('') + '…';
}

/**
 * Files read at once. The goal 2 card (297 small files, 3.9 MB) backs up in Chromium in about 1.4 s one at a time,
 * 0.9 s with 4, 0.5–0.9 s with 8, 0.5 s with 16 and 0.5 s with 32: 16 is where it stops getting faster. At most this
 * many files are hashed at once.
 */
export const READ_POOL = 16;

/**
 * Most bytes held at once while hashing. hashBlob holds a file of up to NATIVE_HASH_MAX bytes whole (WebCrypto can't
 * hash in parts), so those count by their size, and 16 samples of tens of MB could otherwise hold hundreds; a larger
 * file is streamed through the JS SHA-256 and holds only a chunk, so it counts as nothing and goes beside the others.
 */
export const READ_BYTES = 64 * 1048576;

/** What a file holds in memory while it is hashed (see READ_BYTES). */
const heldWhileHashing = (size: number) => (size <= NATIVE_HASH_MAX ? size : 0);

/**
 * Reads and hashes every file of the tree, at most `pool` (READ_POOL) files and READ_BYTES at a time, starting them
 * in path order; the results are in path order whatever order the reads end in. A file the browser can't read goes to `failed` with why, and the run goes on; after Stop the reads
 * already started finish and are kept (but for a file over NATIVE_HASH_MAX, whose streamed hash can take a minute: it
 * is cut off and listed as stopped), none starts, and the files not read go to `failed` too, so the backup still lists
 * every file. Files are hashed, not kept in memory: the result holds each File itself.
 * `failed` holds the parts the browser could not read when the folder was opened (core's FolderTree): they go to
 * `failed` too, a subfolder's (its path ending in "/") under its path without the "/", its reason saying it is a
 * folder (see FOLDER_NOT_LISTED). A path that can't be kept, or that clashes with one before it ignoring case, is
 * left out (`skipped`) and never read.
 */
export async function backUpFolder(
  tree: readonly TreeFile[],
  opts: { failed?: readonly TreeFailure[]; signal?: AbortSignal; onProgress?: (p: FolderProgress) => void; pool?: number } = {},
): Promise<FolderBackupResult> {
  const notOpened = opts.failed ?? [];
  const bytesTotal = folderBytes(tree);
  const out: FolderBackupResult = { files: [], failed: [], skipped: [], end: 'finished', bytes: bytesTotal };
  const seen = new Set<string>();
  const limit = folderLimitText(tree, notOpened);
  if (limit) return { ...out, end: 'too-big', limit };
  /** True when the path is left out (and listed in skipped); else it is kept. */
  const leaveOut = (path: string, shown: string): boolean => {
    const why = pathProblem(path);
    if (why) {
      out.skipped.push({ path: skippedPath(shown), reason: 'unsafe-name', detail: why });
      return true;
    }
    const key = nameKey(path);
    if (seen.has(key)) {
      out.skipped.push({ path: skippedPath(shown), reason: 'case-clash', detail: CASE_CLASH_REASON });
      return true;
    }
    seen.add(key);
    return false;
  };
  // What is left out is known from the paths alone; the rest is read, `pool` files at a time, each result in its place.
  const toRead = tree.filter((t) => !leaveOut(t.path, t.path));
  type Read = { file: FolderFileRead } | { failed: ManifestFailedFile };
  const results: Read[] = [];
  let next = 0;
  let done = 0;
  let bytesDone = 0;
  const pool = Math.max(1, Math.floor(opts.pool ?? READ_POOL) || READ_POOL);
  const readOne = async (i: number): Promise<void> => {
    const { path, file } = toRead[i]!;
    const big = file.size > NATIVE_HASH_MAX;
    try {
      const digest = await hashBlob(file, { signal: big ? opts.signal : undefined, onBytes: (n) => (bytesDone += n) });
      results[i] = { file: { path, size: digest.size, sha256: digest.sha256, file: FILES_DIR + path, data: file, digest } };
    } catch (e) {
      // A big file cut off by Stop is left without a result: listed as stopped, like the files never started.
      if (!(big && opts.signal?.aborted)) results[i] = { failed: { path, reason: readReason((e as { name?: string } | null)?.name) } };
    }
  };
  let inFlight = 0;
  let bytesInFlight = 0;
  await new Promise<void>((resolve, reject) => {
    // Starts the next files while they fit, in path order (a file that doesn't fit waits, and the ones after it too);
    // runs again whenever a read ends. After Stop nothing starts; it resolves once nothing is in flight.
    const pump = (): void => {
      while (next < toRead.length && !opts.signal?.aborted && inFlight < pool) {
        const size = heldWhileHashing(toRead[next]!.file.size);
        if (inFlight > 0 && bytesInFlight + size > READ_BYTES) break;
        const i = next++;
        inFlight++;
        bytesInFlight += size;
        readOne(i)
          .then(() => {
            inFlight--;
            bytesInFlight -= size;
            done++;
            try {
              opts.onProgress?.({ done, total: toRead.length, path: toRead[i]!.path, bytesDone, bytesTotal });
            } catch {
              // Progress is shown only; a screen that fails to show it must not end the backup.
            }
            pump();
          })
          .catch(reject);
      }
      if (inFlight === 0) resolve();
    };
    pump();
  });
  toRead.forEach(({ path }, i) => {
    const r = results[i];
    if (!r) {
      out.end = 'stopped';
      out.failed.push({ path, reason: STOPPED_REASON });
    } else if ('file' in r) out.files.push(r.file);
    else out.failed.push(r.failed);
  });
  for (const f of notOpened) {
    const folder = f.path.endsWith('/');
    const path = folder ? f.path.slice(0, -1) : f.path;
    if (leaveOut(path, f.path)) continue;
    out.failed.push({ path, reason: folder ? `${FOLDER_NOT_LISTED}: ${readReason(f.error)}` : readReason(f.error) });
  }
  return out;
}

export interface NewFolderBackup {
  created: string;
  device: BackupDevice;
  folder: string;
  result: Pick<FolderBackupResult, 'files' | 'failed' | 'skipped'>;
  note?: string;
  tags?: string[];
}

/** The backup of a folder run: route files, no slots, the files under raw/files/ at their path, as the Files picked. */
export function makeFolderBackup(b: NewFolderBackup): Backup {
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
      ...(b.result.skipped.length ? { skippedFiles: b.result.skipped.map(({ path, reason }) => ({ path, reason })) } : {}),
    },
    raw: new Map(),
    cards: new Map(b.result.files.map((f) => [f.file, { data: f.data, digest: f.digest }])),
  };
}

/**
 * A card backup's files as a plain ZIP at their paths, to copy to the card by hand: stored, laid out around the kept
 * Blobs, none read, so the browser streams them into the download.
 */
export function folderZip(b: Backup): Blob {
  return zipBlob((b.manifest.files ?? []).map((f) => ({ path: f.path, ...b.cards.get(f.file)! })), MTLIB_ZIP_LIMITS);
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
