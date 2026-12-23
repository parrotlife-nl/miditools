/**
 * The Library (Librarian proposal §9): every backup per device, newest first, with note and tags; opened, exported,
 * imported as .mtlib and deleted without the device connected; and Compare, two backups slot by slot.
 */
import { download, safeName, type DeviceProfile } from '@miditools/core';
import { formatBytes, h, mountStorageView, type ExportItem } from '@miditools/ui';
import { NO_CARD_WRITES } from './card-view';
import { filesText, folderZip, skipReasonText } from './folder-backup';
import { byFolder, compareFolders, fileCountsText, type FileComparison } from './folder-compare';
import { labelFor, state, type Ctx } from './common';
import { changeCounts, compareBackups, type SlotComparison } from './compare';
import { deleteBackup, listBackups, loadBackup, OLD_CARD_TEXT, parseTags, saveBackup, updateBackup, type LibraryEntry, type Loaded } from './library';
import { readMtlib, type Backup, type BackupManifest } from './mtlib';
import { restorableTypes } from './restore';
import { readableTypes, slotsOf, typeWord, type SlotRef } from './slots';

const when = (iso: string) => new Date(iso).toLocaleString();
const deviceName = (m: BackupManifest) => `${m.device.manufacturer} ${m.device.model}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * An action on a backup failed (import, export, delete, a note saved): the page goes on, so it is a notice, not a card
 * (ui-conventions §3.7). `what` names it in the bold state, the browser's message follows. The next save or export
 * that works ends the state, so it clears its notice. Each failure follows a press of the user's, so one that fails the
 * same way again is said again (`again`), and comes back if its notice was dismissed.
 */
const failed = (ctx: Ctx, id: string, what: string) => (e: unknown) => ctx.notify({ id, kind: 'problem', state: `${what}.`, text: message(e) }, { again: true });

/** "64 programs", "63 programs, 1 not read"; for a card, "Folder BACKUP: 297 files, 3.8 MB", then any not read or left out. */
function contents(m: BackupManifest): string {
  if (m.route === 'files') {
    return `Folder ${m.folder ?? ''}: ${filesText(m.files ?? [])}${m.failedFiles?.length ? `, ${m.failedFiles.length} not read` : ''}${m.skippedFiles?.length ? `, ${m.skippedFiles.length} left out` : ''}`;
  }
  const types = [...new Set(m.items.map((i) => i.type))];
  const parts = types.map((t) => {
    const n = m.items.filter((i) => i.type === t).length;
    return `${n} ${typeWord(t, n)}`;
  });
  if (!parts.length) parts.push('nothing read');
  if (m.failed?.length) parts.push(`${m.failed.length} not read`);
  return parts.join(', ');
}

/** The designed state for a backup that can't be opened, by why. */
function cannotOpen(r: Exclude<Loaded, { backup: Backup }>, what = 'This backup'): HTMLElement {
  if (r.problem === 'missing') return state(`${what} is not in the library`, ['It may have been deleted.'], { level: 2 });
  if (r.problem === 'other-version') return state(`${what} was saved by another version of the Librarian`, ['This version can’t open it.'], { level: 2 });
  if (r.problem === 'old-card') return state(`${what} can’t be opened`, [OLD_CARD_TEXT], { level: 2 });
  return state(`${what} is damaged`, ['Its record in this browser’s storage can’t be read as a backup, so it can’t be opened.'], { level: 2 });
}

/** What the Library's `Open…` reads (ui-conventions §8.5 #8). */
export const MTLIB_TYPES = ['.mtlib'];
/** The `Open…` item that imports one (§3.5: import of the tool's own files sits in Open…). */
export const IMPORT_LABEL = 'Import .mtlib…';

/** The status line after an import, so it is announced while focus stays on `Open…`. */
export const importedText = (name: string) => `Imported ${name} into the library.`;

/** Imports an .mtlib into the library, then `done` (the Library drawn again); a file it can't import is a notice. */
export async function importMtlib(ctx: Ctx, f: File, done: () => void): Promise<void> {
  try {
    await saveBackup(await readMtlib(f));
    done();
  } catch (e) {
    failed(ctx, 'import-failed', 'This file can’t be imported')(e);
  }
}

export async function libraryView(ctx: Ctx, rerender: (focusHeading?: boolean) => void): Promise<HTMLElement> {
  const { entries, otherVersion, damaged, oldCards } = await listBackups();
  const reminder = ctx.exportReminder();
  const storage = h('div', {});
  mountStorageView(storage, { ns: 'librarian', onDeleted: () => rerender() });

  const byDevice = new Map<string, LibraryEntry[]>();
  for (const e of entries) {
    const k = e.manifest.device.profile;
    byDevice.set(k, [...(byDevice.get(k) ?? []), e]);
  }
  const not = (n: number, why: string) => (n ? h('p', { class: 'dim' }, `${n} backup${n === 1 ? ' is' : 's are'} not shown: ${why}.`) : null);
  return h(
    'div',
    { class: 'page library' },
    h('h2', {}, 'Library'),
    h('p', { class: 'dim' }, 'Backups are kept in this browser and open without the device connected. Export them so clearing browser data can’t lose them.'),
    reminder,
    not(otherVersion, 'saved by another version of the Librarian'),
    not(damaged, 'damaged, their records in this browser can’t be read'),
    oldCardsLine(ctx, oldCards, rerender),
    entries.length ? null : state('No backups yet', ['Open a device and use Back up everything; the backup lands here.'], { buttons: [{ label: 'Devices', href: '#/' }] }),
    [...byDevice.values()].map((list) => deviceGroup(ctx, list, rerender)),
    storage,
  );
}

/**
 * Old card backups can't be opened, yet each can hold hundreds of MB of the site's storage: the line that says they
 * are not shown offers deleting them all, never in one click.
 */
function oldCardsLine(ctx: Ctx, ids: readonly string[], rerender: (focusHeading?: boolean) => void): HTMLElement | null {
  const n = ids.length;
  if (!n) return null;
  const actions = h('span', {});
  const normal = () => actions.replaceChildren(h('button', { class: 'btn', type: 'button', onclick: confirm }, n === 1 ? 'Delete it…' : 'Delete them…'));
  function confirm() {
    const keep = h('button', { class: 'btn', type: 'button', onclick: () => (normal(), void 0) }, 'Keep');
    actions.replaceChildren(
      h('span', { class: 'confirm', role: 'group', 'aria-label': 'Delete the old card backups?' }, `Delete ${n === 1 ? 'this backup' : `these ${n} backups`}? It can’t be undone.`),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            try {
              for (const id of ids) await deleteBackup(id);
              rerender(true);
            } catch (x) {
              failed(ctx, 'delete-failed', 'These backups could not all be deleted')(x);
              normal();
            }
          },
        },
        'Delete for good',
      ),
      keep,
    );
    keep.focus();
  }
  normal();
  return h(
    'p',
    { class: 'dim' },
    `${n} backup${n === 1 ? ' is' : 's are'} not shown: card backups saved by an earlier version of the Librarian, which kept their files in a way this version no longer reads; make them again from the card. `,
    actions,
  );
}

function deviceGroup(ctx: Ctx, list: LibraryEntry[], rerender: (focusHeading?: boolean) => void): HTMLElement {
  const name = deviceName(list[0]!.manifest);
  const ticked = new Set<string>();
  const compare = h('button', { class: 'btn', type: 'button', disabled: true }, 'Compare the two ticked backups');
  const sync = () => {
    compare.disabled = ticked.size !== 2;
  };
  compare.addEventListener('click', () => {
    if (ticked.size !== 2) return;
    // Older first, whatever order they were ticked in.
    const [a, b] = list.filter((e) => ticked.has(e.id)).reverse();
    ctx.go(`#/compare/${encodeURIComponent(a!.id)}/${encodeURIComponent(b!.id)}`);
  });
  const rows = list.map((e) => {
    const m = e.manifest;
    const label = when(m.created);
    const pick = h('input', { type: 'checkbox', 'aria-label': `Compare backup of ${label}` });
    pick.addEventListener('change', () => {
      if (pick.checked) ticked.add(e.id);
      else ticked.delete(e.id);
      sync();
    });
    const note = h('input', { type: 'text', value: m.note, 'aria-label': `Note for backup of ${label}`, placeholder: 'Note' });
    note.addEventListener('change', () => void updateBackup(e.id, { note: note.value }).then(() => ctx.clearNotice(`save-failed:${e.id}:note`), failed(ctx, `save-failed:${e.id}:note`, 'The note could not be saved')));
    const tags = h('input', { type: 'text', value: m.tags.join(', '), 'aria-label': `Tags for backup of ${label}`, placeholder: 'gig set, before firmware 3.0' });
    tags.addEventListener('change', () => {
      const t = parseTags(tags.value);
      tags.value = t.join(', ');
      void updateBackup(e.id, { tags: t }).then(() => ctx.clearNotice(`save-failed:${e.id}:tags`), failed(ctx, `save-failed:${e.id}:tags`, 'The tags could not be saved'));
    });
    const actions = h('td', { class: 'row-actions' });
    const normal = () =>
      actions.replaceChildren(
        h('a', { class: 'btn', href: `#/backup/${encodeURIComponent(e.id)}` }, 'Open'),
        h('button', { class: 'btn', type: 'button', onclick: () => void ctx.exportBackup(e.id).then(() => ctx.clearNotice('export-failed'), failed(ctx, 'export-failed', 'This backup could not be exported')) }, 'Export .mtlib'),
        h('button', { class: 'btn', type: 'button', onclick: confirm }, 'Delete…'),
      );
    // Deleting is never one click: later restores make a safety backup first, and that one must go only on purpose.
    function confirm() {
      const keep = h('button', { class: 'btn', type: 'button', onclick: () => (normal(), void 0) }, 'Keep');
      actions.replaceChildren(
        h('span', { class: 'confirm', role: 'group', 'aria-label': `Delete backup of ${label}?` }, `Delete this backup? It can’t be undone.`),
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () =>
              void deleteBackup(e.id).then(() => rerender(true), (x: unknown) => {
                failed(ctx, 'delete-failed', 'This backup could not be deleted')(x);
                normal();
              }),
          },
          'Delete for good',
        ),
        keep,
      );
      keep.focus();
    }
    normal();
    return h('tr', {}, h('td', {}, pick), h('td', { class: 'num' }, label), h('td', {}, contents(m)), h('td', {}, note), h('td', {}, tags), actions);
  });
  return h(
    'section',
    { class: 'group' },
    h('h3', {}, name),
    h(
      'table',
      { class: 'grid', 'aria-label': `Backups of ${name}` },
      h('thead', {}, h('tr', {}, h('th', {}, 'Compare'), h('th', {}, 'Made'), h('th', {}, 'Holds'), h('th', {}, 'Note'), h('th', {}, 'Tags'), h('th', {}, h('span', { class: 'sr-only' }, 'Actions')))),
      h('tbody', {}, rows),
    ),
    h('div', { class: 'actions' }, compare),
  );
}

/** A backup's screen and its tool bar's `Export` items (ui-conventions §8.5 #8); null when there is nothing to export. */
export interface BackupScreen {
  el: HTMLElement;
  exports: ExportItem[] | null;
}

/** Why a backup read over MIDI has no ZIP: only a card's files have paths to lay out in one. */
export const NO_ZIP_WHY = 'Only a backup of a card or drive folder has files to put in a ZIP.';

/** `Backup (.mtlib)`: a failure is a notice, which the next export that works clears. */
const mtlibItem = (ctx: Ctx, id: string): ExportItem => ({
  label: 'Backup (.mtlib)',
  run: () => ctx.exportBackup(id).then(() => ctx.clearNotice('export-failed'), failed(ctx, 'export-failed', 'This backup could not be exported')),
});

export async function backupView(ctx: Ctx, id: string): Promise<BackupScreen> {
  const r = await loadBackup(id);
  const back = h('a', { class: 'back', href: '#/library' }, '← Library');
  if (!('backup' in r)) return { el: h('div', { class: 'page' }, back, cannotOpen(r)), exports: null };
  const m = r.backup.manifest;
  if (m.route === 'files') return folderBackupView(ctx, id, r.backup, back);
  const profile = await ctx.profileFor(m.device.profile);
  // Only a SysEx route with a write recipe can be restored (Librarian §11).
  const restore = m.route === 'sysex' && m.items.length && profile && restorableTypes(profile).length ? h('a', { class: 'btn write', href: `#/restore/${encodeURIComponent(id)}` }, 'Restore…') : null;
  const el = h(
    'div',
    { class: 'page' },
    back,
    h('h2', {}, `${deviceName(m)} · ${when(m.created)}`),
    h('p', { class: 'dim' }, [contents(m), m.device.firmware ? `firmware ${m.device.firmware}` : '', m.note, m.tags.length ? `tags: ${m.tags.join(', ')}` : ''].filter(Boolean).join(' · ')),
    restore ? h('div', { class: 'actions' }, restore) : null,
    m.route === 'receive_only' ? h('p', { class: 'dim' }, 'Sent to a device that only receives. Nothing was read back from it: this is what was sent. Open the device to send it again.') : null,
    m.failed?.length ? state('A partial backup', [`These slots are not in it: ${m.failed.map((f) => `${labelFor(profile, f)} (${f.reason})`).join(', ')}.`]) : null,
    h(
      'table',
      { class: 'grid', 'aria-label': 'Slots in this backup' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), h('th', {}, 'Name'), h('th', {}, 'Size'), h('th', {}, 'Fingerprint'))),
      h(
        'tbody',
        {},
        m.items.map((i) =>
          h('tr', {}, h('td', { class: 'num' }, `${typeWord(i.type)} ${labelFor(profile, i)}`), h('td', {}, i.name ?? '—'), h('td', { class: 'num' }, `${i.size} bytes`), h('td', { class: 'num', title: `SHA-256 ${i.sha256}` }, i.sha256.slice(0, 12))),
        ),
      ),
    ),
  );
  return { el, exports: [mtlibItem(ctx, id), { label: 'Backup as ZIP', why: NO_ZIP_WHY, run: () => {} }] };
}

/** The files of a card backup, by folder; Backup as ZIP gives them back at their paths, to copy to the card by hand. */
function folderBackupView(ctx: Ctx, id: string, b: Backup, back: HTMLElement): BackupScreen {
  const m = b.manifest;
  const zip = async () => download(folderZip(b), `${safeName(m.folder || 'folder')}.zip`, 'application/zip');
  const el = h(
    'div',
    { class: 'page' },
    back,
    h('h2', {}, `${deviceName(m)} · ${when(m.created)}`),
    h('p', { class: 'dim' }, [contents(m), m.note, m.tags.length ? `tags: ${m.tags.join(', ')}` : ''].filter(Boolean).join(' · ')),
    h('p', { class: 'dim' }, NO_CARD_WRITES),
    m.failedFiles?.length ? state('A partial backup', [`These files are not in it: ${m.failedFiles.map((f) => `${f.path} (${f.reason})`).join(', ')}.`]) : null,
    m.skippedFiles?.length ? state('Left out of this backup', [`These files were left out and are not in it: ${m.skippedFiles.map((f) => `${f.path} (${skipReasonText(f.reason)})`).join(', ')}.`]) : null,
    byFolder(m.files ?? []).map(([folder, files]) =>
      h(
        'section',
        { class: 'group' },
        h('h3', {}, folder || 'Top folder'),
        h(
          'table',
          { class: 'grid', 'aria-label': `Files in ${folder || 'the top folder'}` },
          h('thead', {}, h('tr', {}, h('th', {}, 'File'), h('th', {}, 'Size'), h('th', {}, 'Fingerprint'))),
          h(
            'tbody',
            {},
            files.map((f) => h('tr', {}, h('td', {}, f.path.slice(folder ? folder.length + 1 : 0)), h('td', { class: 'num' }, formatBytes(f.size)), h('td', { class: 'num', title: `SHA-256 ${f.sha256}` }, f.sha256.slice(0, 12)))),
          ),
        ),
      ),
    ),
  );
  return {
    el,
    exports: [mtlibItem(ctx, id), { label: 'Backup as ZIP', run: () => zip().then(() => ctx.clearNotice('zip-failed'), failed(ctx, 'zip-failed', 'The ZIP could not be made')) }],
  };
}

function fileChangeText(r: FileComparison): string {
  switch (r.change) {
    case 'same':
      return 'the same';
    case 'changed':
      return 'changed';
    case 'added':
      return 'added';
    case 'removed':
      return 'removed';
    case 'not-read':
      return r.missingIn === 'both' ? 'not read in either backup' : r.missingIn === 'newer' ? 'not read in the newer backup' : 'not read in the older backup';
    case 'left-out':
      return r.missingIn === 'both' ? 'left out of both backups' : r.missingIn === 'newer' ? 'left out of the newer backup' : 'left out of the older backup';
  }
}

/** Two card backups file by file, the files that differ grouped by folder. */
function folderCompareView(older: BackupManifest, newer: BackupManifest, back: HTMLElement): HTMLElement {
  const rows = compareFolders(older, newer);
  const differ = rows.filter((r) => r.change !== 'same');
  const size = (b?: number) => (b === undefined ? '—' : formatBytes(b));
  return h(
    'div',
    { class: 'page' },
    back,
    h('h2', {}, `Compare · ${deviceName(newer)}`),
    h('p', { class: 'dim' }, `${older.folder ?? ''}, ${when(older.created)} → ${newer.folder ?? ''}, ${when(newer.created)}`),
    h('p', { class: 'counts' }, fileCountsText(rows)),
    h('p', { class: 'dim' }, 'Files are matched by their path, ignoring case as memory cards do, and compared by their bytes.'),
    differ.length
      ? byFolder(differ).map(([folder, list]) =>
          h(
            'section',
            { class: 'group' },
            h('h3', {}, folder || 'Top folder'),
            h(
              'table',
              { class: 'grid', 'aria-label': `Changed files in ${folder || 'the top folder'}` },
              h('thead', {}, h('tr', {}, h('th', {}, 'File'), h('th', {}, 'Change'), h('th', {}, 'Before'), h('th', {}, 'After'))),
              h(
                'tbody',
                {},
                list.map((r) => h('tr', {}, h('td', {}, r.path.slice(folder ? folder.length + 1 : 0)), h('td', {}, fileChangeText(r)), h('td', { class: 'num' }, size(r.sizeBefore)), h('td', { class: 'num' }, size(r.sizeAfter)))),
              ),
            ),
          ),
        )
      : state('Nothing changed', ['Every file in both backups holds the same bytes.']),
  );
}

function changeText(r: SlotComparison): string {
  switch (r.change) {
    case 'same':
      return 'the same';
    case 'changed':
      return 'changed';
    case 'added':
      return 'added';
    case 'removed':
      return 'empty now';
    case 'not-read':
      return r.missingIn === 'newer' ? 'not in the newer backup' : 'not in the older backup';
  }
}

/** Every slot the profile says the device has; empty without a profile (then no backup counts as full). */
const allSlotsOf = (p: DeviceProfile | null): SlotRef[] => (p ? readableTypes(p).flatMap(slotsOf) : []);

export async function compareView(ctx: Ctx, olderId: string, newerId: string): Promise<HTMLElement> {
  const [a, b] = await Promise.all([loadBackup(olderId), loadBackup(newerId)]);
  const back = h('a', { class: 'back', href: '#/library' }, '← Library');
  if (!('backup' in a)) return h('div', { class: 'page' }, back, cannotOpen(a, 'One of these backups'));
  if (!('backup' in b)) return h('div', { class: 'page' }, back, cannotOpen(b, 'One of these backups'));
  const [older, newer] = a.backup.manifest.created <= b.backup.manifest.created ? [a.backup.manifest, b.backup.manifest] : [b.backup.manifest, a.backup.manifest];
  if (older.device.profile !== newer.device.profile) {
    return h('div', { class: 'page' }, back, state('These backups are of different devices', [`One is of the ${deviceName(older)}, the other of the ${deviceName(newer)}. Compare two backups of the same device.`], { level: 2 }));
  }
  if ((older.route === 'files') !== (newer.route === 'files')) {
    return h('div', { class: 'page' }, back, state('These backups are of different kinds', ['One is of a card or drive folder, the other of the device’s memory over MIDI. Compare two card backups, or two MIDI backups.'], { level: 2 }));
  }
  if (newer.route === 'files') return folderCompareView(older, newer, back);
  const profile = await ctx.profileFor(newer.device.profile);
  const rows = compareBackups(older, newer, allSlotsOf(profile));
  const n = changeCounts(rows);
  const differ = rows.filter((r) => r.change !== 'same');
  return h(
    'div',
    { class: 'page' },
    back,
    h('h2', {}, `Compare · ${deviceName(newer)}`),
    h('p', { class: 'dim' }, `${when(older.created)} → ${when(newer.created)}`),
    h('p', { class: 'counts' }, `${n.changed} changed, ${n.added} added, ${n.removed} empty now, ${n['not-read']} not in both, ${n.same} the same`),
    h('p', { class: 'dim' }, 'Slots are compared by their data, name included: a renamed slot counts as changed. A slot one backup did not read is shown as not in that backup, since nothing is known about it there.'),
    differ.length
      ? h(
          'table',
          { class: 'grid', 'aria-label': 'Changed slots' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), h('th', {}, 'Change'), h('th', {}, 'Before'), h('th', {}, 'After'))),
          h(
            'tbody',
            {},
            differ.map((r) =>
              h('tr', {}, h('td', { class: 'num' }, `${typeWord(r.type)} ${labelFor(profile, r)}`), h('td', {}, changeText(r)), h('td', {}, r.before === undefined ? '—' : (r.before ?? '(no name)')), h('td', {}, r.after === undefined ? '—' : (r.after ?? '(no name)'))),
            ),
          ),
        )
      : state('Nothing changed', ['Every slot in both backups holds the same data.']),
  );
}
