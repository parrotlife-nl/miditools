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
import { matchNotes } from './match';
import { filterRetriggers } from './retrigger';
import type { ExpectedNote, NoteResult, PlayedNote, Summary, TakeResult } from './types';

export interface JudgeOptions {
  strictness?: Strictness;
  /** Retrigger filter window, ms (default RETRIGGER_FILTER_MS); must stay below the flam window. */
  retriggerMs?: number;
  /** The setup's precision floor, ms (Core spec §4.3), for the timing verdict. */
  precisionFloorMs: number;
  /**
   * Start time (ms) of each bar, bar 1 first, to place extra notes in bars. Without it an extra note takes the bar
   * of the latest expected note at or before it (the first expected note's bar before that).
   */
  barStarts?: readonly number[];
}

const CREDIT: Readonly<Record<Exclude<Grade, 'extra'>, number>> = {
  ...(Object.fromEntries(GRADE_WINDOWS.map((g) => [g.grade, g.credit])) as Record<'on' | 'close' | 'off', number>),
  missed: MISSED_CREDIT,
};

export const creditFor = (grade: Exclude<Grade, 'extra'>) => CREDIT[grade];

/** Bar of a time: from bar starts when given, else from the expected notes. */
export function barOf(t: number, expected: readonly ExpectedNote[], barStarts?: readonly number[]): number {
  if (barStarts?.length) {
    let bar = 1;
    for (let i = 0; i < barStarts.length && barStarts[i] <= t; i++) bar = i + 1;
    return bar;
  }
  let best: ExpectedNote | undefined;
  for (const e of expected) if (e.t <= t && (!best || e.t >= best.t)) best = e;
  return best?.bar ?? expected.reduce<ExpectedNote | undefined>((a, e) => (!a || e.t < a.t ? e : a), undefined)?.bar ?? 1;
}

/** Score, notes %, push/pull, spread and verdict from note results (§9.2). */
export function summarise(notes: readonly NoteResult[], extras: number, filtered: number, precisionFloorMs: number): Summary {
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
    score: denom ? (100 * credit) / denom : null,
    notesPct: notes.length ? (100 * offsets.length) / notes.length : null,
    pushPullMs: spread?.pushPull ?? null,
    spreadMs: spread?.spread ?? null,
    verdict: spread ? verdict('performance-spread', spread.spread, { samples: spread.n, precisionFloorMs }) : null,
  };
}

/** Judge a calibrated take against the expected notes: match, grade, score. */
export function judge(expected: readonly ExpectedNote[], take: CalibratedTake, options: JudgeOptions): TakeResult {
  if (!isCalibrated(take)) throw new TypeError('judge: the take must come from calibrate()');
  const strictness = options.strictness ?? 'normal';
  const { kept, dropped } = filterRetriggers(take.notes, options.retriggerMs ?? RETRIGGER_FILTER_MS);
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
    .map((p: PlayedNote) => ({ ...p, bar: barOf(p.t, expected, options.barStarts) }));
  return {
    notes,
    extras,
    filtered: dropped,
    summary: summarise(notes, extras.length, dropped.length, options.precisionFloorMs),
    strictness,
  };
}
