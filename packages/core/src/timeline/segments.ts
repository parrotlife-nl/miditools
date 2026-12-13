/**
 * A take's timeline as segments of the piece played at a rate: one segment for a plain take, one per pass for a loop,
 * one per stretch between chords in wait mode. Click and backing are pulled per segment from streams in piece time
 * (ms at 100 %), so a slower tempo, a loop's jump back and a wait all move them together.
 */
import { beatsOf } from '../model/music';
import type { Meter } from '../model/raw';
import type { EventSource, ScheduledEvent } from '../scheduler/scheduler';
import { barSeries } from './bars';
import { tickToMs, type TempoMap } from './tempo';

export interface Segment {
  /** Clock time the segment starts. */
  at: number;
  /** Piece time it plays from (inclusive), ms at 100 %. */
  from: number;
  /** Piece time it plays up to (exclusive); in wait mode the chord it holds at. May grow while it plays. */
  to: number;
  /** Tempo % ÷ 100. */
  rate: number;
}

/** Clock time of piece time `s` in a segment. */
export const clockOf = (seg: Segment, s: number) => seg.at + (s - seg.from) / seg.rate;

/** Index of the segment playing at clock time `t`: the last one started by then (0 before the first). */
export function segmentAt(segs: readonly Segment[], t: number): number {
  let i = 0;
  for (let k = 1; k < segs.length; k++) if (segs[k].at <= t) i = k;
  return i;
}

/** Piece time at clock time `t`; before the first segment it counts back (the count-in), at a segment's end it holds. */
export function pieceAt(segs: readonly Segment[], t: number): number {
  if (!segs.length) return 0;
  const seg = segs[segmentAt(segs, t)];
  if (t < seg.at) return seg.from - (seg.at - t) * seg.rate;
  return Math.min(seg.to, seg.from + (t - seg.at) * seg.rate);
}

/** Something to play at a piece time. */
export interface PieceEvent {
  s: number;
  /** `rate` is the segment's (tempo % ÷ 100), so a length in piece time can be played at the tempo. */
  call: (t: number, rate: number) => void;
}

/** A stream of piece events in time order, starting at or after `from`. */
export type Stream = (from: number) => Iterator<PieceEvent>;

/** A sorted list of piece events as a stream. */
export function listStream(events: readonly PieceEvent[]): Stream {
  return function* (from) {
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].s < from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < events.length; i++) yield events[i];
  };
}

/** Times this close count as equal (float rounding of tempo maths). */
const EPS = 1e-6;

/** Every beat of the piece from `from` on, ms at 100 %, accent on beat 1 of each bar; endless. */
export function* beatsFrom(from: number, tempo: TempoMap, meterMap: { at: number; meter: Meter }[], meter0: Meter): Generator<{ s: number; accent: boolean }> {
  for (const bar of barSeries(meter0, meterMap)) {
    if (tickToMs(bar.start + bar.length, tempo) <= from + EPS) continue;
    const { beats, len } = beatsOf(bar.meter);
    for (let j = 0; j < beats; j++) {
      const s = tickToMs(bar.start + j * len, tempo);
      if (s >= from - EPS) yield { s, accent: j === 0 };
    }
  }
}

/**
 * A scheduler source playing one stream through the segments: each segment's events at their clock times, then the
 * next segment's. A segment that follows on where the last ended (wait mode) continues the same stream; one that
 * jumps (a loop pass) starts it again. The last segment may still grow or be followed, so the source is only done
 * when the take ends (its handle is cancelled). `before` are clock-timed events played first (the count-in).
 */
export class SegmentFeed implements EventSource {
  readonly done = false;
  private i = 0;
  private it: Iterator<PieceEvent> | null = null;
  private next: IteratorResult<PieceEvent> | null = null;

  constructor(
    private segs: readonly Segment[],
    private stream: Stream,
    private before: ScheduledEvent[] = [],
  ) {}

  pull(horizon: number): ScheduledEvent[] {
    const out: ScheduledEvent[] = [];
    while (this.before.length && this.before[0].t < horizon) out.push(this.before.shift()!);
    if (this.before.length) return out;
    while (this.i < this.segs.length) {
      const seg = this.segs[this.i];
      if (!this.it) {
        this.it = this.stream(seg.from);
        this.next = this.it.next();
      }
      while (!this.next!.done) {
        const e = this.next!.value;
        if (e.s >= seg.to) break;
        const t = clockOf(seg, e.s);
        if (t >= horizon) return out;
        const rate = seg.rate;
        out.push({ t, call: (at) => e.call(at, rate) });
        this.next = this.it.next();
      }
      const following = this.segs[this.i + 1];
      if (!following) return out;
      this.i++;
      // A loop pass starts the stream again; wait mode carries on from where it held.
      if (Math.abs(following.from - seg.to) > EPS) this.it = null;
    }
    return out;
  }
}
