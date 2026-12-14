/** Judging a take against an expected part (proposal §9.1–§9.3). */
import {
  GRADE_WINDOWS,
  MISSED_CREDIT,
  RETRIGGER_FILTER_MS,
  gradeForOffset,
  performanceSpread,
  verdict,
  type Grade,
  type Strictness,
} from '@miditools/core';
import { isCalibrated, type CalibratedTake } from './calibrate';
import { dedupeExpected, matchNotes } from './match';
import { filterPads } from './retrigger';
import type { ExpectedNote, NoteResult, PlayedNote, Summary, TakeResult } from './types';

export interface JudgeOptions {
  strictness?: Strictness;
  /** A drum part: hits on another voice can be dropped as crosstalk (§9.3); keys parts never are. */
  drums: boolean;
  /** Retrigger and crosstalk window, ms (default RETRIGGER_FILTER_MS); must stay below the flam window. */
  retriggerMs?: number;
  /** The setup's precision floor, ms (Core spec §4.3), for the timing verdict. */
  precisionFloorMs: number;
  /** Start time (ms) of each bar, bar 1 first, to place extra notes in bars. */
  barStarts: readonly number[];
}

const CREDIT: Readonly<Record<Exclude<Grade, 'extra'>, number>> = {
  ...(Object.fromEntries(GRADE_WINDOWS.map((g) => [g.grade, g.credit])) as Record<'on' | 'close' | 'off', number>),
  missed: MISSED_CREDIT,
};

export const creditFor = (grade: Exclude<Grade, 'extra'>) => CREDIT[grade];

/** 1-based bar of a time from the bars' start times; before bar 1 counts as bar 1. */
export function barOf(t: number, barStarts: readonly number[]): number {
  if (!barStarts.length) throw new RangeError('barStarts must name at least bar 1');
  let bar = 1;
  for (let i = 0; i < barStarts.length && barStarts[i] <= t; i++) bar = i + 1;
  return bar;
}

/**
 * 100 × part ÷ whole, rounded to 1e-9. Credits (0.7, 0.4) are not exact in floating point, so summing them can leave
 * a whole score just under its value (10 On + 5 Close of 15 summed as 89.99999999999999), and a score is compared
 * with thresholds (the speed trainer's 90).
 */
export const percent = (part: number, whole: number) => Math.round(((100 * part) / whole) * 1e9) / 1e9;

/** Score, notes %, push/pull, spread and verdict from note results (§9.2). */
export function summarise(
  notes: readonly NoteResult[],
  extras: number,
  filtered: number,
  precisionFloorMs: number,
  /** Against the grid there are no expected notes, so no Notes %. */
  againstGrid = false,
): Summary {
  const grades = { on: 0, close: 0, off: 0, missed: 0 };
  let credit = 0;
  const offsets: number[] = [];
  for (const n of notes) {
    grades[n.grade]++;
    credit += n.credit;
    if (n.offsetMs !== null) offsets.push(n.offsetMs);
  }
  const denom = notes.length + extras;
  const spread = offsets.length ? performanceSpread(offsets) : null;
  return {
    expected: notes.length,
    matched: offsets.length,
    extras,
    filtered,
    grades,
    credit,
    score: denom ? percent(credit, denom) : null,
    notesPct: !againstGrid && notes.length ? percent(offsets.length, notes.length) : null,
    pushPullMs: spread?.pushPull ?? null,
    spreadMs: spread?.spread ?? null,
    verdict: spread ? verdict('performance-spread', spread.spread, { samples: spread.n, precisionFloorMs }) : null,
  };
}

/** Judge a calibrated take against the expected notes: match, grade, score. */
export function judge(part: readonly ExpectedNote[], take: CalibratedTake, options: JudgeOptions): TakeResult {
  if (!isCalibrated(take)) throw new TypeError('judge: the take must come from calibrate()');
  const expected = dedupeExpected(part);
  const strictness = options.strictness ?? 'normal';
  const { kept, dropped } = filterPads(take.notes, options.drums ? { expected, strictness } : null, options.retriggerMs ?? RETRIGGER_FILTER_MS);
  const pairs = matchNotes(expected, kept, strictness);
  const byExpected = new Map(pairs.map((p) => [p.e, p]));
  const usedPlayed = new Set(pairs.map((p) => p.p));
  const notes: NoteResult[] = expected.map((e, i) => {
    const pair = byExpected.get(i);
    if (!pair) return { expected: e, grade: 'missed', played: null, offsetMs: null, credit: CREDIT.missed };
    const grade = gradeForOffset(pair.offsetMs, strictness);
    return { expected: e, grade, played: kept[pair.p], offsetMs: pair.offsetMs, credit: CREDIT[grade] };
  });
  const extras = kept
    .filter((_, i) => !usedPlayed.has(i))
    .map((p: PlayedNote) => ({ ...p, bar: barOf(p.t, options.barStarts) }));
  return {
    notes,
    extras,
    filtered: dropped,
    summary: summarise(notes, extras.length, dropped.length, options.precisionFloorMs),
    strictness,
  };
}
