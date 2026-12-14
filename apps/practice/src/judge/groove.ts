/**
 * The groove strip's figures (proposal §6.1, §10), as data: per voice, the mean signed offset of its matched hits on
 * each step of the bar, folded over every bar of the take, with the number of hits.
 *
 * Step grid: 16ths, unless more of the part's notes land on eighth-note triplets than on 16ths, then triplets; a
 * note on neither counts at its nearest step. Against the grid, the subdivision chosen for the take.
 */
import { mean } from '@miditools/core';
import type { Subdivision } from './grid';
import type { Key, TakeResult } from './types';

export interface BarMeter {
  count: number;
  unit: number;
}

/** Steps per quarter note of each grid. */
export const STEPS_PER_QUARTER: Readonly<Record<Subdivision, number>> = { '8th': 2, '16th': 4, triplet: 3 };

/** Names of the steps within a beat by steps per beat, as counted aloud: 1 & , 1 trip let, 1 e & a. */
const COUNT: Readonly<Record<number, readonly string[]>> = { 1: [''], 2: ['', '&'], 3: ['', ' trip', ' let'], 4: ['', 'e', '&', 'a'] };

/**
 * Labels of a bar's steps, counted in the meter's beats: "1", "1e", "1&", "1a", "2", … With a number of steps per
 * beat that has no counting words (a 16th-note triplet, or triplets in 6/8), steps are numbered and beats marked.
 */
function stepLabels(count: number, perBeat: number): { label: string; beat: boolean }[] {
  const words = COUNT[perBeat];
  return Array.from({ length: count }, (_, i) => {
    const beat = Math.abs(i / perBeat - Math.round(i / perBeat)) < EPS;
    if (!words) return { label: String(i + 1), beat };
    const sub = i % perBeat;
    return { label: `${Math.floor(i / perBeat) + 1}${words[sub]}`, beat: sub === 0 };
  });
}

export interface GrooveVoice {
  key: Key;
  /** Mean offset (ms, played − expected, calibrated) of the hits on each step; null on a step without hits. */
  offsets: (number | null)[];
  /** Matched hits on each step. */
  hits: number[];
}

export interface Groove {
  grid: Subdivision;
  /** One label per step of the bar: "1", "1e", "1&", "1a", "2", … or "1", "1 trip", "1 let", …; `beat` on a beat's first step. */
  steps: { label: string; beat: boolean }[];
  /** In note order, every key with an expected note. */
  voices: GrooveVoice[];
}

const FOUR_FOUR: BarMeter = { count: 4, unit: 4 };
const EPS = 1e-6;

/** Quarter notes from the start of the bar to an expected note. Without a beat position the note is at the bar's start. */
const quartersIn = (beatPos: number | undefined, meter: BarMeter) => ((beatPos ?? 1) - 1) * (4 / meter.unit);

const onGrid = (q: number, perQuarter: number) => Math.abs(q * perQuarter - Math.round(q * perQuarter)) < EPS;

/** The step grid of a part: 16ths unless more of its notes sit on eighth-note triplets than on 16ths. */
export function stepGrid(result: TakeResult, meterOf: (bar: number) => BarMeter = () => FOUR_FOUR): '16th' | 'triplet' {
  let sixteenths = 0;
  let triplets = 0;
  for (const n of result.notes) {
    const q = quartersIn(n.expected.beatPos, meterOf(n.expected.bar));
    if (onGrid(q, STEPS_PER_QUARTER['16th'])) sixteenths++;
    if (onGrid(q, STEPS_PER_QUARTER.triplet)) triplets++;
  }
  return triplets > sixteenths ? 'triplet' : '16th';
}

/**
 * The groove of a take. `grid` is the step grid (against the grid: the take's subdivision); without it, the part's
 * own (stepGrid). The bar is the longest of the take's bars, so a shorter bar fills only its first steps.
 */
export function grooveSteps(result: TakeResult, options: { grid?: Subdivision; meterOf?: (bar: number) => BarMeter } = {}): Groove {
  const meterOf = options.meterOf ?? (() => FOUR_FOUR);
  const grid = options.grid ?? stepGrid(result, meterOf);
  const perQuarter = STEPS_PER_QUARTER[grid];
  const bars = [...new Set(result.notes.map((n) => n.expected.bar))];
  // The longest bar sets the strip; its meter names the steps.
  const meter = bars.map(meterOf).reduce<BarMeter | null>((a, m) => (!a || m.count / m.unit > a.count / a.unit ? m : a), null) ?? FOUR_FOUR;
  const count = Math.ceil(((meter.count * 4) / meter.unit) * perQuarter - EPS);
  const steps = stepLabels(count, (perQuarter * 4) / meter.unit);
  const byKey = new Map<Key, number[][]>();
  for (const n of result.notes) {
    let v = byKey.get(n.expected.key);
    if (!v) byKey.set(n.expected.key, (v = Array.from({ length: count }, () => [])));
    if (n.offsetMs === null) continue;
    // A note just before the next bar's 1 rounds to that step: it anticipates the downbeat.
    const step = Math.round(quartersIn(n.expected.beatPos, meterOf(n.expected.bar)) * perQuarter) % count;
    v[step].push(n.offsetMs);
  }
  const voices = [...byKey.entries()]
    .sort((a, b) => (typeof a[0] === 'number' && typeof b[0] === 'number' ? a[0] - b[0] : String(a[0]).localeCompare(String(b[0]))))
    .map(([key, per]) => ({ key, offsets: per.map((o) => (o.length ? mean(o) : null)), hits: per.map((o) => o.length) }));
  return { grid, steps, voices };
}

/**
 * Hits per step of one voice as a line of text, since the shared strip shows offsets only: steps with the same
 * count are grouped, e.g. "112 hits on 1, 3; 111 hits on 2&". "no hits" when the voice was never played.
 */
export function hitsLine(voice: Pick<GrooveVoice, 'hits'>, steps: readonly { label: string }[]): string {
  const groups = new Map<number, string[]>();
  voice.hits.forEach((n, i) => {
    if (n) groups.set(n, [...(groups.get(n) ?? []), steps[i].label]);
  });
  if (!groups.size) return 'no hits';
  return [...groups.entries()].map(([n, at]) => `${n} ${n === 1 ? 'hit' : 'hits'} on ${at.join(', ')}`).join('; ');
}
