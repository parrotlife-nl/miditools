/** Words and number formats shared by the Timing UI. */
import type { Verdict, VerdictResult } from '@miditools/core';
import type { SetupFloor } from '@miditools/core';
import type { Judgement, TestId } from '../types';

export interface TestInfo {
  id: TestId;
  name: string;
  /** The question the test answers, in musician words. */
  question: string;
}

export const TESTS: readonly TestInfo[] = [
  { id: 'self-test', name: 'Self-test', question: 'How precise are this browser’s timestamps?' },
  { id: 'clock-stability', name: 'Clock stability', question: 'Does this device send a steady clock, and at the tempo it says?' },
  { id: 'clock-follow', name: 'Clock follow', question: 'When this device follows a clock, how steadily does it play?' },
  { id: 'round-trip', name: 'Round-trip latency', question: 'How long does a message take out and back, and how much does that vary?' },
  { id: 'drift', name: 'Drift between devices', question: 'Do two devices on one clock stay together?' },
  { id: 'own-clock', name: 'Timing’s own clock', question: 'How steady is the clock this browser sends?' },
];

export const testInfo = (id: TestId): TestInfo => TESTS.find((t) => t.id === id)!;

export const VERDICT_WORDS: Readonly<Record<Verdict, string>> = {
  tight: 'Tight',
  acceptable: 'Acceptable',
  loose: 'Loose',
  'cant-tell': 'Can’t tell',
  short: 'Short',
};

/** The part that decided the judgement, for its provisional word or range. */
export function decidingPart(j: Judgement): VerdictResult | undefined {
  return j.parts.find((p) => p.result.verdict === j.verdict)?.result;
}

/**
 * The verdict as a headline plus a qualifier: "Short" with "would read tight", or for can't tell the range
 * "tight or acceptable (this browser can't tell)" (Timing §7).
 */
export function verdictHeadline(j: Judgement): { word: string; qualifier?: string } {
  const part = decidingPart(j);
  if (j.verdict === 'cant-tell' && part?.between) {
    return { word: `${cap(part.between[0])} or ${part.between[1]}`, qualifier: 'this browser can’t tell' };
  }
  if (j.verdict === 'short') return { word: 'Short', qualifier: part?.provisional ? `provisionally ${part.provisional}` : undefined };
  return { word: VERDICT_WORDS[j.verdict] };
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Milliseconds with the precision that matters at that size. */
export function ms(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : 2;
  const t = v.toFixed(digits);
  // No "-0.00": a value that rounds to zero has no sign.
  return `${Number(t) === 0 ? (0).toFixed(digits) : t} ms`;
}

/** A precision floor as "±0.1 ms": two significant digits, no trailing zeros. */
export function floorText(v: number): string {
  return `±${Number(v.toPrecision(2))} ms`;
}

export function floorBadge(f: SetupFloor | undefined): string {
  if (!f) return 'measuring…';
  if (f.outputMs === undefined) return floorText(f.inputMs);
  // A comma, not ' · ', which separates the status bar's parts.
  return `in ${floorText(f.inputMs)}, out ${floorText(f.outputMs)}`;
}

/** m:ss */
export function clockTime(msTotal: number): string {
  const s = Math.max(0, Math.round(msTotal / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "2 min", "30 s" */
export function durationText(msTotal: number): string {
  const s = Math.round(msTotal / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return `${m} min`;
}

export const count = (n: number) => n.toLocaleString('en-US');

