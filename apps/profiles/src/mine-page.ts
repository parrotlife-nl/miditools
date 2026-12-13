/**
 * The My devices screen (Profiles proposal §7): the user's own devices with rename and delete, records another version
 * saved (refused, with a notice), a storage note with the export reminder, and starting a new device from a device in
 * the index, General MIDI, a similar device's extension, or MIDI Guide CSV files.
 */
import { GENERAL_MIDI_ID, zipFiles } from '@miditools/core';
import type { DeviceProfile, NamedFile, ProfileIndex } from '@miditools/core';
import { h } from '@miditools/ui';
import { contributionFiles } from './contribute';
import { fromBuiltIn, fromCsvFiles, fromGeneralMidi, fromSimilar, resolveMyDevice, type CsvFile, type ImportProblem, type MyDevice, type MyDeviceList, type StartOptions } from './mine';
import { deviceName } from './model';
import { mineEditHref, mineHref } from './route';

export type StartKind = 'copy' | 'gm' | 'similar' | 'csv';

export const START_LABEL: Record<StartKind, string> = {
  copy: 'A device in the list (change it)',
  gm: 'General MIDI',
  similar: 'A similar device (copy its extension)',
  csv: 'A MIDI Guide CSV file',
};

export interface MinePageDeps {
  /** The device list; null while it loads or when it failed (the two list-based starts are then unavailable). */
  index: ProfileIndex | null;
  indexError: string | null;
  profile(id: string): Promise<DeviceProfile>;
  /** Stores a new or changed device. */
  save(d: MyDevice): Promise<MyDevice>;
  remove(key: string): Promise<void>;
  rename(key: string, label: string): Promise<MyDevice>;
  /** After an export of every device: the reminder's bookkeeping. */
  exported(): void;
  saveFile(data: Blob, name: string, type: string): void;
  go(href: string): void;
  /** Called after a change, to draw the list again. */
  refresh(): void;
  newStart(): StartOptions;
  /** Where the storage reminder banner and the storage view go. */
  reminder: HTMLElement;
}

/** Local date and time, as "2026-12-13 16:38". */
const when = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** Every device's contribution files in one ZIP, each device under its maker's folder (as in profiles/). */
export async function allDevicesZip(devices: readonly MyDevice[], now: Date): Promise<{ blob: Blob; skipped: string[] }> {
  const files: NamedFile[] = [];
  const skipped: string[] = [];
  for (const d of devices) {
    try {
      files.push(...contributionFiles(resolveMyDevice(d), d.extension, now));
    } catch {
      skipped.push(d.label);
    }
  }
  return { blob: await zipFiles(files), skipped };
}

export function minePage(list: MyDeviceList, deps: MinePageDeps): HTMLElement {
  const said = h('p', { class: 'msg', role: 'status' });
  const rows = list.devices.map((d) => deviceRow(d, deps, said));
  const body: (HTMLElement | null)[] = [
    h('h1', {}, 'My devices'),
    h(
      'p',
      { class: 'storage-note' },
      'Kept in this browser only. Clearing the browser’s site data deletes them, and the browser may clear it by itself when space runs low: export your devices to keep a copy.',
    ),
    deps.reminder,
  ];
  if (list.devices.length) {
    body.push(
      h(
        'p',
        { class: 'actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: async () => {
              const { blob, skipped } = await allDevicesZip(list.devices, new Date());
              deps.saveFile(blob, 'My devices.zip', 'application/zip');
              deps.exported();
              said.textContent = skipped.length ? `Saved My devices.zip without ${skipped.join(', ')}: open them to see what is wrong.` : 'Saved My devices.zip.';
            },
          },
          'Export all (.zip)',
        ),
      ),
      h(
        'table',
        { class: 'grid mine', 'aria-label': 'My devices' },
        h('thead', {}, h('tr', {}, ...['Device', 'Maker and model', 'Started', 'Changed', 'Actions'].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', {}, ...rows),
      ),
    );
  } else {
    body.push(
      h(
        'div',
        { class: 'empty', role: 'status' },
        h('h2', {}, 'No devices of your own yet'),
        h('p', { class: 'dim' }, 'Start one below: change a device from the list, start from General MIDI, copy a similar device’s extension, or import a MIDI Guide CSV file.'),
      ),
    );
  }
  body.push(said);
  if (list.refused.length) {
    body.push(
      h(
        'section',
        { class: 'sec refused', 'aria-labelledby': 'refused-h' },
        h('h2', { id: 'refused-h' }, 'Not opened'),
        h('p', { class: 'dim' }, 'Nothing is converted between versions. Open these in the version of Miditools that saved them, export them there, or delete them here.'),
        h(
          'ul',
          { class: 'notes' },
          ...list.refused.map((r) => {
            const li = h('li', {}, h('span', { class: 'num' }, r.key), ': ', r.reason, ' ');
            li.append(confirmDelete(`saved record ${r.key}`, async () => {
              await deps.remove(r.key);
              deps.refresh();
            }));
            return li;
          }),
        ),
      ),
    );
  }
  body.push(startPanel(deps));
  return h('div', { class: 'mine-page' }, ...body);
}

/** A Delete button that asks inline (no modal dialog, DESIGN.md) before it deletes. */
function confirmDelete(what: string, run: () => Promise<void>): HTMLElement {
  const wrap = h('span', { class: 'confirm' });
  const ask = h('button', { type: 'button', class: 'btn', 'aria-label': `Delete ${what}` }, 'Delete');
  ask.onclick = () => {
    const yes = h('button', { type: 'button', class: 'btn' }, `Delete ${what}`);
    const no = h('button', { type: 'button', class: 'btn' }, 'Keep it');
    const q = h('span', { class: 'confirm-q', role: 'group', 'aria-label': 'Confirm delete' }, `Delete ${what}? It is only in this browser and cannot be brought back. `, yes, ' ', no);
    no.onclick = () => {
      wrap.replaceChildren(ask);
      ask.focus();
    };
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        await run();
      } catch (e) {
        q.append(h('span', { class: 'problem' }, ` Not deleted: ${e instanceof Error ? e.message : String(e)}`));
        yes.disabled = false;
      }
    };
    wrap.replaceChildren(q);
    no.focus();
  };
  wrap.append(ask);
  return wrap;
}

function deviceRow(d: MyDevice, deps: MinePageDeps, said: HTMLElement): HTMLElement {
  const name = h('td', {}, h('a', { href: mineHref(d.key) }, d.label));
  const actions = h('td', { class: 'row-actions' });
  const showActions = () =>
    actions.replaceChildren(
      h('a', { class: 'btn', href: mineEditHref(d.key), 'aria-label': `Edit ${d.label}` }, 'Edit'),
      ' ',
      h('button', { type: 'button', class: 'btn', 'aria-label': `Rename ${d.label}`, onclick: rename }, 'Rename'),
      ' ',
      confirmDelete(d.label, async () => {
        await deps.remove(d.key);
        said.textContent = `Deleted ${d.label}.`;
        deps.refresh();
      }),
    );
  function rename() {
    const input = h('input', { type: 'text', value: d.label, 'aria-label': `New name for ${d.label}`, class: 'rename' });
    const done = h('button', { type: 'submit', class: 'btn' }, 'Save name');
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
    const form = h('form', { class: 'rename-form' }, input, ' ', done, ' ', cancel);
    cancel.onclick = () => {
      showActions();
      (actions.querySelector('button') as HTMLElement | null)?.focus();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await deps.rename(d.key, input.value);
        said.textContent = `Renamed to ${input.value.trim() || d.label}.`;
        deps.refresh();
      } catch (err) {
        said.textContent = `Not renamed: ${err instanceof Error ? err.message : String(err)}`;
      }
    };
    actions.replaceChildren(form);
    input.focus();
    input.select();
  }
  showActions();
  const id = d.extension.identity;
  return h('tr', {}, name, h('td', {}, deviceName(id.manufacturer, id.model)), h('td', { class: 'dim' }, d.started), h('td', { class: 'num dim' }, when(d.modified)), actions);
}

function startPanel(deps: MinePageDeps): HTMLElement {
  const kinds: StartKind[] = ['copy', 'gm', 'similar', 'csv'];
  let kind: StartKind = 'csv';
  const problems = h('div', { class: 'import-problems' });
  const said = h('p', { class: 'msg', role: 'status' });
  const listed = (deps.index?.profiles ?? []).filter((e) => e.id !== GENERAL_MIDI_ID);
  const deviceSel = h('select', { id: 'start-device' }, ...listed.map((e) => h('option', { value: e.id }, deviceName(e.manufacturer, e.model))));
  const maker = h('input', { type: 'text', id: 'start-maker', autocomplete: 'off' });
  const model = h('input', { type: 'text', id: 'start-model', autocomplete: 'off' });
  const files = h('input', { type: 'file', id: 'start-files', multiple: true, accept: '.csv,text/csv' });
  const indexNote = h('p', { class: 'dim' }, deps.indexError ? `The device list did not load (${deps.indexError}), so devices from it can’t be used here.` : 'Loading the device list…');
  const parts = {
    device: h('div', { class: 'efield' }, h('label', { for: 'start-device' }, 'Device'), deviceSel),
    identity: h('div', { class: 'efields' }, h('div', { class: 'efield' }, h('label', { for: 'start-maker' }, 'Maker'), maker), h('div', { class: 'efield' }, h('label', { for: 'start-model' }, 'Model'), model)),
    files: h('div', { class: 'efield' }, h('label', { for: 'start-files' }, 'MIDI Guide CSV files'), files, h('span', { class: 'dim hint' }, 'A <Device>.csv for CCs, a <Device>.triggers.csv for notes, or both.')),
  };
  const show = () => {
    const needsIndex = kind === 'copy' || kind === 'similar';
    parts.device.hidden = !needsIndex || !deps.index;
    indexNote.hidden = !needsIndex || !!deps.index;
    parts.identity.hidden = !(kind === 'gm' || kind === 'similar');
    parts.files.hidden = kind !== 'csv';
    problems.replaceChildren();
  };
  const kindSel = h(
    'select',
    { id: 'start-kind', onchange: () => ((kind = kindSel.value as StartKind), show()) },
    ...kinds.map((k) => h('option', { value: k, selected: k === kind }, START_LABEL[k])),
  );
  const showProblems = (list: ImportProblem[], title: string) => {
    problems.replaceChildren(
      h(
        'div',
        { class: 'state-box', role: 'alert' },
        h('h3', {}, title),
        h('ul', { class: 'problems' }, ...list.map((p) => h('li', {}, p.file ? h('span', { class: 'num' }, `${p.file}: `) : null, p.message))),
        h('p', { class: 'dim' }, 'Nothing was saved. Fix the file and choose it again.'),
      ),
    );
  };
  const start = async (e: Event) => {
    e.preventDefault();
    problems.replaceChildren();
    said.textContent = '';
    let device: MyDevice;
    try {
      if (kind === 'csv') {
        const chosen = [...(files.files ?? [])];
        const texts: CsvFile[] = await Promise.all(chosen.map(async (f) => ({ name: f.name, text: await f.text() })));
        const r = fromCsvFiles(texts, deps.newStart());
        if ('problems' in r) {
          showProblems(r.problems, chosen.length ? 'These files can’t be imported' : 'Choose a file first');
          return;
        }
        device = r.device;
      } else if (kind === 'gm' || kind === 'similar') {
        const m = maker.value.trim();
        const n = model.value.trim();
        if (!m || !n) {
          showProblems([{ file: null, message: 'Give the maker and the model, as MIDI Guide writes them.' }], 'Name the new device');
          (m ? model : maker).focus();
          return;
        }
        device = kind === 'gm' ? fromGeneralMidi({ manufacturer: m, model: n }, deps.newStart(), await deps.profile(GENERAL_MIDI_ID)) : fromSimilar(await deps.profile(deviceSel.value), { manufacturer: m, model: n }, deps.newStart());
      } else device = fromBuiltIn(await deps.profile(deviceSel.value), deps.newStart());
      const saved = await deps.save(device);
      deps.go(mineEditHref(saved.key));
    } catch (err) {
      showProblems([{ file: null, message: err instanceof Error ? err.message : String(err) }], 'The device was not started');
    }
  };
  show();
  return h(
    'section',
    { class: 'sec start', 'aria-labelledby': 'start-h' },
    h('h2', { id: 'start-h' }, 'Start a new device'),
    h(
      'form',
      { class: 'start-form', onsubmit: start },
      h('div', { class: 'efield' }, h('label', { for: 'start-kind' }, 'Start from'), kindSel),
      indexNote,
      parts.device,
      parts.identity,
      parts.files,
      h('p', { class: 'actions' }, h('button', { type: 'submit', class: 'btn primary' }, 'Start')),
    ),
    problems,
    said,
  );
}
