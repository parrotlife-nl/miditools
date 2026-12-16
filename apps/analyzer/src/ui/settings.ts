/**
 * Settings: a panel under the tool bar, opened by its button, with what the Analyzer keeps in this browser (Core spec
 * §4.7: browser storage can be cleared, so the user sees the space used and can delete it). Non-modal, like the
 * inputs list (DESIGN.md: no modal dialogs for everyday actions); Escape closes it and focus goes back to the button.
 */
import { h, mountStorageView, type StorageView, type StorageViewOptions } from '@miditools/ui';

export type MountStorage = (el: HTMLElement, opts: StorageViewOptions) => StorageView;

export class Settings {
  button = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'settings-panel', title: 'Settings and the data stored in this browser' }, 'Settings');
  el = h('section', { id: 'settings-panel', class: 'settings-panel', 'aria-label': 'Settings', tabindex: '-1', hidden: true });
  private stored = h('section', { class: 'settings-stored', 'aria-label': 'Stored data' });
  private view: StorageView | null = null;

  constructor(
    /** The dashboard record was deleted: show what storage now holds. */
    private onDeleted: () => void,
    private mount: MountStorage = mountStorageView,
  ) {
    this.el.append(h('h2', { class: 'settings-title' }, 'Settings'), this.stored);
    this.button.addEventListener('click', () => this.setOpen(!this.open));
    // Capture phase on the document, so it runs before the app's own Escape (stop) and can keep it from firing. It also
    // covers focus that fell to the body, as after Delete removes the focused button.
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || !this.open) return;
        const t = e.target as Node | null;
        if (t && t !== document.body && t !== document.documentElement && !this.el.contains(t) && t !== this.button) return;
        e.preventDefault();
        e.stopPropagation();
        this.setOpen(false);
        this.button.focus();
      },
      true,
    );
  }

  /** The button and the panel, anchored together so the panel drops down under the button. */
  wrap = (): HTMLElement => h('div', { class: 'settings' }, this.button, this.el);

  get open(): boolean {
    return !this.el.hidden;
  }

  setOpen(open: boolean) {
    this.el.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    if (!open) return;
    // Mounted on first open so a page that never opens Settings never reads storage usage.
    if (this.view) void this.view.refresh();
    else
      this.view = this.mount(this.stored, {
        ns: 'analyzer',
        onDeleted: () => {
          this.onDeleted();
          // The view rebuilds without the focused Delete button; keep focus in the panel rather than on the page.
          this.el.focus();
        },
      });
    this.el.focus();
  }

  /** A save finished: the space used changed. Only worth reading while the panel shows it. */
  saved() {
    // Not while the user is inside the view (a Delete confirm would be rebuilt under them); the next open refreshes.
    if (this.open && !this.stored.contains(document.activeElement)) void this.view?.refresh();
  }
}
