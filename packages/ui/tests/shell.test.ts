// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountAppShell, TOOLS, type AppShell, type AppShellOptions } from '@miditools/ui';

let host: HTMLElement;
const shells: AppShell[] = [];
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.replaceChildren(host);
});
afterEach(() => {
  shells.splice(0).forEach((s) => s.dispose());
  vi.unstubAllGlobals();
});

const mount = (opts: Partial<AppShellOptions> = {}) => {
  const s = mountAppShell(host, { tool: 'score', main: { name: 'Score' }, ...opts });
  shells.push(s);
  return s;
};
const full = (opts: Partial<AppShellOptions> = {}) =>
  mount({ toolbar: true, midi: true, left: { title: 'Voices', id: 'channels' }, right: { title: 'Selection', id: 'inspector' }, ...opts });
const key = (k: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const byLabel = (label: string) => {
  const b = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!b) throw new Error(`no button ${label}`);
  return b;
};

/** A matchMedia stand-in that reports whether the window is narrow and counts its listeners. */
function fakeMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches,
    media: '',
    addEventListener: (_: string, f: () => void) => listeners.add(f),
    removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  };
  vi.stubGlobal('matchMedia', () => mql);
  return {
    listeners,
    set(m: boolean) {
      mql.matches = m;
      listeners.forEach((f) => f());
    },
  };
}

describe('mountAppShell regions', () => {
  it('leaves out every region the tool did not ask for', () => {
    const s = mount();
    expect(s.toolbar).toBeNull();
    expect(s.left).toBeNull();
    expect(s.right).toBeNull();
    expect(s.midi).toBeNull();
    expect(host.querySelector('.mt-shell-toolbar, .mt-shell-panel, .mt-shell-midi, .mt-shell-tabs, .mt-shell-views, .mt-shell-help')).toBeNull();
    // App bar, notice slot, main area and status bar are always there.
    expect(host.querySelector('header')).not.toBeNull();
    expect(host.querySelector('main#main')).toBe(s.main);
    expect(host.querySelector('footer#status')).not.toBeNull();
    expect(s.notice.parentElement).toBe(s.root);
  });

  it('puts the regions in shell order and panels where Score finds them', () => {
    const s = full();
    const order = [...s.root.children].map((c) => c.className.split(' ')[0]);
    expect(order).toEqual(['mt-shell-appbar', 'mt-shell-toolbar', 'mt-shell-notice', 'mt-shell-tabs', 'mt-shell-body', 'mt-shell-status']);
    expect(document.getElementById('channels')!.contains(s.left)).toBe(true);
    expect(document.getElementById('inspector')!.contains(s.right)).toBe(true);
    const cols = [...host.querySelector('.mt-shell-body')!.children].map((c) => [c.id, c.firstElementChild!.id]);
    expect(cols).toEqual([['mt-shell-col-left', 'channels'], ['mt-shell-col-main', 'main'], ['mt-shell-col-right', 'inspector']]);
  });

  it('builds the app bar: home link, tool switcher as h1, tagline, views, MIDI slot, help', () => {
    const help = vi.fn();
    full({ tool: 'librarian', main: { name: 'Library' }, views: [{ label: 'Devices', href: '/librarian/' }, { label: 'Library', href: '/librarian/library.html', current: true }], help });
    const bar = host.querySelector('header')!;
    expect(bar.querySelector('a.mt-shell-skip')!.textContent).toBe('Skip to Library');
    expect(bar.querySelector('a.mt-shell-skip')!.getAttribute('href')).toBe('#main');
    expect(bar.querySelector('a.mt-shell-home')!.getAttribute('href')).toBe('/');
    expect(bar.querySelector('h1 button[aria-haspopup="menu"]')!.textContent).toBe('Librarian▾');
    expect(bar.querySelector('.mt-shell-tagline')!.textContent).toBe('Back up and restore what is stored in devices');
    const views = [...bar.querySelectorAll('nav a')].map((a) => [a.textContent, a.getAttribute('aria-current')]);
    expect(views).toEqual([['Devices', null], ['Library', 'page']]);
    byLabel('Keys and help').click();
    expect(help).toHaveBeenCalledTimes(1);
    // The skip link is the first thing Tab reaches.
    expect(bar.querySelector('a, button')).toBe(bar.querySelector('.mt-shell-skip'));
  });

  it('lists the seven tools in Core spec order', () => {
    expect(TOOLS.map((t) => `${t.name} ${t.path}`)).toEqual([
      'Score /score/', 'Analyzer /analyzer/', 'Practice /practice/', 'Timing /timing/', 'Librarian /librarian/', 'Toolbox /toolbox/', 'Profiles /profiles/',
    ]);
  });
});

describe('tool switcher', () => {
  it('opens with ArrowDown on the current tool, moves with arrows, closes with Escape', () => {
    const s = mount({ tool: 'practice', main: { name: 'Practise' } });
    const btn = host.querySelector<HTMLButtonElement>('.mt-shell-switch')!;
    btn.focus();
    key('ArrowDown', {}, btn);
    expect(s.test.menuOpen()).toBe(true);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const items = [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((i) => i.querySelector('.mt-shell-menu-name')?.textContent ?? i.textContent)).toEqual([
      'Score', 'Analyzer', 'Practice', 'Timing', 'Librarian', 'Toolbox', 'Profiles', 'All tools',
    ]);
    expect(document.activeElement).toBe(items[2]);
    expect(items[2]!.getAttribute('aria-current')).toBe('page');
    expect(items[2]!.hasAttribute('href')).toBe(false);
    expect(items[3]!.getAttribute('href')).toBe('/timing/');
    expect(items[7]!.getAttribute('href')).toBe('/');
    key('ArrowDown', {}, items[2]!);
    expect(document.activeElement).toBe(items[3]);
    key('ArrowUp', {}, items[3]!);
    key('ArrowUp', {}, items[2]!);
    expect(document.activeElement).toBe(items[1]);
    key('Escape', {}, items[1]!);
    expect(s.test.menuOpen()).toBe(false);
    expect(document.activeElement).toBe(btn);
  });

  it('keeps Space, letters and + from reaching the page while it is open (Practice started a take behind it)', () => {
    const s = full();
    const page: string[] = [];
    const onPage = (e: KeyboardEvent) => void page.push(e.key);
    document.addEventListener('keydown', onPage);
    try {
      host.querySelector<HTMLButtonElement>('.mt-shell-switch')!.click();
      for (const k of [' ', 'r', '+', '[']) expect(key(k, {}, document.activeElement!).defaultPrevented).toBe(true);
      expect(page).toEqual([]);
      expect(s.test.menuOpen()).toBe(true);
      expect(s.test.collapsed('left')).toBe(false);
    } finally {
      document.removeEventListener('keydown', onPage);
    }
  });

  it('leaves [ and ? alone while focus is in an open dialog (the MIDI popover)', () => {
    const help = vi.fn();
    const s = full({ help });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inside = document.createElement('button');
    dialog.append(inside);
    s.midi!.append(dialog);
    key('[', {}, inside);
    key('?', { shiftKey: true }, inside);
    expect(s.test.collapsed('left')).toBe(false);
    expect(help).not.toHaveBeenCalled();
    dialog.hidden = true;
    key('[', {}, inside);
    expect(s.test.collapsed('left')).toBe(true);
  });

  it('opens on click and closes when focus leaves it', () => {
    const s = mount();
    const btn = host.querySelector<HTMLButtonElement>('.mt-shell-switch')!;
    btn.click();
    expect(s.test.menuOpen()).toBe(true);
    host.querySelector('[role="menu"]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    expect(s.test.menuOpen()).toBe(false);
  });

  it('locks the links away from the page during a restore', () => {
    const s = mount({ views: [{ label: 'Devices', href: '/librarian/' }] });
    s.setNavigationLocked(true);
    expect(host.querySelector<HTMLButtonElement>('.mt-shell-switch')!.disabled).toBe(true);
    expect(host.querySelector('.mt-shell-home')!.hasAttribute('href')).toBe(false);
    expect(host.querySelector('.mt-shell-view')!.getAttribute('aria-disabled')).toBe('true');
    s.setNavigationLocked(false);
    expect(host.querySelector('.mt-shell-home')!.getAttribute('href')).toBe('/');
    expect(host.querySelector('.mt-shell-view')!.getAttribute('href')).toBe('/librarian/');
  });
});

describe('panels', () => {
  it('collapse by button to a strip with the title, and expand from the strip', () => {
    const s = full();
    const hide = byLabel('Hide Voices');
    expect(hide.textContent).toBe('‹');
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    expect(byLabel('Hide Selection').textContent).toBe('›');
    hide.focus();
    hide.click();
    expect(s.collapsed('left')).toBe(true);
    const panel = document.getElementById('channels')!;
    expect(panel.hasAttribute('data-collapsed')).toBe(true);
    const strip = byLabel('Show Voices');
    expect(strip.hidden).toBe(false);
    expect(strip.textContent).toBe('Voices');
    expect(strip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(strip);
    strip.click();
    expect(s.collapsed('left')).toBe(false);
    expect(document.activeElement).toBe(hide);
  });

  it('[ and ] toggle the left and right panels', () => {
    const s = full();
    expect(key('[').defaultPrevented).toBe(true);
    expect(s.test.collapsed('left')).toBe(true);
    key(']');
    expect(s.test.collapsed('right')).toBe(true);
    key('[');
    expect(s.test.collapsed('left')).toBe(false);
  });

  it('ignores the keys while typing, with modifiers, on repeat, and without that panel', () => {
    const s = full();
    const field = document.createElement('input');
    const area = document.createElement('textarea');
    const edit = document.createElement('div');
    edit.contentEditable = 'true';
    // jsdom has no isContentEditable; the shell reads it as browsers report it.
    Object.defineProperty(edit, 'isContentEditable', { value: true });
    document.body.append(field, area, edit);
    for (const t of [field, area, edit]) expect(key('[', {}, t).defaultPrevented).toBe(false);
    key('[', { ctrlKey: true });
    key('[', { altKey: true });
    key('[', { metaKey: true });
    key('[', { repeat: true });
    expect(s.collapsed('left')).toBe(false);
    // A checkbox takes no typing, so the key works there.
    const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
    document.body.append(box);
    key('[', {}, box);
    expect(s.collapsed('left')).toBe(true);

    shells.splice(0).forEach((x) => x.dispose());
    const lone = mount({ left: { title: 'Tests' } });
    expect(key(']').defaultPrevented).toBe(false);
    expect(() => lone.collapsed('right')).toThrow('no right panel');
  });

  it('keeps the collapsed state per tool across visits', () => {
    full().setCollapsed('right', true);
    expect(JSON.parse(localStorage.getItem('miditools.score.panels')!)).toEqual({ left: false, right: true });
    shells.splice(0).forEach((x) => x.dispose());
    const again = full();
    expect(again.collapsed('right')).toBe(true);
    expect(again.collapsed('left')).toBe(false);
    shells.splice(0).forEach((x) => x.dispose());
    expect(full({ tool: 'toolbox', main: { name: 'Editor' } }).collapsed('right')).toBe(false);
  });

  it('a panel title change renames header, strip, tab and labels', () => {
    const s = full();
    s.setPanelTitle('right', 'Shelf');
    expect(document.getElementById('inspector-title')!.textContent).toBe('Shelf');
    expect(byLabel('Hide Shelf').title).toBe('Hide Shelf (])');
    expect(document.getElementById('mt-shell-tab-right')!.textContent).toBe('Shelf');
    s.setCollapsed('right', true);
    expect(byLabel('Show Shelf').textContent).toBe('Shelf');
  });
});

describe('narrow windows', () => {
  it('turns the columns into tabs below 1100px and back', () => {
    const media = fakeMedia(true);
    const s = full();
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([['Voices', 'false'], ['Score', 'true'], ['Selection', 'false']]);
    expect(host.querySelector<HTMLElement>('.mt-shell-tabs')!.hidden).toBe(false);
    expect(document.getElementById('mt-shell-col-main')!.getAttribute('role')).toBe('tabpanel');
    expect(s.test.tab()).toBe('main');
    tabs[0]!.click();
    expect(s.test.tab()).toBe('left');
    expect(s.root.dataset.tab).toBe('left');
    // [ in tabs goes to the left tab and back, without touching the stored collapse state.
    key('[');
    expect(s.test.tab()).toBe('main');
    key(']');
    expect(s.test.tab()).toBe('right');
    expect(s.collapsed('right')).toBe(false);
    tabs[2]!.focus();
    key('ArrowRight', {}, tabs[2]!);
    expect(s.test.tab()).toBe('left');
    expect(document.activeElement).toBe(tabs[0]);
    media.set(false);
    expect(s.test.tab()).toBeNull();
    expect(host.querySelector<HTMLElement>('.mt-shell-tabs')!.hidden).toBe(true);
    expect(document.getElementById('mt-shell-col-main')!.hasAttribute('role')).toBe(false);
    expect(document.getElementById('channels')!.getAttribute('aria-labelledby')).toBe('channels-title');
  });
});

describe('reveal', () => {
  it('opens a collapsed panel in a wide window, and keeps an open one open', () => {
    fakeMedia(false);
    const s = full();
    s.setCollapsed('right', true);
    s.reveal('right');
    expect(s.collapsed('right')).toBe(false);
    s.reveal('right');
    expect(s.collapsed('right')).toBe(false);
    expect(s.collapsed('left')).toBe(false);
  });

  it("selects the panel's tab below 1100px, leaving the stored collapse state alone", () => {
    fakeMedia(true);
    const s = full();
    s.setCollapsed('right', true);
    s.reveal('right');
    expect(s.test.tab()).toBe('right');
    expect(s.collapsed('right')).toBe(true);
    s.reveal('right');
    expect(s.test.tab()).toBe('right');
  });

  it('moves focus to the new tab only when the hidden column held it', () => {
    fakeMedia(true);
    const s = full();
    const inMain = s.main.appendChild(document.createElement('button'));
    inMain.focus();
    s.reveal('right');
    expect(document.activeElement).toBe(document.querySelector('#mt-shell-tab-right'));
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    s.reveal('left');
    expect(s.test.tab()).toBe('left');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('refuses a panel the tool did not ask for', () => {
    const s = mount({ left: { title: 'Voices' } });
    expect(() => s.reveal('right')).toThrow();
  });
});

describe('status bar', () => {
  it('shows one message, errors with Error: first, never cleared on its own', () => {
    const s = full();
    const msg = document.getElementById('status-message')!;
    expect(msg.getAttribute('role')).toBe('status');
    expect(msg.getAttribute('aria-live')).toBe('polite');
    expect(msg.closest('#status')).not.toBeNull();
    s.say('Recorded 5 s. Transcribed 3 bars.');
    expect(s.test.status()).toEqual({ text: 'Recorded 5 s. Transcribed 3 bars.', error: false });
    s.say('Could not read take.mid.', true);
    expect(s.test.status()).toEqual({ text: 'Error: Could not read take.mid.', error: true });
    expect(msg.hasAttribute('data-error')).toBe(true);
    s.say('Opened take.mid.');
    expect(s.test.status()).toEqual({ text: 'Opened take.mid.', error: false });
  });

  it('shows context, facts and key hints, with ? keys when there is help', () => {
    const s = full({ help: () => {} });
    s.setContext(['Input: Demo sequencer', '3 bars', '4 staves']);
    s.setFacts(['Floor 0.005 ms']);
    s.setKeys([['Space', 'play'], ['R', 'record']]);
    const bar = document.getElementById('status')!;
    expect(bar.querySelector('.mt-shell-context')!.textContent).toBe('Input: Demo sequencer · 3 bars · 4 staves');
    expect(bar.querySelector('.mt-shell-facts')!.textContent).toBe('Floor 0.005 ms');
    expect([...bar.querySelectorAll('.mt-shell-key')].map((k) => k.textContent)).toEqual(['Space play', 'R record', '? keys']);
    expect([...bar.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['Space', 'R', '?']);
  });

  it('? opens help only when the tool gives it, and not while typing', () => {
    const help = vi.fn();
    full({ help });
    key('?', { shiftKey: true });
    expect(help).toHaveBeenCalledTimes(1);
    const field = document.createElement('input');
    document.body.append(field);
    key('?', { shiftKey: true }, field);
    expect(help).toHaveBeenCalledTimes(1);
  });
});

describe('dispose', () => {
  it('removes the shell and its document and matchMedia listeners', () => {
    const media = fakeMedia(false);
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const s = full({ help: () => {} });
    expect(media.listeners.size).toBe(1);
    const added = add.mock.calls.map((c) => [c[0], c[1]]);
    s.dispose();
    shells.splice(0);
    expect(media.listeners.size).toBe(0);
    expect(remove.mock.calls.map((c) => [c[0], c[1]])).toEqual(added);
    expect(host.children).toHaveLength(0);
    // The keys do nothing now.
    expect(key('[').defaultPrevented).toBe(false);
    add.mockRestore();
    remove.mockRestore();
  });
});

describe('review fixes', () => {
  it('locking twice keeps the links, so unlocking brings them back', () => {
    const s = mount({ views: [{ label: 'Devices', href: '/librarian/' }, { label: 'Library', href: '/librarian/library.html' }] });
    s.setNavigationLocked(true);
    s.setNavigationLocked(true);
    s.setNavigationLocked(false);
    expect(host.querySelector('.mt-shell-home')!.getAttribute('href')).toBe('/');
    expect([...host.querySelectorAll('.mt-shell-view')].map((a) => a.getAttribute('href'))).toEqual(['/librarian/', '/librarian/library.html']);
    expect(host.querySelector('.mt-shell-home[aria-disabled], .mt-shell-view[aria-disabled]')).toBeNull();
  });

  it('collapsing a panel that holds focus moves it to the strip', () => {
    const s = full();
    const field = Object.assign(document.createElement('button'), { textContent: 'Grand' });
    s.right!.append(field);
    field.focus();
    key(']');
    expect(s.collapsed('right')).toBe(true);
    expect(document.activeElement).toBe(byLabel('Show Selection'));
    // Through the handle too.
    const other = Object.assign(document.createElement('button'), { textContent: 'Voice 1' });
    s.left!.append(other);
    other.focus();
    s.setCollapsed('left', true);
    expect(document.activeElement).toBe(byLabel('Show Voices'));
  });

  it('below 1100px [ and ] move focus to the new tab when its column held it', () => {
    fakeMedia(true);
    const s = full();
    const inMain = Object.assign(document.createElement('button'), { textContent: 'Bar 1' });
    s.main.append(inMain);
    inMain.focus();
    key('[');
    expect(s.test.tab()).toBe('left');
    expect(document.activeElement).toBe(document.getElementById('mt-shell-tab-left'));
    const inLeft = Object.assign(document.createElement('button'), { textContent: 'Voice 1' });
    s.left!.append(inLeft);
    inLeft.focus();
    key('[');
    expect(s.test.tab()).toBe('main');
    expect(document.activeElement).toBe(document.getElementById('mt-shell-tab-main'));
  });

  it('numbers in the context and facts are their own spans, for --font-num', () => {
    const s = full();
    s.setContext(['Input: Demo sequencer', [{ num: '3' }, ' bars'], [{ num: '4' }, ' staves']]);
    s.setFacts([['Floor ', { num: '0.005' }, ' ms']]);
    const bar = document.getElementById('status')!;
    expect(bar.querySelector('.mt-shell-context')!.textContent).toBe('Input: Demo sequencer · 3 bars · 4 staves');
    expect([...bar.querySelectorAll('.mt-shell-context .mt-shell-num')].map((n) => n.textContent)).toEqual(['3', '4']);
    expect(bar.querySelector('.mt-shell-facts')!.textContent).toBe('Floor 0.005 ms');
    expect([...bar.querySelectorAll('.mt-shell-facts .mt-shell-num')].map((n) => n.textContent)).toEqual(['0.005']);
  });

  it('the notice slot is #notice and a polite live region', () => {
    const s = mount();
    expect(s.notice.id).toBe('notice');
    expect(s.notice.getAttribute('role')).toBe('status');
    expect(s.notice.getAttribute('aria-live')).toBe('polite');
  });

  it('panel tabs say their key in title and aria-keyshortcuts', () => {
    fakeMedia(true);
    full();
    const t = (id: string) => document.getElementById(id)!;
    expect([t('mt-shell-tab-left').title, t('mt-shell-tab-left').getAttribute('aria-keyshortcuts')]).toEqual(['Voices ([)', '[']);
    expect([t('mt-shell-tab-right').title, t('mt-shell-tab-right').getAttribute('aria-keyshortcuts')]).toEqual(['Selection (])', ']']);
    expect(t('mt-shell-tab-main').hasAttribute('aria-keyshortcuts')).toBe(false);
  });

  it('the switcher closes on a press outside it, stays open for a press on its own padding', () => {
    const s = mount();
    host.querySelector<HTMLButtonElement>('.mt-shell-switch')!.click();
    const menu = host.querySelector('[role="menu"]')!;
    // A press on the padding blurs the item without focusing anything else.
    menu.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    menu.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    expect(s.test.menuOpen()).toBe(true);
    s.main.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(s.test.menuOpen()).toBe(false);
  });

  it('the switcher closes when focus moves elsewhere by keyboard, and its document listener goes with it', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const s = mount();
    host.querySelector<HTMLButtonElement>('.mt-shell-switch')!.click();
    expect(add.mock.calls.filter((c) => c[0] === 'pointerdown')).toHaveLength(1);
    host.querySelector('[role="menu"]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: s.main }));
    expect(s.test.menuOpen()).toBe(false);
    expect(remove.mock.calls.filter((c) => c[0] === 'pointerdown')).toHaveLength(1);
    // Open at dispose: dispose removes it.
    host.querySelector<HTMLButtonElement>('.mt-shell-switch')!.click();
    s.dispose();
    shells.splice(0);
    expect(remove.mock.calls.filter((c) => c[0] === 'pointerdown')).toHaveLength(2);
    add.mockRestore();
    remove.mockRestore();
  });

  it('Enter and Space open the switcher', () => {
    const s = mount();
    const btn = host.querySelector<HTMLButtonElement>('.mt-shell-switch')!;
    expect(key('Enter', {}, btn).defaultPrevented).toBe(true);
    expect(s.test.menuOpen()).toBe(true);
    key('Escape', {}, document.activeElement!);
    expect(s.test.menuOpen()).toBe(false);
    key(' ', {}, btn);
    expect(s.test.menuOpen()).toBe(true);
  });

  it('? is ignored with Ctrl; AltGr (Ctrl+Alt) still types [ and ]', () => {
    const help = vi.fn();
    const s = full({ help });
    key('?', { shiftKey: true, ctrlKey: true });
    expect(help).not.toHaveBeenCalled();
    key('[', { ctrlKey: true, altKey: true, modifierAltGraph: true } as KeyboardEventInit);
    expect(s.collapsed('left')).toBe(true);
    // Ctrl+Alt without AltGr is a shortcut chord, not a typed bracket.
    key(']', { ctrlKey: true, altKey: true });
    expect(s.collapsed('right')).toBe(false);
  });
});

describe('PM review', () => {
  it('below 1100px the tab panels are wrappers, so main and the asides keep their landmark roles', () => {
    fakeMedia(true);
    const s = full();
    for (const t of ['left', 'main', 'right']) {
      const tab = document.getElementById(`mt-shell-tab-${t}`)!;
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)!;
      expect(panel.id).toBe(`mt-shell-col-${t}`);
      expect(panel.getAttribute('role')).toBe('tabpanel');
      expect(panel.getAttribute('aria-labelledby')).toBe(`mt-shell-tab-${t}`);
    }
    expect(s.main.tagName).toBe('MAIN');
    expect(s.main.hasAttribute('role')).toBe(false);
    expect(s.main.parentElement!.id).toBe('mt-shell-col-main');
    for (const id of ['channels', 'inspector']) {
      const aside = document.getElementById(id)!;
      expect(aside.tagName).toBe('ASIDE');
      expect(aside.hasAttribute('role')).toBe(false);
      expect(aside.getAttribute('aria-labelledby')).toBe(`${id}-title`);
    }
  });

  it('[ and ] work on a focused select and other non-text inputs (§5.4 lists only text fields)', () => {
    const s = full();
    const sel = document.createElement('select');
    sel.append(new Option('Treble'), new Option('Bass'));
    const range = Object.assign(document.createElement('input'), { type: 'range' });
    const num = Object.assign(document.createElement('input'), { type: 'number' });
    document.body.append(sel, range, num);
    expect(key('[', {}, sel).defaultPrevented).toBe(true);
    expect(s.collapsed('left')).toBe(true);
    key(']', {}, range);
    expect(s.collapsed('right')).toBe(true);
    // A number field is typing.
    key('[', {}, num);
    expect(s.collapsed('left')).toBe(true);
  });
});
