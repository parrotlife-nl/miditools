/**
 * The take panel's words and numbers (proposal §10) from a judged take, pure so the wording is tested by hand:
 * score, Notes %, timing verdict with its one-line explanation, push/pull, the three worst bars, and tightness and
 * push/pull per voice (drums) or per track. No praise: a low score always says where and why (§13).
 */
import { GRADE_WINDOWS, MISSED_CREDIT, STRICTNESS, VERDICT_EXPLANATIONS, performanceSpread, verdict, type Verdict } from '@miditools/core';
import { perBar, perKey, worstBars, type BarRange } from '../judge/aggregate';
import type { Key, TakeResult } from '../judge/types';

export const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  tight: 'Tight',
  acceptable: 'Acceptable',
  loose: 'Loose',
  'cant-tell': 'Can’t tell',
  short: 'Short',
};

/** One line per figure of the take panel (Core spec §7: every statistic has a one-line explanation). */
export const EXPLAIN = {
  score: `Credit per note (${GRADE_WINDOWS.map((g) => `${g.grade[0].toUpperCase()}${g.grade.slice(1)} ${g.credit}`).join(', ')}, missed ${MISSED_CREDIT}) over all expected and extra notes, out of 100.`,
  notes: 'How many of the expected notes you played, whatever their timing.',
  pushPull: 'Your average offset from the beat: behind is late, ahead is early.',
} as const;

export interface GroupRow {
  name: string;
  /** Matched notes the figures come from. */
  notes: number;
  /** Verdict word for this group's spread, or '–' without matched notes. */
  tightness: string;
  spread: string;
  pushPull: string;
}

export interface TakeReport {
  score: string;
  notes: string;
  verdict: { word: Verdict | null; label: string; explanation: string; reason: string };
  pushPull: string;
  /** Up to three lines, worst first; empty when every bar was perfect. */
  worst: string[];
  /** The bars of each line (1-based), for its "Loop these bars" button. */
  worstRanges: { from: number; to: number }[];
  /** 'voice' for a drum part, 'track' otherwise. */
  groupBy: 'voice' | 'track';
  groups: GroupRow[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Push/pull in musician words: "30 ms behind", "12 ms ahead", "on the beat" when it rounds to 0. */
export function pushPullText(ms: number | null): string {
  if (ms === null) return '–';
  const r = Math.round(ms);
  if (r === 0) return 'on the beat';
  return r > 0 ? `${r} ms behind` : `${-r} ms ahead`;
}

/** The On window at a strictness, ms: a range whose mean offset is beyond it is named early or late. */
const onWindow = (result: TakeResult) => GRADE_WINDOWS[0].upperMs * STRICTNESS[result.strictness];

/** "bars 9–12: 6 misses, 2 extra notes, late" for one range. */
export function rangeLine(result: TakeResult, r: BarRange): string {
  const where = r.from === r.to ? `bar ${r.from}` : `bars ${r.from}–${r.to}`;
  const parts: string[] = [];
  if (r.missed) parts.push(plural(r.missed, 'miss', 'misses'));
  if (r.extras) parts.push(plural(r.extras, 'extra note', 'extra notes'));
  const lean = r.meanOffsetMs === null ? null : r.meanOffsetMs > onWindow(result) ? 'late' : r.meanOffsetMs < -onWindow(result) ? 'early' : null;
  if (lean) parts.push(lean);
  else {
    const notOn = result.notes.filter((n) => n.expected.bar >= r.from && n.expected.bar <= r.to && (n.grade === 'close' || n.grade === 'off')).length;
    if (notOn) parts.push(`${plural(notOn, 'note', 'notes')} Close or Off`);
  }
  return `${where}: ${parts.join(', ')}`;
}

/** Ranges of 4 bars for a piece of 12 bars or more, single bars for a shorter one. */
export const rangeSize = (bars: number) => (bars >= 12 ? 4 : 1);

export function takeReport(result: TakeResult, options: { drums: boolean; nameOf: (key: Key) => string; trackName: (track: number) => string; precisionFloorMs: number }): TakeReport {
  const s = result.summary;
  const bars = perBar(result).length;
  const v = s.verdict;
  const groups: GroupRow[] = [];
  const worst = worstBars(result, rangeSize(bars), 3);
  const row = (name: string, offsets: number[]): GroupRow => {
    if (!offsets.length) return { name, notes: 0, tightness: '–', spread: '–', pushPull: '–' };
    const sp = performanceSpread(offsets);
    const word = verdict('performance-spread', sp.spread, { samples: sp.n, precisionFloorMs: options.precisionFloorMs }).verdict;
    return { name, notes: sp.n, tightness: VERDICT_LABELS[word], spread: `${sp.spread.toFixed(1)} ms`, pushPull: pushPullText(sp.pushPull) };
  };
  if (options.drums) {
    // In note order, like the lanes.
    for (const k of perKey(result).sort((a, b) => Number(a.key) - Number(b.key))) {
      const offsets = result.notes.filter((n) => n.expected.key === k.key && n.offsetMs !== null).map((n) => n.offsetMs!);
      if (k.expected) groups.push(row(options.nameOf(k.key), offsets));
    }
  } else {
    const tracks = [...new Set(result.notes.map((n) => n.expected.track ?? 0))].sort((a, b) => a - b);
    for (const t of tracks) {
      const offsets = result.notes.filter((n) => (n.expected.track ?? 0) === t && n.offsetMs !== null).map((n) => n.offsetMs!);
      groups.push(row(options.trackName(t), offsets));
    }
  }
  return {
    score: s.score === null ? '–' : `${Math.round(s.score)}`,
    notes: s.notesPct === null ? '–' : `${Math.round(s.notesPct)}%`,
    verdict: v
      ? { word: v.verdict, label: VERDICT_LABELS[v.verdict], explanation: VERDICT_EXPLANATIONS[v.verdict], reason: v.reason }
      : { word: null, label: '–', explanation: 'No notes were matched, so there is no timing to judge.', reason: '' },
    pushPull: pushPullText(s.pushPullMs),
    worst: worst.map((r) => rangeLine(result, r)),
    worstRanges: worst.map((r) => ({ from: r.from, to: r.to })),
    groupBy: options.drums ? 'voice' : 'track',
    groups,
  };
}

export interface BarShade {
  bar: number;
  /** 100 × credit ÷ (expected + extras) for the bar; null when it had nothing to judge. */
  score: number | null;
  missed: number;
  label: string;
}

/** One entry per bar of the piece (1…barCount) for the overview strip, with a text label for screen readers. */
export function barShades(result: TakeResult, barCount: number): BarShade[] {
  const by = new Map(perBar(result).map((b) => [b.bar, b]));
  return Array.from({ length: barCount }, (_, i) => {
    const bar = i + 1;
    const b = by.get(bar);
    const denom = b ? b.expected + b.extras : 0;
    const score = b && denom ? (100 * b.credit) / denom : null;
    const missed = b?.missed ?? 0;
    const label = score === null ? `Bar ${bar}: nothing to play` : `Bar ${bar}: ${Math.round(score)}${missed ? `, ${plural(missed, 'miss', 'misses')}` : ''}`;
    return { bar, score, missed, label };
  });
}
