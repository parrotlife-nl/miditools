/**
 * Latency calibration (proposal §9.6): the one place the measured latency is subtracted from played times.
 *
 * The judge only accepts a CalibratedTake, and only `calibrate` makes one from raw played notes, so a take is
 * corrected exactly once: judging raw notes and calibrating a calibrated take are both type errors, and the
 * runtime check below refuses the second for untyped callers too, whether given the take or its `notes`.
 */
import type { PlayedNote } from './types';

declare const calibrated: unique symbol;

export interface CalibratedTake {
  /** Played notes with the latency already subtracted, in time order. */
  readonly notes: readonly PlayedNote[];
  /** The latency that was subtracted, ms. */
  readonly latencyMs: number;
  readonly [calibrated]: true;
}

/** Takes made here, their notes arrays and every calibrated note: none may be calibrated again, copied or not. */
const made = new WeakSet<object>();

/** Subtract `latencyMs` from every played time (a positive latency means the player heard the click late). */
export function calibrate(played: readonly PlayedNote[], latencyMs: number): CalibratedTake {
  if (made.has(played as object) || !Array.isArray(played) || played.some((p) => made.has(p))) {
    throw new TypeError('calibrate: the take is already calibrated');
  }
  if (!Number.isFinite(latencyMs)) throw new RangeError(`calibrate: latencyMs must be a finite number (got ${latencyMs})`);
  const notes = played.map((p) => ({ ...p, t: p.t - latencyMs })).sort((a, b) => a.t - b.t);
  return wrap(notes, latencyMs);
}

function wrap(notes: readonly PlayedNote[], latencyMs: number): CalibratedTake {
  const take = Object.freeze({ notes: Object.freeze(notes), latencyMs }) as unknown as CalibratedTake;
  made.add(take);
  made.add(take.notes);
  for (const n of notes) made.add(n);
  return take;
}

/** Whether `x` came from `calibrate` (or `sliceTake`). */
export function isCalibrated(x: unknown): x is CalibratedTake {
  return typeof x === 'object' && x !== null && !Array.isArray(x) && made.has(x);
}

/** The calibrated notes with from ≤ t < to, still calibrated once (for loop passes, §9.4). */
export function sliceTake(take: CalibratedTake, from: number, to: number): CalibratedTake {
  if (!isCalibrated(take)) throw new TypeError('sliceTake: not a calibrated take');
  return wrap(
    take.notes.filter((n) => n.t >= from && n.t < to),
    take.latencyMs,
  );
}
