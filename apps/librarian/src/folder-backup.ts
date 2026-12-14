/**
 * Backing up a card or drive folder at Keep level (Librarian proposal §6, §7.6): every file copied byte for byte with
 * its SHA-256, no format knowledge needed. Without the DOM. Files are read and hashed one at a time, so a full card
 * of hundreds of files never holds more than the backup itself; Stop ends the run after the file being read.
 */
import { readFolderTree, type FolderPicker, type TreeFile } from '@miditools/core';
import { FILES_DIR, MTLIB_KIND, MTLIB_SCHEMA_VERSION, pathProblem, sha256Hex, type Backup, type BackupDevice, type ManifestFailedFile, type ManifestFile } from './mtlib';

/** A folder the musician picked: its name and every file under it. */
export interface PickedFolder {
  name: string;
  files: TreeFile[];
}

const browserPicker = () => (globalThis as unknown as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;

/**
 * Core's readFolderTree, keeping the picked folder's name too (core returns only the files). Call it from a user
 * gesture. With File System Access the name comes from the folder handle; with the `webkitdirectory` input, from the
 * first segment of a file's webkitRelativePath (an empty folder has none: "folder"). Null when the musician cancels.
 */
export async function pickFolder(picker: FolderPicker | undefined = browserPicker()): Promise<PickedFolder | null> {
  let name = '';
  const named: FolderPicker | undefined = picker
    ? async (o) => {
        const d = await picker(o);
        name = d.name;
        return d;
      }
    : undefined;
  const files = await readFolderTree(named);
  if (!files) return null;
  if (!name) name = files[0]?.file.webkitRelativePath.split('/')[0] || 'folder';
  return { name, files };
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
  end: 'finished' | 'stopped';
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
  const out: FolderBackupResult = { files: [], failed: [], skipped: [], end: 'finished' };
  const seen = new Set<string>();
  const bytesTotal = tree.reduce((n, t) => n + t.file.size, 0);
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
    const key = path.toLowerCase();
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
