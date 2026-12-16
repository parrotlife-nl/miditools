/**
 * The report card of one run (Timing §10, §12): the verdict first, the reason and advice, the few numbers behind
 * it, one chart, and everything else (the chart as a table, the other numbers, the verdict parts) behind "Details".
 */
import { STATISTIC_EXPLANATIONS, VERDICT_EXPLANATIONS, type StatisticId } from '@miditools/core';
import { h } from '@miditools/ui';
import type { ClockStabilityResult, Run, TestResult } from '../types';
import { binnedMedian, Chart, histogram, type ChartSpec } from './chart';
import { clockTime, count, floorText, ms, testInfo, verdictHeadline } from './format';
import { HIDDEN_STATE } from './states';

export interface KeyNumber {
  label: string;
  value: string;
  explanation: string;
}

const explain = (id: StatisticId) => STATISTIC_EXPLANATIONS[id];

function clockNumbers(r: ClockStabilityResult): { key: KeyNumber[]; more: [string, string][] } {
  const key: KeyNumber[] = [
    { label: 'Phase jitter P99', value: ms(r.phaseJitter.p99), explanation: explain('clock-jitter') },
    { label: 'Interval jitter P99', value: ms(r.intervalJitter.p99), explanation: explain('interval-jitter') },
    { label: 'Tempo', value: `${r.bpm.toFixed(2)} BPM`, explanation: explain('tempo') },
  ];
  if (r.tempoAccuracy) {
    key.push({
      label: 'Tempo accuracy',
      value: r.tempoAccuracy.withinReference ? 'within the reference’s accuracy' : `${Math.round(r.tempoAccuracy.ppm)} ppm`,
      explanation: explain('tempo-accuracy'),
    });
  }
  if (r.dropped || r.extra) {
    key.push({ label: 'Dropped / extra pulses', value: `${r.dropped} / ${r.extra}`, explanation: 'Pulses that went missing or came twice; any of them makes the clock loose.' });
  }
  const more: [string, string][] = [
    ['Pulses', count(r.pulses)],
    ['Dropped pulses', String(r.dropped)],
    ['Extra pulses', String(r.extra)],
    ['Phase jitter P50', ms(r.phaseJitter.p50)],
    ['Phase jitter max', ms(r.phaseJitter.max)],
    ['Interval jitter P50', ms(r.intervalJitter.p50)],
    ['Interval jitter max', ms(r.intervalJitter.max)],
    // From the fitted tempo: on a 1 ms timestamp grid the median interval reads a whole number of ms.
    ['Pulse interval', r.bpm > 0 ? ms(60_000 / (r.bpm * 24)) : '–'],
  ];
  if (r.tempoAccuracy) more.push(['Tempo deviation', `${r.tempoAccuracy.ppm.toFixed(0)} ppm`]);
  return { key, more };
}

/** Key numbers (3–4, each explained) and the remaining numbers for the details table. */
export function numbersFor(result: TestResult): { key: KeyNumber[]; more: [string, string][] } {
  switch (result.test) {
    case 'clock-stability':
    case 'own-clock':
      return clockNumbers(result);
    case 'round-trip':
      return {
        key: [
          { label: 'Median round trip', value: ms(result.median), explanation: explain('latency-median') },
          { label: 'Spread (P99 − median)', value: ms(result.spread), explanation: explain('latency-spread') },
          { label: 'Lost', value: `${result.lost} of ${result.sent}`, explanation: 'Pings that never came back; they are kept out of the delay figures.' },
        ],
        more: [
          ['Pings sent', count(result.sent)],
          ['P99', ms(result.p99)],
          ['Min', ms(result.min)],
          ['Max', ms(result.max)],
          ['Unmatched messages', String(result.unmatched)],
          ['CC load', result.loadPerSecond ? `${result.loadPerSecond} per second` : 'off'],
        ],
      };
    case 'clock-follow': {
      const key: KeyNumber[] = [
        { label: 'Follow spread (P99 − P1)', value: ms(result.spread), explanation: explain('follow-spread') },
        { label: result.offsetFlagged ? 'Follow offset (flagged)' : 'Follow offset', value: ms(result.offset), explanation: explain('follow-offset') },
        { label: 'Start response', value: ms(result.startResponse), explanation: 'Time from Start to the first note.' },
      ];
      if (result.swingMs !== undefined) {
        key.push({
          label: 'Swing',
          value: `${result.swingMs > 0 ? '+' : ''}${ms(result.swingMs)}`,
          explanation: 'Every second 16th against the straight grid; offset and spread are measured without it.',
        });
      }
      if (result.tempoChangeBeats !== undefined) {
        key.push({
          label: 'Tempo change',
          value: result.tempoChangeBeats === null ? 'never settled' : `${result.tempoChangeBeats} beats`,
          explanation: 'Beats after the step from 120 to 125 BPM until the spread is back within acceptable.',
        });
      }
      return { key, more: [['Notes', count(result.notes)], ['Standard deviation', ms(result.sd)]] };
    }
    case 'drift':
      return {
        key: [
          { label: 'Mean offset (B against A)', value: ms(result.meanOffset), explanation: explain('drift-offset') },
          { label: 'Drift', value: `${result.trendMsPerMinute.toFixed(2)} ms/min`, explanation: explain('drift-trend') },
          { label: 'Spread (SD)', value: ms(result.sd), explanation: 'How much the offset between the two wobbles from beat to beat.' },
        ],
        more: [['Beats', count(result.beats)]],
      };
    case 'self-test': {
      const key: KeyNumber[] = [
        { label: 'Input precision', value: floorText(result.input.floorMs), explanation: 'The smallest time step incoming timestamps can show.' },
      ];
      if (result.output) key.push({ label: 'Output precision', value: floorText(result.output.floorMs), explanation: 'How far scheduled sends land from their planned time (P99), through the loopback.' });
      if (result.ownClock) key.push({ label: 'Own clock phase jitter P99', value: ms(result.ownClock.phaseJitter.p99), explanation: explain('clock-jitter') });
      const more: [string, string][] = [
        ['Clock step', ms(result.input.clockStepMs)],
        ['Input timestamps on a grid of', result.input.inputQuantumMs !== undefined ? ms(result.input.inputQuantumMs) : 'no grid found'],
        ['Cross-origin isolated', result.input.crossOriginIsolated ? 'yes' : 'no (timers may be coarser)'],
        ['Clock reads', count(result.input.samples)],
      ];
      if (result.output) more.push(['Output P50', ms(result.output.p50Ms)], ['Output max', ms(result.output.maxMs)], ['Output samples', count(result.output.samples)]);
      return { key, more };
    }
  }
}

export function samplesOf(result: TestResult): number {
  switch (result.test) {
    case 'clock-stability':
    case 'own-clock':
      return result.pulses;
    case 'round-trip':
      return result.sent;
    case 'clock-follow':
      return result.notes;
    case 'drift':
      return result.beats;
    case 'self-test':
      return result.output?.samples ?? result.input.eventSamples ?? result.input.steps;
  }
}

/** The one chart of the card, or none (a self-test without loopback). */
export function chartFor(result: TestResult): ChartSpec | null {
  const spec = chartSpec(result);
  return spec && spec.points.length > 0 ? spec : null;
}

function chartSpec(result: TestResult): ChartSpec | null {
  switch (result.test) {
    case 'clock-stability':
    case 'own-clock':
      return { kind: 'offset', points: result.residuals, yLabel: 'pulse offset (ms)' };
    case 'round-trip':
      return { kind: 'histogram', points: result.delays.map((d, i) => [i, d] as const), yLabel: 'round trip (ms)' };
    case 'clock-follow':
      return { kind: 'offset', points: result.offsets, yLabel: 'note offset (ms)' };
    case 'drift':
      return { kind: 'offset', points: result.offsets, yLabel: 'B against A (ms)' };
    case 'self-test':
      return result.ownClock ? { kind: 'offset', points: result.ownClock.residuals, yLabel: 'pulse offset (ms)' } : null;
  }
}

/** The chart as a table: medians per stretch of time, or histogram bins. */
export function chartTable(spec: ChartSpec): HTMLTableElement {
  if (spec.kind === 'histogram') {
    const bins = histogram(spec.points.map((p) => p[1]), 20);
    return h(
      'table',
      { class: 'data' },
      h('caption', {}, `Histogram of ${spec.yLabel}`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'From'), h('th', { scope: 'col' }, 'To'), h('th', { scope: 'col' }, 'Count'))),
      h('tbody', {}, ...bins.map((b) => h('tr', {}, h('td', { class: 'num' }, ms(b.from)), h('td', { class: 'num' }, ms(b.to)), h('td', { class: 'num' }, count(b.count))))),
    );
  }
  const rows = binnedMedian(spec.points, 20);
  return h(
    'table',
    { class: 'data' },
    h('caption', {}, `Median ${spec.yLabel} over time`),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Time'), h('th', { scope: 'col' }, 'Median'))),
    h('tbody', {}, ...rows.map(([x, y]) => h('tr', {}, h('td', { class: 'num' }, clockTime(x)), h('td', { class: 'num' }, ms(y))))),
  );
}

const kvTable = (rows: [string, string][], caption: string) =>
  h('table', { class: 'data kv-table' }, h('caption', {}, caption), h('tbody', {}, ...rows.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', { class: 'num' }, v)))));

const TRANSPORT_NAMES = { start: 'Start', stop: 'Stop', continue: 'Continue' } as const;

/** Seconds since the first pulse, to the millisecond: "12.345 s", negative before it; never "-0.000". */
function seconds(t: number): string {
  const s = (t / 1000).toFixed(3);
  return `${Number(s) === 0 ? (0).toFixed(3) : s} s`;
}

/**
 * A clock run's details beyond the numbers (Timing §6.1): the tempo per 10 s window with how far it moved,
 * and every Start, Stop and Continue with its time.
 */
export function clockDetails(run: Run): HTMLElement[] {
  const r = run.result;
  if (r.test !== 'clock-stability' && r.test !== 'own-clock') return [];
  const out: HTMLElement[] = [];
  const w = r.tempoWindows;
  if (w.length) {
    out.push(kvTable(w.map(([t, bpm]) => [`from ${clockTime(t)}`, `${bpm.toFixed(3)} BPM`]), 'Tempo per 10 s window'));
    if (w.length > 1) {
      const first = w[0]![1];
      const last = w[w.length - 1]![1];
      const ppm = ((last - first) / first) * 1e6;
      out.push(
        h(
          'p',
          { class: 'dim small drift-line' },
          `Drift: from ${first.toFixed(3)} to ${last.toFixed(3)} BPM between the first and the last window (${ppm >= 0 ? '+' : ''}${ppm.toFixed(0)} ppm).`,
        ),
      );
    }
  }
  if (run.raw?.kind === 'clock') {
    const t0 = run.raw.pulses[0] ?? 0;
    const log = run.raw.transport;
    out.push(
      log.length
        ? kvTable(log.map((e) => [TRANSPORT_NAMES[e.type], seconds(e.t - t0)]), 'Start, Stop and Continue (time since the first pulse)')
        : h('p', { class: 'dim small transport-none' }, 'No Start, Stop or Continue came in during the run.'),
    );
  }
  return out;
}

export interface ReportActions {
  runAgain?(): void;
  /** Open compare with this run picked. */
  compare?(): void;
  exportFile?(): void;
}

/** Renders the card; returns the element and a function that draws the chart once it is in the page. */
export function reportCard(run: Run, actions: ReportActions): { el: HTMLElement; drawChart: () => void } {
  const info = testInfo(run.test);
  const { key: allKey, more } = numbersFor(run.result);
  // Without a single sample the numbers are all zero and say nothing; the reason line explains instead.
  const key = samplesOf(run.result) > 0 ? allKey : [];
  const spec = chartFor(run.result);
  const chart = spec ? new Chart(`${info.name}: ${spec.kind === 'histogram' ? 'histogram' : 'over time'} of ${spec.yLabel}`, 180) : null;

  const head: (HTMLElement | null)[] = [];
  const j = run.judgement;
  if (run.result.test === 'self-test') {
    // The self-test's result is the precision floor; its own-clock part is judged like any clock, shown below it.
    const r = run.result;
    head.push(
      h('div', { class: 'verdict verdict-word precision num' }, ...(r.output ? [h('span', {}, `in  ${floorText(r.input.floorMs)}`), h('span', {}, `out ${floorText(r.output.floorMs)}`)] : [floorText(r.input.floorMs)])),
      h('p', { class: 'verdict-reason' }, r.output ? 'Precision floor of this setup, per direction. Every verdict is judged against it.' : 'Input precision floor of this setup. Connect a loopback to also measure output precision.'),
    );
    if (j) {
      const hl = verdictHeadline(j);
      head.push(
        h('p', { class: 'subverdict', 'data-verdict': j.verdict }, h('span', { class: 'dim' }, 'Timing’s own clock: '), hl.word, hl.qualifier ? ` (${hl.qualifier})` : ''),
        h('p', { class: 'dim small' }, j.reason),
        j.advice ? h('p', { class: 'advice' }, j.advice) : null,
      );
    }
  } else if (j) {
    const hl = verdictHeadline(j);
    head.push(
      h(
        'div',
        { class: 'verdict', 'data-verdict': j.verdict },
        h('span', { class: 'verdict-word' }, hl.word),
        hl.qualifier ? h('span', { class: 'stat' }, `(${hl.qualifier})`) : null,
      ),
      h('p', { class: 'verdict-reason' }, j.reason),
      h('p', { class: 'dim small' }, VERDICT_EXPLANATIONS[j.verdict]),
      j.advice ? h('p', { class: 'advice' }, j.advice) : null,
    );
  }

  const warnings: HTMLElement[] = [];
  if (run.hiddenDuringRun) warnings.push(h('div', { class: 'notice warn', role: 'note' }, h('strong', {}, HIDDEN_STATE.title + '. '), HIDDEN_STATE.checks.join(' ')));
  if (run.stoppedEarly) warnings.push(h('p', { class: 'notice' }, 'Stopped early: the run is marked short.'));

  const meta: [string, string][] = [
    ['Setup', run.setupName],
    ['Browser', run.browser],
    ['Precision', run.floor.outputMs !== undefined ? `in ${floorText(run.floor.inputMs)}, out ${floorText(run.floor.outputMs)}` : floorText(run.floor.inputMs)],
    ['Date', new Date(run.date).toLocaleString()],
    ['Duration', clockTime(run.durationMs)],
    ['Samples', count(samplesOf(run.result))],
  ];
  if (run.ports.input) meta.push(['Input', run.ports.input.name]);
  if (run.ports.inputB) meta.push(['Input B', run.ports.inputB.name]);
  if (run.ports.output) meta.push(['Output', run.ports.output.name]);

  const parts = j && j.parts.length > 1 ? kvTable(j.parts.map((p) => [p.measurement, p.result.reason]), 'Verdict parts (the worse one decides)') : null;

  const el = h(
    'section',
    { class: 'report', 'aria-label': 'Report card', 'aria-live': 'polite' },
    h('h2', {}, info.name),
    ...head,
    ...warnings,
    h(
      'dl',
      { class: 'keynums' },
      ...key.map((k) => h('div', { class: 'keynum' }, h('dt', {}, k.label), h('dd', { class: 'num big-num' }, k.value), h('dd', { class: 'dim small' }, k.explanation))),
    ),
    chart ? chart.canvas : null,
    h(
      'details',
      { class: 'details' },
      h('summary', {}, 'Details'),
      spec ? chartTable(spec) : null,
      kvTable(more, 'Other numbers'),
      ...clockDetails(run),
      parts,
    ),
    h('dl', { class: 'meta' }, ...meta.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h(
      'div',
      { class: 'btnrow noprint' },
      actions.runAgain ? h('button', { class: 'btn', type: 'button', onclick: () => actions.runAgain!() }, 'Run again') : null,
      actions.compare ? h('button', { id: 'report-compare', class: 'btn', type: 'button', onclick: () => actions.compare!() }, 'Compare') : null,
      actions.exportFile ? h('button', { class: 'btn', type: 'button', onclick: () => actions.exportFile!() }, 'Export') : null,
    ),
  );
  return { el, drawChart: () => spec && chart?.draw(spec) };
}
