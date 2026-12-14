/**
 * The site's browser storage (Core spec §4.7): one IndexedDB database for every tool, one namespace per tool.
 *
 * All records live in a single object store under the array key [namespace, key]. One store rather than an object
 * store per tool, because adding an object store needs a database version upgrade that every open tab must agree on;
 * with array keys a new tool needs no upgrade, and a namespace's records are one key range (listing, deleting and
 * measuring a tool's space stay cheap). Values are strings (JSON text); each caller puts its own schemaVersion in
 * its records and refuses other versions.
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

/** The key range of one namespace: [ns] sorts before every [ns, key], and [ns, []] after (arrays sort after strings). */
const range = (ns: StorageNamespace) => IDBKeyRange.bound([ns], [ns, []]);

/** Store a string; rejects when storage is unavailable (private mode). */
export async function storePut(ns: StorageNamespace, key: string, value: string): Promise<void> {
  await run('readwrite', (s) => (stampModified(s, ns), s.put(value, [ns, key])));
}

/**
 * Puts and deletes in one namespace in one transaction: every one lands or none does, so another tab or an
 * interruption sees the records before or after, never half. A key both put and deleted is refused (the order would
 * decide), as is a value that isn't a string; both before anything is written. Empty ops write nothing, not even
 * the changed mark. Rejects, having written nothing, when the transaction fails.
 */
export async function storeWrite(ns: StorageNamespace, ops: { put?: Record<string, string>; delete?: string[] }): Promise<void> {
  const puts = Object.entries(ops.put ?? {});
  const deletes = ops.delete ?? [];
  const both = deletes.filter((k) => Object.hasOwn(ops.put ?? {}, k));
  if (both.length) throw new Error(`storeWrite: ${both.join(', ')} both put and deleted`);
  const bad = puts.filter(([, v]) => typeof v !== 'string').map(([k]) => k);
  if (bad.length) throw new Error(`storeWrite: ${bad.join(', ')} not a string`);
  if (!puts.length && !deletes.length) return;
  await run('readwrite', (s) => {
    stampModified(s, ns);
    for (const k of deletes) s.delete([ns, k]);
    return puts.map(([k, v]) => s.put(v, [ns, k]));
  });
}

/** Read a string, undefined when absent; rejects when storage is unavailable. */
export function storeGet(ns: StorageNamespace, key: string): Promise<string | undefined> {
  return run('readonly', (s) => s.get([ns, key]));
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

/** Records and bytes (UTF-8 size of the stored strings) per namespace, every namespace listed, in one transaction. */
export async function namespaceUsage(): Promise<{ ns: StorageNamespace; records: number; bytes: number }[]> {
  const all = await run<unknown[][]>('readonly', (s) => STORAGE_NAMESPACES.map((ns) => s.getAll(range(ns))));
  return STORAGE_NAMESPACES.map((ns, i) => ({
    ns,
    records: all[i]!.length,
    bytes: all[i]!.reduce<number>((sum, v) => sum + new Blob([String(v)]).size, 0),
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
  const st = typeof navigator === 'undefined' ? undefined : navigator.storage;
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
