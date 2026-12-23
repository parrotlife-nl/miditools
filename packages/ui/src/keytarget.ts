/**
 * Where a key press lands, for the page-wide key handlers (the shell's and `registerKeys`; ui-conventions §5.4).
 * One definition, so the shell's keys, `registerKeys` and a tool's own key handler skip the same places; `typing` is
 * exported for that last one.
 */

/** Input types that don't take single keys as typing. */
const NOT_TYPING = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** Text and number fields, textareas and contenteditable take single keys as typing. A select doesn't. */
export function typing(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t instanceof HTMLInputElement) return !NOT_TYPING.has(t.type);
  return t instanceof HTMLTextAreaElement;
}

/**
 * Focus inside an open menu or dialog (the tool switcher, the MIDI popover, the shortcut overlay, an open menu
 * popover's panel around its menu list and notes): its keys are its own, so a page key must not act behind it.
 */
export function inPopup(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  const box = t.closest('[role="menu"], [role="dialog"], dialog, .mt-menu-pop');
  if (!box) return false;
  // A native dialog shows only while open; the others hide with the hidden attribute.
  return box.tagName === 'DIALOG' ? box.hasAttribute('open') : !box.closest('[hidden]');
}
