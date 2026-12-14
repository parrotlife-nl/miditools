// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { afterEach, vi } from 'vitest';
import { byCodePoint, MAX_ZIP_BYTES, MAX_ZIP_ENTRIES, readDroppedTree, readFolder, readFolderTree, simulatedDrop, simulatedFolder, uniqueNames, unzipFiles, writeToFolder, zipFiles, type FolderPicker } from '@miditools/core';

const text = (b: Uint8Array) => new TextDecoder().decode(b);
// jsdom's Blob has no arrayBuffer()/text(); FileReader works with it.
const blobBytes = (b: Blob) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(b);
  });

describe('uniqueNames', () => {
  it('numbers repeats before the extension, ignoring case, and avoids names already taken', () => {
    expect(uniqueNames(['Beat.mid', 'beat.mid', 'Beat.mid', 'notes', 'notes'])).toEqual(['Beat.mid', 'beat (2).mid', 'Beat (3).mid', 'notes', 'notes (2)']);
    expect(uniqueNames(['a.mid', 'b.mid'], ['A.MID', 'a (2).mid'])).toEqual(['a (3).mid', 'b.mid']);
  });
  it('keeps a leading dot as part of the name', () => {
    expect(uniqueNames(['.hidden', '.hidden'])).toEqual(['.hidden', '.hidden (2)']);
  });
});

describe('zipFiles and unzipFiles', () => {
  it('round-trip bytes and text, with repeated names made unique', async () => {
    const zip = await zipFiles([
      { name: 'a.mid', data: new Uint8Array([0x4d, 0x54, 0x68, 0x64]) },
      { name: 'A.mid', data: new Uint8Array([1, 2, 3]) },
      { name: 'run.mtrun', data: '{"bpm":120,"note":"Ü"}' },
    ]);
    expect(zip.type).toBe('application/zip');
    const back = await unzipFiles(await blobBytes(zip));
    expect(back.map((f) => f.name)).toEqual(['a.mid', 'A (2).mid', 'run.mtrun']);
    expect([...back[0]!.bytes]).toEqual([0x4d, 0x54, 0x68, 0x64]);
    expect(text(back[2]!.bytes)).toBe('{"bpm":120,"note":"Ü"}');
  });
  /** A ZIP written with JSZip directly, so it can hold names zipFiles would never write. */
  const rawZip = async (entries: Record<string, string | Uint8Array>) => {
    const z = new JSZip();
    for (const [name, data] of Object.entries(entries)) z.file(name, data, { createFolders: false });
    return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  };

  it.each([
    ['../evil.mid', /climbs out of its folder/],
    ['songs/../../evil.mid', /climbs out of its folder/],
    ['/etc/evil.mid', /starts at the root/],
    ['C:/Windows/evil.mid', /names a drive/],
    ['songs\\evil.mid', /uses a backslash/],
  ])('refuses the unsafe name %s', async (name, why) => {
    await expect(unzipFiles(await rawZip({ 'ok.mid': 'x', [name]: 'x' }))).rejects.toThrow(why);
  });

  it('accepts files in subfolders', async () => {
    const back = await unzipFiles(await rawZip({ 'songs/a.mid': 'a', 'songs/live/b.mid': 'b' }));
    expect(back.map((f) => f.name)).toEqual(['songs/a.mid', 'songs/live/b.mid']);
  });

  it('caps the entries and unpacked bytes, with named defaults', async () => {
    expect([MAX_ZIP_ENTRIES, MAX_ZIP_BYTES]).toEqual([1000, 256 * 1024 * 1024]);
    const three = await rawZip({ 'a': '1', 'b': '2', 'c': '3' });
    await expect(unzipFiles(three, { maxEntries: 2, maxBytes: 1e6 })).rejects.toThrow(/holds 3 files, more than the 2 allowed/);
    // 1 MB of zeros packs to about a kilobyte: the bomb shape.
    const bomb = await rawZip({ 'zeros.bin': new Uint8Array(1024 * 1024) });
    expect(bomb.length).toBeLessThan(10_000);
    await expect(unzipFiles(bomb, { maxEntries: 10, maxBytes: 512 * 1024 })).rejects.toThrow(/unpack to more than/);
    expect((await unzipFiles(bomb, { maxEntries: 10, maxBytes: 2 * 1024 * 1024 }))[0]!.bytes.length).toBe(1024 * 1024);
  });

  it('refuses a file that is not a ZIP with a plain message', async () => {
    await expect(unzipFiles(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/not a ZIP file/);
  });
});

const bytes = (s: string) => new TextEncoder().encode(s);
const cancelPicker: FolderPicker = async () => {
  throw new DOMException('The user aborted a request.', 'AbortError');
};
/** Records the mode each picker call asks for. */
const recording = (picker: FolderPicker) => {
  const modes: string[] = [];
  const p: FolderPicker = (o) => (modes.push(o.mode), picker(o));
  return { picker: p, modes };
};
const contents = async (picker: FolderPicker) =>
  Object.fromEntries(await Promise.all((await readFolderTree(picker))!.files.map(async (t) => [t.path, text(await blobBytes(t.file))] as const)));
/** A webkitdirectory input that reports these files (path = webkitRelativePath) when clicked. */
const inputReturns = (files: [path: string, body: string][]) => {
  let input: HTMLInputElement | undefined;
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    input = this;
    const list = files.map(([path, body]) => {
      const f = new File([body], path.split('/').pop()!);
      Object.defineProperty(f, 'webkitRelativePath', { value: path });
      return f;
    });
    Object.defineProperty(this, 'files', { value: list });
    this.dispatchEvent(new Event('change'));
  });
  return () => input;
};
const inputCancels = () =>
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    this.dispatchEvent(new Event('cancel'));
  });

describe('writeToFolder', () => {
  it('writes every file, never over one already there', async () => {
    const f = recording(simulatedFolder([{ path: 'beat.mid', data: bytes('old') }]));
    const r = await writeToFolder([{ name: 'Beat.mid', data: 'new' }, { name: 'bass.mid', data: new Uint8Array([65]) }], f.picker);
    expect(r).toEqual({ folder: 'Simulated folder', written: ['Beat (2).mid', 'bass.mid'], renamed: 1 });
    expect(await contents(f.picker)).toEqual({ 'beat.mid': 'old', 'Beat (2).mid': 'new', 'bass.mid': 'A' });
    expect(f.modes).toEqual(['readwrite', 'read']);
  });
  it('returns null when the user cancels, and throws where folders cannot be written', async () => {
    expect(await writeToFolder([{ name: 'a', data: '' }], cancelPicker)).toBeNull();
    await expect(writeToFolder([{ name: 'a', data: '' }], undefined)).rejects.toThrow(/cannot write into a folder/);
  });
});

describe('readFolder', () => {
  afterEach(() => vi.restoreAllMocks());

  it('without File System Access: a webkitdirectory input, the folder\'s own files only', async () => {
    const input = inputReturns([['Songs/b.mid', 'B'], ['Songs/old/c.mid', 'C'], ['Songs/a.mid', 'A'], ['Songs/notes.txt', 'x']]);
    const got = await readFolder(/\.mid$/, undefined);
    expect(input()?.webkitdirectory).toBe(true);
    expect(got!.map((f) => f.webkitRelativePath)).toEqual(['Songs/a.mid', 'Songs/b.mid']);
  });

  it('without File System Access, a cancelled input gives null', async () => {
    inputCancels();
    expect(await readFolder(undefined, undefined)).toBeNull();
  });

  it('reads the folder\'s own files, filtered and sorted, without subfolders', async () => {
    const f = recording(
      simulatedFolder([
        { path: 'b.mid', data: bytes('B') },
        { path: 'notes.txt', data: bytes('x') },
        { path: 'old/c.mid', data: bytes('C') },
        { path: 'a.MID', data: bytes('A') },
      ]),
    );
    const got = await readFolder(/\.midi?$/i, f.picker);
    expect(got!.map((x) => x.name)).toEqual(['a.MID', 'b.mid']);
    expect(text(await blobBytes(got![0]!))).toBe('A');
    expect(f.modes).toEqual(['read']);
  });
  it('returns null when the user cancels', async () => {
    expect(await readFolder(undefined, cancelPicker)).toBeNull();
  });
});

describe('readFolderTree', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lists every file under the folder, subfolders included, by path, with its bytes', async () => {
    const f = recording(
      simulatedFolder([
        { path: 'ROLAND/TR-8S/BACKUP/PTN01.PRM', data: new Uint8Array([1, 2, 3]) },
        { path: 'a.syx', data: new Uint8Array([0xf0, 0x7e, 0xf7]) },
        { path: 'ROLAND/TR-8S/BACKUP/KIT/KIT001.PRM', data: new Uint8Array([9]) },
      ]),
    );
    const tree = (await readFolderTree(f.picker))!;
    expect(tree.name).toBe('Simulated folder');
    expect(tree.failed).toEqual([]);
    const got = tree.files;
    expect(got.map((t) => t.path)).toEqual(['ROLAND/TR-8S/BACKUP/KIT/KIT001.PRM', 'ROLAND/TR-8S/BACKUP/PTN01.PRM', 'a.syx']);
    expect(await Promise.all(got.map(async (t) => [...(await blobBytes(t.file))]))).toEqual([[9], [1, 2, 3], [0xf0, 0x7e, 0xf7]]);
    expect(got.map((t) => t.file.name)).toEqual(['KIT001.PRM', 'PTN01.PRM', 'a.syx']);
    expect(f.modes).toEqual(['read']);
  });
  it('gives an empty tree for an empty folder, and null when the user cancels', async () => {
    expect(await readFolderTree(simulatedFolder([]))).toEqual({ name: 'Simulated folder', files: [], failed: [] });
    expect(await readFolderTree(cancelPicker)).toBeNull();
  });
  it('puts an unreadable file in failed with its error name and still reads the others', async () => {
    const picker = simulatedFolder(
      [
        { path: 'ROLAND/b.bin', data: bytes('B') },
        { path: 'ROLAND/x.bin', data: bytes('X') },
        { path: 'a.syx', data: bytes('A') },
      ],
      { unreadable: { 'ROLAND/x.bin': 'NotReadableError', 'z.bin': 'NotFoundError' } },
    );
    const tree = (await readFolderTree(picker))!;
    expect(tree.files.map((t) => t.path)).toEqual(['ROLAND/b.bin', 'a.syx']);
    expect(text(await blobBytes(tree.files[0]!.file))).toBe('B');
    expect(tree.failed).toEqual([
      { path: 'ROLAND/x.bin', error: 'NotReadableError' },
      { path: 'z.bin', error: 'NotFoundError' },
    ]);
  });
  it('puts a subfolder whose listing fails in failed, with a trailing slash, and reads the rest', async () => {
    const picker = simulatedFolder(
      [
        { path: 'LOCKED/in.bin', data: bytes('I') },
        { path: 'OPEN/ok.bin', data: bytes('O') },
      ],
      { unreadable: { 'LOCKED/': 'NotAllowedError' } },
    );
    expect(await contents(picker)).toEqual({ 'OPEN/ok.bin': 'O' });
    expect((await readFolderTree(picker))!.failed).toEqual([{ path: 'LOCKED/', error: 'NotAllowedError' }]);
  });
  it('rejects when the picked folder itself cannot be listed, and names a nameless error Error', async () => {
    const unlistable: FolderPicker = async () => ({
      kind: 'directory',
      name: 'Card',
      values: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new DOMException('gone', 'NotFoundError')) }) }),
      getFileHandle: () => Promise.reject(new Error('unused')),
      getDirectoryHandle: () => Promise.reject(new Error('unused')),
    });
    await expect(readFolderTree(unlistable)).rejects.toThrow('gone');
    const nameless: FolderPicker = async () => ({
      kind: 'directory',
      name: 'Card',
      async *values() {
        yield { kind: 'file' as const, name: 'a.bin', getFile: () => Promise.reject({ message: 'no name' }), createWritable: () => Promise.reject(new Error('unused')) };
      },
      getFileHandle: () => Promise.reject(new Error('unused')),
      getDirectoryHandle: () => Promise.reject(new Error('unused')),
    });
    expect(await readFolderTree(nameless)).toEqual({ name: 'Card', files: [], failed: [{ path: 'a.bin', error: 'Error' }] });
  });
  it('without File System Access: a webkitdirectory input, the folder\'s name apart from the paths, failed empty', async () => {
    const input = inputReturns([['Card/ROLAND/x.prm', 'X'], ['Card/a.syx', 'A']]);
    const tree = (await readFolderTree(undefined))!;
    expect(input()?.webkitdirectory).toBe(true);
    expect(tree.name).toBe('Card');
    expect(tree.failed).toEqual([]);
    expect(tree.files.map((t) => t.path)).toEqual(['ROLAND/x.prm', 'a.syx']);
    expect(text(await blobBytes(tree.files[0]!.file))).toBe('X');
  });
  it('without File System Access, a cancelled input gives null', async () => {
    inputCancels();
    expect(await readFolderTree(undefined)).toBeNull();
  });
  it('without File System Access, an empty folder is refused: the input has no path to take its name from', async () => {
    inputReturns([]);
    await expect(readFolderTree(undefined)).rejects.toMatchObject({ name: 'EmptyFolderError' });
  });
  it('sorts paths by code point, the same in every locale: capitals before lower case, U+FF01 before U+1F600', async () => {
    const paths = ['a.syx', 'B.syx', '_x.syx', '\u{1F600}.syx', '\uFF01.syx', 'a/b.syx', 'a.b'];
    const want = ['B.syx', '_x.syx', 'a.b', 'a.syx', 'a/b.syx', '\uFF01.syx', '\u{1F600}.syx'];
    const files = paths.map((path) => ({ path, data: bytes('x') }));
    expect((await readFolderTree(simulatedFolder(files)))!.files.map((t) => t.path)).toEqual(want);
    expect((await readDroppedTree(simulatedDrop(files)))!.files.map((t) => t.path)).toEqual(want);
    inputReturns(paths.map((p) => ['Card/' + p, 'x']));
    expect((await readFolderTree(undefined))!.files.map((t) => t.path)).toEqual(want);
  });
  it('byCodePoint: equal strings, a prefix first, a surrogate pair as one code point', () => {
    expect(byCodePoint('ab', 'ab')).toBe(0);
    expect(byCodePoint('ab', 'abc')).toBeLessThan(0);
    expect(byCodePoint('\u{1F600}', '\uFF01')).toBeGreaterThan(0);
    expect(byCodePoint('\u{1F600}a', '\u{1F600}b')).toBeLessThan(0);
    expect(byCodePoint('\u{1F601}', '\u{1F600}')).toBeGreaterThan(0);
  });
});

describe('readDroppedTree', () => {
  /** A DataTransfer whose items are these, each answering webkitGetAsEntry with the given entry. */
  const dropOf = (...entries: (object | null)[]) => ({ items: Object.assign(entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => e })), { length: entries.length }) }) as unknown as DataTransfer;

  it('reads a nested dropped folder: its name, paths relative to it, bytes, sorted', async () => {
    const tree = (await readDroppedTree(
      simulatedDrop([
        { path: 'ROLAND/TR-8S/BACKUP/PTN01.PRM', data: new Uint8Array([1, 2, 3]) },
        { path: 'a.syx', data: new Uint8Array([0xf0, 0x7e, 0xf7]) },
        { path: 'ROLAND/TR-8S/BACKUP/KIT/KIT001.PRM', data: new Uint8Array([9]) },
      ]),
    ))!;
    expect(tree.name).toBe('Simulated folder');
    expect(tree.failed).toEqual([]);
    expect(tree.files.map((t) => t.path)).toEqual(['ROLAND/TR-8S/BACKUP/KIT/KIT001.PRM', 'ROLAND/TR-8S/BACKUP/PTN01.PRM', 'a.syx']);
    expect(await Promise.all(tree.files.map(async (t) => [...(await blobBytes(t.file))]))).toEqual([[9], [1, 2, 3], [0xf0, 0x7e, 0xf7]]);
  });
  it('reads all 150 files of one directory, past the 100 a single readEntries call gives', async () => {
    const files = Array.from({ length: 150 }, (_, i) => ({ path: `PTN/P${String(i).padStart(3, '0')}.PRM`, data: new Uint8Array([i]) }));
    const tree = (await readDroppedTree(simulatedDrop(files)))!;
    expect(tree.files.length).toBe(150);
    expect(tree.files[0]!.path).toBe('PTN/P000.PRM');
    expect(tree.files[149]!.path).toBe('PTN/P149.PRM');
    expect([...(await blobBytes(tree.files[149]!.file))]).toEqual([149]);
  });
  it('puts an unreadable file and an unlistable subfolder in failed, reading the rest', async () => {
    const tree = (await readDroppedTree(
      simulatedDrop(
        [
          { path: 'ROLAND/b.bin', data: bytes('B') },
          { path: 'ROLAND/x.bin', data: bytes('X') },
          { path: 'LOCKED/in.bin', data: bytes('I') },
        ],
        { unreadable: { 'ROLAND/x.bin': 'NotReadableError', 'LOCKED/': 'NotAllowedError' } },
      ),
    ))!;
    expect(tree.files.map((t) => t.path)).toEqual(['ROLAND/b.bin']);
    expect(text(await blobBytes(tree.files[0]!.file))).toBe('B');
    expect(tree.failed).toEqual([
      { path: 'LOCKED/', error: 'NotAllowedError' },
      { path: 'ROLAND/x.bin', error: 'NotReadableError' },
    ]);
  });
  it('gives null unless exactly one folder was dropped', async () => {
    const folder = { isFile: false, isDirectory: true, name: 'Card' };
    const file = { isFile: true, isDirectory: false, name: 'a.syx' };
    expect(await readDroppedTree(dropOf())).toBeNull();
    expect(await readDroppedTree(dropOf(folder, folder))).toBeNull();
    expect(await readDroppedTree(dropOf(file))).toBeNull();
    expect(await readDroppedTree(dropOf(null))).toBeNull();
    expect(await readDroppedTree({ items: Object.assign([{ kind: 'file' }], { length: 1 }) } as unknown as DataTransfer)).toBeNull();
  });
});
