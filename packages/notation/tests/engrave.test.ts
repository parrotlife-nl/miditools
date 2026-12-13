import { describe, expect, test } from 'vitest';
import * as F from '../../../tests/fixtures/build';
import { engraver, run, file } from '../../../tests/helpers';

function big(): Uint8Array {
  const n: F.N[] = [];
  for (let b = 0; b < 32; b++) {
    const s = b * 1920;
    for (let i = 0; i < 16; i++) n.push({ ch: 0, p: [40, 43, 45, 47][(b + i) % 4], on: s + i * 120, len: 60, v: i % 4 ? 80 : 115 });
    [57, 60, 64].forEach((p) => n.push({ ch: 1, p: p + (b % 4), on: s, len: 1900, v: 70 }));
    for (let i = 0; i < 8; i++) n.push({ ch: 2, p: 72 + ((b * 3 + i) % 7), on: s + i * 240, len: 200, v: 90 });
    for (let i = 0; i < 8; i++) n.push({ ch: 9, p: 42, on: s + i * 240, len: 20, v: 80 });
    n.push({ ch: 9, p: 36, on: s, len: 20, v: 100 }, { ch: 9, p: 38, on: s + 960, len: 20, v: 100 });
  }
  return F.smf(n, { names: { 0: 'Bass', 1: 'Keys', 2: 'Lead', 9: 'Drums' } });
}

describe('engraving (Verovio)', () => {
  test('all fixtures render; ids of the model are in the SVG', async () => {
    const e = await engraver();
    for (const raw of [F.drumLoop(), F.bassline(), F.chordPad(), F.sixEight(), F.swingMelody()]) {
      const { score } = run(file(raw));
      const g = e.render(score, { pageSize: 'A4', view: 'page' });
      expect(g.pages.length).toBeGreaterThan(0);
      const firstId = score.parts[0].staves[0].measures[0].voices[0].events[0].id;
      expect(g.pages[0]).toContain(`data-id="${firstId}"`);
      expect(g.pages[0]).toContain('tempo-note');
    }
  });
  test('Letter page size and scroll view', async () => {
    const e = await engraver();
    const { score } = run(file(F.chordPad()));
    expect(e.render(score, { pageSize: 'Letter', view: 'page' }).widthMm).toBeCloseTo(215.9);
    expect(e.render(score, { pageSize: 'A4', view: 'scroll' }).pages).toHaveLength(1);
  });
  // The 2-second wall-clock bar is Score's opt-in bench (apps/score/tests/speed.bench.test.ts, BENCH=1): time on a
  // busy machine says nothing about the work, so here only the work is checked.
  test('32 bars, 4 staves: transcribes and renders to 32 measures, 4 parts and at least 2 A4 pages', async () => {
    const e = await engraver();
    const score = run(file(big())).score;
    const g = e.render(score, { pageSize: 'A4', view: 'page' });
    expect(score.measures.length).toBe(32);
    expect(score.parts.length).toBe(4);
    expect(g.pages.length).toBeGreaterThanOrEqual(2);
  });
});
