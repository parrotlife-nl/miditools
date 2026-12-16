// @vitest-environment jsdom
/**
 * Report cards and compare rendered for every simulated case (Timing §17): each case runs through the real runner on
 * a VirtualClock and is rendered with the real report and compare code. jsdom has no 2D canvas, so drawing is a no-op.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import type { RunOutcome } from '../src/runners/api';
import type { Run } from '../src/types';
import { compareView, differenceLine } from '../src/ui/compare';
import { floorText, verdictHeadline } from '../src/ui/format';
import { numbersFor, reportCard, samplesOf } from '../src/ui/report';
import { CASES } from './cases/cases';

function toRun(o: RunOutcome, setupName: string, date = '2026-12-01T10:00:00.000Z'): Run {
  return {
    id: `${setupName}-${o.test}`,
    test: o.test,
    settings: { length: 'default' },
    setupId: setupName,
    setupName,
    ports: { input: { id: 'in', name: 'Simulated in' } },
    browser: 'Chrome 140',
    floor: { inputMs: 0.001, outputMs: 0.001 },
    date,
    durationMs: o.durationMs,
    stoppedEarly: o.stoppedEarly,
    hiddenDuringRun: false,
    raw: o.raw,
    result: o.result,
    judgement: o.judgement,
  };
}

const outcomes = new Map<string, RunOutcome>();

beforeAll(async () => {
  // jsdom has no 2D canvas: getContext gives null (without jsdom's "not implemented" log), and charts skip drawing.
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  for (const c of CASES) outcomes.set(c.name, await c.run());
}, 120_000);

describe('report card per simulated case', () => {
  for (const c of CASES) {
    test(c.name, () => {
      const run = toRun(outcomes.get(c.name)!, 'Direct');
      const card = reportCard(run, { runAgain: () => undefined, compare: () => undefined, exportFile: () => undefined });
      document.body.replaceChildren(card.el);
      // Drawing without a 2D context must not throw.
      expect(() => card.drawChart()).not.toThrow();
      const text = card.el.textContent ?? '';
      const j = run.judgement;
      if (run.result.test === 'self-test') {
        expect(text).toContain(floorText(run.result.input.floorMs));
      } else {
        expect(j).not.toBeNull();
        expect(card.el.querySelector('.verdict-word')?.textContent).toBe(verdictHeadline(j!).word);
        // The shared verdict component colours only loose, keyed on this attribute.
        expect(card.el.querySelector('.verdict')?.getAttribute('data-verdict')).toBe(j!.verdict);
        expect(card.el.querySelector('.verdict-reason')?.textContent).toBe(j!.reason);
      }
      expect(samplesOf(run.result)).toBeGreaterThan(0);
      for (const k of numbersFor(run.result).key) {
        expect(text).toContain(k.label);
        expect(text).toContain(k.value);
      }
      expect(card.el.querySelector('button#report-compare')).not.toBeNull();
    });
  }
});

describe('compare', () => {
  test('loopback 2 ms against 7 ms with a heavy tail', () => {
    const a = toRun(outcomes.get('loopback-2ms')!, 'Direct', '2026-12-01T10:00:00.000Z');
    const b = toRun(outcomes.get('loopback-7ms-heavy-tail')!, 'Hub', '2026-12-01T11:00:00.000Z');
    const v = compareView([a, b]);
    document.body.replaceChildren(v.el);
    expect(() => v.drawChart()).not.toThrow();

    const line = v.el.querySelector('.compare-line')?.textContent ?? '';
    expect(line).toBe(differenceLine([a, b]));
    // About 5 ms more median, and a spread several times larger.
    expect(line).toMatch(/^Hub adds (4\.9\d|5\.\d\d) ms median and makes the P99 spread \d+\.\d× larger against Direct\.$/);

    const table = v.el.querySelector('table.compare-table')!;
    const heads = [...table.querySelectorAll('thead th')].map((t) => t.textContent);
    expect(heads).toEqual(['', 'A · Direct', 'B · Hub']);
    const row = (label: string) => [...table.querySelectorAll('tbody tr')].find((r) => r.querySelector('th')?.textContent === label);
    const medians = [...row('Median round trip')!.querySelectorAll('td')].map((t) => t.textContent);
    expect(medians).toEqual([numbersFor(a.result).key[0]!.value, numbersFor(b.result).key[0]!.value]);
    expect(row('Verdict')!.textContent).toContain('Tight');
    // The chart's table alternative has a percentile row per run.
    expect(v.el.querySelectorAll('details table tbody tr')).toHaveLength(6);
    // Dash pattern plus a letter tells the lines apart.
    expect(v.el.querySelectorAll('.legend li')).toHaveLength(2);
  });

  test('every test with two runs gets a difference line', () => {
    const byTest = new Map<string, RunOutcome[]>();
    for (const o of outcomes.values()) byTest.set(o.test, [...(byTest.get(o.test) ?? []), o]);
    for (const [, list] of byTest) {
      const runs = list.map((o, i) => toRun(o, `Setup ${i + 1}`));
      if (runs.length < 2) runs.push({ ...runs[0]!, id: 'copy', setupName: 'Copy' });
      const v = compareView(runs.slice(0, 4));
      expect(v.el.querySelector('.compare-line')?.textContent).toMatch(/\.$/);
      expect(v.el.querySelectorAll('table.compare-table tbody tr').length).toBeGreaterThan(3);
    }
  });

  test('the same numbers read as no clear difference', () => {
    const a = toRun(outcomes.get('loopback-2ms')!, 'Direct');
    expect(differenceLine([a, { ...a, setupName: 'Again' }])).toMatch(/^No clear difference: Again and Direct are within/);
  });
});
