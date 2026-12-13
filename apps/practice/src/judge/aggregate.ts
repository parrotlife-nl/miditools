/** Feedback figures per bar, per key or voice, worst bars and chord spread (proposal §6, §10), as data. */
import { mean, performanceSpread } from '@miditools/core';
import type { Key, TakeResult } from './types';
import { percent } from './judge';

export interface BarStats {
  bar: number;
  expected: number;
  matched: number;
  missed: number;
  extras: number;
  credit: number;
  /** Mean offset of matched notes, ms; null without matched notes. */
  meanOffsetMs: number | null;
  /** Matched notes played early (offset < 0) and late (offset > 0). */
  early: number;
  late: number;
}

/** One entry per bar from the first to the last bar with an expected or extra note, empty bars included. */
export function perBar(result: TakeResult): BarStats[] {
  const bars = [...result.notes.map((n) => n.expected.bar), ...result.extras.map((x) => x.bar)];
  if (!bars.length) return [];
  const first = Math.min(...bars);
  const last = Math.max(...bars);
  const out: BarStats[] = [];
  const offsets: number[][] = [];
  for (let bar = first; bar <= last; bar++) {
    out.push({ bar, expected: 0, matched: 0, missed: 0, extras: 0, credit: 0, meanOffsetMs: null, early: 0, late: 0 });
    offsets.push([]);
  }
  for (const n of result.notes) {
    const b = out[n.expected.bar - first];
    b.expected++;
    b.credit += n.credit;
    if (n.offsetMs === null) b.missed++;
    else {
      b.matched++;
      offsets[n.expected.bar - first].push(n.offsetMs);
      if (n.offsetMs < 0) b.early++;
      if (n.offsetMs > 0) b.late++;
    }
  }
  for (const x of result.extras) out[x.bar - first].extras++;
  out.forEach((b, i) => (b.meanOffsetMs = offsets[i].length ? mean(offsets[i]) : null));
  return out;
}

export interface KeyStats {
  key: Key;
  expected: number;
  matched: number;
  missed: number;
  extras: number;
  /** Spread (SD after removing the mean) of matched offsets, ms; null without matched notes. */
  spreadMs: number | null;
  /** Mean offset of matched notes, ms; null without matched notes. */
  pushPullMs: number | null;
  /** Mean velocity of the played notes on this key that the retrigger filter kept (matched and extra). */
  meanVelocity: number | null;
}

/** One entry per key (pitch or voice) that was expected or played, in first-appearance order. */
export function perKey(result: TakeResult): KeyStats[] {
  const map = new Map<Key, { s: KeyStats; offsets: number[]; velocities: number[] }>();
  const get = (key: Key) => {
    let e = map.get(key);
    if (!e) {
      e = { s: { key, expected: 0, matched: 0, missed: 0, extras: 0, spreadMs: null, pushPullMs: null, meanVelocity: null }, offsets: [], velocities: [] };
      map.set(key, e);
    }
    return e;
  };
  for (const n of result.notes) {
    const e = get(n.expected.key);
    e.s.expected++;
    if (n.offsetMs === null || !n.played) e.s.missed++;
    else {
      e.s.matched++;
      e.offsets.push(n.offsetMs);
      e.velocities.push(n.played.velocity);
    }
  }
  for (const x of result.extras) {
    const e = get(x.key);
    e.s.extras++;
    e.velocities.push(x.velocity);
  }
  return [...map.values()].map(({ s, offsets, velocities }) => {
    const sp = offsets.length ? performanceSpread(offsets) : null;
    return { ...s, spreadMs: sp?.spread ?? null, pushPullMs: sp?.pushPull ?? null, meanVelocity: velocities.length ? mean(velocities) : null };
  });
}

export interface BarRange {
  from: number;
  to: number;
  expected: number;
  missed: number;
  extras: number;
  credit: number;
  /** 100 × credit ÷ (expected + extras) over the range; null when the range has nothing to judge. */
  score: number | null;
  meanOffsetMs: number | null;
  early: number;
  late: number;
}

/**
 * The worst ranges of `n` consecutive bars, worst first, not overlapping, at most `limit` of them; ranges with a
 * perfect or empty score are left out. Lower score is worse; ties go to the earlier range.
 */
export function worstBars(result: TakeResult, n: number, limit = 1): BarRange[] {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`worstBars: n must be a whole number ≥ 1 (got ${n})`);
  const bars = perBar(result);
  const ranges: BarRange[] = [];
  // A take shorter than n bars gives one range over all of it.
  const count = bars.length ? Math.max(1, bars.length - n + 1) : 0;
  for (let i = 0; i < count; i++) {
    const part = bars.slice(i, i + n);
    const sum = (f: (b: BarStats) => number) => part.reduce((s, b) => s + f(b), 0);
    const expected = sum((b) => b.expected);
    const extras = sum((b) => b.extras);
    const credit = sum((b) => b.credit);
    const matched = sum((b) => b.matched);
    const offsetSum = sum((b) => (b.meanOffsetMs ?? 0) * b.matched);
    ranges.push({
      from: part[0].bar,
      to: part[part.length - 1].bar,
      expected,
      missed: sum((b) => b.missed),
      extras,
      credit,
      score: expected + extras ? percent(credit, expected + extras) : null,
      meanOffsetMs: matched ? offsetSum / matched : null,
      early: sum((b) => b.early),
      late: sum((b) => b.late),
    });
  }
  const candidates = ranges.filter((r) => r.score !== null && r.score < 100).sort((a, b) => a.score! - b.score! || a.from - b.from);
  const chosen: BarRange[] = [];
  for (const r of candidates) {
    if (chosen.length >= limit) break;
    if (chosen.some((c) => r.from <= c.to && c.from <= r.to)) continue;
    chosen.push(r);
  }
  return chosen;
}

/**
 * Spread of each chord as played (proposal §6.2, shown, not scored): for expected notes sharing one time, the
 * distance from the first to the last played note, ms; null when fewer than two of its notes were played. Only for
 * a key part: drum hits on one beat are not a chord, so a drum part has none.
 */
export function chordSpreads(result: TakeResult, part: 'keys' | 'drums'): { t: number; bar: number; spreadMs: number | null }[] {
  if (part === 'drums') return [];
  const groups = new Map<number, { bar: number; times: number[]; size: number }>();
  for (const n of result.notes) {
    const g = groups.get(n.expected.t) ?? { bar: n.expected.bar, times: [], size: 0 };
    g.size++;
    if (n.played && n.offsetMs !== null) g.times.push(n.played.t);
    groups.set(n.expected.t, g);
  }
  return [...groups.entries()]
    .filter(([, g]) => g.size > 1)
    .sort((a, b) => a[0] - b[0])
    .map(([t, g]) => ({ t, bar: g.bar, spreadMs: g.times.length > 1 ? Math.max(...g.times) - Math.min(...g.times) : null }));
}
