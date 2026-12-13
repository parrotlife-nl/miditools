/** The take's timeline of segments (lifted from Practice with its cases). */
import { describe, expect, test } from 'vitest';
import { SegmentFeed, beatsFrom, clockOf, listStream, pieceAt, segmentAt, type ScheduledEvent, type Segment } from '../src/index';

const FOUR = { count: 4, unit: 4 };

describe('the timeline in segments', () => {
  test('a segment at 50 %: piece time 480 is 960 ms of the clock after its start', () => {
    expect(clockOf({ at: 1000, from: 0, to: Infinity, rate: 0.5 }, 480)).toBe(1960);
  });

  test('the segment playing at a clock time: the last one started, the first before any', () => {
    const segs: Segment[] = [
      { at: 1000, from: 0, to: 3840, rate: 0.8 },
      { at: 5800, from: 0, to: 3840, rate: 0.85 },
    ];
    expect(segmentAt(segs, 0)).toBe(0);
    expect(segmentAt(segs, 5799)).toBe(0);
    expect(segmentAt(segs, 5800)).toBe(1);
  });

  test('piece time across two loop passes, the count-in before them, and a pass held at its end', () => {
    const segs: Segment[] = [
      { at: 1000, from: 0, to: 3840, rate: 0.8 },
      { at: 5800, from: 0, to: 3840, rate: 0.85 },
    ];
    expect(pieceAt(segs, 900)).toBeCloseTo(-80, 9);
    expect(pieceAt(segs, 3400)).toBeCloseTo(1920, 9);
    expect(pieceAt(segs, 5799)).toBeCloseTo(3839.2, 9);
    expect(pieceAt(segs, 6800)).toBeCloseTo(850, 9);
    // Wait mode: a segment holds at the chord it ends on.
    expect(pieceAt([{ at: 0, from: 0, to: 480, rate: 1 }], 1000)).toBe(480);
    expect(pieceAt([], 1000)).toBe(0);
  });

  const at = (evs: ScheduledEvent[]) => evs.map((e) => e.t);
  const stream = listStream([0, 480, 960].map((s) => ({ s, call: () => {} })));

  test('a loop plays each pass’s events again, at that pass’s rate, once the pass is planned', () => {
    const segs: Segment[] = [{ at: 1000, from: 0, to: 960, rate: 1 }];
    const feed = new SegmentFeed(segs, stream, [{ t: 500, call: () => {} }]);
    // 960 is the loop's end: not played in the pass.
    expect(at(feed.pull(1e9))).toEqual([500, 1000, 1480]);
    segs.push({ at: 1960, from: 0, to: 960, rate: 0.5 });
    expect(at(feed.pull(1e9))).toEqual([1960, 2920]);
  });

  test('wait mode holds the stream at a chord and carries on from there', () => {
    const segs: Segment[] = [{ at: 0, from: 0, to: 480, rate: 1 }];
    const feed = new SegmentFeed(segs, stream);
    expect(at(feed.pull(1e9))).toEqual([0]);
    segs.push({ at: 700, from: 480, to: 960, rate: 1 });
    expect(at(feed.pull(1e9))).toEqual([700]);
    // The next chord played before the timeline got there: the segment runs on.
    segs[1].to = 2000;
    expect(at(feed.pull(1e9))).toEqual([1180]);
  });

  test('only events before the horizon are handed over', () => {
    const feed = new SegmentFeed([{ at: 0, from: 0, to: Infinity, rate: 1 }], stream);
    expect(at(feed.pull(481))).toEqual([0, 480]);
    expect(at(feed.pull(1e9))).toEqual([960]);
  });

  test('beats from 1000 ms at 125 BPM, 4/4: 1440 (beat 4), 1920 (beat 1, accented), 2400', () => {
    const it = beatsFrom(1000, [{ at: 0, bpm: 125 }], [{ at: 0, meter: FOUR }], FOUR);
    expect([it.next().value, it.next().value, it.next().value]).toEqual([
      { s: 1440, accent: false },
      { s: 1920, accent: true },
      { s: 2400, accent: false },
    ]);
  });
});
