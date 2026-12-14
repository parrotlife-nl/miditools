/**
 * The groove strip (proposal §6.1, §10): timing per step of the bar, per voice. Local stand-in for `@miditools/ui`'s
 * groove strip, written as if it lived there: it draws figures it is given and computes nothing about a take.
 *
 * A table, so a screen reader walks it by step and voice: one column per voice, one row per step. Early or late is
 * told by the sign of the number and the side of the tick, never by colour alone; a step beyond the tolerance is
 * in bold. A step without hits is empty.
 */
import { h } from '@miditools/ui';
import './groovestrip.css';

export interface GrooveStripStep {
  /** As counted: "1", "1e", "1&", "1a", or "1 trip", "1 let". */
  label: string;
  /** The first step of a beat. */
  beat: boolean;
}

export interface GrooveStripVoice {
  id: string;
  label: string;
  /** Mean offset per step, ms, positive = late; null on a step without hits. */
  offsets: (number | null)[];
  /** Hits per step. */
  hits: number[];
}

export interface GrooveStripOptions {
  steps: readonly GrooveStripStep[];
  voices: readonly GrooveStripVoice[];
  /** Offsets within ±tolerance are plain; beyond it, bold. The tick's track spans ±2 × tolerance. */
  toleranceMs: number;
  caption?: string;
}

/** "+12", "−8", "0": rounded to whole ms, with a real minus sign. */
export function signedMs(ms: number): string {
  const r = Math.round(ms);
  return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : '0';
}

/** What a screen reader says for one step of one voice. */
export function stepText(offset: number | null, hits: number): string {
  if (offset === null || !hits) return 'no hits';
  const r = Math.round(offset);
  const lean = r > 0 ? `${r} ms late` : r < 0 ? `${-r} ms early` : 'on time';
  return `${lean}, ${hits} ${hits === 1 ? 'hit' : 'hits'}`;
}

/** Draws the strip into `el`, replacing what was there. */
export function grooveStrip(el: HTMLElement, o: GrooveStripOptions): void {
  const tol = o.toleranceMs;
  const cell = (v: GrooveStripVoice, i: number) => {
    const off = v.offsets[i] ?? null;
    const n = v.hits[i] ?? 0;
    if (off === null || !n) return h('td', { 'data-voice': v.id, 'data-step': i + 1 }, h('span', { class: 'sr-only' }, stepText(null, 0)));
    const out = Math.abs(off) > tol;
    const pos = 50 + Math.max(-1, Math.min(1, off / (2 * tol))) * 50;
    return h(
      'td',
      { class: out ? 'num gs-out' : 'num', 'data-voice': v.id, 'data-step': i + 1, 'data-ms': String(Math.round(off)), 'data-hits': String(n) },
      h(
        'span',
        { class: 'gs-cell', 'aria-hidden': 'true' },
        h('span', { class: 'gs-track' }, h('span', { class: 'gs-tick', style: `left:${pos.toFixed(1)}%` })),
        h('span', { class: 'gs-ms' }, signedMs(off)),
        h('span', { class: 'gs-hits' }, `×${n}`),
      ),
      h('span', { class: 'sr-only' }, stepText(off, n)),
    );
  };
  el.replaceChildren(
    h(
      'div',
      { class: 'groove-strip-wrap' },
      h(
        'table',
        { class: 'groove-strip' },
        h('caption', {}, o.caption ?? 'Groove: timing per step'),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Step'), ...o.voices.map((v) => h('th', { scope: 'col' }, v.label)))),
        h(
          'tbody',
          {},
          ...o.steps.map((s, i) => h('tr', { class: s.beat ? 'gs-beat' : null }, h('th', { scope: 'row' }, s.label), ...o.voices.map((v) => cell(v, i)))),
        ),
      ),
    ),
    h(
      'p',
      { class: 'small dim' },
      `Mean offset of each voice's hits on each step of the bar, in ms, with the number of hits: + is late (tick right of centre), − early (tick left). Bold: beyond ±${Math.round(tol)} ms.`,
    ),
  );
}
