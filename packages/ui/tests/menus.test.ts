// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shelfPut } from '@miditools/core';
import {
  FakeMidiHub, acceptDrop, exportMenu, midiChip, openMenu, registerKeys, settingsPopover,
  type DropTarget, type ExportItem, type ExportMenu, type FileSource, type OpenMenu, type OpenMenuOptions, type SettingsItem, type SettingsPopover,
} from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

// Expected texts are ui-conventions §3.5, §3.10, §5.1 and §7, and the first users' lists in #8 (Practice, Score),
// copied by hand.
const MID_REFUSAL = 'Score opens .mid and .midi files.';
const ANALYZER_REFUSAL = 'Analyzer opens .mid, .midi and .mtproj files.';
const TIMING_REFUSAL = 'Timing opens .mtrun files.';
const DROP_LINE = 'Drop to open .mid and .midi files';
const NOTHING_YET = 'Nothing recorded yet: record, or open a file.';

const smf = () => new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0x00, 0xff, 0x2f, 0x00]);
const file = (name: string, bytes: Uint8Array = smf()) => new File([bytes as BlobPart], name);

type Disposable = { dispose(): void };
const mounted: Disposable[] = [];
let bar: HTMLElement;
let main: HTMLElement;
beforeEach(() => {
  installFakeIndexedDB();
  document.body.replaceChildren();
  bar = document.body.appendChild(document.createElement('div'));
  main = document.body.appendChild(document.createElement('main'));
});
afterEach(() => {
  for (const m of mounted.splice(0)) m.dispose();
  vi.restoreAllMocks();
});
const keep = <T extends Disposable>(x: T): T => (mounted.push(x), x);

/**
 * Lets queued promise work finish: the fake IndexedDB answers in microtasks, and a zero-delay task runs only after
 * every queued microtask. No clock time passes that a test waits on.
 */
const settle = () => new Promise<void>((done) => setTimeout(done, 0));

/** Every listener added is removed again: same type, same function (by reference), same capture flag. */
function expectBalanced(add: { mock: { calls: unknown[][] } }, remove: { mock: { calls: unknown[][] } }) {
  const capture = (o: unknown) => (typeof o === 'boolean' ? o : !!(o as { capture?: boolean } | undefined)?.capture);
  const removes = remove.mock.calls.map(([type, fn, o]) => ({ type, fn, capture: capture(o) }));
  const left = add.mock.calls.filter(([type, fn, o]) => {
    const i = removes.findIndex((x) => x.type === type && x.fn === fn && x.capture === capture(o));
    if (i < 0) return true;
    removes.splice(i, 1);
    return false;
  });
  expect(left.map(([type]) => type)).toEqual([]);
  expect(removes.map((x) => x.type)).toEqual([]);
}

function key(target: EventTarget, k: string, init: KeyboardEventInit = {}): boolean {
  return target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
}
const press = (target: EventTarget) => target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
const panelOf = (b: HTMLButtonElement) => document.getElementById(b.getAttribute('aria-controls')!)!;
const buttonsIn = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('button')];
const byText = (root: ParentNode, text: string) => {
  const b = buttonsIn(root).find((x) => x.textContent === text);
  if (!b) throw new Error(`no button ${text}`);
  return b;
};

interface Opened { name: string; source: FileSource; bytes: number }
function openOpts(over: Partial<OpenMenuOptions> = {}) {
  const opened: Opened[] = [];
  const said: [string, boolean | undefined][] = [];
  const opts: OpenMenuOptions = {
    tool: 'score',
    types: ['.mid', '.midi'],
    say: (t, e) => void said.push([t, e]),
    onOpen: (f, source) => void opened.push({ name: f.name, source, bytes: f.size }),
    ...over,
  };
  return { opts, opened, said };
}

// ---------------------------------------------------------------------------------------------------- the helper

describe('popover mechanics (shared by Open…, Export and ⚙)', () => {
  function exportWith(items: ExportItem[]) {
    const said: string[] = [];
    const m = keep(exportMenu(bar, { items: () => items, say: (t) => void said.push(t) }));
    return { m, said };
  }
  const three = (): ExportItem[] => [
    { label: 'Take as MIDI file', run: () => {} },
    { label: 'Take as CSV', run: () => {} },
    { label: 'Take as JSON', run: () => {} },
  ];

  it('close() on a page change: the menu closes, focus stays put, and the next Escape goes to the page (Librarian)', () => {
    const ran: string[] = [];
    keep(registerKeys({ tool: 'librarian', keys: [{ id: 'stop', shared: 'escape', label: 'Stop the run', run: () => void ran.push('stop') }] }));
    const { m } = exportWith(three());
    const field = document.createElement('input');
    const s = keep(settingsPopover(bar, { tool: 'librarian', say: () => {}, items: () => [{ kind: 'control', label: 'Name', control: field }] }));
    for (const menu of [m, s]) {
      menu.test.open();
      const other = document.createElement('button');
      document.body.append(other);
      other.focus();
      menu.close();
      expect(menu.test.isOpen()).toBe(false);
      expect(document.activeElement).toBe(other);
      other.remove();
    }
    key(document.body, 'Escape');
    expect(ran).toEqual(['stop']);
    // Closing a closed menu changes nothing.
    m.close();
    expect(m.test.isOpen()).toBe(false);
  });

  it('the button says what it opens and whether it is open', () => {
    const { m } = exportWith(three());
    expect(m.button.getAttribute('aria-haspopup')).toBe('menu');
    expect(m.button.getAttribute('aria-expanded')).toBe('false');
    m.button.click();
    expect(m.button.getAttribute('aria-expanded')).toBe('true');
    expect(panelOf(m.button).getAttribute('role')).toBe('menu');
    expect(panelOf(m.button).getAttribute('aria-label')).toBe('Export');
  });

  it('Escape closes it with focus back on the button, and the tool’s own Escape does not run', () => {
    const { m } = exportWith(three());
    const toolEscape = vi.fn();
    document.addEventListener('keydown', toolEscape);
    m.button.click();
    expect(document.activeElement?.textContent).toBe('Take as MIDI file');
    key(document.activeElement!, 'Escape');
    expect(m.test.isOpen()).toBe(false);
    expect(document.activeElement).toBe(m.button);
    expect(toolEscape).not.toHaveBeenCalled();
    key(document.body, 'Escape');
    expect(toolEscape).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', toolEscape);
  });

  it('a text field inside keeps its first Escape; the popover stays open', () => {
    const field = document.createElement('input');
    const s = keep(settingsPopover(bar, { tool: 'practice', say: () => {}, items: () => [{ kind: 'control', label: 'Name', control: field }] }));
    s.test.open();
    expect(key(field, 'Escape')).toBe(true);
    expect(s.test.isOpen()).toBe(true);
  });

  it('a second Escape in the same text field, with no key between, closes it (§5.4); a key between starts again', () => {
    const field = document.createElement('input');
    const s = keep(settingsPopover(bar, { tool: 'practice', say: () => {}, items: () => [{ kind: 'control', label: 'Name', control: field }] }));
    s.test.open();
    field.focus();
    expect(key(field, 'Escape')).toBe(true);
    key(field, 'a');
    expect(key(field, 'Escape')).toBe(true);
    expect(s.test.isOpen()).toBe(true);
    expect(key(field, 'Escape')).toBe(false);
    expect(s.test.isOpen()).toBe(false);
    expect(document.activeElement).toBe(s.button);
  });

  it('opening Export closes an open MIDI popover, and the keys overlay', () => {
    const m = keep(exportMenu(bar, { items: () => [{ label: 'Take as MIDI file', run: () => {} }], say: () => {} }));
    const chip = keep(midiChip(bar, new FakeMidiHub(), { inputs: 'one', worksWithoutMidi: 'The demo works here.' }));
    const keys = keep(registerKeys({ tool: 'score', keys: [] }));
    chip.test.open();
    m.button.click();
    expect([chip.test.isOpen(), m.test.isOpen()]).toEqual([false, true]);
    keys.openOverlay();
    expect(m.test.isOpen()).toBe(false);
    m.button.click();
    expect([keys.test.isOpen(), m.test.isOpen()]).toEqual([false, true]);
  });

  it('with the Export panel itself focused (a click on a note), a page key does not run behind the open menu', () => {
    const m = keep(exportMenu(bar, { items: () => [{ label: 'Take as MIDI file', run: () => {} }], say: () => {} }));
    const ran: string[] = [];
    keep(registerKeys({ tool: 'score', keys: [{ id: 'record', shared: 'record', run: () => void ran.push('record') }] }));
    m.test.open();
    const panel = panelOf(m.button).closest<HTMLElement>('.mt-menu-pop')!;
    panel.focus();
    expect(document.activeElement).toBe(panel);
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
    expect(ran).toEqual([]);
    expect(m.test.isOpen()).toBe(true);
  });

  it('a press outside closes it; a press inside does not', () => {
    const { m } = exportWith(three());
    m.test.open();
    press(panelOf(m.button));
    expect(m.test.isOpen()).toBe(true);
    press(main);
    expect(m.test.isOpen()).toBe(false);
  });

  it('Tab out of it closes it', () => {
    const { m } = exportWith(three());
    const next = bar.appendChild(document.createElement('button'));
    m.test.open();
    const item = document.activeElement!;
    item.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: next }));
    expect(m.test.isOpen()).toBe(false);
  });

  it('one open at a time: opening ⚙ closes Export, opening Open… closes ⚙', () => {
    const { m } = exportWith(three());
    const s = keep(settingsPopover(bar, { tool: 'score', say: () => {}, items: () => [] }));
    const o = keep(openMenu(bar, openOpts().opts));
    m.test.open();
    s.button.click();
    expect([m.test.isOpen(), s.test.isOpen(), o.test.isOpen()]).toEqual([false, true, false]);
    o.button.click();
    expect([m.test.isOpen(), s.test.isOpen(), o.test.isOpen()]).toEqual([false, false, true]);
  });

  it('menu keys: ↓ on the button opens at the first item, ↑ at the last; ↓ ↑ Home End move and wrap', () => {
    const { m } = exportWith(three());
    key(m.button, 'ArrowUp');
    expect(document.activeElement?.textContent).toBe('Take as JSON');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Take as MIDI file');
    key(document.activeElement!, 'ArrowUp');
    expect(document.activeElement?.textContent).toBe('Take as JSON');
    key(document.activeElement!, 'Home');
    expect(document.activeElement?.textContent).toBe('Take as MIDI file');
    key(document.activeElement!, 'End');
    expect(document.activeElement?.textContent).toBe('Take as JSON');
    m.test.close();
    key(m.button, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Take as MIDI file');
  });

  it('Space on the panel itself does not reach the tool (no take starts)', () => {
    const s = keep(settingsPopover(bar, { tool: 'practice', say: () => {}, items: () => [] }));
    const play = vi.fn();
    document.addEventListener('keydown', play);
    s.test.open();
    expect(document.activeElement).toBe(panelOf(s.button));
    key(panelOf(s.button), ' ');
    key(panelOf(s.button), 'Enter');
    expect(play).not.toHaveBeenCalled();
    document.removeEventListener('keydown', play);
  });

  it('dispose removes the button and every document listener it added', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const o = openMenu(bar, openOpts().opts);
    const m = exportMenu(bar, { items: three, say: () => {} });
    const s = settingsPopover(bar, { tool: 'score', say: () => {}, items: () => [] });
    o.test.open();
    m.test.open();
    s.test.open();
    o.dispose();
    m.dispose();
    s.dispose();
    expectBalanced(add, remove);
    expect(bar.children.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------- Open…

describe('openMenu', () => {
  const mount = (over: Partial<OpenMenuOptions> = {}) => {
    const t = openOpts(over);
    return { ...t, o: keep(openMenu(bar, t.opts)) as OpenMenu };
  };

  it('is the Open… button opening a dialog named Open; the key is not its own', () => {
    const { o } = mount();
    expect(o.button.textContent).toBe('Open…');
    expect(o.button.hasAttribute('title')).toBe(false);
    expect(o.button.hasAttribute('aria-keyshortcuts')).toBe(false);
    expect(o.button.getAttribute('aria-haspopup')).toBe('dialog');
    o.button.click();
    expect(panelOf(o.button).getAttribute('role')).toBe('dialog');
    expect(panelOf(o.button).getAttribute('aria-label')).toBe('Open');
    expect(document.activeElement?.textContent).toBe('From this computer…');
  });

  it('§3.5’s order: From this computer…, From the shelf, Reopen last <take|file> when there is one, then the extras', () => {
    let last: 'take' | 'file' | null = null;
    const { o } = mount({
      reopen: () => (last ? { what: last, run: () => {} } : null),
      extras: () => [{ label: 'Exercise packs…', run: () => {} }],
    });
    expect(o.test.items().map((i) => i.label)).toEqual(['From this computer…', 'Exercise packs…']);
    last = 'take';
    expect(o.test.items().map((i) => i.label)).toEqual(['From this computer…', 'Reopen last take', 'Exercise packs…']);
    last = 'file';
    o.test.open();
    const shown = [...panelOf(o.button).children].filter((c) => !(c as HTMLElement).hidden).map((c) => (c.tagName === 'SECTION' ? c.querySelector('h2')!.textContent : buttonsIn(c).map((b) => b.textContent).join(' | ')));
    expect(shown).toEqual(['From this computer…', 'From the shelf', 'Reopen last file | Exercise packs…']);
  });

  it('Timing names its picker for its own files', () => {
    const { o } = mount({ tool: 'timing', types: ['.mtrun'], fromComputer: 'Open a run (.mtrun)…', shelf: false });
    expect(o.test.items().map((i) => i.label)).toEqual(['Open a run (.mtrun)…']);
  });

  it('the tool registers §5.1’s open key: Ctrl+O and Cmd+O open it, and the link gives the button its title', () => {
    const { o } = mount();
    const keys = keep(registerKeys({ tool: 'score', keys: [{ id: 'open', shared: 'open', run: () => o.open() }] }));
    keys.link('open', o.button);
    expect(o.button.title).toBe('Open… (Ctrl+O)');
    expect(o.button.getAttribute('aria-keyshortcuts')).toBe('Control+O Meta+O');
    expect(key(document.body, 'o', { ctrlKey: true, shiftKey: true })).toBe(true);
    expect(key(document.body, 'o', { ctrlKey: true, altKey: true })).toBe(true);
    expect(o.test.isOpen()).toBe(false);
    expect(key(document.body, 'o', { ctrlKey: true })).toBe(false);
    expect(o.test.isOpen()).toBe(true);
    o.test.close();
    expect(key(document.body, 'O', { metaKey: true })).toBe(false);
    expect(o.test.isOpen()).toBe(true);
  });

  it('From this computer… closes the popover and opens the file dialog, which takes the types the tool reads', () => {
    const { o } = mount();
    o.test.open();
    const input = panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.accept).toBe('.mid,.midi');
    const click = vi.spyOn(input, 'click').mockImplementation(() => {});
    byText(panelOf(o.button), 'From this computer…').click();
    expect(o.test.isOpen()).toBe(false);
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(o.button);
  });

  it('close() closes an open Open… menu without moving focus', () => {
    const { o } = mount({});
    o.open();
    document.body.focus();
    const before = document.activeElement;
    o.close();
    expect(o.test.isOpen()).toBe(false);
    expect(document.activeElement).toBe(before);
  });

  it('pick() with the menu open closes it before the file dialog opens', () => {
    const { o } = mount({});
    const input = panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!;
    let openAtClick: boolean | undefined;
    vi.spyOn(input, 'click').mockImplementation(() => void (openAtClick = o.test.isOpen()));
    o.open();
    o.pick();
    expect(openAtClick).toBe(false);
    expect(o.test.isOpen()).toBe(false);
  });

  it('pick() opens the file dialog with the menu closed (a start card’s Open a MIDI file…), and the chosen files open', async () => {
    const { o, opened } = mount({ multiple: true });
    const input = panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!;
    // The dialog is the menu's own picker: the same input as From this computer…
    const click = vi.spyOn(input, 'click').mockImplementation(() => {
      Object.defineProperty(input, 'files', { value: [file('a.mid'), file('b.midi')], configurable: true });
      input.dispatchEvent(new Event('change'));
    });
    o.pick();
    expect(click).toHaveBeenCalledTimes(1);
    expect(o.test.isOpen()).toBe(false);
    expect(o.button.getAttribute('aria-expanded')).toBe('false');
    await settle();
    expect(opened).toEqual([
      { name: 'a.mid', source: { from: 'computer' }, bytes: 26 },
      { name: 'b.midi', source: { from: 'computer' }, bytes: 26 },
    ]);
  });

  it('a file picked in the dialog goes to the tool', async () => {
    const { o, opened } = mount();
    const input = panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file('Song.MID')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toEqual({ name: 'Song.MID', source: { from: 'computer' }, bytes: 26 });
  });

  it('a file the tool can’t read gets §3.5’s refusal as an error', async () => {
    const { o, opened, said } = mount();
    await o.test.choose([file('notes.txt')]);
    expect(opened).toEqual([]);
    expect(said).toEqual([[MID_REFUSAL, true]]);
  });

  it('Analyzer’s three types are named with a comma and “and”', async () => {
    const { o, said } = mount({ tool: 'analyzer', types: ['.mid', '.midi', '.mtproj'] });
    await o.test.choose([file('a.wav')]);
    expect(said).toEqual([[ANALYZER_REFUSAL, true]]);
  });

  it('a failure while opening goes to the status bar as an error', async () => {
    const { o, said } = mount({ onOpen: () => Promise.reject(new Error('Could not read song.mid: no tracks.')) });
    await o.test.choose([file('song.mid')]);
    expect(said).toEqual([['Could not read song.mid: no tracks.', true]]);
  });

  it('Reopen last take closes first, then runs; a disabled extra says why and can’t be picked', async () => {
    let openWhenRun: boolean | null = null;
    const { o } = mount({
      reopen: () => ({ what: 'take', run: () => void (openWhenRun = o.test.isOpen()) }),
      extras: () => [{ label: 'Exercise packs…', run: () => {}, why: 'No packs yet.' }],
    });
    o.test.open();
    await o.test.pick('Reopen last take');
    expect(openWhenRun).toBe(false);
    expect(document.activeElement).toBe(o.button);
    expect(o.test.items()[2]).toEqual({ label: 'Exercise packs…', disabled: true, why: 'No packs yet.', note: null });
    await expect(o.test.pick('Exercise packs…')).rejects.toThrow('disabled');
    o.test.open();
    const packs = byText(panelOf(o.button), 'Exercise packs…');
    expect([packs.title, packs.getAttribute('aria-disabled')]).toEqual(['No packs yet.', 'true']);
  });

  it('From the shelf lists only the files the tool opens and opens one through the same path', async () => {
    await shelfPut({ name: 'groove.mid', source: 'analyzer', data: smf() });
    await shelfPut({ name: 'other.mtproj', source: 'analyzer', data: smf() });
    const { o, opened } = mount();
    expect(await o.test.shelf()).toEqual(['groove.mid']);
    o.test.open();
    const panel = panelOf(o.button);
    expect(panel.querySelector('h2')?.textContent).toBe('From the shelf');
    await settle();
    expect(panel.querySelectorAll('.mt-shelf-row')).toHaveLength(1);
    byText(panel, 'Open').click();
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]!.name).toBe('groove.mid');
    expect(opened[0]!.bytes).toBe(26);
    expect(opened[0]!.source).toMatchObject({ from: 'shelf', entry: { name: 'groove.mid', source: 'analyzer' } });
    expect(o.test.isOpen()).toBe(false);
  });

  it('the hook opens a shelf file by name', async () => {
    await shelfPut({ name: 'groove.mid', source: 'toolbox', data: smf() });
    const { o, opened } = mount();
    await o.test.pickShelf('groove.mid');
    expect(opened.map((x) => [x.name, x.source.from])).toEqual([['groove.mid', 'shelf']]);
    await expect(o.test.pickShelf('missing.mid')).rejects.toThrow();
  });

  it('the hook seeds the shelf, which an open menu shows and From the shelf opens (Toolbox #400)', async () => {
    const { o, opened } = mount();
    o.open();
    await settle();
    await o.test.seedShelf({ name: 'device.mid', source: 'librarian', data: smf() });
    await settle();
    expect(panelOf(o.button).querySelectorAll('.mt-shelf-row')).toHaveLength(1);
    expect(await o.test.shelf()).toEqual(['device.mid']);
    await o.test.pickShelf('device.mid');
    expect(opened.map((x) => [x.name, x.source.from])).toEqual([['device.mid', 'shelf']]);
  });

  it('multiple: the file dialog takes several, and every file the tool reads opens (Toolbox’s batch)', async () => {
    const { o, opened, said } = mount({ multiple: true });
    o.test.open();
    expect(panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!.multiple).toBe(true);
    await o.test.choose([file('a.mid'), file('notes.txt'), file('b.midi')]);
    expect(opened.map((x) => x.name)).toEqual(['a.mid', 'b.midi']);
    expect(said).toEqual([]);
    const input = panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [file('c.mid'), file('d.mid')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
    expect(opened.map((x) => x.name)).toEqual(['a.mid', 'b.midi', 'c.mid', 'd.mid']);
  });

  it('without multiple the file dialog takes one file', () => {
    const { o } = mount();
    expect(panelOf(o.button).querySelector<HTMLInputElement>('input[type=file]')!.multiple).toBe(false);
  });

  it('shelf: false leaves the section out', () => {
    const { o } = mount({ shelf: false });
    o.test.open();
    expect(panelOf(o.button).querySelector('h2')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------- Export

describe('exportMenu', () => {
  function mount(items: () => ExportItem[]) {
    const said: [string, boolean | undefined][] = [];
    const m = keep(exportMenu(bar, { items, say: (t, e) => void said.push([t, e]) })) as ExportMenu;
    return { m, said };
  }

  it('files first, then the shelf items after a separator, whatever order the tool gives', () => {
    const { m } = mount(() => [
      { label: 'Put take on shelf', put: () => null },
      { label: 'Take as MIDI file', run: () => {} },
      { label: 'Take as CSV', run: () => {} },
    ]);
    expect(m.test.items().map((i) => i.label)).toEqual(['Take as MIDI file', 'Take as CSV', 'Put take on shelf']);
    m.test.open();
    const panel = panelOf(m.button);
    expect([...panel.children].map((c) => c.getAttribute('role'))).toEqual(['menuitem', 'menuitem', 'separator', 'menuitem']);
  });

  it('a disabled item says why in its title, stays reachable, and does nothing when pressed', async () => {
    const run = vi.fn();
    const { m } = mount(() => [{ label: 'Take as MIDI file', run, why: NOTHING_YET }]);
    expect(m.test.items()).toEqual([{ label: 'Take as MIDI file', disabled: true, why: NOTHING_YET, note: null }]);
    m.test.open();
    const item = byText(panelOf(m.button), 'Take as MIDI file');
    expect([item.title, item.getAttribute('aria-disabled'), document.activeElement]).toEqual([NOTHING_YET, 'true', item]);
    item.click();
    expect(run).not.toHaveBeenCalled();
    expect(m.test.isOpen()).toBe(true);
    await expect(m.test.pick('Take as MIDI file')).rejects.toThrow('disabled');
  });

  it('a note is its item’s description, shown after the menu, which holds menu items only (Timing’s CSV columns)', () => {
    const { m } = mount(() => [
      { label: 'Run (.mtrun)', run: () => {} },
      { label: 'Samples (CSV)', run: () => {}, note: 'Columns: time, delay', id: 'export-csv' },
    ]);
    m.test.open();
    const item = document.getElementById('export-csv')!;
    const note = document.getElementById(item.getAttribute('aria-describedby')!)!;
    expect(note.textContent).toBe('Columns: time, delay');
    const menu = item.closest('[role="menu"]')!;
    expect(menu.contains(note)).toBe(false);
    expect([...menu.children].map((c) => c.getAttribute('role'))).toEqual(['menuitem', 'menuitem']);
    expect(note.closest('[hidden]')).toBeNull();
    expect(m.button.parentElement!.contains(note)).toBe(true);
    expect(m.test.items()[1]!.note).toBe('Columns: time, delay');
  });

  it('picking closes the menu with focus on Export, then runs the item', async () => {
    let openWhenRun: boolean | null = null;
    const { m } = mount(() => [{ label: 'Run (.mtrun)', run: () => void (openWhenRun = m.test.isOpen()) }]);
    m.test.open();
    byText(panelOf(m.button), 'Run (.mtrun)').click();
    await settle();
    expect(openWhenRun).toBe(false);
    expect(document.activeElement).toBe(m.button);
  });

  it('Put take on shelf puts it there and says so; a refusal is an error', async () => {
    const { m, said } = mount(() => [
      { label: 'Put take on shelf', put: () => ({ name: 'take.mid', source: 'analyzer', data: smf() }) },
      { label: 'Put marker range on shelf', put: () => ({ name: 'bad.mid', source: 'analyzer', data: new Uint8Array([1, 2, 3]) }) },
    ]);
    await m.test.pick('Put take on shelf');
    expect(said).toEqual([['“take.mid” is on the shelf.', undefined]]);
    await m.test.pick('Put marker range on shelf');
    expect(said[1]![1]).toBe(true);
  });

  it('a failed export goes to the status bar as an error', async () => {
    const { m, said } = mount(() => [{ label: 'Score as PDF…', run: () => Promise.reject(new Error('The PDF could not be made.')) }]);
    await m.test.pick('Score as PDF…');
    expect(said).toEqual([['The PDF could not be made.', true]]);
  });

  it('items follow the tool’s state on every opening (Run or Comparison)', () => {
    let compare = false;
    const { m } = mount(() => [{ label: compare ? 'Comparison (.mtrun)' : 'Run (.mtrun)', run: () => {} }]);
    m.test.open();
    expect(buttonsIn(panelOf(m.button)).map((b) => b.textContent)).toEqual(['Run (.mtrun)']);
    m.test.close();
    compare = true;
    m.test.open();
    expect(buttonsIn(panelOf(m.button)).map((b) => b.textContent)).toEqual(['Comparison (.mtrun)']);
  });
});

// ---------------------------------------------------------------------------------------------------- ⚙

describe('settingsPopover', () => {
  function practice() {
    const strictness = document.createElement('select');
    strictness.id = 'strictness';
    strictness.append(new Option('Relaxed'), new Option('Normal'), new Option('Strict'));
    const trainer = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'trainer' });
    const clock = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'send-clock' });
    const state = { groove: false, clockWhy: null as string | null };
    const items = (): SettingsItem[] => [
      { kind: 'control', label: 'Strictness', control: strictness },
      ...(state.groove ? [{ kind: 'control' as const, label: 'Grid', control: document.createElement('select') }] : []),
      { kind: 'control', label: 'Speed trainer', control: trainer },
      { kind: 'control', label: 'Clock', control: clock, why: state.clockWhy },
    ];
    const s = keep(settingsPopover(bar, { tool: 'practice', items, say: () => {} })) as SettingsPopover;
    return { s, state, strictness, trainer, clock };
  }
  const labelFor = (c: HTMLElement) => document.querySelector(`label[for="${c.id}"]`)?.textContent;

  it('the ⚙ button is named Settings; its dialog is named after the tool', () => {
    const { s } = practice();
    expect([s.button.textContent, s.button.getAttribute('aria-label'), s.button.title]).toEqual(['⚙', 'Settings', 'Settings']);
    s.test.open();
    expect(panelOf(s.button).getAttribute('aria-label')).toBe('Practice settings');
    expect(panelOf(s.button).getAttribute('role')).toBe('dialog');
  });

  it('controls get their labels; focus starts on the first; a hidden item is absent', () => {
    const { s, strictness, trainer } = practice();
    s.test.open();
    expect(labelFor(strictness)).toBe('Strictness');
    expect(labelFor(trainer)).toBe('Speed trainer');
    expect(document.activeElement).toBe(strictness);
    expect(s.test.items().map((i) => i.label)).toEqual(['Strictness', 'Speed trainer', 'Clock']);
  });

  it('a reason line under a control is its description; it goes when the reason does', () => {
    const { s, state, clock } = practice();
    state.clockWhy = 'Not with Browser sound output.';
    clock.disabled = true;
    s.test.open();
    expect(document.getElementById(clock.getAttribute('aria-describedby')!)?.textContent).toBe('Not with Browser sound output.');
    expect(s.test.items()[2]).toEqual({ label: 'Clock', disabled: true, why: 'Not with Browser sound output.', note: null });
    state.clockWhy = null;
    clock.disabled = false;
    s.refresh();
    expect(clock.hasAttribute('aria-describedby')).toBe(false);
  });

  it('a refresh while open adds an item and keeps focus where it was, without moving the focused control', () => {
    const { s, state, trainer } = practice();
    s.test.open();
    trainer.focus();
    const parent = trainer.parentElement;
    state.groove = true;
    s.refresh();
    expect(s.test.items().map((i) => i.label)).toEqual(['Strictness', 'Grid', 'Speed trainer', 'Clock']);
    expect(document.activeElement).toBe(trainer);
    expect(trainer.parentElement).toBe(parent);
  });

  it('Space and Enter on a control are the control’s: they are not prevented', () => {
    const { s, trainer } = practice();
    s.test.open();
    expect(key(trainer, ' ')).toBe(true);
  });

  it('Score’s New: the popover is closed before it runs (it asks confirm()); disabled it can’t be pressed', async () => {
    let hasScore = true;
    let openWhenRun: boolean | null = null;
    const s = keep(settingsPopover(bar, {
      tool: 'score',
      say: () => {},
      items: () => [{
        kind: 'action', label: 'New', title: 'Clear the recording and score and go back to the start screen', disabled: !hasScore,
        run: () => void (openWhenRun = s.test.isOpen()),
      }],
    }));
    s.test.open();
    expect(panelOf(s.button).getAttribute('aria-label')).toBe('Score settings');
    const nw = byText(panelOf(s.button), 'New');
    expect(nw.title).toBe('Clear the recording and score and go back to the start screen');
    nw.click();
    await settle();
    expect(openWhenRun).toBe(false);
    expect(document.activeElement).toBe(s.button);
    hasScore = false;
    expect(s.test.items()).toEqual([{ label: 'New', disabled: true, why: null, note: null }]);
    s.test.open();
    expect(byText(panelOf(s.button), 'New').disabled).toBe(true);
    await expect(s.test.pick('New')).rejects.toThrow('disabled');
  });
});

// ---------------------------------------------------------------------------------------------------- drop

describe('acceptDrop', () => {
  function drag(type: string, files: File[] = [], init: { relatedTarget?: EventTarget | null; target?: EventTarget } = {}) {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: files.length || type !== 'drop' ? ['Files'] : [], files, dropEffect: 'none' } });
    Object.defineProperty(e, 'relatedTarget', { value: init.relatedTarget ?? null });
    const notPrevented = (init.target ?? main).dispatchEvent(e);
    return { e, notPrevented };
  }
  function mount(over: Partial<OpenMenuOptions> & { multiple?: boolean } = {}) {
    const t = openOpts(over);
    const d = keep(acceptDrop(main, { ...t.opts, multiple: over.multiple })) as DropTarget;
    return { ...t, d };
  }
  const overlay = () => document.querySelector<HTMLElement>('.mt-drop')!;

  it('a file dragged over the page outlines the main area and says what it opens', () => {
    vi.spyOn(main, 'getBoundingClientRect').mockReturnValue({ top: 85, left: 240, width: 760, height: 500 } as DOMRect);
    const { d } = mount();
    expect(d.test.active()).toBe(false);
    const { notPrevented } = drag('dragenter', [file('a.mid')]);
    expect(notPrevented).toBe(false);
    expect(d.test.active()).toBe(true);
    expect(d.test.line()).toBe(DROP_LINE);
    expect(overlay().textContent).toBe(DROP_LINE);
    expect([overlay().style.top, overlay().style.left, overlay().style.width, overlay().style.height]).toEqual(['85px', '240px', '760px', '500px']);
  });

  it('dragging text or a link is not a file: nothing shows', () => {
    const { d } = mount();
    const e = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/plain'], files: [] } });
    expect(main.dispatchEvent(e)).toBe(true);
    expect(d.test.active()).toBe(false);
  });

  it('safe when the drag leaves the window: leaving to nothing hides it; moving inside the page does not', () => {
    const { d } = mount();
    drag('dragenter');
    drag('dragleave', [], { relatedTarget: bar });
    expect(d.test.active()).toBe(true);
    drag('dragleave', [], { relatedTarget: null });
    expect(d.test.active()).toBe(false);
    // Safari gives no element on every leave: the next dragover shows it again.
    drag('dragover');
    expect(d.test.active()).toBe(true);
    // A drag that ended unheard: the first pointer move hides it.
    document.dispatchEvent(new Event('pointermove'));
    expect(d.test.active()).toBe(false);
  });

  it('a dropped file opens; the browser does not navigate to it', async () => {
    const { opened } = mount();
    drag('dragenter');
    const { notPrevented } = drag('drop', [file('take.midi')]);
    expect(notPrevented).toBe(false);
    expect(overlay().hidden).toBe(true);
    await settle();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toEqual({ name: 'take.midi', source: { from: 'drop' }, bytes: 26 });
  });

  it('a dropped file the tool can’t read gets the refusal; Timing names .mtrun', async () => {
    const { d, said, opened } = mount();
    await d.test.drop([file('photo.png')]);
    expect(opened).toEqual([]);
    expect(said).toEqual([[MID_REFUSAL, true]]);
    d.dispose();
    const timing = mount({ tool: 'timing', types: ['.mtrun'] });
    await timing.d.test.drop([file('a.mid')]);
    expect(timing.said).toEqual([[TIMING_REFUSAL, true]]);
  });

  it('several files: the first the tool reads opens, and the status bar says how many did not (PM, #7)', async () => {
    const three = mount();
    await three.d.test.drop([file('x.txt'), file('a.mid'), file('b.mid')]);
    expect(three.opened.map((o) => o.name)).toEqual(['a.mid']);
    expect(three.said).toEqual([['Opened a.mid; 2 other files not opened.', undefined]]);
    three.d.dispose();
    const two = mount();
    await two.d.test.drop([file('a.mid'), file('b.midi')]);
    expect(two.opened.map((o) => o.name)).toEqual(['a.mid']);
    expect(two.said).toEqual([['Opened a.mid; 1 other file not opened.', undefined]]);
    two.d.dispose();
    const failed = mount({ onOpen: () => Promise.reject(new Error('No tracks in a.mid.')) });
    await failed.d.test.drop([file('a.mid'), file('b.mid')]);
    expect(failed.said).toEqual([['No tracks in a.mid.', true]]);
    failed.d.dispose();
  });

  it('with multiple, every file it reads opens', async () => {
    const many = mount({ multiple: true });
    await many.d.test.drop([file('x.txt'), file('a.mid'), file('b.mid')]);
    expect(many.opened.map((o) => o.name)).toEqual(['a.mid', 'b.mid']);
  });

  it('a drop zone inside the page that handles the drop keeps it (Librarian’s folder zone)', async () => {
    const { d, opened } = mount();
    const zone = main.appendChild(document.createElement('div'));
    const mine = (e: Event) => e.preventDefault();
    zone.addEventListener('dragover', mine);
    zone.addEventListener('drop', mine);
    drag('dragenter');
    expect(d.test.active()).toBe(true);
    drag('dragover', [], { target: zone });
    expect(d.test.active()).toBe(false);
    drag('drop', [file('a.mid')], { target: zone });
    await Promise.resolve();
    expect(opened).toEqual([]);
  });

  it('dispose removes the outline and every listener', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const d = acceptDrop(main, openOpts().opts);
    drag('dragenter');
    d.dispose();
    expectBalanced(add, remove);
    expect(document.querySelector('.mt-drop')).toBeNull();
    expect(drag('dragover').notPrevented).toBe(true);
  });
});
