/**
 * The tap test (proposal §9.6) on a virtual clock: pairing taps with clicks, the median, a simulated player who hears
 * the clicks a known delay late, and the saved latency applied exactly once in the next take.
 */
import { VirtualClock, createPlayer, createScheduler, createTapper, currentSetup, newSetup, saveSetup, updateSetup } from '@miditools/core';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { TAP_CLICKS, TAP_INTERVAL_MS, TAP_LEAD_MS, TapTest, median, tapOffsets, tapResult, type TapResult } from '../src/calibration/taptest';
import { takeEvents } from '../src/files';
import { defaultRoles, partNotes, readSong } from '../src/song';
import { Transport, type TakeEnd } from '../src/transport';

const FIX = decodeURIComponent(new URL('../../../tests/fixtures/practice/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(FIX + f));

describe('median and pairing', () => {
  test('median of odd and even counts, none', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 10])).toBe(3.5);
    expect(median([])).toBeNull();
  });

  test('a tap belongs to the last click at most 150 ms after it, and only until 150 ms before the next', () => {
    // Clicks 600 ms apart. Taps: 20 ms after click 1, 140 ms before click 2 (early tap), a second tap on click 2
    // (ignored), none on click 3, 449 ms after click 4 (still its own), 451 ms after the last (too late).
    const clicks = [0, 600, 1200, 1800];
    expect(tapOffsets(clicks, [20, 460, 610, 2249, 1800 + 451], 150, 600)).toEqual([20, -140, null, 449]);
    expect(tapOffsets(clicks, [2251], 150, 600)).toEqual([null, null, null, null]);
  });

  test('the result is the median of the clicks that got a tap', () => {
    // Ten clicks; nine taps 20, 30 or 40 ms late (none on the last): sorted 20 20 20 30 30 30 40 40 40, median 30.
    const clicks = Array.from({ length: 10 }, (_, i) => i * 600);
    const r = tapResult(clicks, clicks.slice(0, 9).map((c, i) => c + [30, 20, 40][i % 3]));
    expect(r).toEqual({ offsets: [30, 20, 40, 30, 20, 40, 30, 20, 40, null], tapped: 9, latencyMs: 30, refused: null });
  });
});

/** The player's own error per tap, in turn: sorted it is −9 −6 −4 −3 −2 −1 −1 0 0 1 2 3 4 6 8 10, so its median is 0. */
const ERRORS = [3, -1, 0, -9, 6, -4, 1, 10, -2, 0, -6, 4, -1, 8, -3, 2];

function runTapTest(delay: number): { result: TapResult; clicks: number[] } {
  const clock = new VirtualClock(5000);
  const tapper = createTapper({ clock, audioDelayMs: delay, offset: { kind: 'list', values: ERRORS } });
  let result: TapResult | null = null;
  const test = new TapTest({ clock, input: tapper.input, click: (t, a) => tapper.click(t, a), onDone: (r) => (result = r) });
  clock.advance(TAP_LEAD_MS + TAP_CLICKS * TAP_INTERVAL_MS + 1000);
  if (!result) throw new Error('no result');
  return { result, clicks: test.clicks };
}

describe('the tap test with a simulated player', () => {
  test('16 clicks a beat apart at 100 BPM after the lead', () => {
    const { clicks } = runTapTest(23);
    expect(clicks).toEqual(Array.from({ length: 16 }, (_, i) => 5000 + 600 + 600 * i));
  });

  test.each([0, 23, 180])('hearing the clicks %i ms late, the saved latency is that delay', (delay) => {
    // Every tap is exact on the virtual clock, so the median is the delay plus the median of the player's errors, 0.
    const { result } = runTapTest(delay);
    expect(result.tapped).toBe(16);
    expect(result.latencyMs).toBe(delay);
  });

  test('without taps nothing is measured', () => {
    const clock = new VirtualClock(0);
    let result: TapResult | null = null;
    new TapTest({ clock, input: createPlayer({ clock }), click: () => {}, onDone: (r) => (result = r) });
    clock.advance(20_000);
    expect(result).toMatchObject({ offsets: Array(16).fill(null), tapped: 0, latencyMs: null });
    expect(result!.refused).toContain('Only 0 of 16 clicks got a tap');
  });

  test('cancelled, it gives no result and stops listening', () => {
    const clock = new VirtualClock(0);
    const tapper = createTapper({ clock, audioDelayMs: 10 });
    let done = 0;
    const t = new TapTest({ clock, input: tapper.input, click: (at, a) => tapper.click(at, a), onDone: () => done++ });
    clock.advance(1000);
    t.cancel();
    clock.advance(20_000);
    expect(done).toBe(0);
    expect(t.running).toBe(false);
  });
});

describe('after calibration the latency is subtracted exactly once', () => {
  beforeEach(() => installFakeIndexedDB());

  test('a take 23 ms late through a 23 ms output is on the beat: 16 On, score 100, push/pull 0', async () => {
    // Calibrate: the tapper hears the clicks 23 ms late; the result goes into the current setup as Practice saves it.
    const { result } = runTapTest(23);
    const s = await saveSetup(newSetup('Studio'), { makeCurrent: true });
    await updateSetup(s.id, (x) => {
      x.audioLatencyMs = result.latencyMs!;
    });
    const latency = (await currentSetup())!.audioLatencyMs!;
    expect(latency).toBe(23);

    // scale-perfect played as heard through that output: every note 23 ms after the beat.
    const song = readSong(read('scale-perfect.mid'), 'scale-perfect.mid');
    const clock = new VirtualClock(10_000);
    const transport = new Transport(createScheduler(clock), clock);
    const ends: TakeEnd[] = [];
    transport.onEnd = (e) => ends.push(e);
    const roles = defaultRoles(song.rows);
    const expected = partNotes(song, roles);
    const player = createPlayer({ clock });
    const events = takeEvents(read('scale-perfect.take.mid')).map((e) => ({ ...e, t: e.t + 23 }));
    transport.start(
      { song, roles, expected, drums: false, grid: null, strictness: 'normal', countInBars: 0, metronome: false, tempoPct: 100, loop: null, wait: false, latencyMs: latency, precisionFloorMs: 0, input: player, sound: null, clockOutput: null, player: { port: player, events } },
      expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 100, key: Number(e.key), track: 0 })),
    );
    clock.advance(20_000);
    const end = ends[0];
    if (end?.kind !== 'judged') throw new Error(String(end?.kind));
    // Not subtracted: +23 (Close); subtracted twice: −23 (Close). Once: 0.
    expect(end.result.summary.grades.on).toBe(16);
    expect(end.result.summary.score).toBe(100);
    expect(end.result.summary.pushPullMs).toBe(0);
    // The kept take stores the raw times and the latency, so judging it again subtracts it once more, not twice.
    expect(end.data.latencyMs).toBe(23);
    expect(end.data.played[0].t - end.result.notes[0].played!.t).toBe(23);
  });
});
