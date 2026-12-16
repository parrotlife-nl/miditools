/**
 * Card and drive folders at Keep level: the backup of a small synthetic tree through core's simulated folder, what the
 * .mtlib reader refuses, compare file by file, and the layout check. Expected values by hand.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { openZip, readFolderTree, simulatedFolder, SIMULATED_FOLDER_NAME, StorageFullError, validateFile, zipBlob, zipFiles, ZipPathError, type FileStorageRecipe, type TreeFile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { folderRunSummary, layoutText, progressAnnouncer } from '../src/card-view';
import { archiveRoom, backUpFolder, CASE_CLASH_REASON, ChangedFileError, folderMaxBytes, READ_POOL, filesText, folderLimitText, makeFolderBackup, saveFailureText, skippedPath, STOPPED_REASON, tooBigText } from '../src/folder-backup';
import { byFolder, compareFolders, fileChangeCounts, fileCountsText } from '../src/folder-compare';
import { checkLayout, normalise } from '../src/layout';
import { loadBackup, saveBackup } from '../src/library';
import { readMtlib, writeMtlib, type BackupManifest, type ManifestFile } from '../src/mtlib';

/** Tests that read hundreds of MiB or tens of thousands of entries take 5–10 s alone and past vitest's 30 s default while
 * several verifies share the machine; two minutes fits their work. */
const LOADED = 120_000;

/** SHA-256("abc"), FIPS 180-2 appendix B.1; SHA-256 of nothing, FIPS 180-4 examples. */
const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const SHA_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const DEVICE = { profile: 'testcard', manufacturer: 'Acme', model: 'Cardbox' };
const text = (s: string) => new TextEncoder().encode(s);
const asWritten = (m: BackupManifest) => JSON.parse(JSON.stringify(m)) as unknown;

const tree = (entries: Record<string, string>): TreeFile[] => Object.entries(entries).map(([path, s]) => ({ path, file: new File([text(s)], path.split('/').pop()!) }));

/** A file whose bytes the browser refuses, as a card pulled out mid-read does. */
const unreadable = (path: string, name = 'NotReadableError'): TreeFile => ({
  path,
  file: Object.assign(new File([text('xx')], path.split('/').pop()!), {
    stream: () =>
      new ReadableStream<Uint8Array>({
        start: (c) => c.error(new DOMException('gone', name)),
      }),
  }),
});
const bytesOf = async (b: Blob | undefined) => Array.from(new Uint8Array(await b!.arrayBuffer()));

describe('folder backup', () => {
  test('a picked tree: its name, every file with size and SHA-256 at raw/files/<path>; the manifest passes mtlib.schema.json and reads back', async () => {
    const picker = simulatedFolder([
      { path: 'ROLAND/TR-8S/BACKUP/A.PRM', data: text('abc') },
      { path: 'ROLAND/TR-8S/BACKUP/EMPTY.PRM', data: new Uint8Array(0) },
      { path: 'README.TXT', data: text('abc') },
    ]);
    const picked = await readFolderTree(picker);
    expect(picked!.name).toBe(SIMULATED_FOLDER_NAME);
    expect(picked!.files.map((f) => f.path)).toEqual(['README.TXT', 'ROLAND/TR-8S/BACKUP/A.PRM', 'ROLAND/TR-8S/BACKUP/EMPTY.PRM']);
    const r = await backUpFolder(picked!.files, { failed: picked!.failed });
    expect([r.end, r.failed, r.skipped]).toEqual(['finished', [], []]);
    const b = makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: picked!.name, result: r });
    expect(b.manifest.files).toEqual([
      { path: 'README.TXT', size: 3, sha256: SHA_ABC, file: 'raw/files/README.TXT' },
      { path: 'ROLAND/TR-8S/BACKUP/A.PRM', size: 3, sha256: SHA_ABC, file: 'raw/files/ROLAND/TR-8S/BACKUP/A.PRM' },
      { path: 'ROLAND/TR-8S/BACKUP/EMPTY.PRM', size: 0, sha256: SHA_EMPTY, file: 'raw/files/ROLAND/TR-8S/BACKUP/EMPTY.PRM' },
    ]);
    expect(b.manifest).toMatchObject({ route: 'files', items: [], folder: 'Simulated folder' });
    expect('failedFiles' in b.manifest).toBe(false);
    validateFile(asWritten(b.manifest), 'mtlib.schema.json', ['device-backup'], 'This backup');
    const back = await readMtlib(new Uint8Array(await (await writeMtlib(b)).arrayBuffer()));
    expect(back.manifest).toEqual(b.manifest);
    expect(await bytesOf(back.cards.get('raw/files/ROLAND/TR-8S/BACKUP/A.PRM')?.data)).toEqual([0x61, 0x62, 0x63]);
    expect(back.cards.get('raw/files/ROLAND/TR-8S/BACKUP/EMPTY.PRM')!.data.size).toBe(0);
  });

  test('a picked folder with an unreadable file and an unlistable subfolder is backed up; both go to failedFiles with why', async () => {
    const files = [{ path: 'A.PRM', data: text('abc') }, { path: 'B.PRM', data: text('abc') }, { path: 'LOCKED/C.PRM', data: text('abc') }];
    const picked = await readFolderTree(simulatedFolder(files, { unreadable: { 'B.PRM': 'NotReadableError', 'LOCKED/': 'NotAllowedError' } }));
    expect(picked!.failed).toEqual([
      { path: 'B.PRM', error: 'NotReadableError' },
      { path: 'LOCKED/', error: 'NotAllowedError' },
    ]);
    const r = await backUpFolder(picked!.files, { failed: picked!.failed });
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM']);
    // mtlib.schema.json's failedFile path has no trailing "/": the folder is kept under LOCKED, its reason says it is one.
    expect(r.failed).toEqual([
      { path: 'B.PRM', reason: 'it changed or went away while it was being read' },
      { path: 'LOCKED', reason: 'a folder that could not be listed: the browser was not allowed to read it' },
    ]);
    const b = makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: picked!.name, result: r });
    expect(b.manifest.failedFiles).toEqual(r.failed);
    validateFile(asWritten(b.manifest), 'mtlib.schema.json', ['device-backup'], 'This backup');
    expect((await readMtlib(await writeMtlib(b))).manifest.failedFiles).toEqual(r.failed);
    expect(folderRunSummary(r)).toEqual({
      title: '1 of 3 files backed up',
      lines: ['Saved in the library as a partial backup.', 'Could not be read: B.PRM (it changed or went away while it was being read), LOCKED (a folder that could not be listed: the browser was not allowed to read it).'],
      save: true,
    });
  });

  test('parts that could not be read count against the 19,999-file limit, as files that fail on reading do', async () => {
    const reads: string[] = [];
    const files = Array.from({ length: 19998 }, (_, i) => ({ path: `F${String(i).padStart(5, '0')}.WAV`, file: Object.assign(new File([], 'x'), { stream: () => (reads.push('x'), new Blob([]).stream()) }) }));
    const two = [{ path: 'X.WAV', error: 'NotReadableError' }, { path: 'LOCKED/', error: 'NotReadableError' }];
    expect(folderLimitText(files, two.slice(0, 1))).toBeNull();
    expect(folderLimitText(files, two)).toBe('This folder holds 20000 files; the Librarian keeps card backups of up to 19999 files. Pick a smaller folder, e.g. the device’s backup folder.');
    const r = await backUpFolder(files, { failed: two });
    expect([r.end, reads.length]).toEqual(['too-big', 0]);
  });

  test('an unreadable file goes to failedFiles with why, and the others are kept; the manifest still passes the schema', async () => {
    const r = await backUpFolder([...tree({ 'A.PRM': 'abc' }), unreadable('B.PRM'), unreadable('C.PRM', 'NotAllowedError'), ...tree({ 'D.PRM': 'abc' })]);
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'D.PRM']);
    expect(r.failed).toEqual([
      { path: 'B.PRM', reason: 'it changed or went away while it was being read' },
      { path: 'C.PRM', reason: 'the browser was not allowed to read it' },
    ]);
    const b = makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: r });
    expect(b.manifest.failedFiles).toHaveLength(2);
    validateFile(asWritten(b.manifest), 'mtlib.schema.json', ['device-backup'], 'This backup');
    expect(folderRunSummary(r).title).toBe('2 of 4 files backed up');
  });

  test('one read at a time: Stop ends the run after the file being read; the rest are listed as not read', async () => {
    const stop = new AbortController();
    const r = await backUpFolder(tree({ 'A.PRM': 'a', 'B.PRM': 'b', 'C.PRM': 'c', 'D.PRM': 'd' }), { pool: 1, signal: stop.signal, onProgress: (p) => p.done === 2 && stop.abort() });
    expect(r.end).toBe('stopped');
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'B.PRM']);
    expect(r.failed).toEqual([
      { path: 'C.PRM', reason: STOPPED_REASON },
      { path: 'D.PRM', reason: STOPPED_REASON },
    ]);
    expect(folderRunSummary(r)).toMatchObject({ title: 'Backup stopped halfway', save: true });
  });

  test('two names differing only in case: the second is left out as a case clash; a path with a backslash as an unsafe name; both in skippedFiles', async () => {
    const r = await backUpFolder(tree({ 'KITS/kit1.xml': 'abc', 'KITS/KIT1.XML': 'abd', 'odd\\name.txt': 'x' }));
    expect(r.files.map((f) => f.path)).toEqual(['KITS/kit1.xml']);
    expect(r.failed).toEqual([]);
    expect(r.skipped).toEqual([
      { path: 'KITS/KIT1.XML', reason: 'case-clash', detail: CASE_CLASH_REASON },
      { path: 'odd\\name.txt', reason: 'unsafe-name', detail: 'it has a backslash' },
    ]);
    const b = makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: r });
    expect(b.manifest.skippedFiles).toEqual([
      { path: 'KITS/KIT1.XML', reason: 'case-clash' },
      { path: 'odd\\name.txt', reason: 'unsafe-name' },
    ]);
    expect('failedFiles' in b.manifest).toBe(false);
    validateFile(asWritten(b.manifest), 'mtlib.schema.json', ['device-backup'], 'This backup');
    const back = await readMtlib(await writeMtlib(b));
    expect(back.manifest.skippedFiles).toEqual(b.manifest.skippedFiles);
    // Never extracted: the ZIP holds manifest.json and the one file kept.
    expect([...back.cards.keys()]).toEqual(['raw/files/KITS/kit1.xml']);
    expect((await openZip(await writeMtlib(b), { maxEntries: 10, maxBytes: 1e6 })).entries.map((e) => e.path)).toEqual(['manifest.json', 'raw/files/KITS/kit1.xml']);
    expect(folderRunSummary(r)).toEqual({
      title: '1 file, 3 bytes backed up',
      lines: ['Saved in the library.', `Left out of the backup: KITS/KIT1.XML (${CASE_CLASH_REASON}), odd\\name.txt (it has a backslash).`],
      save: true,
    });
  });

  test('a name with a control character is left out as an unsafe name, and so refused on import', async () => {
    const r = await backUpFolder(tree({ 'A\u0007.PRM': 'abc', 'B.PRM': 'abc' }));
    expect(r.files.map((f) => f.path)).toEqual(['B.PRM']);
    expect(r.skipped).toEqual([{ path: 'A\ufffd.PRM', reason: 'unsafe-name', detail: 'it has a control character' }]);
    await expect(readMtlib(await new Response(await zipFiles([{ name: 'manifest.json', data: JSON.stringify({ app: 'miditools', kind: 'device-backup', schemaVersion: 1, created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'files', note: '', tags: [], items: [], folder: 'CARD', files: [{ path: 'A\u007f.PRM', size: 3, sha256: SHA_ABC, file: 'raw/files/A\u007f.PRM' }] }) }, { name: 'raw/files/A\u007f.PRM', data: text('abc') }])).arrayBuffer().then((b) => new Uint8Array(b)))).rejects.toThrow(
      "This backup's manifest is damaged: file 1 has a path that can't be used (it has a control character).",
    );
  });

  test('a failed part whose name clashes with a file read, or cannot be kept, is left out too', async () => {
    const r = await backUpFolder(tree({ 'A.PRM': 'abc' }), { failed: [{ path: 'a.prm', error: 'NotReadableError' }, { path: 'x\\y/', error: 'NotReadableError' }] });
    expect(r.failed).toEqual([]);
    expect(r.skipped.map(({ path, reason }) => ({ path, reason }))).toEqual([
      { path: 'a.prm', reason: 'case-clash' },
      { path: 'x\\y/', reason: 'unsafe-name' },
    ]);
  });

  test('a left-out path is kept for display only: control characters become U+FFFD, an empty one is U+FFFD, past 1024 characters it is cut', () => {
    expect(skippedPath('a\u0000b\u001fc\u007f')).toBe('a\ufffdb\ufffdc\ufffd');
    expect(skippedPath('')).toBe('\ufffd');
    const long = skippedPath('😀'.repeat(1100));
    expect([...long].length).toBe(1024);
    expect(long.endsWith('😀…')).toBe(true);
    expect(skippedPath('x'.repeat(1024))).toBe('x'.repeat(1024));
  });

  test('progress gives each file finished, the count done and the bytes read so far', async () => {
    const seen: [number, number, string, number, number][] = [];
    await backUpFolder(tree({ 'A.PRM': 'abc', 'B.PRM': 'de' }), { pool: 1, onProgress: (p) => seen.push([p.done, p.total, p.path, p.bytesDone, p.bytesTotal]) });
    expect(seen).toEqual([
      [1, 2, 'A.PRM', 3, 5],
      [2, 2, 'B.PRM', 5, 5],
    ]);
  });

  test('sizes in words', () => {
    // The storage panel's units: 1 KB = 1024 bytes. 2,000 bytes is 1.95 KB; 4,150,000 is 3.96 MiB; 269,484,032 is 257 MiB.
    expect(filesText([{ size: 1500 }, { size: 500 }])).toBe('2 files, 2.0 KB');
    expect(filesText([{ size: 1023 }])).toBe('1 file, 1023 bytes');
    expect(filesText([{ size: 4_150_000 }])).toBe('1 file, 4.0 MB');
    expect(filesText([{ size: 268_435_456 }, { size: 1_048_576 }])).toBe('2 files, 257 MB');
  });
});

describe('several files read at once', () => {
  /**
   * Files whose reads end when the test says: `pending` lists the reads started and not yet ended, by path. `sizes`
   * sets the size the browser gives (by path, default the path's length); the bytes read are the path itself.
   */
  function gated(paths: string[], sizes: Record<string, number> = {}) {
    const pending: string[] = [];
    let most = 0;
    let mostBytes = 0;
    const gates = new Map<string, { ok: () => void; fail: (e: unknown) => void }>();
    const files: TreeFile[] = paths.map((path) => ({
      path,
      file: Object.assign(sized(new File([text(path)], path), sizes[path]), {
        stream: () =>
          new ReadableStream<Uint8Array>({
            start: (c) => {
              pending.push(path);
              most = Math.max(most, pending.length);
              mostBytes = Math.max(mostBytes, pending.reduce((n, p) => n + (sizes[p] ?? p.length), 0));
              const end = () => pending.splice(pending.indexOf(path), 1);
              gates.set(path, { ok: () => (end(), c.enqueue(text(path)), c.close()), fail: (e) => (end(), c.error(e)) });
            },
            // A streamed hash cut off by Stop cancels its read.
            cancel: () => void (pending.includes(path) && pending.splice(pending.indexOf(path), 1)),
          }),
      }),
    }));
    return { files, pending, most: () => most, mostBytes: () => mostBytes, ok: (p: string) => gates.get(p)!.ok(), fail: (p: string, e: unknown) => gates.get(p)!.fail(e) };
  }
  const sized = (f: File, size?: number) => (size === undefined ? f : Object.defineProperty(f, 'size', { value: size }));
  const MiB = 1048576;
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const paths = ['A.PRM', 'B.PRM', 'C.PRM', 'D.PRM', 'E.PRM', 'F.PRM', 'G.PRM'];

  test('never more than the pool in flight; reads ending out of order still give the files in path order; the count only goes up', async () => {
    const g = gated(paths);
    const done: number[] = [];
    // A clock that never moves: progress comes only as files end.
    const run = backUpFolder(g.files, { pool: 3, now: () => 0, onProgress: (p) => done.push(p.done) });
    await settle();
    expect(g.pending).toEqual(['A.PRM', 'B.PRM', 'C.PRM']);
    g.ok('C.PRM');
    await settle();
    expect(g.pending).toEqual(['A.PRM', 'B.PRM', 'D.PRM']);
    g.fail('B.PRM', new DOMException('gone', 'NotReadableError'));
    await settle();
    expect(g.pending).toEqual(['A.PRM', 'D.PRM', 'E.PRM']);
    for (const p of ['E.PRM', 'D.PRM', 'A.PRM']) g.ok(p);
    await settle();
    expect(g.pending).toEqual(['F.PRM', 'G.PRM']);
    g.ok('G.PRM');
    g.ok('F.PRM');
    const r = await run;
    expect(g.most()).toBe(3);
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'C.PRM', 'D.PRM', 'E.PRM', 'F.PRM', 'G.PRM']);
    expect(r.failed).toEqual([{ path: 'B.PRM', reason: 'it changed or went away while it was being read' }]);
    expect(done).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test('an error in onProgress never ends the backup: every file is still read and kept', async () => {
    const r = await backUpFolder(tree({ 'A.PRM': 'a', 'B.PRM': 'b', 'C.PRM': 'c' }), {
      onProgress: () => {
        throw new Error('the screen went away');
      },
    });
    expect([r.end, r.files.map((f) => f.path), r.failed]).toEqual(['finished', ['A.PRM', 'B.PRM', 'C.PRM'], []]);
  });

  test('a pool that is not a number, or below 1, still reads every file', async () => {
    for (const pool of [NaN, 0, -3, 2.5]) {
      const r = await backUpFolder(tree({ 'A.PRM': 'a', 'B.PRM': 'b' }), { pool });
      expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'B.PRM']);
    }
  });

  test('three files of 40 MiB: never two in flight (80 MiB is over the 64 MiB cap); one at a time, in path order', async () => {
    const g = gated(['A.WAV', 'B.WAV', 'C.WAV'], { 'A.WAV': 40 * MiB, 'B.WAV': 40 * MiB, 'C.WAV': 40 * MiB });
    const run = backUpFolder(g.files);
    for (const p of ['A.WAV', 'B.WAV', 'C.WAV']) {
      await settle();
      expect(g.pending).toEqual([p]);
      g.ok(p);
    }
    const r = await run;
    expect([g.most(), g.mostBytes()]).toEqual([1, 40 * MiB]);
    expect(r.files.map((f) => f.path)).toEqual(['A.WAV', 'B.WAV', 'C.WAV']);
  });

  test('a file over 64 MiB is streamed, holding only a chunk, so it goes beside the others; one of 64 MiB is held whole and counts', async () => {
    // C (100 MiB) streams through the JS SHA-256 and counts as nothing: all five start at once.
    const sizes = { 'A.PRM': MiB, 'B.PRM': MiB, 'C.WAV': 100 * MiB, 'D.PRM': MiB, 'E.PRM': MiB };
    const g = gated(Object.keys(sizes), sizes);
    const run = backUpFolder(g.files);
    await settle();
    expect(g.pending).toEqual(['A.PRM', 'B.PRM', 'C.WAV', 'D.PRM', 'E.PRM']);
    for (const p of ['E.PRM', 'C.WAV', 'D.PRM', 'B.PRM', 'A.PRM']) g.ok(p);
    const r = await run;
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'B.PRM', 'C.WAV', 'D.PRM', 'E.PRM']);
    // Exactly 64 MiB is hashed natively, held twice: with 1 MiB in flight it waits, then goes alone.
    const at = { 'A.PRM': MiB, 'B.WAV': 64 * MiB, 'C.PRM': MiB };
    const h = gated(Object.keys(at), at);
    const run2 = backUpFolder(h.files);
    await settle();
    expect(h.pending).toEqual(['A.PRM']);
    h.ok('A.PRM');
    await settle();
    expect(h.pending).toEqual(['B.WAV']);
    h.ok('B.WAV');
    await settle();
    expect(h.pending).toEqual(['C.PRM']);
    h.ok('C.PRM');
    await run2;
  });

  test('Stop cuts a file over 64 MiB being streamed: listed as stopped; a small one in flight finishes and is kept', async () => {
    const sizes = { 'A.PRM': MiB, 'B.WAV': 100 * MiB, 'C.PRM': MiB };
    const g = gated(Object.keys(sizes), sizes);
    const stop = new AbortController();
    const run = backUpFolder(g.files, { pool: 2, signal: stop.signal });
    await settle();
    expect(g.pending).toEqual(['A.PRM', 'B.WAV']);
    stop.abort();
    await settle();
    expect(g.pending).toEqual(['A.PRM']);
    g.ok('A.PRM');
    const r = await run;
    expect(r.end).toBe('stopped');
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM']);
    expect(r.failed).toEqual([
      { path: 'B.WAV', reason: STOPPED_REASON },
      { path: 'C.PRM', reason: STOPPED_REASON },
    ]);
  });

  test('many small files: the count limit of 16 holds; their bytes stay far under the cap', async () => {
    const paths = Array.from({ length: 40 }, (_, i) => `S${String(i).padStart(2, '0')}.PRM`);
    const g = gated(paths, Object.fromEntries(paths.map((p) => [p, 1000])));
    let finished = false;
    const run = backUpFolder(g.files).finally(() => (finished = true));
    while (!finished) {
      await settle();
      expect(g.pending.length).toBeLessThanOrEqual(16);
      for (const p of [...g.pending]) g.ok(p);
    }
    const r = await run;
    expect([g.most(), g.mostBytes()]).toEqual([16, 16000]);
    expect(r.files).toHaveLength(40);
  });

  test('a file hashed natively counts twice its size (its chunks and one copy of them all): 30 MiB and 2 MiB make exactly 64 MiB, a second 30 MiB waits', async () => {
    const sizes = { 'A.WAV': 30 * MiB, 'B.WAV': 2 * MiB, 'C.WAV': 30 * MiB };
    const g = gated(Object.keys(sizes), sizes);
    const run = backUpFolder(g.files);
    await settle();
    // A holds 60 MiB, B 4 MiB: 64 MiB, which still fits; C's 60 MiB more does not.
    expect(g.pending).toEqual(['A.WAV', 'B.WAV']);
    g.ok('B.WAV');
    await settle();
    expect(g.pending).toEqual(['A.WAV']);
    g.ok('A.WAV');
    await settle();
    expect(g.pending).toEqual(['C.WAV']);
    g.ok('C.WAV');
    await run;
    expect(g.most()).toBe(2);
  });

  test('Stop with reads in flight: those finish and are kept, none starts, the rest are not read', async () => {
    const g = gated(paths);
    const stop = new AbortController();
    const run = backUpFolder(g.files, { pool: 3, signal: stop.signal });
    await settle();
    g.ok('A.PRM');
    await settle();
    expect(g.pending).toEqual(['B.PRM', 'C.PRM', 'D.PRM']);
    stop.abort();
    g.ok('D.PRM');
    g.ok('B.PRM');
    await settle();
    expect(g.pending).toEqual(['C.PRM']);
    g.ok('C.PRM');
    const r = await run;
    expect(r.end).toBe('stopped');
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'B.PRM', 'C.PRM', 'D.PRM']);
    expect(r.failed).toEqual(['E.PRM', 'F.PRM', 'G.PRM'].map((path) => ({ path, reason: STOPPED_REASON })));
  });

  test('the default pool reads more than one file at once, and gives the same backup as one at a time', async () => {
    const g = gated(paths);
    const run = backUpFolder(g.files);
    await settle();
    expect(READ_POOL).toBe(16);
    expect(g.pending).toEqual(paths);
    while (g.pending.length) {
      for (const p of [...g.pending].reverse()) g.ok(p);
      await settle();
    }
    await run;
    // A tree with a clash, an unsafe name, an unreadable file and a part not opened, read both ways.
    const mixed = () => [...tree({ 'KITS/kit1.xml': 'a', 'KITS/KIT1.XML': 'b', 'odd\\name.txt': 'c', 'Z.PRM': 'z' }), unreadable('M.PRM')];
    const notOpened = [{ path: 'LOCKED/', error: 'NotAllowedError' }];
    const manifest = async (pool?: number) => makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: await backUpFolder(mixed(), { pool, failed: notOpened }) }).manifest;
    const many = await manifest();
    expect(many).toEqual(await manifest(1));
    expect([many.files!.map((f) => f.path), many.failedFiles, many.skippedFiles]).toEqual([
      ['KITS/kit1.xml', 'Z.PRM'],
      [
        { path: 'M.PRM', reason: 'it changed or went away while it was being read' },
        { path: 'LOCKED', reason: 'a folder that could not be listed: the browser was not allowed to read it' },
      ],
      [
        { path: 'KITS/KIT1.XML', reason: 'case-clash' },
        { path: 'odd\\name.txt', reason: 'unsafe-name' },
      ],
    ]);
  });
});

describe('a card backup on import', () => {
  const good: BackupManifest = { app: 'miditools', kind: 'device-backup', schemaVersion: 1, created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'files', note: '', tags: [], items: [], folder: 'CARD', files: [] };
  const f = (path: string, file = `raw/files/${path}`): ManifestFile => ({ path, size: 3, sha256: SHA_ABC, file });
  const zipWith = async (manifest: unknown, names: string[] = []) =>
    new Uint8Array(await (await zipFiles([{ name: 'manifest.json', data: JSON.stringify(manifest) }, ...names.map((name) => ({ name, data: text('abc') }))])).arrayBuffer());

  test('a good one is read', async () => {
    await expect(readMtlib(await zipWith({ ...good, files: [f('A/B.PRM')] }, ['raw/files/A/B.PRM']))).resolves.toBeTruthy();
  });

  test("a card backup of 1001 files (over core's default 1000 ZIP entries) is read", async () => {
    const paths = Array.from({ length: 1001 }, (_, i) => `S/${String(i).padStart(4, '0')}.WAV`);
    const b = await readMtlib(await zipWith({ ...good, files: paths.map((p) => f(p)) }, paths.map((p) => `raw/files/${p}`)));
    expect(b.manifest.files!.length).toBe(1001);
    // 1001 entries is the point of the test, and every one is unzipped and hashed: about 7 s alone, but past vitest's
    // 30 s default while the whole suite runs in parallel. Two minutes fits that work.
  }, 120_000);

  test.each([
    ['..', 'A/../B.PRM'],
    ['a leading /', '/A.PRM'],
    ['a backslash', 'A\\B.PRM'],
    ['an empty segment', 'A//B.PRM'],
    ['a trailing /', 'A/'],
    ['a . segment', './A.PRM'],
  ])('a path with %s is refused', async (_why, path) => {
    await expect(readMtlib(await zipWith({ ...good, files: [f(path)] }))).rejects.toThrow("This backup's manifest is damaged: /files[0]/path:");
  });

  test('two paths that differ only in case are refused', async () => {
    await expect(readMtlib(await zipWith({ ...good, files: [f('KITS/KIT1.XML'), f('kits/kit1.xml')] }, ['raw/files/KITS/KIT1.XML', 'raw/files/kits/kit1.xml']))).rejects.toThrow(
      "This backup's manifest is damaged: file 2 repeats a path listed before it, ignoring case and Unicode form (kits/kit1.xml).",
    );
  });

  test('two paths that differ only in Unicode form are refused, so compare never drops one of them', async () => {
    const nfc = 'Caf\u00e9.WAV';
    const nfd = 'Cafe\u0301.WAV';
    await expect(readMtlib(await zipWith({ ...good, files: [f(nfc), f(nfd)] }, ['raw/files/' + nfc, 'raw/files/' + nfd]))).rejects.toThrow(
      `This backup's manifest is damaged: file 2 repeats a path listed before it, ignoring case and Unicode form (${nfd}).`,
    );
  });

  test('a file not kept at raw/files/ + its path is refused', async () => {
    await expect(readMtlib(await zipWith({ ...good, files: [f('A.PRM', 'raw/files/B.PRM')] }, ['raw/files/B.PRM']))).rejects.toThrow(
      "This backup's manifest is damaged: file 1 is not kept at raw/files/A.PRM.",
    );
  });

  test('a file missing from the ZIP, or whose size or hash differs, is refused', async () => {
    await expect(readMtlib(await zipWith({ ...good, files: [f('A.PRM')] }))).rejects.toThrow('This backup is missing raw/files/A.PRM.');
    await expect(readMtlib(await zipWith({ ...good, files: [{ ...f('A.PRM'), size: 4 }] }, ['raw/files/A.PRM']))).rejects.toThrow(
      'raw/files/A.PRM in this backup is not the file its manifest describes: its size or fingerprint differs.',
    );
    await expect(readMtlib(await zipWith({ ...good, files: [{ ...f('A.PRM'), sha256: SHA_EMPTY }] }, ['raw/files/A.PRM']))).rejects.toThrow('its size or fingerprint differs');
  });

  test('skippedFiles on a card backup are read; on a MIDI backup they are refused, also without files or folder', async () => {
    const skippedFiles = [{ path: 'odd\\name.txt', reason: 'unsafe-name' }, { path: 'KITS/KIT1.XML', reason: 'case-clash' }];
    expect((await readMtlib(await zipWith({ ...good, skippedFiles }))).manifest.skippedFiles).toEqual(skippedFiles);
    const { files: _f, folder: _d, ...midi } = good;
    await expect(readMtlib(await zipWith({ ...midi, route: 'sysex', skippedFiles }))).rejects.toThrow("This backup's manifest is damaged: files of a card in a backup that is not of a card.");
    await expect(readMtlib(await zipWith({ ...good, skippedFiles: [{ path: 'A', reason: 'other' }] }))).rejects.toThrow("This backup's manifest is damaged: /skippedFiles[0]/reason:");
  });

  test('a path read and also listed as not read, ignoring case, is refused; a left-out name matching a kept one is not', async () => {
    const why = 'it changed or went away while it was being read';
    await expect(readMtlib(await zipWith({ ...good, files: [f('KITS/KIT1.XML')], failedFiles: [{ path: 'kits/kit1.xml', reason: why }] }, ['raw/files/KITS/KIT1.XML']))).rejects.toThrow(
      "This backup's manifest is damaged: file not read 1 repeats a path listed before it, ignoring case and Unicode form (kits/kit1.xml).",
    );
    await expect(readMtlib(await zipWith({ ...good, failedFiles: [{ path: 'A.PRM', reason: why }, { path: 'a.prm', reason: why }] }))).rejects.toThrow(
      "This backup's manifest is damaged: file not read 2 repeats a path listed before it, ignoring case and Unicode form (a.prm).",
    );
    const clash = { ...good, files: [f('KITS/kit1.xml')], skippedFiles: [{ path: 'KITS/KIT1.XML', reason: 'case-clash' }] };
    await expect(readMtlib(await zipWith(clash, ['raw/files/KITS/kit1.xml']))).resolves.toBeTruthy();
  });

  test('card files on a MIDI backup, or slots or no file list on a card backup, are refused', async () => {
    await expect(readMtlib(await zipWith({ ...good, route: 'sysex' }))).rejects.toThrow("This backup's manifest is damaged: files of a card in a backup that is not of a card.");
    const { files: _, ...noFiles } = good;
    await expect(readMtlib(await zipWith(noFiles))).rejects.toThrow("This backup's manifest is damaged: a card backup without its list of files.");
    const item = { type: 'pattern', slot: 0, name: null, size: 3, sha256: SHA_ABC, file: 'raw/pattern-0.syx' };
    await expect(readMtlib(await zipWith({ ...good, items: [item] }, ['raw/pattern-0.syx']))).rejects.toThrow("This backup's manifest is damaged: a card backup with slots.");
  });
});

describe('a card backup in the library', () => {
  beforeEach(() => installFakeIndexedDB());

  test('its files are saved and read back byte for byte', async () => {
    const r = await backUpFolder(tree({ 'SONGS/SONG001.XML': 'abc' }));
    const id = await saveBackup(makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: r }));
    const l = await loadBackup(id);
    if (!('backup' in l)) throw new Error('not loaded');
    expect(await bytesOf(l.backup.cards.get('raw/files/SONGS/SONG001.XML')?.data)).toEqual([0x61, 0x62, 0x63]);
  });
});

describe('compare two card backups', () => {
  const file = (path: string, sha256: string, size = 3): ManifestFile => ({ path, size, sha256, file: `raw/files/${path}` });
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);

  test('a folder one backup could not list: every file under it is not read there, not removed or added', () => {
    const locked = { path: 'LOCKED', reason: 'a folder that could not be listed: the browser was not allowed to read it' };
    const older = { files: [file('LOCKED/A.PRM', A), file('LOCKED/SUB/B.PRM', A), file('LOCKEDX.PRM', A)] };
    const newer = { files: [file('LOCKEDX.PRM', A)], failedFiles: [locked] };
    const rows = compareFolders(older, newer);
    expect(rows).toEqual([
      { path: 'LOCKED/A.PRM', change: 'not-read', missingIn: 'newer', sizeBefore: 3 },
      { path: 'LOCKED/SUB/B.PRM', change: 'not-read', missingIn: 'newer', sizeBefore: 3 },
      { path: 'LOCKEDX.PRM', change: 'same', sizeBefore: 3, sizeAfter: 3 },
    ]);
    // The other way round: files that appear under it are not read in the older one.
    expect(compareFolders(newer, older).filter((r) => r.change === 'not-read').map((r) => [r.path, r.missingIn])).toEqual([
      ['LOCKED/A.PRM', 'older'],
      ['LOCKED/SUB/B.PRM', 'older'],
    ]);
  });

  test('a file under a folder one backup could not list, that the other could not read, is one row: not read in both', () => {
    const roland = { path: 'ROLAND', reason: 'a folder that could not be listed: the browser was not allowed to read it' };
    const a = { path: 'ROLAND/A.PRM', reason: 'it changed or went away while it was being read' };
    const both = [{ path: 'ROLAND/A.PRM', change: 'not-read', missingIn: 'both' }];
    expect(compareFolders({ files: [], failedFiles: [roland] }, { files: [], failedFiles: [a] })).toEqual(both);
    expect(compareFolders({ files: [], failedFiles: [a] }, { files: [], failedFiles: [roland] })).toEqual(both);
  });

  test('a file one backup could not read and the other lacks is listed as not read in that one, either way round', () => {
    const b = { path: 'B.PRM', reason: 'it changed or went away while it was being read' };
    const withB = { files: [file('A.PRM', A)], failedFiles: [b] };
    const withoutB = { files: [file('A.PRM', A)] };
    expect(compareFolders(withoutB, withB)).toEqual([
      { path: 'A.PRM', change: 'same', sizeBefore: 3, sizeAfter: 3 },
      { path: 'B.PRM', change: 'not-read', missingIn: 'newer' },
    ]);
    expect(compareFolders(withB, withoutB)).toEqual([
      { path: 'A.PRM', change: 'same', sizeBefore: 3, sizeAfter: 3 },
      { path: 'B.PRM', change: 'not-read', missingIn: 'older' },
    ]);
    // A folder that could not be listed, with nothing under it in the other backup, is a row of its own.
    const locked = { path: 'LOCKED', reason: 'a folder that could not be listed: it changed or went away while it was being read' };
    expect(compareFolders(withoutB, { files: [file('A.PRM', A)], failedFiles: [locked] })).toContainEqual({ path: 'LOCKED', change: 'not-read', missingIn: 'newer' });
  });

  test('two left-out entries shown with the same path (cut at 1024 characters) stay two rows', () => {
    const cut = 'x'.repeat(1023) + '…';
    const older = { files: [], skippedFiles: [{ path: cut, reason: 'unsafe-name' as const }, { path: cut, reason: 'unsafe-name' as const }] };
    const rows = compareFolders(older, { files: [], skippedFiles: [{ path: cut, reason: 'unsafe-name' as const }] });
    expect(rows).toEqual([
      { path: cut, change: 'left-out', missingIn: 'both' },
      { path: cut, change: 'left-out', missingIn: 'older' },
    ]);
    expect(compareFolders({ files: [] }, older)).toHaveLength(2);
  });

  test('files left out are listed as left out of one backup or both, beside the file kept under the clashing name', () => {
    const older = { files: [file('KITS/kit1.xml', A)], skippedFiles: [{ path: 'KITS/KIT1.XML', reason: 'case-clash' as const }, { path: 'odd\\name.txt', reason: 'unsafe-name' as const }] };
    const newer = { files: [file('KITS/kit1.xml', A)], skippedFiles: [{ path: 'odd\\name.txt', reason: 'unsafe-name' as const }, { path: 'bad\\new.txt', reason: 'unsafe-name' as const }] };
    const rows = compareFolders(older, newer);
    expect(rows).toEqual([
      { path: 'bad\\new.txt', change: 'left-out', missingIn: 'newer' },
      { path: 'KITS/kit1.xml', change: 'same', sizeBefore: 3, sizeAfter: 3 },
      { path: 'KITS/KIT1.XML', change: 'left-out', missingIn: 'older' },
      { path: 'odd\\name.txt', change: 'left-out', missingIn: 'both' },
    ]);
    expect(fileCountsText(rows)).toBe('0 changed, 0 added, 0 removed, 0 not read in one, 3 left out, 1 the same');
  });

  test('changed, added, removed, the same and not read, matched by path ignoring case; grouped by folder', () => {
    const older = { files: [file('BACKUP/PTN01.PRM', A), file('BACKUP/PTN02.PRM', A), file('BACKUP/KIT01.PRM', A), file('BACKUP/OLD.PRM', A), file('README.TXT', A), file('SYS.PRM', A)] };
    const newer = {
      files: [file('BACKUP/PTN01.PRM', A), file('BACKUP/PTN02.PRM', B), file('backup/kit01.prm', A), file('BACKUP/NEW.PRM', B), file('README.TXT', A, 4)],
      failedFiles: [{ path: 'SYS.PRM', reason: 'it changed or went away while it was being read' }],
    };
    const rows = compareFolders(older, newer);
    // In the page's sort order, where case comes last: kit01 before NEW.
    expect(rows.map((r) => [r.path, r.change])).toEqual([
      ['backup/kit01.prm', 'same'],
      ['BACKUP/NEW.PRM', 'added'],
      ['BACKUP/OLD.PRM', 'removed'],
      ['BACKUP/PTN01.PRM', 'same'],
      ['BACKUP/PTN02.PRM', 'changed'],
      ['README.TXT', 'changed'],
      ['SYS.PRM', 'not-read'],
    ]);
    expect(fileChangeCounts(rows)).toEqual({ same: 2, changed: 2, added: 1, removed: 1, 'not-read': 1, 'left-out': 0 });
    expect(byFolder(rows.filter((r) => r.change !== 'same')).map(([f, l]) => [f, l.map((r) => r.path)])).toEqual([
      ['', ['README.TXT', 'SYS.PRM']],
      ['BACKUP', ['BACKUP/NEW.PRM', 'BACKUP/OLD.PRM', 'BACKUP/PTN02.PRM']],
    ]);
  });
});

describe('layout check', () => {
  // A stripped-down card device: two folders, one with a slot pattern.
  const recipes: FileStorageRecipe[] = [
    { folder: 'SYNTHS', file: 'SYNT{slot:3}*.XML' },
    { folder: 'KITS', file: 'KIT{slot:3}*.XML' },
  ];
  const deep: FileStorageRecipe[] = [{ folder: 'ROLAND/DEVICE/BACKUP', file: 'PTN{slot+1:2}.PRM' }];

  test('no recipes: the layout is not known, nothing is checked', () => {
    expect(checkLayout(['A.PRM'], 'CARD', [])).toEqual({ kind: 'unknown' });
    expect(layoutText({ kind: 'unknown' }, 'TR-8S', 'CARD').title).toBe('Folder layout not known yet for this device');
  });

  test('the card root: the folders found, and the ones not there', () => {
    expect(checkLayout(['synths/SYNT001.XML', 'SONGS/SONG001.XML'], 'CARD', recipes)).toEqual({ kind: 'found', found: ['SYNTHS'], missing: ['KITS'] });
    expect(checkLayout(['SYNTHS/SYNT001.XML', 'KITS/KIT000.XML'], 'CARD', recipes)).toEqual({ kind: 'found', found: ['SYNTHS', 'KITS'], missing: [] });
  });

  test('picked one level up, everything inside one folder: paths start at the card root', () => {
    const c = checkLayout(['Deluge card/SYNTHS/SYNT001.XML', 'Deluge card/KITS/KIT000.XML'], 'Backups', recipes);
    expect(c).toEqual({ kind: 'above', prefix: 'Deluge card/', found: ['SYNTHS', 'KITS'], missing: [] });
    const files = tree({ 'Deluge card/SYNTHS/SYNT001.XML': 'a' });
    expect(normalise(files, c).map((f) => f.path)).toEqual(['SYNTHS/SYNT001.XML']);
  });

  test('device folders in two places, or beside other files: kept as picked', () => {
    expect(checkLayout(['old/SYNTHS/SYNT001.XML', 'new/SYNTHS/SYNT001.XML'], 'Backups', recipes)).toEqual({ kind: 'elsewhere', places: ['old/', 'new/'], expected: ['SYNTHS', 'KITS'] });
    expect(checkLayout(['card/SYNTHS/SYNT001.XML', 'notes.txt'], 'Backups', recipes)).toMatchObject({ kind: 'elsewhere', places: ['card/'] });
  });

  test('picked a device folder itself: its files are put back under it, as on the card', () => {
    const c = checkLayout(['SYNT001.XML', 'SYNT002A.XML'], 'SYNTHS', recipes);
    expect(c).toEqual({ kind: 'below', prefix: 'SYNTHS/', expected: ['SYNTHS', 'KITS'] });
    expect(normalise(tree({ 'SYNT001.XML': 'a' }), c).map((f) => f.path)).toEqual(['SYNTHS/SYNT001.XML']);
    // The BACKUP folder of a deep layout, and the folder above it.
    expect(checkLayout(['PTN01.PRM'], 'backup', deep)).toEqual({ kind: 'below', prefix: 'ROLAND/DEVICE/BACKUP/', expected: ['ROLAND/DEVICE/BACKUP'] });
    expect(checkLayout(['BACKUP/PTN01.PRM'], 'DEVICE', deep)).toEqual({ kind: 'below', prefix: 'ROLAND/DEVICE/', expected: ['ROLAND/DEVICE/BACKUP'] });
    expect(layoutText({ kind: 'below', prefix: 'SYNTHS/', expected: ['SYNTHS', 'KITS'] }, 'Deluge', 'SYNTHS').title).toBe('You picked the SYNTHS folder, not the whole card');
  });

  test('a folder on the way to a device folder without the rest of the way, another folder, an empty one: missing', () => {
    expect(checkLayout(['x.txt'], 'DEVICE', deep)).toEqual({ kind: 'missing', expected: ['ROLAND/DEVICE/BACKUP'], empty: false });
    expect(checkLayout([], 'SYNTHS', recipes)).toEqual({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: true });
    expect(checkLayout(['DCIM/IMG_0001.JPG'], 'NO NAME', recipes)).toEqual({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: false });
    expect(checkLayout([], 'NO NAME', recipes)).toEqual({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: true });
    expect(layoutText({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: false }, 'Deluge', 'NO NAME')).toMatchObject({ title: 'This doesn’t look like the Deluge’s card', button: 'Back up anyway' });
  });

  test('picked a device folder whose files match no numbered recipe (named factory presets): still that folder', () => {
    expect(checkLayout(['000 Rich Saw Bass.XML', 'notes.txt'], 'Synths', recipes)).toEqual({ kind: 'below', prefix: 'SYNTHS/', expected: ['SYNTHS', 'KITS'] });
  });

  test('a folder name that lower-casing makes longer (İ is two code units in lower case) still gives whole folders', () => {
    const paths = ['İstanbul/SYNTHS/SYNT001.XML', 'İstanbul/SYNTHS/SYNT002.XML'];
    const c = checkLayout(paths, 'Backups', recipes);
    expect(c).toEqual({ kind: 'above', prefix: 'İstanbul/', found: ['SYNTHS'], missing: ['KITS'] });
    expect(normalise(tree({ [paths[0]!]: 'a' }), c).map((f) => f.path)).toEqual(['SYNTHS/SYNT001.XML']);
  });
});

describe('review fixes: size, wording, compare, Unicode, progress', () => {
  /** A file holding 3 bytes, its reads counted; withSize makes the browser report another size. */
  const sized = (path: string, reads: string[]): TreeFile => ({
    path,
    file: Object.assign(new File([text('abc')], path), { stream: () => (reads.push(path), new Blob([text('abc')]).stream()) }),
  });
  const withSize = (t: TreeFile, size: number): TreeFile => (Object.defineProperty(t.file, 'size', { value: size }), t);

  test('a folder over its limit (4 GiB less its archive room: 4094 MB for two files) is refused before any file is read; one at the limit, and one of 300 MiB, are read', async () => {
    const reads: string[] = [];
    // Two short names need a little over 1 MiB of room (ENVELOPE_ROOM and a few hundred bytes): 4094 MiB and change fit.
    const over = await backUpFolder([withSize(sized('A.WAV', reads), 4000 * 1048576), withSize(sized('B.WAV', reads), 95 * 1048576)]);
    expect([over.end, over.files.length, over.bytes, reads]).toEqual(['too-big', 0, 4095 * 1048576, []]);
    expect(folderRunSummary(over)).toEqual({ title: 'This folder is too large', lines: ['This folder holds 4095 MB; a card backup of its files can hold up to 4094 MB. Pick a smaller folder, e.g. the device’s backup folder.'], save: false });
    const at = await backUpFolder([withSize(sized('A.WAV', reads), 4094 * 1048576)]);
    expect([at.end, reads]).toEqual(['finished', ['A.WAV']]);
    const was = await backUpFolder([withSize(sized('B.WAV', reads), 300 * 1048576)]);
    expect([was.end, reads]).toEqual(['finished', ['A.WAV', 'B.WAV']]);
    expect(tooBigText(5000 * 1048576, 4094.5 * 1048576)).toBe('This folder holds 5000 MB; a card backup of its files can hold up to 4094 MB. Pick a smaller folder, e.g. the device’s backup folder.');
  });


  test('a folder of more than 19,999 files is refused before any file is read (the manifest is a ZIP entry too); 19,999 pass', async () => {
    const reads: string[] = [];
    const many = (n: number) => Array.from({ length: n }, (_, i) => sized(`F${String(i).padStart(5, '0')}.WAV`, reads));
    const over = await backUpFolder(many(20000));
    expect([over.end, over.files.length, reads.length]).toEqual(['too-big', 0, 0]);
    expect(folderRunSummary(over)).toEqual({ title: 'This folder is too large', lines: ['This folder holds 20000 files; the Librarian keeps card backups of up to 19999 files. Pick a smaller folder, e.g. the device’s backup folder.'], save: false });
    expect([folderLimitText(many(19999)), reads.length]).toEqual([null, 0]);
  }, LOADED);

  test('a folder of 300 files backs up, saves and imports again with every file', async () => {
    const reads: string[] = [];
    const tree = Array.from({ length: 300 }, (_, i) => sized(`SAMPLES/S${String(i).padStart(3, '0')}.WAV`, reads));
    const r = await backUpFolder(tree);
    expect([r.end, r.files.length, reads.length]).toEqual(['finished', 300, 300]);
    const back = await readMtlib(await writeMtlib(makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: r })));
    expect([back.manifest.files?.length, back.cards.size, back.manifest.files?.[299]?.path]).toEqual([300, 300, 'SAMPLES/S299.WAV']);
  }, LOADED);

  test('19,999 files with paths of 1000 bytes: the room is worked out from the paths, past the 64 MiB a fixed room gave, and the .mtlib fits in it at the edge', async () => {
    const path = (i: number) => `${'D'.repeat(100)}/${'F'.repeat(890)}${String(i).padStart(5, '0')}.WAV`;
    expect(path(0).length).toBe(1000);
    const each = 200_000;
    const tree: TreeFile[] = Array.from({ length: 19999 }, (_, i) => ({ path: path(i), file: Object.defineProperty(new File([], 'x'), 'size', { value: each, configurable: true }) }));
    // ZIP headers alone: 19,999 × (30 + 46 + 2 × 1010) = 41,917,904 bytes; manifest.json names each path twice more.
    const room = archiveRoom(tree);
    expect(room).toBeGreaterThan(41_917_904 + 19999 * 2000);
    expect(room).toBeGreaterThan(64 * 1048576);
    // What the .mtlib really holds beyond the files: every file read (the manifest's longest form here), and every one not read.
    const empty = { sha256: SHA_EMPTY, crc32: 0, size: 0 };
    const read = tree.map((t) => ({ path: t.path, file: `raw/files/${t.path}`, data: new Blob([]), digest: empty, size: each, sha256: 'f'.repeat(64) }));
    const allRead = await writeMtlib(makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: { files: read, failed: [], skipped: [] } }));
    expect(allRead.size).toBeLessThanOrEqual(room);
    const noneRead = await writeMtlib(makeFolderBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: { files: [], failed: tree.map((t) => ({ path: t.path, reason: STOPPED_REASON })), skipped: [] } }));
    expect(noneRead.size).toBeLessThanOrEqual(room);
    // At the edge: files of folderMaxBytes in all fit, one byte more does not; both under 4 GiB with the room.
    const max = folderMaxBytes(tree);
    expect(max + room).toBe(0xfffffffe);
    const last = tree[19998]!.file;
    Object.defineProperty(last, 'size', { value: max - each * 19998, configurable: true });
    expect(folderLimitText(tree)).toBeNull();
    Object.defineProperty(last, 'size', { value: max - each * 19998 + 1 });
    expect(folderLimitText(tree)).toMatch(/^This folder holds \d+ MB; a card backup of its files can hold up to \d+ MB\./);
  }, LOADED);


  test('a save that fails names the cause: no room (needed and free MB), storage full, or what the browser said', () => {
    expect(saveFailureText(new StorageFullError(300 * 1048576 + 1, 120.5 * 1048576))).toBe(
      'This backup needs 301 MB of storage, but only 120 MB is free for this site. Export and delete older backups in the Library, then try again.',
    );
    expect(saveFailureText(new StorageFullError(2 * 1048576, NaN))).toBe(
      'This backup needs 2 MB of storage, and this browser has run out of room for this site. Export and delete older backups in the Library, then try again.',
    );
    expect(saveFailureText(new DOMException('full', 'QuotaExceededError'))).toBe('This browser’s storage for this site is full. Export and delete older backups in the Library, then try again.');
    expect(saveFailureText(new Error('nope'))).toBe('This browser refused to store it (a private window can do that): nope');
    // Files are stored as Blobs, never as one string: a RangeError is no longer the browser's string limit.
    expect(saveFailureText(new RangeError('Invalid string length'))).toBe('This browser refused to store it (a private window can do that): Invalid string length');
  });

  test('a save that fails because a file changed, or a name or size the ZIP refuses, says so, not "a private window"', () => {
    const changed = 'A file changed or went away after it was read, so this backup was not kept. Back up again.';
    expect(saveFailureText(new DOMException('gone', 'NotReadableError'))).toBe(changed);
    expect(saveFailureText(new DOMException('gone', 'NotFoundError'))).toBe(changed);
    expect(saveFailureText(new ChangedFileError('KITS/KIT1.XML'))).toBe('A file changed while it was being backed up (KITS/KIT1.XML), so this backup was not kept. Back up again.');
    const clash = (() => {
      try {
        zipBlob([{ path: 'A.TXT', data: new Uint8Array(0), digest: { sha256: SHA_EMPTY, crc32: 0, size: 0 } }, { path: 'a.txt', data: new Uint8Array(0), digest: { sha256: SHA_EMPTY, crc32: 0, size: 0 } }], { maxEntries: 9, maxBytes: 9 });
      } catch (e) {
        return e;
      }
    })();
    expect(clash).toBeInstanceOf(ZipPathError);
    expect(saveFailureText(clash)).toMatch(/^This backup can’t be saved: some names can’t be kept in a backup file\. /);
    const tooMany = (() => {
      try {
        zipBlob([{ path: 'A.TXT', data: new Uint8Array(0), digest: { sha256: SHA_EMPTY, crc32: 0, size: 0 } }], { maxEntries: 0, maxBytes: 9 });
      } catch (e) {
        return e;
      }
    })();
    expect(saveFailureText(tooMany)).toMatch(/^This backup can’t be saved as one backup file: /);
    expect(saveFailureText(tooMany)).not.toContain('private window');
  });

  test('stopped before anything was read: nothing saved, and it says so; one file is "1 file"', async () => {
    const stop = new AbortController();
    stop.abort();
    const none = await backUpFolder(tree({ 'A.PRM': 'a' }), { signal: stop.signal });
    expect(folderRunSummary(none)).toEqual({ title: 'Backup stopped', lines: ['It stopped before any file was read, so nothing was saved.'], save: false });
    const half = new AbortController();
    const one = await backUpFolder(tree({ 'A.PRM': 'a', 'B.PRM': 'b' }), { pool: 1, signal: half.signal, onProgress: () => half.abort() });
    expect(folderRunSummary(one).lines[0]).toBe('1 file read and saved as a partial backup; 1 file not read.');
  });

  test('a file neither backup could read is listed, as not read in either; the counts say "in one"', () => {
    const why = 'it changed or went away while it was being read';
    const rows = compareFolders({ files: [], failedFiles: [{ path: 'A.PRM', reason: why }, { path: 'B.PRM', reason: why }] }, { files: [{ path: 'B.PRM', size: 3, sha256: SHA_ABC, file: 'raw/files/B.PRM' }], failedFiles: [{ path: 'a.prm', reason: why }] });
    expect(rows).toEqual([
      { path: 'a.prm', change: 'not-read', missingIn: 'both' },
      { path: 'B.PRM', change: 'not-read', missingIn: 'older', sizeAfter: 3 },
    ]);
    expect(fileCountsText(rows)).toBe('0 changed, 0 added, 0 removed, 1 not read in one, 1 not read in either, 0 the same');
    expect(fileCountsText([])).toBe('0 changed, 0 added, 0 removed, 0 not read in one, 0 the same');
  });

  test('a name composed in one backup and decomposed in the other (é) is one file; in one folder the second is a clash', async () => {
    const composed = 'SONGS/Caf\u00e9.XML';
    const decomposed = 'SONGS/Cafe\u0301.XML';
    const rows = compareFolders({ files: [{ path: composed, size: 3, sha256: SHA_ABC, file: `raw/files/${composed}` }] }, { files: [{ path: decomposed, size: 3, sha256: SHA_ABC, file: `raw/files/${decomposed}` }] });
    expect(rows).toEqual([{ path: decomposed, change: 'same', sizeBefore: 3, sizeAfter: 3 }]);
    const r = await backUpFolder(tree({ [composed]: 'a', [decomposed]: 'b' }));
    expect(r.files.map((f) => f.path)).toEqual([composed]);
    expect(r.skipped).toEqual([{ path: decomposed, reason: 'case-clash', detail: CASE_CLASH_REASON }]);
  });

  test('the live progress line speaks every 10 % of the files or every 2 s, not per file', () => {
    let t = 0;
    const speak = progressAnnouncer(100, () => t);
    expect(Array.from({ length: 100 }, (_, i) => i).filter((i) => speak(i))).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    const slow = progressAnnouncer(1000, () => t);
    t = 0;
    expect(slow(0)).toBe(true);
    t = 1999;
    expect(slow(1)).toBe(false);
    t = 2000;
    expect(slow(2)).toBe(true);
  });
});

