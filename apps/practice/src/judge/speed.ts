/** Tempo range, speed trainer and loop passes (proposal §8, §9.4). */
import type { ExpectedNote } from './types';

export const TEMPO_MIN_PCT = 25; // proposal §8
export const TEMPO_MAX_PCT = 120; // proposal §8
/** A pass scoring at least this raises the tempo (proposal §8). */
export const SPEED_TRAINER_PASS_SCORE = 90;
/** Tempo step after a good pass, in percentage points of the original tempo (proposal §8: "up 5%"). */
export const SPEED_TRAINER_STEP_PCT = 5;
/** The speed trainer stops raising here (proposal §8: "until 100%"). */
export const SPEED_TRAINER_TARGET_PCT = 100;

export function clampTempoPct(pct: number): number {
  if (!Number.isFinite(pct)) throw new RangeError(`tempo must be a finite number (got ${pct})`);
  return Math.min(TEMPO_MAX_PCT, Math.max(TEMPO_MIN_PCT, pct));
}

/**
 * The tempo for the next pass: after a pass scoring at least 90 the tempo goes up 5 points, but not past 100 %;
 * otherwise, or at or above 100 % already, it stays.
 */
export function nextTempoPct(currentPct: number, passScore: number | null): number {
  const pct = clampTempoPct(currentPct);
  if (passScore === null || passScore < SPEED_TRAINER_PASS_SCORE || pct >= SPEED_TRAINER_TARGET_PCT) return pct;
  return Math.min(SPEED_TRAINER_TARGET_PCT, pct + SPEED_TRAINER_STEP_PCT);
}

/** Expected notes at a tempo: times stretched by 100 / pct and moved to `origin`. Windows stay in ms (§9.4). */
export function atTempo(expected: readonly ExpectedNote[], pct: number, origin = 0): ExpectedNote[] {
  const k = 100 / clampTempoPct(pct);
  return expected.map((n) => ({ ...n, t: origin + n.t * k }));
}

export interface LoopPass {
  tempoPct: number;
  /** Start of the pass, ms on the take's timeline. */
  origin: number;
  /** End of the pass (start of the next), ms. */
  end: number;
  expected: ExpectedNote[];
  /** Start time of each bar of the pass, ms. */
  barStarts: number[];
}

/**
 * One loop pass: the loop's expected notes and bar starts (times from the loop start, at 100 %) at `tempoPct`,
 * starting at `origin`. `loopMs` is the loop's length at 100 %.
 */
export function loopPass(
  loop: { expected: readonly ExpectedNote[]; barStarts: readonly number[] },
  loopMs: number,
  tempoPct: number,
  origin: number,
): LoopPass {
  const pct = clampTempoPct(tempoPct);
  const k = 100 / pct;
  return {
    tempoPct: pct,
    origin,
    end: origin + loopMs * k,
    expected: atTempo(loop.expected, pct, origin),
    barStarts: loop.barStarts.map((b) => origin + b * k),
  };
}

/**
 * Where a pass's played notes end: halfway between its last expected note and the first expected note of the next
 * pass, the half-distance rule of matching (§9.3), so a late last note and an early first note each stay in their
 * own pass. The next pass's first note is taken at this pass's tempo, since the next tempo depends on this pass's
 * score; for a loop that starts with a note the two are the same.
 */
export function passCutoff(pass: LoopPass): number {
  const times = pass.expected.map((n) => n.t);
  if (!times.length) return pass.end;
  const first = Math.min(...times);
  const last = Math.max(...times);
  return (last + pass.end + (first - pass.origin)) / 2;
}
