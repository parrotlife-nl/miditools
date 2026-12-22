/**
 * The My devices screen (Profiles proposal §7): the user's own devices with rename and delete, records another version
 * saved (refused, with a notice), a storage note with the export reminder and core's storage view, and starting a
 * device from a device in the index, General MIDI, a similar device's extension, MIDI Guide CSV files, or exported
 * files (the ZIP from Export, then All my devices, restores its devices exactly).
 */
import { GENERAL_MIDI_ID, unzipFiles } from '@miditools/core';
import type { Attribution, DeviceProfile, NamedFile, ProfileIndex } from '@miditools/core';
import { h, noticeBar, showNotice, stateCard, type ExportItem, type Notice } from '@miditools/ui';
import { contributionFiles, contributionZip, type FetchText } from './contribute';
import { CREDITS_FILE, fromBuiltIn, fromFiles, importNeeds, type ExtensionFrom, type ImportNeeds, fromGeneralMidi, fromSimilar, recordFile, resolveMyDevice, restoreRecords, type CsvFile, type ImportProblem, type MyDevice, type MyDeviceList, type RowsFrom, type StartOptions } from './mine';
import { deviceName } from './model';
import { mineEditHref, mineHref } from './route';

export type StartKind = 'copy' | 'gm' | 'similar' | 'csv' | 'files';

/** A problem the work goes on through (ui-conventions §3.7): an export, a rename or a restore that failed. */
const problem = (id: string, state: string, text: string): Notice => ({ id, kind: 'problem', state, text });

/** `said` is saveAll's account: `1 of 3 devices restored; then saving failed: …`. */
const notRestored = (said: string): Notice => problem('restore', 'Not every device was restored.', said.endsWith('.') ? said : `${said}.`);

export const START_LABEL: Record<StartKind, string> = {
  copy: 'A device in the list (change it)',
  gm: 'General MIDI',
  similar: 'A similar device (copy its extension)',
  csv: 'A MIDI Guide CSV file',
  files: 'Exported files (.zip, or a .mtdevice with its CSVs)',
};

export const EXPORT_ALL_LABEL = 'All my devices (.zip)';
/** The disabled item's reason (§3.5): nothing to put in the ZIP yet. */
export const NOTHING_TO_EXPORT = 'No devices of your own yet: start one below.';

/** What to focus after the list is drawn again. */
/** `notRestored`: a restore that stopped midway, said in a notice once the list is drawn again (`1 of 3 devices restored; …`). */
export type MineFocus = { kind: 'heading'; notRestored?: string } | { kind: 'rename'; key: string };

export interface MinePageDeps {
  /** The device list; null while it loads or when it failed (the two list-based starts are then unavailable). */
  index: ProfileIndex | null;
  indexError: string | null;
  /** The status bar message: what happened and needs nothing (ui-conventions §3.7). */
  say(text: string): void;
  /** The shell's notice slot: a problem the work goes on through (ui-conventions §3.7). */
  notice: HTMLElement;
  profile(id: string): Promise<DeviceProfile>;
  /** Stores a new device. */
  save(d: MyDevice): Promise<MyDevice>;
  remove(key: string): Promise<void>;
  rename(key: string, label: string): Promise<MyDevice>;
  /** After a complete export of every device: the reminder's bookkeeping. */
  exported(): Promise<void>;
  saveFile(data: Blob, name: string, type: string): void;
  go(href: string): void;
  /** Draws the list again, then focuses `focus`. */
  refresh(focus?: MineFocus): void;
  newStart(): StartOptions;
  /** The export reminder banner. */
  reminder: HTMLElement;
  /** Core's storage view of the profiles namespace. */
  storage: HTMLElement;
  fetchText?: FetchText;
}

export interface MinePage {
  element: HTMLElement;
  /** The tool bar's Export items for this page (ui-conventions §3.5, §8.7 #8). */
  exportItems(): ExportItem[];
  /** The device list arrived (or failed) after the page was drawn: only the start panel's device choice changes. */
  indexChanged(index: ProfileIndex | null, error: string | null): void;
  focus(f: MineFocus): void;
}

/** Local date and time, as "2026-12-13 16:38". */
const when = (iso: string) => {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/**
 * Every device in one ZIP: its contribution files under its maker's folder (as in profiles/), its record (so the
 * ZIP restores it exactly), MIDI Guide's licence text once when any device credits MIDI Guide. A device that does
 * not resolve is skipped and named.
 */
export async function allDevicesZip(devices: readonly MyDevice[], now: Date, get?: FetchText): Promise<{ blob: Blob; skipped: string[] }> {
  const files: NamedFile[] = [];
  const skipped: string[] = [];
  const credits: Attribution[] = [];
  for (const d of devices) {
    try {
      const p = resolveMyDevice(d);
      files.push(...contributionFiles(p, d.extension, now), recordFile(d));
      credits.push(...p.attribution);
    } catch {
      skipped.push(d.label);
    }
  }
  return { blob: await contributionZip(files, credits, get), skipped };
}

export function minePage(list: MyDeviceList, deps: MinePageDeps): MinePage {
  const heading = h('h2', { tabindex: -1 }, 'My devices');
  const rows = list.devices.map((d) => deviceRow(d, deps));
  const body: (HTMLElement | null)[] = [
    heading,
    h(
      'p',
      { class: 'storage-note' },
      'Kept in this browser only. Clearing the browser’s site data deletes them, and the browser may clear it by itself when space runs low: export your devices to keep a copy. The ZIP restores them here with Start from exported files.',
    ),
    deps.reminder,
  ];
  let saving = false;
  /** Export, then `All my devices (.zip)` (ui-conventions §8.7 #8): every device in one ZIP, which Start from exported files restores. */
  const exportAll = async () => {
    saving = true;
    try {
      const { blob, skipped } = await allDevicesZip(list.devices, new Date(), deps.fetchText);
      deps.saveFile(blob, 'My devices.zip', 'application/zip');
      if (skipped.length) showNotice(deps.notice, problem('export', `Saved My devices.zip without ${skipped.join(', ')}.`, 'Open them to see what is wrong, then export again.'));
      else {
        await deps.exported();
        noticeBar(deps.notice).clear('export');
        deps.say('Saved My devices.zip.');
      }
    } catch (e) {
      showNotice(deps.notice, problem('export', 'Not exported.', `Nothing was saved (${e instanceof Error ? e.message : String(e)}), so choose Export, then ${EXPORT_ALL_LABEL}.`));
    } finally {
      saving = false;
    }
  };
  const exportItems = (): ExportItem[] => [
    { label: EXPORT_ALL_LABEL, id: 'export-all', why: !list.devices.length ? NOTHING_TO_EXPORT : saving ? 'Saving My devices.zip…' : null, run: exportAll },
  ];
  if (list.devices.length) {
    body.push(
      h(
        'table',
        { class: 'grid mine', 'aria-label': 'My devices' },
        h('thead', {}, h('tr', {}, ...['Device', 'Maker and model', 'Started', 'Changed', 'Actions'].map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', {}, ...rows),
      ),
    );
  } else {
    body.push(
      stateCard({
        heading: 'No devices of your own yet',
        lines: ['Start one below: change a device from the list, start from General MIDI, copy a similar device’s extension, import a MIDI Guide CSV file, or restore exported files.'],
        level: 3,
      }).el,
    );
  }
  if (list.refused.length) {
    body.push(
      h(
        'section',
        { class: 'sec refused', 'aria-labelledby': 'refused-h' },
        h('h3', { id: 'refused-h' }, 'Not opened'),
        h('p', { class: 'dim' }, 'Nothing is converted between versions, and this version can’t open these. Download a saved record to keep it exactly as it is stored, or delete it here.'),
        h(
          'ul',
          { class: 'notes' },
          ...list.refused.map((r) => {
            const li = h('li', {}, h('span', { class: 'num' }, r.key), ': ', r.reason, ' ');
            li.append(
              h('button', { type: 'button', class: 'btn', 'aria-label': `Download the saved record ${r.key} (.json)`, onclick: () => deps.saveFile(new Blob([r.text], { type: 'application/json' }), `${r.key}.json`, 'application/json') }, 'Download the saved record (.json)'),
              ' ',
            );
            li.append(
              confirmDelete(`saved record ${r.key}`, async () => {
                await deps.remove(r.key);
                deps.refresh({ kind: 'heading' });
              }),
            );
            return li;
          }),
        ),
      ),
    );
  }
  const start = startPanel(deps, new Set(list.devices.map((d) => d.key)));
  body.push(start.element, h('section', { class: 'sec', 'aria-label': 'Saved in this browser' }, deps.storage));
  const element = h('div', { class: 'mine-page' }, ...body);
  return {
    element,
    exportItems,
    indexChanged: start.indexChanged,
    focus(f) {
      const target = f.kind === 'rename' ? element.querySelector<HTMLElement>(`[data-rename="${CSS.escape(f.key)}"]`) : null;
      if (f.kind === 'heading' && f.notRestored) showNotice(deps.notice, notRestored(f.notRestored));
      (target ?? heading).focus();
    },
  };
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

function deviceRow(d: MyDevice, deps: MinePageDeps): HTMLElement {
  const name = h('td', {}, h('a', { href: mineHref(d.key) }, d.label));
  const actions = h('td', { class: 'row-actions' });
  const showActions = () =>
    actions.replaceChildren(
      h('a', { class: 'btn', href: mineEditHref(d.key), 'aria-label': `Edit ${d.label}` }, 'Edit'),
      ' ',
      h('button', { type: 'button', class: 'btn', 'aria-label': `Rename ${d.label}`, 'data-rename': d.key, onclick: rename }, 'Rename'),
      ' ',
      confirmDelete(d.label, async () => {
        await deps.remove(d.key);
        deps.say(`Deleted ${d.label}.`);
        deps.refresh({ kind: 'heading' });
      }),
    );
  function rename() {
    const input = h('input', { type: 'text', value: d.label, 'aria-label': `New name for ${d.label}`, class: 'rename' });
    const done = h('button', { type: 'submit', class: 'btn' }, 'Save name');
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
    const form = h('form', { class: 'rename-form' }, input, ' ', done, ' ', cancel);
    cancel.onclick = () => {
      showActions();
      (actions.querySelector('[data-rename]') as HTMLElement | null)?.focus();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await deps.rename(d.key, input.value);
        noticeBar(deps.notice).clear('rename');
        deps.refresh({ kind: 'rename', key: d.key });
      } catch (err) {
        showNotice(deps.notice, problem('rename', 'Not renamed.', err instanceof Error ? err.message : String(err)));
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

/** Saves restored devices one by one; says how many were restored and, when storage fails midway, why it stopped. */
export async function saveAll(devices: readonly MyDevice[], save: (d: MyDevice) => Promise<unknown>): Promise<{ done: number; error: string | null; said: string }> {
  const total = devices.length;
  const count = (n: number) => `${n} of ${total} ${total === 1 ? 'device' : 'devices'} restored`;
  let done = 0;
  try {
    for (const d of devices) {
      await save(d);
      done++;
    }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { done, error, said: `${count(done)}; then saving failed: ${error}` };
  }
  return { done, error: null, said: `${count(done)}.` };
}

const textOf = async (f: { name: string; bytes: Uint8Array }): Promise<CsvFile> => ({ name: f.name, text: new TextDecoder().decode(f.bytes) });

function startPanel(deps: MinePageDeps, taken: ReadonlySet<string>): { element: HTMLElement; indexChanged: MinePage['indexChanged'] } {
  const kinds: StartKind[] = ['copy', 'gm', 'similar', 'csv', 'files'];
  let kind: StartKind = 'csv';
  let index = deps.index;
  let indexError = deps.indexError;
  const problems = h('div', { class: 'import-problems' });
  const deviceSel = h('select', { id: 'start-device' });
  const fillDevices = () => {
    const chosen = deviceSel.value;
    deviceSel.replaceChildren(...(index?.profiles ?? []).filter((e) => e.id !== GENERAL_MIDI_ID).map((e) => h('option', { value: e.id }, deviceName(e.manufacturer, e.model))));
    if (chosen) deviceSel.value = chosen;
  };
  fillDevices();
  const maker = h('input', { type: 'text', id: 'start-maker', autocomplete: 'off' });
  const model = h('input', { type: 'text', id: 'start-model', autocomplete: 'off' });
  const csvFiles = h('input', { type: 'file', id: 'start-files', multiple: true, accept: '.csv,text/csv' });
  const exported = h('input', { type: 'file', id: 'start-exported', multiple: true, accept: '.zip,.mtdevice,.csv' });
  const indexNote = h('p', { class: 'dim' });
  const repo = h('input', { type: 'text', id: 'start-repo', autocomplete: 'off', placeholder: 'https://github.com/pencilresearch/midi' });
  const commit = h('input', { type: 'text', id: 'start-commit', autocomplete: 'off' });
  const radio = (group: string, value: string, label: string) => h('label', { class: 'chk' }, h('input', { type: 'radio', name: group, value, onchange: () => show() }), h('span', {}, label));
  const rowsFrom = h(
    'fieldset',
    { class: 'multi rows-from' },
    h('legend', {}, 'Where do the CC and note rows come from?'),
    radio('start-rows', 'midi-guide', 'MIDI Guide'),
    radio('start-rows', 'own', 'My own data'),
  );
  const extFrom = h(
    'fieldset',
    { class: 'multi rows-from' },
    h('legend', {}, 'Where does the extension (.mtdevice) come from?'),
    radio('start-ext', 'miditools', 'Miditools device extensions'),
    radio('start-ext', 'own', 'My own data'),
  );
  // The chosen exported files, read once they are chosen, and the questions they leave open.
  let exportedEntries: Promise<CsvFile[]> = Promise.resolve([]);
  let needs: ImportNeeds = { records: false, rows: false, extension: false };
  const recordsNote = h('p', { class: 'dim', role: 'status' });
  exported.addEventListener('change', () => {
    const chosen = [...(exported.files ?? [])];
    const read = (async () => {
      const out: CsvFile[] = [];
      for (const f of chosen) {
        if (/\.zip$/i.test(f.name)) out.push(...(await Promise.all((await unzipFiles(new Uint8Array(await f.arrayBuffer()))).map(textOf))));
        else out.push({ name: f.name, text: await f.text() });
      }
      return out;
    })();
    exportedEntries = read;
    void read
      .then((entries) => {
        if (exportedEntries !== read) return;
        needs = importNeeds(entries);
        show();
      })
      .catch(() => undefined);
  });
  const guideVersion = h(
    'div',
    { class: 'efields' },
    h('div', { class: 'efield' }, h('label', { for: 'start-repo' }, 'MIDI Guide repository (optional)'), repo),
    h('div', { class: 'efield' }, h('label', { for: 'start-commit' }, 'Commit (optional)'), commit, h('span', { class: 'dim hint' }, 'Without them the credit says “version unknown”.')),
  );
  const parts = {
    device: h('div', { class: 'efield' }, h('label', { for: 'start-device' }, 'Device'), deviceSel),
    identity: h('div', { class: 'efields' }, h('div', { class: 'efield' }, h('label', { for: 'start-maker' }, 'Maker'), maker), h('div', { class: 'efield' }, h('label', { for: 'start-model' }, 'Model'), model)),
    files: h('div', { class: 'efield' }, h('label', { for: 'start-files' }, 'MIDI Guide CSV files'), csvFiles, h('span', { class: 'dim hint' }, 'A <Device>.csv for CCs, a <Device>.triggers.csv for notes, or both.')),
    exported: h('div', { class: 'efield' }, h('label', { for: 'start-exported' }, 'Exported files'), exported, h('span', { class: 'dim hint' }, 'My devices.zip restores its devices as they were; a contribution ZIP or a .mtdevice with its CSVs makes a new device.')),
  };
  const rowsChoice = (): RowsFrom | null => {
    const v = rowsFrom.querySelector<HTMLInputElement>('input:checked')?.value;
    return v === 'own' ? { from: 'own' } : v === 'midi-guide' ? { from: 'midi-guide', repository: repo.value, commit: commit.value } : null;
  };
  const extChoice = (): ExtensionFrom | null => {
    const v = extFrom.querySelector<HTMLInputElement>('input:checked')?.value;
    return v === 'own' ? { from: 'own' } : v === 'miditools' ? { from: 'miditools' } : null;
  };
  const show = () => {
    const needsIndex = kind === 'copy' || kind === 'similar';
    parts.device.hidden = !needsIndex || !index;
    indexNote.hidden = !needsIndex || !!index;
    indexNote.textContent = indexError ? `The device list did not load (${indexError}), so devices from it can’t be used here.` : 'Loading the device list…';
    parts.identity.hidden = !(kind === 'gm' || kind === 'similar');
    parts.files.hidden = kind !== 'csv';
    parts.exported.hidden = kind !== 'files';
    // Exported files ask only what they leave open: records restore as they are, carried credits answer both.
    rowsFrom.hidden = kind === 'files' ? !needs.rows : kind !== 'csv';
    extFrom.hidden = kind !== 'files' || !needs.extension;
    recordsNote.hidden = kind !== 'files' || !needs.records;
    recordsNote.textContent = needs.records ? 'These files hold saved devices: they are restored as they were, with their own credits.' : '';
    guideVersion.hidden = rowsFrom.hidden || rowsChoice()?.from !== 'midi-guide';
  };
  const kindSel = h(
    'select',
    {
      id: 'start-kind',
      onchange: () => {
        kind = kindSel.value as StartKind;
        problems.replaceChildren();
        show();
      },
    },
    ...kinds.map((k) => h('option', { value: k, selected: k === kind }, START_LABEL[k])),
  );
  const showProblems = (list: ImportProblem[], title: string) => {
    problems.replaceChildren(
      h(
        'div',
        { role: 'alert' },
        h('h4', {}, title),
        h('ul', { class: 'problems' }, ...list.map((p) => h('li', {}, p.file ? h('span', { class: 'num' }, `${p.file}: `) : null, p.message))),
        h('p', { class: 'dim' }, 'Nothing was saved. Fix what is listed and start again.'),
      ),
    );
  };
  /** Exported files: My devices.zip's records restore as they were; anything else is files for a new device. */
  const fromExported = async (): Promise<MyDevice | 'restored' | null> => {
    const chosen = [...(exported.files ?? [])];
    let entries = await exportedEntries;
    const restore = restoreRecords(entries, taken, () => deps.newStart().key);
    if (restore.devices.length || restore.problems.length) {
      // A new restore: an earlier one that stopped partway no longer holds.
      noticeBar(deps.notice).clear('restore');
      if (restore.problems.length) {
        showProblems(restore.problems, 'These devices can’t be restored');
        return null;
      }
      const r = await saveAll(restore.devices, deps.save);
      if (r.error !== null) {
        // Devices saved before the failure are in the list now: draw it again first.
        if (r.done) deps.refresh({ kind: 'heading', notRestored: r.said });
        else showNotice(deps.notice, notRestored(r.said));
        return null;
      }
      deps.say(r.said);
      deps.refresh({ kind: 'heading' });
      return 'restored';
    }
    // A contribution ZIP: its .mtdevice, CSVs and credits, without the text and licence files that travel with them.
    entries = entries.filter((e) => /\.(csv|mtdevice)$/i.test(e.name) || e.name.endsWith(CREDITS_FILE));
    const r = fromFiles(entries, { rows: rowsChoice(), extension: extChoice() }, deps.newStart());
    if ('problems' in r) {
      showProblems(r.problems, chosen.length ? 'These files can’t be imported' : 'Choose a file first');
      return null;
    }
    return r.device;
  };
  const start = async (e: Event) => {
    e.preventDefault();
    problems.replaceChildren();
    let device: MyDevice;
    try {
      if (kind === 'files') {
        const r = await fromExported();
        if (r === null || r === 'restored') return;
        device = r;
      } else if (kind === 'csv') {
        const chosen = [...(csvFiles.files ?? [])];
        const texts: CsvFile[] = await Promise.all(chosen.map(async (f) => ({ name: f.name, text: await f.text() })));
        const r = fromFiles(texts, { rows: rowsChoice(), extension: null }, deps.newStart());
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
  const element = h(
    'section',
    { class: 'sec start', 'aria-labelledby': 'start-h' },
    h('h3', { id: 'start-h' }, 'Start a new device'),
    h(
      'form',
      { class: 'start-form', onsubmit: start },
      h('div', { class: 'efield' }, h('label', { for: 'start-kind' }, 'Start from'), kindSel),
      indexNote,
      parts.device,
      parts.identity,
      parts.files,
      parts.exported,
      recordsNote,
      rowsFrom,
      extFrom,
      guideVersion,
      h('p', { class: 'actions' }, h('button', { type: 'submit', class: 'btn primary' }, 'Start')),
    ),
    problems,
  );
  return {
    element,
    indexChanged(i, err) {
      index = i;
      indexError = err;
      fillDevices();
      show();
    },
  };
}
