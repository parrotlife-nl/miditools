/**
 * What Practice keeps per piece (proposal §12): a summary of every take and the last takes in full, with what they
 * were judged from, so they can be judged again, replayed and exported. Pure: storage is in store.ts.
 */
import { performanceSpread, type Strictness, type Verdict } from '@miditools/core';
import { perBar, perKey } from '../judge/aggregate';
import { calibrate, sliceTake } from '../judge/calibrate';
import { judgeGrid } from '../judge/grid';
import { judge } from '../judge/judge';
import type { Key, TakeResult } from '../judge/types';
import { chordsOf, judgeWait, type WaitResult } from '../judge/wait';
import type { TakeData } from '../transport';

/** Schema version of every record in the `practice` namespace and of `.mtprogress` files. */
export const PRACTICE_SCHEMA_VERSION = 1;
/** Takes kept in full per piece (§12); older ones keep their summary only. */
export const FULL_TAKES_KEPT = 20;

export type Mode = 'notes' | 'timing';

/** How a take was played. */
export interface TakeMeta {
  id: string;
  /** ISO 8601 time the take ended. */
  date: string;
  mode: Mode;
  wait: boolean;
  strictness: Strictness;
  tempoPct: number;
  /** The loop pass (1-based), or null for a plain take. */
  pass: number | null;
  /** Stopped before the end. */
  partial: boolean;
}

export interface BarSummary {
  bar: number;
  /** 100 × credit ÷ (expected + extras) in the bar; null when it had nothing to judge. */
  score: number | null;
  missed: number;
}

/** Timing of one drum voice or one track. */
export interface GroupSummary {
  name: string;
  /** Matched notes. */
  notes: number;
  pushPullMs: number | null;
  spreadMs: number | null;
}

/** One take in the piece's history. Wait-mode takes have no timing: their timing fields are null and lists empty. */
export interface TakeSummary extends TakeMeta {
  score: number | null;
  notesPct: number | null;
  pushPullMs: number | null;
  spreadMs: number | null;
  verdict: Verdict | null;
  bars: BarSummary[];
  groupBy: 'voice' | 'track';
  groups: GroupSummary[];
}

/** A take kept in full: enough to judge it again, replay it and export it. */
export interface FullTake extends TakeMeta {
  data: TakeData;
  /** Played on drums: the MIDI export puts it on channel 10. */
  drums: boolean;
  /** Meter of each bar of `barStarts` (part takes), for the replay's bar lines and the MIDI file. */
  meters: [count: number, unit: number][];
}

/** One piece's history: the key is the file's content plus the tracks you play (§12). */
export interface PieceHistory {
  key: string;
  /** File name, or "Against the grid, 16ths". */
  name: string;
  takes: TakeSummary[];
}

/** Part choices, view and strictness per file (§12); calibration lives in the shared setup. */
export interface PieceSettings {
  /** SHA-256 of the file, hex. */
  file: string;
  roles: Record<string, 'play' | 'backing' | 'mute'>;
  /** Falling notes or notation (§7). */
  view: 'falling' | 'notation';
  strictness: Strictness;
}

/** SHA-256 of the bytes, lower-case hex. */
export async function contentHash(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A piece: the file's hash and the rows you play, in a fixed order, so the same choice gives the same key. */
export const pieceKey = (hash: string, playRows: readonly string[]): string => `${hash}|${[...playRows].sort().join(',')}`;
/** Takes against the grid have no file: one history per subdivision. */
export const gridKey = (subdivision: string): string => `grid|${subdivision}`;

/** Names of the groups a take's timing is split into. */
export interface GroupNames {
  drums: boolean;
  nameOf: (key: Key) => string;
  trackName: (track: number) => string;
  precisionFloorMs: number;
}

const groupOf = (name: string, offsets: number[]): GroupSummary => {
  if (!offsets.length) return { name, notes: 0, pushPullMs: null, spreadMs: null };
  const sp = performanceSpread(offsets);
  return { name, notes: sp.n, pushPullMs: sp.pushPull, spreadMs: sp.spread };
};

/** The summary of a judged take (§12: score, notes %, push/pull, spread, per bar; per voice or track for §10's line). */
export function summarize(meta: TakeMeta, r: TakeResult, names: GroupNames): TakeSummary {
  const s = r.summary;
  const groups: GroupSummary[] = [];
  if (names.drums) {
    for (const k of perKey(r).sort((a, b) => Number(a.key) - Number(b.key))) {
      if (!k.expected) continue;
      groups.push(groupOf(names.nameOf(k.key), r.notes.filter((n) => n.expected.key === k.key && n.offsetMs !== null).map((n) => n.offsetMs!)));
    }
  } else {
    for (const t of [...new Set(r.notes.map((n) => n.expected.track ?? 0))].sort((a, b) => a - b)) {
      groups.push(groupOf(names.trackName(t), r.notes.filter((n) => (n.expected.track ?? 0) === t && n.offsetMs !== null).map((n) => n.offsetMs!)));
    }
  }
  return {
    ...meta,
    score: s.score,
    notesPct: s.notesPct,
    pushPullMs: s.pushPullMs,
    spreadMs: s.spreadMs,
    verdict: s.verdict?.verdict ?? null,
    bars: perBar(r).map((b) => ({ bar: b.bar, score: b.expected + b.extras ? (100 * b.credit) / (b.expected + b.extras) : null, missed: b.missed })),
    groupBy: names.drums ? 'voice' : 'track',
    groups,
  };
}

/** A wait-mode take: notes only (§8). */
export function summarizeWait(meta: TakeMeta, r: WaitResult): TakeSummary {
  return { ...meta, score: r.score, notesPct: r.notesPct, pushPullMs: null, spreadMs: null, verdict: null, bars: [], groupBy: 'track', groups: [] };
}

/**
 * Judges a kept take again, at its own strictness or another; the latency is subtracted once, as when it was played.
 * `drums` is the take's own (FullTake.drums), so crosstalk is dropped as it was when the take was played; a wait-mode
 * take is judged at its own strictness only, which places its crosstalk rule's Close window as when it was played.
 */
export function judgeData(d: TakeData, strictness: Strictness, drums: boolean): TakeResult | WaitResult {
  const i = d.input;
  if (i.kind === 'wait') return judgeWait(chordsOf(i.expected).slice(0, i.chords), d.played, { drums, strictness, part: i.expected });
  if (i.kind === 'grid') {
    return judgeGrid(calibrate(d.played.slice(), d.latencyMs), { subdivision: i.subdivision, tempoMap: [{ at: 0, bpm: i.bpm }], strictness, precisionFloorMs: d.precisionFloorMs });
  }
  const played = i.until === null ? d.played.slice() : d.played.filter((p) => p.t <= i.until!);
  const take = sliceTake(calibrate(played, d.latencyMs), i.from, i.to);
  const expected = i.until === null ? i.expected : i.expected.filter((e) => e.t <= i.until!);
  return judge(expected, take, { strictness, drums, precisionFloorMs: d.precisionFloorMs, barStarts: i.barStarts });
}

export const isWaitResult = (r: TakeResult | WaitResult): r is WaitResult => 'advanced' in r;

/**
 * JSON has no infinities: JSON.stringify writes them as null. A part's open window ends and a loop pass's bars before
 * the loop (−∞) are read back here.
 */
export function reviveData(d: TakeData): TakeData {
  const i = d.input;
  if (i.kind !== 'part') return d;
  const raw = i as unknown as { from: number | null; to: number | null; barStarts: (number | null)[] };
  return {
    ...d,
    input: { ...i, from: raw.from ?? -Infinity, to: raw.to ?? Infinity, barStarts: raw.barStarts.map((b) => b ?? -Infinity) },
  };
}
