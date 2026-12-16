/**
 * Falling notes on a canvas (proposal §7.1). It draws what `Transport.frame()` says and decides nothing: grades
 * come from the judge. Grades are lightness of the one data colour (On darkest, Off lightest), misses the accent,
 * and a played note's own time is a thin line across it, so early or late shows where it landed.
 */
import type { Frame, LiveStatus } from '../transport';
import { MIN_NOTE_PX, mix, noteRect, timeY, type Column, type Rect } from './geometry';

export interface Palette {
  frame0: string;
  frame1: string;
  frame2: string;
  line: string;
  text: string;
  textDim: string;
  data: string;
  accent: string;
  /** Canvas text: the label size and UI font tokens, so no lane name is drawn under 12px. */
  fsLabel: string;
  fontUi: string;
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
  fsLabel: '--fs-label',
  fontUi: '--font-ui',
};

/** The design tokens, read from CSS (DESIGN.md: nothing outside tokens.css defines colours). */
export function readPalette(el: Element): Palette {
  const cs = getComputedStyle(el);
  return Object.fromEntries(Object.entries(VARS).map(([k, v]) => [k, cs.getPropertyValue(v).trim()])) as unknown as Palette;
}

/** How far each grade is mixed from the data colour towards the text colour: On darkest, Off lightest. */
export const GRADE_TINT = { on: 0, close: 0.4, off: 0.7 } as const;

/**
 * The shape of each grade, so a grade never rests on colour alone (§13, Core spec §7): On a filled note, Close
 * filled with one tick, Off hollow, Missed hollow with a cross in the accent; not yet played a dim note.
 */
export const GRADE_MARK: Readonly<Record<LiveStatus, 'pending' | 'fill' | 'tick' | 'hollow' | 'cross'>> = {
  pending: 'pending',
  on: 'fill',
  close: 'tick',
  off: 'hollow',
  missed: 'cross',
};

/** Played tracks after the first are told apart by a pattern over their notes (§7.1), cycling. */
export const TRACK_PATTERNS = ['none', 'diagonal', 'horizontal', 'vertical'] as const;
export const trackPattern = (track: number) => TRACK_PATTERNS[Math.max(0, track) % TRACK_PATTERNS.length];

export function colourFor(status: LiveStatus, p: Palette): string {
  if (status === 'missed') return p.accent;
  if (status === 'pending') return p.data;
  return mix(p.data, p.text, GRADE_TINT[status]);
}

/**
 * How each mark is drawn. A note still to play is a solid dim block with a bright edge where it is to be hit and no
 * outline; an Off note is an outline around the background. So on a busy part the two differ in shape (solid against
 * hollow, an edge at the bottom against a ring), not only in colour.
 */
export interface NoteStyle {
  /** 'dim' the data colour mixed into the frame; 'grade' the grade's colour; 'none' the background shows through. */
  fill: 'dim' | 'grade' | 'none';
  /** A ring in the grade's colour, px; 0 for none. */
  ring: number;
  /** A bar along the note's start (its bottom edge), where it is to be hit. */
  onset: boolean;
}

export const NOTE_STYLE: Readonly<Record<(typeof GRADE_MARK)[LiveStatus], NoteStyle>> = {
  pending: { fill: 'dim', ring: 0, onset: true },
  fill: { fill: 'grade', ring: 0, onset: false },
  tick: { fill: 'grade', ring: 0, onset: false },
  hollow: { fill: 'none', ring: 2, onset: false },
  cross: { fill: 'none', ring: 2, onset: false },
};

/** How far a note still to play is mixed from the frame towards the data colour. */
export const PENDING_TINT = 0.35;
const ONSET_PX = 3;

/** One note with its grade's mark and its track's pattern. */
function drawNote(ctx: CanvasRenderingContext2D, r: Rect, status: LiveStatus, track: number, p: Palette) {
  const mark = GRADE_MARK[status];
  const style = NOTE_STYLE[mark];
  const c = colourFor(status, p);
  ctx.fillStyle = style.fill === 'dim' ? mix(p.frame1, p.data, PENDING_TINT) : style.fill === 'grade' ? c : p.frame0;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  const pattern = trackPattern(track);
  if (pattern !== 'none') {
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.strokeStyle = style.fill === 'grade' ? p.frame0 : p.textDim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = -r.h; d < r.w + r.h; d += 5) {
      if (pattern === 'diagonal') {
        ctx.moveTo(r.x + d, r.y + r.h);
        ctx.lineTo(r.x + d + r.h, r.y);
      } else if (pattern === 'vertical' && d >= 0 && d <= r.w) {
        ctx.moveTo(r.x + d + 0.5, r.y);
        ctx.lineTo(r.x + d + 0.5, r.y + r.h);
      }
    }
    if (pattern === 'horizontal') {
      for (let y = r.y + 2; y < r.y + r.h; y += 4) {
        ctx.moveTo(r.x, y + 0.5);
        ctx.lineTo(r.x + r.w, y + 0.5);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.strokeStyle = c;
  ctx.lineWidth = style.ring || 1;
  if (style.ring) ctx.strokeRect(r.x + style.ring / 2, r.y + style.ring / 2, r.w - style.ring, r.h - style.ring);
  if (style.onset) {
    ctx.fillStyle = p.data;
    ctx.fillRect(r.x, r.y + r.h - Math.min(r.h, ONSET_PX), r.w, Math.min(r.h, ONSET_PX));
  }
  if (mark === 'tick') {
    ctx.fillStyle = p.frame0;
    ctx.fillRect(r.x + r.w / 2 - 1, r.y + r.h - Math.min(r.h, 8), 2, Math.min(r.h, 8));
  }
  if (mark === 'cross') {
    const s = Math.min(r.w, r.h, 14) - 4;
    const x = r.x + (r.w - s) / 2;
    const y = r.y + r.h - s - 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + s, y + s);
    ctx.moveTo(x + s, y);
    ctx.lineTo(x, y + s);
    ctx.stroke();
  }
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
    drawNote(ctx, r, n.status, n.track, p);
    // Where it was played: a line at the played time, below the note's start when late, above when early.
    if (n.offsetMs !== null && n.status !== 'on') {
      // Offsets are ms of the clock; the view runs in piece time, which moves at the tempo %.
      const y = timeY(n.t + n.offsetMs * frame.rate, frame.now, o.lookAheadMs, hitY);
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
    drawNote(ctx, { x: r.x, y: r.y + r.h - MIN_NOTE_PX * 2, w: r.w, h: MIN_NOTE_PX * 2 }, g.status, 0, p);
  }
  ctx.restore();

  // Hit line.
  ctx.fillStyle = p.textDim;
  ctx.fillRect(0, hitY, width, 2);

  const top = hitY + 2;
  if (o.drums) {
    ctx.font = `${p.fsLabel} ${p.fontUi}`;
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
