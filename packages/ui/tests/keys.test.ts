// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountAppShell, registerKeys, SHARED_KEYS, type AppShell, type KeyDef, type Keys, type KeysOptions } from '@miditools/ui';
import { attachPopover } from '../src/popover';

// Expected values are ui-conventions §5.1–§5.4 and §7, written out by hand.

let host: HTMLElement;
const live: { dispose(): void }[] = [];
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.replaceChildren(host);
});
afterEach(() => {
  live.splice(0).reverse().forEach((x) => x.dispose());
});

const shellFor = (): AppShell => {
  const s: AppShell = mountAppShell(host, {
    tool: 'score',
    main: { name: 'Score' },
    toolbar: true,
    left: { title: 'Voices', id: 'channels' },
    right: { title: 'Selection', id: 'inspector' },
    help: () => keys?.toggleOverlay(),
  });
  live.push(s);
  return s;
};
let keys: Keys | null = null;
const reg = (opts: Partial<KeysOptions> & { keys: readonly KeyDef[] }): Keys => {
  keys = registerKeys({ tool: 'score', ...opts });
  live.push(keys);
  return keys;
};
afterEach(() => (keys = null));

const ev = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const button = (attrs: Record<string, string>, text = '') => {
  const b = document.createElement('button');
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
  b.textContent = text;
  document.body.append(b);
  return b;
};

/** Score's keys (ref: Score's onKey and keysHelp; ui-conventions §5.1, §5.2), registered as Score will. */
function scoreKeys(ran: string[], controls: Record<string, HTMLElement> = {}, state = { sel: true }): KeyDef[] {
  const run = (id: string) => () => void ran.push(id);
  const sel = () => state.sel;
  return [
    { id: 'play', shared: 'play', run: run('play'), controls: controls.play ? [controls.play] : [], hint: 'play' },
    { id: 'record', shared: 'record', run: run('record'), controls: controls.record ? [controls.record] : [], hint: 'record' },
    { id: 'escape', shared: 'escape', run: run('escape'), hint: 'stop' },
    { id: 'loop', shared: 'loop', run: run('loop') },
    { id: 'metronome', shared: 'metronome', run: run('metronome'), hint: 'metronome' },
    { id: 'home', shared: 'home', run: run('home') },
    { id: 'undo', shared: 'undo', run: run('undo'), controls: controls.undo ? [controls.undo] : [], hint: 'undo' },
    { id: 'redo', shared: 'redo', run: run('redo'), controls: controls.redo ? [controls.redo] : [] },
    { id: 'select', shared: 'arrows', key: ['ArrowLeft', 'ArrowRight'], label: 'Select note', repeat: true, run: run('select'), hint: 'select note' },
    { id: 'semitone', shared: 'arrows', key: ['ArrowUp', 'ArrowDown'], label: 'Semitone', repeat: true, when: sel, run: run('semitone') },
    { id: 'rest', shared: 'delete', label: 'Turn into a rest', when: sel, run: run('rest') },
    { id: 'octave', key: ['Mod+ArrowUp', 'Mod+ArrowDown'], label: 'Octave', when: sel, run: run('octave') },
    { id: 'staff', key: ['Alt+ArrowUp', 'Alt+ArrowDown'], label: 'Staff', when: sel, run: run('staff') },
    { id: 'duration', key: ['1', '2', '3', '4', '6'], label: 'Duration', when: sel, run: run('duration') },
    { id: 'dot', key: '.', label: 'Dot', when: sel, run: run('dot') },
    { id: 'tie', key: 'T', label: 'Tie', when: sel, run: run('tie'), controls: controls.tie ? [controls.tie] : [] },
    { id: 'respell', key: 'J', label: 'Respell', when: sel, run: run('respell') },
    { id: 'enter', key: 'N', label: 'Enter note', when: sel, run: run('enter') },
    { id: 'accent', key: 'A', label: 'Accent', when: sel, run: run('accent') },
    { id: 'staccato', key: 'S', label: 'Staccato', when: sel, run: run('staccato') },
    { id: 'trill', key: 'W', label: 'Trill', when: sel, run: run('trill') },
    { id: 'ghost', key: 'G', label: 'Ghost', when: sel, run: run('ghost') },
    { id: 'voice', key: 'V', label: 'Voice', when: sel, run: run('voice') },
  ];
}

const ESC = 'Close, clear the selection or stop';

describe('registerKeys', () => {
  it('carries the shared map of §5.1, with short labels in the user’s words', () => {
    expect(SHARED_KEYS.map((s) => [s.id, s.keys, s.label])).toEqual([
      ['play', ['Space'], 'Play / stop'],
      ['record', ['R'], 'Record / stop'],
      ['escape', ['Escape'], ESC],
      ['marker', ['M'], 'Drop a marker'],
      ['loop', ['L'], 'Loop on / off'],
      ['metronome', ['K'], 'Metronome on / off'],
      ['home', ['Home'], 'Back to the start'],
      ['undo', ['Mod+Z'], 'Undo'],
      ['redo', ['Mod+Shift+Z', 'Ctrl+Y'], 'Redo'],
      ['open', ['Mod+O'], 'Open a file'],
      ['help', ['?'], 'Show these keys'],
      ['panels', ['[', ']'], 'Hide / show the left / right panel'],
      ['arrows', ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], 'Move the selection or change the value'],
      ['delete', ['Delete', 'Backspace'], 'Delete the selection'],
    ]);
  });

  it('refuses a key that clashes with the shared map or with another key', () => {
    const run = () => {};
    // Score's metronome on M: M is the marker.
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'm', key: 'M', label: 'Metronome', run }] })).toThrow(/reserved for “Drop a marker”/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'z', key: 'Ctrl+Z', label: 'Zoom', run }] })).toThrow(/reserved for “Undo”/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'z', key: 'Mod+Y', label: 'Yes', run }] })).toThrow(/reserved for “Redo”/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'q', key: '?', label: 'Help', run }] })).toThrow(/reserved/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'p', key: '[', label: 'Prev', run }] })).toThrow(/reserved/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 's', key: 'Space', label: 'Start', run }] })).toThrow(/reserved for “Play \/ stop”/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'r', shared: 'record', key: 'T', run }] })).toThrow(/not a key of record/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'h', shared: 'help' as never, run }] })).toThrow(/not a shared key/);
    expect(() =>
      registerKeys({ tool: 'score', keys: [{ id: 'a', key: 'T', label: 'Tie', run }, { id: 'b', key: 't', label: 'Tuplet', run }] }),
    ).toThrow(/b and a both use t/);
    expect(() => registerKeys({ tool: 'score', keys: [{ id: 'a', key: 'T', run }] })).toThrow(/needs a label/);
    // With a modifier the map doesn't name, the key is the tool's: Practice's Shift+arrows, Score's Alt+↑.
    reg({ keys: [{ id: 'a', key: ['Shift+ArrowLeft', 'Alt+ArrowUp', 'Shift+R'], label: 'Free', run }] });
  });

  it('ignores keys typed in text and number fields, textareas and contenteditable', () => {
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran) });
    const text = Object.assign(document.createElement('input'), { type: 'text' });
    const num = Object.assign(document.createElement('input'), { type: 'number' });
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    // jsdom has no isContentEditable.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    document.body.append(text, num, area, editable);
    for (const t of [text, num, area, editable]) {
      for (const k of [' ', 'r', 't', 'Escape']) expect(ev(k, {}, t).defaultPrevented).toBe(false);
      expect(ev('z', { ctrlKey: true }, t).defaultPrevented).toBe(false);
    }
    expect(ran).toEqual([]);
  });

  it('keeps Space and Enter on buttons, checkboxes, selects and summaries, and arrows on selects (§5.4)', () => {
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran) });
    const b = button({}, 'Tie');
    const check = Object.assign(document.createElement('input'), { type: 'checkbox' });
    const sel = document.createElement('select');
    const summary = document.createElement('summary');
    document.body.append(check, sel, summary);
    for (const t of [b, check, sel, summary]) expect(ev(' ', {}, t).defaultPrevented).toBe(false);
    expect(ev('ArrowDown', {}, sel).defaultPrevented).toBe(false);
    expect(ran).toEqual([]);
    // Other keys still work there.
    expect(ev('r', {}, b).defaultPrevented).toBe(true);
    expect(ev('t', {}, sel).defaultPrevented).toBe(true);
    expect(ran).toEqual(['record', 'tie']);
  });

  it('plays with Space on a transport button and on the control linked to it, and swallows its keyup', () => {
    const ran: string[] = [];
    const transport = document.createElement('div');
    const rec = button({ 'aria-label': 'Record' });
    const stop = button({ 'aria-label': 'Stop' });
    transport.append(rec, stop);
    document.body.append(transport);
    const play = button({ 'aria-label': 'Play' });
    reg({ keys: scoreKeys(ran, { play }), transport });
    expect(ev(' ', {}, stop).defaultPrevented).toBe(true);
    const up = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    stop.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(ev(' ', {}, play).defaultPrevented).toBe(true);
    expect(ran).toEqual(['play', 'play']);
  });

  it('applies the modifier rules', () => {
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran) });
    // Ctrl, Alt or Meta held: not R.
    for (const m of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) expect(ev('r', m).defaultPrevented).toBe(false);
    expect(ran).toEqual([]);
    // Shift doesn't change a letter (Caps Lock, Shift held).
    ev('R', { shiftKey: true });
    // Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y; not Cmd+Y.
    ev('z', { ctrlKey: true });
    ev('z', { metaKey: true });
    ev('Z', { ctrlKey: true, shiftKey: true });
    ev('z', { metaKey: true, shiftKey: true });
    ev('y', { ctrlKey: true });
    expect(ev('y', { metaKey: true }).defaultPrevented).toBe(false);
    // Arrows: plain, Ctrl/Cmd, Alt each their own; Shift+↑ is none of them.
    ev('ArrowUp');
    ev('ArrowUp', { ctrlKey: true });
    ev('ArrowDown', { metaKey: true });
    ev('ArrowUp', { altKey: true });
    expect(ev('ArrowUp', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(ran).toEqual(['record', 'undo', 'undo', 'redo', 'redo', 'redo', 'semitone', 'octave', 'octave', 'staff']);
  });

  it('takes AltGr as no modifier, and runs a held key once unless it repeats', () => {
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran) });
    const altGr = new KeyboardEvent('keydown', { key: '.', ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(altGr, 'getModifierState', { value: (m: string) => m === 'AltGraph' });
    document.body.dispatchEvent(altGr);
    expect(ran).toEqual(['dot']);
    // A held R does nothing more, but the press is still taken.
    expect(ev('r', { repeat: true }).defaultPrevented).toBe(true);
    ev('ArrowRight', { repeat: true });
    expect(ran).toEqual(['dot', 'select']);
  });

  it('leaves a key alone while its condition is false', () => {
    const ran: string[] = [];
    const state = { sel: false };
    reg({ keys: scoreKeys(ran, {}, state) });
    expect(ev('t').defaultPrevented).toBe(false);
    state.sel = true;
    expect(ev('t').defaultPrevented).toBe(true);
    expect(ran).toEqual(['tie']);
  });

  it('sets title and aria-keyshortcuts on linked controls, and puts back what was there on dispose', () => {
    const record = button({ 'aria-label': 'Record' });
    const play = button({ 'aria-label': 'Play', title: 'Play from the cursor' });
    const undo = button({}, 'Undo');
    const redo = button({}, 'Redo');
    const tie = button({ 'aria-keyshortcuts': 'X' }, 'Tie');
    const k = reg({ keys: scoreKeys([], { record, play, undo, redo, tie }) });
    expect([record, play, undo, redo, tie].map((b) => [b.title, b.getAttribute('aria-keyshortcuts')])).toEqual([
      ['Record (R)', 'R'],
      ['Play (Space)', 'Space'],
      ['Undo (Ctrl+Z)', 'Control+Z Meta+Z'],
      ['Redo (Ctrl+Shift+Z)', 'Control+Shift+Z Meta+Shift+Z Control+Y'],
      ['Tie (T)', 'T'],
    ]);
    k.dispose();
    expect([record, play, undo, redo, tie].map((b) => [b.getAttribute('title'), b.getAttribute('aria-keyshortcuts')])).toEqual([
      [null, null],
      ['Play from the cursor', null],
      [null, null],
      [null, null],
      [null, 'X'],
    ]);
  });

  it('lists the shared map and Score’s keys in the overlay, in §5.3’s two columns', () => {
    const shell = shellFor();
    const start = vi.fn();
    const k = reg({ keys: scoreKeys([]), shell, start });
    k.test.open();
    expect(k.test.rows()).toEqual([
      { column: 'Everywhere', keys: ['Space'], action: 'Play / stop' },
      { column: 'Everywhere', keys: ['R'], action: 'Record / stop' },
      { column: 'Everywhere', keys: ['Esc'], action: ESC },
      { column: 'Everywhere', keys: ['L'], action: 'Loop on / off' },
      { column: 'Everywhere', keys: ['K'], action: 'Metronome on / off' },
      { column: 'Everywhere', keys: ['Home'], action: 'Back to the start' },
      { column: 'Everywhere', keys: ['Ctrl+Z'], action: 'Undo' },
      { column: 'Everywhere', keys: ['Ctrl+Shift+Z', 'Ctrl+Y'], action: 'Redo' },
      { column: 'Everywhere', keys: ['?'], action: 'Show these keys' },
      { column: 'Everywhere', keys: ['[', ']'], action: 'Hide / show the left / right panel' },
      { column: 'Everywhere', keys: ['←', '→'], action: 'Select note' },
      { column: 'Everywhere', keys: ['↑', '↓'], action: 'Semitone' },
      { column: 'Everywhere', keys: ['Delete', 'Backspace'], action: 'Turn into a rest' },
      { column: 'Score', keys: ['Ctrl+↑', 'Ctrl+↓'], action: 'Octave' },
      { column: 'Score', keys: ['Alt+↑', 'Alt+↓'], action: 'Staff' },
      { column: 'Score', keys: ['1', '2', '3', '4', '6'], action: 'Duration' },
      { column: 'Score', keys: ['.'], action: 'Dot' },
      { column: 'Score', keys: ['T'], action: 'Tie' },
      { column: 'Score', keys: ['J'], action: 'Respell' },
      { column: 'Score', keys: ['N'], action: 'Enter note' },
      { column: 'Score', keys: ['A'], action: 'Accent' },
      { column: 'Score', keys: ['S'], action: 'Staccato' },
      { column: 'Score', keys: ['W'], action: 'Trill' },
      { column: 'Score', keys: ['G'], action: 'Ghost' },
      { column: 'Score', keys: ['V'], action: 'Voice' },
    ]);
    const dialog = shell.root.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Keys');
    expect([...dialog.querySelectorAll('h3')].map((x) => x.textContent)).toEqual(['Everywhere', 'Score']);
    expect(dialog.querySelectorAll('kbd')).toHaveLength(36);
    // The last line reopens the start card.
    const gs = [...dialog.querySelectorAll('button')].at(-1)!;
    expect(gs.textContent).toBe('Getting started');
    gs.click();
    expect(start).toHaveBeenCalledOnce();
    expect(k.test.isOpen()).toBe(false);
  });

  it('opens with ? from the shell, keeps focus inside, and Escape closes it and returns focus', () => {
    const shell = shellFor();
    const k = reg({ keys: scoreKeys([]), shell });
    const b = button({}, 'Somewhere');
    b.focus();
    ev('?', { shiftKey: true }, b);
    expect(k.test.isOpen()).toBe(true);
    const dialog = shell.root.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Keys inside it are its own: R doesn't record behind it.
    expect(k.test.press('R')).toBe(null);
    ev('Escape', {}, document.activeElement!);
    expect(k.test.isOpen()).toBe(false);
    expect(document.activeElement).toBe(b);
    // ? toggles: again inside it closes it.
    ev('?', { shiftKey: true }, b);
    ev('?', { shiftKey: true }, document.activeElement!);
    expect(k.test.isOpen()).toBe(false);
    // The app bar's ? button opens it too, and closes another popover first.
    const pb = button({}, 'Open…');
    const panel = Object.assign(document.createElement('div'), { id: 'p1' });
    const box = document.createElement('div');
    box.append(pb, panel);
    document.body.append(box);
    const pop = attachPopover(pb, panel, box);
    live.push(pop);
    pop.open();
    shell.root.querySelector<HTMLButtonElement>('button[aria-label="Keys and help"]')!.click();
    expect(k.test.isOpen()).toBe(true);
    expect(pop.isOpen()).toBe(false);
  });

  it('closes when the ? button is pressed again, though the press moved focus to it first', () => {
    const shell = shellFor();
    const k = reg({ keys: scoreKeys([]), shell });
    const help = shell.root.querySelector<HTMLButtonElement>('button[aria-label="Keys and help"]')!;
    help.click();
    expect(k.test.isOpen()).toBe(true);
    shell.root.querySelector('[role="dialog"]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: help }));
    expect(k.test.isOpen()).toBe(true);
    help.click();
    expect(k.test.isOpen()).toBe(false);
  });

  it('lets an open popover take Escape first, then runs the tool’s Escape', () => {
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran) });
    const pb = button({}, 'Export');
    const panel = Object.assign(document.createElement('div'), { id: 'p2' });
    const box = document.createElement('div');
    box.append(pb, panel);
    document.body.append(box);
    const pop = attachPopover(pb, panel, box);
    live.push(pop);
    pop.open();
    ev('Escape', {}, panel);
    expect(pop.isOpen()).toBe(false);
    expect(ran).toEqual([]);
    ev('Escape', {}, document.activeElement!);
    expect(ran).toEqual(['escape']);
  });

  it('runs no key while focus is in the open tool menu, which stays open', () => {
    const ran: string[] = [];
    const shell = shellFor();
    reg({ keys: scoreKeys(ran), shell });
    const switcher = shell.root.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    switcher.click();
    expect(shell.test.menuOpen()).toBe(true);
    for (const k of [' ', 'r', 'k', 'Home']) ev(k, {}, document.activeElement!);
    expect(ran).toEqual([]);
    expect(shell.test.menuOpen()).toBe(true);
  });

  it('feeds the status-bar hints', () => {
    const shell = shellFor();
    let playing = false;
    const defs = scoreKeys([]).map((d) => (d.id === 'play' ? { ...d, hint: () => (playing ? 'stop' : 'play') } : d));
    const k = reg({ keys: defs, shell });
    const read = () => [...shell.root.querySelectorAll('.mt-shell-key')].map((x) => x.textContent);
    k.hints(['play', 'record', 'select', 'undo']);
    expect(read()).toEqual(['Space play', 'R record', '←/→ select note', 'Ctrl+Z undo', '? keys']);
    playing = true;
    k.hints(['play', 'metronome']);
    expect(read()).toEqual(['Space stop', 'K metronome', '? keys']);
    expect(() => k.hints(['play', 'record', 'select', 'undo', 'metronome'])).toThrow(/2–4 hints/);
    expect(() => k.hints(['play', 'tie'])).toThrow(/no hint word/);
    k.dispose();
    expect(read()).toEqual(['? keys']);
  });

  it('covers Score’s list through the test hook', () => {
    const ran: string[] = [];
    const k = reg({ keys: scoreKeys(ran) });
    const pressed = ['Space', 'R', 'Escape', 'L', 'K', 'Home', 'Mod+Z', 'Mod+Shift+Z', 'Ctrl+Y', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
      'Mod+ArrowUp', 'Alt+ArrowDown', '1', '6', '.', 'T', 'J', 'Delete', 'Backspace', 'N', 'A', 'S', 'W', 'G', 'V'].map((c) => k.test.press(c, document.body));
    expect(pressed).toEqual(['play', 'record', 'escape', 'loop', 'metronome', 'home', 'undo', 'redo', 'redo', 'select', 'select', 'semitone', 'semitone',
      'octave', 'staff', 'duration', 'duration', 'dot', 'tie', 'respell', 'rest', 'rest', 'enter', 'accent', 'staccato', 'trill', 'ghost', 'voice']);
    // 5 is not a Score duration; M is the marker, which Score doesn't have yet.
    expect(k.test.press('5', document.body)).toBe(null);
    expect(k.test.press('M', document.body)).toBe(null);
    expect(k.test.list().find((x) => x.id === 'octave')).toEqual({ id: 'octave', keys: ['Ctrl+↑', 'Ctrl+↓'], label: 'Octave', column: 'Score' });
  });

  it('review 1: Ctrl+Shift+Z never runs undo; Ctrl+Shift+letter runs only its own chord', () => {
    const ran: string[] = [];
    const k = reg({
      keys: [
        { id: 'undo', shared: 'undo', run: () => void ran.push('undo') },
        { id: 'dup', key: 'Mod+Shift+D', label: 'Duplicate', run: () => void ran.push('dup') },
      ],
    });
    expect(k.test.press('Mod+Shift+Z', document.body)).toBe(null);
    expect(ev('Z', { altKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(k.test.press('Mod+Shift+D', document.body)).toBe('dup');
    expect(k.test.press('Mod+D', document.body)).toBe(null);
    expect(k.test.press('Shift+D', document.body)).toBe(null);
    expect(ran).toEqual(['dup']);
  });

  it('review 2: in a field or a dialog, Ctrl/Cmd chords run except the text-editing ones', () => {
    const ran: string[] = [];
    reg({ keys: [...scoreKeys(ran), { id: 'open', shared: 'open', run: () => void ran.push('open') }] });
    const text = Object.assign(document.createElement('input'), { type: 'text' });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inside = button({}, 'Port');
    dialog.append(inside);
    document.body.append(text, dialog);
    for (const t of [text, inside]) {
      expect(ev('o', { ctrlKey: true }, t).defaultPrevented).toBe(true);
      expect(ev('o', { metaKey: true }, t).defaultPrevented).toBe(true);
      for (const [k, m] of [['z', { ctrlKey: true }], ['Z', { ctrlKey: true, shiftKey: true }], ['y', { ctrlKey: true }], ['ArrowUp', { ctrlKey: true }], ['r', {}], [' ', {}]] as const) {
        expect(ev(k, m, t).defaultPrevented).toBe(false);
      }
      // AltGr types a character: no Ctrl.
      const altGr = new KeyboardEvent('keydown', { key: '.', ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(altGr, 'getModifierState', { value: (m: string) => m === 'AltGraph' });
      t.dispatchEvent(altGr);
      expect(altGr.defaultPrevented).toBe(false);
    }
    expect(ran).toEqual(['open', 'open', 'open', 'open']);
  });

  it('review 3: links a control after registration, with its own title, and puts back what was there', () => {
    const k = reg({ keys: scoreKeys([]) });
    const loop = button({ title: 'Loop' }, 'Loop');
    const off = k.link('loop', loop, 'Loop bars 3–4 (L or click to clear)');
    expect(loop.title).toBe('Loop bars 3–4 (L or click to clear)');
    expect(loop.getAttribute('aria-keyshortcuts')).toBe('L');
    // Linked again with new state: the chord is added once, and the first original stays.
    const off2 = k.link('loop', loop, 'Loop bars 1–2');
    expect(loop.title).toBe('Loop bars 1–2 (L)');
    off();
    expect(loop.title).toBe('Loop bars 1–2 (L)');
    off2();
    expect(loop.title).toBe('Loop');
    expect(loop.hasAttribute('aria-keyshortcuts')).toBe(false);
    // An element with no name gets the key's short label.
    const icon = document.createElement('button');
    document.body.append(icon);
    k.link('record', icon);
    expect(icon.title).toBe('Record / stop (R)');
    expect(() => k.link('nope', icon)).toThrow(/no key nope/);
  });

  it('review 3: Space on a re-rendered, linked play button plays', () => {
    const ran: string[] = [];
    const k = reg({ keys: scoreKeys(ran) });
    const play = button({ 'aria-label': 'Play' });
    k.link('play', play);
    expect(ev(' ', {}, play).defaultPrevented).toBe(true);
    expect(ran).toEqual(['play']);
  });

  it('review 4: a Space that runs nothing lets its keyup through', () => {
    const transport = document.createElement('div');
    const stop = button({ 'aria-label': 'Stop' });
    transport.append(stop);
    document.body.append(transport);
    const field = Object.assign(document.createElement('input'), { type: 'text' });
    document.body.append(field);
    reg({ keys: scoreKeys([]), transport });
    ev(' ', {}, stop);
    // Focus moved away before the keyup came: the next Space, typed in a field, keeps its keyup.
    ev(' ', {}, field);
    const up = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    field.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(false);
  });

  it('a held Space on the transport keeps its keyup held back, so the button does not press too', () => {
    const transport = document.createElement('div');
    const stop = button({ 'aria-label': 'Stop' });
    transport.append(stop);
    document.body.append(transport);
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran), transport });
    ev(' ', {}, stop);
    ev(' ', { repeat: true }, stop);
    const up = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    stop.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(ran).toEqual(['play']);
  });

  it('re-rendered controls: a thrown-away linked button is dropped when the new one is linked', () => {
    const k = reg({ keys: scoreKeys([]) });
    const first = button({ 'aria-label': 'Play' });
    k.link('play', first);
    first.remove();
    const second = button({ 'aria-label': 'Play' });
    k.link('play', second);
    expect(k.test.linkedCount()).toBe(1);
  });

  it("a title's own brackets that are not the chord still get the chord", () => {
    const k = reg({ keys: scoreKeys([]) });
    const loop = button({});
    k.link('loop', loop, 'Select (Left hand)');
    expect(loop.title).toBe('Select (Left hand) (L)');
  });

  it('review 5: Shift+Space plays', () => {
    const k = reg({ keys: scoreKeys([]) });
    expect(k.test.press('Shift+Space', document.body)).toBe('play');
  });

  it('review 6: Space stays with a switch, radio or option; an open native dialog keeps its keys', () => {
    const ran: string[] = [];
    reg({ keys: scoreKeys(ran) });
    for (const role of ['switch', 'radio', 'option']) expect(ev(' ', {}, button({ role })).defaultPrevented).toBe(false);
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    const inside = button({}, 'OK');
    dialog.append(inside);
    document.body.append(dialog);
    expect(ev('r', {}, inside).defaultPrevented).toBe(false);
    dialog.removeAttribute('open');
    expect(ev('r', {}, inside).defaultPrevented).toBe(true);
    expect(ran).toEqual(['record']);
  });

  it('review 7: hints take none, to clear, or 2–4', () => {
    const shell = shellFor();
    const k = reg({ keys: scoreKeys([]), shell });
    const read = () => [...shell.root.querySelectorAll('.mt-shell-key')].map((x) => x.textContent);
    k.hints(['play', 'record']);
    k.hints([]);
    expect(read()).toEqual(['? keys']);
    expect(() => k.hints(['play'])).toThrow(/2–4 hints/);
  });

  it('review 8: Esc is always in Everywhere', () => {
    const k = reg({ keys: [{ id: 'tie', key: 'T', label: 'Tie', run: () => {} }] });
    k.test.open();
    expect(k.test.rows()).toEqual([
      { column: 'Everywhere', keys: ['Esc'], action: 'Close the open popover' },
      { column: 'Score', keys: ['T'], action: 'Tie' },
    ]);
  });

  it('lists a key only while its listed() holds, asked on each opening (Profiles: / Search on device pages); when() does not hide it', () => {
    let devicePage = false;
    let selection = false;
    const k = reg({
      keys: [
        { id: 'search', key: '/', label: 'Search', run: () => {}, listed: () => devicePage },
        { id: 'clear', shared: 'escape', label: 'Clear the selection', run: () => {}, listed: () => selection },
        { id: 'tie', key: 'T', label: 'Tie', run: () => {}, when: () => false },
      ],
    });
    k.test.open();
    expect(k.test.rows()).toEqual([
      { column: 'Everywhere', keys: ['Esc'], action: 'Close the open popover' },
      { column: 'Score', keys: ['T'], action: 'Tie' },
    ]);
    k.test.close();
    devicePage = true;
    selection = true;
    k.test.open();
    expect(k.test.rows()).toEqual([
      { column: 'Everywhere', keys: ['Esc'], action: 'Clear the selection' },
      { column: 'Score', keys: ['/'], action: 'Search' },
      { column: 'Score', keys: ['T'], action: 'Tie' },
    ]);
  });

  it('review 9: Enter on a focused button presses it; elsewhere it runs the tool’s Enter (§5.4)', () => {
    const ran: string[] = [];
    const k = registerKeys({ tool: 'practice', keys: [{ id: 'restart', key: 'Enter', label: 'Restart the take', run: () => void ran.push('restart') }] });
    live.push(k);
    const b = button({}, 'Slower');
    expect(ev('Enter', {}, b).defaultPrevented).toBe(false);
    expect(ran).toEqual([]);
    expect(ev('Enter').defaultPrevented).toBe(true);
    expect(ran).toEqual(['restart']);
  });

  it('PM B: the overlay is the one open popover, both ways', () => {
    const k = reg({ keys: scoreKeys([]) });
    const pb = button({}, 'Export');
    const panel = Object.assign(document.createElement('div'), { id: 'p3' });
    const box = document.createElement('div');
    box.append(pb, panel);
    document.body.append(box);
    const pop = attachPopover(pb, panel, box);
    live.push(pop);
    pop.open();
    k.openOverlay();
    expect(pop.isOpen()).toBe(false);
    // Focus left the overlay without moving to an element (the window lost it), so only the one-open rule closes it.
    (document.activeElement as HTMLElement).blur();
    expect(k.test.isOpen()).toBe(true);
    pop.open();
    expect(k.test.isOpen()).toBe(false);
    expect(pop.isOpen()).toBe(true);
  });

  it('removes its listeners, its overlay and its hints on dispose', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const ran: string[] = [];
    const k = registerKeys({ tool: 'score', keys: scoreKeys(ran) });
    k.test.open();
    k.dispose();
    const added = add.mock.calls.map((c) => [c[0], c[1], !!c[2]]);
    const removed = remove.mock.calls.map((c) => [c[0], c[1], !!c[2]]);
    expect(added.length).toBe(3);
    for (const a of added) expect(removed).toContainEqual(a);
    expect(document.querySelector('[role="dialog"]')).toBe(null);
    ev('r');
    ev(' ');
    expect(ran).toEqual([]);
    add.mockRestore();
    remove.mockRestore();
  });
});
