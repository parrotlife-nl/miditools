import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORAGE_DB,
  StorageFullError,
  STORAGE_NAMESPACES,
  clearNamespace,
  exportReminder,
  namespaceUsage,
  noteExport,
  requestPersistence,
  storageEstimate,
  storeDelete,
  storeGet,
  storeGetBlob,
  storeKeys,
  storePut,
  storePutBlob,
  storeWrite,
} from '@miditools/core';
import { installFakeIndexedDB, type FakeIndexedDB } from '../../../tests/fake-indexeddb';

let fake: FakeIndexedDB;
beforeEach(() => {
  fake = installFakeIndexedDB();
});

describe('shared storage', () => {
  it('puts, gets, overwrites and deletes a string', async () => {
    expect(await storeGet('score', 'current')).toBeUndefined();
    await storePut('score', 'current', 'a');
    expect(await storeGet('score', 'current')).toBe('a');
    await storePut('score', 'current', 'b');
    expect(await storeGet('score', 'current')).toBe('b');
    await storeDelete('score', 'current');
    expect(await storeGet('score', 'current')).toBeUndefined();
    await storeDelete('score', 'current');
  });

  it('lists the keys of a namespace in sort order', async () => {
    await storePut('timing', 'run:b', '1');
    await storePut('timing', 'run:a', '2');
    await storePut('timing', 'setups', '3');
    expect(await storeKeys('timing')).toEqual(['run:a', 'run:b', 'setups']);
    expect(await storeKeys('practice')).toEqual([]);
  });

  it('keeps namespaces apart, including keys that look like another namespace', async () => {
    await storePut('score', 'k', 'score');
    await storePut('toolbox', 'k', 'toolbox');
    await storePut('shelf', 'score', 'x');
    expect(await storeGet('score', 'k')).toBe('score');
    expect(await storeGet('toolbox', 'k')).toBe('toolbox');
    expect(await storeKeys('score')).toEqual(['k']);
    expect(await storeKeys('shelf')).toEqual(['score']);
    await storeDelete('score', 'k');
    expect(await storeGet('toolbox', 'k')).toBe('toolbox');
  });

  it('uses one database for the whole site', async () => {
    await storePut('score', 'a', '1');
    await storePut('timing', 'a', '1');
    expect([...fake.databases.keys()]).toEqual([STORAGE_DB]);
    expect(STORAGE_DB).toBe('miditools');
  });

  it('rejects when storage is unavailable', async () => {
    fake.failOpen = true;
    await expect(storePut('score', 'a', '1')).rejects.toThrow();
    await expect(storeGet('score', 'a')).rejects.toThrow();
  });
});

describe('storage view and export reminders', () => {
  afterEach(() => vi.useRealTimers());
  const DAY = 86_400_000;

  it('measures records and UTF-8 bytes per namespace, every namespace listed', async () => {
    await storePut('timing', 'a', 'abc');
    await storePut('timing', 'b', 'é');
    await storePut('score', 'current', 'x'.repeat(10));
    const u = await namespaceUsage();
    expect(u.map((x) => x.ns)).toEqual([...STORAGE_NAMESPACES]);
    expect(u.find((x) => x.ns === 'timing')).toEqual({ ns: 'timing', records: 2, bytes: 5 });
    expect(u.find((x) => x.ns === 'score')).toEqual({ ns: 'score', records: 1, bytes: 10 });
    expect(u.find((x) => x.ns === 'shelf')).toEqual({ ns: 'shelf', records: 0, bytes: 0 });
  });

  it('does not count the change stamp or export time as records or usage', async () => {
    await storePut('timing', 'a', 'abc');
    await noteExport('timing');
    await storePut('timing', 'b', 'd');
    expect(await storeKeys('timing')).toEqual(['a', 'b']);
    const u = await namespaceUsage();
    expect(u.reduce((s, x) => s + x.records, 0)).toBe(2);
    expect(u.reduce((s, x) => s + x.bytes, 0)).toBe(4);
  });

  it('clears one namespace and leaves the others alone', async () => {
    await storePut('timing', 'a', '1');
    await storePut('timing', 'b', '2');
    await storePut('score', 'current', '3');
    await storePut('toolbox', 'recipes', '4');
    await clearNamespace('timing');
    expect(await storeKeys('timing')).toEqual([]);
    expect(await storeKeys('score')).toEqual(['current']);
    expect(await storeGet('toolbox', 'recipes')).toBe('4');
    expect(await exportReminder('timing')).toEqual({ due: false, lastExport: null, changedSince: false });
  });

  it('is not due with nothing saved, due when saved and never exported', async () => {
    expect(await exportReminder('timing')).toEqual({ due: false, lastExport: null, changedSince: false });
    await storePut('timing', 'run:1', '{}');
    expect(await exportReminder('timing')).toEqual({ due: true, lastExport: null, changedSince: true });
  });

  it('is not due right after an export, nor after a week without changes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    await storePut('timing', 'run:1', '{}');
    await noteExport('timing');
    expect(await exportReminder('timing')).toEqual({ due: false, lastExport: '2026-01-01T12:00:00.000Z', changedSince: false });
    vi.setSystemTime(Date.now() + 30 * DAY);
    expect((await exportReminder('timing')).due).toBe(false);
  });

  it('is due again once changes since the export are older than `after` days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    await storePut('timing', 'run:1', '{}');
    await noteExport('timing');
    await storePut('timing', 'run:2', '{}');
    expect(await exportReminder('timing')).toMatchObject({ due: false, changedSince: true });
    vi.setSystemTime(Date.now() + 6 * DAY);
    expect((await exportReminder('timing')).due).toBe(false);
    expect((await exportReminder('timing', { after: 5 })).due).toBe(true);
    vi.setSystemTime(Date.now() + 1 * DAY);
    expect((await exportReminder('timing')).due).toBe(true);
    await noteExport('timing');
    expect((await exportReminder('timing')).due).toBe(false);
  });

  it('counts a delete as a change, and keeps namespaces apart', async () => {
    await storePut('timing', 'run:1', '{}');
    await storePut('timing', 'run:2', '{}');
    await storePut('score', 'current', '{}');
    await noteExport('timing');
    await noteExport('score');
    await storeDelete('timing', 'run:1');
    expect((await exportReminder('timing')).changedSince).toBe(true);
    expect((await exportReminder('score')).changedSince).toBe(false);
  });

  it('a browser that rejects the persistence request gives false, not an error', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis.navigator, 'storage');
    Object.defineProperty(globalThis.navigator, 'storage', {
      value: { persist: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
      configurable: true,
    });
    try {
      expect(await requestPersistence()).toBe(false);
    } finally {
      if (saved) Object.defineProperty(globalThis.navigator, 'storage', saved);
      else delete (globalThis.navigator as { storage?: unknown }).storage;
    }
  });

  it('reports no estimate where the browser has none, and never rejects on persistence', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis.navigator, 'storage');
    Object.defineProperty(globalThis.navigator, 'storage', { value: undefined, configurable: true });
    try {
      expect(await storageEstimate()).toBeNull();
      expect(await requestPersistence()).toBe(false);
    } finally {
      if (saved) Object.defineProperty(globalThis.navigator, 'storage', saved);
    }
  });
});

describe('storeWrite', () => {
  const changed = (ns: string) => fake.databases.get(STORAGE_DB)!.stores.get('records')!.has(JSON.stringify(['_meta', ns, 'modified']));
  const seed = async () => {
    await storePut('practice', 'sum:1', 's0');
    await storePut('practice', 'full:0', 'f0');
    await noteExport('practice');
  };

  it('puts and deletes in one call, and marks the namespace changed', async () => {
    await seed();
    expect(changed('practice')).toBe(false);
    await storeWrite('practice', { put: { 'sum:1': 's1', 'full:1': 'f1' }, delete: ['full:0', 'absent'] });
    expect(await storeKeys('practice')).toEqual(['full:1', 'sum:1']);
    expect(await storeGet('practice', 'sum:1')).toBe('s1');
    expect(await storeGet('practice', 'full:1')).toBe('f1');
    expect(changed('practice')).toBe(true);
  });

  it('writes nothing when the transaction fails: no put, no delete, no changed mark', async () => {
    await seed();
    // 's0' and 'f0' hold 4 characters. Afterwards 's1' and 100 f's would hold 102, over the 50 allowed; the delete and
    // the first put alone would fit, so writing them one by one would leave half the change.
    fake.quota = 50;
    await expect(storeWrite('practice', { put: { 'sum:1': 's1', 'full:1': 'f'.repeat(100) }, delete: ['full:0'] })).rejects.toThrow(/QuotaExceededError/);
    expect(await storeKeys('practice')).toEqual(['full:0', 'sum:1']);
    expect(await storeGet('practice', 'sum:1')).toBe('s0');
    expect(await storeGet('practice', 'full:0')).toBe('f0');
    expect(changed('practice')).toBe(false);
  });

  it('empty ops write nothing, not even the changed mark', async () => {
    await seed();
    await storeWrite('practice', {});
    await storeWrite('practice', { put: {}, delete: [] });
    expect(await storeKeys('practice')).toEqual(['full:0', 'sum:1']);
    expect(changed('practice')).toBe(false);
  });

  it('refuses a key both put and deleted, and a value that is not a string, writing nothing', async () => {
    await seed();
    await expect(storeWrite('practice', { put: { 'full:0': 'x' }, delete: ['full:0'] })).rejects.toThrow('storeWrite: full:0 both put and deleted');
    await expect(storeWrite('practice', { put: { 'sum:1': 's1', n: 5 as unknown as string } })).rejects.toThrow('storeWrite: n neither a string nor a Blob');
    expect(await storeGet('practice', 'sum:1')).toBe('s0');
    expect(await storeGet('practice', 'full:0')).toBe('f0');
    expect(changed('practice')).toBe(false);
  });

  it('another namespace is untouched', async () => {
    await storePut('score', 'current', 'a');
    await storeWrite('practice', { put: { k: 'v' }, delete: ['current'] });
    expect(await storeGet('score', 'current')).toBe('a');
  });
});

describe('Blob values', () => {
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis.navigator, 'storage');
  /** Stands in for navigator.storage: an estimate (null: the browser has none) and a counted persist. */
  function stubStorage(estimate: { quota: number; usage: number } | null) {
    const calls = { persist: 0, estimate: 0 };
    const value: Record<string, unknown> = {
      persist: async () => (calls.persist++, true),
    };
    if (estimate) value.estimate = async () => (calls.estimate++, estimate);
    Object.defineProperty(globalThis.navigator, 'storage', { value, configurable: true });
    return calls;
  }
  afterEach(() => {
    if (savedStorage) Object.defineProperty(globalThis.navigator, 'storage', savedStorage);
    else delete (globalThis.navigator as { storage?: unknown }).storage;
  });
  const bytes = (n: number, from = 0) => Uint8Array.from({ length: n }, (_, i) => (from + i) & 0xff);
  const read = async (b: Blob) => [...new Uint8Array(await b.arrayBuffer())];

  it('round-trips a Blob with the same bytes and type', async () => {
    stubStorage({ quota: 1000, usage: 0 });
    await storePutBlob('librarian', 'take:1', new Blob([Uint8Array.of(0xf0, 0x42, 0x30, 0xf7)], { type: 'application/octet-stream' }));
    const back = await storeGetBlob('librarian', 'take:1');
    expect(back).toBeInstanceOf(Blob);
    expect(back!.type).toBe('application/octet-stream');
    expect(await read(back!)).toEqual([0xf0, 0x42, 0x30, 0xf7]);
    expect(await storeGetBlob('librarian', 'absent')).toBeUndefined();
  });

  it('storeWrite puts a manifest string and two Blobs in one transaction', async () => {
    stubStorage({ quota: 1000, usage: 0 });
    await storeWrite('librarian', { put: { manifest: '{"n":2}', 'f:a': new Blob([bytes(3)]), 'f:b': new Blob([bytes(5, 10)]) } });
    expect(await storeKeys('librarian')).toEqual(['f:a', 'f:b', 'manifest']);
    expect(await storeGet('librarian', 'manifest')).toBe('{"n":2}');
    expect(await read((await storeGetBlob('librarian', 'f:a'))!)).toEqual([0, 1, 2]);
    expect(await read((await storeGetBlob('librarian', 'f:b'))!)).toEqual([10, 11, 12, 13, 14]);
  });

  it('storeWrite over the quota writes nothing and says the storage is full', async () => {
    stubStorage({ quota: 1000, usage: 0 });
    await storePut('librarian', 'manifest', 'old');
    // 'old' is 3 units; the new manifest (3) and Blobs of 4 and 6 bytes make 13, over the 12 allowed.
    fake.quota = 12;
    const err = await storeWrite('librarian', { put: { manifest: 'new', 'f:a': new Blob([bytes(4)]), 'f:b': new Blob([bytes(6)]) } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFullError);
    expect(err).toMatchObject({ needed: 10, free: 1000 });
    expect(await storeKeys('librarian')).toEqual(['manifest']);
    expect(await storeGet('librarian', 'manifest')).toBe('old');
  });

  it('refuses up front when the estimate leaves less room than the Blob needs, without opening the database', async () => {
    stubStorage({ quota: 110, usage: 100 });
    const open = vi.spyOn(fake, 'open');
    const err = await storePutBlob('librarian', 'take:1', new Blob([bytes(20)])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFullError);
    expect(err).toMatchObject({ name: 'StorageFullError', needed: 20, free: 10 });
    expect(open).not.toHaveBeenCalled();
    const err2 = await storeWrite('librarian', { put: { m: 'x', b: new Blob([bytes(20)]) } }).catch((e: unknown) => e);
    expect(err2).toMatchObject({ needed: 20, free: 10 });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
    expect(await storeKeys('librarian')).toEqual([]);
  });

  it('a QuotaExceededError while committing Blobs becomes StorageFullError, free from a fresh estimate', async () => {
    const calls = stubStorage({ quota: 100, usage: 40 });
    fake.quota = 10;
    const err = await storePutBlob('librarian', 'take:1', new Blob([bytes(20)])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFullError);
    expect(err).toMatchObject({ needed: 20, free: 60 });
    expect(calls.estimate).toBe(2);
    expect(await storeKeys('librarian')).toEqual([]);
  });

  it('without an estimate it skips the pre-check; a failed commit gives free NaN', async () => {
    stubStorage(null);
    await storePutBlob('librarian', 'ok', new Blob([bytes(5)]));
    fake.quota = 10;
    const err = await storePutBlob('librarian', 'big', new Blob([bytes(20)])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageFullError);
    expect((err as StorageFullError).needed).toBe(20);
    expect((err as StorageFullError).free).toBeNaN();
    expect(await storeKeys('librarian')).toEqual(['ok']);
  });

  it('asks for persistence once per page, on the first Blob write, never for strings', async () => {
    vi.resetModules();
    const core = await import('@miditools/core');
    const calls = stubStorage({ quota: 1000, usage: 0 });
    await core.storePut('librarian', 's', 'x');
    await core.storeWrite('librarian', { put: { t: 'y' } });
    expect(calls.persist).toBe(0);
    await core.storePutBlob('librarian', 'a', new Blob([bytes(2)]));
    await core.storeWrite('librarian', { put: { b: new Blob([bytes(2)]) } });
    expect(calls.persist).toBe(1);
  });

  it('a key holds one kind: each read refuses the other kind', async () => {
    stubStorage({ quota: 1000, usage: 0 });
    await storePut('librarian', 'text', 'hello');
    await storePutBlob('librarian', 'blob', new Blob([bytes(2)]));
    await expect(storeGet('librarian', 'blob')).rejects.toThrow('storeGet: librarian/blob holds a Blob; read it with storeGetBlob');
    await expect(storeGetBlob('librarian', 'text')).rejects.toThrow('storeGetBlob: librarian/text holds a string; read it with storeGet');
  });

  it('namespaceUsage counts a Blob by its size', async () => {
    stubStorage({ quota: 1000, usage: 0 });
    await storePut('librarian', 'm', 'é');
    await storePutBlob('librarian', 'b', new Blob([bytes(300)]));
    expect((await namespaceUsage()).find((x) => x.ns === 'librarian')).toEqual({ ns: 'librarian', records: 2, bytes: 302 });
  });

  it('storeDelete and clearNamespace remove Blob records', async () => {
    stubStorage({ quota: 1000, usage: 0 });
    await storePutBlob('librarian', 'a', new Blob([bytes(2)]));
    await storePutBlob('librarian', 'b', new Blob([bytes(2)]));
    await storePutBlob('librarian', 'c', new Blob([bytes(2)]));
    await storeDelete('librarian', 'a');
    expect(await storeKeys('librarian')).toEqual(['b', 'c']);
    await clearNamespace('librarian');
    expect(await storeKeys('librarian')).toEqual([]);
    expect(await storeGetBlob('librarian', 'b')).toBeUndefined();
  });
});
