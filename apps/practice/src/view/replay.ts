/**
 * Replay of a kept take (proposal §10): a read-only piano roll of your notes over the expected ones, each matched pair
 * joined by its offset, missed notes marked, extra notes outlined in the accent. Drawn on a canvas that scrolls
 * sideways; the take panel's grades and the offsets table beside it carry the same facts as text.
 */
import type { Key, NoteResult, PlayedNote } from '../judge/types';
import type { TakeBar, TakeNote } from '../progress/exports';

export interface ReplayInput {
  /** Judged expected notes (empty for a wait-mode take). */
  notes: readonly NoteResult[];
  extras: readonly (PlayedNote & { bar: number })[];
  /** Every played note with its length, calibrated. */
  played: readonly TakeNote[];
  bars: readonly TakeBar[];
  /** Row label of a key: a note name, or a drum voice. */
  nameOf: (key: Key) => string;
}

/** Pixels per ms along time; 10 s of music is 1500 px. */
const PX_PER_MS = 0.15;
// Rows fit a label in --fs-label (12px; ui-conventions §4: no text under 12px, canvas text included).
const ROW_H = 14;
const LABEL_W = 64;
const RULER_H = 18;
/** An expected note is drawn this long: the part's own lengths are not kept with the take. */
const EXPECTED_MS = 120;
/** Room before the take's first note. */
const LEAD_MS = 100;

export function replaySize(r: ReplayInput): { width: number; height: number; t0: number; rows: number[] } {
  const keys = new Set<number>([...r.notes.map((n) => Number(n.expected.key)), ...r.played.map((p) => p.key)]);
  const rows = [...keys].sort((a, b) => b - a);
  const times = [...r.notes.map((n) => n.expected.t), ...r.played.flatMap((p) => [p.t, p.end])];
  // From the first note, not from 0: a loop pass may start minutes into the take.
  const t0 = times.length ? Math.min(...times) - LEAD_MS : 0;
  const t1 = times.length ? Math.max(...times.map((t) => t + EXPECTED_MS)) : 0;
  return { width: Math.ceil(LABEL_W + (t1 - t0) * PX_PER_MS + 24), height: RULER_H + Math.max(1, rows.length) * ROW_H + 4, t0, rows };
}

const css = (el: Element, name: string) => getComputedStyle(el).getPropertyValue(name).trim();

export function drawReplay(canvas: HTMLCanvasElement, r: ReplayInput) {
  const { width, height, t0, rows } = replaySize(r);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const c = {
    bg: css(canvas, '--frame-1'),
    line: css(canvas, '--line'),
    text: css(canvas, '--text'),
    dim: css(canvas, '--text-dim'),
    data: css(canvas, '--data'),
    accent: css(canvas, '--accent'),
    num: css(canvas, '--font-num'),
    size: css(canvas, '--fs-label'),
  };
  const x = (t: number) => LABEL_W + (t - t0) * PX_PER_MS;
  const rowOf = new Map(rows.map((k, i) => [k, i]));
  const y = (k: number) => RULER_H + (rowOf.get(k) ?? 0) * ROW_H;
  g.fillStyle = c.bg;
  g.fillRect(0, 0, width, height);
  g.font = `${c.size} ${c.num}`;
  for (const b of r.bars) {
    g.fillStyle = c.line;
    g.fillRect(Math.round(x(b.ms)), 0, 1, height);
    g.fillStyle = c.dim;
    g.fillText(String(b.bar), x(b.ms) + 3, 13);
  }
  rows.forEach((k, i) => {
    g.fillStyle = c.dim;
    g.fillText(r.nameOf(k).slice(0, 8), 2, RULER_H + i * ROW_H + ROW_H - 3);
  });
  // Expected underneath: an outline; a missed one in the accent with a cross.
  for (const n of r.notes) {
    const k = Number(n.expected.key);
    const missed = n.grade === 'missed';
    g.strokeStyle = missed ? c.accent : c.dim;
    g.lineWidth = 1;
    g.strokeRect(x(n.expected.t) + 0.5, y(k) + 1.5, EXPECTED_MS * PX_PER_MS, ROW_H - 3);
    if (missed) {
      g.beginPath();
      g.moveTo(x(n.expected.t), y(k) + 1);
      g.lineTo(x(n.expected.t) + ROW_H - 2, y(k) + ROW_H - 1);
      g.stroke();
    }
  }
  // Your notes on top, filled; a matched one joined to its expected note by its offset.
  const matched = new Set(r.notes.filter((n) => n.played).map((n) => `${n.played!.t}|${n.played!.key}`));
  const extra = new Set(r.extras.map((e) => `${e.t}|${e.key}`));
  for (const p of r.played) {
    const id = `${p.t}|${p.key}`;
    g.globalAlpha = 0.85;
    if (extra.has(id) && !matched.has(id)) {
      g.strokeStyle = c.accent;
      g.strokeRect(x(p.t) + 0.5, y(p.key) + 2.5, Math.max(2, (p.end - p.t) * PX_PER_MS), ROW_H - 5);
    } else {
      g.fillStyle = c.data;
      g.fillRect(x(p.t), y(p.key) + 2, Math.max(2, (p.end - p.t) * PX_PER_MS), ROW_H - 4);
    }
    g.globalAlpha = 1;
  }
  g.strokeStyle = c.text;
  for (const n of r.notes) {
    if (!n.played || n.offsetMs === null) continue;
    const yy = y(Number(n.expected.key)) + ROW_H / 2;
    g.beginPath();
    g.moveTo(x(n.expected.t), yy);
    g.lineTo(x(n.played.t), yy);
    g.stroke();
  }
}
