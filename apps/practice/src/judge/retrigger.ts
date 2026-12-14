/** Pad filters (proposal §9.3, Core spec §4.4): the retrigger filter, and crosstalk onto another voice on drum parts. */
import { FLAM_WINDOW_MS, GRADE_WINDOWS, RETRIGGER_FILTER_MS, STRICTNESS, type Strictness } from '@miditools/core';
import type { ExpectedNote, Key, PlayedNote } from './types';

/** Throws unless 0 ≤ ms < the flam window's lower bound, so a real flam is never thrown away as a double trigger. */
export function checkRetriggerMs(ms: number): number {
  if (!(ms >= 0 && ms < FLAM_WINDOW_MS.lower)) {
    throw new RangeError(`retrigger filter must be ≥ 0 and below the flam window (${FLAM_WINDOW_MS.lower} ms); got ${ms}`);
  }
  return ms;
}

/**
 * A crosstalk hit is at most this share of the velocity of the hit that caused it: real pad crosstalk is much
 * quieter than the hard hit, so a loud second hit is a real (extra) note.
 */
export const CROSSTALK_MAX_LEVEL = 0.5;

/** What the crosstalk rule needs to know: the part's notes (only drum parts have one) and the take's strictness. */
export interface CrosstalkPart {
  expected: readonly ExpectedNote[];
  strictness: Strictness;
  /**
   * Where hit `n`, crosstalk candidate of kept hit `source`, sits on the part's timeline, for the Close-window check;
   * default n.t. Wait mode's timeline holds at each chord, so its played times do not line up with the part's.
   */
  at?: (n: PlayedNote, source: PlayedNote) => number;
}

/**
 * Decides, one played note at a time in time (arrival) order, whether a hit is kept. A hit on the same key at most
 * `windowMs` after the last kept hit on that key is dropped (double triggers): measured from the last kept hit, not
 * the last hit, so a burst of bounces cannot swallow a later real hit that is more than the window after the first.
 * With a drum part, a hit on voice B is also dropped as crosstalk when it comes at most `windowMs` after a kept hit
 * on another voice A, at no more than CROSSTALK_MAX_LEVEL of A's velocity, and no expected B note lies within B's
 * Close window of it; a ghost note the part asks for is kept. The whole-take judge, the live judge and wait mode all use
 * this, so they drop the same hits.
 */
export class PadFilter {
  private readonly last = new Map<Key, number>();
  /** Kept hits no more than windowMs before the latest one, oldest first. */
  private readonly recent: PlayedNote[] = [];
  /** Expected times per key, ascending; null when the crosstalk rule is off (keys parts, against the grid). */
  private readonly expectedAt: Map<Key, number[]> | null;
  private readonly closeMs: number;
  private readonly at: (n: PlayedNote, source: PlayedNote) => number;

  constructor(
    private readonly windowMs: number,
    crosstalk: CrosstalkPart | null,
  ) {
    checkRetriggerMs(windowMs);
    this.at = crosstalk?.at ?? ((n) => n.t);
    this.closeMs = crosstalk ? GRADE_WINDOWS.find((g) => g.grade === 'close')!.upperMs * STRICTNESS[crosstalk.strictness] : 0;
    if (!crosstalk) this.expectedAt = null;
    else {
      this.expectedAt = new Map();
      for (const e of crosstalk.expected) {
        const list = this.expectedAt.get(e.key);
        if (list) list.push(e.t);
        else this.expectedAt.set(e.key, [e.t]);
      }
      for (const list of this.expectedAt.values()) list.sort((a, b) => a - b);
    }
  }

  keep(n: PlayedNote): boolean {
    const prev = this.last.get(n.key);
    if (prev !== undefined && n.t - prev <= this.windowMs) return false;
    while (this.recent.length && n.t - this.recent[0].t > this.windowMs) this.recent.shift();
    if (this.isCrosstalk(n)) return false;
    this.last.set(n.key, n.t);
    this.recent.push(n);
    return true;
  }

  private isCrosstalk(n: PlayedNote): boolean {
    if (!this.expectedAt) return false;
    return this.recent.some((a) => a.key !== n.key && n.t >= a.t && n.velocity <= CROSSTALK_MAX_LEVEL * a.velocity && !this.expectedNear(n.key, this.at(n, a)));
  }

  /** An expected note on `key` within the Close window (inclusive) of time t. */
  private expectedNear(key: Key, t: number): boolean {
    const list = this.expectedAt!.get(key);
    if (!list) return false;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] < t - this.closeMs) lo = mid + 1;
      else hi = mid;
    }
    return lo < list.length && list[lo] <= t + this.closeMs;
  }
}

/** Splits notes (in time order) into kept and dropped by the pad filters (PadFilter); `crosstalk` null turns that rule off. */
export function filterPads(
  notes: readonly PlayedNote[],
  crosstalk: CrosstalkPart | null,
  windowMs: number = RETRIGGER_FILTER_MS,
): { kept: PlayedNote[]; dropped: PlayedNote[] } {
  const filter = new PadFilter(windowMs, crosstalk);
  const kept: PlayedNote[] = [];
  const dropped: PlayedNote[] = [];
  for (const n of notes) (filter.keep(n) ? kept : dropped).push(n);
  return { kept, dropped };
}
