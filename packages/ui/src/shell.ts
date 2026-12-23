/**
 * The app shell every tool page uses (DESIGN.md, App shell; ui-conventions §2): app bar with the tool switcher, tool
 * bar, notice slot, left panel, main area, right panel and status bar. The shell owns the frame and its keys; the tool
 * fills the regions through the handle.
 */
import { h } from './dom';
import { inPopup, typing } from './keytarget';
import './shell.css';

export type ToolId = 'score' | 'analyzer' | 'practice' | 'timing' | 'librarian' | 'toolbox' | 'profiles';

export interface ToolInfo {
  id: ToolId;
  name: string;
  /** Where the tool lives on the site. */
  path: string;
  /** Core spec §2's one-liner; the tool's tagline in the app bar. */
  line: string;
}

/** The seven tools in Core spec §2 order, with its names, paths and one-liners. */
export const TOOLS: readonly ToolInfo[] = [
  { id: 'score', name: 'Score', path: '/score/', line: 'MIDI to editable notation' },
  { id: 'analyzer', name: 'Analyzer', path: '/analyzer/', line: 'Live analysis dashboard' },
  { id: 'practice', name: 'Practice', path: '/practice/', line: 'Learn parts, tighten timing' },
  { id: 'timing', name: 'Timing', path: '/timing/', line: 'Clock, latency and drift tests' },
  { id: 'librarian', name: 'Librarian', path: '/librarian/', line: 'Back up and restore what is stored in devices' },
  { id: 'toolbox', name: 'Toolbox', path: '/toolbox/', line: 'Inspect, fix and batch-edit MIDI files' },
  { id: 'profiles', name: 'Profiles', path: '/profiles/', line: 'What Miditools knows about each device; the shared device data' },
];

export type ShellSide = 'left' | 'right';
/** Which column shows below 1100px, where the three columns are tabs. */
export type ShellTab = ShellSide | 'main';

export interface ShellPanelOptions {
  /** Header title, also the tab name below 1100px and the collapsed strip's text. */
  title: string;
  /** Id of the panel element, for the tool's own tests (Score: `channels`, `inspector`). */
  id?: string;
  /** Right panel only: `--panel-right-wide`, for a results panel with charts. */
  wide?: boolean;
}

export interface ShellView {
  label: string;
  href: string;
  current?: boolean;
}

export interface AppShellOptions {
  tool: ToolId;
  /** The main area: its name is the skip link's target and the middle tab; its id defaults to `main`. */
  main: { name: string; id?: string };
  /** Include the tool bar. A page with nothing for it leaves it out. */
  toolbar?: boolean;
  left?: ShellPanelOptions;
  right?: ShellPanelOptions;
  /** View navigation, for tools with several pages. */
  views?: readonly ShellView[];
  /** Include the MIDI chip's slot (live tools). */
  midi?: boolean;
  /** Opens the shortcut overlay: shows the `?` button and the `? keys` hint, and binds the `?` key. */
  help?: () => void;
}

/** A piece of status-bar text: plain text, a node, or a number shown in `--font-num`. */
export type ShellPiece = string | Node | { num: string };
/** One status-bar part, between ` · ` separators: a piece, or pieces in a row (`[{ num: '3' }, ' bars']`). */
export type ShellPart = ShellPiece | readonly ShellPiece[];

/** One key hint in the status bar: `['Space', 'play']`. */
export type ShellKey = readonly [key: string, action: string];

/** What a tool's tests read and drive, so they never reach into the shell's DOM. */
export interface ShellTestHook {
  /** The status bar message as shown (`Error: …` included) and whether it is an error. */
  status(): { text: string; error: boolean };
  collapsed(side: ShellSide): boolean;
  setCollapsed(side: ShellSide, collapsed: boolean): void;
  /** The selected tab while the columns are tabs (below 1100px), else null. */
  tab(): ShellTab | null;
  menuOpen(): boolean;
}

export interface AppShell {
  readonly root: HTMLElement;
  /** Regions the tool fills. A region it didn't ask for is null. */
  readonly toolbar: HTMLElement | null;
  /** The notice bar's slot: it takes no space while empty. */
  readonly notice: HTMLElement;
  readonly main: HTMLElement;
  /** A panel's body while the page has that panel (`setPanel`); the same element each time it comes back. */
  readonly left: HTMLElement | null;
  readonly right: HTMLElement | null;
  readonly midi: HTMLElement | null;
  /** The status bar message: the last thing that happened. Errors get `Error:` first and the accent colour. */
  say(text: string, error?: boolean): void;
  /** Status bar context: what is connected or open (`Input: Demo sequencer`, `3 bars · 4 staves`). */
  setContext(parts: readonly ShellPart[]): void;
  /** Status bar facts at the right (`Floor 0.005 ms`). */
  setFacts(parts: readonly ShellPart[]): void;
  /** The 2–4 keys of the current state; `? keys` follows when the shell has help. */
  setKeys(keys: readonly ShellKey[]): void;
  /** A panel whose content switches (Selection, Shelf, About) says which in its title. */
  setPanelTitle(side: ShellSide, title: string): void;
  collapsed(side: ShellSide): boolean;
  setCollapsed(side: ShellSide, collapsed: boolean): void;
  /**
   * Brings a column into view after the tool put something in it. A panel (Export, Shelf, About): it opens a collapsed
   * panel, and below 1100px it selects the panel's tab. `'main'` (after a link in a panel, or a new page): below 1100px
   * it selects the main area's tab; wider, every column shows and nothing changes. Focus moves as `[`/`]` move it: to
   * the new tab, only when the column being hidden held it.
   */
  reveal(column: ShellTab): void;
  /**
   * Gives the page a panel on that side, or takes it away (null): a page whose panel would hold only a back link has
   * none, so no strip, no key and no tab, and the main area takes the width. A panel that comes back is the same
   * element with what the tool left in it; the options set its title, id and width as `mountAppShell` takes them.
   */
  setPanel(side: ShellSide, options: ShellPanelOptions | null): void;
  /**
   * Marks the view link to `href` as the current page, and no other; null marks none (a page below a view). A
   * hash-routed tool calls it on each route, since the views' `current` holds only at mount.
   */
  setCurrentView(href: string | null): void;
  /** During a restore the links away from the page are disabled (ui-conventions §2.2). */
  setNavigationLocked(locked: boolean): void;
  readonly test: ShellTestHook;
  /** Removes the shell and every listener it put on document and matchMedia. */
  dispose(): void;
}

/** Narrow windows: below this width the columns become tabs (DESIGN.md). Kept in step with shell.css. */
const NARROW = '(max-width: 1099.98px)';

interface Panel {
  side: ShellSide;
  /** The column wrapper around the panel, the tab panel below 1100px. */
  col: HTMLElement;
  el: HTMLElement;
  body: HTMLElement;
  title: HTMLElement;
  strip: HTMLButtonElement;
  stripText: HTMLElement;
  toggle: HTMLButtonElement;
  tab: HTMLButtonElement;
}

/** Each column sits in a wrapper that is the tab panel below 1100px, so main and the asides stay landmarks. */
const colId = (t: ShellTab) => `mt-shell-col-${t}`;

export interface AppBarParts {
  skip?: HTMLElement | null;
  /** The tool's name with its menu, and its tagline. Absent on the start page, where the page is the list. */
  tool?: { switcher: HTMLElement; tagline: string };
  views?: HTMLElement | null;
  midi?: HTMLElement | null;
  help?: HTMLElement | null;
}

/** The app bar of DESIGN.md: one markup for the tools (mountAppShell) and the start page (no parts: just `Miditools`). */
export function buildAppBar(parts: AppBarParts = {}): HTMLElement {
  const { tool } = parts;
  return h(
    'header',
    { class: 'mt-shell-appbar' },
    parts.skip,
    // On the start page the name is the current page, not a link to itself.
    h('a', { class: 'mt-shell-home', href: tool ? '/' : undefined, 'aria-current': tool ? undefined : 'page' }, 'Miditools'),
    tool ? [h('span', { class: 'mt-shell-slash', 'aria-hidden': 'true' }, '/'), tool.switcher, h('span', { class: 'mt-shell-tagline' }, tool.tagline)] : null,
    h('span', { class: 'mt-shell-spacer' }),
    parts.views,
    parts.midi,
    parts.help,
  );
}

export function mountAppShell(host: HTMLElement, opts: AppShellOptions): AppShell {
  const info = TOOLS.find((t) => t.id === opts.tool);
  if (!info) throw new Error(`mountAppShell: unknown tool ${opts.tool}`);
  const mainId = opts.main.id ?? 'main';
  const storeKey = `miditools.${info.id}.panels`;

  // App bar.
  const menuId = 'mt-shell-tools';
  const switcher = h(
    'button',
    { class: 'mt-shell-btn mt-shell-switch', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': menuId },
    info.name,
    h('span', { class: 'mt-shell-caret', 'aria-hidden': 'true' }, '▾'),
  );
  const items: HTMLElement[] = [];
  const menu = h(
    'ul',
    { class: 'mt-shell-menu', id: menuId, role: 'menu', 'aria-label': 'Miditools tools', hidden: true },
    TOOLS.map((t) => {
      const content = [h('span', { class: 'mt-shell-menu-name' }, t.name), h('span', { class: 'mt-shell-menu-line' }, t.line)];
      const item =
        t.id === info.id
          ? h('span', { class: 'mt-shell-menu-item', role: 'menuitem', 'aria-current': 'page', 'aria-disabled': 'true', tabindex: -1 }, content)
          : h('a', { class: 'mt-shell-menu-item', role: 'menuitem', href: t.path, tabindex: -1 }, content);
      items.push(item);
      return h('li', { role: 'none' }, item);
    }),
    h('li', { role: 'none' }, (() => {
      const all = h('a', { class: 'mt-shell-menu-item mt-shell-menu-all', role: 'menuitem', href: '/', tabindex: -1 }, 'All tools');
      items.push(all);
      return all;
    })()),
  );
  const viewNav = opts.views?.length
    ? h(
        'nav',
        { class: 'mt-shell-views', 'aria-label': `${info.name} pages` },
        opts.views.map((v) => h('a', { class: 'mt-shell-view', href: v.href, 'aria-current': v.current ? 'page' : undefined }, v.label)),
      )
    : null;
  const midi = opts.midi ? h('div', { class: 'mt-shell-midi' }) : null;
  const helpBtn = opts.help
    ? h('button', { class: 'mt-shell-btn mt-shell-help', type: 'button', 'aria-label': 'Keys and help', title: 'Keys and help (?)', 'aria-keyshortcuts': '?', onclick: () => opts.help!() }, '?')
    : null;
  const appbar = buildAppBar({
    // The jump is done here, not by the address: in a hash-routed tool `#main` would be taken for a route.
    skip: h('a', { class: 'mt-shell-skip', href: `#${mainId}`, onclick: (e: Event) => {
      e.preventDefault();
      if (narrow()) selectTab('main');
      main.focus();
    } }, `Skip to ${opts.main.name}`),
    tool: { switcher: h('div', { class: 'mt-shell-switcher' }, h('h1', { class: 'mt-shell-tool' }, switcher), menu), tagline: info.line },
    views: viewNav,
    midi,
    help: helpBtn,
  });
  const home = appbar.querySelector<HTMLAnchorElement>('.mt-shell-home')!;

  // Tool bar and notice slot.
  const toolbar = opts.toolbar ? h('div', { class: 'mt-shell-toolbar' }) : null;
  // The slot itself is the live region, so whatever notice is put in it is announced.
  const notice = h('div', { class: 'mt-shell-notice', id: 'notice', role: 'status', 'aria-live': 'polite' });

  // Columns.
  const main = h('main', { class: 'mt-shell-main mt-scroll', id: mainId, tabindex: -1, 'aria-label': opts.main.name });
  const panels: Partial<Record<ShellSide, Panel>> = {};
  const tabs = h('div', { class: 'mt-shell-tabs', role: 'tablist', 'aria-label': 'Panels' });
  const mainTab = tabButton('main', opts.main.name);

  function tabButton(tab: ShellTab, label: string): HTMLButtonElement {
    return h('button', { class: 'mt-shell-btn mt-shell-tab', type: 'button', role: 'tab', id: `mt-shell-tab-${tab}`, 'aria-controls': colId(tab), 'aria-selected': 'false', tabindex: -1, onclick: () => selectTab(tab) }, label);
  }

  function makePanel(side: ShellSide): Panel {
    const title = h('h2', { class: 'mt-shell-panel-title' });
    const toggle = h('button', { class: 'mt-shell-btn mt-shell-collapse', type: 'button', 'aria-expanded': 'true', onclick: () => setCollapsed(side, true, true) }, side === 'left' ? '‹' : '›');
    const stripText = h('span', { class: 'mt-shell-strip-text' });
    const strip = h('button', { class: 'mt-shell-btn mt-shell-strip', type: 'button', 'aria-expanded': 'false', hidden: true, onclick: () => setCollapsed(side, false, true) }, stripText);
    const body = h('div', { class: 'mt-shell-panel-body mt-scroll' });
    // The collapse button sits at the panel's outer edge (ui-conventions §2.4).
    const head = h('div', { class: 'mt-shell-panel-head' }, ...(side === 'left' ? [toggle, title] : [title, toggle]));
    // mt-scroll: the strip and header buttons reach the window's edge, where an outer ring would be cut off.
    const el = h('aside', { class: `mt-shell-panel mt-shell-${side} mt-scroll`, 'data-side': side }, head, body, strip);
    const col = h('div', { class: 'mt-shell-col', id: colId(side), 'data-col': side }, el);
    return { side, col, el, body, title, strip, stripText, toggle, tab: tabButton(side, '') };
  }

  /** Title, ids and width from the options; the same for a new panel and one that comes back. */
  function configure(p: Panel, o: ShellPanelOptions) {
    const id = o.id ?? `mt-shell-${p.side}`;
    p.el.id = id;
    p.body.id = `${id}-body`;
    p.title.id = `${id}-title`;
    p.el.setAttribute('aria-labelledby', p.title.id);
    p.toggle.setAttribute('aria-controls', p.body.id);
    p.strip.setAttribute('aria-controls', p.body.id);
    p.el.classList.toggle('mt-shell-wide', !!o.wide);
    p.title.textContent = o.title;
    p.stripText.textContent = o.title;
    p.tab.textContent = o.title;
  }

  /** Every panel built so far, kept while away, so one that comes back keeps its element and content. */
  const built: Partial<Record<ShellSide, Panel>> = {};
  function attach(side: ShellSide, o: ShellPanelOptions) {
    const p = (built[side] ??= makePanel(side));
    configure(p, o);
    panels[side] = p;
    // The left column comes before main, the right one after it.
    if (side === 'left') body.prepend(p.col);
    else body.append(p.col);
  }
  const hasPanels = () => !!(panels.left || panels.right);
  const body = h('div', { class: 'mt-shell-body' }, h('div', { class: 'mt-shell-col', id: colId('main'), 'data-col': 'main' }, main));
  const mainCol = body.firstElementChild as HTMLElement;
  if (opts.left) attach('left', opts.left);
  if (opts.right) attach('right', opts.right);
  const column = (t: ShellTab): HTMLElement | undefined => (t === 'main' ? mainCol : panels[t]?.col);

  // Status bar.
  const context = h('span', { class: 'mt-shell-context' });
  const message = h('span', { class: 'mt-shell-message', id: 'status-message', role: 'status', 'aria-live': 'polite' });
  const facts = h('span', { class: 'mt-shell-facts' });
  const keys = h('span', { class: 'mt-shell-keys' });
  const status = h('footer', { class: 'mt-shell-status', id: 'status' }, context, message, h('span', { class: 'mt-shell-spacer' }), facts, keys);

  const root = h('div', { class: 'mt-shell', 'data-tab': 'main' }, appbar, toolbar, notice, body, status);
  host.replaceChildren(root);

  // Panels: collapsed state per tool, kept across visits.
  const state: Record<ShellSide, boolean> = { left: false, right: false };
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storeKey) ?? 'null');
    if (saved && typeof saved === 'object') {
      for (const side of ['left', 'right'] as const) if ((saved as Record<string, unknown>)[side] === true) state[side] = true;
    }
  } catch {
    // Unreadable or unavailable storage: start with both panels open.
  }

  function render(side: ShellSide) {
    const p = panels[side];
    if (!p) return;
    const c = state[side];
    p.el.toggleAttribute('data-collapsed', c);
    p.toggle.hidden = c;
    p.strip.hidden = !c;
    p.toggle.setAttribute('aria-label', `Hide ${p.title.textContent}`);
    p.toggle.title = `Hide ${p.title.textContent} (${side === 'left' ? '[' : ']'})`;
    p.toggle.setAttribute('aria-keyshortcuts', side === 'left' ? '[' : ']');
    p.strip.setAttribute('aria-label', `Show ${p.title.textContent}`);
    p.strip.title = `Show ${p.title.textContent} (${side === 'left' ? '[' : ']'})`;
    p.strip.setAttribute('aria-keyshortcuts', side === 'left' ? '[' : ']');
    // Below 1100px the same key switches to this panel's tab.
    p.tab.title = `${p.title.textContent} (${side === 'left' ? '[' : ']'})`;
    p.tab.setAttribute('aria-keyshortcuts', side === 'left' ? '[' : ']');
  }

  function setCollapsed(side: ShellSide, collapsed: boolean, moveFocus = false) {
    const p = panels[side];
    if (!p) throw new Error(`mountAppShell: no ${side} panel`);
    if (state[side] === collapsed) return;
    // Focus on the pressed button, or on anything in a panel being collapsed, would fall to body once hidden.
    const hadFocus = moveFocus || p.el.contains(document.activeElement);
    state[side] = collapsed;
    render(side);
    // The button that was pressed is hidden now; keep the keyboard user on the one that replaced it.
    if (hadFocus) (collapsed ? p.strip : p.toggle).focus();
    try {
      localStorage.setItem(storeKey, JSON.stringify(state));
    } catch {
      // Storage unavailable: the state still holds for this visit.
    }
  }
  render('left');
  render('right');

  // Narrow windows: the columns become tabs.
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null;
  let tab: ShellTab = 'main';
  const narrow = () => hasPanels() && !!mq?.matches;
  function selectTab(t: ShellTab, focus = false) {
    tab = t;
    root.dataset.tab = t;
    const all: [ShellTab, HTMLButtonElement][] = [['main', mainTab]];
    if (panels.left) all.push(['left', panels.left.tab]);
    if (panels.right) all.push(['right', panels.right.tab]);
    for (const [k, b] of all) {
      b.setAttribute('aria-selected', String(k === t));
      b.tabIndex = k === t ? 0 : -1;
      if (focus && k === t) b.focus();
    }
  }
  function applyWidth() {
    const n = narrow();
    root.toggleAttribute('data-narrow', n);
    tabs.hidden = !n;
    // Below 1100px each column's wrapper is a tab panel; above it the wrappers are plain boxes.
    for (const t of ['left', 'main', 'right'] as const) {
      const c = column(t);
      if (!c) continue;
      if (n) {
        c.setAttribute('role', 'tabpanel');
        c.setAttribute('aria-labelledby', `mt-shell-tab-${t}`);
      } else {
        c.removeAttribute('role');
        c.removeAttribute('aria-labelledby');
      }
    }
  }
  /** The tab row holds a tab per column there is, and is left out on a page with no panels. */
  function syncTabs() {
    if (hasPanels()) {
      tabs.replaceChildren(...[panels.left?.tab, mainTab, panels.right?.tab].filter((t): t is HTMLButtonElement => !!t));
      if (!tabs.isConnected) root.insertBefore(tabs, body);
    } else tabs.remove();
    if (tab !== 'main' && !panels[tab]) selectTab('main');
    applyWidth();
  }
  selectTab('main');
  syncTabs();
  mq?.addEventListener('change', applyWidth);

  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const order = [...tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const i = order.findIndex((b) => b.getAttribute('aria-selected') === 'true');
    const next = order[(i + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length]!;
    e.preventDefault();
    selectTab(next.id.replace('mt-shell-tab-', '') as ShellTab, true);
  });

  // Tool switcher menu: click, Enter, Space or Down opens; Up/Down move; Escape closes.
  const isOpen = () => !menu.hidden;
  function openMenu(focusIndex: number) {
    menu.hidden = false;
    document.addEventListener('pointerdown', onOutside, true);
    switcher.setAttribute('aria-expanded', 'true');
    items[focusIndex]?.focus();
  }
  function closeMenu(refocus: boolean) {
    if (!isOpen()) return;
    menu.hidden = true;
    document.removeEventListener('pointerdown', onOutside, true);
    switcher.setAttribute('aria-expanded', 'false');
    if (refocus) switcher.focus();
  }
  const current = () => Math.max(0, TOOLS.findIndex((t) => t.id === info.id));
  switcher.addEventListener('click', () => (isOpen() ? closeMenu(true) : openMenu(current())));
  switcher.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || ((e.key === 'Enter' || e.key === ' ') && !isOpen())) {
      e.preventDefault();
      openMenu(current());
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openMenu(items.length - 1);
    }
  });
  menu.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      items[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n]!.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      items[e.key === 'Home' ? 0 : items.length - 1]!.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === 'Enter' && items[i]?.getAttribute('aria-current') === 'page') {
      e.preventDefault();
      closeMenu(true);
    } else if (e.key === 'Tab') closeMenu(false);
    else if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key.length === 1 || e.key === 'Delete' || e.key === 'Backspace')) {
      // The menu owns the keyboard while it has focus: Space, letters and the like must not reach the tool's keys
      // and start something behind it.
      e.preventDefault();
      e.stopPropagation();
    }
  });
  menu.addEventListener('click', (e) => {
    if ((e.target as Element).closest('[aria-current="page"]')) closeMenu(true);
  });
  // A press anywhere else closes it. Focus alone can't tell: Safari doesn't focus a clicked button, and a click on
  // the menu's own padding blurs the item. So focusout only counts when focus moved to another element (keyboard).
  const switcherBox = switcher.closest('.mt-shell-switcher')!;
  function onOutside(e: Event) {
    if (!switcherBox.contains(e.target as Node | null)) closeMenu(false);
  }
  switcherBox.addEventListener('focusout', (e) => {
    const to = (e as FocusEvent).relatedTarget as Node | null;
    if (to && !switcherBox.contains(to)) closeMenu(false);
  });

  // Shell keys: [ and ] for the panels, ? for help (ui-conventions §5.1, §5.4).
  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.repeat || typing(e.target) || inPopup(e.target)) return;
    // AltGr reports Ctrl+Alt on Windows, and some layouts need it for [ and ].
    if ((e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState?.('AltGraph')) return;
    let side: ShellSide | null = null;
    if (e.key === '[') side = 'left';
    else if (e.key === ']') side = 'right';
    else if (e.key === '?' && opts.help) {
      e.preventDefault();
      opts.help();
      return;
    }
    if (!side || !panels[side]) return;
    e.preventDefault();
    if (narrow()) showTab(tab === side ? 'main' : side);
    else setCollapsed(side, !state[side]);
  }
  /** Below 1100px: the column that holds focus is about to be hidden, so the new tab takes it. */
  function showTab(t: ShellTab) {
    if (t === tab) return;
    selectTab(t, column(tab)!.contains(document.activeElement));
  }
  document.addEventListener('keydown', onKey);

  // Status bar.
  let hints: readonly ShellKey[] = [];
  function renderKeys() {
    const all = opts.help ? [...hints, ['?', 'keys'] as const] : hints;
    keys.replaceChildren(...all.flatMap(([k, action]) => [h('span', { class: 'mt-shell-key' }, h('kbd', { class: 'mt-shell-kbd' }, k), ` ${action}`)]));
  }
  renderKeys();
  const piece = (p: ShellPiece): string | Node => (typeof p === 'object' && !(p instanceof Node) ? h('span', { class: 'mt-shell-num' }, p.num) : p);
  const parts = (el: HTMLElement, list: readonly ShellPart[]) =>
    el.replaceChildren(...list.flatMap((p, i) => [...(i ? [' · '] : []), ...(Array.isArray(p) ? p : [p as ShellPiece]).map(piece)]));

  function say(text: string, error = false) {
    message.textContent = error ? `Error: ${text}` : text;
    message.toggleAttribute('data-error', error);
  }

  function panel(side: ShellSide): Panel {
    const p = panels[side];
    if (!p) throw new Error(`mountAppShell: no ${side} panel`);
    return p;
  }

  let disposed = false;
  const shell: AppShell = {
    root,
    toolbar,
    notice,
    main,
    get left() {
      return panels.left?.body ?? null;
    },
    get right() {
      return panels.right?.body ?? null;
    },
    midi,
    say,
    setContext: (list) => parts(context, list),
    setFacts: (list) => parts(facts, list),
    setKeys(list) {
      hints = list;
      renderKeys();
    },
    setPanelTitle(side, title) {
      const p = panel(side);
      p.title.textContent = title;
      p.stripText.textContent = title;
      p.tab.textContent = title;
      render(side);
    },
    collapsed: (side) => (panel(side), state[side]),
    setCollapsed: (side, c) => setCollapsed(side, c),
    reveal(t) {
      if (t === 'main') {
        if (narrow()) showTab('main');
        return;
      }
      panel(t);
      if (narrow()) showTab(t);
      else setCollapsed(t, false);
    },
    setPanel(side, o) {
      const p = panels[side];
      if (o) {
        if (p) {
          configure(p, o);
          render(side);
          return;
        }
        attach(side, o);
        render(side);
        syncTabs();
        return;
      }
      if (!p) return;
      // Focus in the panel, or on its tab, would fall to body once they are gone.
      const held = p.col.contains(document.activeElement) || p.tab === document.activeElement;
      p.col.remove();
      delete panels[side];
      syncTabs();
      if (held) main.focus();
    },
    setCurrentView(href) {
      const links = viewNav ? [...viewNav.querySelectorAll('a')] : [];
      // While navigation is locked a link's address waits in data-href.
      const to = (a: HTMLAnchorElement) => a.getAttribute('href') ?? a.dataset.href;
      if (href !== null && !links.some((a) => to(a) === href)) throw new Error(`setCurrentView: no view link to ${href}`);
      for (const a of links) {
        if (to(a) === href) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      }
    },
    setNavigationLocked(locked) {
      switcher.disabled = locked;
      if (locked) closeMenu(false);
      for (const a of [home, ...(viewNav ? [...viewNav.querySelectorAll('a')] : [])]) {
        if (locked) {
          // Already locked: its href is gone and the stored one must survive.
          if (a.dataset.href !== undefined) continue;
          a.dataset.href = a.getAttribute('href') ?? '';
          a.removeAttribute('href');
          a.setAttribute('aria-disabled', 'true');
        } else if (a.dataset.href !== undefined) {
          a.setAttribute('href', a.dataset.href);
          delete a.dataset.href;
          a.removeAttribute('aria-disabled');
        }
      }
    },
    test: {
      status: () => ({ text: message.textContent ?? '', error: message.hasAttribute('data-error') }),
      collapsed: (side) => shell.collapsed(side),
      setCollapsed: (side, c) => shell.setCollapsed(side, c),
      tab: () => (narrow() ? tab : null),
      menuOpen: isOpen,
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      closeMenu(false);
      document.removeEventListener('keydown', onKey);
      mq?.removeEventListener('change', applyWidth);
      root.remove();
    },
  };
  return shell;
}
