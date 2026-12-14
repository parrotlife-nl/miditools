/**
 * The library in browser storage (a fake IndexedDB): order, note and tags, delete, and records it can't load, told
 * apart as another version or damaged.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { storePut } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { deleteBackup, listBackups, loadBackup, parseTags, saveBackup, updateBackup } from '../src/library';
import { makeBackup } from '../src/mtlib';
import { SLOT2_DATA, SLOT2_DUMP } from './helpers';

const DEVICE = { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' };

const backup = (created: string, n: number) =>
  makeBackup({ created, device: DEVICE, route: 'sysex', done: [{ type: 'program', slot: n, name: 'BASS 01', data: Uint8Array.from(SLOT2_DATA), raw: Uint8Array.from(SLOT2_DUMP) }], failed: [] });

describe('library', () => {
  beforeEach(() => {
    installFakeIndexedDB();
  });

  test('backups newest first; note and tags edited; raw files read back byte for byte', async () => {
    const older = await saveBackup(await backup('2026-12-14T10:00:00.000Z', 1));
    const newer = await saveBackup(await backup('2026-12-14T12:00:00.000Z', 2));
    const list = await listBackups();
    expect(list.entries.map((e) => e.id)).toEqual([newer, older]);
    expect([list.otherVersion, list.damaged]).toEqual([0, 0]);
    await updateBackup(older, { note: 'before firmware 3.0', tags: parseTags('gig set, , old ,gig set') });
    const loaded = await loadBackup(older);
    if (!('backup' in loaded)) throw new Error('not loaded');
    expect(loaded.backup.manifest.note).toBe('before firmware 3.0');
    expect(loaded.backup.manifest.tags).toEqual(['gig set', 'old']);
    expect(Array.from(loaded.backup.raw.get('raw/program-1.syx')!)).toEqual(SLOT2_DUMP);
  });

  test('another version and a damaged record are counted apart, and opening one says which', async () => {
    await saveBackup(await backup('2026-12-14T10:00:00.000Z', 1));
    await storePut('librarian', 'meta:old', JSON.stringify({ schemaVersion: 0, manifest: {} }));
    await storePut('librarian', 'meta:broken', '{"schemaVersion": 1, "manif');
    await storePut('librarian', 'meta:wrong', JSON.stringify({ schemaVersion: 1, manifest: { app: 'miditools' } }));
    const list = await listBackups();
    expect(list.entries).toHaveLength(1);
    expect(list.otherVersion).toBe(1);
    expect(list.damaged).toBe(2);
    expect(await loadBackup('old')).toEqual({ problem: 'other-version' });
    expect(await loadBackup('broken')).toEqual({ problem: 'damaged' });
    expect(await loadBackup('nothing')).toEqual({ problem: 'missing' });
  });

  test('a damaged raw record is damaged, not a thrown error', async () => {
    const id = await saveBackup(await backup('2026-12-14T10:00:00.000Z', 1));
    await storePut('librarian', `raw:${id}`, 'not json');
    expect(await loadBackup(id)).toEqual({ problem: 'damaged' });
    await storePut('librarian', `raw:${id}`, JSON.stringify({ schemaVersion: 1, files: {} }));
    expect(await loadBackup(id)).toEqual({ problem: 'damaged' });
  });

  test('editing a backup that is gone fails with a message', async () => {
    await expect(updateBackup('nothing', { note: 'x' })).rejects.toThrow('This backup is no longer in the library.');
  });

  test('delete removes the backup and its raw files', async () => {
    const keep = await saveBackup(await backup('2026-12-14T10:00:00.000Z', 1));
    const gone = await saveBackup(await backup('2026-12-14T11:00:00.000Z', 2));
    await deleteBackup(gone);
    expect((await listBackups()).entries.map((e) => e.id)).toEqual([keep]);
    expect(await loadBackup(gone)).toEqual({ problem: 'missing' });
  });
});
