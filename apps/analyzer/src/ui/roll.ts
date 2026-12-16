/**
 * Analyzer's piano roll (proposal §5): one lane per voice, playhead, chord names above the bars, off-key notes
 * marked. Extends the shared drawRoll locally: notes are kept in ms from the raw events and placed with the
 * engine's beat grid, so the roll always agrees with the cards.
 */
import type { ChordEvent, Grid } from '../engine';
import { pretty } from './format';
import { barBeats, linkedNote, type Link } from './link';

export interface RollNote {
  voice: string;
  pitch: number;
  vel: number;
  /** ms on the performance.now() timeline. */
  start: number;
  end: number | null;
}

export interface RollView {
  notes: RollNote[];
  lanes: { voice: string; name: string; drums: boolean }[];
  /** ms */
  now: number;
  grid: Grid | null;
  chords: ChordEvent[];
  /** Pitch classes of the detected scale; null = no key yet (nothing is marked off-key). */
  scale: number[] | null;
  /** Off-key pitch classes the user asked to light (the only use of the accent here). */
  highlight: ReadonlySet<number>;
  /** What a hovered or focused card points at: a bar (shaded) or a drum step's hits (outlined). */
  link: Link | null;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const LABEL_W = 132;
const CHORD_H = 22;
const PX_PER_BEAT = 28;
/** Before a grid exists notes are placed at 120 BPM from the first note. */
const FALLBACK_BEAT_MS = 500;

/** False when the canvas has no size (it sits in a hidden tab): nothing was drawn, so the caller draws again later. */
export function drawAnalyzerRoll(canvas: HTMLCanvasElement, st: RollView): boolean {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (!w || !hgt) return false;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
  }
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const col = { f0: css('--frame-0'), f1: css('--frame-1'), f2: css('--frame-2'), line: css('--line'), text: css('--text'), dim: css('--text-dim'), accent: css('--accent'), ui: css('--font-ui'), num: css('--font-num'), label: css('--fs-label') };
  g.fillStyle = col.f0;
  g.fillRect(0, 0, w, hgt);

  const origin = st.grid?.originMs ?? (st.notes[0]?.start ?? st.now);
  const beatMs = st.grid?.beatMs ?? FALLBACK_BEAT_MS;
  const toBeat = (t: number) => (t - origin) / beatMs;
  const nowB = toBeat(st.now);
  const visible = (w - LABEL_W) / PX_PER_BEAT;
  let left = Math.max(st.grid ? 0 : -1, nowB - visible * 0.85);
  const linkBar = st.link?.kind === 'bar' && st.grid ? barBeats(st.link.bar, st.grid) : null;
  // A bar pointed at off screen scrolls into view while it is pointed at.
  if (linkBar && (linkBar[0] < left || linkBar[1] > left + visible)) left = Math.max(0, linkBar[0] - 1);
  const x = (b: number) => LABEL_W + (b - left) * PX_PER_BEAT;

  if (linkBar) {
    g.fillStyle = col.f2;
    g.fillRect(x(linkBar[0]), CHORD_H, (linkBar[1] - linkBar[0]) * PX_PER_BEAT, hgt - CHORD_H);
  }
  // Bars, beats, chord names.
  const bpb = st.grid?.beatsPerBar ?? 4;
  if (st.grid) {
    for (let b = Math.floor(left); b < left + visible + 1; b++) {
      const isBar = ((b % bpb) + bpb) % bpb === 0;
      g.fillStyle = isBar ? col.dim : col.line;
      g.globalAlpha = isBar ? 0.7 : 0.5;
      g.fillRect(Math.round(x(b)), CHORD_H, 1, hgt - CHORD_H);
      g.globalAlpha = 1;
      if (isBar && b >= 0) {
        g.fillStyle = col.dim;
        g.font = `${col.label} ${col.num}`;
        g.fillText(String(b / bpb + 1), x(b) + 3, CHORD_H + 11);
      }
    }
    g.font = `600 ${col.label} ${col.ui}`;
    g.fillStyle = col.text;
    // A name that would run into the previous one is left out; the Chord card has the full list.
    let freeX = 0;
    for (const c of st.chords) {
      const b = (c.bar - 1) * bpb + (c.beat - 1);
      if (b < left - 4 || b > left + visible) continue;
      const text = pretty(c.symbol);
      const cx = Math.max(LABEL_W + 2, x(b) + 3);
      if (cx < freeX) continue;
      g.globalAlpha = c.confidence < 0.35 ? 0.5 : 1;
      g.fillText(text, cx, 16);
      freeX = cx + g.measureText(text).width + 6;
    }
    g.globalAlpha = 1;
  }
  g.fillStyle = col.line;
  g.fillRect(0, CHORD_H, w, 1);

  const lanes = st.lanes.length ? st.lanes : [{ voice: '', name: 'Waiting for notes…', drums: false }];
  const laneH = (hgt - CHORD_H) / lanes.length;
  const scale = st.scale ? new Set(st.scale) : null;
  lanes.forEach((lane, i) => {
    const y0 = CHORD_H + i * laneH;
    g.fillStyle = col.line;
    g.fillRect(0, Math.round(y0 + laneH), w, 1);
    const ns = st.notes.filter((n) => n.voice === lane.voice);
    if (ns.length) {
      let lo = 127;
      let hi = 0;
      for (const n of ns) {
        lo = Math.min(lo, n.pitch);
        hi = Math.max(hi, n.pitch);
      }
      lo -= 1;
      hi += 1;
      const span = Math.max(12, hi - lo);
      const noteH = Math.max(2, Math.min(8, (laneH - 6) / span));
      for (const n of ns) {
        const s = toBeat(n.start);
        const e = toBeat(n.end ?? st.now);
        if (e < left || s > left + visible) continue;
        const nx = Math.max(LABEL_W, x(s));
        const nw = Math.max(2, x(e) - nx - 1);
        const ny = y0 + 3 + (1 - (n.pitch - lo) / span) * (laneH - 6 - noteH);
        const pc = n.pitch % 12;
        const outside = !lane.drums && scale !== null && !scale.has(pc);
        g.globalAlpha = 0.45 + (n.vel / 127) * 0.55;
        if (outside && st.highlight.has(pc)) {
          g.globalAlpha = 1;
          g.fillStyle = col.accent;
          g.fillRect(nx, ny, nw, noteH);
        } else if (outside) {
          // Off-key: hollow outline, not a colour, so it reads without colour vision.
          g.strokeStyle = col.text;
          g.lineWidth = 1;
          g.strokeRect(nx + 0.5, ny + 0.5, Math.max(1, nw - 1), Math.max(1, noteH - 1));
        } else {
          g.fillStyle = col.text;
          g.fillRect(nx, ny, nw, noteH);
        }
        if (linkedNote(st.link, n, st.grid)) {
          // A hit of the hovered groove step: a ring around it, no colour needed.
          g.globalAlpha = 1;
          g.strokeStyle = col.text;
          g.lineWidth = 2;
          g.strokeRect(nx - 3, ny - 3, nw + 6, noteH + 6);
        }
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = col.f1;
    g.fillRect(0, y0 + 1, LABEL_W, laneH - 1);
    g.fillStyle = lane.voice ? col.text : col.dim;
    g.font = `${col.label} ${col.ui}`;
    g.fillText(lane.name, 8, y0 + Math.min(18, laneH / 2 + 4), LABEL_W - 12);
  });
  g.fillStyle = col.line;
  g.fillRect(LABEL_W, CHORD_H, 1, hgt - CHORD_H);
  // Playhead.
  if (nowB >= left) {
    g.fillStyle = col.accent;
    g.fillRect(Math.round(x(nowB)), 0, 2, hgt);
  }
  return true;
}
