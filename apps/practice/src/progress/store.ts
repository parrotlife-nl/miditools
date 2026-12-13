/**
 * Practice's history in the site's storage (proposal §12; Core spec §4.7), namespace `practice`:
 * - `piece:<key>`: the piece's name and the summary of every take, oldest first;
 * - `take:<key>:<id>`: one take in full, the last FULL_TAKES_KEPT per piece;
 * - `settings:<hash>`: part choices, view and strictness per file.
 * Every record carries PRACTICE_SCHEMA_VERSION; a record of another version is refused with a notice, never
 * migrated, and a piece whose history can't be read is not written to, so nothing is overwritten unseen.
 */
import { storeDelete, storeGet, storeKeys, storePut } from '@miditools/core';
import { FULL_TAKES_KEPT, PRACTICE_SCHEMA_VERSION, reviveData, type FullTake, type PieceHistory, type PieceSettings, type TakeSummary } from './record';

const NS = 'practice';
const pieceRec = (key: string) => `piece:${key}`;
const takePrefix = (key: string) => `take:${key}:`;
const settingsRec = (hash: string) => `settings:${hash}`;

/** Why history could not be read or written; the message is for the user. */
export class ProgressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProgressError';
  }
}

export const versionMessage = (what: string, v: unknown) =>
  `${what} was saved by another version of Miditools (practice schema version ${String(v)}); this version reads version ${PRACTICE_SCHEMA_VERSION} only. Delete your practice history in the storage view to start again.`;

const DAMAGED = (what: string) => `${what} is damaged and cannot be read. Delete your practice history in the storage view to start again.`;

function parse<T>(text: string, what: string): T {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new ProgressError(DAMAGED(what));
  }
  const version = (v as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version !== PRACTICE_SCHEMA_VERSION) throw new ProgressError(versionMessage(what, version));
  return v as T;
}

const write = (key: string, value: object) => storePut(NS, key, JSON.stringify({ schemaVersion: PRACTICE_SCHEMA_VERSION, ...value }));

// Writes one after another, so two takes ending close together both land in the piece's list.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/** The piece's history, or null when nothing was saved for it. */
export async function loadHistory(key: string): Promise<PieceHistory | null> {
  const text = await storeGet(NS, pieceRec(key));
  if (text === undefined) return null;
  const rec = parse<PieceHistory>(text, 'The practice history of this piece');
  if (!Array.isArray(rec.takes) || typeof rec.name !== 'string') throw new ProgressError(DAMAGED('The practice history of this piece'));
  return { key, name: rec.name, takes: rec.takes };
}

/** The piece's takes kept in full, oldest first. */
export async function loadFullTakes(key: string): Promise<FullTake[]> {
  const keys = (await storeKeys(NS)).filter((k) => k.startsWith(takePrefix(key)));
  const takes: FullTake[] = [];
  for (const k of keys) {
    const text = await storeGet(NS, k);
    if (text === undefined) continue;
    const rec = parse<{ take: FullTake }>(text, 'A saved take');
    takes.push({ ...rec.take, data: reviveData(rec.take.data) });
  }
  return takes.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

/** Adds a take: its summary to the piece, the take in full, and drops full takes beyond the last FULL_TAKES_KEPT. */
export function saveTake(key: string, name: string, summary: TakeSummary, full: FullTake): Promise<PieceHistory> {
  return serial(async () => {
    const h = (await loadHistory(key)) ?? { key, name, takes: [] };
    const next: PieceHistory = { key, name, takes: [...h.takes, summary] };
    await write(`${takePrefix(key)}${full.id}`, { piece: key, take: full });
    await write(pieceRec(key), { key, name, takes: next.takes });
    await prune(key);
    return next;
  });
}

async function prune(key: string) {
  const full = await loadFullTakes(key);
  for (const t of full.slice(0, Math.max(0, full.length - FULL_TAKES_KEPT))) await storeDelete(NS, `${takePrefix(key)}${t.id}`);
}

export async function loadSettings(hash: string): Promise<PieceSettings | null> {
  const text = await storeGet(NS, settingsRec(hash));
  if (text === undefined) return null;
  const rec = parse<PieceSettings>(text, 'The saved settings of this file');
  return { file: hash, roles: rec.roles, view: rec.view, strictness: rec.strictness };
}

/** Refuses (with the reason) when the file's saved settings can't be read, so they are never overwritten unseen. */
export function saveSettings(s: PieceSettings): Promise<void> {
  return serial(async () => {
    await loadSettings(s.file);
    await write(settingsRec(s.file), s);
  });
}

/** Everything in the namespace, for the `.mtprogress` export. Refuses when any record is of another version. */
export async function readAll(): Promise<{ pieces: PieceHistory[]; takes: { piece: string; take: FullTake }[]; settings: PieceSettings[] }> {
  const pieces: PieceHistory[] = [];
  const takes: { piece: string; take: FullTake }[] = [];
  const settings: PieceSettings[] = [];
  for (const k of await storeKeys(NS)) {
    const text = await storeGet(NS, k);
    if (text === undefined) continue;
    if (k.startsWith('piece:')) {
      const h = await loadHistory(k.slice('piece:'.length));
      if (h) pieces.push(h);
    } else if (k.startsWith('take:')) {
      const rec = parse<{ piece: string; take: FullTake }>(text, 'A saved take');
      takes.push({ piece: rec.piece, take: rec.take });
    } else if (k.startsWith('settings:')) {
      const s = await loadSettings(k.slice('settings:'.length));
      if (s) settings.push(s);
    }
  }
  return { pieces, takes, settings };
}

/**
 * Adds imported history to what is here: takes merge by id (a take already here stays as it is), full takes beyond
 * the last FULL_TAKES_KEPT of a piece are dropped, and imported settings fill in only files that have none here.
 */
export function mergeAll(data: { pieces: PieceHistory[]; takes: { piece: string; take: FullTake }[]; settings: PieceSettings[] }): Promise<{ pieces: number; takes: number }> {
  return serial(async () => {
    let added = 0;
    for (const p of data.pieces) {
      const here = await loadHistory(p.key);
      const ids = new Set(here?.takes.map((t) => t.id) ?? []);
      // A take listed twice (in the file, or already here) is added once.
      const fresh = p.takes.filter((t) => !ids.has(t.id) && (ids.add(t.id), true));
      const merged = [...(here?.takes ?? []), ...fresh].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      added += merged.length - (here?.takes.length ?? 0);
      await write(pieceRec(p.key), { key: p.key, name: here?.name ?? p.name, takes: merged });
    }
    const haveFull = new Set((await storeKeys(NS)).filter((k) => k.startsWith('take:')));
    for (const t of data.takes) {
      const k = `${takePrefix(t.piece)}${t.take.id}`;
      if (haveFull.has(k)) continue;
      haveFull.add(k);
      await write(k, { piece: t.piece, take: t.take });
    }
    for (const key of new Set(data.takes.map((t) => t.piece))) await prune(key);
    for (const s of data.settings) if (!(await storeGet(NS, settingsRec(s.file)))) await write(settingsRec(s.file), s);
    return { pieces: data.pieces.length, takes: added };
  });
}
