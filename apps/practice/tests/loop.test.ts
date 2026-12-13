/** The loop range on the overview strip and the take's timeline of segments (proposal §5, §8, §9.4). */
import { PPQ, type ScheduledEvent } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { barOf } from '../src/judge';
import { barAt, loopPart, passBarStarts, rangeMs, rangeOf, rangeText, stripKey, stripPosition, type StripSelection } from '../src/loop';
import { SegmentFeed, beatsFrom, clockOf, listStream, pieceAt, type Segment } from '../src/timeline';

const FOUR = { count: 4, unit: 4 };

describe('choosing bars on the strip', () => {
  test('the bar under the pointer, clamped to the strip', () => {
    // 4 bars over 400 px from x = 100: each 100 px wide.
    expect([50, 100, 199, 200, 350, 499, 600].map((x) => barAt(x, 100, 400, 4))).toEqual([0, 0, 0, 1, 2, 3, 3]);
  });

  test('a drag from bar 5 back to bar 3 chooses bars 3–5', () => {
    const r = rangeOf({ anchor: 4, cursor: 2 });
    expect(r).toEqual({ from: 2, to: 4 });
    expect(rangeText(r)).toBe('bars 3–5');
    expect(rangeText({ from: 0, to: 0 })).toBe('bar 1');
  });

  test('keys: arrows move one bar, Shift extends from the anchor, Home and End jump, the ends hold', () => {
    let s: StripSelection | null = null;
    const key = (k: 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End', shift = false) => (s = stripKey(s, k, shift, 8));
    expect(key('ArrowRight')).toEqual({ anchor: 0, cursor: 0 });
    expect(key('ArrowRight')).toEqual({ anchor: 1, cursor: 1 });
    expect(key('ArrowRight', true)).toEqual({ anchor: 1, cursor: 2 });
    expect(key('ArrowRight', true)).toEqual({ anchor: 1, cursor: 3 });
    expect(rangeOf(s!)).toEqual({ from: 1, to: 3 });
    // Back past the anchor: the range flips to the other side.
    expect(key('ArrowLeft', true)).toEqual({ anchor: 1, cursor: 2 });
    expect(key('ArrowLeft', true)).toEqual({ anchor: 1, cursor: 1 });
    expect(key('ArrowLeft', true)).toEqual({ anchor: 1, cursor: 0 });
    expect(key('ArrowLeft', true)).toEqual({ anchor: 1, cursor: 0 });
    expect(key('End', true)).toEqual({ anchor: 1, cursor: 7 });
    expect(key('ArrowRight')).toEqual({ anchor: 7, cursor: 7 });
    expect(key('Home')).toEqual({ anchor: 0, cursor: 0 });
    expect(stripKey(null, 'End', false, 8)).toEqual({ anchor: 7, cursor: 7 });
  });

  test('the playhead’s place on the strip goes through each bar by its share', () => {
    // Bars at 0, 1920, 3840; the last ends at 5760.
    const bars = [0, 1920, 3840];
    expect(stripPosition(-100, bars, 3, 5760)).toBe(0);
    expect(stripPosition(960, bars, 3, 5760)).toBeCloseTo(0.5 / 3, 12);
    expect(stripPosition(4800, bars, 3, 5760)).toBeCloseTo(2.5 / 3, 12);
    expect(stripPosition(9000, bars, 3, 5760)).toBe(1);
  });
});

describe('what a loop plays', () => {
  test('bars 2–3 at 125 BPM, 4/4: 1920 to 5760 ms', () => {
    expect(rangeMs({ from: 1, to: 2 }, [{ at: 0, bpm: 125 }], [{ at: 0, meter: FOUR }], FOUR)).toEqual({ start: 1920, end: 5760 });
  });

  test('a 3/4 bar after a 4/4 bar at 120 BPM: 2000 to 3500 ms', () => {
    const meters = [
      { at: 0, meter: FOUR },
      { at: 4 * PPQ, meter: { count: 3, unit: 4 } },
    ];
    expect(rangeMs({ from: 1, to: 1 }, [{ at: 0, bpm: 120 }], meters, FOUR)).toEqual({ start: 2000, end: 3500 });
  });

  test('the loop’s notes from its start, keeping their ids and bars; its bar starts from 0', () => {
    const expected = [0, 960, 1920, 2880, 3840].map((t, id) => ({ id, t, key: 60, bar: Math.floor(t / 1920) + 1 }));
    const part = loopPart(expected, [0, 1920, 3840], { from: 1, to: 1 }, { start: 1920, end: 3840 });
    expect(part.expected).toEqual([
      { id: 2, t: 0, key: 60, bar: 2 },
      { id: 3, t: 960, key: 60, bar: 2 },
    ]);
    expect(part.barStarts).toEqual([0]);
  });

  test('a pass of bars 3–4 places extra notes in bars 3 and 4, also one just before the pass', () => {
    // The pass starts at 100 ms of the take; its second bar at 2020.
    const bars = passBarStarts(2, [100, 2020]);
    expect(bars).toEqual([-Infinity, -Infinity, -Infinity, 2020]);
    expect([50, 100, 2019, 2020, 5000].map((t) => barOf(t, bars))).toEqual([3, 3, 3, 4, 4]);
  });
});

describe('the timeline in segments', () => {
  test('a segment at 50 %: piece time 480 is 960 ms of the clock after its start', () => {
    expect(clockOf({ at: 1000, from: 0, to: Infinity, rate: 0.5 }, 480)).toBe(1960);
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
