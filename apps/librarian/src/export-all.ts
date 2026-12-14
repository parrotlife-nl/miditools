/**
 * Export all: every backup, in as few downloads as core's 4 GiB limit allows (planBundle), with progress while the
 * .mtlib files are hashed for the ZIP and any failure said where the export was started. Planned from the sizes
 * before anything is read, so a library too big for one ZIP is split, never refused after a minute of hashing.
 */
import { h } from '@miditools/ui';
import { state } from './common';
import { bundlePartBlob, planBundle, type Backup } from './mtlib';

/** Least time between two progress lines, ms. */
export const EXPORT_PROGRESS_MS = 250;

export interface ExportAllDeps {
  backups(): Promise<Backup[]>;
  save(blob: Blob, name: string): void;
  /** After every part was handed to the browser: notes the export (the reminder goes). */
  exported(): Promise<void>;
  now?: () => number;
  /** Below MTLIB_MAX_BYTES only in tests, to split small libraries. */
  maxBytes?: number;
}

const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/** Runs Export all, saying in `note` what it does and what went wrong. Never rejects: the caller is a plain button. */
export async function exportAllInto(note: HTMLElement, deps: ExportAllDeps): Promise<void> {
  const now = deps.now ?? (() => performance.now());
  note.replaceChildren();
  try {
    const all = await deps.backups();
    if (!all.length) return;
    const parts = await planBundle(all, deps.maxBytes);
    const total = parts.filter((p) => !p.alone).reduce((n, p) => n + p.files.reduce((m, f) => m + f.data.size, 0), 0);
    let done = 0;
    let last = -Infinity;
    const line = h('p', { class: 'dim' }, '');
    const bar = h('progress', { max: Math.max(1, total), value: 0, 'aria-label': 'Export prepared so far' });
    const show = () => {
      line.textContent = `Preparing the export: ${mb(done)} of ${mb(total)} MB`;
      bar.value = done;
    };
    show();
    note.replaceChildren(line, bar);
    for (const p of parts) {
      const blob = await bundlePartBlob(p, (n) => {
        done += n;
        if (now() - last < EXPORT_PROGRESS_MS) return;
        last = now();
        show();
      });
      deps.save(blob, p.name);
    }
    await deps.exported();
    note.replaceChildren(...(parts.length > 1 ? [h('p', { class: 'dim', role: 'status' }, `Exported in ${parts.length} downloads: ${parts.map((p) => p.name).join(', ')}.`)] : []));
  } catch (e) {
    note.replaceChildren(state('The backups could not be exported', [e instanceof Error ? e.message : String(e)]));
  }
}
