// @vitest-environment jsdom
/**
 * The card screen: a folder over the size limit is refused before anything is read, saying its size and the limit;
 * during a backup the progress bar has a name and the line that speaks is not the one that changes per file.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import type { DeviceProfile, TreeFile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { CardView } from '../src/card-view';
import type { Ctx } from '../src/common';
import { CASE_CLASH_REASON, makeFolderBackup } from '../src/folder-backup';
import { listBackups, saveBackup } from '../src/library';
import { backupView, compareView } from '../src/library-view';
import { testProfile } from './helpers';

const ctx = { exportReminder: () => document.createElement('div') } as unknown as Ctx;
const file = (path: string, size: number, read: () => Promise<ArrayBuffer>): TreeFile => {
  const f = new File([new Uint8Array(3)], path);
  Object.defineProperty(f, 'size', { value: size });
  return { path, file: Object.assign(f, { arrayBuffer: read }) };
};

describe('card screen', () => {
  beforeEach(() => installFakeIndexedDB());

  test('a folder over 240 MB: its size and the limit are said, and Back up is off', async () => {
    let reads = 0;
    const read = async () => (reads++, new ArrayBuffer(3));
    const v = new CardView({ profile: null, picked: { name: 'SD', files: [file('A.WAV', 300 * 1048576, read)], failed: [] } }, ctx);
    await v.init();
    expect(v.el.textContent).toContain('This folder holds 300 MB; the Librarian keeps card backups up to 240 MB for now.');
    const btn = [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!;
    expect(btn.disabled).toBe(true);
    btn.click();
    expect(reads).toBe(0);
  });

  test('while reading: a named progress bar; the live region is not the per-file line', async () => {
    let release: (b: ArrayBuffer) => void = () => {};
    const pending = new Promise<ArrayBuffer>((r) => (release = r));
    const files = Array.from({ length: 20 }, (_, i) => file(`F${String(i).padStart(2, '0')}.PRM`, 3, () => (i === 5 ? pending : Promise.resolve(new ArrayBuffer(3)))));
    const v = new CardView({ profile: null, picked: { name: 'SD', files, failed: [] } }, ctx);
    await v.init();
    [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!.click();
    for (let i = 0; i < 50 && !v.el.textContent!.includes('Reading F05.PRM'); i++) await new Promise((r) => setTimeout(r, 0));
    expect(v.el.querySelector('progress')!.getAttribute('aria-label')).toBe('Files read');
    const live = [...v.el.querySelectorAll('[aria-live]')].filter((e) => e.closest('.progress'));
    // One live line. 10 % of 20 files is 2, so it speaks at files 1, 3 and 5; at file 6 it still says file 5.
    expect(live).toHaveLength(1);
    expect(live[0]!.textContent).toBe('Reading file 5 of 20');
    expect(v.el.textContent).toContain('Reading F05.PRM · 6 of 20');
    release(new ArrayBuffer(3));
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

/** jsdom's File has no arrayBuffer, so the bytes are given as the browser's would be. */
const textFile = (path: string, s: string): TreeFile => {
  const bytes = new TextEncoder().encode(s);
  return { path, file: Object.assign(new File([bytes], path.split('/').pop()!), { arrayBuffer: async () => bytes.slice().buffer }) };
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
    for (let i = 0; i < 200 && !v.el.querySelector('.result h2'); i++) await new Promise((r) => setTimeout(r, 0));
    expect(v.el.querySelector('.result h2')!.textContent).toBe('1 of 3 files backed up');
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
  const fileOf = (path: string) => ({ path, size: 3, sha256: SHA_ABC, file: `raw/files/${path}`, data: new TextEncoder().encode('abc') });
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
    const view = await backupView(ctx, newer);
    expect(view.textContent).toContain('Folder CARD: 1 file, 3 bytes, 1 not read, 1 left out');
    expect(view.textContent).toContain(`Left out of this backupThese files were left out and are not in it: KITS/KIT1.XML (${CASE_CLASH_REASON}).`);
    // Display only: not a file row.
    expect([...view.querySelectorAll('table td:first-child')].map((td) => td.textContent)).toEqual(['kit1.xml']);
    const cmp = await compareView(ctx, older, newer);
    expect(cmp.querySelector('.counts')!.textContent).toBe('0 changed, 0 added, 0 removed, 1 not read in one, 1 left out, 1 the same');
    const rows = [...cmp.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent).join(' '));
    expect(rows).toEqual(['KIT1.XML left out of the newer backup', 'A.PRM not read in the newer backup']);
  });
});
