/**
 * The Library (Librarian proposal §9): every backup per device, newest first, with note and tags; opened, exported
 * and imported as .mtlib without the device connected; and Compare, two backups slot by slot.
 */
import { exportReminderBanner, h, mountStorageView } from '@miditools/ui';
import { labelFor, state, type Ctx } from './common';
import { changeCounts, compareBackups, type SlotChange } from './compare';
import { listBackups, loadBackup, parseTags, saveBackup, updateBackup, type LibraryEntry } from './library';
import { readMtlib, type BackupManifest } from './mtlib';
import { typeWord } from './slots';

const when = (iso: string) => new Date(iso).toLocaleString();
const deviceName = (m: BackupManifest) => `${m.device.manufacturer} ${m.device.model}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "64 programs", "63 programs, 1 failed". */
function contents(m: BackupManifest): string {
  const types = [...new Set(m.items.map((i) => i.type))];
  const parts = types.map((t) => {
    const n = m.items.filter((i) => i.type === t).length;
    return `${n} ${typeWord(t, n)}`;
  });
  if (!parts.length) parts.push('nothing read');
  if (m.failed?.length) parts.push(`${m.failed.length} not read`);
  return parts.join(', ');
}

export async function libraryView(ctx: Ctx, rerender: () => void): Promise<HTMLElement> {
  const { entries, skipped } = await listBackups();
  const notice = h('div', { role: 'alert', class: 'notice' });
  const file = h('input', { type: 'file', accept: '.mtlib', id: 'import', class: 'sr' });
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    try {
      const b = await readMtlib(f);
      await saveBackup(b);
      rerender();
    } catch (e) {
      notice.replaceChildren(state('This file can’t be imported', [message(e)]));
    }
  });
  const reminder = h('div', {});
  const storage = h('div', {});
  exportReminderBanner(reminder, 'librarian', () => ctx.exportAll());
  mountStorageView(storage, { ns: 'librarian', onDeleted: rerender });

  const byDevice = new Map<string, LibraryEntry[]>();
  for (const e of entries) {
    const k = e.manifest.device.profile;
    byDevice.set(k, [...(byDevice.get(k) ?? []), e]);
  }
  return h(
    'div',
    { class: 'page library' },
    h('h1', {}, 'Library'),
    h('p', { class: 'dim' }, 'Backups are kept in this browser and open without the device connected. Export them so clearing browser data can’t lose them.'),
    h('div', { class: 'actions' }, h('label', { class: 'btn', for: 'import' }, 'Import .mtlib…'), file),
    notice,
    reminder,
    skipped ? h('p', { class: 'dim' }, `${skipped} backup${skipped === 1 ? ' was' : 's were'} saved by another version of the Librarian and ${skipped === 1 ? 'is' : 'are'} not shown.`) : null,
    entries.length ? null : state('No backups yet', ['Open a device and use Back up everything; the backup lands here.'], h('a', { class: 'btn', href: '#/' }, 'Devices')),
    [...byDevice.values()].map((list) => deviceGroup(ctx, list)),
    storage,
  );
}

function deviceGroup(ctx: Ctx, list: LibraryEntry[]): HTMLElement {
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
    note.addEventListener('change', () => void updateBackup(e.id, { note: note.value }));
    const tags = h('input', { type: 'text', value: m.tags.join(', '), 'aria-label': `Tags for backup of ${label}`, placeholder: 'gig set, before firmware 3.0' });
    tags.addEventListener('change', () => {
      const t = parseTags(tags.value);
      tags.value = t.join(', ');
      void updateBackup(e.id, { tags: t });
    });
    return h(
      'tr',
      {},
      h('td', {}, pick),
      h('td', { class: 'num' }, label),
      h('td', {}, contents(m)),
      h('td', {}, note),
      h('td', {}, tags),
      h(
        'td',
        { class: 'row-actions' },
        h('a', { class: 'btn', href: `#/backup/${encodeURIComponent(e.id)}` }, 'Open'),
        h('button', { class: 'btn', type: 'button', onclick: () => void ctx.exportBackup(e.id) }, 'Export .mtlib'),
      ),
    );
  });
  return h(
    'section',
    { class: 'group' },
    h('h2', {}, name),
    h(
      'table',
      { class: 'grid', 'aria-label': `Backups of ${name}` },
      h('thead', {}, h('tr', {}, h('th', {}, 'Compare'), h('th', {}, 'Made'), h('th', {}, 'Holds'), h('th', {}, 'Note'), h('th', {}, 'Tags'), h('th', {}, h('span', { class: 'sr' }, 'Actions')))),
      h('tbody', {}, rows),
    ),
    h('div', { class: 'actions' }, compare),
  );
}

export async function backupView(ctx: Ctx, id: string): Promise<HTMLElement> {
  const b = await loadBackup(id);
  const back = h('a', { class: 'back', href: '#/library' }, '← Library');
  if (!b) return h('div', { class: 'page' }, back, state('This backup is not in the library', ['It may have been deleted, or saved by another version of the Librarian.']));
  const m = b.manifest;
  const profile = await ctx.profileFor(m.device.profile);
  return h(
    'div',
    { class: 'page' },
    back,
    h('h1', {}, `${deviceName(m)} · ${when(m.created)}`),
    h('p', { class: 'dim' }, [contents(m), m.device.firmware ? `firmware ${m.device.firmware}` : '', m.note, m.tags.length ? `tags: ${m.tags.join(', ')}` : ''].filter(Boolean).join(' · ')),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => void ctx.exportBackup(id) }, 'Export .mtlib')),
    m.failed?.length
      ? state('A partial backup', [`These slots are not in it: ${m.failed.map((f) => `${labelFor(profile, f)} (${f.reason})`).join(', ')}.`])
      : null,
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
}

const CHANGE_TEXT: Record<SlotChange, string> = { same: 'the same', changed: 'changed', added: 'added', removed: 'empty now' };

export async function compareView(ctx: Ctx, olderId: string, newerId: string): Promise<HTMLElement> {
  const [a, b] = await Promise.all([loadBackup(olderId), loadBackup(newerId)]);
  const back = h('a', { class: 'back', href: '#/library' }, '← Library');
  if (!a || !b) return h('div', { class: 'page' }, back, state('One of these backups is not in the library', ['It may have been deleted.']));
  const [older, newer] = a.manifest.created <= b.manifest.created ? [a.manifest, b.manifest] : [b.manifest, a.manifest];
  const profile = await ctx.profileFor(newer.device.profile);
  const rows = compareBackups(older, newer);
  const n = changeCounts(rows);
  const differ = rows.filter((r) => r.change !== 'same');
  return h(
    'div',
    { class: 'page' },
    back,
    h('h1', {}, `Compare · ${deviceName(newer)}`),
    h('p', { class: 'dim' }, `${when(older.created)} → ${when(newer.created)}`),
    h('p', { class: 'counts' }, `${n.changed} changed, ${n.added} added, ${n.removed} empty now, ${n.same} the same`),
    h('p', { class: 'dim' }, 'Slots are compared by their data, so a renamed slot with the same sound counts as the same, and a slot that sounds different counts as changed even when its name did not.'),
    differ.length
      ? h(
          'table',
          { class: 'grid', 'aria-label': 'Changed slots' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), h('th', {}, 'Change'), h('th', {}, 'Before'), h('th', {}, 'After'))),
          h(
            'tbody',
            {},
            differ.map((r) =>
              h('tr', {}, h('td', { class: 'num' }, `${typeWord(r.type)} ${labelFor(profile, r)}`), h('td', {}, CHANGE_TEXT[r.change]), h('td', {}, r.before === undefined ? '—' : (r.before ?? '(no name)')), h('td', {}, r.after === undefined ? '—' : (r.after ?? '(no name)'))),
            ),
          ),
        )
      : state('Nothing changed', ['Every slot in both backups holds the same data.']),
  );
}
