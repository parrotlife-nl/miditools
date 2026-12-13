/**
 * A MIDI output that remembers what it was handed, so a take can end cleanly (Core spec §4.2): the scheduler hands
 * messages to the port up to its look-ahead early, and Web MIDI cannot take single messages back. Where the port
 * can clear its queue, what was dropped is forgotten; where it cannot (Chrome has no MIDIOutput.clear()), every
 * handed message still goes out, so the end of a take sends a note-off for each note left on and MIDI Stop
 * timestamped after the last message already queued.
 */
import type { MidiOutputPort } from '@miditools/core';

const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;

export class GuardedOutput implements MidiOutputPort {
  readonly direction = 'output' as const;
  /** Handed messages whose time has not come yet, in hand-over order. */
  private pending: { t: number; data: number[] }[] = [];
  /** Notes on as of the messages already due: channel << 7 | key → how many note-ons are open. */
  private held = new Map<number, number>();

  constructor(
    readonly port: MidiOutputPort,
    private now: () => number,
  ) {}

  get id() {
    return this.port.id;
  }
  get name() {
    return this.port.name;
  }
  get manufacturer() {
    return this.port.manufacturer;
  }
  get kind() {
    return this.port.kind;
  }
  get state() {
    return this.port.state;
  }

  send(data: ArrayLike<number>, timestamp?: number) {
    const now = this.now();
    this.pending.push({ t: timestamp === undefined ? now : Math.max(now, timestamp), data: Array.from(data) });
    // Delivered messages only matter for the notes they leave on: fold them in now and then.
    if (this.pending.length > 256) this.settle(now);
    this.port.send(data, timestamp);
  }

  clear(): boolean {
    const cleared = this.port.clear();
    // The port dropped what had not left yet; only what was due stays counted.
    if (cleared) {
      this.settle(this.now());
      this.pending = [];
    }
    return cleared;
  }

  /**
   * After the scheduler stopped: a note-off for every note that is (or will be) left on once everything handed
   * over has gone out, then MIDI Stop when `clockStop`; all timestamped at `at` or after the last queued message.
   */
  finish(at: number, clockStop: boolean) {
    const t = Math.max(at, this.now(), ...this.lastTimes());
    this.settle(Infinity);
    const offs: number[][] = [];
    for (const [k, n] of this.held) for (let i = 0; i < n; i++) offs.push([NOTE_OFF | (k >> 7), k & 127, 0]);
    this.pending = [];
    this.held.clear();
    for (const d of offs) this.port.send(d, t);
    if (clockStop) this.port.send([0xfc], t);
  }

  private lastTimes(): number[] {
    return this.pending.length ? [Math.max(...this.pending.map((p) => p.t))] : [];
  }

  /** Apply handed messages due by `until` to the held notes. */
  private settle(until: number) {
    const keep: typeof this.pending = [];
    for (const p of this.pending.sort((a, b) => a.t - b.t)) {
      if (p.t > until) {
        keep.push(p);
        continue;
      }
      const type = p.data[0] & 0xf0;
      const k = ((p.data[0] & 15) << 7) | p.data[1];
      if (type === NOTE_ON && p.data[2] > 0) this.held.set(k, (this.held.get(k) ?? 0) + 1);
      else if (type === NOTE_OFF || type === NOTE_ON) {
        const n = (this.held.get(k) ?? 0) - 1;
        if (n > 0) this.held.set(k, n);
        else this.held.delete(k);
      } else if (type === 0xb0 && (p.data[1] === 123 || p.data[1] === 120)) {
        for (const h of [...this.held.keys()]) if (h >> 7 === (p.data[0] & 15)) this.held.delete(h);
      }
    }
    this.pending = keep;
  }
}
