/**
 * A top-bar button with a panel that drops down under it: non-modal (DESIGN.md: no modal dialogs for everyday
 * actions), so the shared keys keep working while it is open. Escape closes it and puts focus back on the button.
 */
import { h } from '@miditools/ui';

export class Popover {
  button: HTMLButtonElement;
  panel: HTMLElement;
  el: HTMLElement;

  constructor(id: string, label: string, title: string, private onOpen: () => void = () => {}) {
    this.button = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': id, title }, label) as HTMLButtonElement;
    this.panel = h('section', { id, class: 'pop-panel', 'aria-label': label.replace(/…$/, ''), tabindex: '-1', hidden: true });
    this.el = h('div', { class: 'pop' }, this.button, this.panel);
    this.button.addEventListener('click', () => this.setOpen(!this.open));
    // Capture phase, so it runs before the app's own Escape (stop) and keeps it from firing; it also covers focus that
    // fell to the body after the focused control went away.
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || !this.open) return;
        const t = e.target as Node | null;
        if (t && t !== document.body && t !== document.documentElement && !this.el.contains(t)) return;
        // A text field in the panel (a shelf rename) uses Escape to cancel its own edit.
        if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
        e.preventDefault();
        e.stopPropagation();
        this.setOpen(false);
        this.button.focus();
      },
      true,
    );
  }

  get open(): boolean {
    return !this.panel.hidden;
  }

  setOpen(open: boolean) {
    this.panel.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    if (!open) return;
    this.onOpen();
    this.panel.focus();
  }
}
