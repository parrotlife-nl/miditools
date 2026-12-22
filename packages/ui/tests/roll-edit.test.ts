// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EditableRoll, drawSpan, loopFromDrag, moveDelta, moveLoopEdge, noteRect, registerKeys, resizeEnds, rollBars, tickToX, velFromY, velocityLine,
  type RollData, type RollEdit, type RollNote,
} from '@miditools/ui';

const PPQ = 480;
let seq = 0;
const note = (track: number, ch: number, pitch: number, start: number, end: number, vel = 100): RollNote => ({ id: `n${seq++}`, track, ch, pitch, vel, start, end });

function sample(length = 1920): RollData {
  seq = 0;
  const notes = [
    note(0, 0, 60, 0, 480),
    note(0, 0, 64, 480, 960, 90),
    note(0, 0, 67, 960, 1920, 80),
    note(1, 9, 36, 0, 120),
    note(1, 9, 38, 480, 600),
    note(1, 9, 36, 960, 1080),
    note(0, 1, 48, 0, 1920),
  ];
  return { notes, ppq: PPQ, meters: [{ tick: 0, count: 4, unit: 4 }], length, trackNames: ['Keys', 'Drums'] };
}

const bars4 = rollBars([{ tick: 0, count: 4, unit: 4 }], PPQ, 7680);

describe('roll edit maths', () => {
  const a = note(0, 0, 60, 480, 960);
  const b = note(0, 0, 125, 240, 300);

  it('moves on the grid, or free, never before tick 0 or past pitch 127', () => {
    expect(moveDelta(a, [a], 130, 62, 120, false)).toEqual({ dt: 120, dp: 2 });
    expect(moveDelta(a, [a], 130, 62, 120, true)).toEqual({ dt: 130, dp: 2 });
    expect(moveDelta(a, [a], 130, 60, 0, false)).toEqual({ dt: 130, dp: 0 });
    // b starts at 240 and sits at 125: the group stops there
    expect(moveDelta(a, [a, b], -1000, 70, 120, false)).toEqual({ dt: -240, dp: 2 });
  });

  it('resizes every note by the same amount, at least a grid step or a tick', () => {
    expect(resizeEnds(a, [a, b], 70, 120, false)).toEqual([1080, 420]);
    expect(resizeEnds(a, [a, b], -1000, 120, false)).toEqual([600, 360]);
    expect(resizeEnds(a, [a, b], -1000, 120, true)).toEqual([481, 241]);
    expect(resizeEnds(a, [a], -1000, 0, false)).toEqual([481]);
  });

  it('draws from the grid line before the press to the one after the pointer', () => {
    expect(drawSpan(250, undefined, 120, false, PPQ)).toEqual([240, 360]);
    expect(drawSpan(250, 500, 120, false, PPQ)).toEqual([240, 600]);
    expect(drawSpan(250, 100, 120, false, PPQ)).toEqual([240, 360]);
    expect(drawSpan(250.4, 500.2, 120, true, PPQ)).toEqual([250, 500]);
    expect(drawSpan(250, undefined, 0, false, PPQ)).toEqual([250, 370]);
    expect(drawSpan(250, 200, 0, false, PPQ)).toEqual([250, 251]);
  });

  it('reads velocities from the lane and interpolates a line, clamped', () => {
    expect(velFromY(6, 0)).toBe(127);
    expect(velFromY(60, 0)).toBe(1);
    expect(velFromY(-50, 0)).toBe(127);
    const ns = [note(0, 0, 60, 0, 1), note(0, 0, 60, 500, 501), note(0, 0, 60, 1000, 1001), note(0, 0, 60, 2000, 2001)];
    expect(velocityLine(ns, 0, 100, 1000, 50).map((h) => h.vel)).toEqual([100, 75, 50]);
    // drawn right to left, and steeper than the lane holds
    expect(velocityLine(ns, 1000, 300, 0, -100)).toEqual([
      { id: ns[0].id, vel: 1 },
      { id: ns[1].id, vel: 100 },
      { id: ns[2].id, vel: 127 },
    ]);
  });

  it('loops whole bars and moves loop edges to bar lines, swapping when crossed', () => {
    expect(loopFromDrag(bars4, 4000, 2000)).toEqual([1920, 5760]);
    expect(loopFromDrag(bars4, -50, 100)).toEqual([0, 1920]);
    expect(moveLoopEdge(bars4, [1920, 5760], 1, 7600)).toEqual({ loop: [1920, 7680], edge: 1 });
    expect(moveLoopEdge(bars4, [1920, 5760], 0, 7000)).toEqual({ loop: [5760, 7680], edge: 1 });
    expect(moveLoopEdge(bars4, [1920, 5760], 0, 5700)).toEqual({ loop: [1920, 5760], edge: 0 });
  });
});

describe('EditableRoll editing', () => {
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // jsdom has no matchMedia; the roll listens for colour-scheme changes.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
  });

  type EditFn = (edits: RollEdit[], label: string) => Iterable<string> | void;
  let roll: EditableRoll;
  let data: RollData;
  let edit: ReturnType<typeof vi.fn<EditFn>>;
  let seek: ReturnType<typeof vi.fn<(tick: number) => void>>;
  let setLoop: ReturnType<typeof vi.fn<(range: [number, number]) => void>>;
  let scroller: HTMLElement;
  const make = (d: RollData, opts: { drawVelocity?: number; edit?: EditFn } = {}) => {
    edit = vi.fn<EditFn>(opts.edit);
    seek = vi.fn();
    setLoop = vi.fn();
    roll = new EditableRoll({ edit, seek, setLoop, drawVelocity: opts.drawVelocity });
    document.body.replaceChildren(roll.el);
    scroller = roll.el.querySelector('.mt-roll-scroll')!;
    Object.defineProperty(scroller, 'clientWidth', { value: 1000 });
    Object.defineProperty(scroller, 'clientHeight', { value: 600 });
    data = d;
    roll.setData(d);
  };
  beforeEach(() => make(sample()));

  const fire = (type: string, p: { x: number; y: number }, mods: MouseEventInit = {}) =>
    scroller.dispatchEvent(new MouseEvent(type, { clientX: p.x, clientY: p.y, button: 0, bubbles: true, ...mods }));
  const drag = (from: { x: number; y: number }, to: { x: number; y: number }, mods: MouseEventInit = {}) => {
    fire('pointerdown', from, mods);
    fire('pointermove', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, mods);
    fire('pointermove', to, mods);
    fire('pointerup', to, mods);
  };
  const v = () => roll.geometry();
  /** A point inside a note, away from its right edge. */
  const inside = (n: RollNote) => {
    const r = noteRect(v(), n)!;
    return { x: r.x + 3, y: r.y + r.h / 2 };
  };
  const x = (tick: number) => tickToX(v(), tick);
  const px = (ticks: number) => ticks * v().ppt;
  const sent = (): [RollEdit[], string] => {
    expect(edit).toHaveBeenCalledTimes(1);
    return edit.mock.calls[0] as [RollEdit[], string];
  };

  it('moves a note on the grid and up a row', () => {
    const [c4] = data.notes;
    const p = inside(c4);
    drag(p, { x: p.x + px(130), y: p.y - v().lanes[0].rowH });
    expect(sent()).toEqual([[{ kind: 'move', id: c4.id, dt: 120, dp: 1 }], 'Move note']);
    expect([...roll.selectedIds]).toEqual([c4.id]);
  });

  it('moves off the grid with Alt held', () => {
    const [, e4] = data.notes;
    const p = inside(e4);
    drag(p, { x: p.x + px(130), y: p.y }, { altKey: true });
    expect(sent()).toEqual([[{ kind: 'move', id: e4.id, dt: 130, dp: 0 }], 'Move note']);
  });

  it('moves the whole selection by the pressed note', () => {
    const [c4, e4] = data.notes;
    roll.select([c4.id, e4.id]);
    const p = inside(e4);
    drag(p, { x: p.x + px(480), y: p.y + 2 * v().lanes[0].rowH });
    expect(sent()).toEqual([[{ kind: 'move', id: c4.id, dt: 480, dp: -2 }, { kind: 'move', id: e4.id, dt: 480, dp: -2 }], 'Move 2 notes']);
  });

  it('moves drum hits between the rows of their lane', () => {
    const snare = data.notes[4];
    const kick = data.notes[3];
    const p = inside(snare);
    drag(p, { x: p.x, y: inside(kick).y });
    expect(sent()).toEqual([[{ kind: 'move', id: snare.id, dt: 0, dp: -2 }], 'Move note']);
    edit.mockClear();
    // far below the lane: still the bottom drum row, no made-up pitch
    drag(inside(snare), { x: p.x, y: 590 - 64 });
    expect(sent()[0]).toEqual([{ kind: 'move', id: snare.id, dt: 0, dp: -2 }]);
  });

  it('sends nothing for a click without movement, which narrows a group to the note', () => {
    const [c4, e4] = data.notes;
    roll.select([c4.id, e4.id]);
    const p = inside(e4);
    fire('pointerdown', p);
    fire('pointermove', { x: p.x + 1, y: p.y + 1 });
    fire('pointerup', { x: p.x + 1, y: p.y + 1 });
    expect(edit).not.toHaveBeenCalled();
    expect([...roll.selectedIds]).toEqual([e4.id]);
    // a drag that lands back where it started changes nothing either
    drag(p, { x: p.x + 2, y: p.y });
    expect(edit).not.toHaveBeenCalled();
  });

  it('resizes the selection by its right edge, snapped and at least a grid step long', () => {
    const [c4, e4] = data.notes;
    roll.select([c4.id, e4.id]);
    const r = noteRect(v(), e4)!;
    const edge = { x: r.x + r.w - 2, y: r.y + r.h / 2 };
    drag(edge, { x: edge.x + px(70), y: edge.y });
    expect(sent()).toEqual([[{ kind: 'resize', id: c4.id, end: 600 }, { kind: 'resize', id: e4.id, end: 1080 }], 'Resize 2 notes']);
    edit.mockClear();
    drag(edge, { x: edge.x - px(2000), y: edge.y });
    expect(sent()).toEqual([[{ kind: 'resize', id: c4.id, end: 120 }, { kind: 'resize', id: e4.id, end: 600 }], 'Resize 2 notes']);
    edit.mockClear();
    drag(edge, { x: edge.x - px(2000), y: edge.y }, { altKey: true });
    expect(sent()[0]).toEqual([{ kind: 'resize', id: c4.id, end: 1 }, { kind: 'resize', id: e4.id, end: 481 }]);
  });

  it('draws a note of the dragged length with the draw tool, velocity from the option', () => {
    make(sample(), { drawVelocity: 90 });
    roll.setTool('draw');
    expect(roll.el.querySelector('[aria-pressed="true"]')!.textContent).toBe('Draw');
    const c4 = data.notes[0];
    const y = inside(c4).y - 2 * v().lanes[0].rowH; // D4's row
    drag({ x: x(250), y }, { x: x(500), y });
    expect(sent()).toEqual([[{ kind: 'add', track: 0, ch: 0, pitch: 62, vel: 90, start: 240, end: 600 }], 'Draw note']);
    edit.mockClear();
    // a click draws one grid step; the default velocity is 100
    make(sample());
    roll.setTool('draw');
    fire('pointerdown', { x: x(250), y });
    fire('pointerup', { x: x(250), y });
    expect(sent()[0]).toEqual([{ kind: 'add', track: 0, ch: 0, pitch: 62, vel: 100, start: 240, end: 360 }]);
  });

  it('draws with the last selected note\'s velocity and selects the ids the host returns', () => {
    make(sample(), {
      edit: (edits) => {
        const e = edits[0] as Extract<RollEdit, { kind: 'add' }>;
        const { kind: _, ...n } = e;
        roll.setData({ ...data, notes: [...data.notes, { id: 'new', ...n }] });
        return ['new'];
      },
    });
    const [, e4] = data.notes;
    roll.select([e4.id]);
    roll.setTool('draw');
    const y = inside(data.notes[0]).y - 2 * v().lanes[0].rowH;
    drag({ x: x(1500), y }, { x: x(1700), y });
    expect(sent()[0]).toEqual([{ kind: 'add', track: 0, ch: 0, pitch: 62, vel: 90, start: 1440, end: 1800 }]);
    expect([...roll.selectedIds]).toEqual(['new']);
  });

  it('selects returned ids at the next setData when the host applies the edit later', () => {
    make(sample(), { edit: () => ['later'] });
    const added: RollNote = { ...note(0, 0, 62, 1440, 1560), id: 'later' };
    roll.setTool('draw');
    const y = inside(data.notes[0]).y - 2 * v().lanes[0].rowH;
    fire('pointerdown', { x: x(1500), y });
    fire('pointerup', { x: x(1500), y });
    expect(roll.selectedIds.size).toBe(0);
    roll.setData({ ...data, notes: [...data.notes, added] });
    expect([...roll.selectedIds]).toEqual(['later']);
  });

  it('removes a drum hit drawn on, like a step grid', () => {
    roll.setTool('draw');
    const kick = data.notes[3];
    const p = inside(kick);
    fire('pointerdown', p);
    fire('pointerup', p);
    expect(sent()).toEqual([[{ kind: 'delete', id: kick.id }], 'Delete note']);
  });

  it('deletes the selection on request, and nothing without one', () => {
    roll.deleteSelected();
    expect(edit).not.toHaveBeenCalled();
    roll.select([data.notes[1].id, data.notes[5].id]);
    roll.deleteSelected();
    expect(sent()).toEqual([[{ kind: 'delete', id: data.notes[1].id }, { kind: 'delete', id: data.notes[5].id }], 'Delete 2 notes']);
  });

  const velTop = 600 - 64;

  it('sets one velocity by dragging its bar, clamped', () => {
    const g4 = data.notes[2];
    fire('pointerdown', { x: x(g4.start) + 1.5, y: velTop + 40 });
    fire('pointermove', { x: x(g4.start) + 1.5, y: velTop - 200 });
    fire('pointerup', { x: x(g4.start) + 1.5, y: velTop - 200 });
    expect(sent()).toEqual([[{ kind: 'velocity', id: g4.id, vel: 127 }], 'Change velocity']);
    edit.mockClear();
    fire('pointerdown', { x: x(g4.start) + 1.5, y: velTop + 40 });
    fire('pointermove', { x: x(g4.start) + 1.5, y: 900 });
    fire('pointerup', { x: x(g4.start) + 1.5, y: 900 });
    expect(sent()[0]).toEqual([{ kind: 'velocity', id: g4.id, vel: 1 }]);
  });

  it('sets the whole selection by dragging a selected note\'s bar, only that note by an unselected one', () => {
    const [, e4, g4] = data.notes;
    roll.select([e4.id, g4.id]);
    fire('pointerdown', { x: x(g4.start) + 1.5, y: velTop + 40 });
    fire('pointermove', { x: x(g4.start) + 1.5, y: velTop - 200 });
    fire('pointerup', { x: x(g4.start) + 1.5, y: velTop - 200 });
    expect(sent()).toEqual([[{ kind: 'velocity', id: e4.id, vel: 127 }, { kind: 'velocity', id: g4.id, vel: 127 }], 'Change velocity of 2 notes']);
    edit.mockClear();
    // E4's bar shares its tick with the snare's; neither is selected, so only the one under the pointer changes
    const [, , , , snare, , pad] = data.notes;
    roll.select([pad.id, g4.id]);
    fire('pointerdown', { x: x(e4.start) + 1.5, y: velTop + 40 });
    fire('pointermove', { x: x(e4.start) + 1.5, y: velTop - 200 });
    fire('pointerup', { x: x(e4.start) + 1.5, y: velTop - 200 });
    const [edits, label] = sent();
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ kind: 'velocity', vel: 127 });
    expect([e4.id, snare.id]).toContain((edits[0] as { id: string }).id);
    expect(label).toBe('Change velocity');
  });

  it('draws a velocity line over every note it crosses, or only the selected ones', () => {
    const from = { x: x(240), y: velTop + 6 };
    const to = { x: x(1260), y: velTop + 60 };
    drag(from, to);
    const [edits, label] = sent();
    const [c4, e4, g4, , snare, kick2] = data.notes;
    // 127 at tick 240 down to 1 at 1260: 97 at tick 480, 38 at 960
    const expected = [
      { kind: 'velocity', id: e4.id, vel: 97 },
      { kind: 'velocity', id: g4.id, vel: 38 },
      { kind: 'velocity', id: snare.id, vel: 97 },
      { kind: 'velocity', id: kick2.id, vel: 38 },
    ];
    expect(edits.map((e) => e.kind === 'velocity' && e.id).sort()).toEqual([e4.id, g4.id, snare.id, kick2.id].sort());
    expect(edits).toEqual(expected);
    expect(label).toBe('Change velocity of 4 notes');
    edit.mockClear();
    roll.select([e4.id, c4.id]);
    drag(from, to);
    expect(sent()).toEqual([[expected.find((e) => e.id === e4.id)], 'Change velocity of note']);
  });

  it('seeks on a ruler click, snapped to the grid', () => {
    fire('pointerdown', { x: x(250), y: 10 });
    fire('pointerup', { x: x(250), y: 10 });
    expect(seek).toHaveBeenCalledWith(240);
    expect(setLoop).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it('sets a loop of whole bars by dragging the ruler and moves a loop edge', () => {
    make(sample(7680));
    drag({ x: x(4000), y: 10 }, { x: x(2000), y: 10 });
    expect(setLoop).toHaveBeenCalledTimes(1);
    expect(setLoop).toHaveBeenCalledWith([1920, 5760]);
    expect(seek).not.toHaveBeenCalled();
    drag({ x: x(5760) + 2, y: 10 }, { x: x(7600), y: 10 });
    expect(setLoop).toHaveBeenLastCalledWith([1920, 7680]);
    drag({ x: x(1920) - 2, y: 10 }, { x: x(6000), y: 10 });
    expect(setLoop).toHaveBeenLastCalledWith([5760, 7680]);
    expect(setLoop).toHaveBeenCalledTimes(3);
    expect(edit).not.toHaveBeenCalled();
  });

  const key = (k: string, mods: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
    scroller.dispatchEvent(e);
    return e;
  };

  it('deletes the selection with Delete or Backspace, and leaves the keys alone without one', () => {
    roll.focus();
    expect(key('Delete').defaultPrevented).toBe(false);
    expect(key('Backspace').defaultPrevented).toBe(false);
    expect(edit).not.toHaveBeenCalled();
    roll.select([data.notes[1].id]);
    expect(key('Delete').defaultPrevented).toBe(true);
    expect(sent()).toEqual([[{ kind: 'delete', id: data.notes[1].id }], 'Delete note']);
    edit.mockClear();
    roll.select([data.notes[1].id, data.notes[2].id]);
    expect(key('Backspace').defaultPrevented).toBe(true);
    expect(sent()).toEqual([[{ kind: 'delete', id: data.notes[1].id }, { kind: 'delete', id: data.notes[2].id }], 'Delete 2 notes']);
  });

  describe('cancelling a drag', () => {
    let release: ReturnType<typeof vi.fn<(pointerId: number) => void>>;
    beforeEach(() => {
      release = vi.fn<(pointerId: number) => void>();
      scroller.hasPointerCapture = () => true;
      scroller.releasePointerCapture = release;
    });
    /** Presses and moves without releasing, then cancels with `stop` and releases where the pointer is. */
    const cancelled = (from: { x: number; y: number }, to: { x: number; y: number }, stop: () => void) => {
      fire('pointerdown', from);
      fire('pointermove', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
      fire('pointermove', to);
      stop();
      expect(release).toHaveBeenCalledTimes(1);
      fire('pointerup', to);
    };
    // The roll uses the press up, so the tool's Escape (registerKeys skips a prevented press) stops nothing.
    const escape = () => expect(key('Escape').defaultPrevented).toBe(true);

    it('Escape cancels a move: nothing sent, the selection as before the press', () => {
      const [c4, e4] = data.notes;
      roll.select([c4.id]);
      const p = inside(e4);
      cancelled(p, { x: p.x + px(480), y: p.y }, escape);
      expect(edit).not.toHaveBeenCalled();
      expect([...roll.selectedIds]).toEqual([c4.id]);
      // a second Escape, with no drag, selects none, and is used up too
      expect(key('Escape').defaultPrevented).toBe(true);
      expect(roll.selectedIds.size).toBe(0);
      // with nothing to cancel or clear, Escape is the page's
      expect(key('Escape').defaultPrevented).toBe(false);
    });

    it("the tool's Escape doesn't run when Escape cancels a drag or clears the selection, and runs after that", () => {
      const stop = vi.fn();
      const keys = registerKeys({ tool: 'toolbox', keys: [{ id: 'stop', shared: 'escape', run: stop }] });
      try {
        const [c4, e4] = data.notes;
        roll.select([c4.id]);
        const p = inside(e4);
        cancelled(p, { x: p.x + px(480), y: p.y }, escape);
        expect(stop).not.toHaveBeenCalled();
        key('Escape');
        expect(roll.selectedIds.size).toBe(0);
        expect(stop).not.toHaveBeenCalled();
        key('Escape');
        expect(stop).toHaveBeenCalledTimes(1);
      } finally {
        keys.dispose();
      }
    });

    it('Escape cancels a box select without changing the selection', () => {
      const [c4] = data.notes;
      roll.select([c4.id]);
      cancelled({ x: x(10), y: 40 }, { x: x(1900), y: 590 - 64 }, escape);
      expect([...roll.selectedIds]).toEqual([c4.id]);
      expect(edit).not.toHaveBeenCalled();
    });

    it('Escape cancels a velocity drag', () => {
      const g4 = data.notes[2];
      cancelled({ x: x(g4.start) + 1.5, y: velTop + 40 }, { x: x(g4.start) + 1.5, y: velTop - 200 }, escape);
      expect(edit).not.toHaveBeenCalled();
    });

    it('Escape cancels a ruler loop drag and restores the loop without setLoop', () => {
      make(sample(7680));
      scroller.hasPointerCapture = () => true;
      scroller.releasePointerCapture = release;
      roll.loop = [0, 1920];
      cancelled({ x: x(4000), y: 10 }, { x: x(2000), y: 10 }, escape);
      expect(roll.loop).toEqual([0, 1920]);
      expect(setLoop).not.toHaveBeenCalled();
      expect(seek).not.toHaveBeenCalled();
    });

    it('destroy during a drag releases the pointer and restores the loop, sending nothing', () => {
      make(sample(7680));
      scroller.hasPointerCapture = () => true;
      scroller.releasePointerCapture = release;
      cancelled({ x: x(4000), y: 10 }, { x: x(2000), y: 10 }, () => {
        expect(roll.loop).toEqual([1920, 5760]);
        roll.destroy();
      });
      expect(roll.loop).toBeNull();
      expect(setLoop).not.toHaveBeenCalled();
      expect(seek).not.toHaveBeenCalled();
    });
  });
});
