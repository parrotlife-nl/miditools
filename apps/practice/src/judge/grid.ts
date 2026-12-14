/** Against-the-grid takes (proposal §6.1): every played note judged against the nearest grid line. */
import { PPQ, RETRIGGER_FILTER_MS, gradeForOffset, msToTick, tickToMs, type Strictness, type TempoMap } from '@miditools/core';
import { isCalibrated, type CalibratedTake } from './calibrate';
import { creditFor, summarise } from './judge';
import { filterPads } from './retrigger';
import type { NoteResult, TakeResult } from './types';

export type Subdivision = '8th' | '16th' | 'triplet';

/** Grid step in ticks of the shared grid (PPQ per quarter); triplets are eighth-note triplets. */
export const GRID_TICKS: Readonly<Record<Subdivision, number>> = { '8th': PPQ / 2, '16th': PPQ / 4, triplet: PPQ / 3 };

export interface GridOptions {
  subdivision: Subdivision;
  /** Tempo map on the shared tick grid; tick 0 is at ms 0 of the take's timeline. */
  tempoMap: TempoMap;
  /** Meter for bar numbers, default 4/4. */
  beatsPerBar?: number;
  strictness?: Strictness;
  retriggerMs?: number;
  precisionFloorMs: number;
}

/** Time (ms) of the grid line nearest to `t`; a note exactly between two lines takes the earlier one. */
export function nearestGridLine(t: number, subdivision: Subdivision, tempoMap: TempoMap): { tick: number; t: number } {
  const step = GRID_TICKS[subdivision];
  const k = Math.floor(msToTick(Math.max(0, t), tempoMap) / step);
  const a = { tick: k * step, t: tickToMs(k * step, tempoMap) };
  const b = { tick: (k + 1) * step, t: tickToMs((k + 1) * step, tempoMap) };
  return t - a.t <= b.t - t ? a : b;
}

/**
 * Judges each played note against its nearest grid line. Score = 100 × average credit (§9.2); Notes % is null, as
 * there are no expected notes. There are no misses or extras in the §9.2 sense, but a note further from every line
 * than the Off window (possible with 8ths or triplets, and at Strict) gets the grade "missed" and no credit: it is
 * a played note that hit no line, kept in the score rather than dropped so a wild note still costs.
 */
export function judgeGrid(take: CalibratedTake, options: GridOptions): TakeResult {
  if (!isCalibrated(take)) throw new TypeError('judgeGrid: the take must come from calibrate()');
  const strictness = options.strictness ?? 'normal';
  const perBar = (options.beatsPerBar ?? 4) * PPQ;
  // No expected notes to tell crosstalk from a ghost note, so only the retrigger filter applies.
  const { kept, dropped } = filterPads(take.notes, null, options.retriggerMs ?? RETRIGGER_FILTER_MS);
  const notes: NoteResult[] = kept.map((p, id) => {
    const line = nearestGridLine(p.t, options.subdivision, options.tempoMap);
    const offsetMs = p.t - line.t;
    const grade = gradeForOffset(offsetMs, strictness);
    const beat = (line.tick % perBar) / PPQ + 1;
    return {
      expected: { id, t: line.t, key: p.key, bar: Math.floor(line.tick / perBar) + 1, beatPos: beat },
      grade,
      played: p,
      offsetMs: grade === 'missed' ? null : offsetMs,
      credit: creditFor(grade),
    };
  });
  return { notes, extras: [], filtered: dropped, summary: summarise(notes, 0, dropped.length, options.precisionFloorMs, true), strictness };
}
