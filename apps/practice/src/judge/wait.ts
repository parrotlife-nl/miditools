/**
 * Wait mode (proposal §8): playback holds at each expected note or chord until all its notes are played; wrong
 * notes are reported but do not advance. Timing is not judged; the take scores notes only.
 */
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
  | { kind: 'done' };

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

export interface WaitResult {
  state: WaitState;
  events: WaitEvent[];
  /** Chords completed. */
  advanced: number;
  done: boolean;
  expected: number;
  wrong: number;
  /** 100 × expected notes played ÷ (expected notes + wrong notes): §9.2's score with credit 1 per note played. */
  score: number | null;
  notesPct: number | null;
}

/** Runs a whole take (played notes in time order) through wait mode. */
export function judgeWait(chords: readonly Chord[], played: readonly PlayedNote[]): WaitResult {
  let state = startWait();
  const events: WaitEvent[] = [];
  for (const n of [...played].sort((a, b) => a.t - b.t)) {
    const r = waitStep(chords, state, n);
    state = r.state;
    events.push(r.event);
  }
  const expected = chords.reduce((s, c) => s + c.notes.length, 0);
  const wrong = state.wrong.length;
  return {
    state,
    events,
    advanced: state.index,
    done: state.index === chords.length,
    expected,
    wrong,
    score: expected + wrong ? (100 * state.played) / (expected + wrong) : null,
    notesPct: expected ? (100 * state.played) / expected : null,
  };
}
