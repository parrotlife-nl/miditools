/**
 * Progress per piece (proposal §10, §12): keys, summaries, the musician-language line, kept takes judged again,
 * storage with its version check, and the exports (CSV, JSON, MIDI, .mtprogress). Expected values are worked out by
 * hand from the inputs written here.
 */
import { VirtualClock, clearNamespace, createPlayer, createScheduler, readMidiFile, storeGet, storePut, type MidiInputPort, type MidiMessage } from '@miditools/core';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test } from 'vitest';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { takeEvents } from '../src/files';
import type { ExpectedNote, TakeResult } from '../src/judge';
import { judge } from '../src/judge/judge';
import { calibrate } from '../src/judge/calibrate';
import { msToTick, parseProgress, progressFile, takeBars, takeCsv, takeJson, takeMidi, playedNotes, waitNotes } from '../src/progress/exports';
import { bestPerTempo, progressLine, seriesOf, tempoShade } from '../src/progress/line';
import { FULL_TAKES_KEPT, contentHash, gridKey, judgeData, pieceKey, reviveData, summarize, type FullTake, type TakeMeta, type TakeSummary } from '../src/progress/record';
import { ProgressError, loadFullTakes, loadHistory, mergeAll, readAll, saveTake } from '../src/progress/store';
import { defaultRoles, partNotes, playsDrums, readSong } from '../src/song';
import { Transport, type PassReport, type TakeData, type TakeEnd, type TakeSetup } from '../src/transport';

const FIX = decodeURIComponent(new URL('../../../tests/fixtures/practice/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const read = (f: string) => new Uint8Array(readFileSync(FIX + f));

const META: TakeMeta = { id: 't1', date: '2026-12-01T10:00:00.000Z', mode: 'notes', wait: false, strictness: 'normal', tempoPct: 100, pass: null, partial: false };

// ------------------------------------------------------------------ keys

describe('keys', () => {
  test('the file hash is SHA-256 in hex', async () => {
    // SHA-256("abc"), FIPS 180-2 appendix B.1.
    expect(await contentHash(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  test('the piece key is the hash and the rows played, in a fixed order', () => {
    expect(pieceKey('abc', ['1:0', '0:9'])).toBe('abc|0:9,1:0');
    expect(pieceKey('abc', ['0:9', '1:0'])).toBe(pieceKey('abc', ['1:0', '0:9']));
    expect(pieceKey('abc', ['1:0'])).not.toBe(pieceKey('abc', ['1:0', '0:9']));
    expect(gridKey('16th')).toBe('grid|16th');
  });
});

// ------------------------------------------------------------------ a take through the transport, kept and judged again

function rig(file: string) {
  const song = readSong(read(`${file}.mid`), `${file}.mid`);
  const clock = new VirtualClock(10_000);
  const transport = new Transport(createScheduler(clock), clock);
  const ends: TakeEnd[] = [];
  const passes: PassReport[] = [];
  transport.onEnd = (e) => ends.push(e);
  transport.onPass = (p) => passes.push(p);
  const roles = defaultRoles(song.rows);
  const expected = partNotes(song, roles);
  const player = createPlayer({ clock });
  const base: TakeSetup = {
    song, roles, expected, drums: playsDrums(song.rows, roles), grid: null, strictness: 'normal', countInBars: 0, metronome: false, tempoPct: 100, loop: null, wait: false,
    latencyMs: 0, precisionFloorMs: 0, input: player, sound: null, clockOutput: null, player: { port: player, events: takeEvents(read(`${file}.take.mid`)) },
  };
  const view = expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 100, key: Number(e.key), track: 0 }));
  return { song, clock, transport, ends, passes, base, view };
}

const NAMES = { drums: false, nameOf: (k: unknown) => String(k), trackName: () => 'Keys', precisionFloorMs: 0 };
const roundTrip = (d: TakeData): TakeData => reviveData(JSON.parse(JSON.stringify(d)));

describe('summaries and kept takes', () => {
  test('scale-late (16 notes 30 ms late, each Close): the summary has every figure of §12', () => {
    const r = rig('scale-late');
    r.transport.start(r.base, r.view);
    r.clock.advance(20_000);
    const end = r.ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    const s = summarize(META, end.result, NAMES);
    expect(s).toEqual({
      ...META,
      // 16 × 0.7 ÷ 16, in floating point.
      score: expect.closeTo(70, 9),
      notesPct: 100,
      pushPullMs: 30,
      spreadMs: 0,
      verdict: 'tight',
      // 8 notes per bar, each Close (0.7): 70 per bar, nothing missed.
      bars: [
        { bar: 1, score: expect.closeTo(70, 9), missed: 0 },
        { bar: 2, score: expect.closeTo(70, 9), missed: 0 },
      ],
      groupBy: 'track',
      groups: [{ name: 'Keys', notes: 16, pushPullMs: 30, spreadMs: 0 }],
    });
  });

  test('a plain take, kept as JSON, judges again to the same result, at its strictness and at another', () => {
    const r = rig('scale-late');
    r.transport.start({ ...r.base, latencyMs: 12 }, r.view);
    r.clock.advance(20_000);
    const end = r.ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    const again = judgeData(roundTrip(end.data), 'normal', r.base.drums) as TakeResult;
    expect(again.summary).toEqual(end.result.summary);
    // 30 − 12 = 18 ms late: On at Normal (≤ 20) and Close at Strict (≤ 12 is On there).
    expect(again.summary.grades.on).toBe(16);
    expect((judgeData(roundTrip(end.data), 'strict', r.base.drums) as TakeResult).summary.grades.close).toBe(16);
  });

  test('stopped early: judged again up to the same point', () => {
    const r = rig('scale-late');
    r.transport.start(r.base, r.view);
    r.clock.advanceTo(r.transport.origin + 1500);
    r.transport.stop();
    const end = r.ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    expect(end.until).toBe(1500);
    expect((judgeData(roundTrip(end.data), 'normal', r.base.drums) as TakeResult).summary).toEqual(end.result.summary);
  });

  test('a loop pass is kept with its own window and judges again to its result', () => {
    const r = rig('scale-late');
    // Two bars of 1920 ms at 125 BPM, looped; the take plays them once, so pass 1 is judged and pass 2 is silent.
    r.transport.start({ ...r.base, loop: { range: { from: 0, to: 1 }, start: 0, end: 3840, nextTempo: () => 100, onTempo: () => {} } }, r.view);
    r.clock.advance(8000);
    r.transport.stop();
    expect(r.passes).toHaveLength(1);
    const p = r.passes[0];
    expect(p.data.played).toHaveLength(16);
    expect((judgeData(roundTrip(p.data), 'normal', r.base.drums) as TakeResult).summary).toEqual(p.result.summary);
  });

  test('a take against the grid judges again', () => {
    const r = rig('grid-16ths');
    r.transport.start({ ...r.base, song: null, expected: [], grid: { subdivision: '16th', bpm: 120 } }, []);
    r.clock.advance(30_000);
    r.transport.stop();
    const end = r.ends[0];
    if (end.kind !== 'judged') throw new Error(end.kind);
    expect(end.data.input).toEqual({ kind: 'grid', subdivision: '16th', bpm: 120 });
    expect((judgeData(roundTrip(end.data), 'normal', r.base.drums) as TakeResult).summary).toEqual(end.result.summary);
  });

  test('a wait-mode take is kept with its mode and judges again', () => {
    const r = rig('wait-mode');
    r.transport.start({ ...r.base, wait: true }, r.view);
    r.clock.advance(60_000);
    const end = r.ends[0];
    if (end.kind !== 'wait') throw new Error(end.kind);
    const again = judgeData(roundTrip(end.data), 'normal', r.base.drums);
    expect('advanced' in again && again.score).toBe(end.result.score);
  });

  test('a wait-mode drum take drops crosstalk as it runs, and is judged again the same way', () => {
    // drum-crosstalk-voices' part (1 tick = 1 ms): chords {kick 36, hat 42} at 0, {snare 38, hat} at 480,
    // {kick, hat} at 960, {snare, hat} at 1440, ... Played (note-ons on channel 10):
    //   0 kick 120: partial. 4 snare 36 (≤ 60, 4 ms after the kick, placed at 0 + 4; snare at 480 is 476 away): dropped.
    //   5 hat 40: placed at 5, the hat written at 0 is within 45: kept, completes chord 1.
    //   480 snare 100, 481 hat 80 (> 50 % of 100): chord 2. 958 hat 80, 960 kick 120: chord 3.
    //   964 snare 36: 4 ms after the kick (and 6 after the hat, 36 ≤ 40), placed at 964 / 966, snare at 1440 far: dropped.
    //   1440 hat 80: part of chord 4, which the take stops in. 3 chords, 6 of 6 notes, nothing wrong: 100.
    const r = rig('drum-crosstalk-voices');
    const on = (t: number, key: number, v: number) => ({ t, data: [0x99, key, v] });
    const events = [on(0, 36, 120), on(4, 38, 36), on(5, 42, 40), on(480, 38, 100), on(481, 42, 80), on(958, 42, 80), on(960, 36, 120), on(964, 38, 36), on(1440, 42, 80)];
    expect(r.base.drums).toBe(true);
    r.transport.start({ ...r.base, wait: true, player: { port: r.base.player!.port, events } }, r.view);
    r.clock.advanceTo(r.transport.origin + 2000);
    r.transport.stop();
    const end = r.ends[0];
    if (end.kind !== 'wait') throw new Error(end.kind);
    expect(end.partial).toBe(true);
    expect(end.data.input).toMatchObject({ kind: 'wait', chords: 3 });
    expect([end.result.advanced, end.result.expected, end.result.wrong, end.result.score]).toEqual([3, 6, 0, 100]);
    expect(end.result.events.map((e) => e.kind)).toEqual(['partial', 'filtered', 'advance', 'partial', 'advance', 'partial', 'advance', 'filtered', 'done']);
    expect(judgeData(roundTrip(end.data), 'normal', true)).toEqual(end.result);
  });

  test('wait mode, a note arriving after a later-stamped one (two ports): judged in the order it moved the take, live and after', () => {
    // Chord 1 is {kick 36, hat 42} at 0, chord 2 {snare 38, hat} at 480. Arrival order: kick 0 (120), snare 9 (20), hat
    // 5 (40). Kick: partial. Snare 9: 9 ms after the kick (> 8), so no crosstalk source; not in chord 1: wrong. Hat 5:
    // before the snare, so the snare is no source either; completes chord 1: advance. Stopped there: 1 chord, 2 of 2
    // notes, 1 wrong: 100 × 2 / 3.
    const r = rig('drum-crosstalk-voices');
    const listeners: ((m: MidiMessage) => void)[] = [];
    // Stands in for the inputs' merged stream: messages arrive in the order given, each with its own stamp.
    const input: MidiInputPort = {
      id: 'two-ports',
      name: 'two ports',
      manufacturer: '',
      kind: 'simulated',
      direction: 'input',
      state: 'connected',
      addListener(fn) {
        listeners.push(fn);
        return () => void listeners.splice(listeners.indexOf(fn), 1);
      },
    };
    r.transport.start({ ...r.base, wait: true, input, player: null }, r.view);
    const o = r.transport.origin;
    const hit = (t: number, key: number, v: number) => listeners.forEach((fn) => fn({ data: new Uint8Array([0x99, key, v]), timeStamp: o + t }));
    r.clock.advanceTo(o + 20);
    hit(0, 36, 120);
    hit(9, 38, 20);
    hit(5, 42, 40);
    // Live: the wrong snare is shown, and chord 1 is done (both its notes show as played).
    const f = r.transport.frame(r.transport.position(r.clock.now()), -1000, 5000);
    expect(f.extras.map((x) => x.key)).toEqual([38]);
    expect(f.notes.filter((n) => n.status === 'on').map((n) => n.key).sort()).toEqual([36, 42]);
    r.transport.stop();
    const end = r.ends[0];
    if (end.kind !== 'wait') throw new Error(end.kind);
    expect(end.result.events.map((e) => e.kind)).toEqual(['partial', 'wrong', 'advance']);
    expect([end.result.advanced, end.result.expected, end.result.wrong]).toEqual([1, 2, 1]);
    expect(end.result.score).toBeCloseTo(200 / 3, 9);
    expect(judgeData(roundTrip(end.data), 'normal', true)).toEqual(end.result);
  });
});

// ------------------------------------------------------------------ the line

function sum(over: Partial<TakeSummary>): TakeSummary {
  return { ...META, score: 80, notesPct: 100, pushPullMs: 0, spreadMs: 5, verdict: 'tight', bars: [], groupBy: 'track', groups: [], ...over };
}
const g = (name: string, pushPullMs: number) => ({ name, notes: 8, pushPullMs, spreadMs: 10 });

describe('the progress line', () => {
  test('no takes: no line', () => {
    expect(progressLine([])).toBe('');
  });

  test('the proposal’s example: up at 80 %, timing now tight, the snare still late', () => {
    const takes = [
      sum({ id: 'a', tempoPct: 80, score: 64, verdict: 'loose', groupBy: 'voice', groups: [g('Kick', 2), g('Snare', 35)] }),
      sum({ id: 'b', tempoPct: 80, score: 81, verdict: 'tight', groupBy: 'voice', groups: [g('Kick', 3), g('Snare', 28)] }),
    ];
    expect(progressLine(takes)).toBe('Up from 64 to 81 at 80%; timing now tight, still late on the snare.');
  });

  test('a first take', () => {
    expect(progressLine([sum({ tempoPct: 80, score: 64, verdict: 'loose', pushPullMs: 5 })])).toBe('First take at 80%: 64; timing loose.');
  });

  test('down, the same word kept, early both times', () => {
    const takes = [sum({ score: 90, verdict: 'acceptable', pushPullMs: -30 }), sum({ score: 70.4, verdict: 'acceptable', pushPullMs: -25 })];
    expect(progressLine(takes)).toBe('Down from 90 to 70 at 100%; timing still acceptable, still early.');
  });

  test('the same score, the lean gone', () => {
    expect(progressLine([sum({ score: 70, pushPullMs: 30 }), sum({ score: 70, pushPullMs: 0 })])).toBe('Still 70 at 100%; timing tight, no longer late.');
  });

  test('only takes at the latest tempo and mode count', () => {
    const takes = [sum({ score: 50 }), sum({ tempoPct: 80, score: 95 }), sum({ score: 40, wait: true, verdict: null, pushPullMs: null }), sum({ score: 75 })];
    expect(seriesOf(takes).map((t) => t.score)).toEqual([50, 75]);
    expect(progressLine(takes)).toBe('Up from 50 to 75 at 100%; timing tight.');
  });

  test('wait mode: notes only, named', () => {
    const takes = [sum({ wait: true, score: 40, verdict: null, pushPullMs: null }), sum({ wait: true, score: 60, verdict: null, pushPullMs: null })];
    expect(progressLine(takes)).toBe('Up from 40 to 60 at 100% in wait mode.');
  });

  test('the lean is judged against the On window of the take’s strictness', () => {
    // On is 20 ms at Normal, 12 at Strict: 15 ms late is a lean only at Strict.
    expect(progressLine([sum({ score: 90, pushPullMs: 15, strictness: 'strict' })])).toBe('First take at 100%: 90; timing tight, late.');
    expect(progressLine([sum({ score: 90, pushPullMs: 15 })])).toBe('First take at 100%: 90; timing tight.');
  });

  test('a track leans by its name; the furthest out is named', () => {
    expect(progressLine([sum({ score: 60, verdict: 'loose', groups: [g('Bass', 40), g('Keys', -25)] })])).toBe('First take at 100%: 60; timing loose, late on Bass.');
  });

  test('best take per tempo, fastest first, wait mode apart', () => {
    const takes = [sum({ id: 'a', score: 50 }), sum({ id: 'b', tempoPct: 80, score: 95 }), sum({ id: 'c', score: 75 }), sum({ id: 'd', score: 60 }), sum({ id: 'e', wait: true, score: 90 }), sum({ id: 'f', tempoPct: 60, score: null })];
    expect(bestPerTempo(takes).map((b) => [b.tempoPct, b.wait, b.best.id, b.takes])).toEqual([
      [100, false, 'c', 3],
      [100, true, 'e', 1],
      [80, false, 'b', 1],
    ]);
  });

  test('points are lighter the slower the take', () => {
    expect(tempoShade(100)).toBe(0);
    expect(tempoShade(120)).toBe(0);
    expect(tempoShade(25)).toBe(0.7);
    expect(tempoShade(62.5)).toBe(0.35);
  });
});

// ------------------------------------------------------------------ exports

/** Two expected notes at 120 BPM in 4/4 (a bar is 2000 ms), played 30 and 520 ms in through an output 20 ms late. */
const EXPECTED: ExpectedNote[] = [
  { id: 0, t: 0, key: 60, bar: 1, beatPos: 1, track: 0 },
  { id: 1, t: 500, key: 62, bar: 1, beatPos: 2, track: 0 },
];
const TAKE: FullTake = {
  ...META,
  drums: false,
  meters: [
    [4, 4],
    [4, 4],
  ],
  data: {
    input: { kind: 'part', expected: EXPECTED, barStarts: [0, 2000], from: -Infinity, to: Infinity, until: null },
    bars: { first: 1, starts: [0, 2000], end: null },
    played: [
      { t: 30, key: 60, velocity: 100 },
      { t: 520, key: 62, velocity: 90 },
    ],
    // Key 60 let go at 280; key 62 never (the take ended first).
    releases: [{ t: 280, key: 60 }],
    latencyMs: 20,
    precisionFloorMs: 0,
  },
};
const RESULT = judge(EXPECTED, calibrate(TAKE.data.played, 20), { strictness: 'normal', drums: false, precisionFloorMs: 0, barStarts: [0, 2000] });

describe('exports', () => {
  test('played notes: latency subtracted once, ends from the releases, an open note 100 ms long', () => {
    expect(playedNotes(TAKE)).toEqual([
      { key: 60, velocity: 100, t: 10, end: 260 },
      { key: 62, velocity: 90, t: 500, end: 600 },
    ]);
  });

  test('ms to ticks through the bars: 500 ms a quarter, 480 ticks a quarter', () => {
    const bars = takeBars(TAKE, 600);
    expect(bars).toEqual([
      { bar: 1, tick: 0, ms: 0, count: 4, unit: 4 },
      { bar: 2, tick: 1920, ms: 2000, count: 4, unit: 4 },
    ]);
    expect(msToTick(bars, 500)).toBe(480);
    expect(msToTick(bars, 2500)).toBe(2400);
    expect(msToTick(bars, -250)).toBe(-240);
  });

  test('a take as MIDI: a tempo track at 120 BPM in 4/4, the played notes at their ticks', () => {
    const { file } = readMidiFile(takeMidi(TAKE, 'scale.mid'));
    expect(file.format).toBe(1);
    expect(file.tracks).toHaveLength(2);
    const meta = file.tracks[0].events.map((e) => e.ev);
    expect(meta).toContainEqual(expect.objectContaining({ type: 'setTempo', microsecondsPerBeat: 500000 }));
    expect(meta).toContainEqual(expect.objectContaining({ type: 'timeSignature', numerator: 4, denominator: 4 }));
    const notes = file.tracks[1].events.filter((e) => e.ev.type === 'noteOn' || e.ev.type === 'noteOff').map((e) => [e.tick, e.ev.type, (e.ev as { noteNumber: number }).noteNumber]);
    // 10 ms → 9.6 → 10; 260 → 249.6 → 250; 500 → 480; 600 → 576.
    expect(notes).toEqual([
      [10, 'noteOn', 60],
      [250, 'noteOff', 60],
      [480, 'noteOn', 62],
      [576, 'noteOff', 62],
    ]);
  });

  test('a wait-mode drum take with a note arriving after a later-stamped one: CSV and replay rows pair each note with what it did', () => {
    // Chords {kick 36, hat 42} at 0 and {snare 38, hat 42} at 480; arrival order kick 0 (120), snare 9 (20), hat 5 (40),
    // judged in that order, 10 ms latency. Kick: partial. Snare: 9 ms after the kick (> 8), not in chord 1: wrong. Hat:
    // completes chord 1: advance. Calibrated times 0 − 10, 9 − 10, 5 − 10.
    const expected: ExpectedNote[] = [
      { id: 0, t: 0, key: 36, bar: 1 },
      { id: 1, t: 0, key: 42, bar: 1 },
      { id: 2, t: 480, key: 38, bar: 1 },
      { id: 3, t: 480, key: 42, bar: 1 },
    ];
    const take: FullTake = {
      ...META,
      wait: true,
      partial: true,
      drums: true,
      meters: [[4, 4]],
      data: {
        input: { kind: 'wait', expected, chords: 1 },
        bars: null,
        played: [
          { t: 0, key: 36, velocity: 120 },
          { t: 9, key: 38, velocity: 20 },
          { t: 5, key: 42, velocity: 40 },
        ],
        releases: [],
        latencyMs: 10,
        precisionFloorMs: 0,
      },
    };
    const r = judgeData(take.data, 'normal', true);
    if (!('advanced' in r)) throw new Error('not a wait result');
    expect(takeCsv(r, take)).toBe('played_ms,key,event\n-10,36,partial\n-1,38,wrong\n-5,42,advance\n');
    // The replay table's rows.
    expect(waitNotes(r, 10)).toEqual([
      { t: -10, key: 36, event: 'partial' },
      { t: -1, key: 38, event: 'wrong' },
      { t: -5, key: 42, event: 'advance' },
    ]);
  });

  test('take results as CSV', () => {
    expect(takeCsv(RESULT, TAKE)).toBe('bar,beat,key,expected_ms,played_ms,offset_ms,grade,credit\n1,1,60,0,10,10,on,1\n1,2,62,500,500,0,on,1\n');
  });

  // Two matched notes are too few for a timing word: the verdict is "short".
  test('take results as plain JSON: no envelope', () => {
    const j = JSON.parse(takeJson(RESULT, TAKE, 'scale.mid'));
    expect(j.app).toBeUndefined();
    expect(j).toMatchObject({ piece: 'scale.mid', id: 't1', tempoPct: 100, latencyMs: 20, score: 100, notesPct: 100, pushPullMs: 5, verdict: 'short' });
    expect(j.notes).toEqual([
      { bar: 1, beat: 1, key: 60, expectedMs: 0, playedMs: 10, offsetMs: 10, grade: 'on', credit: 1 },
      { bar: 1, beat: 2, key: 62, expectedMs: 500, playedMs: 500, offsetMs: 0, grade: 'on', credit: 1 },
    ]);
    expect(j.extras).toEqual([]);
  });

  test('.mtprogress: the envelope, read back as written', () => {
    const data = { pieces: [{ key: 'k', name: 'scale.mid', takes: [sum({})] }], takes: [{ piece: 'k', take: TAKE }], settings: [] };
    const text = progressFile(data, '2026-12-13T10:00:00.000Z');
    const v = JSON.parse(text);
    expect([v.app, v.kind, v.schemaVersion, v.created]).toEqual(['miditools', 'practice-progress', 1, '2026-12-13T10:00:00.000Z']);
    const back = parseProgress(text);
    expect(back.pieces).toEqual(data.pieces);
    expect(reviveData(back.takes[0].take.data)).toEqual(TAKE.data);
  });

  test('.mtprogress: other files are refused, each with its reason', () => {
    const ok = JSON.parse(progressFile({ pieces: [], takes: [], settings: [] }));
    const refuse = (v: unknown) => () => parseProgress(typeof v === 'string' ? v : JSON.stringify(v));
    expect(refuse('not json')).toThrow('it is not JSON');
    expect(refuse({ ...ok, app: 'other' })).toThrow('not a Miditools file');
    expect(refuse({ ...ok, kind: 'timing-run' })).toThrow('another kind (timing-run), not practice progress');
    expect(refuse({ ...ok, schemaVersion: 2 })).toThrow('practice schema version 2); this version reads version 1 only.');
    expect(refuse({ ...ok, pieces: [{ key: 'k' }] })).toThrow('damaged');
    expect(refuse({ ...ok, takes: [{ piece: 'k', take: { ...TAKE, mode: 'jazz' } }] })).toThrow('damaged');
  });
});

// ------------------------------------------------------------------ storage

const summaryN = (i: number) => sum({ id: `t${String(i).padStart(2, '0')}`, date: `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`, score: i });
const fullN = (i: number): FullTake => ({ ...TAKE, id: `t${String(i).padStart(2, '0')}`, date: `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z` });

describe('storage', () => {
  beforeEach(() => installFakeIndexedDB());

  test('every summary is kept, the last 20 takes in full', async () => {
    for (let i = 1; i <= 22; i++) await saveTake('k', 'scale.mid', summaryN(i), fullN(i));
    const h = await loadHistory('k');
    expect(h?.takes.map((t) => t.score)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
    const full = await loadFullTakes('k');
    expect(FULL_TAKES_KEPT).toBe(20);
    expect(full.map((t) => t.id)).toEqual(Array.from({ length: 20 }, (_, i) => `t${String(i + 3).padStart(2, '0')}`));
    // The infinities of the judge window come back.
    expect(full[0].data.input).toMatchObject({ from: -Infinity, to: Infinity });
  });

  test('a record of another schema version is refused with a notice and never overwritten', async () => {
    const other = JSON.stringify({ schemaVersion: 2, key: 'k', name: 'x', takes: [] });
    await storePut('practice', 'piece:k', other);
    await expect(loadHistory('k')).rejects.toThrow('practice schema version 2); this version reads version 1 only');
    await expect(saveTake('k', 'x', summaryN(1), fullN(1))).rejects.toBeInstanceOf(ProgressError);
    expect(await storeGet('practice', 'piece:k')).toBe(other);
  });

  test('export everything, clear, import: the history is back; importing again adds nothing', async () => {
    for (let i = 1; i <= 3; i++) await saveTake('k', 'scale.mid', summaryN(i), fullN(i));
    const file = progressFile(await readAll());
    await clearNamespace('practice');
    expect(await loadHistory('k')).toBeNull();
    expect(await mergeAll(parseProgress(file))).toEqual({ pieces: 1, takes: 3 });
    expect((await loadHistory('k'))?.takes.map((t) => t.id)).toEqual(['t01', 't02', 't03']);
    expect((await loadFullTakes('k')).map((t) => t.data)).toEqual([TAKE.data, TAKE.data, TAKE.data]);
    expect(await mergeAll(parseProgress(file))).toEqual({ pieces: 1, takes: 0 });
  });
});
