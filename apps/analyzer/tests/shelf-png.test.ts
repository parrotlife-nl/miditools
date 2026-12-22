// @vitest-environment jsdom
/** Export (proposal §12): the dashboard PNG compositor, marker ranges and what goes on the shared shelf. */
import { describe, expect, test } from 'vitest';
import { readMidiFile, type MidiFileModel } from '@miditools/core';
import { emptySnapshot, type EngineInput, type Meter, type Snapshot } from '../src/engine';
import { PPQ, rangeEvents } from '../src/export/midi';
import { canvasScale, dashboardShot, MAX_AREA, MAX_SIDE, paintDashboard, svgDataUrl, type Palette } from '../src/export/png';
import { exportMenu } from '@miditools/ui';
import { Exports, type ExportSource } from '../src/ui/export';
import type { Marker } from '../src/ui/markers';

const NAME = /^analyzer-\d{4}-\d\d-\d\d-\d{4}/;
const on = (t: number, p: number, v = 90): EngineInput => ({ port: 'p', t, bytes: [0x90, p, v] });
const off = (t: number, p: number): EngineInput => ({ port: 'p', t, bytes: [0x80, p, 0] });
const cc = (t: number, v: number): EngineInput => ({ port: 'p', t, bytes: [0xb0, 7, v] });

/** 120 BPM in 4/4 from 1000 ms: a beat is 500 ms, a bar 2000 ms (7680 ticks at 1920 PPQ). */
function snapshot(): Snapshot {
  return { ...emptySnapshot(), grid: { originMs: 1000, beatMs: 500, beatsPerBar: 4, source: 'clock' }, meter: { count: 4, unit: 4 } as Meter };
}
const marker = (id: number, bar: number): Marker => ({ id, bar, beat: 1, t: 1000 + (bar - 1) * 2000 + 300, note: '', snapshot: emptySnapshot() });

const events: EngineInput[] = [
  on(1000, 62), off(1500, 62), // before the range: left out
  cc(2000, 10), // before the range: the volume in force at its start
  on(2500, 60), // sounding at the range start: starts at tick 0
  cc(3200, 20),
  off(3500, 60),
  on(4000, 64), off(5000, 64),
  on(6500, 67), // still sounding at the range end: ends there
  off(8000, 67), on(8000, 69), off(8500, 69), // after the range: left out
];

function source(markers: Marker[] = [marker(1, 2), marker(2, 3), marker(3, 4)]): ExportSource {
  return {
    events: () => events,
    snapshot,
    markers: () => markers,
    name: () => 'Live take',
    portName: (p) => p,
    options: () => ({ window: '16', clockPort: null, precisionFloorMs: 0.1, harmonyOff: [], nominalBpm: null }),
    dashboard: () => document.createElement('div'),
    say: () => {},
    project: () => '{}',
  };
}

const channel = (file: MidiFileModel) =>
  file.tracks.slice(1).flatMap((tr) => tr.events.filter((e) => 'channel' in e.ev).map((e) => ({ tick: e.tick, ...e.ev })));

describe('marker range', () => {
  test('rangeEvents clips notes at both edges and keeps only what lies between', () => {
    const got = rangeEvents(events, 3000, 7000);
    expect(got.map((e) => [e.t, ...e.bytes])).toEqual([
      [3000, 0xb0, 7, 10],
      [3000, 0x90, 60, 90],
      [3200, 0xb0, 7, 20],
      [3500, 0x80, 60, 0],
      [4000, 0x90, 64, 90],
      [5000, 0x80, 64, 0],
      [6500, 0x90, 67, 90],
      [7000, 0x80, 67, 0],
    ]);
  });

  test('the channel setup in force at the start comes first; sustain and bend left on are released at the end', () => {
    const ev = (t: number, ...bytes: number[]): EngineInput => ({ port: 'p', t, bytes });
    const got = rangeEvents(
      [ev(0, 0xb1, 0, 1), ev(0, 0xc1, 5), ev(0, 0xc1, 9), ev(10, 0xb1, 64, 127), ev(20, 0xb1, 1, 50), ev(30, 0xe1, 0, 0x50), ev(40, 0xe1, 0, 0x40), ev(150, 0xe1, 0, 0x60), ev(160, 0x91, 60, 80)],
      100,
      200,
    );
    expect(got.map((e) => [e.t, ...e.bytes])).toEqual([
      [100, 0xb1, 0, 1], // bank before the program it selects
      [100, 0xc1, 9], // the last program, not the first
      [100, 0xb1, 64, 127],
      [100, 0xe1, 0, 0x40],
      [150, 0xe1, 0, 0x60],
      [160, 0x91, 60, 80],
      [200, 0x81, 60, 0],
      [200, 0xb1, 64, 0],
      [200, 0xe1, 0, 0x40],
    ]);
  });

  test('a note that ended before the range, or starts at its end, is not in it', () => {
    expect(rangeEvents([on(0, 60), off(100, 60), on(500, 61)], 200, 500)).toEqual([]);
  });

  test('the range file starts on the first bar line, in either marker order, and holds its markers', () => {
    const menu = new Exports(source());
    for (const [a, b] of [[1, 3], [3, 1]]) {
      const put = menu.rangePut(a, b);
      expect(put.source).toBe('analyzer');
      expect(put.name).toMatch(new RegExp(`${NAME.source}-markers-1-3\\.mid$`));
      const { file, skipped } = readMidiFile(put.data);
      expect(skipped).toEqual([]);
      expect(file.division).toEqual({ ppq: PPQ });
      const bar = 4 * PPQ;
      expect(channel(file).map((e) => [e.tick, e.type])).toEqual([
        [0, 'controller'],
        [0, 'noteOn'],
        [bar / 10, 'controller'],
        [PPQ, 'noteOff'], // 500 ms in: one quarter
        [2 * PPQ, 'noteOn'],
        [bar, 'noteOff'],
        [7 * PPQ, 'noteOn'],
        [2 * bar, 'noteOff'],
      ]);
      const marks = file.tracks[0].events.filter((e) => e.ev.type === 'marker').map((e) => [e.tick, (e.ev as { text: string }).text]);
      expect(marks).toEqual([[0, 'Marker 1 · bar 2'], [bar, 'Marker 2 · bar 3']]);
    }
  });

  test('two markers on one bar are refused in plain words', () => {
    const menu = new Exports(source([marker(1, 2), marker(2, 2)]));
    expect(() => menu.rangePut(1, 2)).toThrow(/same bar/);
  });

  test('Put marker range on shelf… shows only with two markers, last; it opens From and To with first and last picked', async () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const exp = new Exports(source());
    let opened = 0;
    exp.onRangeOpen = () => opened++;
    const m = exportMenu(slot, { say: () => {}, items: () => exp.items() });
    const items = m.test.items();
    expect(items.map((i) => i.label).slice(-2)).toEqual(['Put take on shelf', 'Put marker range on shelf…']);
    expect(items[items.length - 1].disabled).toBe(false);
    await m.test.pick('Put marker range on shelf…');
    expect(opened).toBe(1);
    const [from, to] = [...exp.range.querySelectorAll('select')];
    expect([from.value, to.value]).toEqual(['1', '3']);
    expect([...from.options].map((o) => o.textContent)).toEqual(['Marker 1 · bar 2', 'Marker 2 · bar 3', 'Marker 3 · bar 4']);
    m.dispose();
    slot.remove();
    expect(new Exports(source([marker(1, 2)])).items().map((i) => i.label)).not.toContain('Put marker range on shelf…');
  });
});

describe('session on the shelf', () => {
  test('the same bytes as the Session download, named like it, from the Analyzer', () => {
    const put = new Exports(source()).sessionPut()!;
    expect(put.source).toBe('analyzer');
    expect(put.name).toMatch(new RegExp(`${NAME.source}\\.mid$`));
    const { file, skipped } = readMidiFile(put.data);
    expect(skipped).toEqual([]);
    expect(channel(file).filter((e) => e.type === 'noteOn')).toHaveLength(5);
  });

  test('nothing recorded: nothing to put', () => {
    expect(new Exports({ ...source(), events: () => [] }).sessionPut()).toBeNull();
  });
});

describe('dashboard PNG', () => {
  /** jsdom lays nothing out: each element gets the on-screen box the test gives it. */
  function at<T extends Element>(el: T, x: number, y: number, w: number, h: number): T {
    el.getBoundingClientRect = () => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ({}) }) as DOMRect;
    return el;
  }
  function card(id: string, title: string, body: string, box: [number, number, number, number]) {
    const frame = at(document.createElement('section'), ...box);
    frame.className = 'card';
    frame.dataset.card = id;
    frame.innerHTML = `<header class="card-head"><h2>${title}</h2><div class="views"><svg class="icon"></svg></div></header><div class="card-body">${body}</div>`;
    at(frame.querySelector('h2')!, box[0] + 8, box[1] + 6, 120, 18);
    return frame;
  }
  function dashboard() {
    const grid = at(document.createElement('div'), 100, 50, 600, 400);
    const tempo = card('tempo', 'Tempo', '<p class="big">120.0 BPM</p><canvas></canvas>', [100, 50, 300, 200]);
    at(tempo.querySelector('.big')!, 110, 90, 200, 40);
    at(tempo.querySelector('canvas')!, 110, 140, 280, 100);
    const key = card('key', 'Key', '<p>C major <button>Why?</button></p>', [400, 50, 300, 200]);
    const groove = card('groove', 'Groove', '<p>Straight 8ths</p><svg viewBox="0 0 10 10"><g><svg></svg></g></svg>', [100, 250, 600, 250]);
    at(groove.querySelector('.card-body > svg')!, 110, 290, 580, 200);
    grid.append(tempo, key, groove);
    return grid;
  }

  test('cards, titles, readouts and graphics are placed relative to the grid; controls are left out', () => {
    const shot = dashboardShot(dashboard());
    expect(shot.w).toBe(600);
    expect(shot.h).toBe(450);
    const [tempo, key, groove] = shot.cards;
    expect(tempo).toMatchObject({ id: 'tempo', box: { x: 0, y: 0, w: 300, h: 200 }, title: 'Tempo', titleBox: { x: 8, y: 6 }, readout: '120.0 BPM', readoutBox: { x: 10, y: 40, w: 200, h: 40 } });
    expect(tempo.graphics.map((g) => g.box)).toEqual([{ x: 10, y: 90, w: 280, h: 100 }]);
    expect(key).toMatchObject({ box: { x: 300, y: 0 }, readout: 'C major', readoutBox: null, graphics: [] });
    expect(groove.graphics).toHaveLength(1);
  });

  test('graphics are drawn at their places; a card whose picture fails keeps its title and text readout', async () => {
    const shot = dashboardShot(dashboard());
    const calls: unknown[][] = [];
    const ctx = new Proxy({} as CanvasRenderingContext2D, {
      get: (_, name: string) => (name === 'measureText' ? (t: string) => ({ width: t.length * 7 }) : (...args: unknown[]) => calls.push([name, ...args])),
      set: () => true,
    });
    const pal: Palette = { bg: '#000', card: '#111', line: '#222', text: '#fff', dim: '#999', font: '13px sans-serif' };
    const img = {} as CanvasImageSource;
    const textOnly = await paintDashboard(ctx, shot, pal, async (g) => (g.el instanceof HTMLCanvasElement ? img : null));
    // Groove's picture failed, so it is named; Key only shows text and is drawn as it is.
    expect(textOnly).toEqual(['Groove']);
    expect(calls[0]).toEqual(['fillRect', 0, 0, 600, 450]);
    expect(calls.filter((c) => c[0] === 'drawImage')).toEqual([['drawImage', img, 10, 90, 280, 100]]);
    const texts = calls.filter((c) => c[0] === 'fillText').map((c) => c.slice(1, 4));
    expect(texts).toEqual([
      ['Tempo', 8, 6],
      ['120.0 BPM', 10, 40],
      ['Key', 308, 6],
      ['C major', 308, 32],
      ['Groove', 8, 206],
      ['Straight 8ths', 8, 232],
    ]);
  });

  test('the canvas is scaled down to stay within the browser limits', () => {
    expect(canvasScale(1600, 900, 2)).toBe(2);
    expect(canvasScale(10000, 500, 2) * 10000).toBeCloseTo(MAX_SIDE);
    const s = canvasScale(12000, 12000, 2);
    expect((12000 * s) ** 2).toBeLessThanOrEqual(MAX_AREA + 1);
    expect(12000 * s).toBeLessThanOrEqual(MAX_SIDE);
  });

  test('an SVG becomes a self-contained data URL at its on-screen size', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'rect'));
    const url = decodeURIComponent(svgDataUrl(svg, { x: 0, y: 0, w: 40, h: 20 }).replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
    expect(url).toMatch(/^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(url).toContain('width="40"');
    expect(url).toContain('<rect');
  });
});
