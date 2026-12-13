/**
 * A simulated tapper for the latency tap test (Practice proposal §9.6, §17): the click reaches the player
 * `audioDelayMs` late, and the player taps on what they hear, give or take `offset`.
 *
 * Written as if it lived in @miditools/core's simulated/ (proposed to Core); same names and signatures.
 */
import { SimulatedInput, sampler, seededRandom, simulatedId, type ClickFn, type Distribution, type SimulatedPortOptions } from '@miditools/core';

export interface TapperOptions extends SimulatedPortOptions {
  /** How late the click reaches the player, ms. */
  audioDelayMs: number;
  /** The player's own offset from what they hear, ms. Default 0. */
  offset?: Distribution;
  /** Default channel 10 (index 9), note 37, velocity 100. */
  note?: number;
  channel?: number;
  velocity?: number;
  seed?: number;
}

export interface Tapper {
  /** The taps arrive here. */
  input: SimulatedInput;
  /** Give this to the metronome: each click at t makes a tap at t + audioDelayMs + offset. */
  click: ClickFn;
}

/** Length of a tap, ms (matches Core's simulated tapper). */
export const TAP_GATE_MS = 20;

export function createTapper(o: TapperOptions): Tapper {
  if (!Number.isFinite(o.audioDelayMs)) throw new RangeError(`tapper: audioDelayMs must be a finite number (got ${o.audioDelayMs})`);
  const input = new SimulatedInput({ ...o, id: o.id ?? simulatedId('tapper'), name: o.name ?? 'Tapper (simulated)' });
  const draw = sampler(o.offset ?? 0, seededRandom(o.seed ?? 1));
  const ch = (o.channel ?? 9) & 15;
  const note = o.note ?? 37;
  const vel = o.velocity ?? 100;
  return {
    input,
    click: (t) => {
      const at = t + o.audioDelayMs + draw();
      input.emitAt(at, [0x90 | ch, note, vel]);
      input.emitAt(at + TAP_GATE_MS, [0x80 | ch, note, 0]);
    },
  };
}
