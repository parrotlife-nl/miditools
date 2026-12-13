/** Local simulated devices on a virtual clock (Core has the full suite once they move there). */
import { VirtualClock } from '@miditools/core';
import { describe, expect, test } from 'vitest';
import { barStarts, expectedNotes, playedFromMessages, takeEvents } from '../src/files';
import { createPlayer, createReceiver, createTapper } from '../src/sim';
import { practiceCases } from './fixtures.build';

function listen(port: { addListener(fn: (m: { data: Uint8Array; timeStamp: number }) => void): () => void }) {
  const got: [number, ...number[]][] = [];
  const off = port.addListener((m) => got.push([m.timeStamp, ...m.data]));
  return { got, off };
}

describe('SimulatedPlayer', () => {
  test('plays events at origin + t, with crosstalk after a hard hit', () => {
    const clock = new VirtualClock(0);
    const player = createPlayer({ clock, crosstalk: [{ from: 36, to: 42, minVelocity: 100, afterMs: 3, level: 0.25 }] });
    expect(player.name).toBe('Player (simulated)');
    const { got, off } = listen(player);
    player.play(
      [
        { t: 0, data: [0x99, 36, 120] },
        { t: 20, data: [0x89, 36, 0] },
        { t: 100, data: [0x99, 36, 90] },
      ],
      1000,
    );
    clock.advanceTo(2000);
    // 120 × 0.25 = 30 at +3 ms, note-off 10 ms later; the 90 hit is below minVelocity.
    expect(got).toEqual([
      [1000, 0x99, 36, 120],
      [1003, 0x99, 42, 30],
      [1013, 0x89, 42, 0],
      [1020, 0x89, 36, 0],
      [1100, 0x99, 36, 90],
    ]);
    off();
  });

  test('stop drops what is queued and releases held notes; play replaces a running play', () => {
    const clock = new VirtualClock(0);
    const player = createPlayer({ clock });
    const { got } = listen(player);
    player.play([{ t: 0, data: [0x90, 60, 100] }, { t: 500, data: [0x80, 60, 0] }, { t: 600, data: [0x90, 62, 100] }], 0);
    clock.advanceTo(100);
    player.play([{ t: 0, data: [0x90, 64, 100] }], 200);
    clock.advanceTo(300);
    player.stop();
    clock.advanceTo(1000);
    expect(got).toEqual([
      [0, 0x90, 60, 100],
      [100, 0x80, 60, 0],
      [200, 0x90, 64, 100],
      [300, 0x80, 64, 0],
    ]);
  });
});

describe('createTapper', () => {
  test('each click at t makes a tap at t + audioDelayMs + offset', () => {
    const clock = new VirtualClock(0);
    const tapper = createTapper({ clock, audioDelayMs: 23, offset: { kind: 'list', values: [0, 4, -2] } });
    const { got } = listen(tapper.input);
    for (const t of [500, 1000, 1500]) tapper.click(t, false);
    clock.advanceTo(3000);
    expect(got.filter((m) => m[1] === 0x99)).toEqual([
      [523, 0x99, 37, 100],
      [1027, 0x99, 37, 100],
      [1521, 0x99, 37, 100],
    ]);
    expect(got.filter((m) => m[1] === 0x89).map((m) => m[0])).toEqual([543, 1047, 1541]);
  });
});

describe('createReceiver', () => {
  test('records each message with its time once the clock reaches it; clear() on the port drops what waits', () => {
    const clock = new VirtualClock(100);
    const r = createReceiver({ clock });
    r.output.send([0xf8]);
    r.output.send([0x90, 60, 100], 250);
    r.output.send([0x90, 62, 100], 400);
    clock.advanceTo(300);
    r.output.clear();
    clock.advanceTo(500);
    expect(r.received).toEqual([{ t: 100, data: [0xf8] }, { t: 250, data: [0x90, 60, 100] }]);
    r.clear();
    expect(r.received).toEqual([]);
  });
});

describe('files', () => {
  const c = practiceCases['drum-groove-flams-crosstalk'];
  test('takeEvents turns ticks into ms through the tempo map', () => {
    // Loop take: 100 BPM for the first pass (600 ms per quarter), so tick 240 is 300 ms and tick 3840 is 4800 ms.
    const ev = takeEvents(practiceCases['loop-speed-trainer'].take()).filter((e) => e.data[0] === 0x90);
    expect(ev.slice(0, 2).map((e) => e.t)).toEqual([0, 300]);
    expect(ev[16].t).toBe(4800);
  });

  test('expectedNotes and barStarts read the part', () => {
    const e = expectedNotes(c.input());
    expect(e.length).toBe(26);
    expect(e.filter((n) => n.key === 38).map((n) => [n.t, n.bar, n.beatPos])).toEqual([
      [480, 1, 2],
      [1420, 1, 3.9583333333333335],
      [1440, 1, 4],
      [2400, 2, 2],
      [3340, 2, 3.9583333333333335],
      [3360, 2, 4],
    ]);
    expect(expectedNotes(c.input(), { channels: [0] })).toEqual([]);
    expect(barStarts(c.input())).toEqual([0, 1920]);
  });

  test('playedFromMessages keeps note-ons only', () => {
    expect(playedFromMessages([{ t: 1, data: [0x90, 60, 0] }, { t: 2, data: [0x80, 60, 0] }, { t: 3, data: [0x99, 36, 50] }])).toEqual([{ t: 3, key: 36, velocity: 50 }]);
  });
});
