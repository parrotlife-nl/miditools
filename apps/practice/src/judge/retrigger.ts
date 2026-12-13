/** Retrigger filter for pads (proposal §9.3, Core spec §4.4). */
import { FLAM_WINDOW_MS, RETRIGGER_FILTER_MS } from '@miditools/core';
import type { PlayedNote } from './types';

/** Throws unless 0 ≤ ms < the flam window's lower bound, so a real flam is never thrown away as a double trigger. */
export function checkRetriggerMs(ms: number): number {
  if (!(ms >= 0 && ms < FLAM_WINDOW_MS.lower)) {
    throw new RangeError(`retrigger filter must be ≥ 0 and below the flam window (${FLAM_WINDOW_MS.lower} ms); got ${ms}`);
  }
  return ms;
}

/**
 * Splits notes (in time order) into kept and dropped: a hit on the same key at most `windowMs` after the last
 * kept hit on that key is dropped (pad crosstalk, double triggers). Measured from the last kept hit, not the last
 * hit, so a burst of bounces cannot swallow a later real hit that is more than the window after the first.
 */
export function filterRetriggers(
  notes: readonly PlayedNote[],
  windowMs: number = RETRIGGER_FILTER_MS,
): { kept: PlayedNote[]; dropped: PlayedNote[] } {
  checkRetriggerMs(windowMs);
  const last = new Map<PlayedNote['key'], number>();
  const kept: PlayedNote[] = [];
  const dropped: PlayedNote[] = [];
  for (const n of notes) {
    const prev = last.get(n.key);
    if (prev !== undefined && n.t - prev <= windowMs) dropped.push(n);
    else {
      kept.push(n);
      last.set(n.key, n.t);
    }
  }
  return { kept, dropped };
}
