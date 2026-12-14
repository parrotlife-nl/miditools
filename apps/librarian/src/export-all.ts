/**
 * Export all: every backup, in as few downloads as core's 4 GiB limit allows (planBundle), with progress while the
 * .mtlib files are read for a ZIP and any failure said where the export was started. Planned from the sizes
 * before anything is read, so a library too big for one ZIP is split, never refused after a minute of hashing.
 */
import { formatBytes, h } from '@miditools/ui';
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

/**
 * Runs Export all, saying in `note` what it does and what went wrong. Never rejects: the caller is a plain button.
 * A download must start inside a click, or a browser may ask about or block it unseen (from the second one on), and
 * reading a ZIP part can take a minute. So a part that is a single .mtlib downloads on one click, at once; a ZIP part
 * takes two: "Prepare" reads and zips it with progress, then "Download" saves it inside its own click, nothing
 * awaited first. One single-file part needs no button at all: it saves at once, inside the Export click. A part counts
 * as downloaded on its download click; the export is noted (`exported`) once every part's download was started.
 * A prepared part is kept until it is downloaded: a Blob laid out around the stored files (slices of what is in
 * storage, not copies), so holding it costs only its ZIP headers and manifests.
 */
export async function exportAllInto(note: HTMLElement, deps: ExportAllDeps): Promise<void> {
  const now = deps.now ?? (() => performance.now());
  note.replaceChildren();
  const failed = (e: unknown, title: string) => state(title, [e instanceof Error ? e.message : String(e)]);
  let parts: BundlePart[];
  try {
    const all = await deps.backups();
    if (!all.length) return;
    parts = await planBundle(all, deps.maxBytes);
    if (parts.length === 1 && parts[0]!.alone) {
      deps.save(parts[0]!.files[0]!.data, parts[0]!.name);
      await deps.exported();
      return;
    }
  } catch (e) {
    note.replaceChildren(failed(e, 'The backups could not be exported'));
    return;
  }
  const n = parts.length;
  const partName = (i: number) => (n === 1 ? 'the export' : `part ${i + 1} of ${n}`);
  const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
  const status = h('p', { class: 'dim', role: 'status' }, n === 1 ? 'Prepare the export, then download it.' : `The backups are too big for one download: download each of the ${n} parts.`);
  const progress = h('div', {});
  const problem = h('div', {});
  const started = new Set<number>();
  /** Prepared ZIP parts, until they are downloaded. */
  const ready = new Map<number, Blob>();
  let preparing = false;
  let noted = false;
  const downloaded = () => (started.size ? ` ${started.size} of ${n} parts downloaded.` : '');
  const label = (i: number) => {
    const again = started.has(i) ? ' again' : '';
    return parts[i]!.alone || ready.has(i) ? `Download ${partName(i)}${again}` : `Prepare ${partName(i)}${again}`;
  };
  const buttons = parts.map((_p, i) => h('button', { class: 'btn', type: 'button', onclick: () => click(i) }, ''));
  const refresh = () =>
    buttons.forEach((b, i) => {
      b.textContent = label(i);
      b.disabled = preparing;
    });
  /** Synchronous up to the save, so the download starts inside the click. */
  function click(i: number): void {
    if (preparing) return;
    const part = parts[i]!;
    const blob = part.alone ? part.files[0]!.data : ready.get(i);
    if (!blob) return void prepare(i);
    problem.replaceChildren();
    try {
      deps.save(blob, part.name);
    } catch (e) {
      problem.replaceChildren(failed(e, `${cap(partName(i))} could not be downloaded`));
      return;
    }
    ready.delete(i);
    started.add(i);
    refresh();
    if (started.size < n) {
      status.textContent = `${started.size} of ${n} parts downloaded.`;
      return;
    }
    status.textContent = n === 1 ? 'The export was downloaded.' : `All ${n} parts downloaded.`;
    if (noted) return;
    noted = true;
    deps.exported().catch((e: unknown) => {
      noted = false;
      problem.replaceChildren(failed(e, 'The export could not be noted'));
    });
  }
  async function prepare(i: number): Promise<void> {
    preparing = true;
    refresh();
    problem.replaceChildren();
    const part = parts[i]!;
    const total = part.files.reduce((m, f) => m + f.data.size, 0);
    let done = 0;
    let last = -Infinity;
    const line = h('p', { class: 'dim' }, '');
    const bar = h('progress', { max: Math.max(1, total), value: 0, 'aria-label': 'Export prepared so far' });
    const show = () => {
      line.textContent = `Preparing ${partName(i)}: ${formatBytes(done)} of ${formatBytes(total)}`;
      bar.value = done;
    };
    show();
    progress.replaceChildren(line, bar);
    try {
      ready.set(
        i,
        await bundlePartBlob(part, (k) => {
          done += k;
          if (now() - last < EXPORT_PROGRESS_MS) return;
          last = now();
          show();
        }),
      );
      status.textContent = `${cap(partName(i))} is ready: download it.${downloaded()}`;
    } catch (e) {
      problem.replaceChildren(failed(e, `${cap(partName(i))} could not be prepared`));
    } finally {
      progress.replaceChildren();
      preparing = false;
      refresh();
      // The Prepare button was disabled while its part was read, and a browser drops focus from a disabled button:
      // the next step is this part's Download button, or after a failure its Prepare button again, beside the error.
      // Focus elsewhere on the page is left where it is.
      const at = document.activeElement;
      if (!at || at === document.body || note.contains(at)) buttons[i]!.focus();
    }
  }
  refresh();
  note.replaceChildren(status, h('div', { class: 'actions' }, ...buttons), progress, problem);
}
