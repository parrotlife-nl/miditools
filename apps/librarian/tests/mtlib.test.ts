/**
 * The .mtlib backup file. Expected values by hand.
 */
import { describe, expect, test } from 'vitest';
import { unzipFiles, zipFiles } from '@miditools/core';
import type { BackedUpSlot } from '../src/backup';
import { makeBackup, MtlibError, readMtlib, sha256Hex, writeMtlib, type BackupManifest, type ManifestItem } from '../src/mtlib';
import { SLOT2_DATA, SLOT2_DUMP } from './helpers';

/** SHA-256("abc"), FIPS 180-2 appendix B.1. */
const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const DEVICE = { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox', firmware: '0.3.0.0' };

const slot = (n: number, data: number[], raw: number[], name: string | null): BackedUpSlot => ({ type: 'program', slot: n, name, data: Uint8Array.from(data), raw: Uint8Array.from(raw) });

describe('.mtlib', () => {
  test('SHA-256 in lowercase hex', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(SHA_ABC);
  });

  test('the manifest carries the envelope, the device, every slot and the failed ones', async () => {
    const b = await makeBackup({
      created: '2026-12-14T10:00:00.000Z',
      device: DEVICE,
      route: 'sysex',
      done: [slot(2, SLOT2_DATA, SLOT2_DUMP, 'BASS 01'), slot(4, [0x61, 0x62, 0x63], [0xf0, 0x61, 0x62, 0x63, 0xf7], null)],
      failed: [{ type: 'program', slot: 5, reason: 'no answer' }],
      tags: ['gig set'],
    });
    const m = b.manifest;
    expect(m).toMatchObject({ app: 'miditools', kind: 'device-backup', schemaVersion: 1, created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'sysex', note: '', tags: ['gig set'] });
    expect(m.device.profileVersion).toBeUndefined();
    expect(m.items[1]).toEqual({ type: 'program', slot: 4, name: null, size: 3, sha256: SHA_ABC, file: 'raw/program-4.syx' });
    expect(m.items[0]).toMatchObject({ slot: 2, name: 'BASS 01', size: 14, file: 'raw/program-2.syx' });
    expect(m.failed).toEqual([{ type: 'program', slot: 5, reason: 'no answer' }]);
    expect(Array.from(b.raw.get('raw/program-2.syx')!)).toEqual(SLOT2_DUMP);
  });

  test('the hash is of the unpacked data: the same sound in another dump hashes the same', async () => {
    const a = await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'sysex', done: [slot(4, [0x61, 0x62, 0x63], [0xf0, 1, 0xf7], null)], failed: [] });
    const b = await makeBackup({ created: '2026-12-14T11:00:00.000Z', device: DEVICE, route: 'sysex', done: [slot(4, [0x61, 0x62, 0x63], [0xf0, 2, 2, 0xf7], null)], failed: [] });
    expect(a.manifest.items[0]!.sha256).toBe(SHA_ABC);
    expect(b.manifest.items[0]!.sha256).toBe(SHA_ABC);
  });

  test('a slot in a bank is stored as <type>-<bank>-<slot>', async () => {
    const b = await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'sysex', done: [{ ...slot(3, [1], [0xf0, 0xf7], 'X'), bank: 1 }], failed: [] });
    expect(b.manifest.items[0]).toMatchObject({ bank: 1, slot: 3, file: 'raw/program-1-3.syx' });
    expect(b.manifest.failed).toBeUndefined();
  });

  test('write then read gives the manifest back and the raw files byte for byte', async () => {
    const b = await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { ...DEVICE, profileVersion: '2026-12-13' }, route: 'sysex', done: [slot(2, SLOT2_DATA, SLOT2_DUMP, 'BASS 01')], failed: [], note: 'before firmware 3.0' });
    const blob = await writeMtlib(b);
    const names = (await unzipFiles(blob)).map((f) => f.name).sort();
    expect(names).toEqual(['manifest.json', 'raw/program-2.syx']);
    const back = await readMtlib(new Uint8Array(await blob.arrayBuffer()));
    expect(back.manifest).toEqual(b.manifest);
    // The profile version travels with the device, not at the top of the manifest.
    expect(back.manifest.device.profileVersion).toBe('2026-12-13');
    expect('profileVersion' in back.manifest).toBe(false);
    expect(Array.from(back.raw.get('raw/program-2.syx')!)).toEqual(SLOT2_DUMP);
  });

  const zipWith = async (manifest: unknown, extra: { name: string; data: Uint8Array }[] = []) =>
    new Uint8Array(await (await zipFiles([{ name: 'manifest.json', data: JSON.stringify(manifest) }, ...extra])).arrayBuffer());
  const good: BackupManifest = { app: 'miditools', kind: 'device-backup', schemaVersion: 1, created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'sysex', note: '', tags: [], items: [] };

  test('another schema version is refused, with a clear message', async () => {
    await expect(readMtlib(await zipWith({ ...good, schemaVersion: 2 }))).rejects.toThrow(new MtlibError('This backup has format version 2; this Librarian reads version 1 only.'));
  });

  test('another kind, a file without manifest and a missing raw file are refused', async () => {
    await expect(readMtlib(await zipWith({ ...good, kind: 'device-profile' }))).rejects.toThrow('This Miditools file is a device-profile, not a device backup.');
    const noManifest = new Uint8Array(await (await zipFiles([{ name: 'raw/program-1.syx', data: new Uint8Array([0xf0, 0xf7]) }])).arrayBuffer());
    await expect(readMtlib(noManifest)).rejects.toThrow('This file has no manifest.json, so it is not a Miditools backup.');
    const item: ManifestItem = { type: 'program', slot: 1, name: null, size: 3, sha256: SHA_ABC, file: 'raw/program-1.syx' };
    await expect(readMtlib(await zipWith({ ...good, items: [item] }))).rejects.toThrow('This backup is missing raw/program-1.syx.');
  });

  test('two entries for one slot, a file outside raw/ and one file named twice are refused', async () => {
    const item = (slot: number, file: string, bank?: number): ManifestItem => ({ type: 'program', slot, ...(bank !== undefined ? { bank } : {}), name: null, size: 3, sha256: SHA_ABC, file });
    const syx = (name: string) => ({ name, data: new Uint8Array([0xf0, 0xf7]) });
    await expect(readMtlib(await zipWith({ ...good, items: [item(1, 'raw/a.syx'), item(1, 'raw/b.syx')] }, [syx('raw/a.syx'), syx('raw/b.syx')]))).rejects.toThrow(
      "This backup's manifest is damaged: slot entry 2 repeats a slot listed before it.",
    );
    // The same slot number in two banks is two slots.
    await expect(readMtlib(await zipWith({ ...good, items: [item(1, 'raw/a.syx', 0), item(1, 'raw/b.syx', 1)] }, [syx('raw/a.syx'), syx('raw/b.syx')]))).resolves.toBeTruthy();
    // Outside raw/: refused by core's mtlib.schema.json, its problem quoted.
    await expect(readMtlib(await zipWith({ ...good, items: [item(1, 'manifest.json')] }))).rejects.toThrow(
      'This backup\'s manifest is damaged: /items[0]/file: "manifest.json" does not match ^raw/[^/]+\\.syx$.',
    );
    await expect(readMtlib(await zipWith({ ...good, items: [item(1, 'decoded/x.syx')] }, [syx('decoded/x.syx')]))).rejects.toThrow('/items[0]/file: "decoded/x.syx" does not match');
    await expect(readMtlib(await zipWith({ ...good, items: [item(1, 'raw/a.syx'), item(2, 'raw/a.syx')] }, [syx('raw/a.syx')]))).rejects.toThrow(
      "This backup's manifest is damaged: slot entry 2 names a file listed before it (raw/a.syx).",
    );
  });
  test('a kept original goes in raw/originals/ and comes back byte for byte, with its hash and size', async () => {
    // "abc" as the original file: 3 bytes, SHA-256 known (SHA_ABC).
    const abc = new TextEncoder().encode('abc');
    const b = await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, route: 'receive_only', done: [], failed: [], originals: [{ name: 'C:\\Downloads\\My Bank.SYX', data: abc }] });
    expect(b.manifest.originals).toEqual([{ file: 'raw/originals/My Bank.syx', sha256: SHA_ABC, size: 3 }]);
    const back = await readMtlib(new Uint8Array(await (await writeMtlib(b)).arrayBuffer()));
    expect(back.manifest.originals).toEqual(b.manifest.originals);
    expect(Array.from(back.raw.get('raw/originals/My Bank.syx')!)).toEqual([0x61, 0x62, 0x63]);
  });

  test('a kept original whose size or hash differs, outside raw/originals/, missing or named twice is refused', async () => {
    const abc = { name: 'raw/originals/a.syx', data: new TextEncoder().encode('abc') };
    const o = (file: string, size = 3, sha256 = SHA_ABC) => ({ file, sha256, size });
    await expect(readMtlib(await zipWith({ ...good, originals: [o('raw/originals/a.syx')] }, [abc]))).resolves.toBeTruthy();
    await expect(readMtlib(await zipWith({ ...good, originals: [o('raw/originals/a.syx', 4)] }, [abc]))).rejects.toThrow(
      'raw/originals/a.syx in this backup is not the file its manifest describes: its size or fingerprint differs.',
    );
    await expect(readMtlib(await zipWith({ ...good, originals: [o('raw/originals/a.syx', 3, '0'.repeat(64))] }, [abc]))).rejects.toThrow('its size or fingerprint differs');
    await expect(readMtlib(await zipWith({ ...good, originals: [o('raw/a.syx')] }, [{ ...abc, name: 'raw/a.syx' }]))).rejects.toThrow(
      'This backup\'s manifest is damaged: /originals[0]/file: "raw/a.syx" does not match ^raw/originals/[^/]+\\.syx$.',
    );
    await expect(readMtlib(await zipWith({ ...good, originals: [o('raw/originals/b.syx')] }, [abc]))).rejects.toThrow('This backup is missing raw/originals/b.syx.');
    await expect(readMtlib(await zipWith({ ...good, originals: [o('raw/originals/a.syx'), o('raw/originals/a.syx')] }, [abc]))).rejects.toThrow(
      "This backup's manifest is damaged: kept original 2 names a file listed before it (raw/originals/a.syx).",
    );
  });
  test('the schema is strict: an unknown key, a negative size or bank, and a date that can’t be read are refused', async () => {
    const item: ManifestItem = { type: 'program', slot: 1, name: null, size: 3, sha256: SHA_ABC, file: 'raw/program-1.syx' };
    const syx = [{ name: 'raw/program-1.syx', data: new Uint8Array([0xf0, 0xf7]) }];
    await expect(readMtlib(await zipWith({ ...good, items: [item] }, syx))).resolves.toBeTruthy();
    await expect(readMtlib(await zipWith({ ...good, colour: 'red' }))).rejects.toThrow("This backup's manifest is damaged: (root): unknown key colour.");
    await expect(readMtlib(await zipWith({ ...good, items: [{ ...item, extra: 1 }] }, syx))).rejects.toThrow('/items[0]: unknown key extra');
    await expect(readMtlib(await zipWith({ ...good, items: [{ ...item, size: -1 }] }, syx))).rejects.toThrow("This backup's manifest is damaged: /items[0]/size: below 0.");
    await expect(readMtlib(await zipWith({ ...good, failed: [{ type: 'program', slot: 2, bank: -1, reason: 'no answer' }] }))).rejects.toThrow('/failed[0]/bank: below 0');
    await expect(readMtlib(await zipWith({ ...good, created: '2026-12-45T10:00:00Z' }))).rejects.toThrow("This backup's manifest is damaged: its date can’t be read.");
  });
});
