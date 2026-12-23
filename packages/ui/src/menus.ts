/**
 * The tool bar's group 7 popovers (ui-conventions §3.5, §8.0 #6; DESIGN.md, Popover): `Open…`, `Export` and `⚙`, all
 * on the exported `popover` helper, so they share the one-open slot with the MIDI popover and the shortcut overlay.
 */
import { shelfList, shelfOpen, shelfPut, type ShelfPut } from '@miditools/core';
import { h } from './dom';
import { openFiles, openThrough, opensFile, type OpenFiles } from './drop';
import { popover, type Popover, type PopoverTestHook } from './popover';
import { mountShelf, type ShelfView } from './shelf';
import { TOOLS, type ToolId } from './shell';
import './menus.css';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One item as tests read it. */
export interface MenuItemReading {
  label: string;
  disabled: boolean;
  /** Why it is disabled (its title), or a control's reason line; null when there is none. */
  why: string | null;
  /** The dim line under it (Timing's CSV columns), or null. */
  note: string | null;
}

export interface MenuTestHook extends PopoverTestHook {
  /** The items as they show now (or would show if opened), in order. */
  items(): MenuItemReading[];
  /** Presses an item by its label, as a user would: the popover closes first. Throws when it is missing or disabled. */
  pick(label: string): Promise<void>;
}

/** A button item in a popover: shared by Open… extras and the like. */
export interface MenuAction {
  label: string;
  run(): void | Promise<void>;
  /** Why it can't be used now; shown as its title (§3.5). Leave out or null when it works. */
  why?: string | null;
}

function findItem<T extends { label: string }>(items: readonly T[], label: string): T {
  const it = items.find((i) => i.label === label);
  if (!it) throw new Error(`No item "${label}"; there are: ${items.map((i) => i.label).join(', ')}`);
  return it;
}

let menuIds = 0;

// ---------------------------------------------------------------------------------------------------- Open…

export interface OpenMenuOptions extends OpenFiles {
  /** Label of the file-picker item; default `From this computer…`. Timing: `Open a run (.mtrun)…`. */
  fromComputer?: string;
  /** Open every file picked that the tool reads (Toolbox's batch), not just the first; the file dialog takes several. */
  multiple?: boolean;
  /** The shelf section, filtered to `types`; default true. Leave it out for tools whose files never go on the shelf. */
  shelf?: boolean;
  /** `Reopen last take` / `Reopen last file`, when there is one (asked on every opening). */
  reopen?: () => { what: 'take' | 'file'; run(): void | Promise<void> } | null;
  /** Tool extras after the built-in items (Practice: `Exercise packs…`), asked on every opening. */
  extras?: () => readonly MenuAction[];
}

export interface OpenMenuTestHook extends MenuTestHook {
  /** As if these files were picked in the file dialog. */
  choose(files: readonly File[]): Promise<void>;
  /** Names of the shelf files this tool opens, in the shelf's order. */
  shelf(): Promise<string[]>;
  /** Opens a shelf file by name, as its Open button does. */
  pickShelf(name: string): Promise<void>;
  /**
   * Puts a file on the shelf, as another tool's "Put on the shelf" would, so a tool's e2e can test From the shelf without
   * writing Core's storage itself. An open menu shows it at once.
   */
  seedShelf(file: ShelfPut): Promise<void>;
}

export interface OpenMenu {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  /** Opens it: what the tool's §5.1 `open` key (Ctrl/Cmd+O, registered with registerKeys) runs. */
  open(): void;
  /**
   * Closes it if open, without moving focus: for a page change (a hash route, Alt+←) that hides a menu the tool keeps
   * for the page's lifetime, so its Escape and the one-open slot don't stay with an invisible menu.
   */
  close(): void;
  /**
   * Opens the file dialog straight away, with the menu closed (a start card's `Open a MIDI file…`): the same input as
   * `From this computer…`, so the files go the same way, `multiple` included.
   */
  pick(): void;
  /** Rebuilds the items while open (a take was kept, so Reopen now shows). */
  refresh(): void;
  readonly test: OpenMenuTestHook;
  /** Removes the button, the shelf listener and every other listener. */
  dispose(): void;
}

/**
 * `Open…` (§3.5), its rows in §3.5's order: `From this computer…`, `From the shelf` with the shelf list filtered to
 * what the tool opens, `Reopen last <take|file>` when there is one, then the tool's extras. Ctrl/Cmd+O is the tool's:
 * it registers §5.1's `open` key with `run: () => menu.open()` and links it to `menu.button`, which gives the button
 * its title and aria-keyshortcuts. Every file goes through `onOpen`; one the tool can't read gets §3.5's refusal in
 * the status bar.
 */
export function openMenu(slot: HTMLElement, opts: OpenMenuOptions): OpenMenu {
  const pickLabel = opts.fromComputer ?? 'From this computer…';
  const input = h('input', { type: 'file', class: 'mt-menu-file', accept: opts.types.join(','), 'aria-label': pickLabel, tabindex: -1, multiple: opts.multiple });
  input.hidden = true;
  // §3.5's order: the file dialog, the shelf, then Reopen last and the tool's extras.
  const actions = h('div', { class: 'mt-menu-group' });
  const more = h('div', { class: 'mt-menu-group' });
  const shelfBody = h('div', { class: 'mt-menu-shelf' });
  const shelfHeading = h('h2', { class: 'mt-menu-heading', id: `mt-menu-${++menuIds}-shelf` }, 'From the shelf');
  const shelfSection = opts.shelf === false ? null : h('section', { class: 'mt-menu-section', 'aria-labelledby': shelfHeading.id }, shelfHeading, shelfBody);
  let shelfView: ShelfView | null = null;

  const pop: Popover = popover(slot, {
    kind: 'dialog',
    label: 'Open…',
    panelLabel: 'Open',
    onOpen: () => {
      render();
      // The shelf reads IndexedDB: only once someone looks.
      if (shelfSection && !shelfView) shelfView = mountShelf(shelfBody, { filter: (e) => opensFile(e.name, opts.types), onOpen: (entry, data) => {
        pop.close(true);
        void openThrough(opts, new File([data as BlobPart], entry.name), { from: 'shelf', entry });
      } });
    },
  });
  pop.panel.append(actions, ...(shelfSection ? [shelfSection] : []), more, input);

  function current(): MenuAction[] {
    const list: MenuAction[] = [{ label: pickLabel, run: () => input.click() }];
    const again = opts.reopen?.();
    if (again) list.push({ label: `Reopen last ${again.what}`, run: again.run });
    list.push(...(opts.extras?.() ?? []));
    return list;
  }

  async function press(a: MenuAction) {
    pop.close(true);
    try {
      await a.run();
    } catch (e) {
      opts.say(errorText(e), true);
    }
  }

  function render() {
    const inGroups = (n: Node | null) => actions.contains(n) || more.contains(n);
    const focused = inGroups(document.activeElement) ? (document.activeElement as HTMLElement).textContent : null;
    const button = (a: MenuAction) => {
      const b = h('button', { class: 'mt-menu-item', type: 'button', title: a.why ?? undefined, 'aria-disabled': a.why ? 'true' : undefined }, a.label);
      b.addEventListener('click', () => {
        if (!a.why) void press(a);
      });
      return b;
    };
    const [pick, ...rest] = current();
    actions.replaceChildren(button(pick!));
    more.replaceChildren(...rest.map(button));
    more.hidden = !rest.length;
    if (focused) (([...actions.children, ...more.children].find((b) => b.textContent === focused) as HTMLElement | undefined) ?? pop.panel).focus();
  }

  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    void openFiles(opts, files, 'computer', opts.multiple);
  });

  return {
    el: pop.el,
    button: pop.button,
    close: () => {
      if (pop.isOpen()) pop.close(false);
    },
    open: pop.open,
    pick: () => {
      // Like every row of the menu, the picker runs with the popover closed.
      if (pop.isOpen()) pop.close(true);
      input.click();
    },
    refresh: () => {
      if (pop.isOpen()) render();
    },
    test: {
      ...pop.test,
      items: () => current().map((a) => ({ label: a.label, disabled: !!a.why, why: a.why ?? null, note: null })),
      async pick(label) {
        const a = findItem(current(), label);
        if (a.why) throw new Error(`"${label}" is disabled: ${a.why}`);
        await press(a);
      },
      choose: (files) => openFiles(opts, files, 'computer', opts.multiple),
      async shelf() {
        return (await shelfList()).filter((e) => opensFile(e.name, opts.types)).map((e) => e.name);
      },
      async pickShelf(name) {
        const entry = (await shelfList()).find((e) => e.name === name && opensFile(e.name, opts.types));
        if (!entry) throw new Error(`No shelf file "${name}" that this tool opens`);
        const got = await shelfOpen(entry.id);
        if (!got) throw new Error(`"${name}" is no longer on the shelf`);
        pop.close(true);
        await openThrough(opts, new File([got.data as BlobPart], got.entry.name), { from: 'shelf', entry: got.entry });
      },
      async seedShelf(file) {
        await shelfPut(file);
        if (pop.isOpen()) render();
      },
    },
    dispose() {
      shelfView?.destroy();
      pop.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------------------- Export

/** An Export item: a file the tool saves (`run`), or a `Put <what> on shelf` item (`put`), which comes last. */
export type ExportItem = {
  /** `Score as PDF…`, `Take as MIDI file`, `Run (.mtrun)`, `Put take on shelf` (§3.5). */
  label: string;
  /** Why it can't be used now, shown as its title: `Nothing recorded yet: record, or open a file.` */
  why?: string | null;
  /** A dim line after the menu, read as the item's description (Timing's CSV columns). */
  note?: string;
  /** For the tool's own tests (`export-mtrun`). */
  id?: string;
} & ({ run(): void | Promise<void>; put?: never } | { put(): ShelfPut | null | Promise<ShelfPut | null>; run?: never });

export interface ExportMenuOptions {
  /** Asked on every opening, so labels and reasons follow the tool's state. */
  items: () => readonly ExportItem[];
  /** The status bar line (the shell's `say`): shelf results and failures go there. */
  say(text: string, error?: boolean): void;
  title?: string;
}

export interface ExportMenu {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  /** Rebuilds the items while open. */
  refresh(): void;
  /**
   * Closes it if open, without moving focus: for a page change (a hash route, Alt+←) that hides a menu the tool keeps
   * for the page's lifetime, so its Escape and the one-open slot don't stay with an invisible menu.
   */
  close(): void;
  readonly test: MenuTestHook;
  dispose(): void;
}

/** Files first in the tool's order, then the shelf items after a separator (§3.5). */
const ordered = (items: readonly ExportItem[]) => [...items.filter((i) => !i.put), ...items.filter((i) => i.put)];

/**
 * `Export` (§3.5): a menu button (`aria-haspopup="menu"`) whose items are menu items: ↑/↓, Home and End move, Enter
 * or Space picks. A disabled item stays reachable and says why in its title. Picking closes the menu with focus back
 * on `Export`, then runs the item; a `put` item puts the file on the shelf and says so in the status bar.
 */
export function exportMenu(slot: HTMLElement, opts: ExportMenuOptions): ExportMenu {
  const uid = `mt-menu-${++menuIds}`;
  const pop: Popover = popover(slot, { kind: 'menu', label: 'Export', title: opts.title, panelLabel: 'Export', onOpen: () => render() });

  async function press(item: ExportItem) {
    pop.close(true);
    try {
      if (item.run) await item.run();
      else {
        const input = await item.put!();
        if (!input) return;
        const entry = await shelfPut(input);
        opts.say(`“${entry.name}” is on the shelf.`);
      }
    } catch (e) {
      opts.say(errorText(e), true);
    }
  }

  function render() {
    const focused = pop.panel.contains(document.activeElement) ? (document.activeElement as HTMLElement).textContent : null;
    const items = ordered(opts.items());
    const rows: HTMLElement[] = [];
    const notes: HTMLElement[] = [];
    items.forEach((item, i) => {
      if (i > 0 && item.put && !items[i - 1]!.put) rows.push(h('div', { class: 'mt-menu-sep', role: 'separator' }));
      const noteId = item.note ? `${uid}-note-${i}` : undefined;
      const b = h(
        'button',
        {
          class: 'mt-menu-item', type: 'button', role: 'menuitem', tabindex: -1, id: item.id,
          title: item.why ?? undefined, 'aria-disabled': item.why ? 'true' : undefined, 'aria-describedby': noteId,
        },
        item.label,
      );
      b.addEventListener('click', () => {
        if (!item.why) void press(item);
      });
      rows.push(b);
      // A menu holds menu items only: the note is a line after the menu, read as its item's description.
      if (item.note) notes.push(h('p', { class: 'mt-menu-note', id: noteId }, item.note));
    });
    pop.menu!.replaceChildren(...rows);
    pop.panel.replaceChildren(pop.menu!, ...notes);
    const again = focused ? [...pop.panel.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => b.textContent === focused) : null;
    if (focused) (again ?? pop.panel).focus();
  }

  return {
    el: pop.el,
    button: pop.button,
    close: () => {
      if (pop.isOpen()) pop.close(false);
    },
    refresh: () => {
      if (pop.isOpen()) render();
    },
    test: {
      ...pop.test,
      items: () => ordered(opts.items()).map((i) => ({ label: i.label, disabled: !!i.why, why: i.why ?? null, note: i.note ?? null })),
      async pick(label) {
        const item = findItem(ordered(opts.items()), label);
        if (item.why) throw new Error(`"${label}" is disabled: ${item.why}`);
        await press(item);
      },
    },
    dispose: () => pop.dispose(),
  };
}

// ---------------------------------------------------------------------------------------------------- ⚙ settings

/**
 * One row of the ⚙ popover:
 * - `control`: a select, checkbox or field the tool owns and wires; the row adds its label and, when given, a reason
 *   line under it (`aria-describedby`). Changes apply at once: there is no Apply.
 * - `action`: a button that closes the popover first, then runs (Score's `New` asks `confirm()`).
 * - `block`: anything else the tool shows as it is (Analyzer's stored-data view).
 * Leave an item out of the list to hide it.
 */
export type SettingsItem =
  | { kind: 'control'; label: string; control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; why?: string | null }
  | { kind: 'action'; label: string; run(): void | Promise<void>; title?: string; disabled?: boolean }
  | { kind: 'block'; el: HTMLElement };

export interface SettingsPopoverOptions {
  /** Names the popover `<Tool> settings`. */
  tool: ToolId;
  /** Asked on every opening and every refresh, so items follow the tool's state. */
  items: () => readonly SettingsItem[];
  /** Where an action's failure goes (the shell's `say`). */
  say(text: string, error?: boolean): void;
}

export interface SettingsPopover {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  /** Rebuilds the rows while open; focus stays on the control or action that had it. */
  refresh(): void;
  /**
   * Closes it if open, without moving focus: for a page change (a hash route, Alt+←) that hides a menu the tool keeps
   * for the page's lifetime, so its Escape and the one-open slot don't stay with an invisible menu.
   */
  close(): void;
  readonly test: MenuTestHook;
  dispose(): void;
}

/** The `⚙` button (name `Settings`) and its popover holding a tool's settings and actions (§8.0 #6). */
export function settingsPopover(slot: HTMLElement, opts: SettingsPopoverOptions): SettingsPopover {
  const tool = TOOLS.find((t) => t.id === opts.tool);
  if (!tool) throw new Error(`Unknown tool: ${opts.tool}`);
  const uid = `mt-menu-${++menuIds}`;
  const pop: Popover = popover(slot, { kind: 'dialog', label: '⚙', name: 'Settings', title: 'Settings', panelLabel: `${tool.name} settings`, onOpen: () => render() });

  // Rows are kept per control and per action label, so a refresh moves nothing that hasn't changed: an open select
  // stays open and focus stays put.
  const controlRows = new Map<HTMLElement, { row: HTMLElement; label: HTMLElement; why: HTMLElement }>();
  const actionButtons = new Map<string, { button: HTMLButtonElement; item: Extract<SettingsItem, { kind: 'action' }> }>();
  let ids = 0;

  async function press(item: Extract<SettingsItem, { kind: 'action' }>) {
    pop.close(true);
    try {
      await item.run();
    } catch (e) {
      opts.say(errorText(e), true);
    }
  }

  function controlRow(item: Extract<SettingsItem, { kind: 'control' }>): HTMLElement {
    const c = item.control;
    if (!c.id) c.id = `${uid}-c${++ids}`;
    let r = controlRows.get(c);
    if (!r) {
      const label = h('label', { class: 'mt-menu-label', for: c.id });
      const why = h('p', { class: 'mt-menu-why', id: `${c.id}-why` });
      const check = c instanceof HTMLInputElement && (c.type === 'checkbox' || c.type === 'radio');
      const row = check
        ? h('div', { class: 'mt-menu-field' }, h('div', { class: 'mt-menu-check' }, c, label), why)
        : h('div', { class: 'mt-menu-field' }, label, c, why);
      r = { row, label, why };
      controlRows.set(c, r);
    }
    r.label.textContent = item.label;
    r.why.textContent = item.why ?? '';
    r.why.hidden = !item.why;
    if (item.why) c.setAttribute('aria-describedby', r.why.id);
    else c.removeAttribute('aria-describedby');
    return r.row;
  }

  function actionRow(item: Extract<SettingsItem, { kind: 'action' }>): HTMLElement {
    let a = actionButtons.get(item.label);
    if (!a) {
      const button = h('button', { class: 'btn mt-menu-action', type: 'button' }, item.label);
      const entry = { button, item };
      button.addEventListener('click', () => void press(entry.item));
      a = entry;
      actionButtons.set(item.label, a);
    }
    a.item = item;
    a.button.disabled = !!item.disabled;
    if (item.title) a.button.title = item.title;
    else a.button.removeAttribute('title');
    return a.button;
  }

  function render() {
    const had = pop.panel.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const rows = opts.items().map((i) => (i.kind === 'control' ? controlRow(i) : i.kind === 'action' ? actionRow(i) : i.el));
    // Only rows that are new or out of place move: moving the focused one would drop its focus.
    rows.forEach((r, i) => {
      const at = pop.panel.children[i];
      if (at !== r) pop.panel.insertBefore(r, at ?? null);
    });
    while (pop.panel.children.length > rows.length) pop.panel.lastElementChild!.remove();
    // A control that went away (or was disabled) takes the focus with it: the panel keeps it instead.
    if (had && (!had.isConnected || (had as HTMLButtonElement).disabled)) pop.panel.focus();
    else if (had && document.activeElement !== had) had.focus();
  }

  const reading = (i: SettingsItem): MenuItemReading | null =>
    i.kind === 'control'
      ? { label: i.label, disabled: i.control.disabled, why: i.why ?? null, note: null }
      : i.kind === 'action'
        ? { label: i.label, disabled: !!i.disabled, why: null, note: null }
        : null;

  return {
    el: pop.el,
    button: pop.button,
    close: () => {
      if (pop.isOpen()) pop.close(false);
    },
    refresh: () => {
      if (pop.isOpen()) render();
    },
    test: {
      ...pop.test,
      items: () => opts.items().map(reading).filter((r): r is MenuItemReading => r !== null),
      async pick(label) {
        const item = opts.items().find((i) => i.kind === 'action' && i.label === label) as Extract<SettingsItem, { kind: 'action' }> | undefined;
        if (!item) throw new Error(`No action "${label}" in ${tool.name} settings`);
        if (item.disabled) throw new Error(`"${label}" is disabled`);
        await press(item);
      },
    },
    dispose: () => pop.dispose(),
  };
}
