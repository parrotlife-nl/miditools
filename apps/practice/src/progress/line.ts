/**
 * Progress per piece in musician language (proposal §10): the short line under the chart and the best take per tempo.
 * Pure rules on stored summaries, so every wording is tested by hand.
 *
 * The line compares takes of one series: the latest take's mode (with wait mode its own) and tempo %, since a score
 * at 60 % or in wait mode is not the same thing as one at full tempo. It names
 * - the score: first take of the series to the latest ("Up from 64 to 81 at 80%"; "Down", "Still", "First take");
 * - the timing word of the latest take, "now" when it differs from the take before it in the series;
 * - where the timing leans: the voice or track whose push/pull is furthest outside the On window (the whole take when
 *   it has one group), "still" when the take before leaned the same way there, "no longer" when that lean is gone.
 */
import { GRADE_WINDOWS, STRICTNESS } from '@miditools/core';
import { TEMPO_MIN_PCT } from '../judge/speed';
import type { TakeSummary } from './record';

const VERDICT_WORDS = { tight: 'tight', acceptable: 'acceptable', loose: 'loose' } as const;

/** The takes the latest one is compared with: same mode, wait or not, and tempo %, oldest first. */
export function seriesOf(takes: readonly TakeSummary[]): TakeSummary[] {
  const last = takes[takes.length - 1];
  if (!last) return [];
  return takes.filter((t) => t.mode === last.mode && t.wait === last.wait && t.tempoPct === last.tempoPct);
}

interface Lean {
  /** Group name, or null for the whole take. */
  where: string | null;
  dir: 'late' | 'early';
}

/** Where a take leans outside its On window: the group furthest out, or the whole take when it has one group. */
export function leanOf(t: TakeSummary): Lean | null {
  const on = GRADE_WINDOWS[0].upperMs * STRICTNESS[t.strictness];
  const dir = (ms: number | null): Lean['dir'] | null => (ms === null ? null : ms > on ? 'late' : ms < -on ? 'early' : null);
  if (t.groups.length <= 1) {
    const d = dir(t.pushPullMs);
    return d ? { where: null, dir: d } : null;
  }
  let best: { g: TakeSummary['groups'][number]; d: Lean['dir'] } | null = null;
  for (const g of t.groups) {
    const d = dir(g.pushPullMs);
    if (d && (!best || Math.abs(g.pushPullMs!) > Math.abs(best.g.pushPullMs!))) best = { g, d };
  }
  return best ? { where: best.g.name, dir: best.d } : null;
}

const round = (x: number) => String(Math.round(x));

/** "on the snare" for a drum voice, "on Bass" for a track. */
const onWhere = (t: TakeSummary, where: string | null) => (where === null ? '' : t.groupBy === 'voice' ? ` on the ${where.toLowerCase()}` : ` on ${where}`);

/** The line under the progress chart; empty without takes. */
export function progressLine(takes: readonly TakeSummary[]): string {
  const series = seriesOf(takes);
  const last = series[series.length - 1];
  if (!last) return '';
  const first = series[0];
  const prev = series.length > 1 ? series[series.length - 2] : null;
  const at = `at ${last.tempoPct}%${last.wait ? ' in wait mode' : ''}`;
  let head: string;
  if (last.score === null) head = `No score yet ${at}`;
  else if (series.length === 1 || first.score === null) head = `First take ${at}: ${round(last.score)}`;
  else {
    const a = Math.round(first.score);
    const b = Math.round(last.score);
    head = b > a ? `Up from ${a} to ${b} ${at}` : b < a ? `Down from ${a} to ${b} ${at}` : `Still ${b} ${at}`;
  }
  const clauses: string[] = [];
  const word = last.verdict && last.verdict in VERDICT_WORDS ? VERDICT_WORDS[last.verdict as keyof typeof VERDICT_WORDS] : null;
  if (word) {
    if (prev && prev.verdict !== last.verdict) clauses.push(`timing now ${word}`);
    else if (prev && word !== 'tight') clauses.push(`timing still ${word}`);
    else clauses.push(`timing ${word}`);
  }
  if (!last.wait) {
    const now = leanOf(last);
    const before = prev ? leanOf(prev) : null;
    if (now) clauses.push(`${before && before.dir === now.dir && before.where === now.where ? 'still ' : ''}${now.dir}${onWhere(last, now.where)}`);
    else if (before) clauses.push(`no longer ${before.dir}${onWhere(prev!, before.where)}`);
  }
  return `${head}${clauses.length ? `; ${clauses.join(', ')}` : ''}.`;
}

export interface BestAtTempo {
  mode: TakeSummary['mode'];
  tempoPct: number;
  wait: boolean;
  takes: number;
  best: TakeSummary;
}

/**
 * The best take per tempo %, modes apart as in seriesOf (Notes and timing, Groove, wait mode), fastest first; takes
 * without a score are counted, never best.
 */
export function bestPerTempo(takes: readonly TakeSummary[]): BestAtTempo[] {
  const by = new Map<string, { mode: TakeSummary['mode']; tempoPct: number; wait: boolean; takes: number; best: TakeSummary | null }>();
  for (const t of takes) {
    const k = `${t.mode}|${t.tempoPct}|${t.wait}`;
    const e = by.get(k) ?? { mode: t.mode, tempoPct: t.tempoPct, wait: t.wait, takes: 0, best: null };
    e.takes++;
    if (t.score !== null && (!e.best || t.score > e.best.score!)) e.best = t;
    by.set(k, e);
  }
  return [...by.values()]
    .filter((e): e is BestAtTempo => e.best !== null)
    .sort((a, b) => b.tempoPct - a.tempoPct || Number(a.wait) - Number(b.wait) || a.mode.localeCompare(b.mode));
}

/**
 * Lightness of a chart point for its tempo % (§10: points shaded by tempo): 0 at full tempo and above (the data colour
 * itself), up to 0.7 at the slowest tempo (mixed 70 % towards the text colour), as the grades are shaded (§13).
 */
export function tempoShade(tempoPct: number, minPct = TEMPO_MIN_PCT): number {
  const x = (100 - tempoPct) / (100 - minPct);
  return Math.round(Math.max(0, Math.min(1, x)) * 70) / 100;
}
