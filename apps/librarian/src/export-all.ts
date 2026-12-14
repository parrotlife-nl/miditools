/**
 * Export all: every backup, in as few downloads as core's 4 GiB limit allows (planBundle), with progress while the
 * .mtlib files are hashed for a ZIP and any failure said where the export was started. Planned from the sizes
 * before anything is read, so a library too big for one ZIP is split, never refused after a minute of hashing.
 */
import { h } from '@miditools/ui';
import { state } from './common';
import { bundlePartBlob, planBundle, type Backup, type BundlePart } from './mtlib';

/** Least time between two progress lines, ms. */
export const EXPORT_PROGRESS_MS = 250;

export interface ExportAllDeps {
  backups(): Promise<Backup[]>;
  save(blob: Blob, name: string): void;
  /** Once every part's download was started: notes the export (the reminder goes). */
  exported(): Promise<void>;
  now?: () => number;
  /** Below MTLIB_MAX_BYTES only in tests, to split small libraries. */
  maxBytes?: number;
}

const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/**
 * Runs Export all, saying in `note` what it does and what went wrong. Never rejects: the caller is a plain button.
 * One part downloads at once. Several each get their own button, and a part is prepared (hashed and zipped, with
 * progress) only when its button is clicked: every download then comes from a click, which browsers let through,
 * where a page's later downloads may be asked about or blocked unseen. The export is noted (`exported`) only once
 * every part's download was started.
 */
export async function exportAllInto(note: HTMLElement, deps: ExportAllDeps): Promise<void> {
  const now = deps.now ?? (() => performance.now());
  note.replaceChildren();
  const failed = (e: unknown, title: string) => state(title, [e instanceof Error ? e.message : String(e)]);
  /** The part's download, with a progress line and bar in `where` while its .mtlib files are hashed. */
  const prepare = async (part: BundlePart, label: string, where: HTMLElement): Promise<Blob> => {
    if (part.alone) return bundlePartBlob(part);
    const total = part.files.reduce((n, f) => n + f.data.size, 0);
    let done = 0;
    let last = -Infinity;
    const line = h('p', { class: 'dim' }, '');
    const bar = h('progress', { max: Math.max(1, total), value: 0, 'aria-label': 'Export prepared so far' });
    const show = () => {
      line.textContent = `${label}: ${mb(done)} of ${mb(total)} MB`;
      bar.value = done;
    };
    show();
    where.replaceChildren(line, bar);
    try {
      return await bundlePartBlob(part, (n) => {
        done += n;
        if (now() - last < EXPORT_PROGRESS_MS) return;
        last = now();
        show();
      });
    } finally {
      where.replaceChildren();
    }
  };
  let parts: BundlePart[];
  try {
    const all = await deps.backups();
    if (!all.length) return;
    parts = await planBundle(all, deps.maxBytes);
    if (parts.length === 1) {
      const blob = await prepare(parts[0]!, 'Preparing the export', note);
      deps.save(blob, parts[0]!.name);
      await deps.exported();
      return;
    }
  } catch (e) {
    note.replaceChildren(failed(e, 'The backups could not be exported'));
    return;
  }
  const n = parts.length;
  const status = h('p', { class: 'dim', role: 'status' }, `The backups are too big for one download: download each of the ${n} parts.`);
  const progress = h('div', {});
  const problem = h('div', {});
  const started = new Set<number>();
  let busy = false;
  let noted = false;
  const buttons = parts.map((_p, i) =>
    h('button', { class: 'btn', type: 'button', onclick: () => void run(i) }, `Download part ${i + 1} of ${n}`),
  );
  async function run(i: number): Promise<void> {
    if (busy) return;
    busy = true;
    for (const b of buttons) b.disabled = true;
    problem.replaceChildren();
    try {
      deps.save(await prepare(parts[i]!, `Preparing part ${i + 1} of ${n}`, progress), parts[i]!.name);
      started.add(i);
      buttons[i]!.textContent = `Download part ${i + 1} of ${n} again`;
      if (started.size < n) status.textContent = `${started.size} of ${n} parts downloaded.`;
      else {
        if (!noted) await deps.exported();
        noted = true;
        status.textContent = `All ${n} parts downloaded.`;
      }
    } catch (e) {
      problem.replaceChildren(failed(e, `Part ${i + 1} of ${n} could not be exported`));
    } finally {
      busy = false;
      for (const b of buttons) b.disabled = false;
    }
  }
  note.replaceChildren(status, h('div', { class: 'actions' }, ...buttons), progress, problem);
}
