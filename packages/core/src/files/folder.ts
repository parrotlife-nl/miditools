/**
 * Folder access (Core spec §4.7): File System Access in Chrome and Edge. Elsewhere a folder is read through a
 * `webkitdirectory` input, and writing falls to the tool (a download or a ZIP), since no other browser can write
 * into a user folder.
 *
 * Call writeToFolder, readFolder and readFolderTree straight from a user gesture (a click or a key press handler, before any other
 * await): browsers open the folder picker and the file input only then, and refuse them otherwise.
 */
import { uniqueNames, type NamedFile } from './zip';

export interface Writable {
  write(d: BlobPart): Promise<void>;
  close(): Promise<void>;
}
/** The part of FileSystemFileHandle used here. */
export interface FileEntry {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<Writable>;
}
/** The part of FileSystemDirectoryHandle used here; also what a test passes in place of the browser's picker (see simulatedFolder). */
export interface FolderHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FileEntry | FolderHandle>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FileEntry>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<FolderHandle>;
}
export type FolderPicker = (o: { mode: 'read' | 'readwrite' }) => Promise<FolderHandle>;

const browserPicker = () => (globalThis as unknown as { showDirectoryPicker?: FolderPicker }).showDirectoryPicker;

/** True where files can be written straight into a folder the user picks (Chrome and Edge). */
export const canWriteFolders = () => typeof browserPicker() === 'function';

const cancelled = (e: unknown) => (e as { name?: string })?.name === 'AbortError';

export interface FolderWrite {
  folder: string;
  written: string[];
  /** Files written under another name because theirs was taken in the folder. */
  renamed: number;
}

/**
 * Writes the files into a folder the user picks; call it from a user gesture. Files already in the folder are never overwritten: a taken name
 * gets " (2)" and so on. Null when the user cancels; throws where folders can't be written (see canWriteFolders).
 */
export async function writeToFolder(files: readonly NamedFile[], picker: FolderPicker | undefined = browserPicker()): Promise<FolderWrite | null> {
  if (!picker) throw new Error('This browser cannot write into a folder; download the files instead.');
  let dir: FolderHandle;
  try {
    dir = await picker({ mode: 'readwrite' });
  } catch (e) {
    if (cancelled(e)) return null;
    throw e;
  }
  const taken: string[] = [];
  for await (const entry of dir.values()) taken.push(entry.name);
  const names = uniqueNames(
    files.map((f) => f.name),
    taken,
  );
  for (let i = 0; i < files.length; i++) {
    const w = await (await dir.getFileHandle(names[i]!, { create: true })).createWritable();
    await w.write(files[i]!.data as BlobPart);
    await w.close();
  }
  return { folder: dir.name, written: names, renamed: names.filter((n, i) => n !== files[i]!.name).length };
}

/**
 * The files of a folder the user picks (not its subfolders), optionally only those whose name matches; call it from
 * a user gesture. With File
 * System Access the picker is used; elsewhere a `webkitdirectory` input, which lists subfolders' files too, so
 * those are left out for the same result in every browser. Null when the user cancels.
 */
export async function readFolder(match?: RegExp, picker: FolderPicker | undefined = browserPicker()): Promise<File[] | null> {
  const keep = (name: string) => !match || match.test(name);
  if (picker) {
    let dir: FolderHandle;
    try {
      dir = await picker({ mode: 'read' });
    } catch (e) {
      if (cancelled(e)) return null;
      throw e;
    }
    const out: File[] = [];
    for await (const entry of dir.values()) if (entry.kind === 'file' && keep(entry.name)) out.push(await entry.getFile());
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  const files = await pickWithInput();
  if (!files) return null;
  // webkitRelativePath is "folder/name" for the folder's own files, "folder/sub/name" for a subfolder's.
  return files.filter((f) => f.webkitRelativePath.split('/').length <= 2 && keep(f.name)).sort((a, b) => a.name.localeCompare(b.name));
}

/** A file under a picked folder; `path` is "/"-separated and relative to that folder. */
export interface TreeFile {
  path: string;
  file: File;
}

/**
 * Every file under a folder the user picks, subfolders included, sorted by path; call it from a user gesture. With
 * File System Access the picker is used; elsewhere a `webkitdirectory` input. Null when the user cancels.
 */
export async function readFolderTree(picker: FolderPicker | undefined = browserPicker()): Promise<TreeFile[] | null> {
  const out: TreeFile[] = [];
  if (picker) {
    let dir: FolderHandle;
    try {
      dir = await picker({ mode: 'read' });
    } catch (e) {
      if (cancelled(e)) return null;
      throw e;
    }
    const walk = async (d: FolderHandle, prefix: string): Promise<void> => {
      for await (const entry of d.values()) {
        if (entry.kind === 'file') out.push({ path: prefix + entry.name, file: await entry.getFile() });
        else await walk(entry, prefix + entry.name + '/');
      }
    };
    await walk(dir, '');
  } else {
    const files = await pickWithInput();
    if (!files) return null;
    // webkitRelativePath starts with the picked folder's own name, which the paths leave out.
    for (const file of files) out.push({ path: file.webkitRelativePath.split('/').slice(1).join('/'), file });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function pickWithInput(): Promise<File[] | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.addEventListener('change', () => resolve([...(input.files ?? [])]));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
