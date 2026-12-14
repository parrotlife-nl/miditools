/**
 * Card and drive folders at Keep level: the backup of a small synthetic tree through core's simulated folder, what the
 * .mtlib reader refuses, compare file by file, and the layout check. Expected values by hand.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { simulatedFolder, SIMULATED_FOLDER_NAME, validateFile, zipFiles, type FileStorageRecipe, type TreeFile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { folderRunSummary, layoutText } from '../src/card-view';
import { backUpFolder, CASE_CLASH_REASON, filesText, makeFolderBackup, pickFolder, sizeText, STOPPED_REASON } from '../src/folder-backup';
import { byFolder, compareFolders, fileChangeCounts } from '../src/folder-compare';
import { checkLayout, normalise } from '../src/layout';
import { loadBackup, saveBackup } from '../src/library';
import { readMtlib, writeMtlib, type BackupManifest, type ManifestFile } from '../src/mtlib';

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
  file: Object.assign(new File([text('xx')], path.split('/').pop()!), { arrayBuffer: () => Promise.reject(new DOMException('gone', name)) }),
});

describe('folder backup', () => {
  test('a picked tree: its name, every file with size and SHA-256 at raw/files/<path>; the manifest passes mtlib.schema.json and reads back', async () => {
    const picker = simulatedFolder([
      { path: 'ROLAND/TR-8S/BACKUP/A.PRM', data: text('abc') },
      { path: 'ROLAND/TR-8S/BACKUP/EMPTY.PRM', data: new Uint8Array(0) },
      { path: 'README.TXT', data: text('abc') },
    ]);
    const picked = await pickFolder(picker);
    expect(picked!.name).toBe(SIMULATED_FOLDER_NAME);
    expect(picked!.files.map((f) => f.path)).toEqual(['README.TXT', 'ROLAND/TR-8S/BACKUP/A.PRM', 'ROLAND/TR-8S/BACKUP/EMPTY.PRM']);
    const r = await backUpFolder(picked!.files);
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
    expect(Array.from(back.raw.get('raw/files/ROLAND/TR-8S/BACKUP/A.PRM')!)).toEqual([0x61, 0x62, 0x63]);
    expect(back.raw.get('raw/files/ROLAND/TR-8S/BACKUP/EMPTY.PRM')!.length).toBe(0);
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

  test('Stop ends the run after the file being read; the rest are listed as not read', async () => {
    const stop = new AbortController();
    const r = await backUpFolder(tree({ 'A.PRM': 'a', 'B.PRM': 'b', 'C.PRM': 'c', 'D.PRM': 'd' }), { signal: stop.signal, onProgress: (p) => p.index === 1 && stop.abort() });
    expect(r.end).toBe('stopped');
    expect(r.files.map((f) => f.path)).toEqual(['A.PRM', 'B.PRM']);
    expect(r.failed).toEqual([
      { path: 'C.PRM', reason: STOPPED_REASON },
      { path: 'D.PRM', reason: STOPPED_REASON },
    ]);
    expect(folderRunSummary(r)).toMatchObject({ title: 'Backup stopped halfway', save: true });
  });

  test('two names differing only in case: the second is not kept; a path with a backslash is left out', async () => {
    const r = await backUpFolder(tree({ 'KITS/kit1.xml': 'abc', 'KITS/KIT1.XML': 'abd', 'odd\\name.txt': 'x' }));
    expect(r.files.map((f) => f.path)).toEqual(['KITS/kit1.xml']);
    expect(r.failed).toEqual([{ path: 'KITS/KIT1.XML', reason: CASE_CLASH_REASON }]);
    expect(r.skipped).toEqual([{ path: 'odd\\name.txt', reason: 'it has a backslash' }]);
  });

  test('progress gives each file and the bytes read so far', async () => {
    const seen: [number, string, number, number][] = [];
    await backUpFolder(tree({ 'A.PRM': 'abc', 'B.PRM': 'de' }), { onProgress: (p) => seen.push([p.index, p.path, p.bytesDone, p.bytesTotal]) });
    expect(seen).toEqual([
      [0, 'A.PRM', 0, 5],
      [1, 'B.PRM', 3, 5],
    ]);
  });

  test('sizes in words', () => {
    expect([sizeText(1), sizeText(999), sizeText(1000), sizeText(4_150_000)]).toEqual(['1 byte', '999 bytes', '1.0 KB', '4.2 MB']);
    expect(filesText([{ size: 1500 }, { size: 500 }])).toBe('2 files, 2.0 KB');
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
  });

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
      "This backup's manifest is damaged: file 2 repeats a path listed before it, ignoring case (kits/kit1.xml).",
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
    expect(Array.from(l.backup.raw.get('raw/files/SONGS/SONG001.XML')!)).toEqual([0x61, 0x62, 0x63]);
  });
});

describe('compare two card backups', () => {
  const file = (path: string, sha256: string, size = 3): ManifestFile => ({ path, size, sha256, file: `raw/files/${path}` });
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);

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
    expect(fileChangeCounts(rows)).toEqual({ same: 2, changed: 2, added: 1, removed: 1, 'not-read': 1 });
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

  test('a folder named like a device folder whose files match no recipe, another folder, an empty one: missing', () => {
    expect(checkLayout(['notes.txt'], 'SYNTHS', recipes)).toEqual({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: false });
    expect(checkLayout(['DCIM/IMG_0001.JPG'], 'NO NAME', recipes)).toEqual({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: false });
    expect(checkLayout([], 'NO NAME', recipes)).toEqual({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: true });
    expect(layoutText({ kind: 'missing', expected: ['SYNTHS', 'KITS'], empty: false }, 'Deluge', 'NO NAME')).toMatchObject({ title: 'This doesn’t look like the Deluge’s card', button: 'Back up anyway' });
  });
});
