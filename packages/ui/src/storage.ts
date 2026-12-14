/**
 * Storage view and export reminders (Core spec §4.7). Browser storage can be cleared by the browser or the user, so
 * every tool shows what it keeps here, lets the user delete it, and reminds them to export what only lives here.
 * Confirmations are inline rather than modal dialogs (DESIGN.md: no modal dialogs for everyday actions).
 */
import {
  clearNamespace,
  exportReminder,
  namespaceUsage,
  requestPersistence,
  storageEstimate,
  type StorageNamespace,
} from '@miditools/core';
import { h } from './dom';
import './storage.css';

/**
 * How each namespace is named to the user: the tool, its saved data as the subject of a sentence, and the same data
 * as the object of a button's accessible name ("Delete your Timing runs…").
 */
export const STORAGE_LABELS: Record<StorageNamespace, { tool: string; data: string; object: string }> = {
  score: { tool: 'Score', data: 'Your Score projects', object: 'your Score projects' },
  analyzer: { tool: 'Analyzer', data: 'Your Analyzer sessions', object: 'your Analyzer sessions' },
  practice: { tool: 'Practice', data: 'Your practice history', object: 'your practice history' },
  timing: { tool: 'Timing', data: 'Your Timing runs', object: 'your Timing runs' },
  librarian: { tool: 'Librarian', data: 'Your Librarian patches and banks', object: 'your Librarian patches and banks' },
  toolbox: { tool: 'Toolbox', data: 'Your Toolbox recipes', object: 'your Toolbox recipes' },
  profiles: { tool: 'Profiles', data: 'Your device profiles', object: 'your device profiles' },
  shelf: { tool: 'Shared shelf', data: 'The files on the shared shelf', object: 'the files on the shared shelf' },
  setups: { tool: 'Setups', data: 'Your setups and their measured latencies', object: 'your setups and their measured latencies' },
};

/** 0 bytes, 1 byte, 512 bytes, 1.5 KB, 12 MB, 2.1 GB. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} ${n === 1 ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export interface StorageViewOptions {
  /** Show one tool only; by default every tool that has something saved. */
  ns?: StorageNamespace;
  /** Called after a tool's data was deleted, so the tool can reset what it shows. */
  onDeleted?: (ns: StorageNamespace) => void;
}

export interface StorageView {
  refresh(): Promise<void>;
}

/** Renders the storage view into el (replacing its content) and returns a handle to refresh it after saves. */
export function mountStorageView(el: HTMLElement, opts: StorageViewOptions = {}): StorageView {
  const root = h('section', { class: 'mt-storage', 'aria-label': 'Saved in this browser' });
  el.replaceChildren(root);
  let confirming: StorageNamespace | null = null;

  async function refresh() {
    const [usage, estimate] = await Promise.all([namespaceUsage().catch(() => null), storageEstimate()]);
    root.replaceChildren(h('h2', { class: 'mt-storage-title' }, 'Saved in this browser'));
    if (!usage) {
      root.append(h('p', { class: 'mt-storage-note' }, 'This browser does not allow saving here (a private window, perhaps). Nothing is kept after you close it.'));
      return;
    }
    const rows = usage.filter((u) => (opts.ns ? u.ns === opts.ns : u.records > 0));
    if (!rows.some((u) => u.records > 0)) root.append(h('p', { class: 'mt-storage-note' }, 'Nothing saved yet.'));
    else root.append(h('ul', { class: 'mt-storage-list' }, rows.map((u) => row(u.ns, u.bytes, u.records))));
    // estimate() lags behind IndexedDB writes, so right after a save it can be below what the tools just stored.
    const stored = usage.reduce((sum, u) => sum + u.bytes, 0);
    root.append(browserPart(estimate && { ...estimate, usage: Math.max(estimate.usage, stored) }));
  }

  function row(ns: StorageNamespace, bytes: number, records: number): HTMLElement {
    const label = STORAGE_LABELS[ns];
    const li = h(
      'li',
      { class: 'mt-storage-row', 'data-ns': ns },
      h('span', { class: 'mt-storage-tool' }, label.tool),
      h('span', { class: 'mt-storage-size' }, formatBytes(bytes)),
      records > 0 &&
        confirming !== ns &&
        // Every row has a "Delete…" button; the accessible name says which tool's data it deletes.
        h('button', { type: 'button', class: 'mt-storage-btn', 'aria-label': `Delete ${label.object}…`, onclick: () => ((confirming = ns), void refresh()) }, 'Delete…'),
    );
    if (confirming !== ns || records === 0) return li;
    const yes = h(
      'button',
      {
        type: 'button',
        class: 'mt-storage-btn mt-storage-danger',
        'aria-label': `Delete ${label.object} now`,
        onclick: async () => {
          confirming = null;
          await clearNamespace(ns);
          opts.onDeleted?.(ns);
          await refresh();
        },
      },
      'Delete',
    );
    const no = h('button', { type: 'button', class: 'mt-storage-btn', 'aria-label': `Keep ${label.object}`, onclick: () => ((confirming = null), void refresh()) }, 'Keep');
    li.append(
      h(
        'div',
        { class: 'mt-storage-confirm', role: 'alert' },
        h('p', {}, `${label.data} (${formatBytes(bytes)}) will be deleted from this browser. This can't be undone. Export first if you want to keep a copy.`),
        h('div', { class: 'mt-storage-actions' }, yes, no),
      ),
    );
    queueMicrotask(() => no.focus());
    return li;
  }

  function browserPart(e: Awaited<ReturnType<typeof storageEstimate>>): HTMLElement {
    const part = h('div', { class: 'mt-storage-browser' });
    if (!e) {
      part.append(h('p', { class: 'mt-storage-note' }, "The browser doesn't say how much space is left."));
      return part;
    }
    part.append(
      h('p', {}, 'All Miditools together use ', h('span', { class: 'mt-storage-num' }, formatBytes(e.usage)), ' of the ', h('span', { class: 'mt-storage-num' }, formatBytes(e.quota)), ' this browser allows.'),
    );
    if (e.persisted) {
      part.append(h('p', { class: 'mt-storage-note' }, 'The browser keeps this data until you clear it yourself.'));
    } else {
      const keep = h(
        'button',
        {
          type: 'button',
          class: 'mt-storage-btn',
          onclick: async () => {
            keep.disabled = true;
            const granted = await requestPersistence();
            if (granted) await refresh();
            else {
              keep.replaceWith(h('p', { class: 'mt-storage-note' }, 'The browser said no. Export what you want to keep.'));
            }
          },
        },
        'Keep my data',
      );
      part.append(h('p', { class: 'mt-storage-note' }, 'The browser may clear this data when space runs low.'), keep);
    }
    return part;
  }

  void refresh();
  return { refresh };
}

export interface ExportReminderBanner {
  /** Checks again and shows or hides the banner; resolves to whether it is shown. */
  refresh(): Promise<boolean>;
}

/**
 * Shows a reminder in el when the tool's data is due for export (see exportReminder in core), and hides it otherwise.
 * The Export button calls onExport; the tool's export path calls noteExport(ns) itself (it also runs from the tool's
 * own menu), and the banner checks again afterwards. "Not now" hides it until the page is loaded again.
 */
export function exportReminderBanner(
  el: HTMLElement,
  ns: StorageNamespace,
  onExport: () => unknown,
  opts: { after?: number } = {},
): ExportReminderBanner {
  let dismissed = false;
  async function refresh(): Promise<boolean> {
    const r = dismissed ? null : await exportReminder(ns, opts).catch(() => null);
    if (!r?.due) {
      el.replaceChildren();
      return false;
    }
    el.replaceChildren(
      h(
        'div',
        { class: 'mt-reminder', role: 'status' },
        h('p', {}, `${STORAGE_LABELS[ns].data} are only in this browser. Export them so clearing browser data can't lose them.`),
        h(
          'div',
          { class: 'mt-storage-actions' },
          h('button', { type: 'button', class: 'mt-storage-btn', onclick: async () => (await onExport(), void refresh()) }, 'Export'),
          h('button', { type: 'button', class: 'mt-storage-btn', onclick: () => ((dismissed = true), void refresh()) }, 'Not now'),
        ),
      ),
    );
    return true;
  }
  void refresh();
  return { refresh };
}
