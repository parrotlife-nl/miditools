/**
 * The backup engine (Librarian proposal §9, §11), without the DOM: reads slot after slot through core's storage
 * recipes, retries a slot once when the device does not answer or the answer is damaged, then records it as failed
 * and goes on. Stopping (AbortSignal) ends the run after the slot being read; what was read so far is kept.
 */
import { readStorageItem, SysexTimeoutError } from '@miditools/core';
import { askIdentity } from './detect';
import type { SysexPorts, TimerClock } from '@miditools/core';
import { slotKey, type ReadableType, type SlotRef } from './slots';

/** One slot read from the device. */
export interface BackedUpSlot extends SlotRef {
  name: string | null;
  /** The unpacked data, as the recipe decodes it. */
  data: Uint8Array;
  /** The messages as received, one after the other. */
  raw: Uint8Array;
}

export interface FailedSlot extends SlotRef {
  /** Why, in words for the musician: "no answer", "damaged answer: message 1: wrong checksum". */
  reason: string;
}

export type BackupEnd =
  /** Every slot was tried. */
  | 'finished'
  /** The user stopped it. */
  | 'stopped'
  /** Several slots in a row had no answer at all: the device is not listening (wrong port, SysEx receive off). */
  | 'not-answering';

export interface BackupResult {
  done: BackedUpSlot[];
  failed: FailedSlot[];
  /** Slots never tried, because the run ended early. */
  notRead: SlotRef[];
  end: BackupEnd;
  /**
   * For 'not-answering': the device did answer its Identity Request, it just sends no dumps (SysEx dumps off, memory
   * protect on, another device id).
   */
  answersIdentity?: boolean;
}

export type SlotState = 'reading' | 'retrying' | 'done' | 'failed' | 'checking';

export interface BackupProgress {
  ref: SlotRef;
  state: SlotState;
  /** 0-based position of this slot in the run. */
  index: number;
  total: number;
  /** For done: the name read; for failed and retrying: why. */
  detail?: string | null;
}

export interface BackupOptions {
  deviceId?: number;
  /** 1–16. */
  channel?: number;
  /** Longest wait for the next message of an answer, ms. Default core's 2000. */
  timeoutMs?: number;
  clock?: TimerClock;
  signal?: AbortSignal;
  onProgress?: (p: BackupProgress) => void;
  /**
   * After this many slots in a row failed without any answer, the device may be gone, or those slots may just be
   * empty (a device can leave an empty slot unanswered). Default 3; 0 never checks.
   */
  giveUpAfterSilent?: number;
  /**
   * What decides it: true sends an Identity Request (for a profile with an Identity Reply); an answer means the device
   * is there and the run goes on, those slots failed with "no answer"; none ends the run as 'not-answering'. False
   * (no Identity Reply to ask for) ends the run at once.
   */
  askIdentity?: boolean;
}

/** Tries per slot: the first read and one retry (proposal §11). */
export const TRIES = 2;

const isAbort = (e: unknown, signal?: AbortSignal) => !!signal?.aborted || (e instanceof DOMException && e.name === 'AbortError');

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Backs up `slots` (each of a type in `types`) in order. Never rejects for a slot's problem; only for a recipe bug. */
export async function runBackup(ports: SysexPorts, types: readonly ReadableType[], slots: readonly SlotRef[], options: BackupOptions = {}): Promise<BackupResult> {
  const { signal, onProgress } = options;
  const giveUp = options.giveUpAfterSilent ?? 3;
  const result: BackupResult = { done: [], failed: [], notRead: [], end: 'finished' };
  const total = slots.length;
  let silent = 0;
  for (let index = 0; index < total; index++) {
    const ref = slots[index]!;
    if (signal?.aborted) {
      result.end = 'stopped';
      result.notRead = slots.slice(index);
      return result;
    }
    const t = types.find((x) => x.type === ref.type);
    if (!t) throw new Error(`No readable recipe for ${ref.type} (slot ${slotKey(ref)})`);
    onProgress?.({ ref, state: 'reading', index, total });
    let reason = '';
    let answered = false;
    let read: BackedUpSlot | null = null;
    for (let attempt = 0; attempt < TRIES && !read; attempt++) {
      if (attempt > 0) onProgress?.({ ref, state: 'retrying', index, total, detail: reason });
      try {
        const r = await readStorageItem(ports, t.recipe, ref.slot, {
          bank: ref.bank,
          deviceId: options.deviceId,
          channel: options.channel,
          timeoutMs: options.timeoutMs,
          clock: options.clock,
          signal,
        });
        answered = true;
        if (r.problems.length) reason = `damaged answer: ${r.problems.join('; ')}`;
        else read = { ...ref, name: r.name, data: r.data, raw: concat(r.messages.map((m) => m.data)) };
      } catch (e) {
        if (isAbort(e, signal)) {
          result.end = 'stopped';
          result.notRead = slots.slice(index);
          return result;
        }
        if (!(e instanceof SysexTimeoutError)) throw e;
        if (e.received.length) answered = true;
        reason = e.received.length ? `answer cut short: ${e.received.length} of ${e.expected} messages` : 'no answer';
      }
    }
    if (read) {
      result.done.push(read);
      silent = 0;
      onProgress?.({ ref, state: 'done', index, total, detail: read.name });
    } else {
      result.failed.push({ ...ref, reason });
      onProgress?.({ ref, state: 'failed', index, total, detail: reason });
      silent = answered ? 0 : silent + 1;
      if (giveUp > 0 && silent >= giveUp) {
        let there = false;
        if (options.askIdentity) {
          onProgress?.({ ref, state: 'checking', index, total, detail: 'checking the device…' });
          try {
            there = (await askIdentity(ports, { clock: options.clock, signal })) !== null;
          } catch (e) {
            if (!isAbort(e, signal)) throw e;
            result.end = 'stopped';
            result.notRead = slots.slice(index + 1);
            return result;
          }
        }
        // Still there but nothing read yet: it answers, yet sends no dumps at all; waiting out every slot would only
        // take minutes to say the same. With slots read before, the silent ones are empty and the run goes on.
        if (!there || !result.done.length) {
          result.end = 'not-answering';
          if (there) result.answersIdentity = true;
          result.notRead = slots.slice(index + 1);
          return result;
        }
        silent = 0;
      }
    }
  }
  return result;
}

/**
 * Every slot a run did not back up, for the backup's manifest: the failed ones with why, then the ones never tried,
 * so a partial backup says what it lacks.
 */
export function missingSlots(
  r: BackupResult,
  why = r.end === 'stopped' ? 'not read: the backup was stopped' : r.answersIdentity ? 'not read: the device sends no dumps' : 'not read: the device stopped answering',
): FailedSlot[] {
  return [...r.failed, ...r.notRead.map((s) => ({ ...s, reason: why }))];
}
