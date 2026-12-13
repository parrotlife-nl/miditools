/**
 * A simulated player tapping along with a metronome (Practice): pass `click` to the Metronome as its ClickFn; the
 * player hears each click `audioDelayMs` late (audio output latency) and taps on it, off by its own error.
 */
import type { ClickFn } from '../sound/metronome';
import { SimulatedPlayer } from './player';
import { simulatedId, type SimulatedInput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

export interface TapperOptions extends SimulatedPortOptions {
  /** The player hears each click this late and taps on it, ms. */
  audioDelayMs: number;
  /** The player's own error, ms, added to each tap (not accumulated). Default 0. */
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
  /** A click at `t` gives a tap (note-on) at t + audioDelayMs + offset; its note-off follows TAP_GATE_MS later. */
  click: ClickFn;
  /** Drop every tap not yet played and send a note-off now for a tap still sounding, as SimulatedPlayer.stop(). */
  stop(): void;
}

export const TAP_GATE_MS = 20;

export function createTapper(options: TapperOptions): Tapper {
  if (!(options.audioDelayMs >= 0)) throw new RangeError(`tapper: audioDelayMs must be >= 0 (got ${options.audioDelayMs})`);
  // A player without crosstalk: it already tracks sounding notes, so stop() ends a tap the same way.
  const input = new SimulatedPlayer({ ...options, id: options.id ?? simulatedId('tapper'), name: options.name ?? 'Tapper (simulated)' });
  const draw = sampler(options.offset ?? 0, seededRandom(options.seed ?? 1));
  const ch = (options.channel ?? 9) & 15;
  const note = options.note ?? 37;
  const vel = options.velocity ?? 100;
  return {
    input,
    click(t) {
      const on = t + options.audioDelayMs + draw();
      input.emitAt(on, [0x90 | ch, note, vel]);
      input.emitAt(on + TAP_GATE_MS, [0x80 | ch, note, 0]);
    },
    stop: () => input.stop(),
  };
}
