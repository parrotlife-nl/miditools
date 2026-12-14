/**
 * Folder access (Core spec §4.7): File System Access in Chrome and Edge. Elsewhere a folder is read through a
 * `webkitdirectory` input, and writing falls to the tool (a download or a ZIP), since no other browser can write
 * into a user folder.
 *
 * A folder dragged onto the page is read by readDroppedTree.
 *
 * Call writeToFolder, readFolder and readFolderTree straight from a user gesture (a click or a key press handler, before any other
 * await): browsers open the folder picker and the file input only then, and refuse them otherwise.
 */
import { uniqueNames, type NamedFile } from './zip';

/** A file's writable, as the browser's FileSystemWritableFileStream: a WritableStream (for pipeTo) with write and close. */
export interface Writable extends WritableStream<BlobPart> {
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
    const data = files[i]!.data;
    // pipeTo closes the writable when the Blob's stream ends and aborts it (dropping the unwritten data) when either side errors.
    if (typeof data !== 'string' && !(data instanceof Uint8Array)) await data.stream().pipeTo(w);
    else {
      await w.write(data as BlobPart);
      await w.close();
    }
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
 * A file or subfolder that could not be read. `path` is relative to the picked folder like TreeFile's; a subfolder's
 * ends in "/". `error` is the thrown error's name ('NotReadableError', 'NotFoundError', ...; 'Error' without one).
 */
export interface TreeFailure {
  path: string;
  error: string;
}

/** A picked or dropped folder: its own `name`, every file it holds that could be read, and those that could not. */
export interface FolderTree {
  name: string;
  files: TreeFile[];
  failed: TreeFailure[];
}

const errorName = (e: unknown): string => {
  const name = (e as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name : 'Error';
};

/**
 * Orders strings by Unicode code point, so a backup's file order is the same on every machine whatever its locale.
 * Not `<`, which compares UTF-16 code units and puts characters beyond U+FFFF before U+E000–U+FFFF.
 */
export function byCodePoint(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    // The strings agree before i, so i starts a code point in both.
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(i)!;
    if (x !== y) return x - y;
    if (x > 0xffff) i++;
  }
  return a.length - b.length;
}

function sortTree(tree: FolderTree): FolderTree {
  tree.files.sort((a, b) => byCodePoint(a.path, b.path));
  tree.failed.sort((a, b) => byCodePoint(a.path, b.path));
  return tree;
}

/**
 * Every file under a folder the user picks, subfolders included, sorted by path; call it from a user gesture. With
 * File System Access the picker is used; elsewhere a `webkitdirectory` input, which skips unreadable files unseen, so
 * `failed` is empty there. A file whose read throws, or a subfolder whose listing throws, goes to `failed` and the
 * rest is still read: a card backup keeps everything it can. Only a picked folder that can't be listed at all rejects,
 * since then nothing was read, as does an empty folder picked through the input (EmptyFolderError: the input can't
 * tell its name). Null when the user cancels.
 */
export async function readFolderTree(picker: FolderPicker | undefined = browserPicker()): Promise<FolderTree | null> {
  if (picker) {
    let dir: FolderHandle;
    try {
      dir = await picker({ mode: 'read' });
    } catch (e) {
      if (cancelled(e)) return null;
      throw e;
    }
    const tree: FolderTree = { name: dir.name, files: [], failed: [] };
    const walk = async (d: FolderHandle, prefix: string): Promise<void> => {
      for await (const entry of d.values()) {
        if (entry.kind === 'directory') {
          const sub = prefix + entry.name + '/';
          try {
            await walk(entry, sub);
          } catch (e) {
            tree.failed.push({ path: sub, error: errorName(e) });
          }
          continue;
        }
        try {
          tree.files.push({ path: prefix + entry.name, file: await entry.getFile() });
        } catch (e) {
          tree.failed.push({ path: prefix + entry.name, error: errorName(e) });
        }
      }
    };
    await walk(dir, '');
    return sortTree(tree);
  }
  const files = await pickWithInput();
  if (!files) return null;
  // The input names the folder only through its files' paths, so an empty folder has no name to give.
  if (!files.length) throw Object.assign(new Error('The picked folder holds no files'), { name: 'EmptyFolderError' });
  // webkitRelativePath starts with the picked folder's own name, which the paths leave out.
  const tree: FolderTree = { name: files[0]!.webkitRelativePath.split('/')[0]!, files: [], failed: [] };
  for (const file of files) tree.files.push({ path: file.webkitRelativePath.split('/').slice(1).join('/'), file });
  return sortTree(tree);
}

/**
 * The folder dropped in a drop event, read like readFolderTree: `name` is the dropped folder's, paths are relative to
 * it, and a file or subfolder that can't be read goes to `failed`. Null unless exactly one item was dropped and it is
 * a folder. Call it in the drop handler before any other await: the browser empties `items` once the handler yields.
 */
export async function readDroppedTree(data: DataTransfer): Promise<FolderTree | null> {
  const items = data.items;
  if (!items || items.length !== 1) return null;
  const item = items[0] as (DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }) | undefined;
  const entry = item?.webkitGetAsEntry?.();
  if (!entry || !entry.isDirectory) return null;
  const root = entry as FileSystemDirectoryEntry;
  const tree: FolderTree = { name: root.name, files: [], failed: [] };
  const list = (d: FileSystemDirectoryEntry) =>
    new Promise<FileSystemEntry[]>((resolve, reject) => {
      const reader = d.createReader();
      const all: FileSystemEntry[] = [];
      // Browsers hand out at most 100 entries per call; an empty batch means the listing is complete.
      const next = () =>
        reader.readEntries((batch) => {
          if (!batch.length) return resolve(all);
          all.push(...batch);
          next();
        }, reject);
      next();
    });
  const walk = async (d: FileSystemDirectoryEntry, prefix: string): Promise<void> => {
    for (const e of await list(d)) {
      if (e.isDirectory) {
        const sub = prefix + e.name + '/';
        try {
          await walk(e as FileSystemDirectoryEntry, sub);
        } catch (err) {
          tree.failed.push({ path: sub, error: errorName(err) });
        }
        continue;
      }
      try {
        const file = await new Promise<File>((resolve, reject) => (e as FileSystemFileEntry).file(resolve, reject));
        tree.files.push({ path: prefix + e.name, file });
      } catch (err) {
        tree.failed.push({ path: prefix + e.name, error: errorName(err) });
      }
    }
  };
  await walk(root, '');
  return sortTree(tree);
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
