// @vitest-environment jsdom
/**
 * The card screen: a folder over the size limit is refused before anything is read, saying its size and the limit;
 * during a backup the progress bar has a name and the line that speaks is not the one that changes per file.
 */
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { storeKeys, storePut, zipFiles, type DeviceProfile, type TreeFile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { registerKeys } from '@miditools/ui';
import { CardView } from '../src/card-view';
import { librarianKeys } from '../src/keys';
import type { Ctx } from '../src/common';
import { CASE_CLASH_REASON, makeFolderBackup } from '../src/folder-backup';
import { listBackups, loadBackup, saveBackup } from '../src/library';
import { readMtlib } from '../src/mtlib';
import { backupView, compareView, libraryView } from '../src/library-view';
import { testProfile } from './helpers';

// jsdom's Blob can neither stream nor give its bytes, which the backup's archive needs as a browser's Blob does: Node's
// Blob and File stand in for them.
Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });

const ctx = { exportReminder: () => document.createElement('div'), blockLeaving: () => {} } as unknown as Ctx;
/** A stream of what `read` gives, as the browser's File.stream would: the backup hashes files as streams. */
const streamOf = (read: () => Promise<ArrayBuffer>) =>
  new ReadableStream<Uint8Array>({
    start: async (c) => {
      try {
        c.enqueue(new Uint8Array(await read()));
        c.close();
      } catch (e) {
        c.error(e);
      }
    },
  });
const file = (path: string, size: number, read: () => Promise<ArrayBuffer>): TreeFile => {
  const f = new File([new Uint8Array(3)], path);
  Object.defineProperty(f, 'size', { value: size });
  return { path, file: Object.assign(f, { stream: () => streamOf(read) }) };
};

describe('card screen', () => {
  test('the spoken progress counts only the files read: of 20 entries 10 are left out, so it speaks at every file of 10', async () => {
    installFakeIndexedDB();
    let release: (b: ArrayBuffer) => void = () => {};
    const pending = new Promise<ArrayBuffer>((r) => (release = r));
    // Ten readable files, two of which hang (R08, R09); ten whose backslash leaves them out.
    const files = [
      ...Array.from({ length: 10 }, (_, i) => file(`R${String(i).padStart(2, '0')}.PRM`, 3, () => (i >= 8 ? pending : Promise.resolve(new ArrayBuffer(3))))),
      ...Array.from({ length: 10 }, (_, i) => file(`X\\${String(i).padStart(2, '0')}.PRM`, 3, () => Promise.resolve(new ArrayBuffer(3)))),
    ];
    // A clock that never moves: only the count paces what is spoken.
    const v = new CardView({ profile: null, picked: { name: 'SD', files, failed: [] } }, ctx, () => 0);
    await v.init();
    [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!.click();
    for (let i = 0; i < 100 && !v.el.textContent!.includes('8 of 10 files read'); i++) await new Promise((r) => setTimeout(r, 0));
    // 10 % of 10 files is 1: it speaks at every file, so at 8 it says 8 (with 20 it would still say 7).
    const live = [...v.el.querySelectorAll('[aria-live]')].find((e) => e.closest('.progress'))!;
    expect(live.textContent).toBe('8 of 10 files read');
    release(new ArrayBuffer(3));
    v.dispose();
  });

  beforeEach(() => installFakeIndexedDB());

  test('Esc stops a running folder backup, as Stop does: the files read are saved as a partial backup', async () => {
    installFakeIndexedDB();
    let release: (b: ArrayBuffer) => void = () => {};
    const pending = new Promise<ArrayBuffer>((r) => (release = r));
    // Two files read at once, the rest held until released; of 20, the reads in flight at Stop end, the rest never start.
    const files = Array.from({ length: 20 }, (_, i) => file(`R${i}.PRM`, 3, () => (i >= 2 ? pending : Promise.resolve(new ArrayBuffer(3)))));
    const v = new CardView({ profile: null, picked: { name: 'SD', files, failed: [] } }, ctx, () => 0);
    await v.init();
    document.body.replaceChildren(v.el);
    const keys = registerKeys({ tool: 'librarian', keys: librarianKeys(() => v) });
    // Idle: nothing to stop, Esc goes on to the page.
    expect(keys.test.press('Escape', document.body)).toBeNull();
    [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!.click();
    for (let i = 0; i < 100 && !v.el.textContent!.includes('2 of 20 files'); i++) await new Promise((r) => setTimeout(r, 0));
    expect(v.el.textContent).toContain('2 of 20 files');
    expect(keys.test.press('Escape', document.body)).toBe('escape');
    release(new ArrayBuffer(3));
    for (let i = 0; i < 200 && !v.el.querySelector('.result h3'); i++) await new Promise((r) => setTimeout(r, 0));
    expect(v.el.querySelector('.result h3')!.textContent).toBe('Backup stopped halfway');
    keys.dispose();
    v.dispose();
    document.body.replaceChildren();
  });

  test('a folder over its limit (4 GiB less its archive room, 4094 MB for one file): its size and the limit are said, and Back up is off', async () => {
    let reads = 0;
    const read = async () => (reads++, new ArrayBuffer(3));
    const v = new CardView({ profile: null, picked: { name: 'SD', files: [file('A.WAV', 4100 * 1048576, read)], failed: [] } }, ctx);
    document.body.replaceChildren(v.el);
    await v.init();
    expect(v.el.textContent).toContain('This folder holds 4100 MB; a card backup of its files can hold up to 4094 MB.');
    // The result of the user's pick: focus goes to its heading, which reads it.
    expect(document.activeElement!.textContent).toBe('This folder is too large');
    expect(document.activeElement!.classList.contains('mt-state-heading')).toBe(true);
    const btn = [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!;
    expect(btn.disabled).toBe(true);
    btn.click();
    expect(reads).toBe(0);
  });

  test('while reading: a named progress bar; the live region is not the per-file line', async () => {
    // The hash runs on the thread pool, outside the ticks counted below: answered at once, the reads end on ticks only.
    const digest = vi.spyOn(globalThis.crypto.subtle, 'digest').mockResolvedValue(new ArrayBuffer(32));
    onTestFinished(() => digest.mockRestore());
    let release: (b: ArrayBuffer) => void = () => {};
    const pending = new Promise<ArrayBuffer>((r) => (release = r));
    // F05 and F06 hang; the other reads go on beside them, so 18 of 20 end, in whatever order the pool finishes them.
    const files = Array.from({ length: 20 }, (_, i) => file(`F${String(i).padStart(2, '0')}.PRM`, 3, () => (i === 5 || i === 6 ? pending : Promise.resolve(new ArrayBuffer(3)))));
    const v = new CardView({ profile: null, picked: { name: 'SD', files, failed: [] } }, ctx, () => 0);
    await v.init();
    [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!.click();
    const at18 = '18 of 20 files · 54 bytes of 60 bytes · ';
    for (let i = 0; i < 100 && !v.el.textContent!.includes(at18); i++) await new Promise((r) => setTimeout(r, 0));
    // By bytes: 18 files of 3 bytes read, of 60.
    expect(v.el.querySelector('progress')!.getAttribute('aria-label')).toBe('Read so far');
    expect([v.el.querySelector('progress')!.value, v.el.querySelector('progress')!.max]).toEqual([54, 60]);
    const live = [...v.el.querySelectorAll('[aria-live]')].filter((e) => e.closest('.progress'));
    // One live line. 10 % of 20 files is 2, so it speaks at 1, 3, … 17 files read; at 18 it still says 17.
    expect(live).toHaveLength(1);
    expect(live[0]!.textContent).toBe('17 of 20 files read');
    // The line names the file read last: any of the 18, never a hanging one.
    expect(v.el.textContent).toMatch(/18 of 20 files · 54 bytes of 60 bytes · F(0[0-47-9]|1\d)\.PRM/);
    release(new ArrayBuffer(3));
    v.dispose();
  });

  test('a big file being read moves the bar by its bytes, at most every 250 ms of the clock given; what is spoken waits for whole files', async () => {
    let t = 0;
    let feed: ReadableStreamDefaultController<Uint8Array> | null = null;
    const big = new File([], 'BIG.WAV');
    Object.defineProperty(big, 'size', { value: 4_000_000 });
    Object.assign(big, { stream: () => new ReadableStream<Uint8Array>({ start: (c) => void (feed = c) }) });
    const v = new CardView({ profile: null, picked: { name: 'SD', files: [{ path: 'BIG.WAV', file: big }], failed: [] } }, ctx, () => t);
    await v.init();
    [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!.click();
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    };
    await settle();
    const bar = () => v.el.querySelector('progress')!;
    // 1 MB at 100 ms: too soon, nothing shown yet. 1 MB more at 300 ms: 2,000,000 of 4,000,000 bytes, 1.91 of 3.81 MiB.
    t = 100;
    feed!.enqueue(new Uint8Array(1_000_000));
    await settle();
    expect(bar().value).toBe(0);
    t = 300;
    feed!.enqueue(new Uint8Array(1_000_000));
    await settle();
    expect([bar().value, bar().max]).toEqual([2_000_000, 4_000_000]);
    expect(v.el.querySelector('.progress')!.textContent).toContain('0 of 1 files · 1.9 MB of 3.8 MB · BIG.WAV');
    const live = [...v.el.querySelectorAll('[aria-live]')].find((e) => e.closest('.progress'))!;
    expect(live.textContent).toBe('');
    v.dispose();
  });
});

/** A stripped-down card device: one recipe folder (SYNTHS), a checklist and route notes, two of them TODO notes. */
function cardProfile(): DeviceProfile {
  const p = testProfile(8);
  p.storage = {
    item_types: [{ type: 'sound', slots: 8 }],
    checklist: ['Power the device off before you take the card out.', '  todo: check the boot menu wording'],
    routes: [
      {
        type: 'files',
        items: ['sound'],
        level: 'keep',
        notes: ['TODO: verify exported single patterns and kits.', 'The card holds SYNTHS at its top.', 'Todo check FAT32 only'],
        file_storage_recipes: { sound: { folder: 'SYNTHS', file: 'SYNT{slot:3}.XML' } },
      },
    ],
  } as DeviceProfile['storage'];
  return p;
}

/** jsdom's File has no stream, so the bytes are given as the browser's would be. */
const textFile = (path: string, s: string): TreeFile => {
  const bytes = new TextEncoder().encode(s);
  return { path, file: Object.assign(new File([bytes], path.split('/').pop()!), { stream: () => streamOf(async () => bytes.slice().buffer) }) };
};

describe('card screen: profile notes and unreadable parts', () => {
  beforeEach(() => installFakeIndexedDB());

  test('"Before you start" leaves out notes starting with TODO, whatever the case and leading spaces', async () => {
    const v = new CardView({ profile: cardProfile(), picked: { name: 'CARD', files: [textFile('SYNTHS/SYNT001.XML', 'a')], failed: [] } }, ctx);
    await v.init();
    const items = [...v.el.querySelectorAll('.checklist li')].map((li) => li.textContent);
    expect(items).toEqual(['Power the device off before you take the card out.', 'The card holds SYNTHS at its top.']);
  });

  test('parts the browser could not read are named on opening, and the backup keeps them as not read, paths from the card root', async () => {
    // Picked one level up: everything is inside "Deluge card/", so the backup starts there, failed parts included.
    const picked = {
      name: 'Backups',
      files: [textFile('Deluge card/SYNTHS/SYNT001.XML', 'abc')],
      failed: [
        { path: 'Deluge card/SYNTHS/SYNT002.XML', error: 'NotReadableError' },
        { path: 'Deluge card/KITS/', error: 'NotAllowedError' },
      ],
    };
    const v = new CardView({ profile: cardProfile(), picked }, ctx);
    await v.init();
    expect(v.el.textContent).toContain(
      'The browser could not read 2 parts of the folder: Deluge card/SYNTHS/SYNT002.XML, Deluge card/KITS/. The backup lists them as not read; check the card and open it again to read them too.',
    );
    [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!.click();
    for (let i = 0; i < 200 && !v.el.querySelector('.result h3'); i++) await new Promise((r) => setTimeout(r, 0));
    expect(v.el.querySelector('.result h3')!.textContent).toBe('1 of 3 files backed up');
    const [saved] = (await listBackups()).entries;
    expect(saved!.manifest.files!.map((f) => f.path)).toEqual(['SYNTHS/SYNT001.XML']);
    expect(saved!.manifest.failedFiles).toEqual([
      { path: 'SYNTHS/SYNT002.XML', reason: 'it changed or went away while it was being read' },
      { path: 'KITS', reason: 'a folder that could not be listed: the browser was not allowed to read it' },
    ]);
  });
});

describe('a card backup in the library: files left out and folders not listed', () => {
  beforeEach(() => installFakeIndexedDB());
  const DEVICE = { profile: 'testcard', manufacturer: 'Acme', model: 'Cardbox' };
  const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const fileOf = (path: string) => ({ path, size: 3, sha256: SHA_ABC, file: `raw/files/${path}`, data: new Blob([new TextEncoder().encode('abc')]), digest: { sha256: SHA_ABC, crc32: 0x352441c2, size: 3 } });
  const locked = { path: 'LOCKED', reason: 'a folder that could not be listed: the browser was not allowed to read it' };

  test('the backup screen lists the files left out with why; compare shows them as left out, and a folder not listed as not read', async () => {
    const older = await saveBackup(
      makeFolderBackup({ created: '2026-11-14T10:00:00.000Z', device: DEVICE, folder: 'CARD', result: { files: [fileOf('KITS/kit1.xml'), fileOf('LOCKED/A.PRM')], failed: [], skipped: [] } }),
    );
    const newer = await saveBackup(
      makeFolderBackup({
        created: '2026-12-14T10:00:00.000Z',
        device: DEVICE,
        folder: 'CARD',
        result: { files: [fileOf('KITS/kit1.xml')], failed: [locked], skipped: [{ path: 'KITS/KIT1.XML', reason: 'case-clash', detail: CASE_CLASH_REASON }] },
      }),
    );
    const { el: view, exports } = await backupView(ctx, newer);
    // A card backup's Export menu (ui-conventions §8.5 #8): both items work; the page has no export buttons of its own.
    expect(exports!.map((i) => [i.label, i.why ?? null])).toEqual([
      ['Backup (.mtlib)', null],
      ['Backup as ZIP', null],
    ]);
    expect(view.querySelectorAll('button')).toHaveLength(0);
    expect(view.textContent).toContain('Folder CARD: 1 file, 3 bytes, 1 not read, 1 left out');
    expect(view.textContent).toContain(`Left out of this backupThese files were left out and are not in it: KITS/KIT1.XML (${CASE_CLASH_REASON}).`);
    // Part of a screen the user opened, read after its heading takes focus: no live region of its own.
    expect(view.querySelectorAll('[role="status"]')).toHaveLength(0);
    // Display only: not a file row.
    expect([...view.querySelectorAll('table td:first-child')].map((td) => td.textContent)).toEqual(['kit1.xml']);
    const cmp = await compareView(ctx, older, newer);
    expect(cmp.querySelector('.counts')!.textContent).toBe('0 changed, 0 added, 0 removed, 1 not read in one, 1 left out, 1 the same');
    const rows = [...cmp.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent).join(' '));
    expect(rows).toEqual(['KIT1.XML left out of the newer backup', 'A.PRM not read in the newer backup']);
  });
});

describe('a card backup made by #275 with a case clash among the files not read', () => {
  beforeEach(() => installFakeIndexedDB());
  const SHA_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  /** #275's reason for a clash, as git show 84cd855:apps/librarian/src/folder-backup.ts gives it. */
  const OLD_CLASH = 'another file here has the same name but for upper and lower case, which a memory card can’t tell apart';
  const EARLIER = 'This backup was made by an earlier version of the Librarian, which listed a file whose name differs from another’s only in capitals as not read. This version can’t open it: make the backup again from the card.';
  const manifest = (reason: string) => ({
    app: 'miditools',
    kind: 'device-backup',
    schemaVersion: 1,
    created: '2026-12-01T10:00:00.000Z',
    device: { profile: 'testcard', manufacturer: 'Acme', model: 'Cardbox' },
    route: 'files',
    note: '',
    tags: [],
    items: [],
    folder: 'CARD',
    files: [{ path: 'KITS/kit1.xml', size: 3, sha256: SHA_ABC, file: 'raw/files/KITS/kit1.xml' }],
    failedFiles: [{ path: 'KITS/KIT1.XML', reason }],
  });
  const zip = (m: unknown) => zipFiles([{ name: 'manifest.json', data: JSON.stringify(m) }, { name: 'raw/files/KITS/kit1.xml', data: new TextEncoder().encode('abc') }]);

  test('import says it was made by an earlier version; any other repeat is still damaged', async () => {
    await expect(readMtlib(await zip(manifest(OLD_CLASH)))).rejects.toThrow(EARLIER);
    await expect(readMtlib(await zip(manifest('it changed or went away while it was being read')))).rejects.toThrow(
      "This backup's manifest is damaged: file not read 1 repeats a path listed before it, ignoring case and Unicode form (KITS/KIT1.XML).",
    );
  });

  test('a #275 backup stopped before the clash (the clashing file recorded as stopped) is refused the same way', async () => {
    const stopped = 'not read: the backup was stopped first';
    // A.BIN read, a.bin stopped.
    await expect(readMtlib(await zip({ ...manifest(stopped), files: [{ path: 'KITS/kit1.xml', size: 3, sha256: SHA_ABC, file: 'raw/files/KITS/kit1.xml' }], failedFiles: [{ path: 'kits/KIT1.xml', reason: stopped }] }))).rejects.toThrow(EARLIER);
    // Both stopped.
    await expect(readMtlib(await zipFiles([{ name: 'manifest.json', data: JSON.stringify({ ...manifest(stopped), files: [], failedFiles: [{ path: 'A.BIN', reason: stopped }, { path: 'a.bin', reason: stopped }] }) }]))).rejects.toThrow(EARLIER);
  });

  test('in the library: a card record kept with base64 files (as #275 and later until this version did) is counted apart, and opening it says to back up again', async () => {
    const OLD_CARD = 'This card backup was saved by an earlier version of the Librarian, which kept its files in a way this version no longer reads. Make the backup again from the card.';
    await storePut('librarian', 'meta:old275', JSON.stringify({ schemaVersion: 1, manifest: manifest(OLD_CLASH) }));
    await storePut('librarian', 'raw:old275', JSON.stringify({ schemaVersion: 1, files: { 'raw/files/KITS/kit1.xml': 'YWJj' } }));
    const fine = { ...manifest(OLD_CLASH), failedFiles: undefined };
    await storePut('librarian', 'meta:oldfine', JSON.stringify({ schemaVersion: 1, manifest: fine }));
    await storePut('librarian', 'raw:oldfine', JSON.stringify({ schemaVersion: 1, files: { 'raw/files/KITS/kit1.xml': 'YWJj' } }));
    await storePut('librarian', 'meta:broken', JSON.stringify({ schemaVersion: 1, manifest: manifest('nope'), archive: true }));
    const list = await listBackups();
    expect([list.entries.length, list.oldCards, list.damaged]).toEqual([0, ['old275', 'oldfine'], 1]);
    expect(await loadBackup('old275')).toEqual({ problem: 'old-card' });
    expect(await loadBackup('oldfine')).toEqual({ problem: 'old-card' });
    const { el: view, exports } = await backupView(ctx, 'oldfine');
    expect(view.querySelector('h2')!.textContent).toBe('This backup can’t be opened');
    // Nothing to export: no Export menu.
    expect(exports).toBeNull();
    expect(view.textContent).toContain(OLD_CARD);
    const lib = await libraryView({ ...ctx, exportReminder: () => document.createElement('div') } as Ctx, () => {});
    expect(lib.textContent).toContain(
      '2 backups are not shown: card backups saved by an earlier version of the Librarian, which kept their files in a way this version no longer reads; make them again from the card.',
    );
  });

  test('the old card backups not shown can be deleted from that line, after "can’t be undone"; their meta and raw records go, the rest stays', async () => {
    await storePut('librarian', 'meta:old275', JSON.stringify({ schemaVersion: 1, manifest: manifest(OLD_CLASH) }));
    await storePut('librarian', 'raw:old275', JSON.stringify({ schemaVersion: 1, files: { 'raw/files/KITS/kit1.xml': 'YWJj' } }));
    await storePut('librarian', 'meta:broken', JSON.stringify({ schemaVersion: 1, manifest: manifest('nope'), archive: true }));
    let rerendered = 0;
    const lib = await libraryView({ ...ctx, exportReminder: () => document.createElement('div') } as Ctx, () => void rerendered++);
    const button = (name: string) => [...lib.querySelectorAll('button')].find((b) => b.textContent === name)!;
    button('Delete it…').click();
    expect(lib.textContent).toContain('Delete this backup? It can’t be undone.');
    expect(await storeKeys('librarian')).toEqual(['meta:broken', 'meta:old275', 'raw:old275']);
    button('Keep').click();
    button('Delete it…').click();
    button('Delete for good').click();
    for (let i = 0; i < 50 && !rerendered; i++) await new Promise((r) => setTimeout(r, 0));
    expect(rerendered).toBe(1);
    expect(await storeKeys('librarian')).toEqual(['meta:broken']);
  });

});
