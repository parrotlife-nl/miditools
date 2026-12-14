/**
 * An in-memory folder tree behind the File System Access shape, so readFolder, readFolderTree and writeToFolder run in
 * tests without a browser picker. Every call of the picker opens the same tree, so what one call writes the next reads.
 */
import type { FileEntry, FolderHandle, FolderPicker } from '../files/folder';

interface Dir {
  files: Map<string, BlobPart[]>;
  dirs: Map<string, Dir>;
}

const emptyDir = (): Dir => ({ files: new Map(), dirs: new Map() });
const fsError = (message: string, name: string) => new DOMException(message, name);

function fileHandle(dir: Dir, name: string): FileEntry {
  return {
    kind: 'file',
    name,
    getFile: async () => new File(dir.files.get(name) ?? [], name),
    async createWritable() {
      const parts: BlobPart[] = [];
      return {
        write: async (d: BlobPart) => void parts.push(d),
        close: async () => void dir.files.set(name, parts),
      };
    },
  };
}

function folderHandle(dir: Dir, name: string): FolderHandle {
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const n of dir.files.keys()) yield fileHandle(dir, n);
      for (const [n, sub] of dir.dirs) yield folderHandle(sub, n);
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
      return folderHandle(sub, n);
    },
  };
}

/** The name the simulated folder reports, as a picked folder's `name`. */
export const SIMULATED_FOLDER_NAME = 'Simulated folder';

/** A picker opening an in-memory folder holding `files`; each `path` is "/"-separated and relative to the folder. */
export function simulatedFolder(files: readonly { path: string; data: Uint8Array }[]): FolderPicker {
  const root = emptyDir();
  for (const { path, data } of files) {
    const parts = path.split('/');
    let dir = root;
    for (const seg of parts.slice(0, -1)) {
      let sub = dir.dirs.get(seg);
      if (!sub) dir.dirs.set(seg, (sub = emptyDir()));
      dir = sub;
    }
    dir.files.set(parts.at(-1)!, [data as BlobPart]);
  }
  const handle = folderHandle(root, SIMULATED_FOLDER_NAME);
  return async () => handle;
}
