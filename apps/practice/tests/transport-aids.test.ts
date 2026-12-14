/**
 * The practice aids on the transport, on a virtual clock (proposal §8, §9.4): tempo % over the whole timeline, loop
 * passes judged one by one with the speed trainer, and wait mode holding the timeline at each chord.
 */
import { SimulatedOutput, VirtualClock, createPlayer, createReceiver, createScheduler, type TimerClock } from '@miditools/core';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { takeEvents } from '../src/files';
import { nextTempoPct } from '../src/judge';
import { defaultRoles, partNotes, playsDrums, readSong, type Song } from '../src/song';
import type { Sound } from '../src/sound/sound';
import { LEAD_MS, Transport, type PassReport, type TakeEnd, type TakeSetup } from '../src/transport';
import { conductor, note, smf } from './fixtures.build';

const FIX = decodeURIComponent(new URL('../../../tests/fixtures/practice/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(FIX + f));
const START = 10_000;

/** `timers`: the clock the transport's own (main-thread) timers run on; the scheduler always ticks on the virtual clock. */
function rig(song: Song, timers?: (clock: VirtualClock) => TimerClock) {
  const clock = new VirtualClock(START);
  const scheduler = createScheduler(clock);
  const transport = new Transport(scheduler, timers ? timers(clock) : clock);
  const ends: TakeEnd[] = [];
  const passes: PassReport[] = [];
  transport.onEnd = (e) => ends.push(e);
  transport.onPass = (p) => passes.push(p);
  const roles = defaultRoles(song.rows);
  const expected = partNotes(song, roles);
  const clicks: [number, boolean][] = [];
  const notes: [key: number, t: number, durMs: number][] = [];
  const silent: number[] = [];
  transport.onSilent = (n) => silent.push(n);
  const sound: Sound = { note: (key, _v, t, durMs) => notes.push([key, t, durMs]), message() {}, click: (t, a) => clicks.push([t, a]), silence() {} };
  const player = createPlayer({ clock });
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
    input: player,
    sound,
    clockOutput: null,
    player: null,
  };
  const view = expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 200, key: Number(e.key), track: 0 }));
  return { clock, scheduler, transport, ends, passes, base, view, player, clicks, notes, silent };
}

describe('tempo %: the whole timeline slows, the windows stay in ms', () => {
  // Piano (the part) at 0 and 480; Kit (backing) at 0, 480, 960; 125 BPM.
  const song = readSong(
    smf([
      conductor(),
      [[0, { meta: true, type: 'trackName', text: 'Piano' }], ...note(0, 240, 60), ...note(480, 240, 64)],
      [[0, { meta: true, type: 'trackName', text: 'Kit' }], ...note(0, 30, 36, 100, 9), ...note(480, 30, 38, 100, 9), ...note(960, 30, 36, 100, 9)],
    ]),
    'a.mid',
  );

  test('at 50 %: count-in, click, backing and MIDI clock at half speed; notes 30 ms late are Close as at 100 %', () => {
    const r = rig(song);
    const sent: [number, number][] = [];
    const out = new SimulatedOutput({ id: 'o', name: 'o', clock: r.clock }, (d, t) => sent.push([d[0], t]));
    // Played at 2 × 0 + 30 and 2 × 480 + 30 ms: 30 ms late on the slowed timeline.
    const events = [30, 990].flatMap((t, i) => [
      { t, data: [0x90, i ? 64 : 60, 90] },
      { t: t + 100, data: [0x80, i ? 64 : 60, 0] },
    ]);
    r.transport.start({ ...r.base, tempoPct: 50, countInBars: 1, metronome: true, clockOutput: out, player: { port: r.player, events } }, r.view);
    const o = r.transport.origin;
    // A beat is 480 ms at 100 %, 960 at 50 %: a bar of count-in is 3840 ms.
    expect(o).toBe(START + LEAD_MS + 3840);
    r.clock.advance(30_000);
    expect(r.clicks.slice(0, 6)).toEqual([
      [o - 3840, true],
      [o - 2880, false],
      [o - 1920, false],
      [o - 960, false],
      [o, true],
      [o + 960, false],
    ]);
    // Each backing note is 30 ms long at 100 %: 60 ms of the clock at 50 %.
    expect(r.notes).toEqual([
      [36, o, 60],
      [38, o + 960, 60],
      [36, o + 1920, 60],
    ]);
    // 62.5 BPM, 24 pulses a quarter: one every 40 ms from Start.
    expect(sent.slice(0, 3)).toEqual([
      [0xfa, o],
      [0xf8, o],
      [0xf8, o + 40],
    ]);
    const end = r.ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    expect(end.result.summary.grades.close).toBe(2);
    expect(end.result.summary.score).toBeCloseTo(70, 9);
    expect(end.result.summary.pushPullMs).toBeCloseTo(30, 9);
    // The view runs in piece time: halfway through the second beat of the take is 720 ms of the piece.
    expect(r.transport.position(o + 1440)).toBe(720);
  });
});

describe('a loop with the speed trainer: loop-speed-trainer', () => {
  const song = readSong(read('loop-speed-trainer.mid'), 'loop-speed-trainer.mid');
  const want = JSON.parse(readFileSync(FIX + 'loop-speed-trainer.expected.json', 'utf8')).expect;

  function run() {
    const r = rig(song);
    let pct = 80;
    const nexts: number[] = [];
    r.transport.start(
      {
        ...r.base,
        tempoPct: pct,
        metronome: true,
        loop: {
          range: { from: 0, to: 1 },
          start: 0,
          end: 3840,
          nextTempo: (score) => {
            pct = nextTempoPct(pct, score);
            nexts.push(pct);
            return pct;
          },
          onTempo: () => {},
        },
        player: { port: r.player, events: takeEvents(read('loop-speed-trainer.take.mid')) },
      },
      r.view,
    );
    return { ...r, nexts, pct: () => pct };
  }

  test('each pass is a take of its own with the fixture’s score and tempo; the trainer ends at 95 %', () => {
    const r = run();
    const o = r.transport.origin;
    // Passes are 4800, 4517.6, 4517.6 and 4266.7 ms long (3840 ms at 80, 85, 85, 90 %); stop inside the fifth.
    r.clock.advanceTo(o + 4800 + 2 * (3840 / 0.85) + 3840 / 0.9 + 1000);
    expect(r.passes.map((p) => p.n)).toEqual([1, 2, 3, 4]);
    expect(r.passes.map((p) => p.tempoPct)).toEqual(want.tempo_pcts);
    r.passes.forEach((p, i) => expect(p.result.summary.score).toBeCloseTo(want[`score_pass${i + 1}`].value, 2));
    expect(r.passes.reduce((n, p) => n + p.result.summary.grades.missed, 0)).toBe(want.missed);
    expect(r.passes.reduce((n, p) => n + p.result.summary.extras, 0)).toBe(want.extras);
    // The fifth pass was planned after the fourth: 95 %.
    expect(r.pct()).toBe(want.next_tempo_pct);
    expect(r.nexts.slice(0, 4)).toEqual([85, 85, 90, 95]);
    r.transport.stop();
    // Stopped halfway, the fifth pass is dropped; the four stay.
    expect(r.ends).toEqual([{ kind: 'loop', passes: 4 }]);
    expect(r.transport.passReports()).toHaveLength(4);
  });

  test('the timeline runs on across passes: the click of pass 2 starts where pass 1 ends, at the new tempo', () => {
    const r = run();
    const o = r.transport.origin;
    r.clock.advanceTo(o + 6000);
    const pass2 = r.clicks.filter(([t]) => t >= o + 4800 - 1e-6).slice(0, 2);
    // A beat is 480 / 0.85 = 564.706 ms at 85 %.
    expect(pass2[0][0]).toBeCloseTo(o + 4800, 6);
    expect(pass2[0][1]).toBe(true);
    expect(pass2[1][0]).toBeCloseTo(o + 4800 + 480 / 0.85, 6);
    // Eight clicks in pass 1 (two bars), 600 ms apart.
    expect(r.clicks.filter(([t]) => t < o + 4800 - 1e-6).map(([t]) => t - o)).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600, 4200]);
    // The view's position starts again at the loop's start.
    expect(r.transport.position(o + 4800 + 564.70588235)).toBeCloseTo(480, 4);
  });

  test('the view shows the current pass’s grades and the next pass coming in, still to play', () => {
    const r = run();
    const o = r.transport.origin;
    // 400 ms before pass 1 ends (piece time 4400 × 0.8 = 3520): its notes up to 3360, its last (played on time at
    // 4200), are On; pass 2's notes show from 3840 on. Notes are 200 ms long in this view, so the one at 2880 still
    // reaches into 3000.
    r.clock.advanceTo(o + 4400);
    const f = r.transport.frame(r.transport.position(o + 4400), 3000, 4500);
    expect(f.notes.map((n) => [n.t, n.status])).toEqual([
      [2880, 'on'],
      [3120, 'on'],
      [3360, 'on'],
      [3840, 'pending'],
      [4080, 'pending'],
      [4320, 'pending'],
    ]);
  });
});

describe('wait mode: wait-mode', () => {
  const song = readSong(read('wait-mode.mid'), 'wait-mode.mid');
  const want = JSON.parse(readFileSync(FIX + 'wait-mode.expected.json', 'utf8')).expect;

  function run() {
    const r = rig(song);
    r.transport.start({ ...r.base, wait: true, metronome: true, player: { port: r.player, events: takeEvents(read('wait-mode.take.mid')) } }, r.view);
    return r;
  }

  test('scores notes only, as expected.json', () => {
    const r = run();
    r.clock.advance(20_000);
    const end = r.ends[0];
    if (end.kind !== 'wait') throw new Error(end.kind);
    expect([end.result.advanced, end.result.done, end.result.wrong]).toEqual([want.advanced, want.done, want.wrong]);
    expect(end.result.score).toBeCloseTo(want.score.value, 2);
    expect(end.result.notesPct).toBeCloseTo(want.notes_pct.value, 2);
    expect(end.partial).toBe(false);
  });

  test('the timeline holds at each chord until it is played; the click waits with it', () => {
    const r = run();
    const o = r.transport.origin;
    // Chords at 0, 480, 960, 1440 (piece ms); played complete at 0, 610, 1200 and 2400 ms of the take.
    r.clock.advanceTo(o + 530);
    expect(r.transport.position(o + 530)).toBe(480);
    r.clock.advanceTo(o + 700);
    expect(r.transport.position(o + 700)).toBe(570);
    r.clock.advanceTo(o + 1150);
    expect(r.transport.position(o + 1150)).toBe(960);
    // At 700: 60, 64 and 67 played, 65 still to play; the wrong 61 shows where the timeline was (300).
    const f = r.transport.frame(570, -2000, 3000);
    expect(f.notes.map((n) => [n.key, n.status])).toEqual([
      [60, 'on'],
      [64, 'on'],
      [67, 'on'],
      [65, 'pending'],
      [62, 'pending'],
      [65, 'pending'],
      [69, 'pending'],
    ]);
    expect(f.extras).toEqual([{ t: 300, key: 61 }]);
    r.clock.advance(20_000);
    // Beats at 0, 480, 960 and 1440 of the piece click when the timeline gets there: 0, 610, 1200, 2400.
    expect(r.clicks).toEqual([
      [o, true],
      [o + 610, false],
      [o + 1200, false],
      [o + 2400, false],
    ]);
  });

  test('stopped before the last chord: judged over the chords completed', () => {
    const r = run();
    const o = r.transport.origin;
    r.clock.advanceTo(o + 1300);
    r.transport.stop();
    const end = r.ends[0];
    if (end.kind !== 'wait') throw new Error(end.kind);
    // Chords 60 | 64+67 | 65 done (4 notes), the wrong 61 on the way: 100 × 4 / (4 + 1) = 80.
    expect(end.partial).toBe(true);
    expect(end.result.advanced).toBe(3);
    expect(end.result.wrong).toBe(1);
    expect(end.result.score).toBeCloseTo(80, 9);
  });
});

describe('loop passes near the loop’s end, silent passes and the MIDI clock at the jump', () => {
  // 125 BPM, one 4/4 bar of 1920 ms: notes on 0, 480, 960, 1440 and 1800 (a 16th before the bar's end).
  const song = readSong(smf([conductor(), [[0, { meta: true, type: 'trackName', text: 'Piano' }], ...[0, 480, 960, 1440, 1800].flatMap((t) => note(t, 60, 60))]]), 'near-end.mid');
  const k = 100 / 90;
  const on = (t: number, key = 60) => [
    { t, data: [0x90, key, 90] },
    { t: t + 50, data: [0x80, key, 0] },
  ];

  function loop90(events: { t: number; data: number[] }[], part = song, more: { timers?: (clock: VirtualClock) => TimerClock; setup?: (clock: VirtualClock) => Partial<TakeSetup>; onTempo?: (pct: number) => void; nextTempoThrows?: (call: number) => boolean } = {}) {
    const r = rig(part, more.timers);
    let pct = 90;
    const scores: (number | null)[] = [];
    r.transport.start(
      {
        ...r.base,
        tempoPct: 90,
        latencyMs: 40,
        loop: {
          range: { from: 0, to: 0 },
          start: 0,
          end: 1920,
          nextTempo: (score) => {
            scores.push(score);
            if (more.nextTempoThrows?.(scores.length)) throw new Error('trainer failed');
            return (pct = nextTempoPct(pct, score));
          },
          onTempo: more.onTempo ?? (() => {}),
        },
        player: { port: r.player, events },
        ...more.setup?.(r.clock),
      },
      r.view,
    );
    return { ...r, scores, pct: () => pct };
  }

  // The tempo is settled at the pass's end − 100 = 2033.3 ms, before the cutoff ((2000 + 2133.3) / 2 = 2066.7) and its
  // 50 ms margin. With 40 ms latency, notes due up to 2033.3 − 40 − 50 − 90 (Off window) = 1853.3 are settled then:
  // those due at 0, 533.3, 1066.7 and 1600; the one due at 2000 is not.

  test('a pass the settled part cannot decide: its full score decides, from the pass after next', () => {
    // Every note On (raw = due + 40). Settled: 4 On, 1 open: 80 if it is missed, 100 if On, so undecided. Pass 2
    // keeps 90 %; pass 1's full score (100) raises pass 3 to 95.
    const r = loop90([0, 480, 960, 1440, 1800].flatMap((t) => on(t * k + 40)));
    r.clock.advanceTo(r.transport.origin + 2133.3 + 300);
    expect(r.scores).toEqual([null]);
    expect(r.pct()).toBe(90);
    expect(r.passes[0].result.summary.grades.on).toBe(5);
    expect(r.passes[0].result.summary.score).toBe(100);
    // Pass 2's tempo is settled at 2 × 2133.3 − 100 ms.
    r.clock.advanceTo(r.transport.origin + 2 * 2133.3 + 300);
    expect(r.scores).toEqual([null, 100]);
    expect(r.pct()).toBe(95);
  });

  test('the last note not played: reported 80, so the tempo never goes up', () => {
    // 4 On, the note due at 2000 not played. Settled 4 On, 1 open: undecided at the time; the full pass is 4 / 5 = 80.
    const r = loop90([0, 480, 960, 1440].flatMap((t) => on(t * k + 40)));
    r.clock.advanceTo(r.transport.origin + 2 * 2133.3 + 300);
    expect(r.passes[0].result.summary.score).toBe(80);
    expect(r.scores).toEqual([null, 80]);
    expect(r.pct()).toBe(90);
  });

  test('an extra note that has arrived keeps the tempo at once: below 90 even with the open note On', () => {
    // A wrong 61 at raw 1990 (calibrated 1950), in by 2033.3: settled 4 On + 1 extra, 1 open. With the open note On:
    // 5 / (5 + 1) = 83.33 < 90, so the tempo stays, decided now.
    const r = loop90([...[0, 480, 960, 1440, 1800].flatMap((t) => on(t * k + 40)), ...on(1990, 61)]);
    r.clock.advanceTo(r.transport.origin + 2133.3 + 300);
    expect(r.scores[0]).toBeCloseTo(500 / 6, 9);
    expect(r.pct()).toBe(90);
    // The whole pass: 5 On over 5 + 1 = 83.33.
    expect(r.passes[0].result.summary.score).toBeCloseTo(500 / 6, 9);
  });

  // 10 notes 160 apart (0 … 1440) and one at 1800; at 90 % due at 0 … 1600 and 2000.
  const DENSE = [...Array.from({ length: 10 }, (_, i) => i * 160), 1800];
  const dense = readSong(smf([conductor(), [[0, { meta: true, type: 'trackName', text: 'Piano' }], ...DENSE.flatMap((t) => note(t, 60, 60))]]), 'dense.mid');

  test('a pass whose settled part is 90 or more is still not raised early: its full score raises the pass after next', () => {
    // 10 settled On, 1 open: 90.91 even with it missed, but extras may still come, so the decision waits.
    const r = loop90(DENSE.flatMap((t) => on(t * k + 40)), dense);
    r.clock.advanceTo(r.transport.origin + 2133.3 + 300);
    expect(r.scores).toEqual([null]);
    expect(r.pct()).toBe(90);
    expect(r.passes[0].result.summary.score).toBe(100);
    r.clock.advanceTo(r.transport.origin + 2 * 2133.3 + 300);
    expect(r.scores).toEqual([null, 100]);
    expect(r.pct()).toBe(95);
  });

  test('wrong notes played between the decision and the cutoff pull the pass below 90: no raise', () => {
    // As above, plus wrong 61 and 63 at raw 2090 and 2095 (calibrated 2050, 2055): after the decision (2033.3), before
    // the cutoff (2066.7). Full pass: 11 On over 11 + 2 = 84.62, so the tempo stays.
    const r = loop90([...DENSE.flatMap((t) => on(t * k + 40)), ...on(2090, 61), ...on(2095, 63)], dense);
    r.clock.advanceTo(r.transport.origin + 2 * 2133.3 + 300);
    expect(r.passes[0].result.summary.score).toBeCloseTo(1100 / 13, 9);
    expect(r.scores[0]).toBeNull();
    expect(r.scores[1]).toBeCloseTo(1100 / 13, 9);
    expect(r.pct()).toBe(90);
  });

  test('a pass with nothing played is not a take: not reported, the trainer gets no score', () => {
    const r = loop90([]);
    // Three passes of 2133.3 ms.
    r.clock.advanceTo(r.transport.origin + 3 * 2133.3 + 300);
    expect(r.passes).toEqual([]);
    expect(r.silent).toEqual([1, 2, 3]);
    expect(r.scores.slice(0, 3)).toEqual([null, null, null]);
    expect(r.pct()).toBe(90);
    r.transport.stop();
    expect(r.ends).toEqual([{ kind: 'loop', passes: 0 }]);
  });

  test('main-thread timers stalled across a pass boundary: the next passes’ click and clock still go out on time', () => {
    // A hidden tab: the scheduler's (worker) ticks come on time, the transport's own timers due from 2000 to 2400 ms
    // of the take run only at 2400, well past pass 1's end (2133.3) and its tempo decision (2033.3).
    const o = START + LEAD_MS;
    const stall = (clock: VirtualClock): TimerClock => ({
      now: () => clock.now(),
      at: (t, fn) => clock.at(t >= o + 2000 && t < o + 2400 ? o + 2400 : t, fn),
    });
    let received: { t: number; data: number[] }[] = [];
    // Every note of pass 1 On (raw = due + 40); passes 2 and 3 play nothing.
    const r = loop90(
      [0, 480, 960, 1440, 1800].flatMap((t) => on(t * k + 40)),
      song,
      {
        timers: stall,
        setup: (clock) => {
          const receiver = createReceiver({ clock });
          received = receiver.received;
          return { metronome: true, clockOutput: receiver.output };
        },
      },
    );
    expect(r.transport.origin).toBe(o);
    r.clock.advanceTo(o + 6400);
    // Nothing was handed over after its time.
    expect(r.scheduler.stats.late).toBe(0);
    // Pass 1 at 90 %: a beat is 480 / 0.9 = 533.33 ms, the pass 6400 / 3 = 2133.33 ms. Undecided at 2033.3, pass 2
    // keeps 90 %; pass 1’s 100 raises pass 3 to 95 %: from 4266.67, a beat of 480 / 0.95 = 505.26 ms; pass 4 (95 %, the
    // silent pass 2 gives no score) starts at 4266.67 + 2021.05 = 6287.72.
    const want = [0, 1600 / 3, 3200 / 3, 1600, 6400 / 3, 8000 / 3, 3200, 11200 / 3, 12800 / 3, 12800 / 3 + 9600 / 19, 12800 / 3 + 19200 / 19, 12800 / 3 + 28800 / 19, 12800 / 3 + 38400 / 19];
    expect(r.clicks.length).toBe(want.length);
    r.clicks.forEach(([t, accent], i) => {
      expect(t - o).toBeCloseTo(want[i], 6);
      expect(accent).toBe(i % 4 === 0);
    });
    // MIDI clock at each jump back: Stop, Song Position 0, Continue, then the first pulse, at the pass's start.
    const at = (t: number) => received.filter((m) => Math.abs(m.t - t) < 1e-6).map((m) => m.data);
    expect(at(o + 6400 / 3)).toEqual([[0xfc], [0xf2, 0, 0], [0xfb], [0xf8]]);
    expect(at(o + 12800 / 3)).toEqual([[0xfc], [0xf2, 0, 0], [0xfb], [0xf8]]);
    // 125 × 0.95 = 118.75 BPM: a pulse every 60000 / 118.75 / 24 = 21.05 ms.
    expect(at(o + 12800 / 3 + 400 / 19)).toEqual([[0xf8]]);
    // The trainer and the Passes table as without the stall; pass 3 follows the silent pass 2: no score.
    expect(r.scores).toEqual([null, 100, null]);
    expect(r.pct()).toBe(95);
    expect(r.passes.map((p) => [p.n, p.tempoPct, p.result.summary.score, p.result.summary.grades.on])).toEqual([[1, 90, 100, 5]]);
    // Pass 3 is closed at its cutoff + 50: (6161.40 + 6287.72) / 2 + 50 = 6274.56, before 6400.
    expect(r.silent).toEqual([2, 3]);
  });

  test('the tempo callback throws at the first pass decision: reported, the pass keeps the current tempo, the timeline goes on', () => {
    const errors: unknown[] = [];
    // Every note of pass 1 On. The first nextTempo (pass 2's, at 2033.3 ms) throws: pass 2 keeps pass 1's 90 %, which
    // the trainer would also give (undecided, null). Pass 1's 100 still raises pass 3 to 95 %.
    const r = loop90([0, 480, 960, 1440, 1800].flatMap((t) => on(t * k + 40)), song, { setup: () => ({ metronome: true }), nextTempoThrows: (n) => n === 1 });
    r.transport.onError = (err) => errors.push(err);
    const o = r.transport.origin;
    r.clock.advanceTo(o + 6400);
    expect(errors.map((e) => (e as Error).message)).toEqual(['trainer failed']);
    expect(r.scheduler.stats.late).toBe(0);
    // Pass 1 and 2 at 90 % (beat 533.33 ms, pass 2133.33 ms); pass 3 from 4266.67 at 95 % (beat 480 / 0.95 = 505.26 ms).
    const want = [0, 1600 / 3, 3200 / 3, 1600, 6400 / 3, 8000 / 3, 3200, 11200 / 3, 12800 / 3, 12800 / 3 + 9600 / 19, 12800 / 3 + 19200 / 19, 12800 / 3 + 28800 / 19, 12800 / 3 + 38400 / 19];
    expect(r.clicks.length).toBe(want.length);
    r.clicks.forEach(([t], i) => expect(t - o).toBeCloseTo(want[i], 6));
    expect(r.scores).toEqual([null, 100, null]);
    expect(r.passes.map((p) => [p.n, p.tempoPct, p.result.summary.score])).toEqual([[1, 90, 100]]);
  });

  test('the tempo callback throws at the second pass decision: pass 3 keeps 90 % instead of the trainer’s 95 %', () => {
    const errors: unknown[] = [];
    // As above; the second nextTempo (pass 3's, at 4166.67 ms, from pass 1's 100) throws, so pass 3 keeps 90 %.
    const r = loop90([0, 480, 960, 1440, 1800].flatMap((t) => on(t * k + 40)), song, { setup: () => ({ metronome: true }), nextTempoThrows: (n) => n === 2 });
    r.transport.onError = (err) => errors.push(err);
    const o = r.transport.origin;
    // Up to just before pass 3's own decision (6400 − 100 = 6300 ms).
    r.clock.advanceTo(o + 6250);
    expect(errors.map((e) => (e as Error).message)).toEqual(['trainer failed']);
    expect(r.scheduler.stats.late).toBe(0);
    // Three passes at 90 %: a click every 1600 / 3 ms from 0, the last before 6250 at 11 × 1600 / 3 = 5866.67.
    const want = Array.from({ length: 12 }, (_, i) => (i * 1600) / 3);
    expect(r.clicks.length).toBe(want.length);
    r.clicks.forEach(([t], i) => expect(t - o).toBeCloseTo(want[i], 6));
    expect(r.scores).toEqual([null, 100]);
  });

  test('the view callback throws at a pass decision: reported, and the next passes still play at the trainer’s tempo', () => {
    const errors: unknown[] = [];
    let calls = 0;
    // Every note of pass 1 On; the first onTempo (pass 2's tempo, settled at 2033.3 ms) throws, as a failing render would.
    const r = loop90(
      [0, 480, 960, 1440, 1800].flatMap((t) => on(t * k + 40)),
      song,
      {
        setup: () => ({ metronome: true }),
        onTempo: () => {
          if (++calls === 1) throw new Error('render failed');
        },
      },
    );
    r.transport.onError = (err) => errors.push(err);
    const o = r.transport.origin;
    r.clock.advanceTo(o + 6400);
    expect(errors.map((e) => (e as Error).message)).toEqual(['render failed']);
    expect(r.scheduler.stats.late).toBe(0);
    // As without the throw: pass 1 at 90 % (beat 533.33, pass 2133.33 ms), undecided at 2033.3 so pass 2 keeps 90 %;
    // pass 1's 100 raises pass 3 (from 4266.67) to 95 %, a beat of 480 / 0.95 = 505.26 ms.
    const want = [0, 1600 / 3, 3200 / 3, 1600, 6400 / 3, 8000 / 3, 3200, 11200 / 3, 12800 / 3, 12800 / 3 + 9600 / 19, 12800 / 3 + 19200 / 19, 12800 / 3 + 28800 / 19, 12800 / 3 + 38400 / 19];
    expect(r.clicks.length).toBe(want.length);
    r.clicks.forEach(([t], i) => expect(t - o).toBeCloseTo(want[i], 6));
    expect(r.scores).toEqual([null, 100, null]);
    expect(calls).toBe(3);
  });

  test('at the jump back the MIDI clock sends Stop, Song Position (the loop’s start) and Continue, then pulses on', () => {
    // Loop bar 2 (from 1920) at 100 %: a pass is 1920 ms, a pulse every 20 ms at 125 BPM.
    const two = readSong(smf([conductor(), [[0, { meta: true, type: 'trackName', text: 'Piano' }], ...[0, 1920].flatMap((t) => note(t, 60, 60))]]), 'two.mid');
    const r = rig(two);
    const receiver = createReceiver({ clock: r.clock });
    r.transport.start({ ...r.base, input: null, clockOutput: receiver.output, loop: { range: { from: 1, to: 1 }, start: 1920, end: 3840, nextTempo: () => 100, onTempo: () => {} } }, r.view);
    const o = r.transport.origin;
    r.clock.advanceTo(o + 1920 + 100);
    const at = (t: number) => receiver.received.filter((m) => Math.abs(m.t - t) < 1e-6).map((m) => m.data);
    // Bar 2 starts one 4/4 bar in, 16 sixteenths: Song Position 16 (LSB 16, MSB 0).
    // The loop starts at bar 2: Song Position there and Continue, not Start (which means bar 1).
    expect(at(o)).toEqual([[0xf2, 16, 0], [0xfb], [0xf8]]);
    expect(at(o + 1900)).toEqual([[0xf8]]);
    expect(at(o + 1920)).toEqual([[0xfc], [0xf2, 16, 0], [0xfb], [0xf8]]);
    expect(at(o + 1940)).toEqual([[0xf8]]);
    // One pulse each 20 ms of the pass, none doubled at the jump.
    expect(receiver.received.filter((m) => m.data[0] === 0xf8 && m.t < o + 1920).length).toBe(96);
  });
});
