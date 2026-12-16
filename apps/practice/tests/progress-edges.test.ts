/**
 * Edges of kept takes and their history: loop passes and count-in notes in the MIDI file, the replay's start,
 * unreadable settings, the tap test's refusals, duplicate ids in an imported file, best per tempo by mode, and writes
 * that arrive together. Expected values are worked out by hand from the inputs written here.
 */
import { STORAGE_DB, VirtualClock, createScheduler, readMidiFile, storeGet, storeKeys, storePut } from '@miditools/core';
import { beforeEach, describe, expect, test } from 'vitest';
import { installFakeIndexedDB, type FakeIndexedDB } from '../../../tests/fake-indexeddb';
import { TAP_MIN_TAPS, clickTimes, tapResult } from '../src/calibration/taptest';
import { parseProgress, progressFile, takeBars, takeMidi } from '../src/progress/exports';
import { bestPerTempo } from '../src/progress/line';
import type { FullTake, TakeMeta, TakeSummary } from '../src/progress/record';
import { loadFullTakes, loadHistory, mergeAll, saveSettings, saveTake } from '../src/progress/store';
import { replaySize } from '../src/view/replay';
import { defaultRoles, partNotes, playsDrums, readSong } from '../src/song';
import { Transport, type TakeEnd, type TakeSetup } from '../src/transport';
import { note, smf } from './fixtures.build';

type Ev2 = Parameters<typeof smf>[0][number][number];

const META: TakeMeta = { id: 't1', date: '2026-12-01T10:00:00.000Z', mode: 'notes', wait: false, strictness: 'normal', tempoPct: 60, pass: 1, partial: false };

type Ev = { tick: number; ev: { type: string; noteNumber?: number; microsecondsPerBeat?: number; text?: string; numerator?: number; denominator?: number } };
const track = (f: Uint8Array, i: number) => readMidiFile(f).file.tracks[i].events as unknown as Ev[];
const notes = (f: Uint8Array) => track(f, 1).filter((e) => e.ev.type === 'noteOn' || e.ev.type === 'noteOff').map((e) => [e.tick, e.ev.type, e.ev.noteNumber]);
const tempos = (f: Uint8Array) => track(f, 0).filter((e) => e.ev.type === 'setTempo').map((e) => [e.tick, e.ev.microsecondsPerBeat]);
const markers = (f: Uint8Array) => track(f, 0).filter((e) => e.ev.type === 'marker').map((e) => [e.tick, e.ev.text]);
const meters = (f: Uint8Array) => track(f, 0).filter((e) => e.ev.type === 'timeSignature').map((e) => [e.tick, `${e.ev.numerator}/${e.ev.denominator}`]);

const played = (...xs: [t: number, key: number, off: number][]) => ({
  played: xs.map(([t, key]) => ({ t, key, velocity: 100 })),
  releases: xs.map(([, key, off]) => ({ t: off, key })),
});

describe('a loop pass in the MIDI file keeps its real bars', () => {
  // At 60 % of 125 BPM a quarter lasts 800 ms (480 ticks): a 4/4 bar is 3200 ms.
  test('pass 1 of a two-bar loop from bar 1: 800 ms a quarter, notes on their beats', () => {
    const take: FullTake = {
      ...META,
      drums: false,
      meters: [[4, 4], [4, 4]],
      data: {
        input: { kind: 'part', expected: [], barStarts: [-Infinity, 3200], from: -Infinity, to: 6400, until: null },
        bars: { first: 1, starts: [0, 3200], end: 6400 },
        ...played([0, 60, 400], [800, 62, 1200], [3200, 64, 3600]),
        latencyMs: 0,
        precisionFloorMs: 0,
      },
    };
    const f = takeMidi(take, 'x');
    expect(new Set(tempos(f).map(([, us]) => us))).toEqual(new Set([800000]));
    expect(notes(f)).toEqual([
      [0, 'noteOn', 60],
      [240, 'noteOff', 60],
      [480, 'noteOn', 62],
      [720, 'noteOff', 62],
      [1920, 'noteOn', 64],
      [2160, 'noteOff', 64],
    ]);
  });

  test('pass 3 of a one-bar loop, 6400 ms into the take: the bar starts at tick 0, its tempo from the loop’s end', () => {
    const take: FullTake = {
      ...META,
      pass: 3,
      drums: false,
      meters: [[4, 4]],
      data: {
        input: { kind: 'part', expected: [], barStarts: [-Infinity], from: 6400, to: 9600, until: null },
        bars: { first: 1, starts: [6400], end: 9600 },
        ...played([6400, 60, 6800]),
        latencyMs: 0,
        precisionFloorMs: 0,
      },
    };
    const f = takeMidi(take, 'x');
    expect(tempos(f)).toEqual([[0, 800000]]);
    expect(notes(f)).toEqual([
      [0, 'noteOn', 60],
      [240, 'noteOff', 60],
    ]);
  });

  test('a loop of bars 2–3 in 3/4: the file starts at bar 2, says so, and is in 3/4', () => {
    const take: FullTake = {
      ...META,
      drums: false,
      meters: [[4, 4], [3, 4], [3, 4]],
      data: {
        input: { kind: 'part', expected: [], barStarts: [-Infinity, -Infinity, 2400], from: -Infinity, to: 4800, until: null },
        bars: { first: 2, starts: [0, 2400], end: 4800 },
        ...played([0, 60, 400], [2400, 62, 2800]),
        latencyMs: 0,
        precisionFloorMs: 0,
      },
    };
    expect(takeBars(take, 2800).map((b) => [b.bar, b.tick, b.ms])).toEqual([
      [2, 0, 0],
      [3, 1440, 2400],
      [4, 2880, 4800],
    ]);
    const f = takeMidi(take, 'x');
    expect(markers(f)).toEqual([[0, 'Bar 2']]);
    expect(meters(f)).toEqual([[0, '3/4']]);
    expect(notes(f).filter((n) => n[1] === 'noteOn')).toEqual([
      [0, 'noteOn', 60],
      [1440, 'noteOn', 62],
    ]);
  });
});

describe('notes before the first bar', () => {
  // 120 BPM in 4/4: 500 ms a quarter, a bar 2000 ms (1920 ticks).
  test('a note in the count-in keeps its timing in a lead-in bar; bar 1 starts after it', () => {
    const take: FullTake = {
      ...META,
      pass: null,
      tempoPct: 100,
      drums: false,
      meters: [[4, 4], [4, 4]],
      data: {
        input: { kind: 'part', expected: [], barStarts: [0, 2000], from: -Infinity, to: Infinity, until: null },
        bars: { first: 1, starts: [0, 2000], end: null },
        ...played([-300, 60, -200], [0, 62, 400]),
        latencyMs: 0,
        precisionFloorMs: 0,
      },
    };
    const f = takeMidi(take, 'x');
    // −300 ms is 288 ticks before bar 1 (at 1920); −200 is 192 before; 400 ms is 384 after.
    expect(notes(f)).toEqual([
      [1632, 'noteOn', 60],
      [1728, 'noteOff', 60],
      [1920, 'noteOn', 62],
      [2304, 'noteOff', 62],
    ]);
    expect(markers(f)).toEqual([[1920, 'Bar 1']]);
  });

  test('no note-off ever comes before its note-on', () => {
    const take: FullTake = {
      ...META,
      pass: null,
      tempoPct: 100,
      drums: false,
      meters: [[4, 4]],
      data: { input: { kind: 'grid', subdivision: '16th', bpm: 120 }, bars: null, ...played([-5, 60, -5], [10, 62, 10]), latencyMs: 0, precisionFloorMs: 0 },
    };
    const ns = notes(takeMidi(take, 'x'));
    for (const key of [60, 62]) {
      const on = ns.find((n) => n[1] === 'noteOn' && n[2] === key)![0] as number;
      const off = ns.find((n) => n[1] === 'noteOff' && n[2] === key)![0] as number;
      expect(off).toBeGreaterThan(on);
    }
  });
});

test('the replay starts at the take’s first note, not at 0', () => {
  // A note 5000–5100 ms into the take: the canvas starts 100 ms before it and ends 120 ms (an expected note's width)
  // after its start or at its end, whichever is later: 4900…5220 ms is 320 ms, 48 px, plus the 64 px labels and 24 px.
  // Height: the 18 px bar ruler, one 14 px row (rows fit a 12 px label) and 4 px.
  const s = replaySize({ notes: [], extras: [], played: [{ key: 60, velocity: 100, t: 5000, end: 5100 }], bars: [{ bar: 1, tick: 0, ms: 0, count: 4, unit: 4 }], nameOf: String });
  expect(s.t0).toBe(4900);
  expect(s.width).toBe(136);
  expect(s.height).toBe(36);
});

describe('the tap test refuses what it can’t trust', () => {
  const c = clickTimes(0);
  test(`at least ${8} of 16 clicks need a tap`, () => {
    expect(TAP_MIN_TAPS).toBe(8);
    // One stray tap 400 ms after click 6: not a latency.
    const one = tapResult(c, [c[5] + 400]);
    expect(one.latencyMs).toBeNull();
    expect(one.tapped).toBe(1);
    expect(one.refused).toBe('Only 1 of 16 clicks got a tap; at least 8 are needed. Nothing was saved: tap along again.');
    expect(tapResult(c, c.slice(0, 7).map((t) => t + 20)).latencyMs).toBeNull();
    expect(tapResult(c, c.slice(0, 8).map((t) => t + 20))).toMatchObject({ latencyMs: 20, tapped: 8, refused: null });
  });

  test('a median before the clicks is refused', () => {
    const r = tapResult(c, c.map((t) => t - 100));
    expect(r.latencyMs).toBeNull();
    expect(r.refused).toBe('Your taps came 100 ms before the clicks: more likely taps on the wrong click than a delay. Nothing was saved: tap on each click as you hear it.');
  });
});

describe('storage edges', () => {
  let fake: FakeIndexedDB;
  beforeEach(() => {
    fake = installFakeIndexedDB();
  });
  const date = (i: number) => `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`;
  const sum = (id: string, d: string, over: Partial<TakeSummary> = {}): TakeSummary => ({
    ...META, id, date: d, pass: null, score: 50, notesPct: 100, pushPullMs: 0, spreadMs: 0, verdict: null, bars: [], groupBy: 'track', groups: [], ...over,
  });
  // notes: how many played notes the take holds, to make its record large (each note adds about 55 characters).
  const full = (id: string, d: string, notes = 0): FullTake => ({
    ...META, id, date: d, pass: null, drums: false, meters: [],
    data: { input: { kind: 'grid', subdivision: '16th', bpm: 120 }, bars: null, ...played(...Array.from({ length: notes }, (_, i): [number, number, number] => [i * 100, 60, i * 100 + 50])), latencyMs: 0, precisionFloorMs: 0 },
  });

  test('takes saved together all land in the piece’s history', async () => {
    await Promise.all(Array.from({ length: 6 }, (_, i) => saveTake('k', 'n', sum(`a${i}`, date(i)), full(`a${i}`, date(i)))));
    expect((await loadHistory('k'))!.takes.map((t) => t.id).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5']);
    expect(await loadFullTakes('k')).toHaveLength(6);
  });

  test('settings of another version are refused and never overwritten', async () => {
    const other = JSON.stringify({ schemaVersion: 2, file: 'h', roles: {}, view: 'falling', strictness: 'normal' });
    await storePut('practice', 'settings:h', other);
    await expect(saveSettings({ file: 'h', roles: { '0:0': 'play' }, view: 'falling', strictness: 'strict' })).rejects.toThrow('practice schema version 2');
    expect(await storeGet('practice', 'settings:h')).toBe(other);
  });

  test('a take twice in one imported file is added once', async () => {
    const takes = Array.from({ length: 3 }, (_, i) => sum(`b${i}`, date(i)));
    const data = { pieces: [{ key: 'k', name: 'n', takes: [...takes, takes[0]] }], takes: takes.map((t) => ({ piece: 'k', take: full(t.id, t.date) })), settings: [] };
    expect(await mergeAll(parseProgress(progressFile(data)))).toEqual({ pieces: 1, takes: 3 });
    expect((await loadHistory('k'))!.takes.map((t) => t.id)).toEqual(['b0', 'b1', 'b2']);
  });

  /** Characters of every string the store holds now: what the fake's quota counts. */
  const stored = () => [...fake.databases.get(STORAGE_DB)!.stores.get('records')!.values()].reduce((n, r) => n + (typeof r.value === 'string' ? r.value.length : 0), 0);
  const ids = async (key: string) => ((await loadHistory(key))?.takes ?? []).map((t) => t.id);
  const fullIds = async (key: string) => (await loadFullTakes(key)).map((t) => t.id);
  const a = (n: number) => Array.from({ length: n }, (_, i) => `a${String(i).padStart(2, '0')}`);
  // 20 takes a00…a19 a minute apart: the piece keeps all 20 in full (FULL_TAKES_KEPT).
  const twenty = async () => {
    for (let i = 0; i < 20; i++) await saveTake('k', 'n', sum(a(20)[i]!, date(i)), full(a(20)[i]!, date(i)));
  };

  test('a save that fails stores neither the summary nor the full take, and drops no old full take', async () => {
    await twenty();
    // 1000 more characters than now: room for the new full take (about 340 characters), not for the history, which
    // grows by the summary and by 5000 characters of name. The whole save, written together, can't fit.
    fake.quota = stored() + 1000;
    await expect(saveTake('k', 'x'.repeat(5000), sum('a20', date(20)), full('a20', date(20)))).rejects.toThrow(/QuotaExceededError/);
    fake.quota = null;
    expect(await ids('k')).toEqual(a(20));
    expect((await loadHistory('k'))!.name).toBe('n');
    expect(await fullIds('k')).toEqual(a(20));
  });

  test('a save stores the summary and the full take and drops the oldest full take in the same write', async () => {
    await twenty();
    // The summary adds about 250 characters, the new full take about 340, and dropping a00 frees about 340: 500 more
    // characters than now fit only when a00 goes in the same write as the new take lands.
    fake.quota = stored() + 500;
    const h = await saveTake('k', 'n', sum('a20', date(20)), full('a20', date(20)));
    fake.quota = null;
    expect(h.takes.map((t) => t.id)).toEqual(a(21));
    expect(await ids('k')).toEqual(a(21));
    expect(await fullIds('k')).toEqual(a(21).slice(1));
  });

  test('an import that fails adds nothing: no history without its full takes', async () => {
    await saveTake('k', 'n', sum('a00', date(0)), full('a00', date(0)));
    const keys = await storeKeys('practice');
    // The imported piece's history is about 300 characters, its full take (100 notes) about 5800: 1000 more than now
    // fit the history alone.
    fake.quota = stored() + 1000;
    const data = { pieces: [{ key: 'm', name: 'm', takes: [sum('b0', date(0))] }], takes: [{ piece: 'm', take: full('b0', date(0), 100) }], settings: [] };
    await expect(mergeAll(data)).rejects.toThrow(/QuotaExceededError/);
    fake.quota = null;
    expect(await storeKeys('practice')).toEqual(keys);
    expect(await loadHistory('m')).toBeNull();
    expect(await fullIds('m')).toEqual([]);
  });

  test('an import past FULL_TAKES_KEPT keeps the last 20 full takes of the piece, dropping old and imported ones alike', async () => {
    await twenty();
    // Imported: b at 09:59 (before every take here) and c at 10:30 (after). Of the 22, the oldest two go: b and a00.
    const b = sum('b', '2026-12-01T09:59:00.000Z');
    const c = sum('c', date(30));
    const data = { pieces: [{ key: 'k', name: 'n', takes: [b, c] }], takes: [b, c].map((t) => ({ piece: 'k', take: full(t.id, t.date) })), settings: [] };
    expect(await mergeAll(data)).toEqual({ pieces: 1, takes: 2 });
    expect(await ids('k')).toEqual(['b', ...a(20), 'c']);
    expect(await fullIds('k')).toEqual([...a(20).slice(1), 'c']);
  });

  test('a take older than every kept full take is added to the history (in save order) but not kept in full', async () => {
    await twenty();
    const old = sum('old', '2026-12-01T09:59:00.000Z');
    const h = await saveTake('k', 'n', old, full('old', old.date));
    expect(h.takes.map((t) => t.id)).toEqual([...a(20), 'old']);
    expect(await ids('k')).toEqual([...a(20), 'old']);
    expect(await fullIds('k')).toEqual(a(20));
  });

  test.todo('two tabs saving a take of the same piece at the same moment: each reads the history, then writes it whole in its own transaction, so the later write drops the other tab’s summary, and both drop the same oldest full take, so the piece keeps 21 full takes, one without a summary, until its next save; storeWrite makes one save all-or-nothing but offers no read-then-write in one transaction. The fake IndexedDB commits a snapshot taken at the transaction’s start, so a test needs a fake that merges concurrent writes');
});

test('best take per tempo keeps the modes apart, as the line does', () => {
  const s = (id: string, mode: TakeMeta['mode'], score: number): TakeSummary => ({
    ...META, id, mode, tempoPct: 100, pass: null, score, notesPct: 100, pushPullMs: 0, spreadMs: 0, verdict: null, bars: [], groupBy: 'track', groups: [],
  });
  expect(bestPerTempo([s('a', 'notes', 70), s('b', 'timing', 90), s('c', 'notes', 80)]).map((b) => [b.mode, b.best.id, b.takes])).toEqual([
    ['notes', 'c', 2],
    ['timing', 'b', 1],
  ]);
});

test('a plain take of a one-bar file at 100 BPM keeps its tempo in the MIDI file', () => {
  // 100 BPM = 600,000 µs a quarter, 4/4: the one bar runs 0–2400 ms. Notes on beats 1 and 2 (ticks 0 and 480).
  const tempo100: Ev2 = [0, { meta: true, type: 'setTempo', microsecondsPerBeat: 600000 }];
  const fourFour: Ev2 = [0, { meta: true, type: 'timeSignature', numerator: 4, denominator: 4, metronome: 24, thirtyseconds: 8 }];
  const song = readSong(smf([[tempo100, fourFour], [...note(0, 240, 36), ...note(480, 240, 38)]]), 'one.mid');
  const clock = new VirtualClock(10_000);
  const transport = new Transport(createScheduler(clock), clock);
  const ends: TakeEnd[] = [];
  transport.onEnd = (e) => ends.push(e);
  const roles = defaultRoles(song.rows);
  const expected = partNotes(song, roles);
  const setup: TakeSetup = {
    song, roles, expected, drums: playsDrums(song.rows, roles), grid: null, strictness: 'normal', countInBars: 0, metronome: false, tempoPct: 100, loop: null, wait: false,
    latencyMs: 0, precisionFloorMs: 0, input: null, sound: null, clockOutput: null, player: null,
  };
  transport.start(setup, expected.map((e) => ({ id: e.id, t: e.t, end: e.t + 100, key: Number(e.key), track: 0 })));
  clock.advance(20_000);
  const end = ends[0];
  if (end?.kind !== 'judged') throw new Error(`expected a judged take, got ${end?.kind}`);
  expect(end.data.bars).toEqual({ first: 1, starts: [0], end: 2400 });
  const f = takeMidi({ ...META, tempoPct: 100, pass: null, drums: true, meters: [[4, 4]], data: { ...end.data, ...played([0, 36, 200], [600, 38, 800]) } }, 'one');
  expect(tempos(f)).toEqual([[0, 600000]]);
  expect(notes(f).filter((n) => n[1] === 'noteOn').map((n) => n[0])).toEqual([0, 480]);
});
