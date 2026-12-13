/**
 * Geometry of the falling-notes view (proposal §7.1), pure so it is tested without a canvas: the keyboard range
 * fitted to the part, key and lane positions, and where a note sits for a given time and look-ahead.
 */
import { isBlackKey } from '@miditools/ui';

/** The narrowest keyboard shown: two octaves, so a short part still looks like a keyboard. */
export const MIN_KEYS = 24;

export interface Column {
  key: number;
  x: number;
  w: number;
  black: boolean;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The keyboard range for a part: from the C at or below its lowest note to the B at or above its highest, at least
 * MIN_KEYS wide (grown upwards), within 0–127. Middle C to the B above it for a part without notes.
 */
export function fitRange(keys: Iterable<number>): [number, number] {
  const list = [...keys];
  let lo = list.length ? Math.min(...list) : 60;
  let hi = list.length ? Math.max(...list) : 71;
  lo -= lo % 12;
  hi += 11 - (hi % 12);
  if (hi - lo + 1 < MIN_KEYS) hi = lo + MIN_KEYS - 1;
  if (hi > 127) {
    lo = Math.max(0, lo - (hi - 127));
    hi = 127;
  }
  return [lo, hi];
}

/**
 * Keys from lo to hi across `width`: white keys share the width equally, a black key is 0.6 of a white key wide
 * and centred on the line between its two white neighbours.
 */
export function keyboard(lo: number, hi: number, width: number): Column[] {
  const whites = [];
  for (let k = lo; k <= hi; k++) if (!isBlackKey(k)) whites.push(k);
  const ww = width / Math.max(1, whites.length);
  const bw = ww * 0.6;
  const out: Column[] = [];
  let i = 0;
  for (let k = lo; k <= hi; k++) {
    if (isBlackKey(k)) out.push({ key: k, x: i * ww - bw / 2, w: bw, black: true });
    else out.push({ key: k, x: i++ * ww, w: ww, black: false });
  }
  return out;
}

/** One lane per drum voice, equal widths, in the order given. */
export function lanes(keys: readonly number[], width: number): Column[] {
  const w = width / Math.max(1, keys.length);
  return keys.map((key, i) => ({ key, x: i * w, w, black: false }));
}

/** y of time `t` (ms): the hit line at `hitY` is now, the top edge (y = 0) is now + lookAheadMs. */
export function timeY(t: number, now: number, lookAheadMs: number, hitY: number): number {
  return hitY - ((t - now) / lookAheadMs) * hitY;
}

/** Shortest note drawn, px, so a drum hit or a staccato note stays visible. */
export const MIN_NOTE_PX = 6;

/**
 * Where a note is drawn: its start on the hit line when it is due, its length upwards. Null when it is off the
 * view (above the top, or fully below the bottom edge `bottom`) or its key has no column.
 */
export function noteRect(
  note: { t: number; end: number; key: number },
  columns: ReadonlyMap<number, Column>,
  now: number,
  lookAheadMs: number,
  hitY: number,
  bottom: number,
): Rect | null {
  const col = columns.get(note.key);
  if (!col) return null;
  const y0 = timeY(note.t, now, lookAheadMs, hitY);
  const y1 = Math.min(timeY(note.end, now, lookAheadMs, hitY), y0 - MIN_NOTE_PX);
  if (y0 < 0 || y1 > bottom) return null;
  const inset = col.black ? 0 : Math.min(2, col.w * 0.1);
  return { x: col.x + inset, y: y1, w: col.w - 2 * inset, h: y0 - y1 };
}

/** Parse `#rrggbb`. */
export function rgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) throw new RangeError(`not a #rrggbb colour: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** `a` mixed towards `b` by `f` (0 = a, 1 = b), as #rrggbb. */
export function mix(a: string, b: string, f: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * f).toString(16).padStart(2, '0')).join('')}`;
}
