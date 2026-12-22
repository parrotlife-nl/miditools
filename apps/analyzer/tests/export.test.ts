// @vitest-environment jsdom
/** Export (proposal §12): MIDI file, midicsv event log, bars as CSV/JSON and markers. */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { readMidiCsv, readMidiFile, writeMidiCsv, writeMidiFile, type MidiFileModel } from '@miditools/core';
import { analyzeEvents, fileToInputs, type EngineInput, type Snapshot } from '../src/engine';
import { barFigures, barsCsv, barsExport, barsJson } from '../src/export/bars';
import { exportName, markersExport, markersJson } from '../src/export/files';
import { PPQ, sessionModel, timeline, type SessionMidiOptions, type SessionTiming } from '../src/export/midi';
import { exportMenu } from '@miditools/ui';
import { Exports, markerTime, type ExportSource } from '../src/ui/export';
import { Markers } from '../src/ui/markers';

const fixture = (name: string) => new Uint8Array(readFileSync(`${process.cwd()}/tests/fixtures/midas/${name}.mid`));
const session = (name: string) => fileToInputs(fixture(name), { clock: true, port: 'file', startMs: 1234.567 });
const timingOf = (s: Snapshot): SessionTiming => ({ grid: s.grid, meter: s.meter, bpm: s.tempo.bpm });
const sessionMidi = (events: EngineInput[], opts: SessionMidiOptions) => writeMidiFile(sessionModel(events, opts));
/** What a file can hold: channel messages and SysEx (not clock, transport or other real-time). */
const kept = (e: EngineInput) => e.bytes[0] < 0xf0 || e.bytes[0] === 0xf0;

/** Every channel event of the file back on the ms timeline, per track, with the conversion the file states. */
function times(file: MidiFileModel, t0: number) {
  const ppq = (file.division as { ppq: number }).ppq;
  const tempo = file.tracks[0].events.find((e) => e.ev.type === 'setTempo')!.ev as { microsecondsPerBeat: number };
  const ms = (tick: number) => t0 + (tick * tempo.microsecondsPerBeat) / ppq / 1000;
  return file.tracks.slice(1).map((tr) => tr.events.filter((e) => 'channel' in e.ev).map((e) => ({ t: ms(e.tick), ev: e.ev })));
}

describe('session as a MIDI file', () => {
  test('two ports round trip through core’s reader: same messages, each within half a tick', () => {
    const events = session('a24-two-ports');
    const snap = analyzeEvents(events);
    const timing = timingOf(snap);
    const bytes = sessionMidi(events, { title: 'Two ports', timing, portName: (p: string) => p.toUpperCase() });
    const { file, skipped } = readMidiFile(bytes);
    expect(skipped).toEqual([]);
    expect(file.format).toBe(1);
    expect(file.division).toEqual({ ppq: PPQ });
    const { t0, usPerQuarter } = timeline(events, timing);
    const halfTick = usPerQuarter / PPQ / 1000 / 2;
    const ports = [...new Set(events.filter(kept).map((e) => e.port))];
    expect(ports.length).toBe(2);
    expect(file.tracks).toHaveLength(1 + ports.length);
    const back = times(file, t0);
    ports.forEach((port, i) => {
      const want = events.filter((e) => e.port === port && kept(e));
      expect(back[i]).toHaveLength(want.length);
      want.forEach((e, k) => {
        expect(Math.abs(back[i][k].t - e.t)).toBeLessThanOrEqual(halfTick + 1e-9);
        expect((back[i][k].ev as { channel: number }).channel).toBe(e.bytes[0] & 15);
      });
    });
    // Reopened in the Analyzer, each track's port prefix gives its own voices again.
    const again = analyzeEvents(fileToInputs(bytes, { clock: true, port: 'file' }));
    expect(again.voices.map((v) => v.channel).sort()).toEqual(snap.voices.map((v) => v.channel).sort());
    expect(new Set(again.voices.map((v) => v.port)).size).toBe(ports.length);
  });

  test('tick 0 sits on a bar line at or before the first message; sub-ms times survive', () => {
    const grid = { originMs: 1000, beatMs: 60000 / 117.3, beatsPerBar: 4, source: 'clock' as const };
    const events: EngineInput[] = [];
    for (let i = 0; i < 40; i++) {
      const t = 1700.37 + i * 123.456;
      events.push({ port: 'a', t, bytes: [0x90, 60 + (i % 12), 90] }, { port: 'a', t: t + 61.7, bytes: [0x80, 60 + (i % 12), 0] });
    }
    events.sort((a, b) => a.t - b.t);
    const timing = { grid, meter: { count: 4, unit: 4, grouping: null, confidence: 1 }, bpm: 117.3 };
    const { t0, usPerQuarter } = timeline(events, timing);
    expect(t0).toBe(1000);
    expect(usPerQuarter).toBe(Math.round(grid.beatMs * 1000));
    const tickMs = usPerQuarter / PPQ / 1000;
    expect(tickMs).toBeLessThan(0.5);
    const { file } = readMidiFile(sessionMidi(events, { title: 'x', timing, portName: (p: string) => p }));
    expect(file.tracks[0].events.map((e) => e.ev.type)).toEqual(['trackName', 'setTempo', 'timeSignature']);
    const back = times(file, t0)[0];
    events.forEach((e, i) => expect(Math.abs(back[i].t - e.t)).toBeLessThanOrEqual(tickMs / 2 + 1e-9));
  });

  test('SysEx survives the trip; a message before the first bar line goes to tick 0; markers extend the conductor track', () => {
    const grid = { originMs: 1000, beatMs: 500, beatsPerBar: 4, source: 'clock' as const };
    const sysex = [0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7];
    const events: EngineInput[] = [
      { port: 'a', t: 2999, bytes: [0xb0, 7, 100] },
      { port: 'a', t: 3000, bytes: [0x90, 60, 90] },
      { port: 'a', t: 3100, bytes: sysex },
      { port: 'a', t: 3500, bytes: [0x80, 60, 0] },
    ];
    const timing = { grid, meter: null, bpm: 120 };
    const model = sessionModel(events, { title: 'x', timing, portName: (p: string) => p, startMs: 3000, markers: [{ t: 9000, text: 'late' }] });
    const { file } = readMidiFile(writeMidiFile(model));
    const track = file.tracks[1].events.filter((e) => e.ev.type !== 'trackName');
    expect(track.map((e) => [e.tick, e.ev.type])).toEqual([[0, 'controller'], [0, 'noteOn'], [384, 'sysEx'], [1920, 'noteOff']]);
    expect(Array.from((track[2].ev as { data: ArrayLike<number> }).data)).toEqual(sysex.slice(1));
    expect(file.tracks[0].end).toBe(12 * PPQ);
  });
});

describe('event log as midicsv', () => {
  test('one note line per note message, in the exported file’s ticks; core reads it back as the same file', () => {
    const events = session('a12-slash-chords');
    const snap = analyzeEvents(events);
    const markers = [{ t: snap.grid!.originMs + 2 * 4 * snap.grid!.beatMs, text: 'Marker 1 · bar 3: "verse"' }];
    const model = sessionModel(events, { title: 'a12', timing: timingOf(snap), portName: () => 'File', markers });
    const csv = writeMidiCsv(model);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(`0, 0, Header, 1, 2, ${PPQ}`);
    expect(lines).toContain(`1, ${2 * 4 * PPQ}, Marker_t, "Marker 1 \\267 bar 3: ""verse"""`);
    const notes = events.filter((e) => (e.bytes[0] & 0xf0) === 0x90 || (e.bytes[0] & 0xf0) === 0x80).length;
    expect(lines.filter((l: string) => /, Note_(on|off)_c, /.test(l))).toHaveLength(notes);
    const ticks = model.tracks[1].events.filter((e) => e.ev.type === 'noteOn').map((e) => e.tick);
    expect(lines.filter((l: string) => l.includes('Note_on_c')).map((l: string) => Number(l.split(', ')[1]))).toEqual(ticks);
    expect(writeMidiFile(readMidiCsv(csv))).toEqual(writeMidiFile(model));
  });
});

describe('analysis bar by bar', () => {
  const events = session('a12-slash-chords');
  const figures = barFigures(events, {});
  const t0 = timeline(events, timingOf(analyzeEvents(events))).t0;
  const x = barsExport(figures, t0, 'a12-slash-chords.mid', new Date('2026-12-12T10:00:00Z'));

  test('one row per bar with tempo, meter, key and the chords of the fixture', () => {
    expect(x).toMatchObject({ app: 'miditools', kind: 'analyzer-bars', schemaVersion: 1, created: '2026-12-12T10:00:00.000Z', keyWindowBars: 4 });
    expect(x.bars.map((b) => b.bar)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const b of x.bars) {
      expect(b.bpm).toBeCloseTo(90, 0);
      expect(b.meter).toBe('4/4');
    }
    expect(x.bars[0].startS).toBeCloseTo(0, 2);
    expect(x.bars.every((b) => b.startS >= 0)).toBe(true);
    expect(x.bars[1].startS).toBeCloseTo((60 / 90) * 4, 1);
    expect(x.bars.map((b) => b.chords[0]?.symbol)).toEqual(['C', 'C/E', 'F/A', 'G/B', 'C', 'C/E', 'F/A', 'G/B']);
    expect(x.bars[7].key).toMatchObject({ tonic: 'C', mode: 'major' });
    expect(x.bars[3].chords[0]).toEqual({ beat: 1, symbol: 'G/B', numeral: 'V6' });
    const voice = x.bars[0].voices[0];
    expect(voice.notes).toBeGreaterThan(0);
    expect(voice.velocityMean).toBeGreaterThan(0);
    expect(JSON.parse(barsJson(x))).toEqual(x);
  });

  test('CSV: headers in plain words with units, a column group per voice, one line per bar', () => {
    const csv = barsCsv(x);
    expect(csv.startsWith('﻿')).toBe(true);
    const rows = csv.slice(1).trim().split('\r\n');
    expect(rows).toHaveLength(9);
    const head = rows[0].split(',');
    expect(head.slice(0, 7)).toEqual(['Bar', 'Starts at (seconds from the first bar line)', 'Tempo (BPM)', 'Meter', 'Key (over 4 bars)', 'Key certainty (%)', 'Chords (beat: chord)']);
    const voice = x.bars[0].voices[0].name;
    expect(head.slice(7)).toEqual([
      `${voice}: notes`,
      `${voice}: average velocity (1–127)`,
      `${voice}: ahead (−) or behind (+) the beat (ms)`,
      `${voice}: timing spread (ms)`,
      `${voice}: swing (% of the pair; 50 = straight)`,
    ]);
    expect(rows[2].split(',').slice(0, 4)).toEqual(['2', String(x.bars[1].startS), String(x.bars[1].bpm), '4/4']);
    expect(rows[2]).toContain('1: C/E');
  });

  test('no beat grid, no bars', () => {
    expect(barFigures([{ port: 'p', t: 0, bytes: [0x90, 60, 90] }, { port: 'p', t: 300, bytes: [0x80, 60, 0] }], {})).toEqual([]);
  });
});

describe('markers and file names', () => {
  test('markers JSON keeps every marker with its snapshot', () => {
    const snap = analyzeEvents(session('a12-slash-chords'));
    const markers = new Markers();
    markers.drop(snap);
    markers.setNote(1, 'the "drop", with commas');
    markers.drop({ ...snap, position: { bar: 7, beat: 3 }, t: snap.t + 1 });
    const x = markersExport(markers.list, 1234.567, 'a12', new Date('2026-12-12T10:00:00Z'));
    const back = JSON.parse(markersJson(x));
    expect(back).toMatchObject({ app: 'miditools', kind: 'analyzer-markers', schemaVersion: 1, sessionStartMs: 1234.567 });
    expect(back.markers).toEqual(markers.list);
    expect(back.markers[0].snapshot.key.best.name).toBe(snap.key.best!.name);
  });

  test('markers go on their bar line in the file’s grid, not the grid stored with them', () => {
    const snap = analyzeEvents(session('a12-slash-chords'));
    const m = new Markers().drop({ ...snap, position: { bar: 3, beat: 2 }, grid: { ...snap.grid!, originMs: 0 } })!;
    expect(markerTime(m, snap.grid)).toBeCloseTo(snap.grid!.originMs + 2 * 4 * snap.grid!.beatMs, 6);
    expect(markerTime(m, null)).toBe(m.t);
  });

  test('file names carry the local date and time', () => {
    expect(exportName('mid', new Date(2026, 0, 5, 9, 7))).toBe('analyzer-2026-01-05-0907.mid');
  });
});

describe('export menu', () => {
  const source = (events: EngineInput[], snap: Snapshot): ExportSource => ({
    events: () => events,
    snapshot: () => snap,
    markers: () => [],
    name: () => 'Live take',
    portName: (p) => p,
    options: () => ({ window: '16', clockPort: null, precisionFloorMs: 0.1, harmonyOff: [], nominalBpm: null }),
    dashboard: () => document.createElement('div'),
    say: () => {},
    project: () => '{}',
  });
  /** The shared Export menu over the Analyzer's items, read through its test hook. */
  const menu = (src: ExportSource) => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const m = exportMenu(slot, { say: src.say, items: () => new Exports(src).items() });
    return { m, done: () => (m.dispose(), slot.remove()) };
  };
  const labels = ['Take as project (.mtproj)', 'Take as MIDI file', 'Event log as CSV (midicsv)', 'Bar by bar as CSV', 'Bar by bar as JSON', 'Markers as JSON', 'Dashboard as PNG', 'Put take on shelf'];

  test('items with nothing to export are disabled and say why', () => {
    const { m, done } = menu(source([], analyzeEvents([])));
    const items = m.test.items();
    // No marker range item without two markers.
    expect(items.map((i) => i.label)).toEqual(labels);
    // Only the dashboard picture has something to show before anything is recorded.
    expect(items.map((i) => i.disabled)).toEqual([true, true, true, true, true, true, false, true]);
    expect(items[1].why).toBe('Nothing recorded yet: record, or open a file.');
    expect(items[3].why).toBe('Nothing recorded yet: record, or open a file.');
    expect(items[5].why).toBe('No markers yet: press M while it plays.');
    expect(items[6].why).toBeNull();
    done();
  });

  test('a session with a grid enables all but markers, which says why', () => {
    const events = session('a12-slash-chords');
    const { m, done } = menu(source(events, analyzeEvents(events)));
    const items = m.test.items();
    expect(items.map((i) => i.label)).toEqual(labels);
    expect(items.map((i) => i.disabled)).toEqual([false, false, false, false, false, true, false, false]);
    expect(items[5].why).toBe('No markers yet: press M while it plays.');
    done();
  });

  test('a session with no beat found: the bar-by-bar items say so', () => {
    const events = session('a12-slash-chords');
    const { m, done } = menu({ ...source(events, analyzeEvents(events)), snapshot: () => ({ ...analyzeEvents(events), grid: null }) });
    const items = m.test.items();
    expect(items.slice(3, 5).map((i) => i.why)).toEqual(['No bars yet: the analysis has not found the beat.', 'No bars yet: the analysis has not found the beat.']);
    expect(items[1].disabled).toBe(false);
    done();
  });
});
