/** Matching played notes to expected notes (proposal §9.3). */
import { GRADE_WINDOWS, STRICTNESS, type Strictness } from '@miditools/core';
import type { ExpectedNote, Key, PlayedNote } from './types';

/** Width of the Off window at a strictness, ms: beyond it a note is missed. */
export function offWindowMs(strictness: Strictness): number {
  return GRADE_WINDOWS[GRADE_WINDOWS.length - 1].upperMs * STRICTNESS[strictness];
}

/** Indices of the notes on each key. */
export function indicesByKey(notes: readonly { key: Key }[]): Map<Key, number[]> {
  const out = new Map<Key, number[]>();
  notes.forEach((n, i) => {
    const list = out.get(n.key);
    if (list) list.push(i);
    else out.set(n.key, [i]);
  });
  return out;
}

export interface Pair {
  /** Index into the expected array. */
  e: number;
  /** Index into the played array. */
  p: number;
  offsetMs: number;
}

/**
 * The window of each expected note: up to the Off window on each side, but never beyond half the distance to the
 * neighbouring expected note on the same key (both bounds inclusive).
 */
export function windows(expected: readonly ExpectedNote[], strictness: Strictness): { before: number; after: number }[] {
  const off = offWindowMs(strictness);
  const out = expected.map(() => ({ before: off, after: off }));
  for (const idx of indicesByKey(expected).values()) {
    idx.sort((a, b) => expected[a].t - expected[b].t || a - b);
    for (let k = 1; k < idx.length; k++) {
      const half = (expected[idx[k]].t - expected[idx[k - 1]].t) / 2;
      out[idx[k - 1]].after = Math.min(out[idx[k - 1]].after, half);
      out[idx[k]].before = Math.min(out[idx[k]].before, half);
    }
  }
  return out;
}

/**
 * Pairs expected and played notes one to one. Every (expected, played) pair on the same key inside the expected
 * note's window is a candidate; candidates are taken greedily, globally, smallest |offset| first, ties by the
 * earlier expected note, then the earlier played note.
 *
 * Why greedy by |offset|: it is the rule as the proposal words it (each expected note takes the closest played
 * note), and it gives the same answer whatever order the notes arrive in. The half-distance windows leave it little
 * to decide: two expected notes on one key share a candidate only when it sits exactly at their midpoint, and then
 * the smaller offset, or else the earlier expected note, wins.
 */
export function matchNotes(expected: readonly ExpectedNote[], played: readonly PlayedNote[], strictness: Strictness): Pair[] {
  const win = windows(expected, strictness);
  const byKey = indicesByKey(played);
  const candidates: Pair[] = [];
  expected.forEach((e, ei) => {
    for (const pi of byKey.get(e.key) ?? []) {
      const offsetMs = played[pi].t - e.t;
      if (offsetMs >= -win[ei].before && offsetMs <= win[ei].after) candidates.push({ e: ei, p: pi, offsetMs });
    }
  });
  candidates.sort(
    (a, b) =>
      Math.abs(a.offsetMs) - Math.abs(b.offsetMs) ||
      expected[a.e].t - expected[b.e].t ||
      played[a.p].t - played[b.p].t ||
      a.e - b.e ||
      a.p - b.p,
  );
  const usedE = new Set<number>();
  const usedP = new Set<number>();
  const pairs: Pair[] = [];
  for (const c of candidates) {
    if (usedE.has(c.e) || usedP.has(c.p)) continue;
    usedE.add(c.e);
    usedP.add(c.p);
    pairs.push(c);
  }
  return pairs.sort((a, b) => a.e - b.e);
}
