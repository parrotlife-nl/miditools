/**
 * Grading while a take runs, at a cost that stays flat over the take. Matching is per key and every expected note's
 * window ends at half the distance to its neighbours on that key, so windows on a key never overlap (they can only
 * touch). A new played note can therefore change only the expected notes whose windows contain it, plus any chain
 * of neighbours linked through a played note sitting exactly where two windows touch. Only that component is
 * matched again, with the same rule as the full judge (matchInWindows); the final result still comes from judge().
 */
import { RETRIGGER_FILTER_MS, gradeForOffset, type Strictness } from '@miditools/core';
import { PadFilter } from './retrigger';
import { nearestGridLine, type Subdivision } from './grid';
import { dedupeExpected, matchInWindows, windows } from './match';
import type { ExpectedNote, Key, NoteResult, PlayedNote } from './types';

export interface LiveGrade {
  grade: NoteResult['grade'];
  offsetMs: number | null;
}

/** Index of the first element with time > t in a list sorted by time. */
function upperBound<T>(list: readonly T[], t: number, time: (x: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (time(list[mid]) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Notes received so far (raw), by time; equal times in arrival order, as the whole-take judge's stable sort has them.
 * Returns whether the new note came in before one received earlier (only possible with several input ports): the pad
 * filters decide in time order, so the caller then runs them again over everything.
 */
function insertByTime(list: PlayedNote[], n: PlayedNote): boolean {
  const at = upperBound(list, n.t, (p) => p.t);
  list.splice(at, 0, n);
  return at < list.length - 1;
}

/** Index of the first element with time ≥ t in a list sorted by time. */
function lowerBound<T>(list: readonly T[], t: number, time: (x: T) => number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (time(list[mid]) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface LiveOptions {
  strictness: Strictness;
  /** Subtracted from every played time, once, as calibrate() does. */
  latencyMs: number;
  retriggerMs?: number;
}

export interface LiveJudgeOptions extends LiveOptions {
  /** A drum part: the crosstalk rule applies, as in judge(). */
  drums: boolean;
}

export class LiveJudge {
  private readonly expected: ExpectedNote[];
  private readonly win: { before: number; after: number }[];
  /** Expected indices per key, by time. */
  private readonly byKey = new Map<Key, number[]>();
  /** Kept played notes (calibrated) per key, by time. */
  private readonly played = new Map<Key, PlayedNote[]>();
  private readonly pairOf = new Map<number, { p: PlayedNote; offsetMs: number }>();
  private readonly paired = new Set<PlayedNote>();
  private pads: PadFilter;
  /** Kept played notes (calibrated), by time. */
  private readonly all: PlayedNote[] = [];
  private readonly received: PlayedNote[] = [];
  private readonly indexOf: Map<number, number>;

  constructor(
    part: readonly ExpectedNote[],
    private options: LiveJudgeOptions,
  ) {
    this.expected = dedupeExpected(part);
    this.win = windows(this.expected, options.strictness);
    this.expected.forEach((e, i) => {
      const list = this.byKey.get(e.key) ?? [];
      list.push(i);
      this.byKey.set(e.key, list);
    });
    for (const list of this.byKey.values()) list.sort((a, b) => this.expected[a].t - this.expected[b].t || a - b);
    this.pads = this.newPads();
    this.indexOf = new Map(this.expected.map((e, i) => [e.id, i]));
  }

  private newPads() {
    const o = this.options;
    return new PadFilter(o.retriggerMs ?? RETRIGGER_FILTER_MS, o.drums ? { expected: this.expected, strictness: o.strictness } : null);
  }

  /**
   * A played note (raw, before latency), as it arrives. One that comes in before a later-stamped one (two input
   * ports) has every note so far judged again in time order, so the grades are the whole-take judge's.
   */
  add(raw: PlayedNote) {
    if (!insertByTime(this.received, raw)) return this.place(raw);
    this.pads = this.newPads();
    this.played.clear();
    this.pairOf.clear();
    this.paired.clear();
    this.all.length = 0;
    for (const p of this.received) this.place(p);
  }

  /** One played note, later than (or as late as) every note placed so far. */
  private place(raw: PlayedNote) {
    const n = { ...raw, t: raw.t - this.options.latencyMs };
    if (!this.pads.keep(n)) return;
    this.all.push(n);
    const plays = this.played.get(n.key) ?? [];
    plays.splice(lowerBound(plays, n.t + 1e-9, (p) => p.t), 0, n);
    this.played.set(n.key, plays);
    const idx = this.byKey.get(n.key);
    if (!idx) return;
    const startOf = (k: number) => this.expected[idx[k]].t - this.win[idx[k]].before;
    const endOf = (k: number) => this.expected[idx[k]].t + this.win[idx[k]].after;
    // Windows on a key are ordered and disjoint but for touching ends: the ones containing n.t are adjacent.
    let k = lowerBound(idx, n.t, (i) => this.expected[i].t + this.win[i].after);
    if (k >= idx.length || startOf(k) > n.t) return;
    let lo = k;
    let hi = k;
    while (hi + 1 < idx.length && startOf(hi + 1) <= n.t) hi++;
    // Grow through neighbours whose windows touch at a played note.
    const touches = (a: number, b: number) => {
      const at = endOf(a);
      if (at !== startOf(b)) return false;
      const j = lowerBound(plays, at, (p) => p.t);
      return j < plays.length && plays[j].t === at;
    };
    while (lo > 0 && touches(lo - 1, lo)) lo--;
    while (hi + 1 < idx.length && touches(hi, hi + 1)) hi++;
    const ex = idx.slice(lo, hi + 1);
    const from = startOf(lo);
    const to = endOf(hi);
    const sub = plays.slice(lowerBound(plays, from, (p) => p.t), lowerBound(plays, to + 1e-9, (p) => p.t));
    for (const e of ex) {
      const old = this.pairOf.get(e);
      if (old) this.paired.delete(old.p);
      this.pairOf.delete(e);
    }
    for (const p of sub) this.paired.delete(p);
    const pairs = matchInWindows(
      ex.map((e) => this.expected[e]),
      sub,
      ex.map((e) => this.win[e]),
    );
    for (const pr of pairs) {
      this.pairOf.set(ex[pr.e], { p: sub[pr.p], offsetMs: pr.offsetMs });
      this.paired.add(sub[pr.p]);
    }
  }

  /** The grade of an expected note (by id) once matched, else null. */
  grade(id: number): LiveGrade | null {
    const i = this.indexOf.get(id);
    const pr = i === undefined ? undefined : this.pairOf.get(i);
    return pr ? { grade: gradeForOffset(pr.offsetMs, this.options.strictness), offsetMs: pr.offsetMs } : null;
  }

  /** Kept played notes (calibrated) that matched nothing so far, by time. */
  extras(from = -Infinity, to = Infinity): PlayedNote[] {
    return this.all.filter((p) => p.t >= from && p.t <= to && !this.paired.has(p));
  }
}

/** Against the grid, live: each played note judged on its own against the nearest grid line, as judgeGrid does. */
export class LiveGrid {
  private pads: PadFilter;
  private readonly received: PlayedNote[] = [];
  /** Kept notes graded, by time. */
  readonly graded: { t: number; key: Key; grade: NoteResult['grade'] }[] = [];

  constructor(private options: LiveOptions & { subdivision: Subdivision; bpm: number }) {
    this.pads = new PadFilter(options.retriggerMs ?? RETRIGGER_FILTER_MS, null);
  }

  /** A played note (raw), as it arrives; one before a later-stamped one has all graded again in time order, as LiveJudge. */
  add(raw: PlayedNote) {
    if (!insertByTime(this.received, raw)) return this.place(raw);
    this.pads = new PadFilter(this.options.retriggerMs ?? RETRIGGER_FILTER_MS, null);
    this.graded.length = 0;
    for (const p of this.received) this.place(p);
  }

  private place(raw: PlayedNote) {
    const n = { ...raw, t: raw.t - this.options.latencyMs };
    if (!this.pads.keep(n)) return;
    const line = nearestGridLine(n.t, this.options.subdivision, [{ at: 0, bpm: this.options.bpm }]);
    this.graded.push({ t: n.t, key: n.key, grade: gradeForOffset(n.t - line.t, this.options.strictness) });
  }
}
