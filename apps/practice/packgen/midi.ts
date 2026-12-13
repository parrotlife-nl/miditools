/**
 * Writing an exercise: a conductor track (tempo, 4/4) and named note tracks, SMF type 1 at 480 ticks per quarter,
 * through core's writer. Every track ends at the end of the exercise's last bar, so the file is whole bars long.
 */
import { toTrack, writeSmf, type EventData } from '@miditools/core';

export const PPQ = 480;
export const BAR = 4 * PPQ;
export const STEP16 = PPQ / 4;
export const STEP8 = PPQ / 2;
/** One note of a triplet 8th: three to a quarter. */
export const STEP8T = PPQ / 3;
export const DRUMS = 9;

/** Velocities: a normal note, an accent and a ghost note. */
export const VEL = { normal: 96, accent: 120, ghost: 48 } as const;

/** A note in ticks from bar 1, beat 1. */
export interface Note {
  at: number;
  len: number;
  key: number;
  vel?: number;
}

export interface Part {
  name: string;
  channel: number;
  notes: Note[];
}

/** The SMF of an exercise: track 0 the conductor, then one track per part in order; `bars` long. */
export function exerciseMidi(bpm: number, bars: number, parts: Part[]): Uint8Array {
  const end = bars * BAR;
  const conductor = toTrack([
    { t: 0, e: { meta: true, type: 'trackName', text: 'Tempo' } },
    { t: 0, e: { meta: true, type: 'setTempo', microsecondsPerBeat: Math.round(60_000_000 / bpm) } },
    { t: 0, e: { meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 } },
  ]);
  const tracks = parts.map((p) => {
    const evs: { t: number; e: EventData }[] = [{ t: 0, e: { meta: true, type: 'trackName', text: p.name } }];
    for (const n of p.notes) {
      if (n.at + n.len > end) throw new RangeError(`${p.name}: a note at ${n.at} runs past the end (${end})`);
      evs.push({ t: n.at, e: { type: 'noteOn', channel: p.channel, noteNumber: n.key, velocity: n.vel ?? VEL.normal } });
      evs.push({ t: n.at + n.len, e: { type: 'noteOff', channel: p.channel, noteNumber: n.key, velocity: 0 } });
    }
    return { ...toTrack(evs), end };
  });
  return writeSmf([{ ...conductor, end }, ...tracks]);
}

/** A pattern of steps repeated: each step index (of `step` ticks, from `from`) becomes a note `len` long. */
export function steps(stepsOn: readonly number[], key: number, step: number, from = 0, len = step / 2, vel: number = VEL.normal): Note[] {
  return stepsOn.map((s) => ({ at: from + s * step, len, key, vel }));
}

/** The notes of `pattern` (one bar or more, `span` ticks) repeated `times`. */
export function repeat(pattern: readonly Note[], span: number, times: number): Note[] {
  const out: Note[] = [];
  for (let i = 0; i < times; i++) for (const n of pattern) out.push({ ...n, at: n.at + i * span });
  return out;
}
