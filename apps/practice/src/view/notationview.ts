/**
 * The notation view on screen (proposal §7.2): the part engraved by `notation` on one long line of paper, a cursor
 * on the shared timeline, each written note coloured by the grade `Transport.frame()` gives it with a mark below,
 * early/late ticks above, and wrong notes as small grey noteheads. It reads frames; it never decides a grade.
 */
import { msToTick } from '@miditools/core';
import { loadEngraver, type ScoreModel } from '@miditools/notation';
import type { Frame, LiveStatus, ViewNote } from '../transport';
import type { Role, Song } from '../song';
import {
  NOTATION_MARK,
  anchorsFrom,
  keyPlace,
  notationFallback,
  partScore,
  placeNotes,
  scoreLayout,
  scrollFor,
  timingTick,
  worstStatus,
  xAt,
  type Anchor,
  type ScoreLayout,
} from './notation';

const NS = 'http://www.w3.org/2000/svg';
/** Screen px per unit of Verovio's outer viewBox: a staff space of about 11 px. */
const PX_PER_UNIT = 1.5;
/** Room under the system for the grade marks, px. */
const MARK_ROW_PX = 24;

type State =
  | { kind: 'empty' }
  /** Not engraved because a take runs: engraving blocks the main thread the take's timing runs on. */
  | { kind: 'waiting' }
  | { kind: 'loading' }
  | { kind: 'fallback'; reason: string }
  | { kind: 'ready' };

interface Placed {
  /** `data-id` of the written note. */
  id: string;
  el: Element | null;
  status: LiveStatus;
  tick: 'early' | 'late' | null;
  mark: SVGGElement | null;
}

interface Geometry {
  anchors: Anchor[];
  width: number;
  height: number;
  /** Per staff: y of the bottom line and the distance between lines, px in the paper. */
  staves: { bottom: number; space: number }[];
  /** Per written note id: centre x and top y of its notehead. */
  heads: Map<string, { x: number; top: number }>;
  /** The scroller's visible and full width, px: read once per layout, as reading them after drawing forces one. */
  viewWidth: number;
  contentWidth: number;
}

const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

export class NotationView {
  readonly el: HTMLElement;
  private scroller: HTMLElement;
  private paper: HTMLElement;
  private overlay: SVGSVGElement;
  private marks: SVGGElement;
  private extrasG: SVGGElement;
  private cursor: SVGLineElement;
  private state: State = { kind: 'empty' };
  private layout: ScoreLayout | null = null;
  /** Written note per part note, keyed `${t}|${key}` of the view note. */
  private placeOf = new Map<string, Placed>();
  private placed = new Map<string, Placed>();
  private geo: Geometry | null = null;
  private extrasSig = '';
  private build = 0;
  /** Called when an engraving finishes (or fails), so the page can paint again. */
  onChange: () => void = () => {};
  /** Whether a take runs: then nothing is engraved (it waits, `waiting`) until `prepare` is called again. */
  busy: () => boolean = () => false;

  constructor() {
    this.overlay = svg('svg', { class: 'nt-overlay', 'aria-hidden': 'true' });
    this.marks = svg('g', { class: 'nt-marks' });
    this.extrasG = svg('g', { class: 'nt-extras' });
    this.cursor = svg('line', { class: 'nt-cursor', id: 'nt-cursor' });
    this.overlay.append(this.marks, this.extrasG, this.cursor);
    this.paper = document.createElement('div');
    this.paper.className = 'nt-paper';
    this.scroller = document.createElement('div');
    this.scroller.className = 'nt-scroll';
    this.scroller.append(this.paper);
    this.el = document.createElement('div');
    this.el.id = 'notation';
    this.el.setAttribute('role', 'img');
    this.el.setAttribute('aria-label', 'Notation of the part you play');
    this.el.append(this.scroller);
  }

  /** Why falling notes show instead, or null. */
  get fallback(): string | null {
    return this.state.kind === 'fallback' ? this.state.reason : null;
  }

  get ready(): boolean {
    return this.state.kind === 'ready';
  }

  get loading(): boolean {
    return this.state.kind === 'loading';
  }

  /** Engraving waits for the take to end. */
  get waiting(): boolean {
    return this.state.kind === 'waiting';
  }

  /** Forget the engraved part (another file or other rows played). */
  clear() {
    this.build++;
    this.state = { kind: 'empty' };
    this.layout = null;
    this.placeOf.clear();
    this.placed.clear();
    this.geo = null;
    this.extrasSig = '';
    this.extrasG.replaceChildren();
    this.marks.replaceChildren();
    this.paper.replaceChildren();
    this.el.dataset.staff = '';
  }

  get empty(): boolean {
    return this.state.kind === 'empty';
  }

  /** Engrave the part you play; on any failure the view says why and the page shows falling notes. */
  async prepare(song: Song | null, roles: Readonly<Record<string, Role>>, drums: boolean, part: readonly ViewNote[]) {
    this.clear();
    const build = this.build;
    const notes = part.filter((n) => n.id !== null).length;
    const early = notationFallback({ song: !!song, notes });
    if (early || !song) return this.fail(early ?? '');
    if (this.busy()) return this.wait();
    this.state = { kind: 'loading' };
    this.onChange();
    let score: ScoreModel;
    let page: string;
    try {
      const engraver = await loadEngraver();
      if (build !== this.build) return;
      // A take may have started while the engraver loaded.
      if (this.busy()) return this.wait();
      score = partScore(song, roles, drums);
      page = engraver.render(score, { pageSize: 'A4', view: 'scroll' }).pages[0] ?? '';
      if (!page) throw new Error('the engraver returned no page.');
    } catch (err) {
      if (build !== this.build) return;
      return this.fail(notationFallback({ song: true, notes, error: err instanceof Error ? err.message : String(err) })!);
    }
    const layout = scoreLayout(score, song.tempo);
    const ids = placeNotes(
      part.map((n) => ({ tick: msToTick(n.t, song.tempo), key: n.key })),
      layout,
    );
    const placedCount = part.filter((n, i) => n.id !== null && ids[i] !== null).length;
    const why = notationFallback({ song: true, notes, placed: placedCount });
    if (why) return this.fail(why);
    this.layout = layout;
    this.paper.innerHTML = page;
    const root = this.paper.querySelector('svg');
    const vb = root?.viewBox.baseVal;
    if (root && vb) {
      root.setAttribute('width', String(Math.round(vb.width * PX_PER_UNIT)));
      root.setAttribute('height', String(Math.round(vb.height * PX_PER_UNIT)));
      root.classList.add('nt-score');
    }
    this.paper.append(this.overlay);
    part.forEach((n, i) => {
      const id = ids[i];
      if (n.id === null || id === null) return;
      let p = this.placed.get(id);
      if (!p) this.placed.set(id, (p = { id, el: this.paper.querySelector(`[data-id="${id}"]`), status: 'pending', tick: null, mark: null }));
      this.placeOf.set(`${n.t}|${n.key}`, p);
    });
    this.el.dataset.staff = layout.drum ? 'drum' : layout.clefs.length > 1 ? 'grand' : 'single';
    this.state = { kind: 'ready' };
    this.onChange();
  }

  private wait() {
    this.state = { kind: 'waiting' };
    this.onChange();
  }

  private fail(reason: string) {
    this.state = { kind: 'fallback', reason };
    this.onChange();
  }

  /** Positions on the paper, read once the engraving is laid out and visible. */
  private measure(): Geometry | null {
    const root = this.paper.querySelector('svg.nt-score');
    if (!root || !this.layout || !this.el.offsetParent) return null;
    const base = this.paper.getBoundingClientRect();
    if (!base.width) return null;
    const rel = (r: DOMRect) => ({ left: r.left - base.left, top: r.top - base.top, right: r.right - base.left, bottom: r.bottom - base.top });
    const points: Anchor[] = [];
    for (const e of this.layout.events) {
      const el = this.paper.querySelector(`[data-id="${e.id}"]`);
      if (!el) continue;
      const head = el.querySelector('.notehead') ?? el;
      const r = rel(head.getBoundingClientRect());
      if (r.right > r.left) points.push({ ms: e.ms, x: (r.left + r.right) / 2 });
    }
    // Barlines anchor bar ends, so the cursor runs through a held note's bar at the bar's pace.
    const measures = [...this.paper.querySelectorAll('g.measure')];
    measures.forEach((m, i) => {
      const r = rel(m.getBoundingClientRect());
      const end = this.layout!.barMs[i + 1];
      if (end !== undefined && r.right > r.left) points.push({ ms: end, x: r.right });
    });
    const staves: Geometry['staves'] = [];
    const first = measures[0];
    for (const st of first ? [...first.querySelectorAll(':scope > g.staff')] : []) {
      const ys = [...st.querySelectorAll(':scope > path')].map((p) => {
        const r = rel(p.getBoundingClientRect());
        return (r.top + r.bottom) / 2;
      });
      if (ys.length >= 2) staves.push({ bottom: Math.max(...ys), space: (Math.max(...ys) - Math.min(...ys)) / (ys.length - 1) });
    }
    const heads = new Map<string, { x: number; top: number }>();
    for (const p of this.placed.values()) {
      const head = p.el?.querySelector('.notehead') ?? p.el;
      if (!head) continue;
      const r = rel(head.getBoundingClientRect());
      heads.set(p.id, { x: (r.left + r.right) / 2, top: r.top });
    }
    const rr = rel(root.getBoundingClientRect());
    return { anchors: anchorsFrom(points), width: rr.right, height: rr.bottom, staves, heads, viewWidth: 0, contentWidth: 0 };
  }

  /** Draw a frame: grades, ticks, wrong notes and the cursor; scroll so the cursor sits a third from the left. */
  paint(frame: Frame, loop: { start: number; end: number } | null, follow: boolean) {
    if (this.state.kind !== 'ready' || !this.layout) return;
    if (!this.geo) {
      this.geo = this.measure();
      if (!this.geo) return;
      const g = this.geo;
      this.overlay.setAttribute('width', String(g.width));
      this.overlay.setAttribute('height', String(g.height + MARK_ROW_PX));
      g.viewWidth = this.scroller.clientWidth;
      g.contentWidth = this.scroller.scrollWidth;
      this.marks.replaceChildren();
      for (const p of this.placed.values()) p.mark = null;
      this.extrasG.replaceChildren();
      this.extrasSig = '';
      for (const p of this.placed.values()) this.show(p, true);
    }
    const g = this.geo;
    // A loop draws the passes before and after shifted along: only notes at their own time belong on the score.
    const status = new Map<Placed, { status: LiveStatus; offsetMs: number | null }>();
    for (const n of frame.notes) {
      if (n.id === null || (loop && (n.t < loop.start || n.t >= loop.end))) continue;
      const p = this.placeOf.get(`${n.t}|${n.key}`);
      if (!p) continue;
      const prev = status.get(p);
      const s = prev ? worstStatus(prev.status, n.status) : n.status;
      status.set(p, { status: s, offsetMs: s === prev?.status ? prev.offsetMs : n.offsetMs });
    }
    for (const p of this.placed.values()) {
      const s = status.get(p) ?? { status: 'pending' as const, offsetMs: null };
      const tick = timingTick(s.status, s.offsetMs);
      if (s.status === p.status && tick === p.tick) continue;
      p.status = s.status;
      p.tick = tick;
      this.show(p, false);
    }
    const extras = loop ? frame.extras.filter((x) => x.t >= loop.start && x.t < loop.end) : frame.extras;
    const sig = extras.map((x) => `${x.t}|${x.key}`).join(',');
    if (sig !== this.extrasSig) {
      this.extrasSig = sig;
      this.extrasG.replaceChildren(
        ...extras.flatMap((x) => {
          const at = keyPlace(this.layout!, x.key);
          const st = g.staves[at.staff] ?? g.staves[0];
          if (!st) return [];
          return [svg('ellipse', { class: 'nt-extra', cx: xAt(g.anchors, x.t).toFixed(1), cy: (st.bottom - (at.step * st.space) / 2).toFixed(1), rx: (st.space * 0.42).toFixed(1), ry: (st.space * 0.32).toFixed(1), 'data-key': x.key })];
        }),
      );
    }
    const x = xAt(g.anchors, frame.now);
    this.cursor.setAttribute('x1', x.toFixed(1));
    this.cursor.setAttribute('x2', x.toFixed(1));
    this.cursor.setAttribute('y1', '0');
    this.cursor.setAttribute('y2', String(g.height));
    if (follow) this.scroller.scrollLeft = scrollFor(x, g.viewWidth, g.contentWidth);
  }

  /** A written note's colour class, its mark below the system and its early/late tick above. */
  private show(p: Placed, fresh: boolean) {
    const g = this.geo;
    const head = g?.heads.get(p.id);
    if (p.el) {
      p.el.classList.remove('nt-on', 'nt-close', 'nt-off', 'nt-missed');
      if (p.status !== 'pending') p.el.classList.add(`nt-${p.status}`);
    }
    if (!g || !head) return;
    if (!p.mark) {
      p.mark = svg('g', { class: 'nt-mark', 'data-id': p.id });
      this.marks.append(p.mark);
    } else if (!fresh) p.mark.replaceChildren();
    p.mark.setAttribute('data-grade', p.status);
    if (p.tick) p.mark.setAttribute('data-tick', p.tick);
    else p.mark.removeAttribute('data-tick');
    const y = g.height + MARK_ROW_PX / 2;
    const cls = `nt-sym nt-${p.status}`;
    const r = 3.5;
    switch (NOTATION_MARK[p.status]) {
      case 'dot':
        p.mark.append(svg('circle', { class: cls, cx: head.x, cy: y, r }));
        break;
      case 'diamond':
        p.mark.append(svg('path', { class: cls, d: `M${head.x} ${y - r - 0.5}L${head.x + r + 0.5} ${y}L${head.x} ${y + r + 0.5}L${head.x - r - 0.5} ${y}Z` }));
        break;
      case 'ring':
        p.mark.append(svg('circle', { class: `${cls} nt-hollow`, cx: head.x, cy: y, r }));
        break;
      case 'cross':
        p.mark.append(svg('path', { class: `${cls} nt-stroke`, d: `M${head.x - r} ${y - r}L${head.x + r} ${y + r}M${head.x + r} ${y - r}L${head.x - r} ${y + r}` }));
        break;
      default:
    }
    if (p.tick) {
      // A short stroke above the note leaning towards where it was played: left early, right late.
      const dx = p.tick === 'early' ? -5 : 5;
      const top = head.top - 3;
      p.mark.append(svg('path', { class: `nt-tick nt-${p.status}`, d: `M${head.x} ${top}L${head.x + dx} ${top}M${head.x + dx} ${top - 5}L${head.x + dx} ${top + 1}` }));
    }
  }

  /** Layout changed (resize, view shown): measure again on the next paint. */
  relayout() {
    this.geo = null;
  }
}
