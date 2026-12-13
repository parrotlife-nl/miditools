import { describe, expect, test } from 'vitest';
import { PPQ, Scheduler, VirtualClock, type MidiOutputPort } from '@miditools/core';
import type { Performance, PlayNote } from '@miditools/notation';
import { Player, type PlayerSound } from '../src/player';

const Q = PPQ; // a quarter note; 500 ms at 120 BPM

function recorder(clock: VirtualClock) {
  const sent: { at: number; data: number[]; ts: number | undefined }[] = [];
  let clears = 0;
  const port: MidiOutputPort = {
    id: 'rec',
    name: 'Recorder',
    manufacturer: '',
    kind: 'simulated',
    direction: 'output',
    state: 'connected',
    send: (data, ts) => sent.push({ at: clock.now(), data: Array.from(data), ts }),
    clear: () => (clears++, true),
  };
  return { port, sent, clears: () => clears };
}

function soundLog() {
  const log: string[] = [];
  const sound: PlayerSound = {
    note: (p, v, t, d) => log.push(`note ${p} ${v} @${t} ${d}`),
    drum: (p, v, t) => log.push(`drum ${p} ${v} @${t}`),
    click: (t, a) => log.push(`click${a ? '!' : ''} @${t}`),
    stopAll: () => log.push('stopAll'),
  };
  return { sound, log };
}

const note = (pitch: number, start: number, len: number, extra: Partial<PlayNote> = {}): PlayNote => ({
  partId: 'P1',
  channel: 0,
  drum: false,
  pitch,
  vel: 90,
  start,
  end: start + len,
  ids: [],
  ...extra,
});

function perf(notes: PlayNote[], bars = 1, bpm = 120): Performance {
  const end = bars * 4 * Q;
  return {
    notes,
    barStarts: Array.from({ length: bars }, (_, i) => i * 4 * Q),
    end,
    tempo: [{ at: 0, bpm }],
    spans: new Map(),
    clicks: Array.from({ length: bars * 4 }, (_, i) => ({ at: i * Q, accent: i % 4 === 0 })),
  };
}

function setup() {
  const clock = new VirtualClock(1000);
  const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
  const out = recorder(clock);
  const { sound, log } = soundLog();
  const player = new Player(scheduler, sound);
  return { clock, scheduler, out, sound, log, player };
}

// Play starts 80 ms after the press, so tick 0 is at 1080 on a clock starting at 1000.
const T0 = 1080;

describe('Score playback on the shared scheduler', () => {
  test('MIDI notes go to the port with their timestamps, each handed over within the look-ahead', () => {
    const { clock, out, player } = setup();
    player.play(perf([note(60, 0, Q), note(64, Q, Q / 2), note(67, 3 * Q, Q, { channel: 2, vel: 0 })]), { fromTick: 0, output: out.port, onEnd: () => {} });
    clock.advanceTo(4000);
    expect(out.sent.map((s) => [s.ts, ...s.data])).toEqual([
      [T0, 0x90, 60, 90],
      [T0 + 500, 0x80, 60, 0],
      [T0 + 500, 0x90, 64, 90],
      [T0 + 750, 0x80, 64, 0],
      [T0 + 1500, 0x92, 67, 1], // velocity 0 would be a note-off
      [T0 + 2000, 0x82, 67, 0],
      // The end stops playback: a note ending right then gets its note-off again (clear() may have dropped it), and
      // all notes off goes to the channels used.
      [T0 + 2000, 0x82, 67, 0],
      [T0 + 2000, 0xb0, 123, 0],
      [T0 + 2000, 0xb2, 123, 0],
    ]);
    for (const s of out.sent) {
      expect(s.ts! - s.at).toBeGreaterThanOrEqual(0);
      expect(s.ts! - s.at).toBeLessThanOrEqual(200);
    }
  });

  test('a repeated pitch: the note-off is handed over before the next note-on at the same time', () => {
    const { clock, out, player } = setup();
    // The second note starts beyond the look-ahead of the first, so the first note-off waits across refills.
    player.play(perf([note(60, 0, 2 * Q), note(60, 2 * Q, Q)]), { fromTick: 0, output: out.port, onEnd: () => {} });
    clock.advanceTo(4000);
    expect(out.sent.map((s) => [s.ts, s.data[0]])).toEqual([
      [T0, 0x90],
      [T0 + 1000, 0x80],
      [T0 + 1000, 0x90],
      [T0 + 1500, 0x80],
      [T0 + 2000, 0xb0],
    ]);
  });

  test('starts at the start position and follows a tempo change', () => {
    const { clock, out, player } = setup();
    const p = perf([note(60, 0, Q), note(62, 4 * Q, Q), note(64, 6 * Q, Q)], 2);
    p.tempo = [
      { at: 0, bpm: 120 },
      { at: 5 * Q, bpm: 60 },
    ];
    player.play(p, { fromTick: 4 * Q, output: out.port, onEnd: () => {} });
    clock.advanceTo(6000);
    const ons = out.sent.filter((s) => (s.data[0] & 0xf0) === 0x90).map((s) => [s.data[1], s.ts]);
    // Tick 4Q at T0; 5Q is 500 ms later, then a quarter takes 1000 ms.
    expect(ons).toEqual([
      [62, T0],
      [64, T0 + 1500],
    ]);
  });

  test('loops: every pass starts at the loop start, and the cursor wraps', () => {
    const { clock, out, player } = setup();
    player.play(perf([note(60, 0, Q), note(62, 4 * Q, Q), note(64, 5 * Q, 4 * Q)], 3), {
      fromTick: 4 * Q,
      loop: { from: 4 * Q, to: 8 * Q },
      output: out.port,
      onEnd: () => {},
    });
    clock.advanceTo(T0 + 2000 + 250);
    expect(player.currentTick()).toBeCloseTo(4 * Q + Q / 2);
    clock.advanceTo(T0 + 3 * 2000 - 300);
    const ons = out.sent.filter((s) => (s.data[0] & 0xf0) === 0x90).map((s) => [s.data[1], s.ts]);
    expect(ons).toEqual([
      [62, T0],
      [64, T0 + 500],
      [62, T0 + 2000],
      [64, T0 + 2500],
      [62, T0 + 4000],
      [64, T0 + 4500],
    ]);
    // The held note is cut at the loop end.
    const offs64 = out.sent.filter((s) => s.data[0] === 0x80 && s.data[1] === 64).map((s) => s.ts);
    expect(offs64.slice(0, 2)).toEqual([T0 + 2000, T0 + 4000]);
  });

  test('stop cancels only playback: held notes get note-offs, the metronome keeps going', () => {
    const { clock, scheduler, out, player } = setup();
    const other = recorder(clock);
    scheduler.pattern({ start: 1000, intervalMs: 500, events: (_i, t) => [{ t, output: other.port, data: [0x99, 37, 100] }] });
    player.play(perf([note(60, 0, 4 * Q), note(62, Q, Q, { channel: 1 }), note(64, 2 * Q, Q)]), { fromTick: 0, output: out.port, onEnd: () => {} });
    clock.advanceTo(T0 + 400); // 62 at T0+500 is already handed over
    out.sent.length = 0;
    player.stop();
    expect(out.clears()).toBe(1);
    expect(out.sent.map((s) => [s.ts ?? 'now', ...s.data])).toEqual([
      [T0 + 400, 0x80, 60, 0],
      [T0 + 500, 0x81, 62, 0], // not before its note-on, which may still be queued in the port
      [T0 + 400, 0xb0, 123, 0],
      [T0 + 400, 0xb1, 123, 0],
    ]);
    const before = other.sent.length;
    clock.advanceTo(8000);
    expect(out.sent).toHaveLength(4);
    expect(other.sent.length).toBeGreaterThan(before + 10);
    expect(player.playing).toBe(false);
  });

  test('built-in synth: sounds as callbacks with their times, clicks follow the metronome switch', () => {
    const { clock, player, log } = setup();
    const p = perf([note(60, 0, Q), note(36, Q, Q / 2, { drum: true, channel: 9 })]);
    player.metronome = true;
    player.play(p, { fromTick: 0, output: null, onEnd: () => {} });
    clock.advanceTo(T0 + 300);
    player.metronome = false;
    clock.advanceTo(5000);
    expect(log).toEqual([
      `note 60 90 @${T0} 500`,
      `click! @${T0}`,
      `drum 36 90 @${T0 + 500}`,
      // The beat at T0 + 500 was handed over while the metronome was still on, but plays only if it is on.
      'stopAll',
    ]);
  });

  test('ends at the end of the score, not a look-ahead early', () => {
    const { clock, player } = setup();
    let endedAt = -1;
    player.play(perf([note(60, 0, Q)]), { fromTick: 0, output: null, onEnd: () => (endedAt = clock.now()) });
    clock.advanceTo(T0 + 1900);
    expect(player.playing).toBe(true);
    expect(player.currentTick()).toBeCloseTo((1900 / 500) * Q);
    clock.advanceTo(5000);
    expect(endedAt).toBe(T0 + 2000);
    expect(player.playing).toBe(false);
  });

  test('play again replaces the previous run', () => {
    const { clock, out, player } = setup();
    const p = perf([note(60, 0, Q), note(62, 2 * Q, Q)]);
    player.play(p, { fromTick: 0, output: out.port, onEnd: () => {} });
    clock.advanceTo(T0 + 100);
    player.play(p, { fromTick: 0, output: out.port, onEnd: () => {} });
    clock.advanceTo(5000);
    const ons = out.sent.filter((s) => (s.data[0] & 0xf0) === 0x90 && s.data[2] > 0).map((s) => [s.data[1], s.ts]);
    expect(ons).toEqual([
      [60, T0],
      [60, T0 + 100 + 80],
      [62, T0 + 180 + 1000],
    ]);
  });
});
