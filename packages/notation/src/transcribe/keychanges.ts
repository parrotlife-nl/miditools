/**
 * Key changes (Score proposal §6.8, phase 3): key detection on sliding 8-bar windows, proposing a change only where a
 * new key signature lasts at least 8 bars. A bar that fits the old signature better vetoes the change, unless the next 2
 * sounding bars both fit the new one strictly better: one outlier (a dominant, a borrowed chord, a chromatic run) is part
 * of the new key, a bar the music after doesn't confirm is not. A pure function of the transcribed score, run after
 * transcription.
 */
import { detectKey, type KeyCandidate, type KeySig } from '@miditools/core';
import type { ScoreModel } from '../model/score';
import { durTicks } from './beams';

export interface KeyChange {
  /** Bar index (0-based) where the new key starts. */
  measure: number;
  key: KeySig;
  /** detectKey's best and runner-up for the window of bars from `measure` on; the proposed key is the best of them with its signature, or the local key that found the change when neither has it. */
  candidates: KeyCandidate[];
}

/** Bars a change must last, and the window detection runs on (§6.8). */
export const KEY_WINDOW_BARS = 8;
/** Below this correlation a window has no clear key and keeps the key in force. */
const MIN_SCORE = 0.5;

/** Duration-weighted pitch-class histogram per bar, melodic parts only (drums excluded, as for the whole piece). */
export function barHistograms(score: ScoreModel): number[][] {
  const out = score.measures.map(() => new Array<number>(12).fill(0));
  for (const p of score.parts) {
    if (p.drum) continue;
    for (const st of p.staves)
      st.measures.forEach((m, mi) => {
        for (const v of m.voices)
          for (const e of v.events) {
            if (e.kind !== 'note' || e.grace) continue;
            const len = durTicks(e);
            for (const n of e.notes) out[mi][((n.pitch % 12) + 12) % 12] += len;
          }
      });
  }
  return out;
}

const sum = (hs: number[][]) => hs.reduce((acc, h) => acc.map((x, i) => x + h[i]), new Array<number>(12).fill(0));

/** Pitch classes of a key signature's scale (the mode doesn't change which notes it holds). */
function scaleOf(fifths: number): Set<number> {
  const tonic = (((fifths * 7) % 12) + 12) % 12;
  return new Set([0, 2, 4, 5, 7, 9, 11].map((x) => (x + tonic) % 12));
}
const outside = (h: number[], fifths: number) => {
  const sc = scaleOf(fifths);
  return h.reduce((acc, x, pc) => acc + (sc.has(pc) ? 0 : x), 0);
};

/**
 * Proposed key changes after the opening key, in bar order. Only a change of signature counts: a move to the
 * relative major or minor keeps the same signature and is left alone (§6.8, modal material).
 */
export function detectKeyChanges(score: ScoreModel, opening: KeySig, windowBars = KEY_WINDOW_BARS): KeyChange[] {
  const hists = barHistograms(score);
  const n = hists.length;
  if (n < 2 * windowBars) return [];
  // The local key of a bar: detection on the window around it, so the local key turns where most of the window has.
  const before = Math.floor((windowBars - 1) / 2);
  const sounds = hists.map((h) => h.some((x) => x > 0));
  // A bar with no notes of its own has no key: a window reaching into the bars around it would lend it theirs.
  const local = hists.map((_, b) => {
    if (!sounds[b]) return null;
    const from = Math.max(0, Math.min(n - windowBars, b - before));
    const best = detectKey(sum(hists.slice(from, from + windowBars)))[0];
    return best.score >= MIN_SCORE ? best : null;
  });
  const changes: KeyChange[] = [];
  let current = opening;
  // A change lasts at least a window, so the next one can't start sooner.
  let earliest = 1;
  let b = 1;
  while (b < n) {
    const k = local[b];
    if (!k || k.fifths === current.fifths) {
      b++;
      continue;
    }
    // A run of bars with this signature; bars without a clear key don't break it, but only the bars in the key count.
    let end = b;
    let inKey = 0;
    for (; end < n && (!local[end] || local[end]!.fifths === k.fifths); end++) if (local[end]) inKey++;
    // The window blurs a bar at the edges of a section (they come out as a blend of the keys on both sides), so a
    // section of 8 bars shows 7 in its key and one of 7 bars at most 6.
    if (inKey < windowBars - 1) {
      b = end;
      continue;
    }
    // A single bar on the new side may fit the old signature better (a dominant of a minor key, a chromatic run, a
    // borrowed chord) and still belong to the new key; it does when the next 2 sounding bars fit the new signature
    // strictly better. Two such bars in a row, or a lone one that the music after doesn't confirm, still count.
    const oldFits = (y: number) => outside(hists[y], current.fifths) < outside(hists[y], k.fifths);
    const exempt = (y: number) => {
      if (!oldFits(y)) return false;
      let confirmed = 0;
      for (let z = y + 1; z < n && confirmed < 2; z++) {
        if (!sounds[z]) continue;
        if (outside(hists[z], k.fifths) >= outside(hists[z], current.fifths)) return false;
        confirmed++;
      }
      return confirmed === 2;
    };
    // Place the bar line: the split near the run's start that leaves the fewest notes outside each side's scale, an
    // exempt bar on the new side costing nothing. Exemptions alone would let the old key's last bars slide into the
    // new side, so a tie goes to the split with fewer outside notes before exemptions, then to the one nearest where
    // the run starts.
    let at = b;
    let best = [Infinity, Infinity];
    for (let x = Math.max(earliest, b - before - 1); x <= Math.min(n - windowBars, b + before + 1); x++) {
      let cost = 0;
      let raw = 0;
      for (let y = Math.max(0, b - windowBars); y < Math.min(n, b + windowBars); y++) {
        const out = y < x ? outside(hists[y], current.fifths) : outside(hists[y], k.fifths);
        raw += out;
        if (y < x || !exempt(y)) cost += out;
      }
      if (cost < best[0] || (cost === best[0] && (raw < best[1] || (raw === best[1] && Math.abs(x - b) < Math.abs(at - b)))))
        [at, best] = [x, [cost, raw]];
    }
    if (best[0] === Infinity) {
      b = end;
      continue;
    }
    // Lasting 8 bars is judged on the bars themselves: none of the first 8 with notes from the change may fit the old
    // signature better than the new one unless exempt. A short move to a neighbouring key, which windows over the old
    // key's material already read as the new one, fails here, and so does a section that runs into silence.
    let sounding = 0;
    let holds = true;
    for (let y = at; y < n && sounding < windowBars; y++) {
      if (!sounds[y]) continue;
      sounding++;
      if (oldFits(y) && !exempt(y)) holds = false;
    }
    if (!holds || sounding < windowBars) {
      b = end;
      continue;
    }
    const candidates = detectKey(sum(hists.slice(at, at + windowBars)));
    const key = candidates.find((c) => c.fifths === k.fifths) ?? k;
    changes.push({ measure: at, key: { fifths: key.fifths, mode: key.mode }, candidates });
    current = key;
    earliest = at + windowBars;
    b = Math.max(end, earliest);
  }
  return changes;
}
