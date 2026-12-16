/**
 * Card backups past the 240 MiB that whole-file copies allowed: every file stays a Blob from the pick to the store, the
 * export and the import. The big files are Blobs over one shared 1 MiB chunk, repeated (Node's Blob keeps a reference
 * per part, never a copy), so a 300 MiB folder costs about 1 MiB and one of 4094 MiB no more.
 * Expected values by hand: SHA-256 of "abc" (FIPS 180-2 B.1) and of nothing; SHA-256 and CRC-32 of 60, 62 and 64 MiB
 * of zero bytes and CRC-32 of "abc", from sha256sum and Python's hashlib and zlib.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { openZip, StorageFullError, storeGet, storeGetBlob, storeKeys, zipFiles, type TreeFile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { backUpFolder, ChangedFileError, folderLimitText, folderMaxBytes, folderZip, makeFolderBackup, saveFailureText, type FolderFileRead } from '../src/folder-backup';
import { compareFolders, fileCountsText } from '../src/folder-compare';
import { listBackups, loadBackup, saveBackup } from '../src/library';
import { bundlePartBlob, makeBackup, MTLIB_MAX_BYTES, planBundle, readMtlib, writeMtlib, type Backup } from '../src/mtlib';

/** Tests that read hundreds of MiB or tens of thousands of entries take 5–10 s alone and past vitest's 30 s default while
 * several verifies share the machine; two minutes fits their work. */
const LOADED = 120_000;

const MiB = 1048576;
const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const SHA_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA_ZEROS_60 = 'cf5ac69ca412f9b3b1a8b8de27d368c5c05ed4b1b6aa40e6c38d9cbf23711342';
const SHA_ZEROS_62 = '42118b6bcc9924bbd6880979d95379c89673476ccdffebaf8ff31094ded0c151';
const SHA_ZEROS_64 = '3b6a07d0d404fab4e23b6d34bc6696a6a312dd92821332385e5af7c01c421351';
const CRC_ABC = 0x352441c2;
const CRC_ZEROS_60 = 0xd2c6e40b;
const CRC_ZEROS_62 = 0x3fc7fa4a;
const CRC_ZEROS_64 = 0xb2eb30ed;
const DEVICE = { profile: 'testcard', manufacturer: 'Acme', model: 'Cardbox' };
const CREATED = '2026-12-14T10:00:00.000Z';
const LIMITS = { maxEntries: 100, maxBytes: MTLIB_MAX_BYTES };

/** One 1 MiB chunk of zero bytes, shared by every big file. */
const ZERO = new Blob([new Uint8Array(MiB)]);
const zeros = (mib: number, name: string) => new File(Array.from({ length: mib }, () => ZERO), name);
const bytesOf = async (b: Blob | undefined) => Array.from(new Uint8Array(await b!.arrayBuffer()));

/** README.TXT ("abc"), an empty file and five of 60 MiB: 300 MiB and 3 bytes. */
const bigTree = (): TreeFile[] => [
  { path: 'README.TXT', file: new File(['abc'], 'README.TXT') },
  { path: 'SAMPLES/EMPTY.WAV', file: new File([], 'EMPTY.WAV') },
  ...[1, 2, 3, 4, 5].map((i) => ({ path: `SAMPLES/BIG${i}.WAV`, file: zeros(60, `BIG${i}.WAV`) })),
];
const BIG_FILES = [
  { path: 'README.TXT', size: 3, sha256: SHA_ABC, file: 'raw/files/README.TXT' },
  { path: 'SAMPLES/EMPTY.WAV', size: 0, sha256: SHA_EMPTY, file: 'raw/files/SAMPLES/EMPTY.WAV' },
  ...[1, 2, 3, 4, 5].map((i) => ({ path: `SAMPLES/BIG${i}.WAV`, size: 62_914_560, sha256: SHA_ZEROS_60, file: `raw/files/SAMPLES/BIG${i}.WAV` })),
];

describe('a card backup of 300 MiB, over the 240 MiB cap of whole-file copies', () => {
  beforeEach(() => installFakeIndexedDB());
  afterEach(() => vi.unstubAllGlobals());

  test('backed up with each picked File kept as it is, stored as one archive Blob, read back, compared, exported and imported', async () => {
    const tree = bigTree();
    const r = await backUpFolder(tree);
    expect([r.end, r.bytes, r.failed, r.skipped]).toEqual(['finished', 300 * MiB + 3, [], []]);
    // The very Files picked, not copies of their bytes.
    r.files.forEach((f, i) => expect(f.data).toBe(tree[i]!.file));
    expect(r.files.map((f) => f.digest)).toEqual([
      { sha256: SHA_ABC, crc32: CRC_ABC, size: 3 },
      { sha256: SHA_EMPTY, crc32: 0, size: 0 },
      ...[1, 2, 3, 4, 5].map(() => ({ sha256: SHA_ZEROS_60, crc32: CRC_ZEROS_60, size: 62_914_560 })),
    ]);
    const b = makeFolderBackup({ created: CREATED, device: DEVICE, folder: 'CARD', result: r });
    expect(b.manifest.files).toEqual(BIG_FILES);

    // Stored: the manifest as a small string, the files in one Blob; no base64 record.
    const id = await saveBackup(b);
    expect(await storeKeys('librarian')).toEqual([`meta:${id}`, `zip:${id}`]);
    expect((await storeGet('librarian', `meta:${id}`))!.length).toBeLessThan(3000);
    const stored = (await storeGetBlob('librarian', `zip:${id}`))!;
    expect(stored.size).toBeGreaterThan(300 * MiB);
    expect(stored.size).toBeLessThan(300 * MiB + 3000);

    // Read back: the files are slices of that Blob, with the bytes picked.
    const l = await loadBackup(id);
    if (!('backup' in l)) throw new Error(`not loaded: ${l.problem}`);
    expect(l.backup.manifest).toEqual(b.manifest);
    expect(await bytesOf(l.backup.cards.get('raw/files/README.TXT')?.data)).toEqual([0x61, 0x62, 0x63]);
    expect([...l.backup.cards.values()].map((c) => c.data.size)).toEqual([3, 0, ...[1, 2, 3, 4, 5].map(() => 62_914_560)]);
    expect(await bytesOf(l.backup.cards.get('raw/files/SAMPLES/BIG5.WAV')!.data.slice(-4))).toEqual([0, 0, 0, 0]);
    expect(fileCountsText(compareFolders(b.manifest, l.backup.manifest))).toBe('0 changed, 0 added, 0 removed, 0 not read in one, 7 the same');

    // Download as ZIP: the files at their paths, none read to make it.
    const plain = await openZip(folderZip(l.backup), LIMITS);
    expect(plain.entries.map((e) => [e.path, e.size, e.method, e.crc32])).toEqual([
      ['README.TXT', 3, 'stored', CRC_ABC],
      ['SAMPLES/EMPTY.WAV', 0, 'stored', 0],
      ...[1, 2, 3, 4, 5].map((i) => [`SAMPLES/BIG${i}.WAV`, 62_914_560, 'stored', CRC_ZEROS_60]),
    ]);
    expect(await plain.text(plain.entries[0]!)).toBe('abc');

    // Export and import again: every file hashed against the manifest, then stored as a second backup.
    const mtlib = await writeMtlib(l.backup);
    expect((await openZip(mtlib, LIMITS)).entries.map((e) => e.path)).toEqual(['manifest.json', ...BIG_FILES.map((f) => f.file)]);
    const imported = await readMtlib(mtlib);
    expect(imported.manifest).toEqual(b.manifest);
    const id2 = await saveBackup(imported);
    const l2 = await loadBackup(id2);
    if (!('backup' in l2)) throw new Error(`not loaded: ${l2.problem}`);
    expect((await listBackups()).entries.map((e) => e.id).sort()).toEqual([id, id2].sort());
    expect(fileCountsText(compareFolders(l.backup.manifest, l2.backup.manifest))).toBe('0 changed, 0 added, 0 removed, 0 not read in one, 7 the same');
  }, LOADED);

  test('an imported card file whose bytes are not the manifest\'s is refused, naming it', async () => {
    const r = await backUpFolder(bigTree());
    const b = makeFolderBackup({ created: CREATED, device: DEVICE, folder: 'CARD', result: r });
    // One byte differs, same size; the archive's header still carries the CRC-32 of the file backed up.
    const swapped: Backup = { ...b, cards: new Map([...b.cards].map(([k, c]) => [k, k === 'raw/files/SAMPLES/BIG3.WAV' ? { ...c, data: new Blob([ZERO.slice(1), new Uint8Array([1]), ...Array.from({ length: 59 }, () => ZERO)]) } : c])) };
    await expect(readMtlib(await writeMtlib(swapped))).rejects.toThrow('raw/files/SAMPLES/BIG3.WAV in this backup is not the file its manifest describes: its size or fingerprint differs.');
  }, LOADED);

  test('no room: refused before anything is written, saying the MB needed and the MB free', async () => {
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota: 200 * MiB, usage: 80 * MiB }), persist: async () => false } });
    const b = makeFolderBackup({ created: CREATED, device: DEVICE, folder: 'CARD', result: await backUpFolder(bigTree()) });
    const e = await saveBackup(b).then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(StorageFullError);
    expect(saveFailureText(e)).toBe('This backup needs 301 MB of storage, but only 120 MB is free for this site. Export and delete older backups in the Library, then try again.');
    expect(await storeKeys('librarian')).toEqual([]);
  }, LOADED);
});

describe('a card backup near the limit: 4094 MiB of 64 files', () => {
  beforeEach(() => installFakeIndexedDB());

  /** 63 files of 64 MiB and one of 62 MiB: 4094 MiB; 64 short names leave a little over 1 MiB of archive room. */
  const nearTree = (): TreeFile[] => Array.from({ length: 64 }, (_, i) => ({ path: `S/${String(i).padStart(2, '0')}.WAV`, file: zeros(i < 63 ? 64 : 62, `${i}.WAV`) }));

  test('it fits and 1 MiB more does not; its .mtlib and Download as ZIP are laid out under 4 GiB without reading it', async () => {
    const tree = nearTree();
    expect(tree.reduce((n, t) => n + t.file.size, 0)).toBe(4094 * MiB);
    expect(folderMaxBytes(tree)).toBeGreaterThan(4094 * MiB);
    expect(folderLimitText(tree)).toBeNull();
    expect(folderLimitText([...tree, { path: 'X.WAV', file: zeros(1, 'X.WAV') }])).toBe(
      'This folder holds 4095 MB; a card backup of its files can hold up to 4094 MB. Pick a smaller folder, e.g. the device’s backup folder.',
    );
    // Hashing 4 GiB, at backup or in the save's check, takes 12 s or more: left out here (the 300 MiB folder above goes
    // through both); the digests are written by hand, as backUpFolder would give them.
    const files: FolderFileRead[] = tree.map(({ path, file }, i) => {
      const digest = i < 63 ? { sha256: SHA_ZEROS_64, crc32: CRC_ZEROS_64, size: 64 * MiB } : { sha256: SHA_ZEROS_62, crc32: CRC_ZEROS_62, size: 62 * MiB };
      return { path, size: digest.size, sha256: digest.sha256, file: `raw/files/${path}`, data: file, digest };
    });
    const b = makeFolderBackup({ created: CREATED, device: DEVICE, folder: 'CARD', result: { files, failed: [], skipped: [] } });
    const mtlib = await writeMtlib(b);
    expect(mtlib.size).toBeGreaterThan(4094 * MiB);
    expect(mtlib.size).toBeLessThanOrEqual(MTLIB_MAX_BYTES);
    const exported = await openZip(mtlib, LIMITS);
    expect([exported.entries.length, exported.entries.at(-1)!.path, exported.entries.at(-1)!.size, exported.entries.at(-1)!.crc32]).toEqual([65, 'raw/files/S/63.WAV', 62 * MiB, CRC_ZEROS_62]);
    expect(await bytesOf((await exported.blob(exported.entries.at(-1)!)).slice(-2))).toEqual([0, 0]);
    const plain = await openZip(folderZip(b), LIMITS);
    expect([plain.entries.length, plain.entries.at(-1)!.size, plain.entries.at(-1)!.crc32]).toEqual([64, 62 * MiB, CRC_ZEROS_62]);
  });
});

describe('MIDI backups and the bundle of all backups', () => {
  const sysex = (created = CREATED) =>
    makeBackup({
      created,
      device: { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' },
      route: 'sysex',
      done: [{ type: 'program', slot: 1, name: 'X', data: new TextEncoder().encode('abc'), raw: new Uint8Array([0xf0, 0x7d, 0x01, 0xf7]) }],
      failed: [],
    });

  test('a SysEx .mtlib made by JSZip, deflated, still imports', async () => {
    const b = await sysex();
    // As the Librarian wrote every .mtlib before: JSZip, DEFLATE.
    const old = await zipFiles([{ name: 'manifest.json', data: JSON.stringify(b.manifest, null, 2) }, ...[...b.raw].map(([name, data]) => ({ name, data }))]);
    expect((await openZip(old, LIMITS)).entries.map((e) => [e.path, e.method])).toEqual([
      ['manifest.json', 'deflated'],
      ['raw/program-1.syx', 'deflated'],
    ]);
    const back = await readMtlib(old);
    expect(back.manifest).toEqual(b.manifest);
    expect(Array.from(back.raw.get('raw/program-1.syx')!)).toEqual([0xf0, 0x7d, 0x01, 0xf7]);
    expect(back.manifest.items[0]!.sha256).toBe(SHA_ABC);
  });

  test('two backups of one device in one minute keep both in the bundle, the second as " (2)"', async () => {
    const one = await sysex('2026-12-14T10:00:05.000Z');
    const two = await sysex('2026-12-14T10:00:40.000Z');
    const parts = await planBundle([one, two]);
    expect(parts.map((p) => [p.name, p.alone, p.files.map((f) => f.path)])).toEqual([['Librarian backups.zip', false, ['Acme Testbox 2026-12-14 10-00.mtlib', 'Acme Testbox 2026-12-14 10-00 (2).mtlib']]]);
    const z = await openZip(await bundlePartBlob(parts[0]!), LIMITS);
    expect(z.entries.map((e) => e.path)).toEqual(['Acme Testbox 2026-12-14 10-00.mtlib', 'Acme Testbox 2026-12-14 10-00 (2).mtlib']);
    expect((await readMtlib(await z.blob(z.entries[1]!))).manifest.created).toBe('2026-12-14T10:00:40.000Z');
  });

  test('a library over the limit is split before anything is hashed: parts in order, each under the limit; a part of one .mtlib is that file, not hashed', async () => {
    const backups = await Promise.all([1, 2, 3, 4, 5].map((m) => sysex(`2026-12-14T10:0${m}:00.000Z`)));
    const sizes = await Promise.all(backups.map(async (b) => (await writeMtlib(b)).size));
    // Every .mtlib has the same size and a name of 35 bytes ("Acme Testbox 2026-12-14 10-01.mtlib"): in a ZIP it costs its
    // size, a local and a central header (30 + 46) and its name twice; a ZIP ends in 22 bytes. Room for two a part.
    expect(new Set(sizes).size).toBe(1);
    const cost = sizes[0]! + 76 + 2 * 35;
    let hashed = 0;
    const parts = await planBundle(backups, 22 + 2 * cost);
    expect(parts.map((p) => [p.name, p.alone, p.files.map((f) => f.path.slice(-10))])).toEqual([
      ['Librarian backups, part 1 of 3.zip', false, ['0-01.mtlib', '0-02.mtlib']],
      ['Librarian backups, part 2 of 3.zip', false, ['0-03.mtlib', '0-04.mtlib']],
      ['Librarian backups, part 3 of 3 - Acme Testbox 2026-12-14 10-05.mtlib', true, ['0-05.mtlib']],
    ]);
    for (const p of parts.slice(0, 2)) {
      const blob = await bundlePartBlob(p, (n) => (hashed += n));
      expect(blob.size).toBeLessThanOrEqual(22 + 2 * cost);
      expect((await openZip(blob, LIMITS)).entries.length).toBe(2);
    }
    expect(hashed).toBe(4 * sizes[0]!);
    // The part of one: the .mtlib itself, its bytes never streamed.
    expect(await bundlePartBlob(parts[2]!, () => (hashed = -1))).toBe(parts[2]!.files[0]!.data);
    expect(hashed).toBe(4 * sizes[0]!);
    // A limit one byte under what a ZIP of one needs: every .mtlib is its own download.
    const alone = await planBundle(backups.slice(0, 2), 22 + cost - 1);
    expect(alone.map((p) => [p.name, p.alone])).toEqual([
      ['Librarian backups, part 1 of 2 - Acme Testbox 2026-12-14 10-01.mtlib', true],
      ['Librarian backups, part 2 of 2 - Acme Testbox 2026-12-14 10-02.mtlib', true],
    ]);
  });

  test('a library of one backup exports as its .mtlib, under its own name, not hashed', async () => {
    const parts = await planBundle([await sysex()]);
    expect(parts.map((p) => [p.name, p.alone])).toEqual([['Acme Testbox 2026-12-14 10-00.mtlib', true]]);
    let hashed = 0;
    expect(await bundlePartBlob(parts[0]!, (n) => (hashed += n))).toBe(parts[0]!.files[0]!.data);
    expect(hashed).toBe(0);
  });

});

describe('what was stored is checked against the hashes taken at backup', () => {
  beforeEach(() => installFakeIndexedDB());

  test('a file that changed after it was read ("abc" hashed, "abd" stored) is not kept: the record is deleted and the screen says back up again', async () => {
    const r = await backUpFolder([{ path: 'README.TXT', file: new File(['abc'], 'README.TXT') }, { path: 'B.TXT', file: new File(['abc'], 'B.TXT') }]);
    const b = makeFolderBackup({ created: CREATED, device: DEVICE, folder: 'CARD', result: r });
    // The picked file now holds other bytes of the same size, as a card written to meanwhile would.
    b.cards.set('raw/files/README.TXT', { ...b.cards.get('raw/files/README.TXT')!, data: new File(['abd'], 'README.TXT') });
    const e = await saveBackup(b).then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ChangedFileError);
    expect(saveFailureText(e)).toBe('A file changed while it was being backed up (README.TXT), so this backup was not kept. Back up again.');
    expect(await storeKeys('librarian')).toEqual([]);
  });

  test('the check reports its bytes, ending at all of them', async () => {
    const r = await backUpFolder(bigTree());
    const seen: [number, number][] = [];
    await saveBackup(makeFolderBackup({ created: CREATED, device: DEVICE, folder: 'CARD', result: r }), { onCheck: (d, t) => seen.push([d, t]) });
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.at(-1)).toEqual([300 * MiB + 3, 300 * MiB + 3]);
    expect(seen.every(([d], i) => i === 0 || d >= seen[i - 1]![0])).toBe(true);
  }, LOADED);

});
