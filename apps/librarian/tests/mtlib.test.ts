/**
 * The .mtlib backup file, compare, and the library in browser storage (a fake IndexedDB). Expected values by hand.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { storePut, unzipFiles, zipFiles } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import type { BackedUpSlot } from '../src/backup';
import { changeCounts, compareBackups } from '../src/compare';
import { listBackups, loadBackup, parseTags, saveBackup, updateBackup } from '../src/library';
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
    expect(m.profileVersion).toBeUndefined();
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
    const b = await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: DEVICE, profileVersion: '2026-12-13', route: 'sysex', done: [slot(2, SLOT2_DATA, SLOT2_DUMP, 'BASS 01')], failed: [], note: 'before firmware 3.0' });
    const blob = await writeMtlib(b);
    const names = (await unzipFiles(blob)).map((f) => f.name).sort();
    expect(names).toEqual(['manifest.json', 'raw/program-2.syx']);
    const back = await readMtlib(new Uint8Array(await blob.arrayBuffer()));
    expect(back.manifest).toEqual(b.manifest);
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
});

describe('compare', () => {
  const item = (n: number, sha: string, name: string): ManifestItem => ({ type: 'program', slot: n, name, size: 3, sha256: sha.repeat(64), file: `raw/program-${n}.syx` });

  test('slot by slot: same, changed, added and emptied', () => {
    const older = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass'), item(2, 'c', 'Lead')] };
    const newer = { items: [item(3, 'd', 'Bell'), item(1, 'e', 'Bass 2'), item(0, 'a', 'Pad')] };
    const rows = compareBackups(older, newer);
    expect(rows).toEqual([
      { type: 'program', slot: 0, change: 'same', before: 'Pad', after: 'Pad' },
      { type: 'program', slot: 1, change: 'changed', before: 'Bass', after: 'Bass 2' },
      { type: 'program', slot: 2, change: 'removed', before: 'Lead' },
      { type: 'program', slot: 3, change: 'added', after: 'Bell' },
    ]);
    expect(changeCounts(rows)).toEqual({ same: 1, changed: 1, added: 1, removed: 1 });
  });

  test('a renamed slot with the same data is the same; banks are told apart', () => {
    const a = { items: [{ ...item(0, 'a', 'Pad'), bank: 0 }, { ...item(0, 'b', 'Keys'), bank: 1 }] };
    const b = { items: [{ ...item(0, 'a', 'Pad'), bank: 0 }, { ...item(0, 'c', 'Keys'), bank: 1 }] };
    expect(compareBackups(a, b).map((r) => [r.bank, r.change])).toEqual([[0, 'same'], [1, 'changed']]);
  });
});

describe('library', () => {
  beforeEach(() => {
    installFakeIndexedDB();
  });

  const backup = (created: string, n: number) => makeBackup({ created, device: DEVICE, route: 'sysex', done: [slot(n, SLOT2_DATA, SLOT2_DUMP, 'BASS 01')], failed: [] });

  test('backups newest first; note and tags edited; raw files read back byte for byte', async () => {
    const older = await saveBackup(await backup('2026-12-14T10:00:00.000Z', 1));
    const newer = await saveBackup(await backup('2026-12-14T12:00:00.000Z', 2));
    const list = await listBackups();
    expect(list.entries.map((e) => e.id)).toEqual([newer, older]);
    expect(list.skipped).toBe(0);
    await updateBackup(older, { note: 'before firmware 3.0', tags: parseTags('gig set, , old ,gig set') });
    const loaded = await loadBackup(older);
    expect(loaded!.manifest.note).toBe('before firmware 3.0');
    expect(loaded!.manifest.tags).toEqual(['gig set', 'old']);
    expect(Array.from(loaded!.raw.get('raw/program-1.syx')!)).toEqual(SLOT2_DUMP);
  });

  test('a record of another version is not loaded, and counted', async () => {
    await saveBackup(await backup('2026-12-14T10:00:00.000Z', 1));
    await storePut('librarian', 'meta:old', JSON.stringify({ schemaVersion: 0, manifest: {} }));
    const list = await listBackups();
    expect(list.entries).toHaveLength(1);
    expect(list.skipped).toBe(1);
    expect(await loadBackup('old')).toBeNull();
  });
});
