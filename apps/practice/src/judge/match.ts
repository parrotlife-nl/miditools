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

/**
 * Expected notes without doubles: a note on the same key at the same time as an earlier one (a unison doubled in
 * two tracks) is one note to play, so only the first is kept. Without this the two would get a zero-width window.
 */
export function dedupeExpected(expected: readonly ExpectedNote[]): ExpectedNote[] {
  const seen = new Set<string>();
  return expected.filter((n) => {
    const k = `${typeof n.key}:${n.key}@${n.t}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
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
 * note's window is a candidate; candidates are taken greedily, globally, smallest |offset| first. Among equal
 * |offsets| the pair whose expected note, then played note, has the fewest candidates still open goes first; then
 * the earlier expected note, then the earlier played note.
 *
 * Why greedy by |offset|: it is the rule as the proposal words it (each expected note takes the closest played
 * note), and it gives the same answer whatever order the notes arrive in. The half-distance windows leave it little
 * to decide: two expected notes on one key share a candidate only when it sits exactly at their midpoint, where the
 * two offsets tie. Preferring the note with fewer options there keeps a pair that a plain earlier-wins rule would
 * lose (72 at 0 and 120, played −70 and 60: 60 goes to 120, so −70 can still pair with 0).
 */
export function matchNotes(expected: readonly ExpectedNote[], played: readonly PlayedNote[], strictness: Strictness): Pair[] {
  return matchInWindows(expected, played, windows(expected, strictness));
}

/**
 * matchNotes with the windows given (`win[i]` belongs to `expected[i]`), so part of a part can be matched with the
 * windows its neighbours set (live grading, live.ts).
 */
export function matchInWindows(expected: readonly ExpectedNote[], played: readonly PlayedNote[], win: readonly { before: number; after: number }[]): Pair[] {
  const byKey = indicesByKey(played);
  const candidates: Pair[] = [];
  expected.forEach((e, ei) => {
    for (const pi of byKey.get(e.key) ?? []) {
      const offsetMs = played[pi].t - e.t;
      if (offsetMs >= -win[ei].before && offsetMs <= win[ei].after) candidates.push({ e: ei, p: pi, offsetMs });
    }
  });
  candidates.sort((a, b) => Math.abs(a.offsetMs) - Math.abs(b.offsetMs));
  // Candidates still open per expected and per played note, kept current as notes are used.
  const openE = new Map<number, number>();
  const openP = new Map<number, number>();
  const byP = new Map<number, Pair[]>();
  const byE = new Map<number, Pair[]>();
  for (const c of candidates) {
    openE.set(c.e, (openE.get(c.e) ?? 0) + 1);
    openP.set(c.p, (openP.get(c.p) ?? 0) + 1);
    if (byP.has(c.p)) byP.get(c.p)!.push(c);
    else byP.set(c.p, [c]);
    if (byE.has(c.e)) byE.get(c.e)!.push(c);
    else byE.set(c.e, [c]);
  }
  const usedE = new Set<number>();
  const usedP = new Set<number>();
  const pairs: Pair[] = [];
  const use = (c: Pair) => {
    usedE.add(c.e);
    usedP.add(c.p);
    pairs.push(c);
    for (const x of byP.get(c.p)!) openE.set(x.e, openE.get(x.e)! - 1);
    for (const x of byE.get(c.e)!) openP.set(x.p, openP.get(x.p)! - 1);
  };
  const open = (c: Pair) => !usedE.has(c.e) && !usedP.has(c.p);
  for (let i = 0; i < candidates.length; ) {
    let j = i;
    while (j < candidates.length && Math.abs(candidates[j].offsetMs) === Math.abs(candidates[i].offsetMs)) j++;
    // Within a tie, the pair whose notes have the fewest other options goes first, so a tie never costs a pair.
    for (;;) {
      const tie = candidates.slice(i, j).filter(open);
      if (!tie.length) break;
      tie.sort(
        (a, b) =>
          openE.get(a.e)! - openE.get(b.e)! ||
          openP.get(a.p)! - openP.get(b.p)! ||
          expected[a.e].t - expected[b.e].t ||
          played[a.p].t - played[b.p].t ||
          a.e - b.e ||
          a.p - b.p,
      );
      use(tie[0]);
    }
    i = j;
  }
  return pairs.sort((a, b) => a.e - b.e);
}
