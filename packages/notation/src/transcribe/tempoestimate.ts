/**
 * Tempo estimation without clock (Score proposal §6.2, option 4, phase 3): the beat from the note onsets, the
 * downbeat from where the low drums and accents fall. A pure function of a live take; the caller shows the result
 * for the user to confirm.
 *
 * Players drift and breathe, so nothing here assumes one tempo across the take: the pulse comes from the intervals
 * between nearby onsets, and a tracker follows it through the take. The estimate is the take's average tempo.
 *
 * Swing that divides the beat evenly (2:1 into triplets, 3:1 into 16ths) leaves every onset on a pulse grid. Lighter
 * or odder swing (1.3:1, 1.5:1, 2.5:1) doesn't: the shortest interval is the short eighth, which divides nothing. Such
 * a take is read on a grid of beats instead, its off-beats all at one phase of the beat, late of the middle.
 */
import { beatsOf, type Meter, type RawRecording } from '@miditools/core';

export interface TempoEstimate {
  /** Quarter notes per minute, rounded to 0.1, as RawTiming.bpm counts it: the take's average. */
  bpm: number;
  /** Time (ms) of bar 1 beat 1: the first downbeat at or before the first note. */
  origin: number;
  /**
   * Half and double the tempo, for the octave a take can't settle by itself (eighths at 72 read as 144); in simple
   * meters also the other division of the beat, 2/3 or 3/2 of it (even triplets at 100 read as eighths at 150). Not
   * for a take read on swung beats: its long and short eighths already settle the division.
   */
  alternatives: number[];
}

/** Fewer onsets than this give no estimate worth showing. */
const MIN_ONSETS = 8;
/** Onsets closer than this are one onset (a chord, a flam). */
const CHORD_MS = 30;
/** Intervals considered for the pulse: from fast 16ths to slow beats, between onsets this close in time. */
const MIN_IOI = 70;
const MAX_IOI = 1600;
/**
 * Interval histogram bins, in ms, smoothed over a player's timing spread. Fixed in ms, not in percent: jitter is a
 * few ms whatever the interval, so percent bins would blur the pulse more than its multiples and favour those.
 */
const BIN_MS = 2;
const SPREAD_BINS = 4;
/** A pulse peak lower than this share of the highest is ornament or noise, not the pulse. */
const PULSE_PEAK = 0.4;
/** The metronome beat a take most likely has, per beat kind: quarters (simple meters), dotted quarters (compound). */
const LIKELY_SIMPLE = 110;
const LIKELY_COMPOUND = 70;
/** Every third pulse at least this much heavier than the average, and by this margin more than other groupings: triplets. */
const ACCENT_MIN = 1.04;
const ACCENT_MARGIN = 0.02;
/** Fewer onsets on the tracked grid than this share: no steady beat. */
const MIN_ON_GRID = 0.7;
/** The tracker tries starting on each of this many first onsets: a stray early note may sit off the beat. */
const START_TRIES = 3;
/** Bar 1 is placed from a line fitted through the on-grid onsets of this many first bars. */
const FIT_BARS = 2;
/** An onset this close to that line always counts for it, however tight the others are. */
const FIT_FLOOR_MS = 5;
/** A swung beat lasts this many short eighths: 2.3 at 1.3:1, 2.5 at 1.5:1, 3.5 at 2.5:1. */
const SWING_SPAN = [2, 4];
/**
 * Where a swung off-beat may sit in the beat: from 1.22:1 to 4:1. Off-beats nearer the middle are straight eighths
 * pushed around by rubato, not swing.
 */
const SWING_PHASE = [0.55, 0.8];
/** Off-beats this close to their median phase are one swing; this share of them must be, or it is no swing. */
const SWING_TOL = 0.06;
const SWING_CLUSTER = 0.8;
/** A swung take has at least this share of its onset weight on the beats. */
const SWING_ON_BEAT = 0.4;

interface Onset {
  t: number;
  /** Weight for the beat: louder onsets and chords count more. */
  w: number;
  /** Weight for the downbeat: low drums, bass notes and accents. */
  down: number;
}

function onsetsOf(raw: RawRecording, drumChannels: number[]): Onset[] {
  const out: Onset[] = [];
  const notes = raw.events.filter((e) => (e.bytes[0] & 0xf0) === 0x90 && e.bytes[2] > 0).sort((a, b) => a.t - b.t);
  for (const e of notes) {
    const [st, p, v] = e.bytes;
    const drum = drumChannels.includes(st & 15);
    // A kick (GM 35/36) marks the downbeat most; a low bass note less; an accent anywhere a little.
    const down = (drum ? (p === 35 || p === 36 ? 3 : 0) : p < 48 ? 1.5 : 0) + (v >= 100 ? 1 : 0);
    const last = out[out.length - 1];
    if (last && e.t - last.t < CHORD_MS) {
      last.w += v / 127;
      last.down = Math.max(last.down, down);
    } else out.push({ t: e.t, w: 0.5 + v / 127, down });
  }
  return out;
}

/**
 * Work done by one estimate, counted so a test can show it grows with the take's length and not with its square:
 * onset pairs weighed for the interval histogram, and onsets the beat tracker stepped over or looked at.
 */
export interface TempoWork {
  pairs: number;
  tracked: number;
}
// Set only while an estimate that asked for counts runs; estimates are synchronous, so it never leaks into another.
let work: TempoWork | null = null;

const binOf = (ms: number) => Math.round((ms - MIN_IOI) / BIN_MS);
const msOf = (bin: number) => MIN_IOI + bin * BIN_MS;

/** How often each interval recurs between nearby onsets, weighted and smoothed over a player's timing spread. */
function intervalsOf(on: Onset[]): number[] {
  const size = binOf(MAX_IOI) + 1;
  const hist = new Array<number>(size).fill(0);
  for (let i = 0; i < on.length; i++)
    for (let j = i + 1; j < on.length && on[j].t - on[i].t <= MAX_IOI; j++) {
      if (work) work.pairs++;
      const d = on[j].t - on[i].t;
      if (d >= MIN_IOI) hist[binOf(d)] += on[i].w * on[j].w;
    }
  return hist.map((_, b) => {
    let s = 0;
    for (let k = -3 * SPREAD_BINS; k <= 3 * SPREAD_BINS; k++) s += (hist[b + k] ?? 0) * Math.exp(-(k * k) / (2 * SPREAD_BINS * SPREAD_BINS));
    return s;
  });
}

/**
 * The pulse (tatum): the shortest interval that recurs strongly between nearby onsets. Its multiples recur too, but
 * an interval shorter than the pulse doesn't, apart from ornaments, which the peak threshold leaves out.
 */
function pulseOf(smooth: number[]): number | null {
  const top = Math.max(...smooth);
  if (!(top > 0)) return null;
  for (let b = 1; b < smooth.length - 1; b++) {
    if (smooth[b] >= PULSE_PEAK * top && smooth[b] >= smooth[b - 1] && smooth[b] >= smooth[b + 1]) return msOf(b);
  }
  return null;
}

/**
 * Follow the pulse from onset `start`: each step expects the next pulse one period on, takes the strongest onset
 * near it and moves halfway towards it, and lets the period follow slowly. Returns the pulse times.
 */
function track(on: Onset[], period: number, start: number): number[] {
  const times = [on[start].t];
  let t = on[start].t;
  let p = period;
  let i = start + 1;
  const end = on[on.length - 1].t + p / 2;
  while (t + p <= end) {
    const want = t + p;
    while (i < on.length && on[i].t < want - p / 3) {
      if (work) work.tracked++;
      i++;
    }
    let best: Onset | null = null;
    for (let j = i; j < on.length && on[j].t <= want + p / 3; j++) {
      if (work) work.tracked++;
      if (Math.abs(on[j].t - want) > p / 4) continue;
      if (!best || on[j].w / (1 + Math.abs(on[j].t - want)) > best.w / (1 + Math.abs(best.t - want))) best = on[j];
    }
    const err = best ? best.t - want : 0;
    t = want + err / 2;
    p += err / 10;
    times.push(t);
  }
  return times;
}

/** Index of the pulse nearest each onset, or -1 for an onset off the grid. */
function slotsOf(on: Onset[], grid: number[]): number[] {
  let k = 0;
  return on.map((o) => {
    while (k + 1 < grid.length && Math.abs(grid[k + 1] - o.t) <= Math.abs(grid[k] - o.t)) k++;
    const p = grid[Math.min(k + 1, grid.length - 1)] - grid[Math.max(k - 1, 0)];
    return Math.abs(grid[k] - o.t) <= p / 8 ? k : -1;
  });
}

/**
 * How strongly onsets group by `g` pulses: the heaviest of the `g` positions against the average, 1 for none. Louder
 * notes, chords and a bass under one position all make it heavier.
 */
function accentOf(on: Onset[], slot: number[], g: number): number {
  const sum = new Array<number>(g).fill(0);
  const count = new Array<number>(g).fill(0);
  on.forEach((o, i) => {
    if (slot[i] < 0) return;
    sum[slot[i] % g] += o.w;
    count[slot[i] % g]++;
  });
  const all = sum.reduce((a, b) => a + b, 0) / count.reduce((a, b) => a + b, 0);
  return Math.max(...sum.map((x, k) => (count[k] ? x / count[k] : 0))) / all;
}

/**
 * Pulses per beat. In compound meters the beat is a dotted quarter of 1, 3 or 6 pulses. In simple meters it is 1, 2
 * or 4 pulses; 3 when the take swings (the middle third of each beat stays empty while the other two sound), or
 * plays triplets with every third pulse heavier, by more than every second or fourth and as much as every sixth.
 * Evenly played triplets carry no such cue and read as duplets of 3/2 the tempo; the estimate offers the other reading.
 */
function pulsesPerBeat(on: Onset[], slot: number[], pulseMs: number, compound: boolean, beats: number): number {
  let groups = compound ? [1, 3, 6] : [1, 2, 4];
  if (!compound) {
    const [a2, a3, a4, a6] = [2, 3, 4, 6].map((g) => accentOf(on, slot, g));
    // A heavier note every three pulses in a meter of three beats may be the bar's downbeat over quarter pulses.
    if (a3 > ACCENT_MIN && a3 > a2 + ACCENT_MARGIN && a3 > a4 + ACCENT_MARGIN && a6 < a3 + ACCENT_MARGIN)
      groups = beats % 3 === 0 ? [1, 3] : [3];
    const share = [0, 0, 0];
    let total = 0;
    on.forEach((o, i) => {
      if (slot[i] < 0) return;
      share[slot[i] % 3] += o.w;
      total += o.w;
    });
    // Try the three ways the beat can start: swing leaves exactly one third nearly empty.
    const sorted = share.map((x) => x / total).sort((a, b) => a - b);
    if (sorted[0] < 0.08 && sorted[1] > 0.25) groups = [3];
  }
  return likeliest(groups, 60000 / pulseMs, compound ? LIKELY_COMPOUND : LIKELY_SIMPLE);
}

/** Of these groupings of pulses at `rate` per minute, the one whose beat is nearest the likely tempo. */
function likeliest(groups: number[], rate: number, likely: number): number {
  return groups.reduce((b, g) => (Math.abs(Math.log2(rate / g / likely)) < Math.abs(Math.log2(rate / b / likely)) ? g : b));
}

/**
 * A grid of swung beats, for a take whose pulse grid misses its off-beats: the beat is either the pulse itself (only
 * some beats carry an off-beat) or the strongest interval of 2 to 4 pulses (the pulse is the short eighth). The
 * off-beats count as on the grid when nearly all sit at one phase of the beat, in the swing range. Returns the grid,
 * the slots of the on-beat onsets (the off-beats get none) and the share on the grid, or null for no swing.
 */
function swingOf(on: Onset[], smooth: number[], pulse: number, total: number): [number[], number[], number] | null {
  const beats = [pulse];
  let peak = -1;
  for (let b = binOf(pulse * SWING_SPAN[0]); b < Math.min(smooth.length - 1, binOf(pulse * SWING_SPAN[1])); b++)
    if (smooth[b] >= smooth[b - 1] && smooth[b] >= smooth[b + 1] && (peak < 0 || smooth[b] > smooth[peak])) peak = b;
  if (peak >= 0) beats.push(msOf(peak));
  let best: [number[], number[], number] | null = null;
  for (const beat of beats)
    for (let start = 0; start < Math.min(START_TRIES, on.length); start++) {
      const grid = track(on, beat, start);
      if (grid.length < 2) continue;
      const slot = slotsOf(on, grid);
      const onBeat = on.reduce((s, o, i) => s + (slot[i] >= 0 ? o.w : 0), 0) / total;
      if (onBeat < SWING_ON_BEAT) continue;
      const offs: { w: number; phase: number }[] = [];
      let k = 0;
      on.forEach((o, i) => {
        if (slot[i] >= 0) return;
        while (k + 1 < grid.length && grid[k + 1] <= o.t) k++;
        if (k + 1 < grid.length && o.t >= grid[k]) offs.push({ w: o.w, phase: (o.t - grid[k]) / (grid[k + 1] - grid[k]) });
      });
      if (!offs.length) continue;
      const median = offs.map((x) => x.phase).sort((a, b) => a - b)[offs.length >> 1];
      if (median < SWING_PHASE[0] || median > SWING_PHASE[1]) continue;
      const offW = offs.reduce((s, x) => s + x.w, 0);
      const swungW = offs.reduce((s, x) => s + (Math.abs(x.phase - median) <= SWING_TOL ? x.w : 0), 0);
      if (swungW < SWING_CLUSTER * offW) continue;
      const share = onBeat + swungW / total;
      if (share >= MIN_ON_GRID && (!best || share > best[2])) best = [grid, slot, share];
    }
  return best;
}

/** The least-squares line through (pulse index, time) points, or null for fewer than two distinct indices. */
function lineOf(pts: number[][]): ((k: number) => number) | null {
  const n = pts.length;
  const mk = pts.reduce((s, [k]) => s + k, 0) / n;
  const mt = pts.reduce((s, [, t]) => s + t, 0) / n;
  const vk = pts.reduce((s, [k]) => s + (k - mk) ** 2, 0);
  if (!(vk > 0)) return null;
  const slope = pts.reduce((s, [k, t]) => s + (k - mk) * (t - mt), 0) / vk;
  return (k) => mt + (k - mk) * slope;
}

/**
 * The estimate for a live take without clock, or null when there are too few notes or no steady beat. `counts`, when
 * given, is filled with the work done (for the speed test).
 */
export function estimateTempo(raw: RawRecording, meter: Meter, drumChannels: number[] = [9], counts?: TempoWork): TempoEstimate | null {
  work = counts ?? null;
  try {
    return estimate(raw, meter, drumChannels);
  } finally {
    work = null;
  }
}

function estimate(raw: RawRecording, meter: Meter, drumChannels: number[]): TempoEstimate | null {
  const on = onsetsOf(raw, drumChannels);
  if (on.length < MIN_ONSETS) return null;
  const smooth = intervalsOf(on);
  const pulse = pulseOf(smooth);
  if (!pulse) return null;
  const total = on.reduce((s, o) => s + o.w, 0);
  let grid: number[] = [];
  let slot: number[] = [];
  let onGrid = -1;
  for (let start = 0; start < Math.min(START_TRIES, on.length); start++) {
    const g = track(on, pulse, start);
    const sl = slotsOf(on, g);
    const share = on.reduce((s, o, i) => s + (sl[i] >= 0 ? o.w : 0), 0) / total;
    if (share > onGrid) [grid, slot, onGrid] = [g, sl, share];
  }
  const { beats, len } = beatsOf(meter);
  const compound = len === 720;
  let swing = false;
  if (onGrid < MIN_ON_GRID && !compound) {
    const sw = swingOf(on, smooth, pulse, total);
    if (sw) [grid, slot, onGrid, swing] = [...sw, true];
  }
  if (onGrid < MIN_ON_GRID || grid.length < 2) return null;
  const avgPulse = (grid[grid.length - 1] - grid[0]) / (grid.length - 1);
  // A swung grid's pulse is the beat, or the eighth when the 16ths swing.
  const per = swing ? likeliest([1, 2, 4], 60000 / avgPulse, LIKELY_SIMPLE) : pulsesPerBeat(on, slot, avgPulse, compound, beats);
  // The downbeat: the pulse of the bar where low drums, bass and accents fall most.
  const slots = beats * per;
  const weight = new Array<number>(slots).fill(0);
  on.forEach((o, i) => {
    if (slot[i] >= 0) weight[slot[i] % slots] += o.down + o.w * 0.1;
  });
  const down = weight.indexOf(Math.max(...weight));
  // The grid starts on one onset's own time, early or late: place bar 1 from a line through the first bars' onsets
  // instead, fitted again without the ones far off it so that one early note doesn't tilt it.
  let fit = on.map((o, i) => [slot[i], o.t]).filter(([k]) => k >= 0 && k < down + FIT_BARS * slots);
  const first = lineOf(fit);
  let line = first;
  if (first) {
    const off = fit.map(([k, t]) => Math.abs(t - first(k)));
    const limit = Math.max(FIT_FLOOR_MS, 2.5 * [...off].sort((a, b) => a - b)[off.length >> 1]);
    fit = fit.filter((_, i) => off[i] <= limit);
    line = lineOf(fit) ?? first;
  }
  // Bar 1: the first downbeat at or before the first onset, extrapolated before the grid when the take opens on a pickup.
  const barMs = slots * avgPulse;
  let origin = line ? line(down) : grid[down];
  while (origin > on[0].t + avgPulse / 4) origin -= barMs;
  const bpm = (60000 / (avgPulse * per)) * (len / 480);
  const round = (x: number) => Math.round(x * 10) / 10;
  return { bpm: round(bpm), origin, alternatives: [round(bpm / 2), round(bpm * 2), ...(compound || swing ? [] : [round(per === 3 ? bpm * 1.5 : (bpm * 2) / 3)])] };
}
