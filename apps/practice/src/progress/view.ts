/**
 * The Progress view (proposal §10, §12): the line, score over takes as a chart with a table beside it (Core spec §7),
 * the best take per tempo, the takes kept in full with replay and exports, and what is saved in this browser.
 */
import { h } from '@miditools/ui';
import { VERDICT_LABELS, pushPullText } from '../take/report';
import { bestPerTempo, progressLine, tempoShade } from './line';
import type { FullTake, PieceHistory, TakeSummary } from './record';

const SVG = 'http://www.w3.org/2000/svg';
function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...kids: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}

const score = (x: number | null) => (x === null ? '–' : String(Math.round(x)));
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** Fill of a chart point at a tempo %: the data colour, lighter for slower takes. */
const shadeFill = (tempoPct: number) => `color-mix(in srgb, var(--data), var(--text) ${Math.round(tempoShade(tempoPct) * 100)}%)`;
/** "Take 3", "Take 3 · pass 2", with "wait" for wait mode. */
export const takeName = (n: number, t: Pick<TakeSummary, 'pass' | 'wait' | 'partial'>) => `Take ${n}${t.pass !== null ? ` · pass ${t.pass}` : ''}${t.wait ? ' · wait' : ''}${t.partial ? ' · stopped early' : ''}`;

/** Score over takes: x is the take's number, y its score; wait-mode takes are squares. */
export function progressChart(takes: readonly TakeSummary[]): SVGSVGElement {
  const W = 600;
  const H = 180;
  const L = 32;
  const R = 12;
  const T = 10;
  const B = 24;
  const xs = (i: number) => (takes.length <= 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (takes.length - 1));
  const ys = (v: number) => T + (1 - v / 100) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, id: 'progress-chart', role: 'img', 'aria-label': `Score over ${takes.length} takes; the table below has the same figures.` });
  for (const v of [0, 50, 100]) {
    svg.append(s('line', { x1: L, x2: W - R, y1: ys(v), y2: ys(v), class: 'pc-grid' }), s('text', { x: L - 6, y: ys(v) + 4, class: 'pc-label', 'text-anchor': 'end' }, String(v)));
  }
  const scored = takes.map((t, i) => ({ t, i })).filter((p) => p.t.score !== null);
  if (scored.length > 1) svg.append(s('polyline', { points: scored.map((p) => `${xs(p.i)},${ys(p.t.score!)}`).join(' '), class: 'pc-line' }));
  const step = Math.max(1, Math.ceil(takes.length / 10));
  takes.forEach((t, i) => {
    if (i % step === 0 || i === takes.length - 1) svg.append(s('text', { x: xs(i), y: H - 6, class: 'pc-label', 'text-anchor': 'middle' }, String(i + 1)));
    if (t.score === null) return;
    const title = s('title', {}, `${takeName(i + 1, t)}: ${score(t.score)} at ${t.tempoPct}%`);
    const style = `fill: ${shadeFill(t.tempoPct)}`;
    const mark = t.wait
      ? s('rect', { x: xs(i) - 4.5, y: ys(t.score) - 4.5, width: 9, height: 9, class: 'pc-point', style, 'data-tempo': t.tempoPct }, title)
      : s('circle', { cx: xs(i), cy: ys(t.score), r: 5, class: 'pc-point', style, 'data-tempo': t.tempoPct }, title);
    svg.append(mark);
  });
  return svg;
}

/** The legend of the tempo shading, with the tempos present. */
function shadeLegend(takes: readonly TakeSummary[]): HTMLElement {
  const tempos = [...new Set(takes.map((t) => t.tempoPct))].sort((a, b) => b - a).slice(0, 5);
  return h(
    'p',
    { class: 'pc-legend small dim' },
    'Lighter points are slower takes:',
    ...tempos.map((p) => h('span', { class: 'pc-key' }, h('span', { class: 'pc-swatch', style: `background: ${shadeFill(p)}`, 'aria-hidden': 'true' }), `${p}%`)),
    takes.some((t) => t.wait) ? h('span', { class: 'pc-key' }, h('span', { class: 'pc-swatch sq', 'aria-hidden': 'true' }), 'wait mode') : null,
  );
}

function takesTable(takes: readonly TakeSummary[]): HTMLElement {
  return h(
    'table',
    { class: 'data', id: 'progress-table' },
    h('caption', {}, 'Every take'),
    h('thead', {}, h('tr', {}, ...['Take', 'Date', 'Speed', 'Score', 'Notes', 'Timing', 'Push/pull', 'Spread'].map((c) => h('th', { scope: 'col' }, c)))),
    h(
      'tbody',
      {},
      ...takes.map((t, i) =>
        h(
          'tr',
          {},
          h('th', { scope: 'row' }, takeName(i + 1, t)),
          h('td', {}, when(t.date)),
          h('td', { class: 'num' }, `${t.tempoPct}%`),
          h('td', { class: 'num' }, score(t.score)),
          h('td', { class: 'num' }, t.notesPct === null ? '–' : `${Math.round(t.notesPct)}%`),
          h('td', {}, t.verdict ? VERDICT_LABELS[t.verdict] : '–'),
          h('td', { class: 'num' }, pushPullText(t.pushPullMs)),
          h('td', { class: 'num' }, t.spreadMs === null ? '–' : `${t.spreadMs.toFixed(1)} ms`),
        ),
      ),
    ),
  );
}

function bestTable(takes: readonly TakeSummary[]): HTMLElement {
  const index = new Map(takes.map((t, i) => [t, i + 1]));
  return h(
    'table',
    { class: 'data', id: 'progress-best' },
    h('caption', {}, 'Best take per speed'),
    h('thead', {}, h('tr', {}, ...['Speed', 'Best', 'Take', 'Takes'].map((c) => h('th', { scope: 'col' }, c)))),
    h(
      'tbody',
      {},
      ...bestPerTempo(takes).map((b) =>
        h('tr', {}, h('th', { scope: 'row', class: 'num' }, `${b.tempoPct}%${b.mode === 'timing' ? ' groove' : ''}${b.wait ? ' wait' : ''}`), h('td', { class: 'num' }, score(b.best.score)), h('td', {}, `${takeName(index.get(b.best)!, b.best)}, ${when(b.best.date)}`), h('td', { class: 'num' }, String(b.takes))),
      ),
    ),
  );
}

export interface TakeActions {
  replay(t: FullTake): void;
  /** Adds the export and shelf buttons of a kept take to `cell`. */
  exports(t: FullTake, name: string, cell: HTMLElement): void;
}

/** The summary section: line, chart with legend and table, best per tempo, and the kept takes with their actions. */
export function progressSection(history: PieceHistory | null, full: readonly FullTake[], act: TakeActions): HTMLElement[] {
  const takes = history?.takes ?? [];
  if (!takes.length) return [h('p', { class: 'dim', id: 'progress-line' }, 'No takes of this piece yet. Every take you play is kept here, in this browser.')];
  const number = new Map(takes.map((t, i) => [t.id, i + 1]));
  const kept = [...full].reverse();
  return [
    h('p', { class: 'line', id: 'progress-line' }, progressLine(takes)),
    h('div', { class: 'pc-wrap' }, progressChart(takes)),
    shadeLegend(takes),
    h('details', { class: 'pc-table' }, h('summary', {}, 'Takes as a table'), takesTable(takes)),
    bestTable(takes),
    h('h3', {}, `Kept in full (last ${kept.length})`),
    h(
      'ul',
      { class: 'kept', id: 'progress-kept' },
      ...kept.map((t) => {
        const n = number.get(t.id) ?? 0;
        const sum = takes.find((x) => x.id === t.id);
        const cell = h('span', { class: 'kept-actions' }, h('button', { class: 'btn small-btn', type: 'button', onclick: () => act.replay(t) }, 'Replay'));
        act.exports(t, takeName(n, t), cell);
        return h('li', { 'data-take': t.id }, h('span', { class: 'kept-name' }, takeName(n, t)), h('span', { class: 'dim small num' }, `${t.tempoPct}% · ${score(sum?.score ?? null)} · ${when(t.date)}`), cell);
      }),
    ),
  ];
}
