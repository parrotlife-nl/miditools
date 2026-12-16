/**
 * The card library (proposal §5, §10), the shell's right panel, which collapses it: the layout control
 * (starting layouts, saved layouts) and every card that is not on the dashboard. Click or Enter adds a card at the
 * first free spot; dragging it onto the grid puts it where it is dropped. The list is built from the card catalog,
 * so new cards appear here without changes.
 */
import { h } from '@miditools/ui';
import type { CardModule } from './cards/card';
import type { Dashboard } from './dashboard';
import { STARTING } from './layout';

const sizeHint = (m: CardModule) => `${m.min.w === m.max.w ? m.min.w : `${m.min.w}–${m.max.w}`} × ${m.min.h === m.max.h ? m.min.h : `${m.min.h}–${m.max.h}`}`;

export class Library {
  /** The panel's content; the panel itself (title, collapse) is the app shell's. */
  el = h('div', { class: 'lib-panel' });
  private list = h('ul', { class: 'lib-list', 'aria-label': 'Cards not on the dashboard' });
  private savedPick = h('select', { 'aria-label': 'Saved layouts', id: 'saved-layouts' }) as HTMLSelectElement;
  private openBtn = h('button', { class: 'btn small', title: 'Show the saved layout picked on the left' }, 'Open');
  private deleteBtn = h('button', { class: 'btn small', title: 'Delete the saved layout picked on the left' }, 'Delete');
  private nameIn = h('input', { type: 'text', class: 'lib-name', 'aria-label': 'Layout name', placeholder: 'Layout name', maxlength: '40' }) as HTMLInputElement;
  private saveBtn = h('button', { class: 'btn small', title: 'Save the current dashboard under this name' }, 'Save');
  private sig = '';

  constructor(private dash: Dashboard) {
    const starts = STARTING.map((s) => {
      const b = h('button', { type: 'button', title: s.explain }, s.id === 'reset' ? 'Reset ★' : s.label);
      b.addEventListener('click', () => dash.applyStarting(s.id));
      return b;
    });
    this.openBtn.addEventListener('click', () => this.savedPick.value && dash.openSaved(this.savedPick.value));
    this.deleteBtn.addEventListener('click', () => this.savedPick.value && dash.deleteSaved(this.savedPick.value));
    const save = () => {
      const name = dash.saveAs(this.nameIn.value);
      if (!name) {
        dash.announce('Type a name for the layout first.');
        this.nameIn.focus();
        return;
      }
      this.nameIn.value = '';
      this.sig = '';
      this.render();
      this.savedPick.value = name;
    };
    this.saveBtn.addEventListener('click', save);
    this.nameIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        save();
      }
    });
    this.el.append(
      h(
        'section',
        { class: 'lib-sec', 'aria-labelledby': 'lib-layouts' },
        h('h3', { id: 'lib-layouts' }, 'Layout'),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Starting layouts' }, ...starts),
        h('div', { class: 'lib-row' }, this.savedPick, this.openBtn, this.deleteBtn),
        h('div', { class: 'lib-row' }, this.nameIn, this.saveBtn),
      ),
      h('section', { class: 'lib-sec', 'aria-labelledby': 'lib-cards' }, h('h3', { id: 'lib-cards' }, 'Cards'), h('p', { class: 'lbl' }, 'Click to add, or drag onto the dashboard.'), this.list),
    );
    dash.onRender = () => this.render();
    this.render();
  }

  /** Focus the first card to add, or the first layout button when every card is on the dashboard. */
  focus() {
    (this.list.querySelector<HTMLElement>('button') ?? this.el.querySelector<HTMLElement>('button'))?.focus();
  }

  render() {
    const missing = this.dash.missing();
    const names = this.dash.saved.map((s) => s.name);
    const sig = JSON.stringify([missing.map((m) => m.id), names]);
    if (sig === this.sig) return;
    this.sig = sig;
    const keep = this.savedPick.value;
    this.savedPick.replaceChildren(...(names.length ? names.map((n) => h('option', { value: n }, n)) : [h('option', { value: '' }, 'None saved')]));
    if (names.includes(keep)) this.savedPick.value = keep;
    this.savedPick.disabled = this.openBtn.disabled = this.deleteBtn.disabled = names.length === 0;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.add;
    this.list.replaceChildren(
      ...(missing.length
        ? missing.map((m) => h('li', {}, this.item(m)))
        : [h('li', { class: 'lib-empty lbl' }, 'Every card is on the dashboard. Remove one (×) to put it back here.')]),
    );
    if (focused) (this.list.querySelector<HTMLElement>(`[data-add="${focused}"]`) ?? this.list.querySelector<HTMLElement>('button'))?.focus();
  }

  private item(m: CardModule): HTMLElement {
    const b = h(
      'button',
      { class: 'lib-item', 'data-add': m.id, 'aria-label': `Add ${m.title}`, 'aria-describedby': `lib-${m.id}-explain`, title: 'Click to add at the first free spot, or drag onto the dashboard' },
      h('span', { class: 'lib-title' }, m.title),
      h('span', { class: 'lib-explain', id: `lib-${m.id}-explain` }, m.explain),
      h('span', { class: 'lib-size num' }, sizeHint(m)),
    );
    let dragged = false;
    b.addEventListener('pointerdown', (e) => this.dash.dragFromLibrary(e, m.id, b, (d) => (dragged = d)));
    b.addEventListener('click', () => {
      if (dragged) {
        dragged = false;
        return;
      }
      this.dash.add(m.id);
    });
    return b;
  }
}
