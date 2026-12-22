/**
 * Popover mechanics shared by every popover (DESIGN.md, Popover; ui-conventions §3.10, §5.1): one open at a time,
 * Escape closes it and puts focus back on its button, a press outside closes it, and so does focus leaving it by
 * keyboard. Document listeners exist only while it is open. `attachPopover` is internal; `popover` is the exported
 * helper the Open, Export and ⚙ popovers are built on (§8.0 #6).
 */
import { h } from './dom';
import './menus.css';

export interface PopoverHandle {
  isOpen(): boolean;
  open(): void;
  /** `refocus`: put focus back on the button (Escape, the button pressed again). */
  close(refocus: boolean): void;
  dispose(): void;
}

export interface AttachOptions {
  /** Called just before the panel shows. */
  onOpen?: () => void;
  /** Called once the panel shows, before focus moves into it: it can be measured here. */
  onShown?: () => void;
  /** What takes focus once the panel shows; default the panel itself. */
  focus?: () => HTMLElement | null;
}

/** Fields where Escape belongs to the field: text-like inputs, textareas, contenteditable. */
const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);
function textField(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLInputElement) return !NOT_TEXT.has(t.type);
  return t instanceof HTMLTextAreaElement;
}

/** Whatever counts as the page's one open popover: a popover, or the shortcut overlay. */
interface Slot {
  close(refocus: boolean): void;
}
let current: Slot | null = null;

/** Takes the one-open slot, closing whatever held it: the shortcut overlay counts as a popover without being one. */
export function claimPopover(slot: Slot): void {
  if (current && current !== slot) current.close(false);
  current = slot;
}
export function releasePopover(slot: Slot): void {
  if (current === slot) current = null;
}

/**
 * `box` holds both the button and the panel: presses and focus inside it don't close. The panel gets tabindex -1 and
 * takes focus on open, so a screen reader reads its label and Tab moves on to its controls.
 */
export function attachPopover(button: HTMLButtonElement, panel: HTMLElement, box: HTMLElement, opts: AttachOptions = {}): PopoverHandle {
  if (!panel.id) throw new Error('attachPopover: the panel needs an id');
  panel.hidden = true;
  panel.tabIndex = -1;
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', panel.id);

  const isOpen = () => !panel.hidden;

  // The text field whose Escape was its own: a second Escape there, with no key between, closes (ui-conventions §5.4).
  let fieldEscape: EventTarget | null = null;
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') {
      fieldEscape = null;
      return;
    }
    if (textField(e.target) && fieldEscape !== e.target) {
      fieldEscape = e.target;
      return;
    }
    fieldEscape = null;
    // Capture phase, so the tool's own Escape (stop, clear the selection) waits until no popover is open.
    e.preventDefault();
    e.stopPropagation();
    handle.close(true);
  }
  function onPointer(e: Event) {
    if (box.contains(e.target as Node | null)) return;
    // Focus inside would fall to the page once the panel hides; the button keeps it until the press moves it on.
    handle.close(panel.contains(document.activeElement));
  }
  function onFocusOut(e: FocusEvent) {
    // Only a move to another element (keyboard) counts: a press on the panel's padding blurs to nothing.
    const to = e.relatedTarget as Node | null;
    if (to && !box.contains(to)) handle.close(false);
  }
  function onClick() {
    if (isOpen()) handle.close(true);
    else handle.open();
  }
  button.addEventListener('click', onClick);

  const handle: PopoverHandle = {
    isOpen,
    open() {
      if (isOpen()) return;
      claimPopover(handle);
      opts.onOpen?.();
      panel.hidden = false;
      fieldEscape = null;
      opts.onShown?.();
      button.setAttribute('aria-expanded', 'true');
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('pointerdown', onPointer, true);
      box.addEventListener('focusout', onFocusOut);
      (opts.focus?.() ?? panel).focus();
    },
    close(refocus) {
      if (!isOpen()) return;
      panel.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
      box.removeEventListener('focusout', onFocusOut);
      releasePopover(handle);
      if (refocus) button.focus();
    },
    dispose() {
      handle.close(false);
      button.removeEventListener('click', onClick);
    },
  };
  return handle;
}

// ------------------------------------------------------------------------------------------------ exported helper

/**
 * `dialog`: a panel of controls (Open…, ⚙), itself `role="dialog"`. `menu`: the panel holds a `role="menu"` list
 * (`Popover.menu`) with menu items that ↑/↓ move between, and may hold other lines after it (Export's notes).
 */
export type PopoverKind = 'dialog' | 'menu';

export interface PopoverOptions {
  kind: PopoverKind;
  /** The button's text: `Open…`, `Export`, `⚙`. */
  label: string;
  /** The button's accessible name when its text is a sign (`Settings` for `⚙`). */
  name?: string;
  title?: string;
  /** The panel's accessible name: `Open`, `Export`, `Practice settings`. */
  panelLabel: string;
  /** Which edge of the button the panel lines up with; default `right`, as group 7 sits at the tool bar's right end. */
  align?: 'left' | 'right';
  /** Called just before the panel shows: fill or refresh it here. */
  onOpen?: () => void;
}

/** What tests read and drive, without the popover's DOM. */
export interface PopoverTestHook {
  isOpen(): boolean;
  open(): void;
  /** Closes as Escape does: focus goes back to the button. */
  close(): void;
}

export interface Popover {
  /** The button and its panel; the tool puts it in its tool bar (the slot given). */
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  /** The popover box; a dialog's content goes here. */
  readonly panel: HTMLElement;
  /** With `kind: 'menu'`: the `role="menu"` list in the panel, for the `role="menuitem"` items only. */
  readonly menu: HTMLElement | null;
  isOpen(): boolean;
  open(): void;
  /** `refocus` (default true): focus goes back to the button. */
  close(refocus?: boolean): void;
  readonly test: PopoverTestHook;
  /** Removes the button, the panel and every listener. */
  dispose(): void;
}

let popoverIds = 0;
const FOCUSABLE = 'button:not(:disabled), select:not(:disabled), input:not(:disabled):not([type="hidden"]), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * A button in `slot` that opens a popover: `aria-haspopup`, `aria-expanded`, one open at a time with every other
 * popover and the shortcut overlay, Escape (in the capture phase) closes it with focus back on the button, a press
 * outside or Tab out closes it. Escape in a text field is the field's first; a second Escape there, with no other key
 * between, closes (ui-conventions §5.4). The panel stays inside the window: it scrolls when taller than the room
 * below the button, and a right-aligned panel that would leave the window on the left lines up with its left edge. On open, focus goes to the first menu item or the
 * first enabled control, so Space and Enter there keep their native meaning (ui-conventions §5.4).
 */
export function popover(slot: HTMLElement, opts: PopoverOptions): Popover {
  const id = `mt-pop-${++popoverIds}`;
  const button = h(
    'button',
    { class: 'btn mt-menu-button', type: 'button', 'aria-haspopup': opts.kind, 'aria-label': opts.name, title: opts.title },
    opts.label,
  );
  const align = opts.align ?? 'right';
  const menu = opts.kind === 'menu' ? h('div', { class: 'mt-menu-list', id: `${id}-menu`, role: 'menu', 'aria-label': opts.panelLabel }) : null;
  const panel = h(
    'div',
    {
      class: 'mt-menu-pop mt-scroll',
      id,
      role: opts.kind === 'dialog' ? 'dialog' : undefined,
      'aria-label': opts.kind === 'dialog' ? opts.panelLabel : undefined,
      'data-kind': opts.kind,
      'data-align': align,
    },
    menu,
  );
  const el = h('div', { class: 'mt-menu' }, button, panel);
  slot.append(el);

  /** Keeps the panel inside the window (DESIGN.md: popovers stay on screen); the margin is --s2. */
  function place() {
    const s = panel.style;
    s.left = s.right = s.maxHeight = s.maxWidth = '';
    const margin = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--s2')) || 0;
    const room = window.innerWidth - 2 * margin;
    if (panel.getBoundingClientRect().width > room) s.maxWidth = `${room}px`;
    const r = panel.getBoundingClientRect();
    if (align === 'right' && r.left < margin) {
      s.right = 'auto';
      s.left = `${margin - el.getBoundingClientRect().left}px`;
    }
    s.maxHeight = `${Math.max(0, window.innerHeight - margin - panel.getBoundingClientRect().top)}px`;
  }

  // Content that fills in after opening (the shelf list) and a window resize move the panel: it is placed again.
  const replace = () => {
    if (inner.isOpen()) place();
  };
  const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(replace);
  // The panel's own size settles after one placing, as place() writes the same limits each time.
  grown?.observe(panel);
  window.addEventListener('resize', replace);

  const items = () => [...panel.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter((i) => !i.closest('[hidden]'));
  let start: 'first' | 'last' = 'first';
  function firstFocus(): HTMLElement | null {
    if (opts.kind === 'menu') {
      const list = items();
      return (start === 'last' ? list[list.length - 1] : list[0]) ?? null;
    }
    return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].find((c) => !c.closest('[hidden]')) ?? null;
  }
  const inner = attachPopover(button, panel, el, {
    onOpen: opts.onOpen,
    onShown: place,
    focus: () => {
      const f = firstFocus();
      start = 'first';
      return f;
    },
  });

  function onButtonKey(e: KeyboardEvent) {
    if (opts.kind !== 'menu' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    if (inner.isOpen()) (e.key === 'ArrowDown' ? items()[0] : items().at(-1))?.focus();
    else {
      start = e.key === 'ArrowDown' ? 'first' : 'last';
      inner.open();
    }
  }
  function onPanelKey(e: KeyboardEvent) {
    // Focus on the panel itself (a press on its padding): Space and Enter must not reach the tool's play or restart.
    if (e.target === panel && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (opts.kind !== 'menu') return;
    const list = items();
    const n = list.length;
    if (!n) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown') next = list[(i + 1) % n];
    else if (e.key === 'ArrowUp') next = list[(i - 1 + n) % n];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[n - 1];
    else return;
    e.preventDefault();
    next?.focus();
  }
  // The button controls the menu itself, where its items are.
  if (menu) button.setAttribute('aria-controls', menu.id);
  button.addEventListener('keydown', onButtonKey);
  panel.addEventListener('keydown', onPanelKey);

  const close = (refocus = true) => inner.close(refocus);
  return {
    el,
    button,
    panel,
    menu,
    isOpen: inner.isOpen,
    open: inner.open,
    close,
    test: { isOpen: inner.isOpen, open: inner.open, close: () => close(true) },
    dispose() {
      inner.dispose();
      grown?.disconnect();
      window.removeEventListener('resize', replace);
      button.removeEventListener('keydown', onButtonKey);
      panel.removeEventListener('keydown', onPanelKey);
      el.remove();
    },
  };
}
