/**
 * Deleting a backup when the browser refuses the second of its two deletes: what is left must still be listed (and
 * open as damaged, so it can be deleted again), never raw files that nothing lists.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

const calls: string[] = [];
let failMeta = false;

vi.mock('@miditools/core', async (original) => {
  const core = await original<typeof import('@miditools/core')>();
  return {
    ...core,
    storeDelete: async (ns: Parameters<typeof core.storeDelete>[0], key: string) => {
      calls.push(key.split(':')[0]!);
      if (failMeta && key.startsWith('meta:')) throw new Error('refused');
      return core.storeDelete(ns, key);
    },
  };
});

const { deleteBackup, listBackups, loadBackup, saveBackup } = await import('../src/library');
const { makeBackup } = await import('../src/mtlib');

describe('delete', () => {
  beforeEach(() => {
    installFakeIndexedDB();
    calls.length = 0;
    failMeta = false;
  });

  const backup = () =>
    makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' }, route: 'sysex', done: [{ type: 'program', slot: 1, name: 'X', data: new Uint8Array([1]), raw: new Uint8Array([0xf0, 0xf7]) }], failed: [] });

  test('the data first (raw files or a card backup\'s archive), then the listed record', async () => {
    await deleteBackup(await saveBackup(await backup()));
    expect(calls).toEqual(['raw', 'zip', 'meta']);
  });

  test('a failed last delete leaves a listed backup that opens as damaged, not unlisted raw files', async () => {
    const id = await saveBackup(await backup());
    failMeta = true;
    await expect(deleteBackup(id)).rejects.toThrow('refused');
    expect((await listBackups()).entries.map((e) => e.id)).toEqual([id]);
    expect(await loadBackup(id)).toEqual({ problem: 'damaged' });
    failMeta = false;
    await deleteBackup(id);
    expect((await listBackups()).entries).toEqual([]);
  });
});
