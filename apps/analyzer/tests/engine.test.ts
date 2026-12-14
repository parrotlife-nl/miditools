/** Engine behaviour that the fixture cases don't pin down: hysteresis, clock verdicts, ports, windows, speed. */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { AnalysisEngine, analyzeEvents, fileToInputs, type EngineInput } from '../src/engine';
import { ROOT, stream, streamFile } from './helpers';
import { denseSession, endMs } from './dense-session';
import { chordSymbol, keyGuess, keySig, MODE_STEPS, numeral } from '../src/engine/theory';
import { parseNumeral, TEMPLATES, vocabulary } from '@miditools/core';

const fixture = (name: string) => new Uint8Array(readFileSync(`${ROOT}/tests/fixtures/midas/${name}.mid`));

/** Deterministic noise in [-1, 1). */
function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

function clockStream(port: string, bpm: number, pulses: number, jitterMs = 0, t0 = 0, seed = 1): EngineInput[] {
  const rnd = noise(seed);
  const ms = 60000 / (bpm * 24);
  const out: EngineInput[] = [{ port, t: t0, bytes: [0xfa] }];
  for (let i = 0; i < pulses; i++) out.push({ port, t: t0 + i * ms + jitterMs * rnd(), bytes: [0xf8] });
  return out;
}

const merge = (...lists: EngineInput[][]) => lists.flat().sort((a, b) => a.t - b.t);

/** Chords as held notes, one chord per bar at 120 BPM (2000 ms bars), on port 'kb' channel 1. */
function chordBars(chords: number[][], t0 = 0, port = 'kb'): EngineInput[] {
  const out: EngineInput[] = [];
  chords.forEach((c, i) => {
    for (const p of c) {
      out.push({ port, t: t0 + i * 2000, bytes: [0x90, p, 80] });
      out.push({ port, t: t0 + i * 2000 + 1990, bytes: [0x80, p, 0] });
    }
  });
  return out;
}

describe('hysteresis', () => {
  const C = [36, 48, 52, 55]; // C with C in the bass
  const F = [41, 48, 53, 57];
  const G = [43, 47, 50, 55];
  const Ab = [44, 48, 51, 56];
  const Db = [37, 49, 53, 56];
  const Eb = [39, 46, 51, 55];

  test('a constant input never flickers: one key, one chord', () => {
    const notes = chordBars(Array(16).fill(C));
    const run = stream(merge(clockStream('kb', 120, 16 * 96 + 1), notes), { window: 'all' });
    const keys = new Set<string>();
    const chords = new Set<string>();
    const engine = new AnalysisEngine({ window: '4' });
    let i = 0;
    for (let t = 0; t <= 32000; t += 100) {
      const chunk: EngineInput[] = [];
      while (i < run.events.length && run.events[i].t <= t) chunk.push(run.events[i++]);
      engine.push(chunk);
      const s = engine.snapshot(t);
      if (s.key.best) keys.add(s.key.best.name);
      if (s.chords.now) chords.add(s.chords.now.symbol);
    }
    expect([...keys]).toEqual(['C major']);
    expect([...chords]).toEqual(['C']);
    expect(run.final.chords.recent.length).toBe(1);
  });

  test('a new key takes over only after winning for 2 bars, and only once', () => {
    const prog = [...Array(2).fill([C, F, G, C]).flat(), ...Array(2).fill([Ab, Db, Eb, Ab]).flat()];
    const events = merge(clockStream('kb', 120, 16 * 96 + 1), chordBars(prog));
    const engine = new AnalysisEngine({ window: '4' });
    const changes: { t: number; name: string }[] = [];
    let i = 0;
    for (let t = 0; t <= 32000; t += 100) {
      const chunk: EngineInput[] = [];
      while (i < events.length && events[i].t <= t) chunk.push(events[i++]);
      engine.push(chunk);
      const name = engine.snapshot(t).key.best?.name;
      if (name && name !== changes[changes.length - 1]?.name) changes.push({ t, name });
    }
    expect(changes.map((c) => c.name)).toEqual(['C major', 'A♭ major']);
    // A♭ starts in bar 9 (16 s); it must win at the ends of two bars before the readout moves: not before bar 11.
    expect(changes[1].t).toBeGreaterThanOrEqual(20000);
  });
});

describe('clock stability', () => {
  test('a steady clock is tight; jitter moves the verdict; under 240 pulses it is short', () => {
    const steady = analyzeEvents(clockStream('seq', 120, 480, 0.2), { nominalBpm: 120 }).clock;
    expect(steady.jitter?.verdict).toBe('tight');
    expect(steady.tempoAccuracy?.verdict).toBe('tight');
    expect(steady.stability?.verdict).toBe('tight');
    expect(steady.jitterMs!).toBeLessThan(0.25);
    expect(steady.intervalSpread!.p99).toBeGreaterThan(0);

    const jittery = analyzeEvents(clockStream('seq', 120, 480, 2)).clock;
    expect(jittery.jitter?.verdict).toBe('acceptable');
    expect(jittery.stability?.verdict).toBe('acceptable');

    const bad = analyzeEvents(clockStream('seq', 120, 480, 5)).clock;
    expect(bad.jitter?.verdict).toBe('loose');

    const short = analyzeEvents(clockStream('seq', 120, 200, 0.2), { nominalBpm: 120 }).clock;
    expect(short.jitter?.verdict).toBe('short');
    expect(short.tempoAccuracy?.verdict).toBe('short');
  });

  test('tempo accuracy only against the device tempo, never a guess', () => {
    // A steady clock at 120.3 BPM: without the device tempo there is no accuracy verdict, stability is jitter alone.
    const steady = analyzeEvents(clockStream('seq', 120.3, 960)).clock;
    expect(steady.tempoPpm).toBeNull();
    expect(steady.tempoAccuracy).toBeNull();
    expect(steady.stability?.verdict).toBe(steady.jitter?.verdict);
    // 120.06 BPM against a device set to 120: 500 ppm fast.
    const c = analyzeEvents(clockStream('seq', 120.06, 960), { nominalBpm: 120 }).clock;
    expect(c.tempoPpm!).toBeCloseTo(-500, -1);
    expect(c.tempoAccuracy?.verdict).toBe('acceptable');
    expect(c.stability?.verdict).toBe('acceptable');
    expect(analyzeEvents(clockStream('seq', 99.5, 960), { nominalBpm: 99.5 }).clock.tempoAccuracy?.verdict).toBe('tight');
  });
});

describe('several ports', () => {
  test('two clock sources: the first one counts until another is chosen', () => {
    const events = merge(clockStream('a', 120, 960), clockStream('b', 90, 720, 0, 5), chordBars(Array(8).fill([48, 52, 55]), 0, 'a'));
    const engine = new AnalysisEngine({ window: 'all' });
    engine.push(events);
    const end = events[events.length - 1].t;
    const s = engine.snapshot(end);
    expect(s.clock.ports).toEqual(['a', 'b']);
    expect(s.clock.port).toBe('a');
    expect(s.tempo.bpm!).toBeCloseTo(120, 3);
    // 20 s at 120 BPM: 40 beats, the end of bar 10.
    expect(s.position?.bar).toBe(10);
    engine.setOptions({ clockPort: 'b' });
    const t = engine.snapshot(end);
    expect(t.clock.port).toBe('b');
    expect(t.tempo.bpm!).toBeCloseTo(90, 3);
    // 20 s at 90 BPM: 30 beats, bar 8.
    expect(t.position?.bar).toBe(8);
    expect(t.voices.map((v) => v.voice)).toEqual(['a:1']);
  });
});

describe('windows', () => {
  test('switching the window changes the bars and the figures over them', () => {
    const events = fileToInputs(fixture('a14-swing-sections'), { clock: true, port: 'file' });
    const engine = new AnalysisEngine({ window: '4' });
    engine.push(events);
    const end = events[events.length - 1].t - 1;
    const hats = (w: '4' | '16' | 'all') => {
      engine.setOptions({ window: w });
      const s = engine.snapshot(end);
      return { bars: s.windowBars, swing: s.timing.drumNotes!.find((r) => r.name === 'hihat_closed')!.swingPct! };
    };
    const four = hats('4');
    expect(four.bars).toEqual({ from: 21, to: 24 });
    expect(four.swing).toBeCloseTo(66, 0);
    const sixteen = hats('16');
    expect(sixteen.bars).toEqual({ from: 9, to: 24 });
    expect(sixteen.swing).toBeCloseTo(62, 0);
    const all = hats('all');
    expect(all.bars).toEqual({ from: 1, to: 24 });
    expect(all.swing).toBeCloseTo(59.3, 0);
  });

  test('without a grid, windows are in seconds and timing waits for a tempo', () => {
    const s = analyzeEvents([{ port: 'p', t: 0, bytes: [0x90, 60, 90] }, { port: 'p', t: 500, bytes: [0x80, 60, 0] }]);
    expect(s.grid).toBeNull();
    expect(s.windowBars).toBeNull();
    expect(s.timing.voices).toEqual([]);
    expect(s.notes.histogram[0]).toBeCloseTo(0.5, 6);
  });
});

describe('file streaming', () => {
  test('Start first, clock from the tempo map, ports from the port meta event, Stop last', () => {
    const ev = fileToInputs(fixture('a24-two-ports'), { clock: true, startMs: 1000 });
    expect(ev[0]).toEqual({ port: 'file', t: 1000, bytes: [0xfa] });
    expect(ev[ev.length - 1].bytes).toEqual([0xfc]);
    const pulses = ev.filter((e) => e.bytes[0] === 0xf8);
    expect(pulses.length).toBe(8 * 96 + 1);
    expect(pulses[96].t - pulses[0].t).toBeCloseTo((4 * 60000) / 128, 6);
    expect([...new Set(ev.filter((e) => (e.bytes[0] & 0xf0) === 0x90).map((e) => e.port))].sort()).toEqual(['port0', 'port1']);
    expect(fileToInputs(fixture('a24-two-ports'), { clock: false }).some((e) => e.bytes[0] === 0xf8)).toBe(false);
  });

  test('a tempo ramp in the file is followed by the clock', () => {
    const ev = fileToInputs(fixture('a02-tempo-ramp'), { clock: true });
    const pulses = ev.filter((e) => e.bytes[0] === 0xf8).map((e) => e.t);
    const bpmAt = (i: number) => 60000 / ((pulses[i + 24] - pulses[i]) * 1);
    expect(bpmAt(0)).toBeCloseTo(120, 0);
    expect(bpmAt(pulses.length - 25)).toBeCloseTo(128, 0);
  });

  test('the instant path gives the live results', () => {
    const bytes = fixture('a05-c-major');
    const live = streamFile(bytes, true, { window: 'all' }).final;
    const instant = analyzeEvents(fileToInputs(bytes, { clock: true, port: 'file' }));
    expect(instant.key).toEqual(live.key);
    expect(instant.chords.recent).toEqual(live.chords.recent);
    expect(instant.timing).toEqual(live.timing);
    expect(instant.repeats).toEqual(live.repeats);
  });

  test('a voice left out of harmony leaves key and chords', () => {
    const ev = fileToInputs(fixture('a05-c-major'), { clock: true, port: 'file' });
    const s = analyzeEvents(ev, { harmonyOff: ['file:1'] });
    expect(s.chords.recent).toEqual([]);
    expect(Object.keys(s.notes.perVoice).sort()).toEqual(['file:1', 'file:3']);
  });
});

describe('speed', () => {
  // Snapshots stay cheap over a long session because the figures over the whole session are recomputed once per
  // bar, not on every snapshot. What a snapshot still does every time is one pass over histories that grow by one
  // point per beat or per bar. Both are counted here instead of timed, so a busy machine can't fail it. The rule is
  // per bar, so 5 minutes show it as well as 60 and keep the test short under load; the 60-minute wall-clock figure
  // is the opt-in test in speed.bench.test.ts (BENCH=1).
  test('a dense session: the whole-session figures are recomputed at most once per bar', () => {
    const BARS = 150;
    const END_MS = endMs(BARS);
    const events = denseSession(BARS);
    const engine = new AnalysisEngine({ window: 'all' });
    const inner = engine as unknown as { notesSection: (...a: unknown[]) => void; clockCache: unknown; tempoHistory: unknown[]; jitterHistory: unknown[] };
    const notesSection = inner.notesSection.bind(engine);
    let sections = 0;
    inner.notesSection = (...a) => {
      sections++;
      notesSection(...a);
    };
    let i = 0;
    let snapshots = 0;
    let clockFigures = 0;
    // Live: input in 100 ms chunks and a snapshot after each, as the worker does; counted over the last 2 minutes.
    const counted = END_MS - 120000;
    for (let t = 0; t <= END_MS; t += 100) {
      const chunk: EngineInput[] = [];
      while (i < events.length && events[i].t <= t) chunk.push(events[i++]);
      engine.push(chunk);
      if (t < counted && t % 10000 !== 0) continue;
      if (t === counted) sections = 0;
      const before = inner.clockCache;
      engine.snapshot(t);
      if (t >= counted) {
        snapshots++;
        if (inner.clockCache !== before) clockFigures++;
      }
    }
    // 2 minutes at 120 BPM in 4/4 are 60 bars: one recompute per bar, plus one for the bar already begun.
    expect(snapshots).toBe(1201);
    expect(sections).toBeLessThanOrEqual(61);
    expect(clockFigures).toBeLessThanOrEqual(61);
    // Not zero: a renamed private field or method would otherwise leave the counts at 0 and pass.
    expect(sections).toBeGreaterThan(0);
    expect(clockFigures).toBeGreaterThan(0);
    // The histories every snapshot filters: one tempo point per beat (600 beats) and one jitter point per bar.
    expect(inner.tempoHistory.length).toBeGreaterThan(0);
    expect(inner.tempoHistory.length).toBeLessThanOrEqual(601);
    expect(inner.jitterHistory.length).toBeGreaterThan(0);
    expect(inner.jitterHistory.length).toBeLessThanOrEqual(151);
    const last = engine.snapshot(END_MS);
    // Per bar: 16 hats, 4 kicks, 2 snares, 8 bass notes and a 3-note chord.
    expect(last.activity.totals.notes).toBe(BARS * 33);
    expect(last.tempo.bpm!).toBeCloseTo(120, 3);
  });
});

describe('roman numerals', () => {
  test('raised degrees in minor-based keys and the leading tone', () => {
    const A = 9;
    const D = 2;
    expect(numeral(8, 'dim', null, { tonicPc: A, mode: 'harmonic_minor' })).toBe('viio');
    expect(numeral(8, 'dim7', null, { tonicPc: A, mode: 'harmonic_minor' })).toBe('viio7');
    expect(numeral(4, '7', null, { tonicPc: A, mode: 'harmonic_minor' })).toBe('V7');
    expect(numeral(11, 'dim', null, { tonicPc: D, mode: 'dorian' })).toBe('vio');
    expect(numeral(8, 'maj', null, { tonicPc: A, mode: 'minor' })).toBe('#VII');
    expect(numeral(5, 'maj', null, { tonicPc: 4, mode: 'phrygian' })).toBe('bII');
    expect(numeral(5, 'maj', null, { tonicPc: 7, mode: 'mixolydian' })).toBe('bVII');
    expect(numeral(11, 'dim', null, { tonicPc: 0, mode: 'major' })).toBe('viio');
  });
});

describe('velocity per bar', () => {
  test('each bar of the window gives its mean velocity per voice, bars without notes left out', () => {
    // 4 notes a bar at 120 BPM on port 'kb': bars 1–3 at 40, 70, 100; bar 4 silent; bar 5 alternating 50/90.
    const vel = [[40], [70], [100], [], [50, 90]];
    const notes: EngineInput[] = [];
    vel.forEach((vs, bar) => {
      if (!vs.length) return;
      for (let beat = 0; beat < 4; beat++) {
        const t = bar * 2000 + beat * 500;
        notes.push({ port: 'kb', t, bytes: [0x90, 48, vs[beat % vs.length]] }, { port: 'kb', t: t + 250, bytes: [0x80, 48, 0] });
      }
    });
    const run = stream(merge(clockStream('kb', 120, 5 * 96 + 1), notes), { window: 'all' });
    const ch = run.final.channels.find((c) => c.voice === 'kb:1')!;
    expect(ch.velocity.perBar).toEqual([
      { bar: 1, mean: 40 },
      { bar: 2, mean: 70 },
      { bar: 3, mean: 100 },
      { bar: 5, mean: 70 },
    ]);
    // A 4-bar window keeps only its own bars.
    const four = stream(merge(clockStream('kb', 120, 5 * 96 + 1), notes), { window: '4' }).final;
    const from = four.windowBars!.from;
    expect(from).toBeGreaterThan(1);
    expect(four.channels.find((c) => c.voice === 'kb:1')!.velocity.perBar.map((p) => p.bar)).toEqual([1, 2, 3, 5].filter((b) => b >= from));
  });
});

describe('names come from the shared vocabulary', () => {
  test('chord suffixes, numeral suffixes and mode names', () => {
    const vocab = vocabulary();
    expect(chordSymbol(9, 'm7', null, { tonicPc: 9, mode: 'minor' })).toBe('A' + vocab.chords.m7.ascii);
    expect(chordSymbol(11, 'm7b5', null, { tonicPc: 0, mode: 'major' })).toBe('Bm7b5');
    // Every chord kind the engine detects is written as the vocabulary says.
    // ... and reads back in the vocabulary's own numeral convention.
    for (const { kind } of TEMPLATES) expect(parseNumeral(numeral(7, kind, null, { tonicPc: 0, mode: 'major' })), kind).not.toBeNull();
    expect(numeral(11, 'm7b5', null, { tonicPc: 0, mode: 'major' })).toBe('vii7b5');
    expect(numeral(7, '7', null, { tonicPc: 0, mode: 'major' })).toBe('V7');
    expect(numeral(9, 'm7', null, { tonicPc: 0, mode: 'major' })).toBe('vi7');
    expect(keyGuess({ tonicPc: 2, mode: 'dorian' }, 1, 'minor').name).toBe(`D ${vocab.modes.dorian.name}`);
    // Each mode's key signature is its parent major's: D dorian, E phrygian, F lydian, G mixolydian, B locrian → none.
    for (const [pc, mode] of [[0, 'major'], [2, 'dorian'], [4, 'phrygian'], [5, 'lydian'], [7, 'mixolydian'], [9, 'minor'], [11, 'locrian'], [9, 'harmonic_minor']] as const)
      expect(keySig({ tonicPc: pc, mode }).fifths, mode).toBe(0);
    expect(keySig({ tonicPc: 9, mode: 'dorian' }).fifths).toBe(1); // A dorian: parent G major
  });

  test('mode steps', () => {
    expect(MODE_STEPS).toEqual({
      major: [0, 2, 4, 5, 7, 9, 11],
      minor: [0, 2, 3, 5, 7, 8, 10],
      aeolian: [0, 2, 3, 5, 7, 8, 10],
      dorian: [0, 2, 3, 5, 7, 9, 10],
      phrygian: [0, 1, 3, 5, 7, 8, 10],
      lydian: [0, 2, 4, 6, 7, 9, 11],
      mixolydian: [0, 2, 4, 5, 7, 9, 10],
      locrian: [0, 1, 3, 5, 6, 8, 10],
      harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
    });
  });
});
