/**
 * Where a CRC-32 is enough: the save's check of what was stored (the bytes were hashed when read; a change in between
 * shows in the CRC-32) and the CRC-32 a ZIP of .mtlib files needs. Neither reads a file through the SHA-256 any more;
 * import still does, against the manifest. Core's two functions are watched, not replaced.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

const calls: { fn: 'hashBlob' | 'crc32Blob'; size: number }[] = [];

vi.mock('@miditools/core', async (original) => {
  const core = await original<typeof import('@miditools/core')>();
  return {
    ...core,
    hashBlob: (blob: Blob, o?: Parameters<typeof core.hashBlob>[1]) => (calls.push({ fn: 'hashBlob', size: blob.size }), core.hashBlob(blob, o)),
    crc32Blob: (blob: Blob, o?: Parameters<typeof core.crc32Blob>[1]) => (calls.push({ fn: 'crc32Blob', size: blob.size }), core.crc32Blob(blob, o)),
  };
});

const { makeFolderBackup } = await import('../src/folder-backup');
const { saveBackup } = await import('../src/library');
const { bundlePartBlob, planBundle, readMtlib, writeMtlib } = await import('../src/mtlib');

const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const CRC_ABC = 0x352441c2;
const SHA_ZEROS = '7ca5bd879f393d9dd05b14f38add9c0fc6b67928f7f2d261b2e47a32ee8219e3';
const CRC_ZEROS = 0xd8e50ea8;
const DEVICE = { profile: 'testcard', manufacturer: 'Acme', model: 'Cardbox' };
/** A card backup of two files, "abc" and 5,000 zero bytes, with their real digests (Python's hashlib and zlib). */
const card = (minute = 0) =>
  makeFolderBackup({
    created: `2026-12-14T10:0${minute}:00.000Z`,
    device: DEVICE,
    folder: 'CARD',
    result: {
      files: [
        { path: 'A.TXT', size: 3, sha256: SHA_ABC, file: 'raw/files/A.TXT', data: new Blob(['abc']), digest: { sha256: SHA_ABC, crc32: CRC_ABC, size: 3 } },
        { path: 'Z.WAV', size: 5000, sha256: SHA_ZEROS, file: 'raw/files/Z.WAV', data: new Blob([new Uint8Array(5000)]), digest: { sha256: SHA_ZEROS, crc32: CRC_ZEROS, size: 5000 } },
      ],
      failed: [],
      skipped: [],
    },
  });

describe('CRC-32 where it is enough', () => {
  beforeEach(() => {
    installFakeIndexedDB();
    calls.length = 0;
  });

  test('the save checks each stored card file by CRC-32 and size: no SHA-256 of any of them', async () => {
    await saveBackup(card());
    // The check reads each stored file once through crc32Blob; hashBlob only ever sees manifest.json (written, not a card file).
    expect(calls.filter((c) => c.fn === 'crc32Blob').map((c) => c.size)).toEqual([3, 5000]);
    expect(calls.filter((c) => c.fn === 'hashBlob' && (c.size === 3 || c.size === 5000))).toEqual([]);
  });

  test('a ZIP part of Export all gets each .mtlib\'s CRC-32 from crc32Blob, not hashBlob', async () => {
    const parts = await planBundle([card(1), card(2)]);
    const sizes = parts[0]!.files.map((f) => f.data.size);
    calls.length = 0;
    await bundlePartBlob(parts[0]!);
    expect(calls).toEqual(sizes.map((size) => ({ fn: 'crc32Blob', size })));
  });

  test('import still checks every card file\'s SHA-256 against the manifest', async () => {
    const mtlib = await writeMtlib(card());
    calls.length = 0;
    await readMtlib(mtlib);
    expect(calls.filter((c) => c.fn === 'hashBlob').map((c) => c.size)).toEqual([3, 5000]);
  });
});
