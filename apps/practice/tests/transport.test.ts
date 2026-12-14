/**
 * A take on the timeline (proposal §8, §14) on a virtual clock: count-in clicks, backing, MIDI clock, the simulated
 * player's take judged once with the latency subtracted once, stopping early, aborting, and what the view reads.
 */
import { SimulatedOutput, VirtualClock, createPlayer, createScheduler } from '@miditools/core';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { takeEvents } from '../src/files';
import { defaultRoles, partNotes, playsDrums, readSong, type Song } from '../src/song';
import type { Sound } from '../src/sound/sound';
import { LEAD_MS, Transport, type TakeEnd, type TakeSetup } from '../src/transport';
import { conductor, note, smf } from './fixtures.build';

const FIX = decodeURIComponent(new URL('../../../tests/fixtures/practice/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(FIX + f));
const START = 10_000;

function recorder() {
  const calls = { notes: [] as [number, number, number][], clicks: [] as [number, boolean][], silence: 0 };
  const sound: Sound = {
    note: (key, _v, t, _d, ch) => calls.notes.push([key, t, ch]),
    message: () => {},
    click: (t, accent) => calls.clicks.push([t, accent]),
    silence: () => calls.silence++,
  };
  return { calls, sound };
}

function rig(song: Song) {
  const clock = new VirtualClock(START);
  const transport = new Transport(createScheduler(clock), clock);
  const ends: TakeEnd[] = [];
  transport.onEnd = (e) => ends.push(e);
  const roles = defaultRoles(song.rows);
  const expected = partNotes(song, roles);
  const base: TakeSetup = {
    song,
    roles,
    expected,
    drums: playsDrums(song.rows, roles),
    grid: null,
    strictness: 'normal',
    countInBars: 0,
    metronome: false,
    tempoPct: 100,
    loop: null,
    wait: false,
    latencyMs: 0,
    precisionFloorMs: 0,
    input: null,
    sound: null,
    clockOutput: null,
    player: null,
  };
  const view = expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 200, key: Number(e.key), track: 0 }));
  return { clock, transport, ends, base, view };
}

describe('a take of scale-late through the simulated player', () => {
  const song = readSong(read('scale-late.mid'), 'scale-late.mid');
  const want = JSON.parse(readFileSync(FIX + 'scale-late.expected.json', 'utf8')).expect;

  function playTake(over: Partial<TakeSetup>) {
    const r = rig(song);
    const player = createPlayer({ clock: r.clock });
    const rec = recorder();
    r.transport.start({ ...r.base, input: player, player: { port: player, events: takeEvents(read('scale-late.take.mid')) }, sound: rec.sound, ...over }, r.view);
    return { ...r, player, rec };
  }

  test('gives the values of expected.json, after a two-bar count-in', () => {
    const { clock, transport, ends, rec } = playTake({ countInBars: 2 });
    // 125 BPM, 4/4: a beat is 480 ms, a bar 1920; bar 1 starts after the lead and two bars.
    expect(transport.origin).toBe(START + LEAD_MS + 3840);
    clock.advance(20_000);
    expect(ends).toHaveLength(1);
    const end = ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    const s = end.result.summary;
    expect([s.grades.on, s.grades.close, s.grades.off, s.grades.missed, s.extras]).toEqual([want.on, want.close, want.off, want.missed, want.extras]);
    expect(s.score).toBeCloseTo(want.score.value, 2);
    expect(s.pushPullMs).toBeCloseTo(want.push_pull_ms.value, 3);
    expect(s.verdict?.verdict).toBe(want.verdict);
    expect(end.until).toBeNull();
    // Count-in: 8 clicks a beat apart before bar 1, accents on each bar's first beat; metronome off after.
    const o = transport.origin;
    expect(rec.calls.clicks).toEqual(Array.from({ length: 8 }, (_, i) => [o - 3840 + 480 * i, i % 4 === 0]));
    expect(rec.calls.silence).toBe(1);
  });

  test('the latency is subtracted once: 30 ms calibrated away puts every note On', () => {
    const { clock, ends } = playTake({ latencyMs: 30 });
    clock.advance(20_000);
    const end = ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    // Every offset 30 − 30 = 0: 16 On, score 100, push/pull 0.
    expect(end.result.summary.grades.on).toBe(16);
    expect(end.result.summary.score).toBe(100);
    expect(end.result.summary.pushPullMs).toBe(0);
  });

  test('the metronome clicks every beat of the take when on', () => {
    const { clock, transport, rec } = playTake({ metronome: true });
    clock.advance(20_000);
    const o = transport.origin;
    // No count-in; clicks from bar 1 every 480 ms until the take ends (two bars + tail): the first 8 are these.
    expect(rec.calls.clicks.slice(0, 8)).toEqual(Array.from({ length: 8 }, (_, i) => [o + 480 * i, i % 4 === 0]));
  });

  test('stopped early, the take is judged up to the stop', () => {
    const { clock, transport, ends } = playTake({});
    clock.advanceTo(transport.origin + 1000);
    transport.stop();
    const end = ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    // Expected notes at 0, 240, 480, 720, 960 (≤ 1000), all played 30 ms late: 5 Close, 0.7 × 5 / 5 = 70.
    expect(end.until).toBe(1000);
    expect(end.result.summary.expected).toBe(5);
    expect(end.result.summary.grades.close).toBe(5);
    expect(end.result.summary.score).toBeCloseTo(70, 9);
  });

  test('aborted (input unplugged), nothing is judged and the player stops', () => {
    const { clock, transport, ends, player, rec } = playTake({});
    clock.advanceTo(transport.origin + 500);
    transport.abort('unplugged');
    expect(ends).toEqual([{ kind: 'aborted', reason: 'unplugged' }]);
    expect(rec.calls.silence).toBe(1);
    let after = 0;
    player.addListener(() => after++);
    clock.advance(20_000);
    expect(after).toBe(0);
    expect(transport.running).toBe(false);
  });

  test('the view reads grades as they are judged: played notes graded, passed ones missed, later ones pending', () => {
    const { clock, transport } = playTake({});
    // At 100 ms the first note (expected 0, played 30) is in: Close; the second (240) is not due yet.
    clock.advanceTo(transport.origin + 100);
    const f = transport.frame(100, -2000, 3000);
    expect(f.notes.slice(0, 2).map((n) => [n.status, n.offsetMs])).toEqual([
      ['close', 30],
      ['pending', null],
    ]);
  });
});

describe('backing, MIDI clock and misses without input', () => {
  // 125 BPM: Piano (the part) at 0 and 480; Kit (backing) at 0, 480, 960.
  const song = readSong(
    smf([
      conductor(),
      [[0, { meta: true, type: 'trackName', text: 'Piano' }], ...note(0, 240, 60), ...note(480, 240, 64)],
      [[0, { meta: true, type: 'trackName', text: 'Kit' }], ...note(0, 30, 36, 100, 9), ...note(480, 30, 38, 100, 9), ...note(960, 30, 36, 100, 9)],
    ]),
    'a.mid',
  );

  test('backing rows play through the sound at their times; MIDI clock starts at bar 1 and stops at the end', () => {
    const r = rig(song);
    const rec = recorder();
    const sent: [number, number][] = [];
    const out = new SimulatedOutput({ id: 'o', name: 'o', clock: r.clock }, (d, t) => sent.push([d[0], t]));
    r.transport.start({ ...r.base, sound: rec.sound, clockOutput: out }, r.view);
    const o = r.transport.origin;
    expect(o).toBe(START + LEAD_MS);
    // A missed note shows as missed once its Off window (90 ms) has passed; the next is still pending.
    r.clock.advanceTo(o + 100);
    expect(r.transport.frame(100, -2000, 3000).notes.map((n) => n.status)).toEqual(['missed', 'pending']);
    r.clock.advance(20_000);
    expect(rec.calls.notes).toEqual([
      [36, o, 9],
      [38, o + 480, 9],
      [36, o + 960, 9],
    ]);
    // The take ends after the last note's end (990) or the last part note + Off window (570), plus 500 ms.
    const endAt = o + 990 + 500;
    expect(sent[0]).toEqual([0xfa, o]);
    // 24 pulses a quarter at 125 BPM: one every 20 ms from Start.
    expect(sent[1]).toEqual([0xf8, o]);
    expect(sent[2]).toEqual([0xf8, o + 20]);
    expect(sent.at(-1)).toEqual([0xfc, endAt]);
    expect(sent.slice(0, -1).every(([, t]) => t < endAt)).toBe(true);
    const end = r.ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    expect(end.result.summary.grades.missed).toBe(2);
  });
});

describe('the count-in counts the metronome beats', () => {
  test('a 6/8 bar at 120 BPM counts two dotted quarters of 750 ms, accent on the first', () => {
    // 120 BPM = 500,000 µs per quarter; 6/8 = 3 quarters = 1500 ms a bar, two beats of 750 ms.
    const conduct = [
      [0, { meta: true, type: 'trackName', text: 'Tempo' }],
      [0, { meta: true, type: 'setTempo', microsecondsPerBeat: 500000 }],
      [0, { meta: true, type: 'timeSignature', numerator: 6, denominator: 8, metronome: 36, thirtyseconds: 8 }],
    ] as Parameters<typeof smf>[0][number];
    const song = readSong(smf([conduct, [[0, { meta: true, type: 'trackName', text: 'Piano' }], ...note(0, 240, 60)]]), 'six-eight.mid');
    const r = rig(song);
    const rec = recorder();
    r.transport.start({ ...r.base, sound: rec.sound, countInBars: 1 }, r.view);
    const o = r.transport.origin;
    expect(o).toBe(START + LEAD_MS + 1500);
    r.clock.advance(5000);
    expect(rec.calls.clicks).toEqual([
      [o - 1500, true],
      [o - 750, false],
    ]);
  });
});
