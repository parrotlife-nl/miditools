/**
 * The dashboard (proposal §10): cards on a 12-column CSS grid. Drag a card's header to move it, its corner to resize
 * it, or focus it and use the arrow keys (Shift + arrows resize). Every change goes through the layout logic in
 * layout.ts and is announced in a live region; the card bodies stay mounted, so only their grid position changes.
 */
import { h } from '@miditools/ui';
import type { Snapshot } from '../engine';
import type { CardBody, CardEnv, CardModule } from './cards/card';
import { CARDS } from './cards';
import {
  addCard,
  COLUMNS,
  defaultLayout,
  findCard,
  missingCards,
  moveBy,
  moveTo,
  removeCard,
  resizeBy,
  resizeTo,
  setView,
  startingLayout,
  STARTING,
  type CardPlacement,
  type Layout,
  type StartingId,
} from './layout';
import type { DashboardState, SavedLayout } from './store';

interface Mounted {
  mod: CardModule;
  frame: HTMLElement;
  body: CardBody;
  viewButtons: Map<string, HTMLButtonElement[]>;
}

/** Pointer travel before a press on a header or library item becomes a drag, so clicks stay clicks. */
const DRAG_PX = 4;
/** Auto-scroll while dragging: how close to the scroller's edge it starts, and pixels per frame. */
const EDGE_PX = 48;
const SCROLL_STEP = 12;

const cellText = (p: CardPlacement) => `column ${p.x + 1}, row ${p.y + 1}`;
const sizeText = (p: CardPlacement) => `${p.w} columns by ${p.h} rows`;

export class Dashboard {
  /** The grid; its parent scrolls. */
  el = h('div', { id: 'dashboard', class: 'grid' });
  /** Announces moves, resizes, adds and removals for screen readers. */
  live = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite', id: 'dash-live' });
  layout: Layout;
  saved: SavedLayout[] = [];
  /** Called after every committed change: persist it. */
  onChange: (state: DashboardState) => void = () => {};
  /** Called after every render: the library refreshes its list. */
  onRender: () => void = () => {};
  /** The keyboard removed the last card: focus has nowhere left in the grid, so the app moves it to the library. */
  focusLibrary: () => void = () => {};
  private mounted = new Map<string, Mounted>();
  private last: Snapshot | null = null;
  private env: CardEnv | null = null;
  private hint = h('p', { id: 'card-keys', class: 'sr-only' }, 'Arrow keys move the card, Shift and arrow keys resize it.');

  constructor(
    layout: Layout = defaultLayout(),
    private cards: Readonly<Record<string, CardModule>> = CARDS,
  ) {
    this.layout = layout;
    this.render(layout, { reorder: true });
  }

  state = (): DashboardState => ({ layout: this.layout, saved: this.saved });

  /** Card modules not on the dashboard, for the library. */
  missing = (): CardModule[] => missingCards(this.layout, this.cards).map((c) => this.cards[c.id]);

  /** Restore a stored dashboard without saving it again. */
  restore(state: DashboardState) {
    this.saved = state.saved;
    this.layout = state.layout;
    this.render(this.layout, { reorder: true });
  }

  private commit(layout: Layout, say?: string, focus?: string) {
    this.layout = layout;
    this.render(layout, { reorder: true, focus });
    if (say) this.announce(say);
    this.onChange(this.state());
  }

  announce(text: string) {
    // Clear first, so the same sentence twice is read twice.
    this.live.textContent = '';
    setTimeout(() => (this.live.textContent = text), 30);
  }

  // ------------------------------------------------------------------ layout actions

  add(id: string, at?: { x: number; y: number }) {
    const layout = addCard(this.layout, id, at, this.cards);
    const p = findCard(layout, id);
    if (layout === this.layout || !p) return;
    this.commit(layout, `${this.cards[id].title} added at ${cellText(p)}.`, id);
  }

  /** `keepFocus`: the keyboard was used, so focus moves on to a neighbouring card (a mouse click leaves the view still). */
  remove(id: string, keepFocus = true) {
    const mod = this.cards[id];
    if (!mod || !findCard(this.layout, id)) return;
    // Keep keyboard users in the grid: focus the next card, or the library when the grid is empty.
    const order = this.layout.cards.map((c) => c.id);
    const next = order[order.indexOf(id) + 1] ?? order[order.indexOf(id) - 1];
    this.commit(removeCard(this.layout, id), `${mod.title} removed; it is back in the card library.`, keepFocus ? next : undefined);
    if (keepFocus && !next) this.focusLibrary();
  }

  applyStarting(id: StartingId) {
    const start = STARTING.find((s) => s.id === id)!;
    this.commit(startingLayout(id, this.layout, this.cards), `${start.label} layout.`);
  }

  saveAs(name: string): string | null {
    const n = name.trim();
    if (!n) return null;
    const replaced = this.saved.some((s) => s.name === n);
    const copy: Layout = JSON.parse(JSON.stringify(this.layout));
    this.saved = [...this.saved.filter((s) => s.name !== n), { name: n, layout: copy }].sort((a, b) => a.name.localeCompare(b.name));
    this.commit(this.layout, replaced ? `Layout “${n}” replaced.` : `Layout saved as “${n}”.`);
    return n;
  }

  openSaved(name: string) {
    const s = this.saved.find((x) => x.name === name);
    if (s) this.commit(JSON.parse(JSON.stringify(s.layout)), `Layout “${name}”.`);
  }

  deleteSaved(name: string) {
    if (!this.saved.some((s) => s.name === name)) return;
    this.saved = this.saved.filter((s) => s.name !== name);
    this.commit(this.layout, `Saved layout “${name}” deleted.`);
  }

  setView(cardId: string, group: string, value: string) {
    const m = this.mounted.get(cardId);
    const layout = setView(this.layout, cardId, group, value, this.cards);
    if (!m || layout === this.layout) return;
    this.layout = layout;
    const views = findCard(layout, cardId)!.views;
    for (const b of m.viewButtons.get(group) ?? []) b.setAttribute('aria-pressed', String(b.dataset.value === value));
    if (this.last && this.env) m.body.update(this.last, views, this.env);
    this.onChange(this.state());
  }

  update(snap: Snapshot, env: CardEnv) {
    this.last = snap;
    this.env = env;
    for (const p of this.layout.cards) this.mounted.get(p.id)?.body.update(snap, p.views, env);
  }

  // ------------------------------------------------------------------ rendering

  /**
   * Show a layout: mount new cards, drop removed ones, place the rest. DOM order follows reading order (so Tab does)
   * but only on commit; moving nodes during a drag would end the pointer capture.
   */
  private render(layout: Layout, opts: { reorder?: boolean; focus?: string; dragging?: string } = {}) {
    const active = document.activeElement as HTMLElement | null;
    const focusId = opts.focus ?? active?.closest<HTMLElement>('.card')?.dataset.card;
    const focusWasFrame = !!opts.focus || active?.classList.contains('card');
    for (const [id, m] of this.mounted)
      if (!findCard(layout, id)) {
        m.frame.remove();
        this.mounted.delete(id);
      }
    for (const p of layout.cards) {
      let m = this.mounted.get(p.id);
      if (!m) {
        const mod = this.cards[p.id];
        if (!mod) continue;
        m = this.mount(mod, p);
        this.mounted.set(p.id, m);
        this.el.append(m.frame);
        if (this.last && this.env) m.body.update(this.last, p.views, this.env);
      }
      m.frame.style.gridColumn = `${p.x + 1} / span ${p.w}`;
      m.frame.style.gridRow = `${p.y + 1} / span ${p.h}`;
      m.frame.dataset.x = String(p.x);
      m.frame.dataset.y = String(p.y);
      m.frame.dataset.w = String(p.w);
      m.frame.dataset.h = String(p.h);
      m.frame.classList.toggle('dragging', opts.dragging === p.id);
      for (const [group, btns] of m.viewButtons) for (const b of btns) b.setAttribute('aria-pressed', String(b.dataset.value === p.views[group]));
    }
    if (opts.reorder) {
      const frames = layout.cards.map((p) => this.mounted.get(p.id)?.frame).filter((f): f is HTMLElement => !!f);
      if (frames.some((f, i) => this.el.children[i + 1] !== f)) this.el.replaceChildren(this.hint, ...frames);
      else if (this.el.firstChild !== this.hint) this.el.prepend(this.hint);
      const target = focusId ? this.mounted.get(focusId) : undefined;
      if (target && focusWasFrame && document.activeElement !== target.frame) {
        // Keep the view still: scroll only as far as needed to show the focused card.
        target.frame.focus({ preventScroll: true });
        target.frame.scrollIntoView?.({ block: 'nearest' });
      }
    }
    this.el.classList.toggle('empty', layout.cards.length === 0);
    // Not during a drag preview: rebuilding the library would detach the item that holds the pointer capture.
    if (!opts.dragging) this.onRender();
  }

  private mount(mod: CardModule, p: CardPlacement): Mounted {
    const body = mod.create();
    const titleId = `card-${mod.id}-title`;
    const viewButtons = new Map<string, HTMLButtonElement[]>();
    const switches = mod.views.map((g) => {
      const btns = g.options.map(([value, label]) => {
        const b = h('button', { type: 'button', 'aria-pressed': String(p.views[g.id] === value), 'data-value': value }, label);
        b.addEventListener('click', () => this.setView(mod.id, g.id, value));
        return b;
      });
      viewButtons.set(g.id, btns);
      return h('div', { class: 'seg', role: 'group', 'aria-label': `${mod.title}: ${g.label}` }, ...btns);
    });
    const close = h('button', { class: 'card-close', 'aria-label': `Remove ${mod.title}`, title: 'Remove this card; it goes back to the card library' }, '×');
    close.addEventListener('click', () => this.remove(mod.id, close.matches(':focus-visible')));
    const head = h('header', { class: 'card-head', title: 'Drag to move' }, h('h2', { id: titleId, title: mod.explain }, mod.title), h('div', { class: 'views' }, ...switches), close);
    const grip = h('div', { class: 'card-resize', 'aria-hidden': 'true', title: 'Drag to resize' });
    const frame = h(
      'section',
      { class: 'card', id: `card-${mod.id}`, 'aria-labelledby': titleId, 'aria-describedby': 'card-keys', 'aria-roledescription': 'card', 'data-card': mod.id, tabindex: '0' },
      head,
      body.el,
      grip,
    );
    head.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button, select, input, a')) return;
      this.dragCard(e, mod.id, 'move');
    });
    grip.addEventListener('pointerdown', (e) => this.dragCard(e, mod.id, 'resize'));
    frame.addEventListener('keydown', (e) => this.onCardKey(e, mod.id, frame));
    return { mod, frame, body, viewButtons };
  }

  // ------------------------------------------------------------------ keyboard

  private onCardKey(e: KeyboardEvent, id: string, frame: HTMLElement) {
    // Arrows act only on the focused card itself; inside its buttons they keep their own meaning.
    if (e.target !== frame || e.ctrlKey || e.metaKey || e.altKey) return;
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (!d) return;
    e.preventDefault();
    const mod = this.cards[id];
    if (e.shiftKey) {
      const r = resizeBy(this.layout, id, d[0], d[1], this.cards);
      const p = findCard(r.layout, id)!;
      if (r.changed) this.commit(r.layout, `${mod.title} resized to ${sizeText(p)}.`, id);
      else this.announce(`${mod.title} stays ${sizeText(p)}: that is its ${d[0] + d[1] > 0 ? 'largest' : 'smallest'} ${d[0] ? 'width' : 'height'} here.`);
    } else {
      const r = moveBy(this.layout, id, d[0], d[1], this.cards);
      if (r.changed) this.commit(r.layout, `${mod.title} moved to ${cellText(findCard(r.layout, id)!)}.`, id);
      else this.announce(`${mod.title} can't move further ${({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, string>)[e.key]}.`);
    }
  }

  // ------------------------------------------------------------------ pointer

  /** Grid geometry in pixels: cell pitch and where the grid starts on screen. */
  private metrics() {
    const r = this.el.getBoundingClientRect();
    const cs = getComputedStyle(this.el);
    const colGap = parseFloat(cs.columnGap) || 0;
    const rowGap = parseFloat(cs.rowGap) || 0;
    const row = parseFloat(cs.gridAutoRows) || 52;
    const col = (r.width - colGap * (COLUMNS - 1)) / COLUMNS;
    return { r, colStep: col + colGap, rowStep: row + rowGap };
  }

  /** The grid cell under a screen point, or null outside the grid's columns. */
  cellAt(clientX: number, clientY: number): { x: number; y: number } | null {
    const { r, colStep, rowStep } = this.metrics();
    if (clientX < r.left || clientX > r.right || clientY < r.top - rowStep) return null;
    return { x: Math.floor((clientX - r.left) / colStep), y: Math.max(0, Math.floor((clientY - r.top) / rowStep)) };
  }

  /** The element that scrolls the grid (#dash-scroll in the app); the grid itself when it is not mounted there. */
  private scroller = (): HTMLElement => this.el.parentElement ?? this.el;

  /**
   * Follow one pointer press on `src` until it ends. Escape reverts (and is kept from the shared keys, so it does not
   * also stop the transport); a lost pointer capture counts as a cancel. Near the top or bottom edge of the scroller
   * the dashboard scrolls, and `move` runs again with the last pointer position.
   */
  private track(e: PointerEvent, src: HTMLElement, move: (x: number, y: number) => void, finish: (cancelled: boolean) => void) {
    src.setPointerCapture?.(e.pointerId);
    let last = { x: e.clientX, y: e.clientY };
    let raf = 0;
    const scroller = this.scroller();
    const autoscroll = () => {
      raf = 0;
      const r = scroller.getBoundingClientRect();
      const edge = Math.min(EDGE_PX, r.height / 4);
      const inside = last.x >= r.left && last.x <= r.right;
      const step = !inside ? 0 : last.y < r.top + edge ? -SCROLL_STEP : last.y > r.bottom - edge ? SCROLL_STEP : 0;
      if (!step) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop === before) return;
      move(last.x, last.y);
      raf = requestAnimationFrame(autoscroll);
    };
    const onMove = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY };
      move(last.x, last.y);
      if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(autoscroll);
    };
    const done = (cancelled: boolean) => {
      src.removeEventListener('pointermove', onMove);
      src.removeEventListener('pointerup', onUp);
      src.removeEventListener('pointercancel', onCancel);
      src.removeEventListener('lostpointercapture', onCancel);
      window.removeEventListener('keydown', onKey, true);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      finish(cancelled);
    };
    const onUp = () => done(false);
    const onCancel = () => done(true);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (src.hasPointerCapture?.(e.pointerId)) src.releasePointerCapture(e.pointerId);
      done(true);
    };
    src.addEventListener('pointermove', onMove);
    src.addEventListener('pointerup', onUp);
    src.addEventListener('pointercancel', onCancel);
    src.addEventListener('lostpointercapture', onCancel);
    // Capture on window runs before the app's document-level shortcut handler.
    window.addEventListener('keydown', onKey, true);
  }

  private dragCard(e: PointerEvent, id: string, kind: 'move' | 'resize') {
    if (e.button !== 0) return;
    const start = findCard(this.layout, id);
    const m = this.mounted.get(id);
    if (!start || !m) return;
    const src = e.currentTarget as HTMLElement;
    e.preventDefault();
    const base = this.layout;
    const { colStep, rowStep } = this.metrics();
    const scroller = this.scroller();
    const scroll0 = scroller.scrollTop;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let preview: Layout = base;
    let active = kind === 'resize';
    if (active) m.frame.classList.add('resizing');
    const move = (x: number, y: number) => {
      const dx = x - x0;
      // The grid moves under a still pointer when the dashboard scrolls.
      const dy = y - y0 + scroller.scrollTop - scroll0;
      if (!active && Math.hypot(dx, dy) < DRAG_PX) return;
      active = true;
      const cx = Math.round(dx / colStep);
      const cy = Math.round(dy / rowStep);
      preview = kind === 'move' ? moveTo(base, id, start.x + cx, start.y + cy, this.cards) : resizeTo(base, id, start.w + cx, start.h + cy, this.cards);
      this.render(preview, { dragging: id });
    };
    this.track(e, src, move, (cancelled) => {
      m.frame.classList.remove('resizing');
      if (!active) return;
      const p = findCard(preview, id)!;
      const changed = p.x !== start.x || p.y !== start.y || p.w !== start.w || p.h !== start.h;
      if (cancelled || !changed) this.render(base, { reorder: true });
      else this.commit(preview, kind === 'move' ? `${m.mod.title} moved to ${cellText(p)}.` : `${m.mod.title} resized to ${sizeText(p)}.`);
    });
  }

  /**
   * Drag a card in from the library: while the pointer is over the grid the card appears where it would land and the
   * others make room; released outside the grid, or with Escape, nothing changes. `onEnd` says whether it was a drag
   * (so the click that follows is ignored).
   */
  dragFromLibrary(e: PointerEvent, id: string, src: HTMLElement, onEnd: (dragged: boolean) => void) {
    if (e.button !== 0) return;
    const mod = this.cards[id];
    if (!mod) return;
    const base = this.layout;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let active = false;
    let preview: Layout | null = null;
    const chip = h('div', { class: 'drag-chip', 'aria-hidden': 'true' }, mod.title);
    const move = (x: number, y: number) => {
      if (!active && Math.hypot(x - x0, y - y0) < DRAG_PX) return;
      if (!active) document.body.append(chip);
      active = true;
      chip.style.left = `${x + 8}px`;
      chip.style.top = `${y + 8}px`;
      const cell = this.cellAt(x, y);
      const next = cell ? addCard(base, id, cell, this.cards) : null;
      chip.hidden = !!next;
      if (next !== preview) {
        preview = next;
        this.render(preview ?? base, { dragging: id });
      }
    };
    this.track(e, src, move, (cancelled) => {
      chip.remove();
      if (active && preview && !cancelled) this.commit(preview, `${mod.title} added at ${cellText(findCard(preview, id)!)}.`, id);
      else if (active) this.render(base, { reorder: true });
      onEnd(active);
    });
  }
}
