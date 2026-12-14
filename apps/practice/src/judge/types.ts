/** Shapes of Practice's judging (proposal §9). Times are ms on the take's timeline; offsets are played − expected. */
import type { Grade, Strictness, VerdictResult } from '@miditools/core';

/** A pitch (keys) or a drum voice (pads); notes pair only with the same key. */
export type Key = number | string;

export interface ExpectedNote {
  id: number;
  /** ms on the take's timeline. */
  t: number;
  key: Key;
  /** 1-based bar number. */
  bar: number;
  /** Beat within the bar, 1-based, fractional: 1.5 is the "and" of beat 1. */
  beatPos?: number;
  /** Track index in the source file. */
  track?: number;
}

export interface PlayedNote {
  /** ms on the take's timeline, as received (before latency calibration). */
  t: number;
  key: Key;
  velocity: number;
}

/** A note's grade with a matched offset: on, close or off. */
export type HitGrade = Exclude<Grade, 'missed' | 'extra'>;

export interface NoteResult {
  expected: ExpectedNote;
  grade: Exclude<Grade, 'extra'>;
  /** The played note it paired with (calibrated time), or null when missed. */
  played: PlayedNote | null;
  /** Played − expected, ms; positive = late. Null when missed. */
  offsetMs: number | null;
  credit: number;
}

export interface Summary {
  expected: number;
  matched: number;
  extras: number;
  /** Hits the pad filters dropped (§9.3: double triggers, crosstalk): neither matched nor extra. */
  filtered: number;
  grades: Record<Exclude<Grade, 'extra'>, number>;
  credit: number;
  /** 100 × credit ÷ (expected + extras); null when there was nothing to judge. */
  score: number | null;
  /** % of expected notes played, whatever their timing; null without expected notes. */
  notesPct: number | null;
  /** Mean offset of matched notes, ms; negative = ahead (pushing). Null without matched notes. */
  pushPullMs: number | null;
  /** Standard deviation of matched offsets after removing the mean, ms. Null without matched notes. */
  spreadMs: number | null;
  /** The performance-spread row's verdict; null without matched notes. */
  verdict: VerdictResult | null;
}

export interface TakeResult {
  notes: NoteResult[];
  /** Played notes (calibrated) that matched nothing, with the bar they fall in. */
  extras: (PlayedNote & { bar: number })[];
  /** Played notes (calibrated) the pad filters dropped. */
  filtered: PlayedNote[];
  summary: Summary;
  strictness: Strictness;
}
