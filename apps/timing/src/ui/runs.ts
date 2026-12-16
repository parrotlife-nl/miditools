/**
 * The run list (per setup and across setups) with picking for compare, and the storage view: space used, deleting
 * old runs, and the export reminder (Core spec §4.7, Timing §10, §11). Deleting asks once more inline, never in a
 * modal.
 */
import { h, select } from '@miditools/ui';
import type { RunSummary } from '../store/index';
import type { Setup } from '@miditools/core';
import type { TestId } from '../types';
import { MAX_COMPARE } from './compare';
import { testInfo, TESTS, VERDICT_WORDS } from './format';

export interface RunEntry {
  summary: RunSummary;
  setup: Setup;
}

export interface StorageInfo {
  /** Bytes of Timing's records. */
  records?: number;
  /** navigator.storage.estimate(), where available: the whole site. */
  usage?: number;
  quota?: number;
}

export interface RunsState {
  entries: RunEntry[];
  scope: 'setup' | 'all';
  test: TestId | 'all';
  currentSetupId: string;
  selected: ReadonlySet<string>;
  /** A run id, or 'old', waiting for the second click. */
  confirming: string | null;
  olderThanDays: number;
  storage: StorageInfo;
  storageOff: boolean;
}

export interface RunsActions {
  setScope(s: 'setup' | 'all'): void;
  setTest(t: TestId | 'all'): void;
  toggle(id: string): void;
  compare(): void;
  open(id: string): void;
  exportRun(id: string): void;
  askDelete(id: string): void;
  confirmDelete(id: string): void;
  cancelDelete(): void;
  setOlderThan(days: number): void;
}

export function bytesText(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function visibleEntries(s: RunsState): RunEntry[] {
  return s.entries
    .filter((e) => (s.scope === 'all' || e.setup.id === s.currentSetupId) && (s.test === 'all' || e.summary.test === s.test))
    .sort((a, b) => b.summary.date.localeCompare(a.summary.date));
}

export function oldEntries(s: RunsState, now = Date.now()): RunEntry[] {
  const limit = now - s.olderThanDays * 86_400_000;
  return s.entries.filter((e) => Date.parse(e.summary.date) < limit);
}

/** Why the picked runs cannot be compared, or null when they can. */
export function compareProblem(picked: readonly RunEntry[]): string | null {
  if (picked.length < 2) return `Pick 2 to ${MAX_COMPARE} runs of the same test to compare them.`;
  if (picked.length > MAX_COMPARE) return `Compare takes at most ${MAX_COMPARE} runs.`;
  if (new Set(picked.map((e) => e.summary.test)).size > 1) return 'Compare runs of one test: these are of different tests.';
  return null;
}

export function runsView(s: RunsState, a: RunsActions): HTMLElement {
  const list = visibleEntries(s);
  const picked = s.entries.filter((e) => s.selected.has(e.summary.id));
  const problem = compareProblem(picked);

  const rows = list.map((e) => {
    const r = e.summary;
    const id = r.id;
    const name = testInfo(r.test).name;
    const when = new Date(r.date).toLocaleString();
    const box = h('input', { type: 'checkbox', id: `pick-${id}`, checked: s.selected.has(id), 'aria-label': `Pick ${name}, ${e.setup.name}, ${when} for compare` });
    box.addEventListener('change', () => a.toggle(id));
    const verdict = r.verdict ? VERDICT_WORDS[r.verdict] : 'done';
    const del =
      s.confirming === id
        ? [
            h('button', { class: 'btn small write', type: 'button', onclick: () => a.confirmDelete(id) }, 'Delete for good'),
            h('button', { class: 'btn small', type: 'button', onclick: () => a.cancelDelete() }, 'Keep'),
          ]
        : [h('button', { class: 'btn small', type: 'button', 'aria-label': `Delete ${name}, ${when}`, onclick: () => a.askDelete(id) }, 'Delete')];
    return h(
      'tr',
      { 'data-run': id },
      h('td', {}, box),
      h('td', {}, name),
      s.scope === 'all' ? h('td', {}, e.setup.name) : null,
      h('td', { class: 'num' }, when),
      h('td', { 'data-verdict': r.verdict ?? '' }, verdict + (r.hiddenDuringRun ? ' (invalid)' : '')),
      h(
        'td',
        { class: 'rowbtns' },
        h('button', { class: 'btn small', type: 'button', onclick: () => a.open(id) }, 'Open'),
        h('button', { class: 'btn small', type: 'button', 'aria-label': `Export ${name}, ${when}`, onclick: () => a.exportRun(id) }, 'Export'),
        ...del,
      ),
    );
  });

  const table = list.length
    ? h(
        'table',
        { class: 'data runs-table' },
        h('caption', { class: 'sr-only' }, 'Runs'),
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Compare')),
            h('th', { scope: 'col' }, 'Test'),
            s.scope === 'all' ? h('th', { scope: 'col' }, 'Setup') : null,
            h('th', { scope: 'col' }, 'Date'),
            h('th', { scope: 'col' }, 'Verdict'),
            h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Actions')),
          ),
        ),
        h('tbody', {}, ...rows),
      )
    : h('p', { class: 'dim' }, s.entries.length ? 'No runs match.' : 'No runs yet. Runs appear here after they finish.');

  const old = oldEntries(s);
  const st = s.storage;
  const storage = h(
    'section',
    { class: 'storage', 'aria-label': 'Storage' },
    h('h3', {}, 'Storage'),
    s.storageOff
      ? h('p', {}, 'Nothing is saved in this browser right now (see the notice above); runs stay until you close the tab.')
      : h(
          'dl',
          { class: 'meta storage-nums' },
          h('div', {}, h('dt', {}, 'Timing’s runs'), h('dd', { class: 'num', id: 'storage-records' }, st.records === undefined ? 'measuring…' : `${bytesText(st.records)} in ${s.entries.length} run${s.entries.length === 1 ? '' : 's'}`)),
          h(
            'div',
            {},
            h('dt', {}, 'This site in total'),
            h('dd', { class: 'num' }, st.usage === undefined ? 'not reported by this browser' : `${bytesText(st.usage)}${st.quota ? ` of ${bytesText(st.quota)} available` : ''}`),
          ),
        ),
    h(
      'div',
      { class: 'startrow' },
      h('label', { for: 'older-than', class: 'dim small' }, 'Delete runs older than'),
      select(
        [['7', '1 week'], ['30', '1 month'], ['90', '3 months'], ['365', '1 year']],
        String(s.olderThanDays),
        (v) => a.setOlderThan(Number(v)),
        { id: 'older-than' },
      ),
      ...(s.confirming === 'old'
        ? [
            h('span', {}, `${old.length} run${old.length === 1 ? '' : 's'} will be deleted for good.`),
            h('button', { class: 'btn write', type: 'button', onclick: () => a.confirmDelete('old') }, 'Delete for good'),
            h('button', { class: 'btn', type: 'button', onclick: () => a.cancelDelete() }, 'Keep'),
          ]
        : [h('button', { id: 'delete-old', class: 'btn', type: 'button', disabled: old.length === 0, onclick: () => a.askDelete('old') }, old.length ? `Delete ${old.length}` : 'None that old')]),
    ),
    h(
      'p',
      { class: 'notice', role: 'note' },
      'Runs live in this browser only. The browser can clear them when space runs low, and clearing site data removes them. Export the runs you want to keep as .mtrun files.',
    ),
  );

  return h(
    'section',
    { class: 'runs', 'aria-label': 'Runs' },
    h('h2', {}, 'Runs'),
    h(
      'div',
      { class: 'filters' },
      h('div', { class: 'field' }, h('label', { for: 'runs-scope' }, 'Show'), select([['setup', 'This setup'], ['all', 'All setups']], s.scope, (v) => a.setScope(v as 'setup' | 'all'), { id: 'runs-scope' })),
      h(
        'div',
        { class: 'field' },
        h('label', { for: 'runs-test' }, 'Test'),
        select([['all', 'All tests'], ...TESTS.map((t): [string, string] => [t.id, t.name])], s.test, (v) => a.setTest(v as TestId | 'all'), { id: 'runs-test' }),
      ),
    ),
    table,
    h(
      'div',
      { class: 'startrow' },
      h('button', { id: 'compare-picked', class: 'btn primary', type: 'button', disabled: !!problem, onclick: () => a.compare() }, picked.length ? `Compare ${picked.length} run${picked.length === 1 ? '' : 's'}` : 'Compare'),
      h('span', { class: 'dim small', 'aria-live': 'polite' }, problem ?? ''),
    ),
    storage,
  );
}
