/**
 * A simulated player (Practice): plays a list of timed messages on its input, each delivered with exactly its own
 * time, as a keyboard or pad kit would. Pad crosstalk adds a quieter hit on a neighbouring pad shortly after a hard
 * hit, drawn from a seeded distribution so a run repeats exactly.
 */
import { simulatedId, SimulatedInput, type SimulatedPortOptions } from './port';
import { sampler, seededRandom, type Distribution } from './random';

/** A message to play, `t` ms from the play origin. */
export interface PlayerEvent {
  t: number;
  data: number[];
}

export interface PlayerCrosstalk {
  /** Source note: a note-on here with velocity >= minVelocity triggers a crosstalk hit. */
  from: number;
  /** Note of the crosstalk hit. */
  to: number;
  minVelocity: number;
  /** Delay of the crosstalk hit after the source hit, ms (real pads: 2–8 ms). */
  afterMs: Distribution;
  /** Crosstalk velocity = round(source velocity × level), at most 127; a hit that rounds to 0 is not played. */
  level: number;
  /** Channel index (0–15) of the crosstalk hit. Default: the source hit's channel. */
  channel?: number;
}

export interface PlayerOptions extends SimulatedPortOptions {
  /** Pad crosstalk: after a hit with velocity >= minVelocity on note `from`, a hit on `to` afterMs later at velocity × level. */
  crosstalk?: PlayerCrosstalk[];
  seed?: number;
}

/** A crosstalk hit is a short tap: its note-off comes this long after its note-on, whatever the source's gate. */
export const CROSSTALK_GATE_MS = 10;

const key = (ch: number, note: number) => (ch << 7) | note;

export class SimulatedPlayer extends SimulatedInput {
  private readonly crosstalk: { c: PlayerCrosstalk; draw: () => number }[];
  /** Notes sounding now (delivered note-on, no note-off yet), by channel << 7 | note. */
  private readonly held = new Set<number>();

  constructor(options: PlayerOptions = {}) {
    super({ ...options, id: options.id ?? simulatedId('player'), name: options.name ?? 'Demo player (simulated)' });
    const rng = seededRandom(options.seed ?? 1);
    this.crosstalk = (options.crosstalk ?? []).map((c) => {
      if (!(c.level >= 0)) throw new RangeError(`player: crosstalk level must be >= 0 (got ${c.level})`);
      return { c, draw: sampler(c.afterMs, rng) };
    });
  }

  /** Queue each event at origin + t. Replaces a running play: what is queued is dropped and held notes end now. */
  play(events: readonly PlayerEvent[], origin: number) {
    this.stop();
    for (const e of events) {
      const at = origin + e.t;
      this.emitAt(at, e.data);
      const [status, note, vel] = e.data;
      if ((status & 0xf0) !== 0x90 || !vel) continue;
      for (const { c, draw } of this.crosstalk) {
        if (note !== c.from || vel < c.minVelocity) continue;
        const v = Math.min(127, Math.round(vel * c.level));
        const after = draw();
        if (v < 1) continue;
        const ch = c.channel ?? status & 15;
        this.emitAt(at + after, [0x90 | ch, c.to, v]);
        this.emitAt(at + after + CROSSTALK_GATE_MS, [0x80 | ch, c.to, 0]);
      }
    }
  }

  /** Drop what is queued and send a note-off now for every held note. */
  stop() {
    this.dropQueued();
    const now = this.clock.now();
    for (const k of [...this.held]) this.deliver(now, [0x80 | (k >> 7), k & 127, 0]);
  }

  protected deliver(t: number, data: ArrayLike<number>) {
    const type = data[0] & 0xf0;
    const k = key(data[0] & 15, data[1]);
    if (type === 0x90 && data[2] > 0) this.held.add(k);
    else if (type === 0x80 || type === 0x90) this.held.delete(k);
    super.deliver(t, data);
  }
}

export const createPlayer = (options?: PlayerOptions) => new SimulatedPlayer(options);
