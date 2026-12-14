// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GrooveStrip, type GrooveRow, type GrooveStripOptions } from '@miditools/ui';

// Eight steps, beats on 0 and 4. Kick hits on steps 0, 2, 4, 7 (step 7 without timing), snare on 3 and 6.
const kick = (): GrooveRow => ({
  id: 'k',
  label: 'Kick',
  title: 'Demo · ch 10, note 36',
  velocity: [100, null, 64, null, 127, null, null, 50],
  offsetMs: [-5, null, 15, null, 48, null, null, null],
  hits: null,
});
const snare = (): GrooveRow => ({
  id: 's',
  label: 'Snare',
  velocity: [null, null, null, 80, null, null, 110, null],
  offsetMs: [null, null, null, 0, null, null, -12, null],
  hits: null,
});
// Practice: offsets only.
const hat = (): GrooveRow => ({ id: 'h', label: 'Hat', velocity: null, offsetMs: [null, 10, null, null, null, -31, null, null], hits: null });

let el: HTMLElement;
const parts: GrooveStrip[] = [];
beforeEach(() => {
  el = document.createElement('div');
  document.body.replaceChildren(el);
});
afterEach(() => parts.splice(0).forEach((p) => p.destroy()));

const opts = (o: Partial<GrooveStripOptions> = {}): GrooveStripOptions => ({
  steps: 8,
  beats: [0, 4],
  rows: [kick(), snare()],
  show: 'both',
  numbers: 'none',
  stepLabels: null,
  table: { caption: 'Hits per step', rowHeader: 'Voice' },
  toleranceMs: null,
  empty: 'No drums yet.',
  ...o,
});
const mount = (o: Partial<GrooveStripOptions> = {}) => {
  const p = new GrooveStrip(el, opts(o));
  parts.push(p);
  return p;
};
const zone = (p: GrooveStrip, row: string, step: number) => {
  const z = p.test.zone(row, step);
  if (!(z instanceof SVGElement)) throw new Error(`no zone ${row}|${step}`);
  return z;
};
const label = (z: Element | null) => z?.getAttribute('aria-label');
const steps = (row: string) => [...el.querySelectorAll<SVGElement>(`.zone[data-key^="${row}|"]`)].map((z) => Number(z.dataset.step));
const tabStops = () => [...el.querySelectorAll('.zone[tabindex="0"]')];
const strip = (i: number) => el.querySelectorAll('.strip')[i]!;

describe('GrooveStrip drawing', () => {
  it('draws one SVG strip per row with cells, beat cells and the row name', () => {
    mount();
    const s = strip(0);
    expect(s.getAttribute('viewBox')).toBe('0 0 160 22');
    expect(s.getAttribute('preserveAspectRatio')).toBe('none');
    expect(s.getAttribute('role')).toBe('group');
    expect(s.getAttribute('aria-label')).toBe('Kick: steps with hits');
    expect(s.querySelectorAll('.cell')).toHaveLength(8);
    expect([...s.querySelectorAll('.cell')].map((c) => c.classList.contains('beat'))).toEqual([true, false, false, false, true, false, false, false]);
    const names = [...el.querySelectorAll('.srow .sname')];
    expect(names.map((n) => n.textContent)).toEqual(['Kick', 'Snare']);
    expect(names[0]!.getAttribute('title')).toBe('Demo · ch 10, note 36');
    expect(names[1]!.hasAttribute('title')).toBe(false);
  });

  it('gives a zone only to steps with a hit', () => {
    mount({ rows: [kick(), snare(), hat()] });
    expect(steps('k')).toEqual([0, 2, 4, 7]);
    expect(steps('s')).toEqual([3, 6]);
    expect(steps('h')).toEqual([1, 5]);
    expect(zone(parts[0]!, 'k', 4).getAttribute('data-key')).toBe('k|4');
  });

  it('velocity bars rise from the bottom: max(2, vel/127 × 18)', () => {
    mount({ show: 'velocity' });
    const bars = [...strip(0).querySelectorAll('.vel')];
    expect(bars).toHaveLength(4);
    // step 4, velocity 127: full height 18, top at 22 − 2 − 18 = 2, x = 4×20 + 4.
    expect(bars[2]!.getAttribute('height')).toBe('18');
    expect(bars[2]!.getAttribute('y')).toBe('2');
    expect(bars[2]!.getAttribute('x')).toBe('84');
    expect(bars[2]!.getAttribute('width')).toBe('12');
    // step 0, velocity 100: 1800 / 127.
    expect(Number(bars[0]!.getAttribute('height'))).toBeCloseTo(1800 / 127, 6);
  });

  it('a velocity of 0 still draws a 2-unit bar', () => {
    mount({ rows: [{ id: 'z', label: 'Z', velocity: [0, null], offsetMs: [null, null], hits: null }], steps: 2, beats: [0] });
    const bar = el.querySelector('.vel')!;
    expect(bar.getAttribute('height')).toBe('2');
    expect(bar.getAttribute('y')).toBe('18');
  });

  it('timing ticks sit at centre + clamp(off/30) × 9, left = early', () => {
    mount({ show: 'timing', rows: [kick(), snare()] });
    const xs = (i: number) => [...strip(i).querySelectorAll('.off')].map((t) => t.getAttribute('x'));
    // step 0, −5 ms: 10 − 1.5 = 8.5 → x 7.5; step 2, +15 ms: 50 + 4.5 = 54.5 → x 53.5; step 4, +48 ms clamps: 90 + 9 = 99 → x 98.
    expect(xs(0)).toEqual(['7.5', '53.5', '98.0']);
    // snare step 3, 0 ms: 70 → x 69; step 6, −12 ms: 130 − 3.6 = 126.4 → x 125.4.
    expect(xs(1)).toEqual(['69.0', '125.4']);
    expect(strip(0).querySelector('.off')!.getAttribute('width')).toBe('2');
  });

  it("show 'velocity' draws no ticks, 'timing' no bars, 'both' both", () => {
    const p = mount({ show: 'velocity' });
    expect(el.querySelectorAll('.off')).toHaveLength(0);
    expect(el.querySelectorAll('.vel')).toHaveLength(6);
    p.update(opts({ show: 'timing' }));
    expect(el.querySelectorAll('.vel')).toHaveLength(0);
    // kick step 7 has a hit but no offset: nothing drawn, still a zone.
    expect(el.querySelectorAll('.off')).toHaveLength(5);
    expect(steps('k')).toEqual([0, 2, 4, 7]);
    p.update(opts({ show: 'both' }));
    expect(el.querySelectorAll('.vel')).toHaveLength(6);
    expect(el.querySelectorAll('.off')).toHaveLength(5);
  });

  it('captions name the view', () => {
    const p = mount({ show: 'timing' });
    const caption = () => el.querySelector('.mt-groove-caption')?.textContent;
    expect(caption()).toBe('Tick left of centre: early; right: late (±30 ms at the edge).');
    p.update(opts({ show: 'velocity' }));
    expect(caption()).toBe('Bar height: average velocity on that step.');
    p.update(opts({ show: 'both' }));
    expect(caption()).toBe('Bars: velocity · tick: early (left) or late (right).');
  });

  it('shows the empty text when there are no rows', () => {
    const p = mount({ rows: [] });
    expect(el.textContent).toBe('No drums yet.');
    expect(el.querySelectorAll('.strip, table')).toHaveLength(0);
    p.update(opts());
    expect(el.querySelectorAll('.strip')).toHaveLength(2);
  });
});

describe('GrooveStrip labels and numbers', () => {
  it('zone labels give velocity and signed ms, 1-based steps', () => {
    const p = mount({ rows: [kick(), snare(), hat()] });
    expect(label(p.test.zone('k', 0))).toBe('Kick, step 1: velocity 100, −5 ms');
    expect(label(p.test.zone('k', 2))).toBe('Kick, step 3: velocity 64, +15 ms');
    expect(label(p.test.zone('k', 7))).toBe('Kick, step 8: velocity 50, no timing');
    expect(label(p.test.zone('s', 3))).toBe('Snare, step 4: velocity 80, ±0 ms');
    // no velocity data: the velocity part is left out
    expect(label(p.test.zone('h', 1))).toBe('Hat, step 2: +10 ms');
    expect(label(p.test.zone('h', 5))).toBe('Hat, step 6: −31 ms');
  });

  it('a late hit past the edge keeps its real number: tick clamped, "+48" shown and in the label', () => {
    const p = mount({ numbers: 'row', show: 'timing' });
    const z = zone(p, 'k', 4);
    expect(label(z)).toBe('Kick, step 5: velocity 127, +48 ms');
    expect(strip(0).querySelectorAll('.off')[2]!.getAttribute('x')).toBe('98.0');
    const nums = [...el.querySelectorAll('.srow')[0]!.querySelectorAll('.nums .num')].map((n) => n.textContent);
    expect(nums).toEqual(['−5', '', '+15', '', '+48', '', '', '']);
  });

  it('numbers off draws no number row; on draws one per row, aligned to the steps, zero as "0"', () => {
    const p = mount();
    expect(el.querySelectorAll('.nums')).toHaveLength(0);
    p.update(opts({ numbers: 'row' }));
    const rows = [...el.querySelectorAll('.nums')];
    expect(rows).toHaveLength(2);
    expect(rows[1]!.querySelectorAll('.num')).toHaveLength(8);
    expect(rows[1]!.getAttribute('style')).toContain('repeat(8,');
    expect([...rows[1]!.querySelectorAll('.num')].map((n) => n.textContent)).toEqual(['', '', '', '0', '', '', '−12', '']);
    expect(rows[1]!.getAttribute('aria-hidden')).toBe('true');
  });

  it('numbers round to whole ms', () => {
    mount({ numbers: 'row', rows: [{ id: 'r', label: 'R', velocity: null, offsetMs: [12.6, -3.4, 0.4], hits: null }], steps: 3, beats: [0] });
    expect([...el.querySelectorAll('.num')].map((n) => n.textContent)).toEqual(['+13', '−3', '0']);
    expect(label(parts[0]!.test.zone('r', 0))).toBe('R, step 1: +13 ms');
  });

  it("the velocity view shows no ms numbers (it shows no timing)", () => {
    mount({ numbers: 'row', show: 'velocity' });
    expect(el.querySelectorAll('.nums')).toHaveLength(0);
  });

  it('toleranceMs marks steps beyond it as out, in the label too', () => {
    const p = mount({ numbers: 'row', toleranceMs: 20, rows: [kick(), snare(), hat()] });
    expect(label(p.test.zone('k', 4))).toBe('Kick, step 5: velocity 127, +48 ms, outside ±20 ms');
    // 15 ms and −12 ms are inside
    expect(label(p.test.zone('k', 2))).toBe('Kick, step 3: velocity 64, +15 ms');
    expect(label(p.test.zone('s', 6))).toBe('Snare, step 7: velocity 110, −12 ms');
    expect(label(p.test.zone('h', 5))).toBe('Hat, step 6: −31 ms, outside ±20 ms');
    const cells = [...strip(0).querySelectorAll('.cell')].map((c) => c.classList.contains('out'));
    expect(cells).toEqual([false, false, false, false, true, false, false, false]);
    expect(strip(0).querySelectorAll('.cell')[4]!.classList.contains('beat')).toBe(true);
    const nums = [...el.querySelectorAll('.srow')[0]!.querySelectorAll('.num')].map((n) => n.classList.contains('out'));
    expect(nums).toEqual([false, false, false, false, true, false, false, false]);
    expect(p.test.zone('k', 4)!.classList.contains('out')).toBe(true);
  });

  it('exactly at the tolerance is inside; null tolerance marks nothing', () => {
    const p = mount({ toleranceMs: 15 });
    expect(label(p.test.zone('k', 2))).toBe('Kick, step 3: velocity 64, +15 ms');
    p.update(opts({ toleranceMs: null }));
    expect(el.querySelectorAll('.out')).toHaveLength(0);
  });

  it('the hidden table lists every step', () => {
    mount({ rows: [kick(), hat()] });
    const t = el.querySelector('table.sr-only')!;
    expect(t.querySelector('caption')!.textContent).toBe('Hits per step');
    expect([...t.querySelectorAll('thead th')].map((c) => c.textContent)).toEqual(['Voice', 'Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5', 'Step 6', 'Step 7', 'Step 8']);
    const body = [...t.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
    expect(body).toEqual([
      ['Kick', '100 / −5', '–', '64 / +15', '–', '127 / +48', '–', '–', '50 / –'],
      ['Hat', '–', '+10', '–', '–', '–', '−31', '–', '–'],
    ]);
  });

  it('the hidden table of a 12-step strip names no grid and has 12 step columns', () => {
    // A 12-step grid (eighth triplets in 4/4): one kick hit on the 12th step.
    const r: GrooveRow = { id: 'k', label: 'Kick', velocity: Array(12).fill(null), offsetMs: Array(12).fill(null), hits: null };
    r.velocity![11] = 90;
    r.offsetMs[11] = 4;
    mount({ steps: 12, beats: [0, 3, 6, 9], rows: [r] });
    const t = el.querySelector('table.sr-only')!;
    expect(t.querySelector('caption')!.textContent).toBe('Hits per step');
    expect([...t.querySelectorAll('thead th')].map((c) => c.textContent)).toEqual([
      'Voice', 'Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5', 'Step 6', 'Step 7', 'Step 8', 'Step 9', 'Step 10', 'Step 11', 'Step 12',
    ]);
    expect([...t.querySelectorAll('tbody td')].map((c) => c.textContent).at(-1)).toBe('90 / +4');
  });
});

describe('GrooveStrip hits, step labels and table', () => {
  // Practice-like: offsets and counts; step 6 has an offset but no count.
  const played = (): GrooveRow => ({
    id: 'p',
    label: 'Played',
    velocity: null,
    offsetMs: [-5, null, 12, null, 0, null, 7, null],
    hits: [3, null, 1, null, 0, null, null, null],
  });

  it('hits end the zone label: 3 hits, 1 hit, 0 hits; a null count or a null row adds nothing', () => {
    const p = mount({ rows: [kick(), played()] });
    expect(label(p.test.zone('p', 0))).toBe('Played, step 1: −5 ms, 3 hits');
    expect(label(p.test.zone('p', 2))).toBe('Played, step 3: +12 ms, 1 hit');
    expect(label(p.test.zone('p', 4))).toBe('Played, step 5: ±0 ms, 0 hits');
    expect(label(p.test.zone('p', 6))).toBe('Played, step 7: +7 ms');
    expect(label(p.test.zone('k', 0))).toBe('Kick, step 1: velocity 100, −5 ms');
    // no visible text
    expect(el.querySelector('.strips')!.textContent).toBe('KickPlayed');
  });

  it('hits come after the tolerance note', () => {
    const p = mount({ toleranceMs: 10, rows: [played()] });
    expect(label(p.test.zone('p', 0))).toBe('Played, step 1: −5 ms, 3 hits');
    expect(label(p.test.zone('p', 2))).toBe('Played, step 3: +12 ms, outside ±10 ms, 1 hit');
  });

  it('hits are in the hidden table cells, with and without velocity', () => {
    const s = snare();
    s.hits = [null, null, null, 2, null, null, 1, null];
    mount({ rows: [s, played()] });
    const body = [...el.querySelectorAll('table.sr-only tbody tr')].map((r) => [...r.children].map((c) => c.textContent));
    expect(body).toEqual([
      ['Snare', '–', '–', '–', '80 / ±0, 2 hits', '–', '–', '110 / −12, 1 hit', '–'],
      ['Played', '−5, 3 hits', '–', '+12, 1 hit', '–', '±0, 0 hits', '–', '+7', '–'],
    ]);
  });

  it('the table caption and row header come from the options', () => {
    mount({ table: { caption: 'Timing per step (ms)', rowHeader: 'Part' } });
    const t = el.querySelector('table.sr-only')!;
    expect(t.querySelector('caption')!.textContent).toBe('Timing per step (ms)');
    expect(t.querySelector('thead th')!.textContent).toBe('Part');
  });

  it('stepLabels name the steps in zone labels and column headers', () => {
    const p = mount({ stepLabels: ['1', '1e', '1&', '1a', '2', '2e', '2&', '2a'] });
    expect(label(p.test.zone('k', 0))).toBe('Kick, 1: velocity 100, −5 ms');
    expect(label(p.test.zone('k', 2))).toBe('Kick, 1&: velocity 64, +15 ms');
    expect(label(p.test.zone('s', 6))).toBe('Snare, 2&: velocity 110, −12 ms');
    expect([...el.querySelectorAll('table.sr-only thead th')].map((c) => c.textContent)).toEqual(['Voice', '1', '1e', '1&', '1a', '2', '2e', '2&', '2a']);
    p.update(opts({ stepLabels: null }));
    expect(label(p.test.zone('k', 2))).toBe('Kick, step 3: velocity 64, +15 ms');
    expect([...el.querySelectorAll('table.sr-only thead th')].map((c) => c.textContent)).toEqual(['Voice', 'Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5', 'Step 6', 'Step 7', 'Step 8']);
  });

  it('stepLabels of the wrong length throw in the constructor and in update, which leaves the strip as it was', () => {
    expect(() => new GrooveStrip(el, opts({ stepLabels: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }))).toThrow('GrooveStrip: stepLabels has 7 labels for 8 steps');
    const p = mount();
    expect(() => p.update(opts({ stepLabels: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }))).toThrow('GrooveStrip: stepLabels has 9 labels for 8 steps');
    const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    expect(() => p.update(opts({ steps: 4, beats: [0], stepLabels: eight }))).toThrow('GrooveStrip: stepLabels has 8 labels for 4 steps');
    expect(label(p.test.zone('s', 3))).toBe('Snare, step 4: velocity 80, ±0 ms');
  });
});

describe('GrooveStrip number layouts', () => {
  const lines = (row: number) => [...el.querySelectorAll('.srow')[row]!.querySelectorAll('.nums')];
  const stepsOf = (line: Element) => [...line.querySelectorAll('.num')].map((n) => Number(n.getAttribute('data-step')));
  const texts = (line: Element) => [...line.querySelectorAll('.num')].map((n) => n.textContent);

  it("'none' draws no numbers; 'row' one line of every step", () => {
    const p = mount({ numbers: 'none', show: 'timing' });
    expect(el.querySelectorAll('.nums')).toHaveLength(0);
    p.update(opts({ numbers: 'row', show: 'timing' }));
    expect(lines(0)).toHaveLength(1);
    expect(lines(0)[0]!.classList.contains('stagger')).toBe(false);
    expect(stepsOf(lines(0)[0]!)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("'staggered' puts steps 1, 3, 5, 7 on the first line and 2, 4, 6, 8 on the second, each in its own column", () => {
    mount({ numbers: 'staggered', show: 'timing', toleranceMs: 20 });
    const [first, second] = lines(0);
    expect(lines(0)).toHaveLength(2);
    expect(first!.className).toBe('nums stagger');
    expect(second!.className).toBe('nums stagger');
    expect(first!.getAttribute('aria-hidden')).toBe('true');
    expect(second!.getAttribute('aria-hidden')).toBe('true');
    expect(first!.getAttribute('style')).toContain('repeat(8,');
    // 0-based steps 0, 2, 4, 6 are steps 1, 3, 5, 7
    expect(stepsOf(first!)).toEqual([0, 2, 4, 6]);
    expect(stepsOf(second!)).toEqual([1, 3, 5, 7]);
    expect([...first!.querySelectorAll('.num')].map((n) => n.getAttribute('style'))).toEqual(['grid-column: 1', 'grid-column: 3', 'grid-column: 5', 'grid-column: 7']);
    expect([...second!.querySelectorAll('.num')].map((n) => n.getAttribute('style'))).toEqual(['grid-column: 2', 'grid-column: 4', 'grid-column: 6', 'grid-column: 8']);
    expect(texts(first!)).toEqual(['−5', '+15', '+48', '']);
    expect(texts(second!)).toEqual(['', '', '', '']);
    // +48 is beyond 20
    expect([...first!.querySelectorAll('.num')].map((n) => n.classList.contains('out'))).toEqual([false, false, true, false]);
    // snare: 0 ms on step 4 (second line), −12 ms on step 7 (first line)
    expect(texts(lines(1)[0]!)).toEqual(['', '', '', '−12']);
    expect(texts(lines(1)[1]!)).toEqual(['', '0', '', '']);
  });

  it("'staggered' is not drawn in the velocity view", () => {
    mount({ numbers: 'staggered', show: 'velocity' });
    expect(el.querySelectorAll('.nums')).toHaveLength(0);
  });
});

describe('GrooveStrip CSS', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/groove.css'), 'utf8');

  it('beyond tolerance keeps the accent; the name column width is a custom property defaulting to 96px', () => {
    expect(css).toMatch(/\.cell\.out \{[^}]*stroke: var\(--accent\)/);
    expect(css).toMatch(/\.off\.out \{[^}]*fill: var\(--accent\)/);
    expect(css).toMatch(/\.num\.out \{[^}]*color: var\(--accent\); font-weight: 600/);
    expect(css).toMatch(/\.srow \{[^}]*grid-template-columns: var\(--mt-groove-name-w, 96px\) minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.nums\.stagger \.num \{[^}]*margin-inline: calc\(-50% \+ var\(--s1\) \/ 2\)/);
  });
});

describe('GrooveStrip row ids', () => {
  it('two rows with one id throw in the constructor and in update, which leaves the strip as it was', () => {
    const twin = { ...snare(), id: 'k' };
    expect(() => new GrooveStrip(el, opts({ rows: [kick(), twin] }))).toThrow(/row id "k"/);
    const p = mount();
    expect(() => p.update(opts({ rows: [kick(), twin] }))).toThrow(/row id "k"/);
    expect(label(p.test.zone('s', 3))).toBe('Snare, step 4: velocity 80, ±0 ms');
  });
});

describe('GrooveStrip pointing and keys', () => {
  it('hover points at the step; leaving lets go', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    p.test.hover('k', 4);
    expect(onPoint).toHaveBeenLastCalledWith({ row: 'k', step: 4 });
    zone(p, 'k', 4).dispatchEvent(new Event('pointerleave'));
    expect(onPoint).toHaveBeenLastCalledWith(null);
  });

  it('one tab stop; focusing it points at the first hit; arrows move it', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    expect(tabStops()).toEqual([zone(p, 'k', 0)]);
    zone(p, 'k', 0).focus();
    expect(onPoint).toHaveBeenLastCalledWith({ row: 'k', step: 0 });
    p.test.key('ArrowRight');
    expect(document.activeElement).toBe(zone(p, 'k', 2));
    expect(tabStops()).toEqual([zone(p, 'k', 2)]);
    expect(onPoint).toHaveBeenLastCalledWith({ row: 'k', step: 2 });
    p.test.key('ArrowDown');
    // snare hits on 3 and 6: 3 is nearest to 2
    expect(document.activeElement).toBe(zone(p, 's', 3));
    expect(label(document.activeElement)).toBe('Snare, step 4: velocity 80, ±0 ms');
    expect(tabStops()).toEqual([zone(p, 's', 3)]);
    p.test.key('ArrowUp');
    // kick 2 and 4 are both one away; the earlier wins
    expect(document.activeElement).toBe(zone(p, 'k', 2));
  });

  it('Home and End go to the ends; at an edge focus stays; the keys are prevented', () => {
    const p = mount();
    zone(p, 'k', 2).focus();
    p.test.key('End');
    expect(document.activeElement).toBe(zone(p, 'k', 7));
    p.test.key('ArrowRight');
    expect(document.activeElement).toBe(zone(p, 'k', 7));
    p.test.key('Home');
    expect(document.activeElement).toBe(zone(p, 'k', 0));
    p.test.key('ArrowLeft');
    p.test.key('ArrowUp');
    expect(document.activeElement).toBe(zone(p, 'k', 0));
    expect(tabStops()).toEqual([zone(p, 'k', 0)]);
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    zone(p, 'k', 0).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    const other = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it('leaving a focused zone keeps the point; blurring a hovered zone keeps it; letting go of both clears it', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    const z = zone(p, 'k', 2);
    z.focus();
    p.test.hover('k', 2);
    onPoint.mockClear();
    z.dispatchEvent(new Event('pointerleave'));
    expect(onPoint).not.toHaveBeenCalled();
    p.test.hover('k', 2);
    onPoint.mockClear();
    z.blur();
    expect(onPoint).not.toHaveBeenCalled();
    z.dispatchEvent(new Event('pointerleave'));
    expect(onPoint).toHaveBeenCalledTimes(1);
    expect(onPoint).toHaveBeenLastCalledWith(null);
  });

  it('leaving a hovered zone while another is focused points back at the focused one', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    zone(p, 'k', 0).focus();
    p.test.hover('s', 6);
    expect(onPoint).toHaveBeenLastCalledWith({ row: 's', step: 6 });
    zone(p, 's', 6).dispatchEvent(new Event('pointerleave'));
    expect(onPoint).toHaveBeenLastCalledWith({ row: 'k', step: 0 });
  });

  it('blur lets go', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    zone(p, 'k', 0).focus();
    zone(p, 'k', 0).blur();
    expect(onPoint).toHaveBeenLastCalledWith(null);
  });

  it('update keeps focus on the same step and the tab stop where it was', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    zone(p, 'k', 0).focus();
    p.test.key('ArrowRight');
    const before = zone(p, 'k', 2);
    p.update(opts({ onPoint }));
    const after = zone(p, 'k', 2);
    expect(after).not.toBe(before);
    expect(document.activeElement).toBe(after);
    expect(tabStops()).toEqual([after]);
    expect(onPoint).toHaveBeenLastCalledWith({ row: 'k', step: 2 });
  });

  it('the tab stop survives an update without focus', () => {
    const p = mount();
    zone(p, 's', 6).focus();
    zone(p, 's', 6).blur();
    p.update(opts());
    expect(tabStops()).toEqual([zone(p, 's', 6)]);
    expect(document.activeElement).toBe(document.body);
  });

  it('update without the focused step lets go', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    zone(p, 'k', 2).focus();
    const k = kick();
    k.velocity![2] = null;
    k.offsetMs[2] = null;
    p.update(opts({ onPoint, rows: [k, snare()] }));
    expect(p.test.zone('k', 2)).toBeNull();
    expect(onPoint).toHaveBeenLastCalledWith(null);
    expect(tabStops()).toEqual([zone(p, 'k', 0)]);
  });

  it('update without the hovered step lets go; with it, the point stays', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    p.test.hover('s', 6);
    onPoint.mockClear();
    p.update(opts({ onPoint }));
    expect(onPoint).not.toHaveBeenCalled();
    const s = snare();
    s.velocity![6] = null;
    s.offsetMs[6] = null;
    p.update(opts({ onPoint, rows: [kick(), s] }));
    expect(onPoint).toHaveBeenCalledTimes(1);
    expect(onPoint).toHaveBeenLastCalledWith(null);
  });

  it('destroy empties the element and nothing points afterwards', () => {
    const onPoint = vi.fn();
    const p = mount({ onPoint });
    const z = zone(p, 'k', 0);
    z.focus();
    onPoint.mockClear();
    const keydown = vi.spyOn(el, 'removeEventListener');
    p.destroy();
    expect(keydown.mock.calls.map((c) => c[0]).sort()).toEqual(['focusin', 'keydown']);
    expect(el.children).toHaveLength(0);
    expect(el.classList.contains('mt-groove')).toBe(false);
    z.dispatchEvent(new Event('pointerenter'));
    z.dispatchEvent(new Event('focus'));
    z.dispatchEvent(new Event('blur'));
    p.update(opts({ onPoint }));
    expect(el.children).toHaveLength(0);
    expect(onPoint).not.toHaveBeenCalled();
  });
});
