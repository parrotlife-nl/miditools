/**
 * The key registry each tool fills, and the shortcut overlay (ui-conventions §5, §8.0 #5). One document listener
 * runs the tool's keys by the §5.4 rules; the registry also writes each linked control's title and
 * `aria-keyshortcuts` (§4), feeds the status-bar hints (§2.6) and lists everything in the overlay (§5.3).
 *
 * The shell keeps its own keys (`[`, `]`, `?`): they are in the shared map, so a tool can't register them, and the
 * overlay lists them when the shell has them.
 */
import { h } from './dom';
import { inPopup, typing } from './keytarget';
import { claimPopover, releasePopover } from './popover';
import { TOOLS, type AppShell, type ShellKey, type ToolId } from './shell';
import './keys.css';

/** The §5.1 functions a tool may register. `help` and `panels` are the shell's own. */
export type SharedKeyId = 'play' | 'record' | 'escape' | 'marker' | 'loop' | 'metronome' | 'home' | 'undo' | 'redo' | 'open' | 'arrows' | 'delete';

export interface SharedKey {
  id: SharedKeyId | 'help' | 'panels';
  /** Chords, written as `registerKeys` takes them. */
  keys: readonly string[];
  /** What the overlay says, in the user's words (§7); §5.1's Action column describes the key for us. */
  label: string;
}

/** ui-conventions §5.1, in its order: reserved site-wide, no tool reassigns these. */
export const SHARED_KEYS: readonly SharedKey[] = [
  { id: 'play', keys: ['Space'], label: 'Play / stop' },
  { id: 'record', keys: ['R'], label: 'Record / stop' },
  { id: 'escape', keys: ['Escape'], label: 'Close, clear the selection or stop' },
  { id: 'marker', keys: ['M'], label: 'Drop a marker' },
  { id: 'loop', keys: ['L'], label: 'Loop on / off' },
  { id: 'metronome', keys: ['K'], label: 'Metronome on / off' },
  { id: 'home', keys: ['Home'], label: 'Back to the start' },
  { id: 'undo', keys: ['Mod+Z'], label: 'Undo' },
  { id: 'redo', keys: ['Mod+Shift+Z', 'Ctrl+Y'], label: 'Redo' },
  { id: 'open', keys: ['Mod+O'], label: 'Open a file' },
  { id: 'help', keys: ['?'], label: 'Show these keys' },
  { id: 'panels', keys: ['[', ']'], label: 'Hide / show the left / right panel' },
  { id: 'arrows', keys: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], label: 'Move the selection or change the value' },
  { id: 'delete', keys: ['Delete', 'Backspace'], label: 'Delete the selection' },
];

export interface KeyDef {
  /** Names the key for `hints` and the test hook; unique in the tool. */
  id: string;
  /** A §5.1 function: its keys and words come from the shared map. */
  shared?: SharedKeyId;
  /**
   * Chords: `R`, `Space`, `ArrowUp`, `?`, `Alt+ArrowUp`, `Mod+Z` (Ctrl, or Cmd on a Mac), `Ctrl+Y`, `Shift+ArrowLeft`.
   * Required for a tool key; for a shared one, a subset of its keys (default: all of them).
   */
  key?: string | readonly string[];
  /** The overlay's words (§7: sentence case). Required for a tool key; a shared key defaults to SHARED_KEYS' label. */
  label?: string;
  /** Runs the key. `key` is the chord that matched, as registered. */
  run: (e: KeyboardEvent, key: string) => void;
  /** While false, the key does nothing and the press goes on to the page. The overlay still lists it: it is one of the tool's keys. */
  when?: () => boolean;
  /** While false, the overlay leaves the key out, for a key the page doesn't have at all (Profiles' `/ Search` off its device pages). Asked each time the overlay opens. */
  listed?: () => boolean;
  /** Runs again while the key is held (arrows that step a value). Default: a held key runs once. */
  repeat?: boolean;
  /** Controls that do the same: their title becomes `<name> (<key>)` and they get `aria-keyshortcuts`. */
  controls?: readonly HTMLElement[];
  /** The status-bar hint's word (`play`, `record`); a function when it depends on the state (`stop`). */
  hint?: string | (() => string);
}

export interface KeysOptions {
  tool: ToolId;
  keys: readonly KeyDef[];
  /** The shell: its hints show `hints()`, the overlay lists its `?`, `[` and `]`, and the overlay sits in it. */
  shell?: AppShell;
  /** The transport buttons: Space on one of them is play / stop, not a press (§5.4). */
  transport?: HTMLElement;
  /** The overlay's last line, `Getting started`, reopens the start card. Left out when not given. */
  start?: () => void;
}

/** One overlay line: its keys as shown in `<kbd>`, and its action. */
export interface KeyRow {
  /** `Everywhere` or the tool's name (§5.3). */
  column: string;
  keys: string[];
  action: string;
}

export interface KeysTestHook {
  /** Presses a chord as written in a KeyDef, on `target` (default: the focused element). The id that ran, or null. */
  press(chord: string, target?: EventTarget): string | null;
  /** Every registered key: id, chords as shown, its words and its column. */
  list(): { id: string; keys: string[]; label: string; column: string }[];
  open(): void;
  close(): void;
  isOpen(): boolean;
  /** The overlay's rows as shown; empty while it is closed. */
  rows(): KeyRow[];
  /** `Getting started` is shown. */
  hasStart(): boolean;
  /** How many controls are linked now. */
  linkedCount(): number;
}

export interface Keys {
  /** For the shell's `help` option: the `?` button and the `?` key open it, and close it again. */
  toggleOverlay(): void;
  openOverlay(): void;
  closeOverlay(): void;
  /** The status-bar hints (§2.6): 2–4 registered key ids for the current state, or none to clear them. */
  hints(ids: readonly string[]): void;
  /**
   * Links a control to a key after registration (a control the tool re-renders): its title becomes `title`, or its
   * name, with the key added once, and it gets `aria-keyshortcuts`. The returned function puts back what was there.
   */
  link(id: string, el: HTMLElement, title?: string): () => void;
  readonly test: KeysTestHook;
  /** Removes the listeners, the overlay, the hints, and the titles and `aria-keyshortcuts` it set. */
  dispose(): void;
}

interface Chord {
  text: string;
  /** e.key, letters upper-cased. */
  key: string;
  /** Which of Ctrl and Meta it accepts: `''` none, `c` Ctrl, `m` Meta. */
  ctrlMeta: readonly string[];
  alt: boolean;
  shift: boolean;
}

const MODS = new Set(['Mod', 'Ctrl', 'Alt', 'Shift']);

function parse(text: string): Chord {
  // `+` itself is a key (Practice's speed): `+`, `Shift++`.
  const parts = text === '+' ? ['+'] : text.endsWith('++') ? [...text.slice(0, -2).split('+'), '+'] : text.split('+');
  const name = parts.pop();
  if (!name || parts.some((m) => !MODS.has(m)) || new Set(parts).size !== parts.length || (parts.includes('Mod') && parts.includes('Ctrl'))) {
    throw new Error(`registerKeys: can't read the key ${JSON.stringify(text)}`);
  }
  const key = name === 'Space' ? ' ' : name.length === 1 ? name.toUpperCase() : name;
  return {
    text,
    key,
    ctrlMeta: parts.includes('Mod') ? ['c', 'm'] : parts.includes('Ctrl') ? ['c'] : [''],
    alt: parts.includes('Alt'),
    shift: parts.includes('Shift'),
  };
}

/** A single printed character other than a letter says its own Shift (`?`, `+`): Shift doesn't count for it. */
const shiftFree = (c: Chord) => c.key.length === 1 && c.key !== ' ' && c.key.toLowerCase() === c.key.toUpperCase();

/** Two chords that some key press would both match. */
function overlap(a: Chord, b: Chord): boolean {
  return a.key === b.key && a.alt === b.alt && (shiftFree(a) || a.shift === b.shift) && a.ctrlMeta.some((x) => b.ctrlMeta.includes(x));
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

const KEY_NAMES: Record<string, string> = { ' ': 'Space', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc' };

/** How a chord is shown: in the overlay, titles and hints. */
function show(c: Chord): string {
  const mods: string[] = [];
  if (c.ctrlMeta.length === 2) mods.push(isMac() ? 'Cmd' : 'Ctrl');
  else if (c.ctrlMeta[0] === 'c') mods.push('Ctrl');
  if (c.alt) mods.push('Alt');
  if (c.shift) mods.push('Shift');
  return [...mods, KEY_NAMES[c.key] ?? c.key].join('+');
}

/** The chord as `aria-keyshortcuts` writes it; `Mod` is either key. */
function aria(c: Chord): string[] {
  const key = c.key === ' ' ? 'Space' : c.key;
  const rest = [...(c.alt ? ['Alt'] : []), ...(c.shift ? ['Shift'] : []), key];
  return c.ctrlMeta.map((x) => [...(x === 'c' ? ['Control'] : x === 'm' ? ['Meta'] : []), ...rest].join('+'));
}

interface Entry {
  def: KeyDef;
  chords: Chord[];
  label: string;
  shared: SharedKey | null;
}

/** Keys that, with Ctrl or Cmd, edit text in a field (undo, redo, select, copy, move by word): the field's own. */
const EDITING = new Set(['Z', 'Y', 'A', 'C', 'V', 'X', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Backspace', 'Delete']);

/** Controls whose own Space and Enter mean press, tick or open (§5.4). */
const NATIVE = 'button, select, summary, input, a[href], [role="button"], [role="checkbox"], [role="tab"], [role="menuitem"], [role="switch"], [role="radio"], [role="option"]';

export function registerKeys(opts: KeysOptions): Keys {
  const info = TOOLS.find((t) => t.id === opts.tool);
  if (!info) throw new Error(`registerKeys: unknown tool ${opts.tool}`);
  const reserved = SHARED_KEYS.map((s) => ({ s, chords: s.keys.map(parse) }));

  // Registration: every clash is refused here, so a tool finds it in its first test run.
  const entries: Entry[] = [];
  const ids = new Set<string>();
  for (const def of opts.keys) {
    if (ids.has(def.id)) throw new Error(`registerKeys: the id ${def.id} is used twice`);
    ids.add(def.id);
    const shared = def.shared ? SHARED_KEYS.find((s) => s.id === def.shared) : undefined;
    if (def.shared && (!shared || shared.id === 'help' || shared.id === 'panels')) throw new Error(`registerKeys: ${def.shared} is not a shared key a tool registers`);
    const texts = def.key === undefined ? (shared?.keys ?? []) : typeof def.key === 'string' ? [def.key] : def.key;
    if (!texts.length) throw new Error(`registerKeys: ${def.id} has no key`);
    const chords = texts.map(parse);
    for (const c of chords) {
      if (shared && !shared.keys.includes(c.text)) throw new Error(`registerKeys: ${c.text} is not a key of ${shared.id} (ui-conventions §5.1)`);
      for (const r of reserved) {
        if (r.s === shared) continue;
        const hit = r.chords.find((rc) => overlap(c, rc));
        if (hit) throw new Error(`registerKeys: ${def.id} can't use ${c.text}: ${show(hit)} is reserved for “${r.s.label}” (ui-conventions §5.1)`);
      }
      for (const e of entries) {
        if (e.chords.some((ec) => overlap(c, ec))) throw new Error(`registerKeys: ${def.id} and ${e.def.id} both use ${c.text}`);
      }
    }
    if (!shared && !def.label) throw new Error(`registerKeys: ${def.id} needs a label`);
    entries.push({ def, chords, label: def.label ?? shared!.label, shared: shared ?? null });
  }

  // Titles and aria-keyshortcuts on linked controls. Each element keeps what it had before its first link, which
  // comes back on unlink and dispose.
  interface Link { entry: Entry; title: string | null; aria: string | null; token: object }
  const links = new Map<HTMLElement, Link>();
  function link(id: string, el: HTMLElement, title?: string): () => void {
    const entry = entries.find((x) => x.def.id === id);
    if (!entry) throw new Error(`registerKeys: no key ${id}`);
    // A tool re-renders its controls and links the new ones: the thrown-away ones are dropped, not kept alive.
    for (const gone of [...links.keys()]) if (!gone.isConnected && gone !== el) links.delete(gone);
    const old = links.get(el);
    const token = {};
    links.set(el, { entry, title: old ? old.title : el.getAttribute('title'), aria: old ? old.aria : el.getAttribute('aria-keyshortcuts'), token });
    const chord = show(entry.chords[0]!);
    // A link's own text keeps its state (`Loop bars 3–4 (L or click to clear)`); the chord is added once.
    const text = title ?? (el.getAttribute('aria-label') || el.textContent?.trim() || entry.label);
    el.title = text.includes(`(${chord})`) || text.includes(`(${chord} `) ? text : `${text} (${chord})`;
    el.setAttribute('aria-keyshortcuts', entry.chords.flatMap(aria).join(' '));
    return () => {
      // A later link of the same element replaced this one: that one restores.
      if (links.get(el)?.token === token) unlink(el);
    };
  }
  function unlink(el: HTMLElement) {
    const l = links.get(el);
    if (!l) return;
    links.delete(el);
    if (l.title === null) el.removeAttribute('title');
    else el.setAttribute('title', l.title);
    if (l.aria === null) el.removeAttribute('aria-keyshortcuts');
    else el.setAttribute('aria-keyshortcuts', l.aria);
  }
  for (const e of entries) for (const el of e.def.controls ?? []) link(e.def.id, el);

  function find(ev: KeyboardEvent): [Entry, Chord] | null {
    const altGr = !!ev.getModifierState?.('AltGraph');
    // AltGr reports Ctrl+Alt on Windows, and some layouts need it for printed characters.
    const ctrlMeta = (ev.ctrlKey && !altGr ? 'c' : '') + (ev.metaKey ? 'm' : '');
    const alt = ev.altKey && !altGr;
    const key = ev.key.length === 1 ? ev.key.toUpperCase() : ev.key;
    const matches = (c: Chord, anyShift: boolean) => c.key === key && c.alt === alt && c.ctrlMeta.includes(ctrlMeta) && (anyShift || c.shift === ev.shiftKey);
    for (const e of entries) for (const c of e.chords) if (matches(c, shiftFree(c))) return [e, c];
    // A held Shift with a letter, digit or Space still means the key (Score's R records with Caps or Shift, Shift+Space
    // plays), unless the tool registered the Shift chord itself, which the loop above found first. Not with Ctrl, Cmd
    // or Alt: Ctrl+Shift+Z is redo, never undo.
    if (ev.shiftKey && key.length === 1 && !ctrlMeta && !alt) {
      for (const e of entries) for (const c of e.chords) if (!c.shift && matches(c, true)) return [e, c];
    }
    return null;
  }

  let lastRan: string | null = null;
  let swallowSpaceUp = false;
  function onKey(ev: KeyboardEvent) {
    // Only a Space that runs a key holds back its keyup; any other Space keydown lets the next keyup through.
    // A held Space repeats its keydown: that is still the Space that ran, so its keyup stays held back.
    if (ev.key === ' ' && !ev.repeat) swallowSpaceUp = false;
    // A popover took Escape in the capture phase, or the shell or a control already handled the key.
    if (ev.defaultPrevented) return;
    // A text field, an open menu or a dialog keeps single keys and the text-editing chords; other Ctrl/Cmd chords
    // (Ctrl/Cmd+O) still run, so the browser's own dialog doesn't open.
    const field = typing(ev.target) || inPopup(ev.target);
    // AltGr reports Ctrl+Alt on Windows: it types a character, so it counts as no Ctrl.
    if (field && !((ev.ctrlKey && !ev.getModifierState?.('AltGraph')) || ev.metaKey)) return;
    const found = find(ev);
    if (!found) return;
    const [e, c] = found;
    if (field && EDITING.has(c.key)) return;
    const t = ev.target instanceof Element ? ev.target : null;
    const linked = !!t && [...links].some(([el, l]) => l.entry === e && (el === t || el.contains(t)));
    if (t && !linked) {
      const transport = c.key === ' ' && !!opts.transport?.contains(t);
      if ((c.key === ' ' || c.key === 'Enter') && t.closest(NATIVE) && !transport) return;
      // A select, radio group or slider moves through its own values with the arrows, Home and End.
      const steps = c.key.startsWith('Arrow') || c.key === 'Home' || c.key === 'End';
      if (steps && (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && (t.type === 'radio' || t.type === 'range')))) return;
    }
    if (e.def.when && !e.def.when()) return;
    // A held key that doesn't repeat still must not scroll the page or press a button underneath.
    ev.preventDefault();
    if (ev.repeat && !e.def.repeat) return;
    if (c.key === ' ') swallowSpaceUp = true;
    lastRan = e.def.id;
    e.def.run(ev, c.text);
  }
  // A button presses on Space's keyup: once the key ran, the button under focus must not press too.
  function onKeyUp(ev: KeyboardEvent) {
    if (ev.key !== ' ' || !swallowSpaceUp) return;
    swallowSpaceUp = false;
    ev.preventDefault();
  }
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp, true);

  // Status-bar hints.
  let hinted = false;
  function hints(list: readonly string[]) {
    if (!opts.shell) throw new Error('registerKeys: hints need the shell');
    if (list.length === 1 || list.length > 4) throw new Error('registerKeys: 2–4 hints, or none to clear them (ui-conventions §2.6)');
    const keys: ShellKey[] = list.map((id) => {
      const e = entries.find((x) => x.def.id === id);
      if (!e) throw new Error(`registerKeys: no key ${id}`);
      if (e.def.hint === undefined) throw new Error(`registerKeys: ${id} has no hint word`);
      return [e.chords.map(show).join('/'), typeof e.def.hint === 'function' ? e.def.hint() : e.def.hint];
    });
    hinted = true;
    opts.shell.setKeys(keys);
  }

  // The overlay.
  const titleId = `mt-keys-title-${info.id}`;
  const closeBtn = h('button', { class: 'btn small', type: 'button', onclick: () => close(true) }, 'Close');
  const cols = h('div', { class: 'mt-keys-cols' });
  const startBtn = opts.start
    ? h('button', { class: 'btn', type: 'button', onclick: () => {
        close(false);
        opts.start!();
      } }, 'Getting started')
    : null;
  const overlay = h(
    'div',
    { class: 'mt-keys', role: 'dialog', 'aria-labelledby': titleId, tabindex: -1, hidden: true },
    h('div', { class: 'mt-keys-head' }, h('h2', { class: 'mt-keys-title', id: titleId }, 'Keys'), closeBtn),
    cols,
    startBtn ? h('p', { class: 'mt-keys-foot' }, startBtn) : null,
  );
  (opts.shell?.root ?? document.body).append(overlay);

  function rows(): KeyRow[] {
    const out: KeyRow[] = [];
    const shell = opts.shell;
    const live = entries.filter((e) => !e.def.listed || e.def.listed());
    for (const s of SHARED_KEYS) {
      if (s.id === 'help') {
        if (shell?.root.querySelector('.mt-shell-help')) out.push({ column: 'Everywhere', keys: ['?'], action: s.label });
      } else if (s.id === 'panels') {
        const l = !!shell?.left;
        const r = !!shell?.right;
        if (l && r) out.push({ column: 'Everywhere', keys: ['[', ']'], action: s.label });
        else if (l || r) out.push({ column: 'Everywhere', keys: [l ? '[' : ']'], action: `Hide / show the ${l ? 'left' : 'right'} panel` });
      } else {
        const mine = live.filter((e) => e.shared === s);
        // Every page's popovers close with Esc, whether or not the tool gives Esc more to do.
        if (s.id === 'escape' && !mine.length) out.push({ column: 'Everywhere', keys: ['Esc'], action: 'Close the open popover' });
        for (const e of mine) out.push({ column: 'Everywhere', keys: e.chords.map(show), action: e.label });
      }
    }
    for (const e of live) if (!e.shared) out.push({ column: info!.name, keys: e.chords.map(show), action: e.label });
    return out;
  }

  function render() {
    const all = rows();
    cols.replaceChildren(
      ...['Everywhere', info!.name].flatMap((column) => {
        const id = `mt-keys-col-${column === 'Everywhere' ? 'shared' : 'tool'}`;
        const mine = all.filter((r) => r.column === column);
        return mine.length
          ? h(
              'section',
              { class: 'mt-keys-col', 'aria-labelledby': id },
              h('h3', { class: 'mt-keys-colhead', id }, column),
              h('dl', { class: 'mt-keys-list' }, mine.map((r) => h('div', { class: 'mt-keys-row' }, h('dt', {}, r.keys.map((k) => h('kbd', {}, k))), h('dd', {}, r.action)))),
            )
          : [];
      }),
    );
  }

  // The overlay is the page's one open popover while it shows: opening it closes a popover, and the other way round.
  const slot = { close: (refocus: boolean) => close(refocus) };
  const helpButton = () => opts.shell?.root.querySelector<HTMLElement>('.mt-shell-help') ?? null;
  let returnTo: HTMLElement | null = null;
  const isOpen = () => !overlay.hidden;
  function open() {
    if (isOpen()) return;
    claimPopover(slot);
    returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    render();
    overlay.hidden = false;
    document.addEventListener('pointerdown', onOutside, true);
    overlay.addEventListener('keydown', onOverlayKey);
    overlay.addEventListener('focusout', onFocusOut);
    overlay.focus();
  }
  function close(refocus: boolean) {
    if (!isOpen()) return;
    releasePopover(slot);
    // Focus inside would fall to the page once hidden.
    const had = refocus || overlay.contains(document.activeElement);
    overlay.hidden = true;
    document.removeEventListener('pointerdown', onOutside, true);
    overlay.removeEventListener('keydown', onOverlayKey);
    overlay.removeEventListener('focusout', onFocusOut);
    if (had) (returnTo?.isConnected ? returnTo : helpButton())?.focus();
    returnTo = null;
  }
  function onOverlayKey(ev: KeyboardEvent) {
    // `?` again closes it, as the button does: the shell's `?` stays off while focus is in a dialog.
    const closes = ev.key === 'Escape' || (ev.key === '?' && !ev.ctrlKey && !ev.altKey && !ev.metaKey);
    if (!closes) return;
    ev.preventDefault();
    ev.stopPropagation();
    close(true);
  }
  function onOutside(ev: Event) {
    const t = ev.target as Node | null;
    // The `?` button toggles it itself.
    if (overlay.contains(t) || helpButton()?.contains(t)) return;
    close(false);
  }
  function onFocusOut(ev: FocusEvent) {
    // Only a move to another element (keyboard) counts: a press on the overlay's padding blurs to nothing. A press
    // on the ? button moves focus there first; its click then closes the overlay.
    const to = ev.relatedTarget as Node | null;
    if (to && !overlay.contains(to) && !helpButton()?.contains(to)) close(false);
  }

  const press = (chord: string, target?: EventTarget): string | null => {
    const c = parse(chord);
    const mac = isMac();
    const letter = c.key.length === 1 && c.key.toLowerCase() !== c.key.toUpperCase();
    const ev = new KeyboardEvent('keydown', {
      key: letter && !c.shift ? c.key.toLowerCase() : c.key,
      ctrlKey: c.ctrlMeta[0] === 'c' && !(c.ctrlMeta.length === 2 && mac),
      metaKey: c.ctrlMeta.length === 2 && mac,
      altKey: c.alt,
      // `?` is Shift+/ on most layouts.
      shiftKey: c.shift || c.key === '?',
      bubbles: true,
      cancelable: true,
    });
    lastRan = null;
    (target ?? document.activeElement ?? document.body).dispatchEvent(ev);
    return lastRan;
  };

  let disposed = false;
  return {
    toggleOverlay: () => (isOpen() ? close(true) : open()),
    openOverlay: open,
    closeOverlay: () => close(true),
    hints,
    link,
    test: {
      linkedCount: () => links.size,
      press,
      list: () => entries.map((e) => ({ id: e.def.id, keys: e.chords.map(show), label: e.label, column: e.shared ? 'Everywhere' : info.name })),
      open,
      close: () => close(true),
      isOpen,
      rows: () =>
        isOpen()
          ? [...cols.querySelectorAll('.mt-keys-col')].flatMap((col) => {
              const column = col.querySelector('h3')?.textContent ?? '';
              return [...col.querySelectorAll('.mt-keys-row')].map((r) => ({
                column,
                keys: [...r.querySelectorAll('kbd')].map((k) => k.textContent ?? ''),
                action: r.querySelector('dd')?.textContent ?? '',
              }));
            })
          : [],
      hasStart: () => !!startBtn,
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      close(false);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKeyUp, true);
      overlay.remove();
      for (const el of [...links.keys()].reverse()) unlink(el);
      if (hinted) opts.shell?.setKeys([]);
    },
  };
}
