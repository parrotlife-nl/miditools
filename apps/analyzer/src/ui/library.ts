/**
 * The card library bar (proposal §5, §10), on the right of the dashboard and collapsible: the layout control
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
  el = h('aside', { id: 'library', 'aria-label': 'Card library' });
  private toggle = h('button', { class: 'btn small lib-toggle', id: 'library-toggle', 'aria-expanded': 'true', 'aria-controls': 'library-panel', title: 'Show or hide the card library' });
  private panel = h('div', { id: 'library-panel', class: 'lib-panel' });
  private list = h('ul', { class: 'lib-list', 'aria-label': 'Cards not on the dashboard' });
  private savedPick = h('select', { 'aria-label': 'Saved layouts', id: 'saved-layouts' }) as HTMLSelectElement;
  private openBtn = h('button', { class: 'btn small', title: 'Show the saved layout picked on the left' }, 'Open');
  private deleteBtn = h('button', { class: 'btn small', title: 'Delete the saved layout picked on the left' }, 'Delete');
  private nameIn = h('input', { type: 'text', class: 'lib-name', 'aria-label': 'Layout name', placeholder: 'Layout name', maxlength: '40' }) as HTMLInputElement;
  private saveBtn = h('button', { class: 'btn small', title: 'Save the current dashboard under this name' }, 'Save');
  private sig = '';
  open = true;

  constructor(private dash: Dashboard) {
    this.toggle.addEventListener('click', () => this.setOpen(!this.open));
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
    this.panel.append(
      h(
        'section',
        { class: 'lib-sec', 'aria-labelledby': 'lib-layouts' },
        h('h2', { id: 'lib-layouts' }, 'Layout'),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Starting layouts' }, ...starts),
        h('div', { class: 'lib-row' }, this.savedPick, this.openBtn, this.deleteBtn),
        h('div', { class: 'lib-row' }, this.nameIn, this.saveBtn),
      ),
      h('section', { class: 'lib-sec', 'aria-labelledby': 'lib-cards' }, h('h2', { id: 'lib-cards' }, 'Cards'), h('p', { class: 'lbl' }, 'Click to add, or drag onto the dashboard.'), this.list),
    );
    this.el.append(this.toggle, this.panel);
    dash.onRender = () => this.render();
    this.setOpen(true);
    this.render();
  }

  setOpen(open: boolean) {
    this.open = open;
    this.el.classList.toggle('closed', !open);
    this.panel.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
    this.toggle.textContent = open ? 'Cards ›' : '‹ Cards';
    this.toggle.setAttribute('aria-label', open ? 'Hide the card library' : 'Show the card library');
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
