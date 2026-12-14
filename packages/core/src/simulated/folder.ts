/**
 * An in-memory folder tree behind the File System Access shape, so readFolder, readFolderTree and writeToFolder run in
 * tests without a browser picker. Every call of the picker opens the same tree, so what one call writes the next reads.
 * simulatedDrop puts the same kind of tree behind a drop event's DataTransfer, for readDroppedTree.
 */
import type { FileEntry, FolderHandle, FolderPicker } from '../files/folder';

interface Dir {
  files: Map<string, BlobPart[]>;
  dirs: Map<string, Dir>;
  /** Error name per file name (or `name + '/'` for a subfolder) whose read or listing fails. */
  broken: Map<string, string>;
}

const emptyDir = (): Dir => ({ files: new Map(), dirs: new Map(), broken: new Map() });
const fsError = (message: string, name: string) => new DOMException(message, name);

function fileHandle(dir: Dir, name: string): FileEntry {
  return {
    kind: 'file',
    name,
    async getFile() {
      const broken = dir.broken.get(name);
      if (broken) throw fsError(`${name} could not be read.`, broken);
      return new File(dir.files.get(name) ?? [], name);
    },
    async createWritable() {
      const parts: BlobPart[] = [];
      const commit = () => void dir.files.set(name, parts);
      // A real WritableStream so pipeTo works as in the browser; an aborted stream never commits, so the file stays as created (empty).
      const stream = new WritableStream<BlobPart>({
        write: (d) => void parts.push(d),
        close: commit,
      });
      return Object.assign(stream, {
        write: async (d: BlobPart) => void parts.push(d),
        close: async () => commit(),
      });
    },
  };
}

function folderHandle(dir: Dir, name: string, broken?: string): FolderHandle {
  return {
    kind: 'directory',
    name,
    async *values() {
      if (broken) throw fsError(`${name} could not be listed.`, broken);
      for (const n of dir.files.keys()) yield fileHandle(dir, n);
      for (const [n, sub] of dir.dirs) yield folderHandle(sub, n, dir.broken.get(n + '/'));
    },
    async getFileHandle(n, o) {
      if (dir.dirs.has(n)) throw fsError(`${n} is a folder.`, 'TypeMismatchError');
      if (!dir.files.has(n)) {
        if (!o?.create) throw fsError(`${n} not found.`, 'NotFoundError');
        dir.files.set(n, []);
      }
      return fileHandle(dir, n);
    },
    async getDirectoryHandle(n, o) {
      if (dir.files.has(n)) throw fsError(`${n} is a file.`, 'TypeMismatchError');
      let sub = dir.dirs.get(n);
      if (!sub) {
        if (!o?.create) throw fsError(`${n} not found.`, 'NotFoundError');
        dir.dirs.set(n, (sub = emptyDir()));
      }
      return folderHandle(sub, n, dir.broken.get(n + '/'));
    },
  };
}

/** The name the simulated folder reports, as a picked or dropped folder's `name`. */
export const SIMULATED_FOLDER_NAME = 'Simulated folder';

export interface SimulatedFolderOptions {
  /**
   * Paths that fail to read, each with the DOMException name thrown ('NotReadableError', ...). A file path makes that
   * file's read fail; a subfolder path ending in "/" (`'ROLAND/LOCKED/'`) makes its listing fail.
   */
  unreadable?: Readonly<Record<string, string>>;
}

function buildTree(files: readonly { path: string; data: Uint8Array }[], options: SimulatedFolderOptions): Dir {
  const root = emptyDir();
  const dirAt = (segs: readonly string[]) => {
    let dir = root;
    for (const seg of segs) {
      let sub = dir.dirs.get(seg);
      if (!sub) dir.dirs.set(seg, (sub = emptyDir()));
      dir = sub;
    }
    return dir;
  };
  for (const { path, data } of files) {
    const parts = path.split('/');
    dirAt(parts.slice(0, -1)).files.set(parts.at(-1)!, [data as BlobPart]);
  }
  for (const [path, error] of Object.entries(options.unreadable ?? {})) {
    const folder = path.endsWith('/');
    const parts = (folder ? path.slice(0, -1) : path).split('/');
    const parent = dirAt(parts.slice(0, -1));
    const name = parts.at(-1)!;
    if (folder) dirAt(parts);
    else if (!parent.files.has(name)) parent.files.set(name, []);
    parent.broken.set(folder ? name + '/' : name, error);
  }
  return root;
}

/** A picker opening an in-memory folder holding `files`; each `path` is "/"-separated and relative to the folder. */
export function simulatedFolder(files: readonly { path: string; data: Uint8Array }[], options: SimulatedFolderOptions = {}): FolderPicker {
  const handle = folderHandle(buildTree(files, options), SIMULATED_FOLDER_NAME);
  return async () => handle;
}

/** As many entries as a browser's readEntries hands out per call. */
const READ_ENTRIES_BATCH = 100;

function fileEntry(dir: Dir, name: string, fullPath: string): FileSystemFileEntry {
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file(success: (f: File) => void, error?: (e: DOMException) => void) {
      const broken = dir.broken.get(name);
      queueMicrotask(() => (broken ? error?.(fsError(`${name} could not be read.`, broken)) : success(new File(dir.files.get(name) ?? [], name))));
    },
  } as unknown as FileSystemFileEntry;
}

function directoryEntry(dir: Dir, name: string, fullPath: string, broken?: string): FileSystemDirectoryEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath,
    createReader() {
      const all: FileSystemEntry[] = [
        ...[...dir.files.keys()].map((n) => fileEntry(dir, n, `${fullPath}/${n}`)),
        ...[...dir.dirs].map(([n, sub]) => directoryEntry(sub, n, `${fullPath}/${n}`, dir.broken.get(n + '/'))),
      ];
      let at = 0;
      return {
        readEntries(success: (batch: FileSystemEntry[]) => void, error?: (e: DOMException) => void) {
          queueMicrotask(() => {
            if (broken) return error?.(fsError(`${name} could not be listed.`, broken));
            const batch = all.slice(at, at + READ_ENTRIES_BATCH);
            at += batch.length;
            success(batch);
          });
        },
      };
    },
  } as unknown as FileSystemDirectoryEntry;
}

/**
 * A drop event's DataTransfer holding one dropped folder (named SIMULATED_FOLDER_NAME) with `files`, as readDroppedTree
 * reads it. Its readEntries hands out at most 100 entries per call, as browsers do. `unreadable` as in simulatedFolder.
 */
export function simulatedDrop(files: readonly { path: string; data: Uint8Array }[], options: SimulatedFolderOptions = {}): DataTransfer {
  const entry = directoryEntry(buildTree(files, options), SIMULATED_FOLDER_NAME, `/${SIMULATED_FOLDER_NAME}`);
  const item = { kind: 'file', type: '', webkitGetAsEntry: () => entry };
  return { items: Object.assign([item], { length: 1 }) } as unknown as DataTransfer;
}
