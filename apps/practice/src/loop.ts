/**
 * The loop range (proposal §5 overview strip, §8): a range of whole bars, chosen by dragging across the strip or with
 * the keyboard on it, and the part of the piece it plays. Bars here are 0-based indices into the strip.
 */
import { barSeries, tickToMs, type Meter, type TempoMap } from '@miditools/core';
import type { ExpectedNote } from './judge/types';

export interface BarRange {
  /** First bar, 0-based, inclusive. */
  from: number;
  /** Last bar, 0-based, inclusive. */
  to: number;
}

/** The selection on the strip: the bar it started from and the bar it reaches; the range lies between them. */
export interface StripSelection {
  anchor: number;
  cursor: number;
}

export const rangeOf = (s: StripSelection): BarRange => ({ from: Math.min(s.anchor, s.cursor), to: Math.max(s.anchor, s.cursor) });

/** The bar under `x` on a strip of `count` equal bars from `left` to `left + width`, clamped to the strip. */
export function barAt(x: number, left: number, width: number, count: number): number {
  if (count < 1) throw new RangeError('barAt: the strip needs at least one bar');
  if (!(width > 0)) return 0;
  return Math.min(count - 1, Math.max(0, Math.floor(((x - left) / width) * count)));
}

export type StripKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';
export const STRIP_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];

/**
 * A key on the focused strip: the arrows move one bar, Home and End to the first and last; with Shift the range grows
 * or shrinks from its anchor, without it the range is the one bar reached. Without a selection the first key starts
 * one at bar 1 (End: at the last bar).
 */
export function stripKey(sel: StripSelection | null, key: StripKey, shift: boolean, count: number): StripSelection {
  if (count < 1) throw new RangeError('stripKey: the strip needs at least one bar');
  if (!sel) {
    const at = key === 'End' ? count - 1 : 0;
    return { anchor: at, cursor: at };
  }
  const step = key === 'ArrowLeft' ? sel.cursor - 1 : key === 'ArrowRight' ? sel.cursor + 1 : key === 'Home' ? 0 : count - 1;
  const cursor = Math.min(count - 1, Math.max(0, step));
  return shift ? { anchor: sel.anchor, cursor } : { anchor: cursor, cursor };
}

/** "bars 3–4" or "bar 3", 1-based, as musicians count. */
export const rangeText = (r: BarRange) => (r.from === r.to ? `bar ${r.from + 1}` : `bars ${r.from + 1}–${r.to + 1}`);

/** Start and end (ms of the piece at 100 %) of bars `from` to `to`, from the tempo and meter maps on the shared grid. */
export function rangeMs(r: BarRange, tempo: TempoMap, meterMap: { at: number; meter: Meter }[], meter0: Meter): { start: number; end: number } {
  let start = 0;
  for (const bar of barSeries(meter0, meterMap)) {
    if (bar.index === r.from) start = tickToMs(bar.start, tempo);
    if (bar.index === r.to) return { start, end: tickToMs(bar.start + bar.length, tempo) };
  }
  throw new Error('unreachable: barSeries never ends');
}

/**
 * The BPM a take starts at, for the Speed readout: the file's tempo at the start of bar `firstBar` (0-based) times
 * `pct` / 100, rounded to a whole number. The file's tempo is first rounded to 0.1 BPM, as the file line shows it:
 * a whole BPM is stored in µs per quarter and reads back a hair off (95 BPM as 94.99999).
 */
export function speedBpm(pct: number, firstBar: number, tempo: TempoMap, meterMap: { at: number; meter: Meter }[], meter0: Meter): number {
  let tick = 0;
  for (const bar of barSeries(meter0, meterMap)) {
    if (bar.index === firstBar) {
      tick = bar.start;
      break;
    }
  }
  let bpm = tempo[0].bpm;
  for (const x of tempo) if (x.at <= tick) bpm = x.bpm;
  return Math.round((Math.round(bpm * 10) / 10) * pct / 100);
}

/** The Speed readout: "80% · 100 BPM", or just "80%" when there is nothing to play at a tempo. */
export const speedText = (pct: number, bpm: number | null) => (bpm === null ? `${pct}%` : `${pct}% · ${bpm} BPM`);

/**
 * What a loop pass plays, with times from the loop's start (ms at 100 %): the expected notes from `start` up to
 * `end`, keeping their ids and bar numbers, and the start of each bar of the range.
 */
export function loopPart(expected: readonly ExpectedNote[], barStarts: readonly number[], r: BarRange, span: { start: number; end: number }) {
  return {
    expected: expected.filter((n) => n.t >= span.start && n.t < span.end).map((n) => ({ ...n, t: n.t - span.start })),
    barStarts: Array.from({ length: r.to - r.from + 1 }, (_, i) => (barStarts[r.from + i] ?? span.end) - span.start),
  };
}

/**
 * Bar starts for judging one pass, so extra notes land in the piece's own bar numbers: bars before the loop and its
 * first bar start at −∞ (a note just before the pass belongs to its first bar), the rest at their pass times.
 */
export function passBarStarts(firstBar: number, passBars: readonly number[]): number[] {
  return [...Array.from({ length: firstBar + 1 }, () => -Infinity), ...passBars.slice(1)];
}

/**
 * Where piece time `pos` sits along a strip of `count` equal bars, 0…1: through the bar it falls in by its share of
 * that bar (bars differ in ms with tempo and meter, but are equal on the strip). `endMs` ends the last bar.
 */
export function stripPosition(pos: number, barStarts: readonly number[], count: number, endMs: number): number {
  if (count < 1 || !barStarts.length || pos <= barStarts[0]) return 0;
  let i = 0;
  while (i + 1 < count && i + 1 < barStarts.length && barStarts[i + 1] <= pos) i++;
  const next = i + 1 < count && i + 1 < barStarts.length ? barStarts[i + 1] : endMs;
  const frac = next > barStarts[i] ? Math.min(1, Math.max(0, (pos - barStarts[i]) / (next - barStarts[i]))) : 0;
  return (i + frac) / count;
}
