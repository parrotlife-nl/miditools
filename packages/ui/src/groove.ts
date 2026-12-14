/** Groove strips: one strip of steps per row (a drum voice), with velocity bars and timing ticks per step. */
import { h } from './dom';
import './groove.css';

export interface GrooveRow {
  id: string;
  label: string;
  /** Tooltip on the row name. */
  title?: string;
  /** Velocity per step (null: no hit there); null for the whole row when there is no velocity data (Practice). */
  velocity: (number | null)[] | null;
  /** Timing offset per step in ms, negative = early; null: no timing there. */
  offsetMs: (number | null)[];
  /** Hits counted per step (null: no count there); null for the whole row when there are no counts. */
  hits: (number | null)[] | null;
}

export interface GrooveStripOptions {
  steps: number;
  /** Steps that start a beat (0-based). */
  beats: number[];
  rows: GrooveRow[];
  show: 'velocity' | 'timing' | 'both';
  /**
   * Visible signed ms per step, so timing isn't only in the labels: 'row' one number per cell; 'staggered' odd steps
   * on a first line and even steps on a second, each number two cells wide, for strips whose cells are too narrow.
   */
  numbers: 'none' | 'row' | 'staggered';
  /** One label per step, used in the zone labels and the table's column headers; null: "Step n". */
  stepLabels: string[] | null;
  /** The hidden table's caption and the header of its first column (the row names). */
  table: { caption: string; rowHeader: string };
  /** A step whose |offset| is beyond it is marked `out`; null: no tolerance. */
  toleranceMs: number | null;
  /** Text shown when there are no rows. */
  empty: string;
  /** Hover or focus on a step with hits; null when nothing points any more. */
  onPoint?: (p: { row: string; step: number } | null) => void;
}

const CELL = 20;
const ROW = 22;
/** The offset that puts the tick at the cell edge. */
const EDGE_MS = 30;
const SVGNS = 'http://www.w3.org/2000/svg';

const CAPTIONS: Record<GrooveStripOptions['show'], string> = {
  timing: 'Tick left of centre: early; right: late (±30 ms at the edge).',
  velocity: 'Bar height: average velocity on that step.',
  both: 'Bars: velocity · tick: early (left) or late (right).',
};

const fixed = (v: number) => v.toFixed(0);
/** Rounded and signed: "+48", "−12"; zero is "±0" in labels and "0" on screen. */
const signedMs = (v: number, zero: string) => {
  const r = Math.round(v);
  return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : zero;
};
const present = (v: number | null | undefined): v is number => v !== null && v !== undefined;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

type Point = { row: string; step: number };

/** Row ids key the zones (data-key); two rows with one id would answer for each other. */
function check({ rows, steps, stepLabels }: GrooveStripOptions) {
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.id)) throw new Error(`GrooveStrip: row id "${r.id}" is used by more than one row`);
    seen.add(r.id);
  }
  if (stepLabels && stepLabels.length !== steps) {
    throw new Error(`GrooveStrip: stepLabels has ${stepLabels.length} labels for ${steps} steps`);
  }
}

const hitsText = (n: number) => (n === 1 ? '1 hit' : `${n} hits`);

export class GrooveStrip {
  private opts: GrooveStripOptions;
  /** The zone in the tab order: the last one focused, kept across updates. */
  private tabStop: string | null = null;
  /** The zone whose hover or focus set the current point. */
  private pointing: SVGElement | null = null;
  /** The zone under the pointer, and the focused zone: the point stays while either still holds it. */
  private hovered: SVGElement | null = null;
  private focused: SVGElement | null = null;
  private readonly points = new WeakMap<SVGElement, Point>();
  /** Removing a focused node may fire blur; while rebuilding that is not the user letting go. */
  private building = false;
  private dead = false;

  private readonly onKey = (e: KeyboardEvent) => this.moveFocus(e);
  private readonly onFocusIn = (e: FocusEvent) => {
    const key = (e.target as SVGElement | null)?.dataset?.key;
    if (key) this.tabStop = key;
  };

  readonly test = {
    zone: (row: string, step: number): Element | null => this.zoneByKey(`${row}|${step}`) ?? null,
    key: (k: string) => {
      const active = document.activeElement;
      const target = active && this.el.contains(active) ? active : this.el.querySelector('.zone[tabindex="0"]');
      target?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    },
    hover: (row: string, step: number) => {
      this.zoneByKey(`${row}|${step}`)?.dispatchEvent(new Event('pointerenter'));
    },
  };

  constructor(
    private readonly el: HTMLElement,
    opts: GrooveStripOptions,
  ) {
    check(opts);
    this.opts = opts;
    el.classList.add('mt-groove');
    el.addEventListener('keydown', this.onKey);
    el.addEventListener('focusin', this.onFocusIn);
    this.render();
  }

  update(opts: GrooveStripOptions): void {
    if (this.dead) return;
    check(opts);
    this.opts = opts;
    this.render();
  }

  destroy(): void {
    if (this.dead) return;
    this.building = true;
    this.dead = true;
    this.el.removeEventListener('keydown', this.onKey);
    this.el.removeEventListener('focusin', this.onFocusIn);
    this.el.replaceChildren();
    this.el.classList.remove('mt-groove');
    this.pointing = null;
    this.hovered = null;
    this.focused = null;
  }

  private emit(p: Point | null) {
    if (!this.dead && !this.building) this.opts.onPoint?.(p);
  }

  /** After leaving or blurring a zone: the point moves to the zone still focused or hovered, or is let go. */
  private settle() {
    const next = this.focused ?? this.hovered;
    if (next === this.pointing) return;
    this.pointing = next;
    this.emit(next ? (this.points.get(next) ?? null) : null);
  }

  private zones(): SVGElement[] {
    return [...this.el.querySelectorAll<SVGElement>('.zone')];
  }

  private zoneByKey(key: string): SVGElement | undefined {
    return this.zones().find((z) => z.dataset.key === key);
  }

  /**
   * The new zones are new nodes: focus moves to the one with the same key, and a point set by a zone that is gone is
   * let go (removing a node fires no pointerleave, and blur is muted while building).
   */
  private render() {
    const active = document.activeElement;
    const focusKey = active && this.el.contains(active) ? ((active as SVGElement).dataset?.key ?? null) : null;
    const pointKey = this.pointing && this.el.contains(this.pointing) ? (this.pointing.dataset.key ?? null) : null;
    const hoverKey = this.hovered && this.el.contains(this.hovered) ? (this.hovered.dataset.key ?? null) : null;
    this.building = true;
    try {
      this.build();
    } finally {
      this.building = false;
    }
    const zones = this.zones();
    (zones.find((z) => z.dataset.key === this.tabStop) ?? zones[0])?.setAttribute('tabindex', '0');
    const again = focusKey === null ? undefined : zones.find((z) => z.dataset.key === focusKey);
    const pointed = pointKey === null ? undefined : zones.find((z) => z.dataset.key === pointKey);
    this.hovered = (hoverKey === null ? undefined : zones.find((z) => z.dataset.key === hoverKey)) ?? null;
    // Focusing the new node below sets it again.
    this.focused = null;
    if (pointKey !== null && !pointed) {
      this.pointing = null;
      this.emit(null);
    } else if (pointed) this.pointing = pointed;
    if (again) again.focus();
  }

  private build() {
    const { beats, rows, show, numbers, toleranceMs, empty } = this.opts;
    this.el.replaceChildren();
    if (!rows.length) {
      this.el.append(h('p', { class: 'mt-groove-empty' }, empty));
      return;
    }
    const beatSet = new Set(beats);
    const isOut = (off: number | null | undefined) => toleranceMs !== null && present(off) && Math.abs(off) > toleranceMs;
    this.el.append(
      h(
        'div',
        { class: 'strips' },
        rows.map((r) =>
          h(
            'div',
            { class: 'srow' },
            h('span', { class: 'sname', title: r.title }, r.label),
            this.strip(r, beatSet, isOut),
            numbers === 'none' || show === 'velocity' ? null : this.numberRows(r, isOut),
          ),
        ),
      ),
      h('p', { class: 'mt-groove-caption' }, CAPTIONS[show]),
      this.table(),
    );
  }

  private strip(r: GrooveRow, beats: Set<number>, isOut: (off: number | null | undefined) => boolean): SVGSVGElement {
    const { steps, show, toleranceMs } = this.opts;
    const g = svg('svg', { class: 'strip', viewBox: `0 0 ${steps * CELL} ${ROW}`, preserveAspectRatio: 'none', role: 'group', 'aria-label': `${r.label}: steps with hits` });
    for (let i = 0; i < steps; i++) {
      const x = i * CELL;
      const vel = r.velocity?.[i];
      const off = r.offsetMs[i];
      const out = isOut(off);
      g.append(svg('rect', { class: ['cell', beats.has(i) ? 'beat' : '', out ? 'out' : ''].filter(Boolean).join(' '), x: x + 1, y: 1, width: CELL - 2, height: ROW - 2 }));
      if (!present(vel) && !present(off)) continue;
      if (show !== 'timing' && present(vel)) {
        const hgt = Math.max(2, (vel / 127) * (ROW - 4));
        g.append(svg('rect', { class: 'vel', x: x + 4, y: ROW - 2 - hgt, width: CELL - 8, height: hgt }));
      }
      if (show !== 'velocity' && present(off)) {
        // Clamped at the cell edge; the real value stays in the label and the visible number.
        const cx = x + CELL / 2 + Math.max(-1, Math.min(1, off / EDGE_MS)) * (CELL / 2 - 1);
        g.append(svg('rect', { class: out ? 'off out' : 'off', x: (cx - 1).toFixed(1), y: 1, width: 2, height: ROW - 2 }));
      }
      const timing = present(off) ? `${signedMs(off, '±0')} ms` : 'no timing';
      const velPart = present(vel) ? `velocity ${fixed(vel)}, ` : '';
      const outside = out ? `, outside ±${toleranceMs} ms` : '';
      const n = r.hits?.[i];
      const hits = present(n) ? `, ${hitsText(n)}` : '';
      // One zone in the strip set is in the tab order; the arrow keys move between them (roving tabindex).
      const zone = svg('rect', {
        class: out ? 'zone out' : 'zone',
        'data-step': i,
        'data-key': `${r.id}|${i}`,
        tabindex: '-1',
        role: 'img',
        'aria-label': `${r.label}, ${this.stepName(i, 'step')}: ${velPart}${timing}${outside}${hits}`,
        x,
        y: 0,
        width: CELL,
        height: ROW,
      });
      const point = { row: r.id, step: i };
      this.points.set(zone, point);
      const on = () => {
        this.pointing = zone;
        this.emit(point);
      };
      zone.addEventListener('pointerenter', () => {
        this.hovered = zone;
        on();
      });
      zone.addEventListener('focus', () => {
        this.focused = zone;
        on();
      });
      zone.addEventListener('pointerleave', () => {
        if (this.building) return;
        if (this.hovered === zone) this.hovered = null;
        this.settle();
      });
      zone.addEventListener('blur', () => {
        if (this.building) return;
        if (this.focused === zone) this.focused = null;
        this.settle();
      });
      g.append(zone);
    }
    return g;
  }

  private stepName(i: number, word: string): string {
    return this.opts.stepLabels?.[i] ?? `${word} ${i + 1}`;
  }

  /**
   * HTML, not SVG text: the strip is stretched (preserveAspectRatio none), which would distort the digits.
   * Staggered: steps 1, 3, 5… on the first line and 2, 4, 6… on the second, each placed in its own grid column; the CSS
   * widens each number to two cells less --s1 (negative margins), centred on its step, so neighbours on a line keep a
   * --s1 gap.
   */
  private numberRows(r: GrooveRow, isOut: (off: number | null | undefined) => boolean): HTMLElement[] {
    const { steps, numbers } = this.opts;
    const num = (i: number, place: boolean) => {
      const off = r.offsetMs[i];
      return h(
        'span',
        { class: isOut(off) ? 'num out' : 'num', 'data-step': i, style: place ? `grid-column: ${i + 1}` : undefined },
        present(off) ? signedMs(off, '0') : '',
      );
    };
    const line = (cls: string, nums: HTMLElement[]) =>
      h('div', { class: cls, 'aria-hidden': 'true', style: `grid-template-columns: repeat(${steps}, minmax(0, 1fr))` }, nums);
    const all = Array.from({ length: steps }, (_, i) => i);
    if (numbers === 'row') return [line('nums', all.map((i) => num(i, false)))];
    return [0, 1].map((parity) => line('nums stagger', all.filter((i) => i % 2 === parity).map((i) => num(i, true))));
  }

  private table(): HTMLTableElement {
    const { steps, rows, table } = this.opts;
    const cell = (r: GrooveRow, i: number) => {
      const vel = r.velocity?.[i];
      const off = r.offsetMs[i];
      if (!present(vel) && !present(off)) return '–';
      const ms = present(off) ? signedMs(off, '±0') : '–';
      const n = r.hits?.[i];
      const hits = present(n) ? `, ${hitsText(n)}` : '';
      return (r.velocity === null ? ms : `${present(vel) ? fixed(vel) : '–'} / ${ms}`) + hits;
    };
    return h(
      'table',
      { class: 'sr-only' },
      h('caption', {}, table.caption),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, table.rowHeader), Array.from({ length: steps }, (_, i) => h('th', { scope: 'col' }, this.stepName(i, 'Step'))))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.label), Array.from({ length: steps }, (_, i) => h('td', {}, cell(r, i)))))),
    );
  }

  /** Left and right along a strip, Home and End to its ends, up and down to the nearest step of the next strip. */
  private moveFocus(e: KeyboardEvent) {
    const zone = (e.target as Element).closest?.('.zone');
    if (!(zone instanceof SVGElement)) return;
    const rows = [...this.el.querySelectorAll('.strip')].map((r) => [...r.querySelectorAll<SVGElement>('.zone')]).filter((r) => r.length);
    const r = rows.findIndex((row) => row.includes(zone));
    if (r < 0) return;
    const i = rows[r].indexOf(zone);
    const step = (z: SVGElement) => Number(z.dataset.step);
    let next: SVGElement | undefined;
    if (e.key === 'ArrowRight') next = rows[r][i + 1];
    else if (e.key === 'ArrowLeft') next = rows[r][i - 1];
    else if (e.key === 'Home') next = rows[r][0];
    else if (e.key === 'End') next = rows[r].at(-1);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const row = rows[r + (e.key === 'ArrowDown' ? 1 : -1)];
      next = row?.reduce((a, z) => (Math.abs(step(z) - step(zone)) < Math.abs(step(a) - step(zone)) ? z : a));
    } else return;
    // The arrows would scroll the page otherwise.
    e.preventDefault();
    if (!next || next === zone) return;
    zone.setAttribute('tabindex', '-1');
    next.setAttribute('tabindex', '0');
    next.focus();
  }
}
