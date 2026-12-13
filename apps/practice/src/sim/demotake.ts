/** The take the simulated player plays when no take file is given: the part, as a person might play it. */
import { RETRIGGER_FILTER_MS, seededRandom, type PlayerEvent, type Random } from '@miditools/core';
import type { ExpectedNote } from '../judge/types';
import { DRUM_CHANNEL } from '../song';
import { listStream, type Stream } from '../timeline';

/** Mean and spread of the demo's offsets, ms: a little behind the beat and loose enough to show grades. */
export const DEMO_OFFSET = { mean: 8, sd: 14 } as const;

/** Seed of the demo's offsets, so a demo take repeats exactly. */
export const DEMO_SEED = 1;

/**
 * One demo note at clock time `t` (ms): offset by a seeded normal draw, held 120 ms (30 ms on drums), never before
 * `floor`, and never within the retrigger filter of the previous note on its key (a flam's grace note stays a
 * separate hit). Returns the note-on and note-off.
 */
function demoNote(rng: Random, lastOn: Map<number, number>, key: number, t: number, floor: number, drums: boolean): PlayerEvent[] {
  const ch = drums ? DRUM_CHANNEL : 0;
  const gate = drums ? 30 : 120;
  const at = Math.max(floor, t + rng.normal(DEMO_OFFSET.mean, DEMO_OFFSET.sd), (lastOn.get(key) ?? -Infinity) + RETRIGGER_FILTER_MS + 1);
  lastOn.set(key, at);
  return [
    { t: at, data: [0x90 | ch, key, 96] },
    { t: at + gate, data: [0x80 | ch, key, 0] },
  ];
}

/** Every expected note once (times ms from the take's start), as a fixed take. */
export function demoTake(expected: readonly ExpectedNote[], drums: boolean, seed = DEMO_SEED): PlayerEvent[] {
  const rng = seededRandom(seed);
  const lastOn = new Map<number, number>();
  return expected.flatMap((e) => demoNote(rng, lastOn, Number(e.key), e.t, 0, drums)).sort((a, b) => a.t - b.t);
}

/**
 * The demo in piece time (ms at 100 %), for playing through the take's segments: each expected note, each time a
 * segment plays it, is sent at its clock time in that segment plus a fresh draw, so a loop pass at a new tempo is
 * played at that tempo. Draws are taken in playing order from one seeded stream, so a take repeats exactly. Nothing
 * is sent before `floor` (the take's start).
 */
export function demoStream(expected: readonly ExpectedNote[], drums: boolean, send: (e: PlayerEvent) => void, floor: number, seed = DEMO_SEED): Stream {
  const rng = seededRandom(seed);
  const lastOn = new Map<number, number>();
  const sorted = [...expected].sort((a, b) => a.t - b.t);
  return listStream(sorted.map((e) => ({ s: e.t, call: (t: number) => demoNote(rng, lastOn, Number(e.key), t, floor, drums).forEach(send) })));
}
