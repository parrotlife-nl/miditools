/**
 * Local storage of runs (Timing §11), in Timing's namespace of the site's shared storage (Core spec §4.7); setups are
 * core's (Core spec §4.3). Every record carries a schemaVersion; a record of another version is refused with
 * StoreVersionError, never migrated.
 *
 * Keys: 'runs:<setupId>' (a short index of the runs of a setup, enough for "last verdict"), 'run:<runId>' (the full
 * run with its raw samples).
 */
import { storeDelete, storeGet, storePut, type StorageNamespace, type Verdict } from '@miditools/core';
import type { Run, TestId } from '../types';

const NS: StorageNamespace = 'timing';
export const SCHEMA_VERSION = 1;

export class StoreVersionError extends Error {
  constructor(what: string, found: unknown) {
    super(`Saved ${what} use format version ${String(found)}; this version of Timing reads version ${SCHEMA_VERSION} only.`);
    this.name = 'StoreVersionError';
  }
}

/** One line per run in a setup's index. */
export interface RunSummary {
  id: string;
  test: TestId;
  date: string;
  /** Null for runs without a judgement (the self-test). */
  verdict: Verdict | null;
  hiddenDuringRun: boolean;
}

interface Versioned<T> {
  schemaVersion: number;
  data: T;
}

async function read<T>(key: string, what: string): Promise<T | undefined> {
  const text = await storeGet(NS, key);
  if (text === undefined) return undefined;
  const rec = JSON.parse(text) as Versioned<T>;
  if (rec.schemaVersion !== SCHEMA_VERSION) throw new StoreVersionError(what, rec.schemaVersion);
  return rec.data;
}

function write<T>(key: string, data: T): Promise<void> {
  const rec: Versioned<T> = { schemaVersion: SCHEMA_VERSION, data };
  return storePut(NS, key, JSON.stringify(rec));
}

/** Setups Timing kept before core had them are dropped, not moved (no migrations). */
export async function dropOwnSetups(): Promise<void> {
  await storeDelete(NS, 'setups');
  await storeDelete(NS, 'current');
}

export const loadRunIndex = async (setupId: string): Promise<RunSummary[]> =>
  (await read<RunSummary[]>(`runs:${setupId}`, 'runs')) ?? [];
export const loadRun = (id: string) => read<Run>(`run:${id}`, 'runs');

export function summarise(run: Run): RunSummary {
  return { id: run.id, test: run.test, date: run.date, verdict: run.judgement?.verdict ?? null, hiddenDuringRun: run.hiddenDuringRun };
}

/** Saves a finished run and appends it to its setup's index; returns the new index. */
export async function saveRun(run: Run): Promise<RunSummary[]> {
  await write(`run:${run.id}`, run);
  const index = await loadRunIndex(run.setupId);
  index.push(summarise(run));
  await write(`runs:${run.setupId}`, index);
  return index;
}

/** The newest run per test, from an index in save order. */
export function lastPerTest(index: readonly RunSummary[]): Partial<Record<TestId, RunSummary>> {
  const out: Partial<Record<TestId, RunSummary>> = {};
  for (const r of index) out[r.test] = r;
  return out;
}

/** Deletes runs of one setup; returns the setup's new index. */
export async function deleteRuns(setupId: string, ids: readonly string[]): Promise<RunSummary[]> {
  const gone = new Set(ids);
  for (const id of gone) await storeDelete(NS, `run:${id}`);
  const index = (await loadRunIndex(setupId)).filter((r) => !gone.has(r.id));
  await write(`runs:${setupId}`, index);
  return index;
}

/** Whether a run is stored already (an import of a run that is here is skipped). */
export const hasRun = async (id: string): Promise<boolean> => (await storeGet(NS, `run:${id}`)) !== undefined;

/** Size of every record Timing keeps, in bytes (stored as JSON text): run indexes and runs. */
export function newId(): string {
  return crypto.randomUUID();
}
