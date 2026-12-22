/**
 * The Librarian's keys (ui-conventions §5): Ctrl/Cmd+A in a bank (§5.2) and Esc (§5.1), run by the shared registry.
 * The screen shown decides what a key does; a key with nothing to do on it lets the press go on to the page.
 */
import type { KeyDef } from '@miditools/ui';

/** What a screen gives the keys. Every part is optional: a screen without it has nothing for that key. */
export interface KeyScreen {
  /** Esc: what it does now (close, clear the ticks or stop), or null when there is nothing to do. */
  escape?(): (() => void) | null;
  /** The status-bar word for Esc now (`close`, `clear`, `stop`). */
  escapeHint?(): string;
  /** Ctrl/Cmd+A with focus on `target`: ticks every slot of its bank, or null when focus is not in a bank. */
  selectAll?(target: Element | null): (() => void) | null;
  /** The status-bar key ids that matter now (2–4, or none). */
  hints?(): readonly string[];
}

export function librarianKeys(screen: () => KeyScreen | null): KeyDef[] {
  // The key event's target is the focused element; `when` has no event, so it looks there too.
  const focused = () => (document.activeElement instanceof Element ? document.activeElement : null);
  return [
    {
      id: 'escape',
      shared: 'escape',
      when: () => !!screen()?.escape?.(),
      run: () => screen()?.escape?.()?.(),
      hint: () => screen()?.escapeHint?.() ?? 'stop',
    },
    {
      id: 'select-all',
      key: 'Mod+A',
      label: 'Select all slots in the bank',
      when: () => !!screen()?.selectAll?.(focused()),
      run: (e) => screen()?.selectAll?.(e.target instanceof Element ? e.target : focused())?.(),
      hint: 'select bank',
    },
  ];
}
