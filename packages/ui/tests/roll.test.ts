// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EditableRoll, barRange, bbt, gridTicks, noteAt, noteName, noteRect, notesInBox, rollBars, rollLanes, rowName, snapTo, xToTick,
  type RollData, type RollLayout, type RollNote,
} from '@miditools/ui';

const PPQ = 480;
let seq = 0;
const note = (track: number, ch: number, pitch: number, start: number, end: number, vel = 100): RollNote => ({ id: `n${seq++}`, track, ch, pitch, vel, start, end });

const drumName = (p: number, ch: number) => (ch === 9 ? ({ 36: 'Kick', 38: 'Snare' } as Record<number, string>)[p] : undefined);

function sample() {
  seq = 0;
  const notes = [
    note(0, 0, 60, 0, 480),
    note(0, 0, 64, 480, 960),
    note(0, 0, 67, 960, 1920),
    note(1, 9, 36, 0, 120),
    note(1, 9, 38, 480, 600),
    note(1, 9, 36, 960, 1080),
    note(0, 1, 48, 0, 1920),
  ];
  const data: RollData = { notes, ppq: PPQ, meters: [{ tick: 0, count: 4, unit: 4 }], length: 1920, trackNames: ['Keys', 'Drums'] };
  return data;
}

const centre = (v: RollLayout, n: RollNote) => {
  const r = noteRect(v, n)!;
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
};

describe('roll model', () => {
  it('builds one lane per track and channel, sorted, drum lanes named through the option', () => {
    const lanes = rollLanes(sample().notes, ['Keys', 'Drums']);
    expect(lanes.map((l) => [l.track, l.ch, l.drum])).toEqual([[0, 0, false], [0, 1, false], [1, 9, true]]);
    expect(lanes[0].name).toBe('Keys · Ch 1');
    expect(lanes[2].name).toBe('Drums · Ch 10 drums');
    // drum lanes list only the sounds they use, high to low
    expect(lanes[2].rows).toEqual([38, 36]);
    expect(lanes[2].rows.map((p) => rowName(p, 9, true, drumName))).toEqual(['Snare', 'Kick']);
    expect(rowName(42, 9, true, drumName)).toBe('F#2');
    expect(rowName(36, 9, true)).toBe('C2');
    // piano lanes span the music plus room, at least an octave, top row first
    const piano = lanes[0].rows;
    expect(piano[0]).toBeGreaterThanOrEqual(69);
    expect(piano[piano.length - 1]).toBeLessThanOrEqual(58);
    expect(piano).toEqual([...piano].sort((a, b) => b - a));
    expect(lanes[1].rows.length).toBeGreaterThanOrEqual(12);
    // lanes stack
    expect(lanes[1].y).toBe(lanes[0].height);
    expect(lanes[2].y).toBe(lanes[0].height + lanes[1].height);
    expect(rollLanes([note(3, 0, 60, 0, 1)], [])[0].name).toBe('Track 4 · Ch 1');
  });

  it('names notes with middle C as C4', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(61)).toBe('C#4');
    expect(noteName(0)).toBe('C-1');
  });

  it('builds bars from meters, through a meter change', () => {
    // two bars of 4/4, then 3/4 to the end
    const bars = rollBars([{ tick: 0, count: 4, unit: 4 }, { tick: 3840, count: 3, unit: 4 }], PPQ, 3840 + 1440 * 2 + 10);
    expect(bars.map((b) => [b.n, b.tick, b.len, b.beats])).toEqual([
      [1, 0, 1920, 4],
      [2, 1920, 1920, 4],
      [3, 3840, 1440, 3],
      [4, 5280, 1440, 3],
      [5, 6720, 1440, 3],
    ]);
    expect(rollBars([{ tick: 0, count: 6, unit: 8 }], PPQ, 1440)[0]).toMatchObject({ len: 1440, beats: 6, beatLen: 240 });
    expect(bbt(bars, 3840 + 480 + 7)).toBe('3:2:7');
    expect(barRange(bars, [2000, 4000])).toEqual([1920, 5280]);
  });

  it('snaps to grids, triplets included', () => {
    expect(gridTicks('1/16', PPQ)).toBe(120);
    expect(gridTicks('1/4', PPQ)).toBe(480);
    expect(gridTicks('1/8T', PPQ)).toBe(160);
    expect(gridTicks('1/16T', PPQ)).toBe(80);
    expect(gridTicks('off', PPQ)).toBe(0);
    expect(snapTo(170, 120)).toBe(120);
    expect(snapTo(181, 120)).toBe(240);
    expect(snapTo(250, 160)).toBe(320);
    expect(snapTo(12.6, 0)).toBe(13);
  });

  it('hit-tests a note at a point, and misses beside it', () => {
    const d = sample();
    const v: RollLayout = { lanes: rollLanes(d.notes, d.trackNames), ppt: 0.1, scrollX: 0, scrollY: 0 };
    const [c4, e4] = d.notes;
    const snare = d.notes[4];
    expect(noteAt(v, centre(v, c4).x, centre(v, c4).y)?.id).toBe(c4.id);
    expect(noteAt(v, centre(v, snare).x, centre(v, snare).y)?.id).toBe(snare.id);
    // the row of E4 but before it starts
    expect(noteAt(v, noteRect(v, e4)!.x - 10, centre(v, e4).y)).toBeNull();
    // the C4 time but one row up
    expect(noteAt(v, centre(v, c4).x, centre(v, c4).y - v.lanes[0].rowH)).toBeNull();
    // scrolling moves the hit with it
    const scrolled = { ...v, scrollX: 20 };
    expect(noteAt(scrolled, centre(v, e4).x - 20, centre(v, e4).y)?.id).toBe(e4.id);
  });

  it('box-selects notes across lanes', () => {
    const d = sample();
    const v: RollLayout = { lanes: rollLanes(d.notes, d.trackNames), ppt: 0.1, scrollX: 0, scrollY: 0 };
    const [c4, , , kick, snare, kick2, low] = d.notes;
    // from just inside C4's start down to the kick row at the snare's time
    const a = { x: 136, y: centre(v, c4).y };
    const b = { x: centre(v, snare).x, y: centre(v, kick).y };
    const ids = notesInBox(v, a.x, a.y, b.x, b.y).map((n) => n.id).sort();
    expect(ids).toEqual([c4.id, kick.id, snare.id, low.id].sort());
    expect(ids).not.toContain(kick2.id);
  });
});

describe('EditableRoll selection', () => {
  const disconnect = vi.fn();
  const schemeListeners = new Set<() => void>();
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() { disconnect(); } });
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: (_: string, f: () => void) => schemeListeners.add(f),
      removeEventListener: (_: string, f: () => void) => schemeListeners.delete(f),
    }));
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
  });

  let roll: EditableRoll;
  let data: RollData;
  let changed: ReturnType<typeof vi.fn<(ids: ReadonlySet<string>) => void>>;
  let scroller: HTMLElement;
  beforeEach(() => {
    changed = vi.fn<(ids: ReadonlySet<string>) => void>();
    roll = new EditableRoll({ drumName, selectionChanged: changed });
    document.body.replaceChildren(roll.el);
    scroller = roll.el.querySelector('.mt-roll-scroll')!;
    Object.defineProperty(scroller, 'clientWidth', { value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { value: 600 });
    data = sample();
    roll.setData(data);
  });
  afterEach(() => roll.destroy());

  const fire = (type: string, p: { x: number; y: number }, mods: MouseEventInit = {}) =>
    scroller.dispatchEvent(new MouseEvent(type, { clientX: p.x, clientY: p.y, button: 0, bubbles: true, ...mods }));
  const click = (n: RollNote, mods: MouseEventInit = {}) => {
    const p = centre(roll.geometry(), n);
    fire('pointerdown', p, mods);
    fire('pointerup', p, mods);
  };
  const ids = () => [...roll.selectedIds].sort();

  it('clicks select one note; shift- and ctrl-click toggle', () => {
    const [c4, e4, g4] = data.notes;
    click(c4);
    expect(ids()).toEqual([c4.id]);
    expect(roll.el.querySelector('.mt-roll-status')!.textContent).toContain('C4');
    click(e4, { shiftKey: true });
    expect(ids()).toEqual([c4.id, e4.id].sort());
    click(g4, { ctrlKey: true });
    expect(ids()).toHaveLength(3);
    click(e4, { shiftKey: true });
    expect(ids()).toEqual([c4.id, g4.id].sort());
    // a plain click on a selected note narrows the group to it
    click(g4);
    expect(ids()).toEqual([g4.id]);
    expect(roll.el.dataset.selected).toBe('1');
  });

  it('box-selects by dragging on empty space, and a click on empty space clears', () => {
    const v = roll.geometry();
    const [c4, , , kick, snare, , low] = data.notes;
    // from the empty row above C4, at C4's start, down to the kick row at the snare's time
    const start = { x: 136, y: centre(v, c4).y - v.lanes[0].rowH };
    const b = { x: centre(v, snare).x, y: centre(v, kick).y };
    fire('pointerdown', start);
    fire('pointermove', b);
    expect(changed).not.toHaveBeenCalled(); // only once it ends
    fire('pointerup', b);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual([c4.id, kick.id, snare.id, low.id].sort());
    fire('pointerdown', { x: 990, y: start.y });
    fire('pointerup', { x: 990, y: start.y });
    expect(ids()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('shift-drag adds a box to the selection', () => {
    const v = roll.geometry();
    const [, , g4, , , kick2] = data.notes;
    click(g4);
    const r = noteRect(v, kick2)!;
    fire('pointerdown', { x: r.x - 3, y: r.y + 1 }, { shiftKey: true });
    fire('pointermove', { x: r.x + 5, y: r.y + r.h - 1 }, { shiftKey: true });
    fire('pointerup', { x: r.x + 5, y: r.y + r.h - 1 }, { shiftKey: true });
    expect(ids()).toEqual([g4.id, kick2.id].sort());
  });

  it('reports the selection range and calls selectionChanged once per change', () => {
    expect(roll.selectionRange()).toBeNull();
    roll.select([data.notes[1].id, data.notes[3].id]);
    expect(roll.selectionRange()).toEqual([0, 960]);
    expect(changed).toHaveBeenCalledTimes(1);
    roll.select([data.notes[3].id, data.notes[1].id]); // same set: no change
    expect(changed).toHaveBeenCalledTimes(1);
    roll.selectAll();
    expect(roll.selectedNotes()).toHaveLength(7);
    expect(roll.selectionRange()).toEqual([0, 1920]);
    roll.selectNone();
    roll.selectNone();
    expect(changed).toHaveBeenCalledTimes(3);
    expect(changed.mock.calls[1][0].size).toBe(7);
    roll.select(['nope']);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('setData keeps selected ids that still exist and drops vanished ones', () => {
    roll.select([data.notes[0].id, data.notes[1].id]);
    expect(changed).toHaveBeenCalledTimes(1);
    // the host moved n0 (same id) and deleted n1
    const moved = { ...data.notes[0], start: 960, end: 1440 };
    roll.setData({ ...data, notes: [moved, ...data.notes.slice(2)] });
    expect(ids()).toEqual([moved.id]);
    expect(roll.selectedNotes()[0].start).toBe(960);
    expect(changed).toHaveBeenCalledTimes(2);
    // nothing vanished: no call
    roll.setData({ ...data, notes: [moved, ...data.notes.slice(2)] });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('clicking the name column selects a lane or a row', () => {
    const v = roll.geometry();
    const drums = v.lanes[2];
    const top = 20 + drums.y - v.scrollY;
    fire('pointerdown', { x: 10, y: top + 5 });
    fire('pointerup', { x: 10, y: top + 5 });
    expect(ids()).toEqual(drums.notes.map((n) => n.id).sort());
    const kickRow = top + 18 + drums.rowOf.get(36)! * drums.rowH + 2;
    fire('pointerdown', { x: 10, y: kickRow });
    fire('pointerup', { x: 10, y: kickRow });
    expect(ids()).toEqual([data.notes[3].id, data.notes[5].id].sort());
  });

  const key = (k: string, mods: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
    scroller.dispatchEvent(e);
    return e;
  };

  it('Ctrl+A or Cmd+A selects all and Escape selects none, with the focus on the roll', () => {
    roll.focus();
    expect(roll.focused).toBe(true);
    const e = key('a', { ctrlKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(ids()).toHaveLength(7);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0].size).toBe(7);
    key('Escape');
    expect(ids()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
    key('A', { metaKey: true, shiftKey: true });
    expect(ids()).toHaveLength(7);
    expect(changed).toHaveBeenCalledTimes(3);
    // other keys are left to the browser
    expect(key('a').defaultPrevented).toBe(false);
    expect(key('z', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  describe('with a drawing context', () => {
    const fills = { n: 0 };
    let realGetContext: typeof HTMLCanvasElement.prototype.getContext;
    beforeAll(() => {
      realGetContext = HTMLCanvasElement.prototype.getContext;
      const ctx = new Proxy({} as Record<string | symbol, unknown>, {
        get: (t, k) => (k in t ? t[k] : k === 'measureText' ? () => ({ width: 10 }) : k === 'fillRect' ? () => fills.n++ : () => {}),
        set: (t, k, v) => ((t[k] = v), true),
      });
      HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
    });
    afterEach(() => {
      document.documentElement.style.removeProperty('--accent');
    });
    afterAll(() => {
      HTMLCanvasElement.prototype.getContext = realGetContext;
    });

    it('all canvas text is drawn at --fs-label, never smaller (DESIGN.md Type)', () => {
      const fonts: string[] = [];
      const own = new Proxy({} as Record<string | symbol, unknown>, {
        get: (t, k) => (k in t ? t[k] : k === 'measureText' ? () => ({ width: 10 }) : () => {}),
        set: (t, k, v) => (k === 'font' && fonts.push(String(v)), (t[k] = v), true),
      });
      const shared = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = (() => own) as never;
      document.documentElement.style.setProperty('--fs-label', '12px');
      try {
        roll.refreshColors();
        roll.draw();
      } finally {
        HTMLCanvasElement.prototype.getContext = shared;
        document.documentElement.style.removeProperty('--fs-label');
      }
      expect(fonts.length).toBeGreaterThan(0);
      for (const f of fonts) expect(f).toMatch(/^(600 )?12px /);
    });

    it('refreshColors re-reads the tokens and redraws', () => {
      document.documentElement.style.setProperty('--accent', '#111111');
      roll.refreshColors();
      expect((roll as unknown as { colors: { accent: string } }).colors.accent).toBe('#111111');
      document.documentElement.style.setProperty('--accent', '#222222');
      roll.draw();
      expect((roll as unknown as { colors: { accent: string } }).colors.accent).toBe('#111111'); // read once
      const before = fills.n;
      roll.refreshColors();
      expect((roll as unknown as { colors: { accent: string } }).colors.accent).toBe('#222222');
      expect(fills.n).toBeGreaterThan(before);
      // a change of the system scheme does the same
      document.documentElement.style.setProperty('--accent', '#333333');
      for (const f of schemeListeners) f();
      expect((roll as unknown as { colors: { accent: string } }).colors.accent).toBe('#333333');
    });

    it('draws only the lanes and notes inside the view of a large file', () => {
      seq = 0;
      const notes: RollNote[] = [];
      for (let t = 0; t < 50; t++) for (let i = 0; i < 100; i++) notes.push(note(t, 0, 60 + (i % 12), i * 240, i * 240 + 200));
      const big: RollData = { notes, ppq: PPQ, meters: [{ tick: 0, count: 4, unit: 4 }], length: 24000, trackNames: [] };
      roll.setData(big);
      const v0 = roll.geometry();
      const at = (value: number) => ({ get: () => value, set: () => {}, configurable: true });
      Object.defineProperty(scroller, 'scrollTop', at(Math.round(v0.lanes[20].y)));
      Object.defineProperty(scroller, 'scrollLeft', at(400));
      const t0 = performance.now();
      roll.draw();
      expect(performance.now() - t0).toBeLessThan(1000);
      const v = roll.geometry();
      const noteBottom = 600 - 64;
      const tA = Math.max(0, xToTick(v, 132));
      const tB = xToTick(v, 1000);
      const shown = v.lanes.filter((l) => {
        const top = 20 + l.y - v.scrollY;
        return top <= noteBottom && top + l.height >= 20;
      });
      const expected = shown.flatMap((l) => l.notes).filter((n) => n.start <= tB && n.end >= tA).length;
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(10);
      expect(roll.lastDrawStats.lanes).toBe(shown.length);
      expect(roll.lastDrawStats.notes).toBe(expected);
      expect(expected).toBeGreaterThan(0);
      expect(expected).toBeLessThan(shown.length * 100);
    });

    it('destroy disconnects, cancels the pending fit frame and makes later calls harmless', () => {
      const { requestAnimationFrame: raf, cancelAnimationFrame: caf } = window;
      const frames = new Map<number, FrameRequestCallback>();
      let next = 1;
      vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => (frames.set(next, f), next++));
      const cancel = vi.fn((id: number) => frames.delete(id));
      vi.stubGlobal('cancelAnimationFrame', cancel);
      try {
        const fresh = new EditableRoll({ selectionChanged: changed });
        document.body.append(fresh.el);
        const fit = vi.spyOn(fresh, 'fit');
        fresh.setData(sample());
        expect(frames.size).toBe(1);
        const [id] = frames.keys();
        const listeners = schemeListeners.size;
        disconnect.mockClear();
        fresh.destroy();
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(cancel).toHaveBeenCalledWith(id);
        expect(frames.size).toBe(0);
        expect(fit).not.toHaveBeenCalled();
        expect(schemeListeners.size).toBe(listeners - 1);
        fresh.lastDrawStats = { lanes: -1, notes: -1 };
        fresh.setData(sample());
        fresh.draw();
        fresh.refreshColors();
        expect(frames.size).toBe(0);
        expect(fresh.lastDrawStats.lanes).toBe(-1);
        expect(changed).not.toHaveBeenCalled();
      } finally {
        vi.stubGlobal('requestAnimationFrame', raf);
        vi.stubGlobal('cancelAnimationFrame', caf);
      }
    });
  });
});
