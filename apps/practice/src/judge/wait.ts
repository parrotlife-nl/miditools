/**
 * Wait mode (proposal §8): playback holds at each expected note or chord until all its notes are played; wrong
 * notes are reported but do not advance. Timing is not judged; the take scores notes only.
 */
import { RETRIGGER_FILTER_MS, type Strictness } from '@miditools/core';
import { PadFilter } from './retrigger';
import type { ExpectedNote, Key, PlayedNote } from './types';

export interface Chord {
  t: number;
  notes: ExpectedNote[];
}

/**
 * Expected notes grouped into chords: notes at the same time (within `windowMs`, default 0) form one chord. A key
 * twice in one chord (a unison doubled in two tracks) is one note to play.
 */
export function chordsOf(expected: readonly ExpectedNote[], windowMs = 0): Chord[] {
  const sorted = [...expected].sort((a, b) => a.t - b.t || a.id - b.id);
  const out: Chord[] = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n.t - last.t <= windowMs) {
      if (!last.notes.some((m) => m.key === n.key)) last.notes.push(n);
    }
    else out.push({ t: n.t, notes: [n] });
  }
  return out;
}

export interface WaitState {
  /** Index of the chord being waited for; equals the chord count when done. */
  index: number;
  /** Keys of the current chord played so far. */
  held: readonly Key[];
  /** Expected notes played (all notes of the chords passed, plus `held`). */
  played: number;
  wrong: readonly PlayedNote[];
}

export type WaitEvent =
  | { kind: 'partial'; key: Key }
  /** The chord is complete; `index` is the chord that was completed. */
  | { kind: 'advance'; index: number }
  | { kind: 'wrong'; note: PlayedNote }
  /** A key of the current chord played again: no progress, not wrong. */
  | { kind: 'repeat'; key: Key }
  /** A note after the last chord. */
  | { kind: 'done' }
  /** Dropped by the pad filters (§9.3: a double trigger, or crosstalk on a drum part): no progress, not wrong. */
  | { kind: 'filtered'; note: PlayedNote };

export const startWait = (): WaitState => ({ index: 0, held: [], played: 0, wrong: [] });

/** One played note in wait mode: the next state and what happened. */
export function waitStep(chords: readonly Chord[], state: WaitState, note: PlayedNote): { state: WaitState; event: WaitEvent } {
  const chord = chords[state.index];
  if (!chord) return { state, event: { kind: 'done' } };
  const keys = chord.notes.map((n) => n.key);
  if (!keys.includes(note.key)) return { state: { ...state, wrong: [...state.wrong, note] }, event: { kind: 'wrong', note } };
  if (state.held.includes(note.key)) return { state, event: { kind: 'repeat', key: note.key } };
  const held = [...state.held, note.key];
  const played = state.played + 1;
  if (keys.every((k) => held.includes(k))) return { state: { ...state, index: state.index + 1, held: [], played }, event: { kind: 'advance', index: state.index } };
  return { state: { ...state, held, played }, event: { kind: 'partial', key: note.key } };
}

export interface WaitPadOptions {
  /** A drum part: the crosstalk rule applies, as in judge(). */
  drums: boolean;
  /** The take's strictness, for the crosstalk rule's Close window. */
  strictness: Strictness;
  /**
   * The whole part (all its expected notes; the chords stepped through are chordsOf(part), or a stopped take's first
   * ones), so a judgement after the take drops the hits that were dropped while it ran.
   */
  part: readonly ExpectedNote[];
  retriggerMs?: number;
}

/**
 * Wait mode's pad filters (§9.3), the same as the whole-take judge's: the retrigger filter always, the crosstalk rule
 * on drum parts. Playback holds at each chord, so played times do not line up with the part's: a hit is placed at the
 * chord that was being waited for when the hit that caused it came, plus the time between the two. A ghost snare
 * written with the kick is then kept and plays its part of the chord; a soft snare right after a kick cannot play the
 * next chord's snare.
 */
export class WaitPads {
  private readonly filter: PadFilter;
  /** The chord being waited for when each kept hit came. */
  private readonly chordOf = new WeakMap<PlayedNote, number>();

  constructor(
    private readonly chords: readonly Chord[],
    options: WaitPadOptions,
  ) {
    // From the whole part: a stopped take's chords are its first ones, so the same index places a hit the same way.
    const times = chordsOf(options.part).map((c) => c.t);
    const at = (n: PlayedNote, source: PlayedNote) => (times[this.chordOf.get(source)!] ?? Infinity) + n.t - source.t;
    this.filter = new PadFilter(options.retriggerMs ?? RETRIGGER_FILTER_MS, options.drums ? { expected: options.part, strictness: options.strictness, at } : null);
  }

  /** One played note, in the order the notes arrived: dropped by the pad filters, or else waitStep(). */
  step(state: WaitState, note: PlayedNote): { state: WaitState; event: WaitEvent } {
    if (!this.filter.keep(note)) return { state, event: { kind: 'filtered', note } };
    this.chordOf.set(note, state.index);
    return waitStep(this.chords, state, note);
  }
}

export interface WaitResult {
  state: WaitState;
  /** What each played note did: events[i] is played[i]'s. */
  events: WaitEvent[];
  /** The played notes (raw, before latency) in the order they were stepped: as they arrived, not by time. */
  played: PlayedNote[];
  /** Chords completed. */
  advanced: number;
  done: boolean;
  expected: number;
  wrong: number;
  /** 100 × expected notes played ÷ (expected notes + wrong notes): §9.2's score with credit 1 per note played. */
  score: number | null;
  notesPct: number | null;
}

/**
 * Runs a whole take through wait mode, with its pad filters; one event per note. The notes go in the order they
 * arrived, not sorted by time: in wait mode each note moved playback on as it came, which cannot be taken back, so
 * the result is what happened live even when two input ports deliver a note after a later-stamped one.
 */
export function judgeWait(chords: readonly Chord[], played: readonly PlayedNote[], pads: WaitPadOptions): WaitResult {
  let state = startWait();
  const events: WaitEvent[] = [];
  const filter = new WaitPads(chords, pads);
  for (const n of played) {
    const r = filter.step(state, n);
    state = r.state;
    events.push(r.event);
  }
  const expected = chords.reduce((s, c) => s + c.notes.length, 0);
  const wrong = state.wrong.length;
  return {
    state,
    events,
    played: [...played],
    advanced: state.index,
    done: state.index === chords.length,
    expected,
    wrong,
    score: expected + wrong ? (100 * state.played) / (expected + wrong) : null,
    notesPct: expected ? (100 * state.played) / expected : null,
  };
}
