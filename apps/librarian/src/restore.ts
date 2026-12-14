/**
 * The restore engine (Librarian proposal §9, §11), without the DOM. Restoring overwrites memory in someone's
 * instrument, so it runs in two steps with a person in between:
 *
 * 1. prepareRestore reads the device first, as a safety backup: the target slots, or every slot of each item type
 *    being restored when the recipe is untested (a write that lands in the wrong slot then still has a backup). From
 *    that read comes the dry run: every target slot, what it holds now and what it will hold; a slot already holding
 *    the incoming data (same SHA-256) is listed as unchanged and not written. A target slot the safety backup could
 *    not read blocks the restore.
 * 2. commitRestore saves the safety backup to the library (tag "before restore") and only then writes, slot by slot,
 *    paced by the recipe, reading each slot back and comparing the SHA-256 of its unpacked data with the item's. One
 *    retry of write and check, then a clear stop. Stopping (AbortSignal) works at any point. The result always says
 *    what was written and checked, written but not checked, and not written.
 */
import { decodeStorageItem, exchangeSysex, fillStorageWrite, readStorageItem, SysexTimeoutError } from '@miditools/core';
import type { DeviceProfile, StorageItemType, SysexPorts, TimerClock } from '@miditools/core';
import { missingSlots, runBackup, TRIES, type BackupProgress, type BackupResult, type FailedSlot } from './backup';
import { makeBackup, sha256Hex, type Backup, type BackupDevice } from './mtlib';
import { readableTypes, slotKey, slotsOf, type ReadableType, type SlotRef } from './slots';

/** The tag of the backup made before every restore. */
export const SAFETY_TAG = 'before restore';

/** An item type that can be restored: readable (for the safety backup and the check) and with a write recipe. */
export const restorableTypes = (p: Pick<DeviceProfile, 'storage'>): ReadableType[] => readableTypes(p).filter((t) => !!t.recipe.write);

const ref = (r: SlotRef): SlotRef => ({ type: r.type, slot: r.slot, ...(r.bank !== undefined ? { bank: r.bank } : {}) });

/** One slot of a backup, ready to write: its unpacked data, checked against the hash in the manifest. */
export interface RestoreSource extends SlotRef {
  name: string | null;
  data: Uint8Array;
  sha256: string;
}

/** Splits bytes into SysEx messages (F0 … F7); bytes outside a message are dropped. */
export function splitSysex(raw: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let start = -1;
  raw.forEach((b, i) => {
    if (b === 0xf0) start = i;
    else if (b === 0xf7 && start >= 0) {
      out.push(raw.slice(start, i + 1));
      start = -1;
    }
  });
  return out;
}

/**
 * Every slot of a backup that a restore could write, decoded from its raw messages through the profile's recipe. A
 * slot whose decoded data does not match its manifest hash is not offered: writing it would put something else on the
 * device than the backup recorded.
 */
export async function backupSources(backup: Backup, types: readonly ReadableType[]): Promise<{ sources: RestoreSource[]; unusable: FailedSlot[] }> {
  const sources: RestoreSource[] = [];
  const unusable: FailedSlot[] = [];
  for (const it of backup.manifest.items) {
    const t = types.find((x) => x.type === it.type);
    if (!t) {
      unusable.push({ ...ref(it), reason: 'this device has no way to write it back' });
      continue;
    }
    const raw = backup.raw.get(it.file);
    const data = raw ? decodeStorageItem(t.recipe, splitSysex(raw)) : new Uint8Array();
    if (!raw || (await sha256Hex(data)) !== it.sha256) {
      unusable.push({ ...ref(it), reason: 'its data in the backup does not match its fingerprint' });
      continue;
    }
    sources.push({ ...ref(it), name: it.name, data, sha256: it.sha256 });
  }
  return { sources, unusable };
}

/** One write a restore is asked for: a slot of the backup into a slot of the device (the same one by default). */
export interface RestoreEntry {
  source: RestoreSource;
  target: SlotRef;
}

/** Why a set of entries can't be restored as asked, in musician words; empty when it can. */
export function planProblems(entries: readonly RestoreEntry[], types: readonly ReadableType[], label: (r: SlotRef) => string): string[] {
  const out: string[] = [];
  const seen = new Map<string, RestoreEntry>();
  for (const e of entries) {
    const t = types.find((x) => x.type === e.target.type);
    if (e.source.type !== e.target.type) out.push(`${label(e.source)} can only go to a slot of its own kind.`);
    else if (!t || !slotsOf(t).some((s) => slotKey(s) === slotKey(e.target))) out.push(`${label(e.target)} is not a slot this device has.`);
    const k = slotKey(e.target);
    const before = seen.get(k);
    if (before) out.push(`${label(before.source)} and ${label(e.source)} both go to ${label(e.target)}; pick one.`);
    else seen.set(k, e);
  }
  return out;
}

/**
 * Whether the profile's restore recipe has not been checked on hardware (§11, issue #239): no source speaks for its
 * storage at all, or one about storage is marked community or untested, or a note of a recipe for `types` says TODO.
 */
export function untestedRecipe(p: Pick<DeviceProfile, 'sources' | 'storage'>, types?: readonly StorageItemType[]): boolean {
  const aboutStorage = (path: string) => path === 'storage' || path.startsWith('storage.');
  const storageSources = p.sources.filter((s) => s.about.some(aboutStorage));
  if (!storageSources.length) return true;
  if (storageSources.some((s) => s.status === 'community' || s.status === 'untested')) return true;
  for (const route of p.storage?.routes ?? []) {
    for (const [type, recipe] of Object.entries(route.sysex_storage_recipes ?? {})) {
      if (types && !types.includes(type as StorageItemType)) continue;
      if (recipe?.notes?.some((n) => n.includes('TODO'))) return true;
    }
  }
  return false;
}

/** Version numbers in a text, whole: "Checked with 1.2 and 2.10" gives 1.2 and 2.10. */
const versions = (text: string): string[] => text.match(/\d+(?:\.\d+)*/g) ?? [];

/**
 * Whether the device reports a firmware the profile was not checked against (§11): the profile names no firmware it
 * was checked with, or none of the versions it names is the reported one, compared as whole version numbers (2.1 is
 * not 2.10). A device that reports no firmware gives nothing to compare, so no warning.
 */
export function firmwareUnchecked(p: Pick<DeviceProfile, 'identity'>, reported: string | undefined): boolean {
  if (!reported) return false;
  return !versions(p.identity.firmware ?? '').includes(reported);
}

/** The slots the safety backup reads: the targets, or for an untested recipe every slot of each type restored. */
export function safetySlots(types: readonly ReadableType[], entries: readonly RestoreEntry[], untested: boolean): SlotRef[] {
  const targetTypes = new Set(entries.map((e) => e.target.type));
  const keys = new Set(entries.map((e) => slotKey(e.target)));
  return types.filter((t) => targetTypes.has(t.type)).flatMap(slotsOf).filter((s) => untested || keys.has(slotKey(s)));
}

/** One row of the dry run. */
export interface DryRunRow extends RestoreEntry {
  /** The target slot now, from the safety backup. */
  now: { name: string | null; sha256: string };
  /** change: will be written; same: already holds this data, not written. */
  change: 'change' | 'same';
}

export interface ExchangeOptions {
  deviceId?: number;
  /** 1–16. */
  channel?: number;
  /** Longest wait for an answer, ms. Default core's 2000. */
  timeoutMs?: number;
  clock?: TimerClock;
  signal?: AbortSignal;
}

export interface PrepareOptions extends ExchangeOptions {
  untested: boolean;
  onProgress?: (p: BackupProgress) => void;
  /** As runBackup's: ask the device who it is when slots go unanswered. */
  askIdentity?: boolean;
}

export interface Prepared {
  entries: RestoreEntry[];
  untested: boolean;
  /** Every slot the safety backup was asked to read. */
  cover: SlotRef[];
  safety: BackupResult;
  /** In entry order. Empty unless ready. */
  dryRun: DryRunRow[];
  /** Target slots the safety backup did not read, with why: the restore can't go on. */
  blocked: FailedSlot[];
  /** ready: confirm and commit; blocked: a target slot has no safety backup; stopped: the user stopped the reading. */
  end: 'ready' | 'blocked' | 'stopped';
}

/** Step 1: the safety backup and the dry run. Writes nothing. */
export async function prepareRestore(ports: SysexPorts, types: readonly ReadableType[], entries: readonly RestoreEntry[], opts: PrepareOptions): Promise<Prepared> {
  const cover = safetySlots(types, entries, opts.untested);
  const safety = await runBackup(ports, types, cover, {
    deviceId: opts.deviceId,
    channel: opts.channel,
    timeoutMs: opts.timeoutMs,
    clock: opts.clock,
    signal: opts.signal,
    onProgress: opts.onProgress,
    askIdentity: opts.askIdentity,
  });
  const base = { entries: [...entries], untested: opts.untested, cover, safety };
  if (safety.end === 'stopped') return { ...base, dryRun: [], blocked: [], end: 'stopped' };
  const read = new Map(safety.done.map((d) => [slotKey(d), d]));
  const why = new Map(missingSlots(safety).map((f) => [slotKey(f), f.reason]));
  const blocked = entries.filter((e) => !read.has(slotKey(e.target))).map((e) => ({ ...ref(e.target), reason: why.get(slotKey(e.target)) ?? 'not read' }));
  if (blocked.length) return { ...base, dryRun: [], blocked, end: 'blocked' };
  const dryRun: DryRunRow[] = [];
  for (const e of entries) {
    const d = read.get(slotKey(e.target))!;
    const sha256 = await sha256Hex(d.data);
    dryRun.push({ ...e, now: { name: d.name, sha256 }, change: sha256 === e.source.sha256 ? 'same' : 'change' });
  }
  return { ...base, dryRun, blocked: [], end: 'ready' };
}

export type RestoreState = 'writing' | 'checking' | 'retrying' | 'verified' | 'unverified';

export interface RestoreProgress {
  row: DryRunRow;
  state: RestoreState;
  /** 0-based position among the slots to write. */
  index: number;
  total: number;
  detail?: string;
}

export interface CommitOptions extends ExchangeOptions {
  /** Saves the safety backup (to the library); resolves to its id. */
  save: (b: Backup) => Promise<string>;
  device: BackupDevice;
  /** ISO time for the safety backup. */
  created: string;
  note?: string;
  onProgress?: (p: RestoreProgress) => void;
}

export interface RestoreOutcome {
  /** Written, read back and the same data. */
  verified: DryRunRow[];
  /** Written (at least once) but not confirmed by reading back, with why. */
  unverified: { row: DryRunRow; reason: string }[];
  /** Never sent. */
  notWritten: DryRunRow[];
  /** Already held the incoming data; not written. */
  unchanged: DryRunRow[];
  /**
   * finished: every slot tried; failed: a slot failed its check twice, the restore stopped there; stopped: the user
   * stopped it; not-saved: the safety backup could not be saved, so nothing was written.
   */
  end: 'finished' | 'failed' | 'stopped' | 'not-saved';
  /** The slot the restore stopped at, for failed. */
  failedAt?: { row: DryRunRow; reason: string };
  /** Library id of the safety backup. */
  safetyId?: string;
  /** Why the safety backup could not be saved, for not-saved. */
  saveError?: string;
  /** For failed by an error from the MIDI port (not a missing or wrong answer): the error, named. */
  error?: string;
}

/**
 * Least time between a write and its read-back, and between two writes, when the recipe gives no pace_ms, ms. A
 * conservative default (§11), not a device fact: a device such as the minilogue xd stores a received program to flash
 * and answers with a status message, so it needs time before it is asked again.
 */
export const DEFAULT_WRITE_SETTLE_MS = 500;

const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

const isAbort = (e: unknown, signal?: AbortSignal) => !!signal?.aborted || (e instanceof DOMException && e.name === 'AbortError');

/** Step 2: saves the safety backup, then writes and checks every changed slot. Refuses a restore that is not ready. */
export async function commitRestore(ports: SysexPorts, types: readonly ReadableType[], prepared: Prepared, opts: CommitOptions): Promise<RestoreOutcome> {
  if (prepared.end !== 'ready') throw new Error('A restore runs only after its safety backup read every target slot.');
  const todo = prepared.dryRun.filter((r) => r.change === 'change');
  const out: RestoreOutcome = { verified: [], unverified: [], notWritten: [], unchanged: prepared.dryRun.filter((r) => r.change === 'same'), end: 'finished' };
  if (opts.signal?.aborted) return { ...out, notWritten: todo, end: 'stopped' };
  const safety = await makeBackup({
    created: opts.created,
    device: opts.device,
    route: 'sysex',
    done: prepared.safety.done,
    failed: missingSlots(prepared.safety),
    note: opts.note,
    tags: [SAFETY_TAG],
  });
  try {
    out.safetyId = await opts.save(safety);
  } catch (e) {
    return { ...out, notWritten: todo, end: 'not-saved', saveError: e instanceof Error ? e.message : String(e) };
  }
  const total = todo.length;
  for (let index = 0; index < total; index++) {
    const row = todo[index]!;
    const t = types.find((x) => x.type === row.target.type)!;
    const paced = { ...t.recipe, pace_ms: t.recipe.pace_ms ?? DEFAULT_WRITE_SETTLE_MS };
    const params = { slot: row.target.slot, bank: row.target.bank, deviceId: opts.deviceId, channel: opts.channel };
    const message = fillStorageWrite(t.recipe, params, row.source.data);
    let written = false;
    let reason = '';
    let ok = false;
    let astray = false;
    // An error from the port (not a missing answer) ends the restore here, with what was done so far.
    const broke = (e: unknown): RestoreOutcome => {
      const error = errorText(e);
      const why = `the MIDI port refused it (${error})`;
      if (written) out.unverified.push({ row, reason: why });
      out.notWritten = todo.slice(written ? index + 1 : index);
      out.end = 'failed';
      out.failedAt = { row, reason: why };
      out.error = error;
      return out;
    };
    for (let attempt = 0; attempt < TRIES && !ok; attempt++) {
      opts.onProgress?.({ row, state: attempt ? 'retrying' : 'writing', index, total, ...(attempt ? { detail: reason } : {}) });
      try {
        await exchangeSysex(ports, message, { count: 0, paceMs: paced.pace_ms, clock: opts.clock, signal: opts.signal });
      } catch (e) {
        if (isAbort(e, opts.signal)) return stopped(out, todo, index, row, written);
        return broke(e);
      }
      written = true;
      if (!t.recipe.request) {
        reason = 'this device can’t be read back, so it was not checked';
        break;
      }
      opts.onProgress?.({ row, state: 'checking', index, total });
      try {
        const r = await readStorageItem(ports, paced, row.target.slot, { bank: row.target.bank, deviceId: opts.deviceId, channel: opts.channel, timeoutMs: opts.timeoutMs, clock: opts.clock, signal: opts.signal });
        if (r.problems.length) reason = `damaged answer when read back: ${r.problems.join('; ')}`;
        else if ((await sha256Hex(r.data)) === row.source.sha256) ok = true;
        else {
          // The target slot still holds something else: the write was refused, or landed in another slot.
          reason = 'read back, it holds different data: the write did not land in this slot';
          astray = true;
        }
      } catch (e) {
        if (isAbort(e, opts.signal)) return stopped(out, todo, index, row, true);
        if (!(e instanceof SysexTimeoutError)) return broke(e);
        reason = 'no answer when read back';
      }
    }
    if (ok) {
      out.verified.push(row);
      opts.onProgress?.({ row, state: 'verified', index, total });
      continue;
    }
    out.unverified.push({ row, reason });
    opts.onProgress?.({ row, state: 'unverified', index, total, detail: reason });
    if (!t.recipe.request) continue;
    out.notWritten = todo.slice(index + 1);
    out.end = 'failed';
    out.failedAt = { row, reason };
    // A write that went astray may have landed in a slot verified earlier in this run: read those again.
    if (astray) await recheck(ports, types, out, opts);
    return out;
  }
  return out;
}

/** Reads the verified slots again; one that no longer holds its restored data (or gives no answer) is moved to unverified. */
async function recheck(ports: SysexPorts, types: readonly ReadableType[], out: RestoreOutcome, opts: CommitOptions): Promise<void> {
  const still: DryRunRow[] = [];
  const moved: RestoreOutcome['unverified'] = [];
  for (const row of out.verified) {
    if (opts.signal?.aborted) {
      still.push(row);
      continue;
    }
    const t = types.find((x) => x.type === row.target.type)!;
    const paced = { ...t.recipe, pace_ms: t.recipe.pace_ms ?? DEFAULT_WRITE_SETTLE_MS };
    let why = '';
    try {
      const r = await readStorageItem(ports, paced, row.target.slot, { bank: row.target.bank, deviceId: opts.deviceId, channel: opts.channel, timeoutMs: opts.timeoutMs, clock: opts.clock, signal: opts.signal });
      if (r.problems.length || (await sha256Hex(r.data)) !== row.source.sha256) why = 'read again after a later write went astray, it no longer holds the restored data';
    } catch (e) {
      if (isAbort(e, opts.signal)) {
        still.push(row);
        continue;
      }
      why = `it could not be read again after a later write went astray (${e instanceof SysexTimeoutError ? 'no answer' : errorText(e)})`;
    }
    if (why) moved.push({ row, reason: why });
    else still.push(row);
  }
  out.verified = still;
  out.unverified = [...moved, ...out.unverified];
}

function stopped(out: RestoreOutcome, todo: DryRunRow[], index: number, row: DryRunRow, written: boolean): RestoreOutcome {
  if (written) out.unverified.push({ row, reason: 'the restore was stopped before it was checked' });
  out.notWritten = todo.slice(written ? index + 1 : index);
  out.end = 'stopped';
  return out;
}
