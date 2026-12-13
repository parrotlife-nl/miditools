/**
 * A simulated player (Practice proposal §17): plays a performance (a `<case>.take.mid` turned into timed messages)
 * as live input, with the offsets, misses, extras and double triggers it contains, plus optional pad crosstalk: a
 * hard hit on one voice also sounds another voice a few ms later, at a lower velocity.
 *
 * Written as if it lived in @miditools/core's simulated/ (proposed to Core); same names and signatures.
 */
import { SimulatedInput, sampler, seededRandom, simulatedId, type Distribution, type SimulatedPortOptions } from '@miditools/core';

export interface PlayerEvent {
  /** ms from the play's origin. */
  t: number;
  data: number[];
}

export interface PlayerOptions extends SimulatedPortOptions {
  /**
   * After a note-on of note `from` with velocity ≥ `minVelocity`, a note-on of note `to` follows `afterMs` later
   * with velocity round(v × level) (capped at 127; a hit that rounds to 0 is not played), and its note-off
   * CROSSTALK_GATE_MS after that, on the causing hit's channel unless `channel` (0–15) is given.
   */
  crosstalk?: { from: number; to: number; minVelocity: number; afterMs: Distribution; level: number; channel?: number }[];
  seed?: number;
}

/** Length of a crosstalk hit, ms (matches Core's simulated player). */
export const CROSSTALK_GATE_MS = 10;

const isOn = (d: readonly number[]) => (d[0] & 0xf0) === 0x90 && d[2] > 0;
const isOff = (d: readonly number[]) => (d[0] & 0xf0) === 0x80 || ((d[0] & 0xf0) === 0x90 && d[2] === 0);

export class SimulatedPlayer extends SimulatedInput {
  private readonly rules: NonNullable<PlayerOptions['crosstalk']>;
  private readonly draws: (() => number)[];
  /** Notes sounding now, as channel × 128 + note. */
  private held = new Set<number>();

  constructor(options: PlayerOptions = {}) {
    super({ ...options, id: options.id ?? simulatedId('player'), name: options.name ?? 'Player (simulated)' });
    this.rules = options.crosstalk ?? [];
    for (const r of this.rules) {
      if (!(r.level >= 0) || !(r.minVelocity >= 0)) throw new RangeError(`${this.name}: crosstalk level and minVelocity must be ≥ 0`);
    }
    const rng = seededRandom(options.seed ?? 1);
    this.draws = this.rules.map((r) => sampler(r.afterMs, rng));
  }

  /** Queue `events` at `origin` + t; replaces a play that is still running. */
  play(events: readonly PlayerEvent[], origin: number) {
    this.stop();
    const out: PlayerEvent[] = [];
    for (const e of events) {
      out.push(e);
      if (!isOn(e.data)) continue;
      const ch = e.data[0] & 15;
      this.rules.forEach((r, i) => {
        if (e.data[1] !== r.from || e.data[2] < r.minVelocity) return;
        const at = e.t + this.draws[i]();
        const v = Math.min(127, Math.round(e.data[2] * r.level));
        if (v < 1) return;
        const c = r.channel ?? ch;
        out.push({ t: at, data: [0x90 | c, r.to, v] }, { t: at + CROSSTALK_GATE_MS, data: [0x80 | c, r.to, 0] });
      });
    }
    // Stable by time, so events at one time keep the take's order (note-offs before note-ons).
    out.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t || a.i - b.i).forEach(({ e }) => {
      const data = [...e.data];
      this.emitAt(origin + e.t, data, () => this.track(data));
    });
  }

  /** Drop what is still queued and release every held note now. */
  stop() {
    this.dropQueued();
    const now = this.clock.now();
    for (const k of [...this.held].sort((a, b) => a - b)) this.deliver(now, [0x80 | (k >> 7), k & 127, 0]);
    this.held.clear();
  }

  private track(data: readonly number[]) {
    const k = ((data[0] & 15) << 7) | data[1];
    if (isOn(data)) this.held.add(k);
    else if (isOff(data)) this.held.delete(k);
  }
}

export const createPlayer = (o?: PlayerOptions): SimulatedPlayer => new SimulatedPlayer(o);
