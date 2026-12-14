/**
 * The site's browser storage (Core spec §4.7): one IndexedDB database for every tool, one namespace per tool.
 *
 * All records live in a single object store under the array key [namespace, key]. One store rather than an object
 * store per tool, because adding an object store needs a database version upgrade that every open tab must agree on;
 * with array keys a new tool needs no upgrade, and a namespace's records are one key range (listing, deleting and
 * measuring a tool's space stay cheap). Values are strings (JSON text) or Blobs (stored as they are: IndexedDB keeps a
 * Blob's bytes without a base64 or ArrayBuffer copy); a key holds one kind, read back with the matching function.
 * Each caller puts its own schemaVersion in its records and refuses other versions.
 */

export const STORAGE_DB = 'miditools';
const STORE = 'records';
const DB_VERSION = 1;

/** One namespace per tool, plus the shared shelf. */
export const STORAGE_NAMESPACES = ['score', 'analyzer', 'practice', 'timing', 'librarian', 'toolbox', 'profiles', 'shelf', 'setups'] as const;
export type StorageNamespace = (typeof STORAGE_NAMESPACES)[number];

/**
 * Bookkeeping for export reminders lives under its own first key element, outside every tool's key range, so it is
 * never listed, measured or counted as a record. Per namespace: [META, ns, 'modified'] holds the time of the first
 * change since the last export (absent: nothing changed since), [META, ns, 'exported'] the time of the last export.
 */
const META = '_meta';
const metaKey = (ns: StorageNamespace, k: 'modified' | 'exported') => [META, ns, k];
const metaRange = (ns: StorageNamespace) => IDBKeyRange.bound([META, ns], [META, ns, []]);

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(STORAGE_DB, DB_VERSION);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** One transaction; resolves with the result of the request op returns (or of each, for an array). */
async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest | IDBRequest[] | null): Promise<T> {
  const conn = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = conn.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve((Array.isArray(req) ? req.map((r) => r.result) : (req?.result ?? undefined)) as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    conn.close();
  }
}

/**
 * There is not enough free space for the Blobs being written; nothing was written. `needed` is the Blobs' bytes,
 * `free` what the browser said was left (quota minus usage), NaN when the browser did not say.
 */
export class StorageFullError extends Error {
  constructor(readonly needed: number, readonly free: number) {
    const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`;
    super(
      Number.isNaN(free)
        ? `Not enough storage space: saving needs ${mb(needed)} and the browser ran out of room. Delete or export something and try again.`
        : `Not enough storage space: saving needs ${mb(needed)} but only ${mb(free)} is free. Delete or export something and try again.`,
    );
    this.name = 'StorageFullError';
  }
}

const storageApi = (): StorageManager | undefined => (typeof navigator === 'undefined' ? undefined : navigator.storage);

/** Free bytes for the site (quota minus usage, at least 0); NaN where the browser does not say. */
async function freeBytes(): Promise<number> {
  const st = storageApi();
  if (!st?.estimate) return NaN;
  try {
    const e = await st.estimate();
    if (e.quota === undefined) return NaN;
    return Math.max(0, e.quota - (e.usage ?? 0));
  } catch {
    return NaN;
  }
}

let persistAsked = false;

/**
 * Before a write that puts Blobs: once per page, ask the browser to keep the site's data (Blobs are what the user
 * can least afford to lose; asking first may also raise the quota the estimate reports), then refuse up front when the
 * estimate leaves less room than the Blobs need. Without an estimate the write goes ahead; the commit decides.
 */
async function prepareBlobWrite(needed: number): Promise<void> {
  if (!persistAsked) {
    persistAsked = true;
    await requestPersistence();
  }
  const free = await freeBytes();
  if (free < needed) throw new StorageFullError(needed, free);
}

/** run() for a write that puts `needed` Blob bytes: a QuotaExceededError from the commit becomes StorageFullError. */
async function runBlobWrite(needed: number, op: (store: IDBObjectStore) => IDBRequest | IDBRequest[] | null): Promise<void> {
  await prepareBlobWrite(needed);
  try {
    await run('readwrite', op);
  } catch (e) {
    if ((e as { name?: unknown } | null)?.name === 'QuotaExceededError') throw new StorageFullError(needed, await freeBytes());
    throw e;
  }
}

/** The key range of one namespace: [ns] sorts before every [ns, key], and [ns, []] after (arrays sort after strings). */
const range = (ns: StorageNamespace) => IDBKeyRange.bound([ns], [ns, []]);

/** Store a string; rejects when storage is unavailable (private mode). */
export async function storePut(ns: StorageNamespace, key: string, value: string): Promise<void> {
  await run('readwrite', (s) => (stampModified(s, ns), s.put(value, [ns, key])));
}

/**
 * Store a Blob as it is. Asks for persistent storage on the page's first Blob write; throws StorageFullError, having
 * written nothing, when the estimate or the commit says there is no room.
 */
export async function storePutBlob(ns: StorageNamespace, key: string, blob: Blob): Promise<void> {
  if (!(blob instanceof Blob)) throw new Error(`storePutBlob: ${ns}/${key} is not a Blob`);
  await runBlobWrite(blob.size, (s) => (stampModified(s, ns), s.put(blob, [ns, key])));
}

/**
 * Puts and deletes in one namespace in one transaction: every one lands or none does, so another tab or an
 * interruption sees the records before or after, never half. A key both put and deleted is refused (the order would
 * decide), as is a value that is neither a string nor a Blob; both before anything is written. Empty ops write
 * nothing, not even the changed mark. Rejects, having written nothing, when the transaction fails; with Blobs among
 * the puts it does what storePutBlob does about persistence and space.
 */
export async function storeWrite(ns: StorageNamespace, ops: { put?: Record<string, string | Blob>; delete?: string[] }): Promise<void> {
  const puts = Object.entries(ops.put ?? {});
  const deletes = ops.delete ?? [];
  const both = deletes.filter((k) => Object.hasOwn(ops.put ?? {}, k));
  if (both.length) throw new Error(`storeWrite: ${both.join(', ')} both put and deleted`);
  const bad = puts.filter(([, v]) => typeof v !== 'string' && !(v instanceof Blob)).map(([k]) => k);
  if (bad.length) throw new Error(`storeWrite: ${bad.join(', ')} neither a string nor a Blob`);
  if (!puts.length && !deletes.length) return;
  const op = (s: IDBObjectStore) => {
    stampModified(s, ns);
    for (const k of deletes) s.delete([ns, k]);
    return puts.map(([k, v]) => s.put(v, [ns, k]));
  };
  const blobs = puts.filter(([, v]) => v instanceof Blob);
  if (blobs.length) await runBlobWrite(blobs.reduce((n, [, v]) => n + (v as Blob).size, 0), op);
  else await run('readwrite', op);
}

/** Read a string, undefined when absent; throws when the key holds a Blob, rejects when storage is unavailable. */
export async function storeGet(ns: StorageNamespace, key: string): Promise<string | undefined> {
  const v = await run<unknown>('readonly', (s) => s.get([ns, key]));
  if (v instanceof Blob) throw new Error(`storeGet: ${ns}/${key} holds a Blob; read it with storeGetBlob`);
  return v as string | undefined;
}

/** Read a Blob, undefined when absent; throws when the key holds a string, rejects when storage is unavailable. */
export async function storeGetBlob(ns: StorageNamespace, key: string): Promise<Blob | undefined> {
  const v = await run<unknown>('readonly', (s) => s.get([ns, key]));
  if (v !== undefined && !(v instanceof Blob)) throw new Error(`storeGetBlob: ${ns}/${key} holds a string; read it with storeGet`);
  return v;
}

/** Remove a key; removing an absent key is not an error. */
export async function storeDelete(ns: StorageNamespace, key: string): Promise<void> {
  await run('readwrite', (s) => (stampModified(s, ns), s.delete([ns, key])));
}

/** The keys of one namespace, in sort order. */
export async function storeKeys(ns: StorageNamespace): Promise<string[]> {
  const keys = await run<IDBValidKey[]>('readonly', (s) => s.getAllKeys(range(ns)));
  return keys.map((k) => (k as [string, string])[1]);
}

/**
 * Marks the namespace changed, in the caller's transaction. A blind put (no read) so a save costs one extra put;
 * only the stamp's presence matters, so rewriting it on every save is harmless. noteExport removes it.
 */
function stampModified(s: IDBObjectStore, ns: StorageNamespace) {
  s.put(Date.now(), metaKey(ns, 'modified'));
}

/** Records and bytes (UTF-8 size of the stored strings, size of the Blobs) per namespace, every namespace listed, in one transaction. */
export async function namespaceUsage(): Promise<{ ns: StorageNamespace; records: number; bytes: number }[]> {
  const all = await run<unknown[][]>('readonly', (s) => STORAGE_NAMESPACES.map((ns) => s.getAll(range(ns))));
  return STORAGE_NAMESPACES.map((ns, i) => ({
    ns,
    records: all[i]!.length,
    bytes: all[i]!.reduce<number>((sum, v) => sum + (v instanceof Blob ? v.size : new Blob([String(v)]).size), 0),
  }));
}

/** Deletes every record of one namespace (one key-range delete) and its reminder bookkeeping; others stay. */
export async function clearNamespace(ns: StorageNamespace): Promise<void> {
  await run('readwrite', (s) => [s.delete(range(ns)), s.delete(metaRange(ns))]);
}

/** The browser's figure for the whole site (all tools, plus caches); null where the browser does not say. */
export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
  const st = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!st?.estimate) return null;
  try {
    const e = await st.estimate();
    const persisted = st.persisted ? await st.persisted() : false;
    return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
  } catch {
    return null;
  }
}

/** Asks the browser not to clear the site's storage under pressure; true when granted. Never rejects. */
export async function requestPersistence(): Promise<boolean> {
  const st = storageApi();
  try {
    return st?.persist ? await st.persist() : false;
  } catch {
    return false;
  }
}

/** Records that a tool's data was just exported or downloaded: changes so far are now safe outside the browser. */
export async function noteExport(ns: StorageNamespace): Promise<void> {
  await run('readwrite', (s) => [s.put(new Date().toISOString(), metaKey(ns, 'exported')), s.delete(metaKey(ns, 'modified'))]);
}

export interface ExportReminder {
  /** Show a reminder: records changed since the last export, and that export is older than `after` days or never happened. */
  due: boolean;
  /** ISO time of the last export, null when never exported. */
  lastExport: string | null;
  /** Records exist that were changed (or never exported) since the last export. */
  changedSince: boolean;
}

/** Whether to remind the user to export a tool's data; `after` defaults to 7 days. */
export async function exportReminder(ns: StorageNamespace, { after = 7 }: { after?: number } = {}): Promise<ExportReminder> {
  const [keys, modified, exported] = await run<[IDBValidKey[], number | undefined, string | undefined]>('readonly', (s) => [
    s.getAllKeys(range(ns)),
    s.get(metaKey(ns, 'modified')),
    s.get(metaKey(ns, 'exported')),
  ]);
  const lastExport = exported ?? null;
  const changedSince = keys.length > 0 && (lastExport === null || modified !== undefined);
  const stale = lastExport === null || Date.now() - Date.parse(lastExport) >= after * 86_400_000;
  return { due: changedSince && stale, lastExport, changedSince };
}
