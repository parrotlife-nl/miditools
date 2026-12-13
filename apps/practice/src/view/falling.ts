/**
 * Falling notes on a canvas (proposal §7.1). It draws what `Transport.frame()` says and decides nothing: grades
 * come from the judge. Grades are lightness of the one data colour (On darkest, Off lightest), misses the accent,
 * and a played note's own time is a thin line across it, so early or late shows where it landed.
 */
import type { Frame, LiveStatus } from '../transport';
import { MIN_NOTE_PX, mix, noteRect, timeY, type Column } from './geometry';

export interface Palette {
  frame0: string;
  frame1: string;
  frame2: string;
  line: string;
  text: string;
  textDim: string;
  data: string;
  accent: string;
}

const VARS: Record<keyof Palette, string> = {
  frame0: '--frame-0',
  frame1: '--frame-1',
  frame2: '--frame-2',
  line: '--line',
  text: '--text',
  textDim: '--text-dim',
  data: '--data',
  accent: '--accent',
};

/** The design tokens, read from CSS (DESIGN.md: nothing outside tokens.css defines colours). */
export function readPalette(el: Element): Palette {
  const cs = getComputedStyle(el);
  return Object.fromEntries(Object.entries(VARS).map(([k, v]) => [k, cs.getPropertyValue(v).trim()])) as unknown as Palette;
}

/** How far each grade is mixed from the data colour towards the text colour: On darkest, Off lightest. */
export const GRADE_TINT = { on: 0, close: 0.4, off: 0.7 } as const;

export function fillFor(status: LiveStatus, p: Palette): string {
  if (status === 'missed') return p.accent;
  if (status === 'pending') return p.frame2;
  return mix(p.data, p.text, GRADE_TINT[status]);
}

export interface ViewOptions {
  columns: Column[];
  lookAheadMs: number;
  drums: boolean;
  /** Lane names for a drum part, by key. */
  laneNames: ReadonlyMap<number, string>;
  palette: Palette;
}

export const KEYBOARD_PX = 72;
export const LANE_LABEL_PX = 28;

export function draw(ctx: CanvasRenderingContext2D, width: number, height: number, frame: Frame, o: ViewOptions) {
  const p = o.palette;
  const base = o.drums ? LANE_LABEL_PX : KEYBOARD_PX;
  const hitY = height - base - 2;
  const cols = new Map(o.columns.map((c) => [c.key, c]));
  ctx.fillStyle = p.frame0;
  ctx.fillRect(0, 0, width, height);

  // Guides: lane edges, or a line at every C.
  ctx.fillStyle = p.frame1;
  for (const c of o.columns) {
    if (o.drums ? c.key !== o.columns[0].key : c.key % 12 === 0 && c.key !== o.columns[0].key) ctx.fillRect(Math.round(c.x), 0, 1, hitY);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, hitY);
  ctx.clip();
  for (const n of frame.notes) {
    const r = noteRect(n, cols, frame.now, o.lookAheadMs, hitY, hitY);
    if (!r) continue;
    ctx.fillStyle = fillFor(n.status, p);
    ctx.fillRect(r.x, r.y, r.w, r.h);
    if (n.status === 'pending') {
      ctx.strokeStyle = p.data;
      ctx.lineWidth = 1;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    }
    // Where it was played: a line at the played time, below the note's start when late, above when early.
    if (n.offsetMs !== null && n.status !== 'on') {
      const y = timeY(n.t + n.offsetMs, frame.now, o.lookAheadMs, hitY);
      ctx.fillStyle = p.text;
      ctx.fillRect(r.x - 2, Math.round(y) - 1, r.w + 4, 2);
    }
  }
  // Wrong or extra notes: a short dim mark where they were played.
  ctx.fillStyle = p.textDim;
  for (const x of frame.extras) {
    const r = noteRect({ t: x.t, end: x.t, key: x.key }, cols, frame.now, o.lookAheadMs, hitY, hitY);
    if (r) ctx.fillRect(r.x + r.w * 0.25, r.y + r.h - 4, r.w * 0.5, 4);
  }
  for (const g of frame.graded) {
    const r = noteRect({ t: g.t, end: g.t, key: g.key }, cols, frame.now, o.lookAheadMs, hitY, hitY);
    if (!r) continue;
    ctx.fillStyle = fillFor(g.status, p);
    ctx.fillRect(r.x, r.y + r.h - MIN_NOTE_PX, r.w, MIN_NOTE_PX);
  }
  ctx.restore();

  // Hit line.
  ctx.fillStyle = p.textDim;
  ctx.fillRect(0, hitY, width, 2);

  const top = hitY + 2;
  if (o.drums) {
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of o.columns) {
      const on = frame.pressed.has(c.key);
      ctx.fillStyle = on ? p.data : p.frame1;
      ctx.fillRect(c.x + 1, top, c.w - 2, base);
      ctx.fillStyle = on ? p.frame0 : p.text;
      ctx.fillText(o.laneNames.get(c.key) ?? String(c.key), c.x + c.w / 2, top + base / 2, c.w - 4);
    }
    return;
  }
  for (const black of [false, true]) {
    for (const c of o.columns) {
      if (c.black !== black) continue;
      const on = frame.pressed.has(c.key);
      ctx.fillStyle = on ? p.data : black ? p.frame0 : p.text;
      const h = black ? base * 0.6 : base;
      ctx.fillRect(c.x + (black ? 0 : 0.5), top, c.w - (black ? 0 : 1), h);
    }
  }
}
