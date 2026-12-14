/**
 * The simulated player's demo on the transport, on a virtual clock: it follows the timeline's segments, so a loop pass
 * after the speed trainer raises the tempo is played at the new tempo, and a plain take and wait mode still play.
 */
import { GRADE_WINDOWS, VirtualClock, createPlayer, createScheduler, seededRandom } from '@miditools/core';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { nextTempoPct } from '../src/judge';
import { DEMO_OFFSET, DEMO_SEED } from '../src/sim/demotake';
import { defaultRoles, partNotes, readSong } from '../src/song';
import { Transport, type PassReport, type TakeEnd, type TakeSetup } from '../src/transport';

const FIX = decodeURIComponent(new URL('../../../tests/fixtures/practice/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(FIX + f));
// 2 bars of 4/4 at 125 BPM (3840 ms): 15 eighths, a rest at the end.
const song = readSong(read('loop-speed-trainer.mid'), 'loop-speed-trainer.mid');
const NOTES_PER_PASS = 15;
const PASSES = 6;

function rig(over: Partial<TakeSetup>) {
  const clock = new VirtualClock(10_000);
  const transport = new Transport(createScheduler(clock), clock);
  const passes: PassReport[] = [];
  const ends: TakeEnd[] = [];
  transport.onPass = (p) => passes.push(p);
  transport.onEnd = (e) => ends.push(e);
  const roles = defaultRoles(song.rows);
  const expected = partNotes(song, roles);
  const player = createPlayer({ clock });
  transport.start(
    {
      song,
      roles,
      expected,
      drums: false,
      grid: null,
      strictness: 'normal',
      countInBars: 0,
      metronome: false,
      tempoPct: 100,
      loop: null,
      wait: false,
      latencyMs: 0,
      precisionFloorMs: 0,
      input: player,
      sound: null,
      clockOutput: null,
      player: { port: player, demo: { drums: false } },
      ...over,
    },
    [],
  );
  return { clock, transport, passes, ends, expected };
}

describe('the demo follows the timeline', () => {
  test('a loop with the speed trainer: the passes after a tempo step are played at the new tempo', () => {
    expect(song.durationMs).toBeGreaterThan(0);
    // From core's generator alone, the demo's first PASSES × 15 draws (one per note per pass, in playing order) are
    // all within the Close window (|offset| ≤ 45 ms): every note is matched, On (|offset| ≤ 20) or Close, nothing is
    // extra. On main a pass after a step scored 10.4 (10 missed, 10 extra).
    const rng = seededRandom(DEMO_SEED);
    const on = GRADE_WINDOWS.find((g) => g.grade === 'on')!.upperMs;
    const close = GRADE_WINDOWS.find((g) => g.grade === 'close')!.upperMs;
    const onCounts: number[] = [];
    for (let k = 0; k < PASSES; k++) {
      let n = 0;
      for (let i = 0; i < NOTES_PER_PASS; i++) {
        const o = Math.abs(rng.normal(DEMO_OFFSET.mean, DEMO_OFFSET.sd));
        expect(o).toBeLessThanOrEqual(close);
        if (o <= on) n++;
      }
      onCounts.push(n);
    }
    // The draws give 10, 9, 13, 13, 14 and 9 On of 15 (the rest Close, credit 0.7): scores 90, 88, 96, 96, 98, 88.
    // §8: at least 90 raises the tempo 5 points, up to 100: 80 → 85, stays 85, → 90, → 95, → 100.
    expect(onCounts).toEqual([10, 9, 13, 13, 14, 9]);

    let pct = 80;
    const r = rig({ tempoPct: 80, loop: { range: { from: 0, to: 1 }, start: 0, end: 3840, nextTempo: (s) => (pct = nextTempoPct(pct, s)), onTempo: () => {} } });
    // Six passes are at most 6 × 4800 ms long (80 % is the slowest tempo here).
    r.clock.advanceTo(r.transport.origin + PASSES * 4800);
    r.transport.stop();
    const six = r.passes.slice(0, PASSES);
    expect(six.map((p) => p.tempoPct)).toEqual([80, 85, 85, 90, 95, 100]);
    expect(six.map((p) => p.result.summary.score)).toEqual([90, 88, 96, 96, 98, 88]);
    for (const p of six) expect([p.n, p.result.summary.grades.missed, p.result.summary.extras]).toEqual([p.n, 0, 0]);
  });

  test('a plain take at 80 %: every note matched, none extra', () => {
    const r = rig({ tempoPct: 80 });
    r.clock.advance(song.durationMs / 0.8 + 10_000);
    const end = r.ends[0];
    if (end?.kind !== 'judged') throw new Error(String(end?.kind));
    expect([end.result.summary.grades.missed, end.result.summary.extras]).toEqual([0, 0]);
    expect(end.result.notes).toHaveLength(NOTES_PER_PASS);
  });

  test('wait mode at 70 %: the demo plays every chord, so the take ends with all of them played', () => {
    const r = rig({ tempoPct: 70, wait: true });
    r.clock.advance(song.durationMs / 0.7 + 10_000);
    const end = r.ends[0];
    if (end?.kind !== 'wait') throw new Error(String(end?.kind));
    expect(end.partial).toBe(false);
  });
});
