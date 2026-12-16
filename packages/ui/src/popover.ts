/**
 * Popover mechanics shared by the app bar's popovers (DESIGN.md, Popover; ui-conventions §5.1): one open at a time,
 * Escape closes it and puts focus back on its button, a press outside closes it, and so does focus leaving it by
 * keyboard. Document listeners exist only while it is open. Internal: components export their own handles.
 */

export interface PopoverHandle {
  isOpen(): boolean;
  open(): void;
  /** `refocus`: put focus back on the button (Escape, the button pressed again). */
  close(refocus: boolean): void;
  dispose(): void;
}

export interface PopoverOptions {
  /** Called just before the panel shows. */
  onOpen?: () => void;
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
export function attachPopover(button: HTMLButtonElement, panel: HTMLElement, box: HTMLElement, opts: PopoverOptions = {}): PopoverHandle {
  if (!panel.id) throw new Error('attachPopover: the panel needs an id');
  panel.hidden = true;
  panel.tabIndex = -1;
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', panel.id);

  const isOpen = () => !panel.hidden;

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    // A text field takes Escape first, to clear itself (ui-conventions §5.4); a second Escape from elsewhere closes.
    if (textField(e.target)) return;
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
      button.setAttribute('aria-expanded', 'true');
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('pointerdown', onPointer, true);
      box.addEventListener('focusout', onFocusOut);
      panel.focus();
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
