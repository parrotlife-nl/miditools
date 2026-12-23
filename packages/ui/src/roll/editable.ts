/**
 * Editable piano roll (Toolbox proposal §6): one lane per track and channel, drum lanes with voice names, a
 * velocity lane below, a bar ruler on top. The roll never changes the host's data: it draws what `setData` gives
 * it, reports what the user selected by the host's note ids, and sends every edit to the host as a list of
 * `RollEdit`s, once per gesture.
 */
import { h, select } from '../dom';
import {
  drawSpan, loopFromDrag, moveDelta, moveLoopEdge, notesWord, resizeEnds, velBarAt, velFromY, velocityLine,
  type RollEdit,
} from './edit';
import {
  HEADER_H, LABEL_W, ROLL_GRIDS, RULER_H, VEL_H, bbt, firstVisible, gridTicks, isBlackKey, laneTop, noteAt, noteRect,
  notesAtLabel, notesInBox, pitchAt, laneAt, laneOf, rollBars, rollLanes, rowName, rowY, snapTo, tickToX, xToTick,
  type DrumNamer, type RollBar, type RollData, type RollLane, type RollLayout, type RollNote,
} from './model';
import { applyEdits, nudgeEdits, rollKeyAction, type NudgeKind, type NudgeTotal, type RollKeyAction } from './keys';
import './roll.css';

const MIN_PPB = 2;
const MAX_PPB = 480;
/** Pointer travel, in pixels, below which a press counts as a click. */
const CLICK_SLOP = 3;
/** Pixels around a loop edge on the ruler that grab it. */
const EDGE_GRAB = 6;
/** Milliseconds between arrow-key nudges of one kind that still merge into one undo step. */
const NUDGE_PAUSE = 1000;
const HINT = 'Click a note to select it, Shift or Ctrl+click to add one, drag on empty space to select several. Drag notes to move them, their right edge to resize; Alt drags off the grid. Arrow keys nudge the selection, Ctrl+arrows resize it. Click the ruler to seek, drag along it to loop.';

/** Pointer tools of the roll: `draw` adds a note where you drag on empty space. */
export type RollTool = 'select' | 'draw';

/**
 * Arrow-key nudges in a row share `key`. With `replaces`, the edits restate the whole run from the notes as they were
 * before it: undo your previous step (the one sent with this key) and apply these in its place, as one step.
 */
export interface RollMerge {
  key: string;
  replaces: boolean;
}

/** Options of an editable roll. */
export interface RollOptions {
  /** Voice names for drum rows (from the device profile); unnamed pitches show their note name. */
  drumName?: DrumNamer;
  /** Called once after every change of the selection, with the selected note ids. */
  selectionChanged?: (ids: ReadonlySet<string>) => void;
  /**
   * Called once per finished gesture with what the user changed and a short label for undo ("Move 3 notes"). The
   * host applies the edits and calls `setData`; keep the ids of moved and changed notes so they stay selected. To
   * select notes an `add` created, return their ids (after `setData`, or the roll selects them at the next one).
   * `merge` comes with arrow-key nudges; see `RollMerge`.
   */
  edit?: (edits: RollEdit[], label: string, merge?: RollMerge) => Iterable<string> | void;
  /** A click on the ruler: move the playhead here. */
  seek?: (tick: number) => void;
  /** A loop of whole bars set or moved on the ruler. */
  setLoop?: (range: [number, number]) => void;
  /** Velocity of drawn notes when nothing is selected; with a selection they take the last selected note's. */
  drawVelocity?: number;
}

type Drag =
  /** On a note: drags the selection; a click without travel narrows a group selection to this note. */
  | { kind: 'move'; anchor: RollNote; x0: number; y0: number; collapse: boolean; moved: boolean; dt: number; dp: number }
  /** On a note's right edge: changes the ends of the selection. */
  | { kind: 'resize'; anchor: RollNote; x0: number; moved: boolean; ends: number[] }
  /** With the draw tool on empty space: a new note in a lane's row. */
  | { kind: 'draw'; lane: RollLane; pitch: number; from: number; start: number; end: number; vel: number }
  /** On empty space: a rubber band adding to `base`. */
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; base: Set<string> }
  /** On a velocity bar: that note's velocity, or the whole selection's when the note is selected. */
  | { kind: 'velbar'; note: RollNote; vel: number }
  /** On empty velocity lane: a line whose height sets the velocities it crosses. */
  | { kind: 'velline'; x0: number; v0: number; x1: number; v1: number }
  /** On the ruler: a click seeks, a drag sets a loop of whole bars, dragging a loop edge moves it. */
  | { kind: 'ruler'; x0: number; edge: 0 | 1 | null; moved: boolean; before: [number, number] | null };

/** A run of arrow-key nudges of one kind, all restated from `base`, the selection before the first. */
interface NudgeRun {
  kind: NudgeKind;
  key: string;
  base: RollNote[];
  /** Drum lane rows as they were before the first nudge, by `track:ch`; rows of emptied pitches disappear later. */
  drumRows: Map<string, number[]>;
  total: NudgeTotal;
  at: number;
  /** Every note as the data should look after the last nudge; anything else means another edit came in between. */
  expect: Map<string, string>;
}

/** A copied note, its start relative to the first copied note. */
interface ClipNote {
  track: number;
  ch: number;
  pitch: number;
  vel: number;
  dt: number;
  len: number;
}

interface Colors {
  frame0: string;
  frame1: string;
  line: string;
  text: string;
  textDim: string;
  accent: string;
  data: string;
  focus: string;
  fontUi: string;
  fontNum: string;
  /** --fs-label: all canvas text, never smaller (DESIGN.md Type). */
  fsLabel: string;
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const laneKey = (n: { track: number; ch: number }) => `${n.track}:${n.ch}`;
const ghostKey = (n: RollNote) => `${n.track}:${n.ch}:${n.pitch}:${n.start}:${n.end}:${n.vel}`;
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((k) => b.has(k));

export class EditableRoll {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private scroller: HTMLElement;
  private spacer: HTMLElement;
  private status: HTMLElement;

  private data: RollData = { notes: [], ppq: 480, meters: [], length: 0, trackNames: [] };
  private lanes: RollLane[] = [];
  private bars: RollBar[] = [];
  private byId = new Map<string, RollNote>();
  private ghostKeys = new Set<string>();
  private selected = new Set<string>();
  /** The selection a box drag would give, drawn while dragging. */
  private preview: Set<string> | null = null;
  private ppb = 32; // pixels per beat (quarter)
  private fitted = false;
  private drag: Drag | null = null;
  /** The pointer a drag holds captured, and the selection before its press, both for cancelling it. */
  private dragPointer = 0;
  private dragSelection = new Set<string>();
  private colors: Colors | null = null;
  /** Ids the host returned for added notes, selected once they appear in the data. */
  private pendingSelect: string[] | null = null;
  private toolBtns: Record<RollTool, HTMLButtonElement>;
  private resizer: ResizeObserver;
  private darkQuery: MediaQueryList;
  private onScheme = () => this.refreshColors();
  private fitFrame = 0;
  private destroyed = false;
  private clip: ClipNote[] = [];
  private run: NudgeRun | null = null;
  private runs = 0;

  tool: RollTool = 'select';
  grid = '1/16';
  /** Draw `RollData.ghost` faint underneath and outline notes that differ from it. */
  overlay = false;
  playhead = 0;
  playing = false;
  /** Loop range in ticks, drawn on the ruler and the grid. */
  loop: [number, number] | null = null;
  /** Milliseconds the last frame took to draw, for the large-file check. */
  lastDrawMs = 0;
  /** Lanes and notes the last frame drew, for tests and the large-file check: off-screen ones are skipped. */
  lastDrawStats = { lanes: 0, notes: 0 };

  constructor(private opts: RollOptions = {}) {
    const btn = (label: string, title: string, on: () => void) => h('button', { class: 'mt-roll-btn', type: 'button', title, 'aria-label': title.split(' (')[0], onclick: on }, label);
    const gridSel = select(ROLL_GRIDS, this.grid, (v) => {
      this.grid = v;
      this.draw();
    }, { 'aria-label': 'Grid' });
    const overlay = h('input', { type: 'checkbox', 'aria-label': 'Show original' });
    overlay.addEventListener('change', () => {
      this.overlay = overlay.checked;
      this.draw();
    });
    const toolBtn = (t: RollTool, label: string, title: string) => {
      const b = btn(label, title, () => this.setTool(t));
      b.setAttribute('aria-pressed', String(t === this.tool));
      return b;
    };
    this.toolBtns = { select: toolBtn('select', 'Select', 'Select and move notes'), draw: toolBtn('draw', 'Draw', 'Draw notes on empty space') };
    const tools = h('div', { class: 'mt-roll-tools', role: 'toolbar', 'aria-label': 'Piano roll tools' },
      this.toolBtns.select, this.toolBtns.draw,
      h('label', {}, 'Grid ', gridSel),
      btn('−', 'Zoom out (Ctrl+wheel)', () => this.zoom(1 / 1.5)),
      btn('+', 'Zoom in (Ctrl+wheel)', () => this.zoom(1.5)),
      btn('Fit', 'Fit the whole file', () => this.fit()),
      h('label', { title: 'Original notes faint underneath, changed notes outlined' }, overlay, ' Show original'));
    this.canvas = h('canvas', { 'aria-hidden': 'true' });
    this.spacer = h('div', { class: 'mt-roll-spacer' });
    this.scroller = h('div', { class: 'mt-roll-scroll', tabindex: 0, role: 'application', 'aria-label': 'Piano roll editor', 'aria-roledescription': 'piano roll' }, this.spacer);
    const area = h('div', { class: 'mt-roll-area' }, this.canvas, this.scroller);
    this.status = h('p', { class: 'mt-roll-status', role: 'status', 'aria-live': 'polite', 'aria-label': 'Selection' }, HINT);
    this.el = h('div', { class: 'mt-roll', 'data-selected': 0 }, tools, area, this.status);

    this.scroller.addEventListener('scroll', () => this.draw());
    this.scroller.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.scroller.addEventListener('pointerdown', (e) => this.onDown(e));
    this.scroller.addEventListener('pointermove', (e) => this.onMove(e));
    this.scroller.addEventListener('pointerup', (e) => this.onUp(e));
    this.scroller.addEventListener('pointercancel', () => this.cancelDrag());
    this.scroller.addEventListener('keydown', (e) => this.onKey(e));
    this.resizer = new ResizeObserver(() => this.layout());
    this.resizer.observe(area);
    // Colours come from CSS tokens, which follow the system scheme; a host theme class calls refreshColors() itself.
    this.darkQuery = matchMedia('(prefers-color-scheme: dark)');
    this.darkQuery.addEventListener('change', this.onScheme);
  }

  /** Stops observing and listening; later calls draw nothing. */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resizer.disconnect();
    this.darkQuery.removeEventListener('change', this.onScheme);
    if (this.fitFrame) cancelAnimationFrame(this.fitFrame);
    this.fitFrame = 0;
    this.cancelDrag();
  }

  /** Re-reads the colour tokens and redraws; call it after switching the page theme. */
  refreshColors() {
    this.colors = null;
    this.draw();
  }

  focus() {
    this.scroller.focus({ preventScroll: true });
  }

  get focused(): boolean {
    return document.activeElement === this.scroller;
  }

  setTool(t: RollTool) {
    this.tool = t;
    for (const [k, b] of Object.entries(this.toolBtns)) b.setAttribute('aria-pressed', String(k === t));
    this.scroller.classList.toggle('drawing', t === 'draw');
  }

  // ── data ──

  /** Shows new data; selected ids that still exist stay selected. */
  setData(d: RollData) {
    if (this.destroyed) return;
    this.data = d;
    this.lanes = rollLanes(d.notes, d.trackNames);
    this.bars = rollBars(d.meters, d.ppq, d.length);
    this.byId = new Map(d.notes.map((n) => [n.id, n]));
    this.ghostKeys = new Set((d.ghost ?? []).map(ghostKey));
    const kept = new Set([...(this.pendingSelect ?? this.selected)].filter((id) => this.byId.has(id)));
    this.pendingSelect = null;
    if (!this.fitted) {
      this.fitted = true;
      this.fitFrame = requestAnimationFrame(() => {
        this.fitFrame = 0;
        this.fit(true);
      });
    }
    // A note can change under the same id (a nudge), so the status line is restated even when the selection isn't.
    if (kept.size !== this.selected.size) this.setSelection(kept);
    else this.showStatus();
    this.layout();
  }

  /** Bars of the current data, for positions and loops. */
  get barList(): readonly RollBar[] {
    return this.bars;
  }

  // ── editing ──

  /** Asks the host to delete the selected notes; does nothing without a selection. */
  deleteSelected() {
    const ids = [...this.selected].filter((id) => this.byId.has(id));
    if (ids.length) this.send(ids.map((id) => ({ kind: 'delete', id })), `Delete ${notesWord(ids.length)}`);
  }

  private send(edits: RollEdit[], label: string, merge?: RollMerge) {
    if (!merge) this.run = null;
    const added = merge ? this.opts.edit?.(edits, label, merge) : this.opts.edit?.(edits, label);
    const ids = added ? [...added] : [];
    if (!ids.length) return;
    if (ids.every((id) => this.byId.has(id))) this.setSelection(new Set(ids));
    else this.pendingSelect = ids;
  }

  /**
   * Drops the drag under way without sending anything: the preview goes, the loop and the selection are what they
   * were before the press, so a cancelled ruler drag never leaves the loop out of step with playback.
   */
  private cancelDrag(): boolean {
    const d = this.drag;
    if (!d) return false;
    this.drag = null;
    this.preview = null;
    if (d.kind === 'ruler') this.loop = d.before;
    if (this.scroller.hasPointerCapture(this.dragPointer)) this.scroller.releasePointerCapture(this.dragPointer);
    this.setSelection(new Set([...this.dragSelection].filter((id) => this.byId.has(id))));
    return true;
  }

  private get step() {
    return gridTicks(this.grid, this.data.ppq);
  }

  /** Which loop edge is under x on the ruler, if any. */
  private loopEdgeAt(x: number): 0 | 1 | null {
    if (!this.loop) return null;
    const v = this.geometry();
    if (Math.abs(x - tickToX(v, this.loop[0])) <= EDGE_GRAB) return 0;
    if (Math.abs(x - tickToX(v, this.loop[1])) <= EDGE_GRAB) return 1;
    return null;
  }

  // ── selection ──

  /** Selects exactly these notes; unknown ids are ignored. */
  select(ids: Iterable<string>) {
    this.setSelection(new Set([...ids].filter((id) => this.byId.has(id))));
  }

  selectAll() {
    this.setSelection(new Set(this.byId.keys()));
  }

  selectNone() {
    this.setSelection(new Set());
  }

  get selectedIds(): ReadonlySet<string> {
    return this.selected;
  }

  selectedNotes(): RollNote[] {
    const out: RollNote[] = [];
    for (const id of this.selected) {
      const n = this.byId.get(id);
      if (n) out.push(n);
    }
    return out;
  }

  /** Tick range covered by the selection, or null. */
  selectionRange(): [number, number] | null {
    const ns = this.selectedNotes();
    if (!ns.length) return null;
    let a = Infinity;
    let b = -Infinity;
    for (const n of ns) {
      a = Math.min(a, n.start);
      b = Math.max(b, n.end);
    }
    return [a, b];
  }

  private setSelection(next: Set<string>) {
    if (sameSet(next, this.selected)) return this.draw();
    this.selected = next;
    this.showStatus();
    this.opts.selectionChanged?.(this.selected);
    this.draw();
  }

  private showStatus() {
    const ns = this.selectedNotes();
    if (ns.length === 1) {
      const n = ns[0];
      this.status.textContent = `1 note selected: ${rowName(n.pitch, n.ch, n.ch === 9, this.opts.drumName)}, ${bbt(this.bars, n.start)}, velocity ${n.vel}`;
    } else this.status.textContent = ns.length ? `${ns.length} notes selected` : HINT;
    this.el.dataset.selected = String(ns.length);
  }

  // ── geometry ──

  /** Where everything sits right now; feed it to the model's hit-tests. */
  geometry(): RollLayout {
    return { lanes: this.lanes, ppt: this.ppt, scrollX: this.scroller.scrollLeft, scrollY: this.scroller.scrollTop };
  }

  /** Centre of a note in client coordinates (for end-to-end tests), or null when it isn't drawn. */
  noteCenter(id: string): { x: number; y: number } | null {
    const n = this.byId.get(id);
    const r = n && noteRect(this.geometry(), n);
    if (!r) return null;
    const box = this.scroller.getBoundingClientRect();
    return { x: box.left + r.x + Math.min(r.w / 2, 6), y: box.top + r.y + r.h / 2 };
  }

  private get ppt() {
    return this.ppb / this.data.ppq;
  }
  private get w() {
    return this.scroller.clientWidth;
  }
  private get h() {
    return this.scroller.clientHeight;
  }
  private get endTick() {
    const last = this.bars[this.bars.length - 1];
    return last ? last.tick + last.len : this.data.length;
  }
  private get lanesH() {
    const l = this.lanes[this.lanes.length - 1];
    return l ? l.y + l.height : 0;
  }

  // ── view ──

  layout() {
    if (this.destroyed) return;
    this.spacer.style.width = `${Math.ceil(LABEL_W + this.endTick * this.ppt + 40)}px`;
    this.spacer.style.height = `${RULER_H + this.lanesH + VEL_H}px`;
    this.draw();
  }

  /** Zooms time by a factor, keeping the tick under `atX` in place. */
  zoom(f: number, atX = LABEL_W + (this.w - LABEL_W) / 2) {
    const tick = xToTick(this.geometry(), atX);
    this.ppb = Math.max(MIN_PPB, Math.min(MAX_PPB, this.ppb * f));
    this.layout();
    this.scroller.scrollLeft = Math.max(0, tick * this.ppt - (atX - LABEL_W));
    this.draw();
  }

  /** Fits the whole file in the width; the first fit keeps notes readable on very short or long files. */
  fit(initial = false) {
    const avail = this.w - LABEL_W - 24;
    if (avail <= 0) return;
    const beats = Math.max(1, this.endTick / this.data.ppq);
    this.ppb = Math.max(initial ? 8 : MIN_PPB, Math.min(initial ? 64 : MAX_PPB, avail / beats));
    this.layout();
    this.scroller.scrollLeft = 0;
  }

  /** Keeps the playhead in view while playing. */
  follow() {
    const x = tickToX(this.geometry(), this.playhead);
    if (x < LABEL_W || x > this.w - 24) this.scroller.scrollLeft = Math.max(0, this.playhead * this.ppt - 24);
  }

  private readColors(): Colors {
    return (this.colors ??= {
      frame0: css('--frame-0'), frame1: css('--frame-1'), line: css('--line'), text: css('--text'), textDim: css('--text-dim'),
      accent: css('--accent'), data: css('--data'), focus: css('--focus'), fontUi: css('--font-ui'), fontNum: css('--font-num'), fsLabel: css('--fs-label'),
    });
  }

  draw() {
    if (this.destroyed) return;
    const cv = this.canvas;
    const w = this.w;
    const h = this.h;
    if (!w || !h) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
    }
    const c = this.readColors();
    const v = this.geometry();
    const X = (tick: number) => tickToX(v, tick);
    const sel = this.preview ?? this.selected;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = c.frame0;
    g.fillRect(0, 0, w, h);
    const noteBottom = h - VEL_H;
    const gridBottom = Math.min(noteBottom, RULER_H + this.lanesH - v.scrollY);
    const tA = Math.max(0, xToTick(v, LABEL_W));
    const tB = xToTick(v, w);
    const endX = X(this.endTick);
    const onScreen = (l: RollLane) => {
      const top = laneTop(v, l);
      return top <= noteBottom && top + l.height >= RULER_H;
    };

    // lanes: header strips, black-key rows, drum row lines
    g.save();
    g.beginPath();
    g.rect(LABEL_W, RULER_H, w - LABEL_W, noteBottom - RULER_H);
    g.clip();
    const stats = { lanes: 0, notes: 0 };
    for (const l of this.lanes) {
      if (!onScreen(l)) continue;
      stats.lanes++;
      const top = laneTop(v, l);
      g.fillStyle = c.frame1;
      g.fillRect(LABEL_W, top, w, HEADER_H);
      for (let r = 0; r < l.rows.length; r++) {
        if (l.drum ? r === 0 : !isBlackKey(l.rows[r])) continue;
        g.globalAlpha = l.drum ? 0.35 : 0.55;
        g.fillStyle = l.drum ? c.line : c.frame1;
        g.fillRect(LABEL_W, rowY(v, l, r), Math.min(w, endX) - LABEL_W, l.drum ? 1 : l.rowH);
      }
      g.globalAlpha = 1;
      g.fillStyle = c.line;
      g.fillRect(LABEL_W, top + l.height - 1, w, 1);
    }
    // bar and beat lines, grid steps when there is room
    const step = gridTicks(this.grid, this.data.ppq);
    for (const b of this.bars) {
      if (b.tick > tB) break;
      if (b.tick + b.len < tA) continue;
      g.fillStyle = c.textDim;
      g.globalAlpha = 0.5;
      g.fillRect(Math.round(X(b.tick)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      g.fillStyle = c.line;
      g.globalAlpha = 0.9;
      for (let k = 1; k < b.beats; k++) g.fillRect(Math.round(X(b.tick + k * b.beatLen)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      if (step && step * v.ppt >= 10 && step < b.beatLen) {
        g.globalAlpha = 0.35;
        for (let t = b.tick + step; t < b.tick + b.len - 1; t += step) if (Math.abs((t - b.tick) % b.beatLen) > 1) g.fillRect(Math.round(X(t)) + 0.5, RULER_H, 1, gridBottom - RULER_H);
      }
      g.globalAlpha = 1;
    }
    if (endX < w) {
      g.fillStyle = c.frame1;
      g.fillRect(endX, RULER_H, w - endX, noteBottom - RULER_H);
    }
    if (this.loop) {
      const [la, lb] = [X(this.loop[0]), X(this.loop[1])];
      g.fillStyle = c.text;
      g.globalAlpha = 0.05;
      g.fillRect(la, RULER_H, lb - la, noteBottom - RULER_H);
      g.globalAlpha = 0.5;
      g.fillStyle = c.focus;
      g.fillRect(Math.round(la) - 1, RULER_H, 1, noteBottom - RULER_H);
      g.fillRect(Math.round(lb), RULER_H, 1, noteBottom - RULER_H);
      g.globalAlpha = 1;
    }
    // the other version underneath
    const ghost = this.overlay ? this.data.ghost : undefined;
    if (ghost) {
      g.fillStyle = c.textDim;
      g.globalAlpha = 0.25;
      for (const n of ghost) {
        if (n.end < tA || n.start > tB) continue;
        const r = noteRect(v, n);
        if (r && r.y < noteBottom && r.y + r.h > RULER_H) g.fillRect(r.x, r.y, r.w, r.h);
      }
      g.globalAlpha = 1;
    }
    // notes; selected ones also get an outline, so selection never rests on colour alone
    const d = this.drag;
    // While a move or resize is under way the selection stays faint where it was and shows solid where it goes.
    const moving = (d?.kind === 'move' || d?.kind === 'resize') && d.moved;
    for (const l of this.lanes) {
      if (!onScreen(l)) continue;
      for (let i = firstVisible(l, tA); i < l.notes.length; i++) {
        const n = l.notes[i];
        if (n.start > tB) break;
        if (n.end < tA) continue;
        const r = noteRect(v, n);
        if (!r) continue;
        stats.notes++;
        const on = sel.has(n.id);
        g.globalAlpha = on ? (moving ? 0.25 : 1) : 0.45 + (n.vel / 127) * 0.55;
        g.fillStyle = on ? c.accent : c.data;
        g.fillRect(r.x, r.y, r.w, r.h);
        g.globalAlpha = 1;
        if (on && !moving) {
          g.strokeStyle = c.text;
          g.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
        } else if (ghost && !this.ghostKeys.has(ghostKey(n))) {
          g.strokeStyle = c.focus;
          g.strokeRect(r.x - 0.5, r.y - 0.5, r.w + 1, r.h + 1);
        }
      }
    }
    if (moving) {
      const ns = this.selectedNotes();
      g.fillStyle = c.accent;
      g.strokeStyle = c.text;
      ns.forEach((n, i) => {
        const r = noteRect(v, d.kind === 'move' ? { ...n, start: n.start + d.dt, end: n.end + d.dt, pitch: n.pitch + d.dp } : { ...n, end: d.ends[i] ?? n.end });
        if (!r) return;
        g.fillRect(r.x, r.y, r.w, r.h);
        g.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      });
    }
    if (d?.kind === 'draw') {
      const r = noteRect(v, { track: d.lane.track, ch: d.lane.ch, pitch: d.pitch, start: d.start, end: d.end });
      if (r) {
        g.fillStyle = c.accent;
        g.fillRect(r.x, r.y, r.w, r.h);
      }
    }
    if (d?.kind === 'box') {
      g.strokeStyle = c.focus;
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(d.x0, d.x1) + 0.5, Math.min(d.y0, d.y1) + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      g.setLineDash([]);
    }
    g.restore();

    // labels: lane names, note or drum names per row
    g.fillStyle = c.frame1;
    g.fillRect(0, RULER_H, LABEL_W, noteBottom - RULER_H);
    g.save();
    g.beginPath();
    g.rect(0, RULER_H, LABEL_W, noteBottom - RULER_H);
    g.clip();
    for (const l of this.lanes) {
      if (!onScreen(l)) continue;
      const top = laneTop(v, l);
      g.fillStyle = c.text;
      g.font = `600 ${c.fsLabel} ${c.fontUi}`;
      g.fillText(fitText(g, l.name, LABEL_W - 12), 6, top + 13);
      g.font = `${c.fsLabel} ${l.drum ? c.fontUi : c.fontNum}`;
      for (let r = 0; r < l.rows.length; r++) {
        const p = l.rows[r];
        const y = rowY(v, l, r);
        if (y + l.rowH < RULER_H || y > noteBottom) continue;
        if (!l.drum && isBlackKey(p)) {
          g.fillStyle = c.frame0;
          g.fillRect(LABEL_W - 28, y, 28, l.rowH);
        }
        // Piano rows name every C, and every row once they are tall enough to read.
        const label = l.drum || p % 12 === 0 || l.rowH >= 12 ? rowName(p, l.ch, l.drum, this.opts.drumName) : '';
        if (label) {
          g.fillStyle = l.drum ? c.text : c.textDim;
          g.fillText(fitText(g, label, LABEL_W - 12), l.drum ? 8 : LABEL_W - 30 - g.measureText(label).width, y + Math.min(l.rowH, 12) - 1);
        }
      }
      g.fillStyle = c.line;
      g.fillRect(0, top + l.height - 1, LABEL_W, 1);
    }
    g.restore();
    g.fillStyle = c.line;
    g.fillRect(LABEL_W - 1, RULER_H, 1, noteBottom - RULER_H);

    // ruler
    g.fillStyle = c.frame1;
    g.fillRect(0, 0, w, RULER_H);
    g.fillStyle = c.line;
    g.fillRect(0, RULER_H - 1, w, 1);
    g.save();
    g.beginPath();
    g.rect(LABEL_W, 0, w - LABEL_W, RULER_H);
    g.clip();
    if (this.loop) {
      // The loop as a band with a marker at each end; the focus colour keeps it apart from the playhead's.
      const [la, lb] = [X(this.loop[0]), X(this.loop[1])];
      g.fillStyle = c.focus;
      g.globalAlpha = 0.3;
      g.fillRect(la, 0, lb - la, RULER_H - 1);
      g.globalAlpha = 1;
      for (const [ex, dir] of [[la, 1], [lb, -1]] as const) {
        g.fillRect(Math.round(ex) - 1, 0, 2, RULER_H - 1);
        g.beginPath();
        g.moveTo(ex, 0);
        g.lineTo(ex + dir * 7, 0);
        g.lineTo(ex, 7);
        g.closePath();
        g.fill();
      }
    }
    g.font = `${c.fsLabel} ${c.fontNum}`;
    let lastLabel = -1e9;
    for (const b of this.bars) {
      if (b.tick > tB) break;
      const bx = X(b.tick);
      if (b.tick + b.len < tA || bx - lastLabel < 28) continue;
      lastLabel = bx;
      g.fillStyle = c.textDim;
      g.fillRect(Math.round(bx), 4, 1, RULER_H - 5);
      g.fillStyle = c.text;
      g.fillText(String(b.n), bx + 3, 13);
    }
    g.restore();
    g.fillStyle = c.textDim;
    g.font = `${c.fsLabel} ${c.fontUi}`;
    g.fillText('Bar', 6, 13);

    // velocity lane
    const vt = noteBottom;
    g.fillStyle = c.frame1;
    g.fillRect(0, vt, w, VEL_H);
    g.fillStyle = c.line;
    g.fillRect(0, vt, w, 1);
    g.fillStyle = c.textDim;
    g.fillText('Velocity', 6, vt + 14);
    g.save();
    g.beginPath();
    g.rect(LABEL_W, vt + 1, w - LABEL_W, VEL_H - 1);
    g.clip();
    const vh = VEL_H - 10;
    const base = vt + VEL_H - 4;
    for (const l of this.lanes)
      for (let i = firstVisible(l, tA); i < l.notes.length; i++) {
        const n = l.notes[i];
        if (n.start > tB) break;
        if (n.start < tA) continue;
        const on = sel.has(n.id);
        const dragged = d?.kind === 'velbar' && (d.note.id === n.id || (on && sel.has(d.note.id)));
        const bh = ((dragged ? d.vel : n.vel) / 127) * vh;
        g.fillStyle = on ? c.accent : c.data;
        g.globalAlpha = on ? 1 : 0.6;
        g.fillRect(Math.round(X(n.start)), base - bh, on ? 4 : 3, bh);
      }
    g.globalAlpha = 1;
    if (d?.kind === 'velline') {
      g.strokeStyle = c.focus;
      g.beginPath();
      g.moveTo(d.x0, base - (d.v0 / 127) * vh);
      g.lineTo(d.x1, base - (d.v1 / 127) * vh);
      g.stroke();
    }
    g.restore();

    // playhead
    const px = X(this.playhead);
    if (px >= LABEL_W && px <= w && (this.playing || this.playhead > 0)) {
      g.fillStyle = c.accent;
      g.fillRect(Math.round(px), 0, 2, h);
    }
    this.lastDrawStats = stats;
    this.lastDrawMs = performance.now() - t0;
    this.el.dataset.drawMs = this.lastDrawMs.toFixed(1);
  }

  // ── pointer ──

  private local(e: MouseEvent) {
    const r = this.scroller.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Keys reach the roll only on its focused scroll area, so typing in the toolbar's controls never edits notes. */
  private onKey(e: KeyboardEvent) {
    // Typing in a form field keeps its own keys: Backspace there must never delete notes.
    if (e.target instanceof HTMLElement && e.target.closest('input, select, textarea, [contenteditable="true"]')) return;
    // Escape first cancels a drag in progress; without one it selects none, through the key map. Either way the
    // press is used up, so the tool's own Escape (stop) doesn't run as well.
    if (e.key === 'Escape' && this.cancelDrag()) {
      e.preventDefault();
      return;
    }
    if (e.target !== this.scroller || this.drag) return;
    const a = rollKeyAction(e);
    if (a && this.act(a)) e.preventDefault();
  }

  /** Does what a key asks; false when it doesn't apply (no selection, empty clipboard), so the key stays the page's. */
  private act(a: RollKeyAction): boolean {
    const sel = this.selectedNotes();
    if (a.do === 'selectAll') {
      this.selectAll();
      return true;
    }
    if (a.do === 'paste') {
      if (!this.clip.length) return false;
      this.pasteAt(Math.max(0, snapTo(this.playhead, this.step)), this.clip, 'Paste');
      return true;
    }
    if (!sel.length) return false;
    switch (a.do) {
      case 'selectNone':
        this.selectNone();
        break;
      case 'delete':
        this.deleteSelected();
        break;
      case 'copy':
        this.clip = toClip(sel);
        break;
      case 'cut':
        this.clip = toClip(sel);
        this.send(sel.map((n) => ({ kind: 'delete', id: n.id })), `Cut ${notesWord(sel.length)}`);
        break;
      case 'duplicate': {
        const [, end] = this.selectionRange()!;
        const step = this.step;
        this.pasteAt(step ? Math.ceil(end / step - 1e-9) * step : end, toClip(sel), 'Duplicate');
        break;
      }
      case 'nudge': {
        const step = a.fine ? 1 : this.step || this.data.ppq / 4;
        this.nudge(a.kind, a.kind === 'pitch' ? a.dir * (a.octave ? 12 : 1) : a.kind === 'velocity' ? a.dir : a.dir * step, a.dir);
        break;
      }
    }
    return true;
  }

  private pasteAt(at: number, clip: ClipNote[], verb: string) {
    const edits: RollEdit[] = clip.map((c) => ({ kind: 'add', track: c.track, ch: c.ch, pitch: c.pitch, vel: c.vel, start: at + c.dt, end: at + c.dt + c.len }));
    this.send(edits, `${verb} ${notesWord(edits.length)}`);
  }

  /**
   * One arrow-key step. Steps of one kind in a quick row, on the same selection and with nothing else changing the
   * notes in between, restate the run from the notes before its first step, so the host keeps one undo step for it.
   */
  private nudge(kind: NudgeKind, by: number, rowDir: number) {
    const now = performance.now();
    const sel = this.selectedNotes();
    const prev = this.run;
    const run = prev && prev.kind === kind && now - prev.at < NUDGE_PAUSE && this.untouchedSince(prev) ? prev : null;
    const base = run ? run.base : sel;
    const drumRows = run ? run.drumRows : new Map(this.lanes.filter((l) => l.drum).map((l) => [laneKey(l), l.rows]));
    const from = run ? run.total : { by: 0, rows: 0 };
    const min = this.step || 1;
    const { edits, total } = nudgeEdits(base, kind, { by: from.by + by, rows: from.rows + rowDir }, min, (n) => (n.ch === 9 ? drumRows.get(laneKey(n)) : undefined));
    if (run) run.at = now;
    if (total.by === from.by && total.rows === from.rows) return;
    const key = run ? run.key : `nudge-${++this.runs}`;
    const n = base.length;
    const label = kind === 'time' ? `Move ${notesWord(n)} ${total.by < 0 ? 'earlier' : 'later'}`
      : kind === 'pitch' ? `Move ${notesWord(n)} ${total.by + total.rows < 0 ? 'down' : 'up'}`
      : kind === 'velocity' ? `Change velocity of ${notesWord(n)}`
      : `Resize ${notesWord(n)}`;
    // What the data should hold once the host has applied this step: checked at the next press.
    const moved = new Map(base.map((b) => [b.id, applyEdits(b, edits)]));
    const expect = new Map(this.data.notes.map((d) => [d.id, ghostKey(moved.get(d.id) ?? d)]));
    this.run = { kind, key, base, drumRows, total, at: now, expect };
    this.send(edits, label, { key, replaces: !!run });
  }

  /** Whether the notes are exactly as the run's last step left them and the selection is still the run's notes. */
  private untouchedSince(run: NudgeRun): boolean {
    const notes = this.data.notes;
    if (notes.length !== run.expect.size || this.selected.size !== run.base.length) return false;
    if (!run.base.every((b) => this.selected.has(b.id))) return false;
    return notes.every((n) => run.expect.get(n.id) === ghostKey(n));
  }

  private onWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    this.zoom(e.deltaY < 0 ? 1.25 : 0.8, this.local(e).x);
  }

  private onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const { x, y } = this.local(e);
    if (x > this.w || y > this.h) return; // on a scrollbar
    this.scroller.focus();
    e.preventDefault();
    this.dragPointer = e.pointerId;
    this.dragSelection = new Set(this.selected);
    const v = this.geometry();
    if (y < RULER_H) {
      if (x < LABEL_W) return;
      this.scroller.setPointerCapture(e.pointerId);
      this.drag = { kind: 'ruler', x0: x, edge: this.loopEdgeAt(x), moved: false, before: this.loop };
      return;
    }
    if (y > this.h - VEL_H) {
      if (x < LABEL_W) return;
      this.scroller.setPointerCapture(e.pointerId);
      const vel = velFromY(y, this.h - VEL_H);
      const bar = velBarAt(v, x, this.selected);
      this.drag = bar ? { kind: 'velbar', note: bar, vel } : { kind: 'velline', x0: x, v0: vel, x1: x, v1: vel };
      this.draw();
      return;
    }
    this.scroller.setPointerCapture(e.pointerId);
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (x < LABEL_W) {
      const ids = notesAtLabel(v, y).map((n) => n.id);
      this.setSelection(new Set(add ? [...this.selected, ...ids] : ids));
      return;
    }
    const hit = noteAt(v, x, y);
    const drawing = this.tool === 'draw';
    if (hit && drawing && hit.ch === 9) {
      // Drum lanes work like a step grid: drawing on a hit removes it.
      this.send([{ kind: 'delete', id: hit.id }], 'Delete note');
      return;
    }
    if (hit) {
      if (add) {
        const next = new Set(this.selected);
        if (!next.delete(hit.id)) next.add(hit.id);
        this.setSelection(next);
        return;
      }
      // Pressing a note that is already part of the selection keeps the group, so a drag can carry all of it.
      const collapse = this.selected.has(hit.id);
      if (!collapse) this.setSelection(new Set([hit.id]));
      const r = noteRect(v, hit);
      this.drag = r && r.w >= 10 && x >= r.x + r.w - 5
        ? { kind: 'resize', anchor: hit, x0: x, moved: false, ends: [] }
        : { kind: 'move', anchor: hit, x0: x, y0: y, collapse, moved: false, dt: 0, dp: 0 };
      return;
    }
    const l = laneAt(v, y);
    if (drawing && l && y - laneTop(v, l) >= HEADER_H) {
      const from = xToTick(v, x);
      const [start, end] = drawSpan(from, undefined, this.step, e.altKey, this.data.ppq);
      const last = [...this.selected].pop();
      const vel = (last && this.byId.get(last)?.vel) || this.opts.drawVelocity || 100;
      this.drag = { kind: 'draw', lane: l, pitch: pitchAt(v, l, y), from, start, end, vel };
      this.draw();
      return;
    }
    const base = add ? new Set(this.selected) : new Set<string>();
    this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, base };
    this.preview = base;
    this.draw();
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    const { x, y } = this.local(e);
    if (!d) {
      this.scroller.style.cursor = this.cursorAt(x, y);
      return;
    }
    const v = this.geometry();
    const free = e.altKey;
    switch (d.kind) {
      case 'ruler': {
        if (!d.moved && Math.abs(x - d.x0) < CLICK_SLOP + 1) return;
        d.moved = true;
        if (d.edge !== null && this.loop) {
          const next = moveLoopEdge(this.bars, this.loop, d.edge, xToTick(v, x));
          this.loop = next.loop;
          d.edge = next.edge;
        } else this.loop = loopFromDrag(this.bars, xToTick(v, d.x0), xToTick(v, x));
        break;
      }
      case 'move': {
        if (!d.moved && Math.abs(x - d.x0) < CLICK_SLOP && Math.abs(y - d.y0) < CLICK_SLOP) return;
        d.moved = true;
        const l = laneOf(v, d.anchor);
        const pitch = l ? pitchAt(v, l, y) : d.anchor.pitch;
        Object.assign(d, moveDelta(d.anchor, this.selectedNotes(), (x - d.x0) / v.ppt, pitch, this.step, free));
        break;
      }
      case 'resize':
        d.moved ||= Math.abs(x - d.x0) >= 2;
        d.ends = resizeEnds(d.anchor, this.selectedNotes(), (x - d.x0) / v.ppt, this.step, free);
        break;
      case 'draw':
        [d.start, d.end] = drawSpan(d.from, xToTick(v, x), this.step, free, this.data.ppq);
        break;
      case 'velbar':
        d.vel = velFromY(y, this.h - VEL_H);
        break;
      case 'velline':
        d.x1 = x;
        d.v1 = velFromY(y, this.h - VEL_H);
        break;
      case 'box': {
        d.x1 = x;
        d.y1 = y;
        const preview = new Set(d.base);
        if (Math.abs(d.x1 - d.x0) > 2 || Math.abs(d.y1 - d.y0) > 2) for (const n of notesInBox(v, d.x0, d.y0, d.x1, d.y1)) preview.add(n.id);
        this.preview = preview;
        break;
      }
    }
    this.draw();
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (this.scroller.hasPointerCapture(e.pointerId)) this.scroller.releasePointerCapture(e.pointerId);
    const v = this.geometry();
    const sel = this.selectedNotes();
    switch (d.kind) {
      case 'ruler':
        if (d.moved && this.loop) this.opts.setLoop?.(this.loop);
        else this.opts.seek?.(Math.max(0, e.altKey ? Math.round(xToTick(v, d.x0)) : snapTo(xToTick(v, d.x0), this.step)));
        break;
      case 'move':
        if (!d.moved) {
          if (d.collapse) this.setSelection(new Set([d.anchor.id]));
        } else if (d.dt || d.dp) this.send(sel.map((n) => ({ kind: 'move', id: n.id, dt: d.dt, dp: d.dp })), `Move ${notesWord(sel.length)}`);
        break;
      case 'resize': {
        const edits: RollEdit[] = [];
        if (d.moved) sel.forEach((n, i) => d.ends[i] !== undefined && d.ends[i] !== n.end && edits.push({ kind: 'resize', id: n.id, end: d.ends[i] }));
        if (edits.length) this.send(edits, `Resize ${notesWord(edits.length)}`);
        break;
      }
      case 'draw':
        this.send([{ kind: 'add', track: d.lane.track, ch: d.lane.ch, pitch: d.pitch, vel: d.vel, start: d.start, end: d.end }], 'Draw note');
        break;
      case 'velbar': {
        if (!this.selected.has(d.note.id)) {
          if (d.vel !== d.note.vel) this.send([{ kind: 'velocity', id: d.note.id, vel: d.vel }], 'Change velocity');
          break;
        }
        const edits: RollEdit[] = sel.filter((n) => n.vel !== d.vel).map((n) => ({ kind: 'velocity', id: n.id, vel: d.vel }));
        if (edits.length) this.send(edits, `Change velocity of ${notesWord(edits.length)}`);
        break;
      }
      case 'velline': {
        if (Math.abs(d.x1 - d.x0) < CLICK_SLOP) break;
        const pool = sel.length ? sel : this.data.notes;
        const hits = velocityLine(pool, xToTick(v, d.x0), d.v0, xToTick(v, d.x1), d.v1);
        if (hits.length) this.send(hits.map((hv) => ({ kind: 'velocity', ...hv })), `Change velocity of ${notesWord(hits.length)}`);
        break;
      }
      case 'box': {
        const next = this.preview ?? d.base;
        this.preview = null;
        this.setSelection(next);
        return;
      }
    }
    this.draw();
  }

  /** The pointer shape that says what a press would do here. */
  private cursorAt(x: number, y: number): string {
    if (x < LABEL_W) return '';
    if (y < RULER_H) return this.loopEdgeAt(x) !== null ? 'ew-resize' : 'pointer';
    if (y > this.h - VEL_H) return 'ns-resize';
    const v = this.geometry();
    const hit = noteAt(v, x, y);
    const r = hit && noteRect(v, hit);
    if (r && r.w >= 10 && x >= r.x + r.w - 5) return 'ew-resize';
    return hit ? 'move' : '';
  }
}

function toClip(sel: readonly RollNote[]): ClipNote[] {
  const t0 = Math.min(...sel.map((n) => n.start));
  return sel.map((n) => ({ track: n.track, ch: n.ch, pitch: n.pitch, vel: n.vel, dt: n.start - t0, len: n.end - n.start }));
}

function fitText(g: CanvasRenderingContext2D, s: string, max: number): string {
  if (g.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}
