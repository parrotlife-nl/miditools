/** The take the simulated player plays when no take file is given: the part, as a person might play it. */
import { RETRIGGER_FILTER_MS, seededRandom, type PlayerEvent } from '@miditools/core';
import type { ExpectedNote } from '../judge/types';
import { DRUM_CHANNEL } from '../song';

/** Mean and spread of the demo's offsets, ms: a little behind the beat and loose enough to show grades. */
export const DEMO_OFFSET = { mean: 8, sd: 14 } as const;

/**
 * Every expected note once, offset by a seeded normal draw, held 120 ms (30 ms on drums). A note never comes
 * within the retrigger filter of the previous note on its key (a flam's grace note stays a separate hit).
 */
export function demoTake(expected: readonly ExpectedNote[], drums: boolean, seed = 1): PlayerEvent[] {
  const rng = seededRandom(seed);
  const ch = drums ? DRUM_CHANNEL : 0;
  const gate = drums ? 30 : 120;
  const out: PlayerEvent[] = [];
  const lastOn = new Map<number, number>();
  for (const e of expected) {
    const key = Number(e.key);
    const t = Math.max(0, e.t + rng.normal(DEMO_OFFSET.mean, DEMO_OFFSET.sd), (lastOn.get(key) ?? -Infinity) + RETRIGGER_FILTER_MS + 1);
    lastOn.set(key, t);
    out.push({ t, data: [0x90 | ch, key, 96] }, { t: t + gate, data: [0x80 | ch, key, 0] });
  }
  return out.sort((a, b) => a.t - b.t);
}
