/** The shared shelf (Core spec §4.7) as a panel any tool can mount, plus the button that puts a file on it. */
import { onShelfChange, shelfList, shelfOpen, shelfPut, shelfRemove, shelfRename, type ShelfEntry, type ShelfPut, type ShelfSource } from '@miditools/core';
import { h } from './dom';
import './shelf.css';

const TOOL_NAMES: Record<ShelfSource, string> = { analyzer: 'Analyzer', score: 'Score', practice: 'Practice', toolbox: 'Toolbox', librarian: 'Librarian' };

export function shelfSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ShelfView {
  /** Reload the list now (it also reloads by itself whenever the shelf changes). */
  refresh(): Promise<void>;
  /** Stop listening for changes and empty the element. */
  destroy(): void;
}

export interface MountShelfOptions {
  onOpen(entry: ShelfEntry, data: Uint8Array): void;
  /** Show only some entries, e.g. those a tool can read. */
  filter?: (e: ShelfEntry) => boolean;
}

/** Lists the shelf in `el` with Open, Rename and Remove per file; removing asks inline first. */
export function mountShelf(el: HTMLElement, opts: MountShelfOptions): ShelfView {
  const list = h('ul', { class: 'mt-shelf-list' });
  const message = h('p', { class: 'mt-shelf-message', role: 'status' });
  el.classList.add('mt-shelf');
  el.replaceChildren(message, list);
  // Which row is being renamed or confirmed survives a refresh, so a change in another tab doesn't drop the user's edit.
  let editing: { id: string; mode: 'rename' | 'remove' } | null = null;
  let entries: ShelfEntry[] = [];

  const say = (text: string) => {
    message.textContent = text;
    message.hidden = !text;
  };

  const act = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch (e) {
      say(errorText(e));
    }
  };

  // Rendering replaces the rows, so the button to focus afterwards is named here and found again after render().
  let focusNext: { id: string; act: string } | null = null;
  const later = (id: string, act: string) => (focusNext = { id, act });

  function row(e: ShelfEntry): HTMLLIElement {
    const facts = [TOOL_NAMES[e.source], date(e.added)];
    if (e.device) facts.push(e.device.alias ?? e.device.profile);
    if (e.slot) facts.push(`slot ${e.slot}`);
    facts.push(shelfSize(e.bytes));
    const done = (act: string) => () => {
      editing = null;
      later(e.id, act);
      render();
    };

    if (editing?.id === e.id && editing.mode === 'rename') {
      const input = h('input', { class: 'mt-shelf-input', value: e.name, 'aria-label': `New name for ${e.name}` });
      const save = () => act(async () => {
        editing = null;
        later(e.id, 'rename');
        await shelfRename(e.id, input.value);
        await refresh();
      });
      input.addEventListener('keydown', (k) => {
        if (k.key === 'Enter') void save();
        if (k.key === 'Escape') done('rename')();
      });
      queueMicrotask(() => input.select());
      return h('li', { class: 'mt-shelf-row', 'data-id': e.id }, input,
        h('span', { class: 'mt-shelf-actions' },
          h('button', { class: 'mt-shelf-btn', type: 'button', 'aria-label': `Save the new name for ${e.name}`, onclick: () => void save() }, 'Save'),
          h('button', { class: 'mt-shelf-btn', type: 'button', 'aria-label': `Keep the name ${e.name}`, onclick: done('rename') }, 'Cancel')));
    }

    const actions =
      editing?.id === e.id && editing.mode === 'remove'
        ? h('span', { class: 'mt-shelf-actions', role: 'group', 'aria-label': `Remove ${e.name} from the shelf?` },
            h('span', { class: 'mt-shelf-ask' }, 'Remove from the shelf?'),
            h('button', { class: 'mt-shelf-btn', type: 'button', 'data-act': 'confirm', 'aria-label': `Remove ${e.name} now`, onclick: () => act(async () => {
              editing = null;
              // Focus moves to the next file's Open, or the previous one's when this was the last.
              const at = entries.findIndex((x) => x.id === e.id);
              const neighbour = entries[at + 1] ?? entries[at - 1];
              if (neighbour) later(neighbour.id, 'open');
              await shelfRemove(e.id);
              await refresh();
            }) }, 'Remove'),
            h('button', { class: 'mt-shelf-btn', type: 'button', 'data-act': 'keep', 'aria-label': `Keep ${e.name}`, onclick: done('remove') }, 'Keep'))
        : h('span', { class: 'mt-shelf-actions' },
            h('button', { class: 'mt-shelf-btn', type: 'button', 'data-act': 'open', 'aria-label': `Open ${e.name}`, onclick: () => act(async () => {
              const got = await shelfOpen(e.id);
              if (!got) {
                say(`"${e.name}" is no longer on the shelf.`);
                await refresh();
                return;
              }
              opts.onOpen(got.entry, got.data);
            }) }, 'Open'),
            h('button', { class: 'mt-shelf-btn', type: 'button', 'data-act': 'rename', 'aria-label': `Rename ${e.name}`, onclick: () => ((editing = { id: e.id, mode: 'rename' }), render()) }, 'Rename'),
            h('button', { class: 'mt-shelf-btn', type: 'button', 'data-act': 'remove', 'aria-label': `Remove ${e.name}`, onclick: () => ((editing = { id: e.id, mode: 'remove' }), later(e.id, 'keep'), render()) }, 'Remove'));

    return h('li', { class: 'mt-shelf-row', 'data-id': e.id },
      h('span', { class: 'mt-shelf-name', title: e.note ?? e.name }, e.name),
      h('span', { class: 'mt-shelf-facts' }, facts.join(' · ')),
      actions);
  }

  function render() {
    if (editing && !entries.some((e) => e.id === editing!.id)) editing = null;
    // A refresh from a shelf change must not drop the focus the user (or an earlier render) put on a row's button.
    const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
    const hadId = had?.closest<HTMLElement>('.mt-shelf-row')?.dataset.id;
    if (!focusNext && hadId && had?.dataset.act) focusNext = { id: hadId, act: had.dataset.act };
    list.replaceChildren(...entries.map(row));
    if (focusNext) {
      const want = focusNext;
      const target = [...list.querySelectorAll<HTMLElement>('.mt-shelf-row')].find((r) => r.dataset.id === want.id)?.querySelector<HTMLElement>(`[data-act="${want.act}"]`);
      focusNext = null;
      target?.focus();
    }
    if (!entries.length) say(opts.filter ? 'No files on the shelf that this tool can open.' : 'The shelf is empty. Files you put on the shelf in any Miditools tool show up here.');
  }

  async function refresh() {
    try {
      const all = await shelfList();
      entries = opts.filter ? all.filter(opts.filter) : all;
      say('');
      render();
    } catch (e) {
      entries = [];
      list.replaceChildren();
      say(errorText(e));
    }
  }

  const off = onShelfChange(() => void refresh());
  void refresh();
  return {
    refresh,
    destroy() {
      off();
      el.classList.remove('mt-shelf');
      el.replaceChildren();
    },
  };
}

export interface PutOnShelfOptions {
  /** Button text; default "Put on shelf". */
  label?: string;
  /**
   * Where the outcome is reported. Given, no status span is added next to the button, so a tool with a fixed bar
   * (where appearing text would shift the layout) reports in its own status line. `error` is true for refusals.
   */
  say?: (text: string, error: boolean) => void;
}

/** A button in `el` that puts the file `make()` returns on the shelf and says so in plain words. */
export function putOnShelfButton(el: HTMLElement, make: () => ShelfPut | null | Promise<ShelfPut | null>, opts: PutOnShelfOptions = {}): HTMLButtonElement {
  const button = h('button', { class: 'mt-shelf-btn', type: 'button' }, opts.label ?? 'Put on shelf');
  const status = opts.say ? null : h('span', { class: 'mt-shelf-status', role: 'status' });
  const say = opts.say ?? ((text: string) => (status!.textContent = text));
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const input = await make();
      if (!input) return;
      const entry = await shelfPut(input);
      say(`"${entry.name}" is on the shelf.`, false);
    } catch (e) {
      say(errorText(e), true);
    } finally {
      button.disabled = false;
    }
  });
  el.append(button, ...(status ? [status] : []));
  return button;
}
