// @vitest-environment jsdom
/**
 * Export all where it is started (the reminder's Export button): progress while the .mtlib files are hashed for the
 * ZIP, every part handed to the browser, and a failure said, never lost in a rejected promise.
 */
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { describe, expect, test } from 'vitest';
import { exportAllInto } from '../src/export-all';
import { makeFolderBackup } from '../src/folder-backup';
import type { Backup } from '../src/mtlib';

// jsdom's Blob can neither stream nor give its bytes: Node's Blob and File stand in for a browser's.
Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });

const MiB = 1048576;
const DEVICE = { profile: 'testcard', manufacturer: 'Acme', model: 'Cardbox' };
/** A card backup of one file of `size` zero bytes; its digest is not checked here, only its size is used. */
const card = (minute: number, size = 2_000_000): Backup =>
  makeFolderBackup({
    created: `2026-12-14T10:0${minute}:00.000Z`,
    device: DEVICE,
    folder: 'CARD',
    result: {
      files: [{ path: 'A.WAV', size, sha256: '0'.repeat(64), file: 'raw/files/A.WAV', data: new Blob([new Uint8Array(size)]), digest: { sha256: '0'.repeat(64), crc32: 0, size } }],
      failed: [],
      skipped: [],
    },
  });
/** Every text `note` shows, as it changes. */
function texts(note: HTMLElement): string[] {
  const seen: string[] = [];
  new MutationObserver(() => seen.push(note.textContent!)).observe(note, { subtree: true, childList: true, characterData: true });
  return seen;
}
const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('Export all', () => {
  test('one part: one click, progress while preparing, saved, then the export noted', async () => {
    const note = document.createElement('div');
    const seen = texts(note);
    const saved: string[] = [];
    let exported = 0;
    let t = 0;
    await exportAllInto(note, {
      backups: async () => [card(1), card(2)],
      // Every chunk a second later, so each one shows.
      now: () => (t += 1000),
      save: (_blob, name) => saved.push(name),
      exported: async () => void exported++,
    });
    await settle();
    expect(saved).toEqual(['Librarian backups.zip']);
    expect(seen).toContain('Preparing the export: 4.0 of 4.0 MB');
    expect(exported).toBe(1);
    expect(note.textContent).toBe('');
  });

  test('several parts: a button each, a part prepared only on its click, in any order; noted only after the last', async () => {
    const note = document.createElement('div');
    const seen = texts(note);
    const saved: [string, Blob][] = [];
    let exported = 0;
    let t = 0;
    const backups = [1, 2, 3, 4, 5].map((m) => card(m, 1_000_000));
    // Each .mtlib is about 1.0 MB: two fit in 2.5 MiB, three do not. Parts of 2, 2 and 1.
    await exportAllInto(note, {
      backups: async () => backups,
      now: () => (t += 1000),
      save: (blob, name) => saved.push([name, blob]),
      exported: async () => void exported++,
      maxBytes: 2.5 * MiB,
    });
    const buttons = () => [...note.querySelectorAll('button')];
    const status = () => note.querySelector('[role="status"]')!.textContent;
    expect(buttons().map((b) => [b.textContent, b.disabled])).toEqual([
      ['Download part 1 of 3', false],
      ['Download part 2 of 3', false],
      ['Download part 3 of 3', false],
    ]);
    expect(status()).toBe('The backups are too big for one download: download each of the 3 parts.');
    expect([saved, exported]).toEqual([[], 0]);

    buttons()[1]!.click();
    // While a part is prepared, no other can start.
    expect(buttons().map((b) => b.disabled)).toEqual([true, true, true]);
    await settle();
    expect(seen).toContain('The backups are too big for one download: download each of the 3 parts.Download part 1 of 3Download part 2 of 3Download part 3 of 3Preparing part 2 of 3: 2.0 of 2.0 MB');
    expect(saved.map(([n]) => n)).toEqual(['Librarian backups, part 2 of 3.zip']);
    expect(buttons().map((b) => [b.textContent, b.disabled])).toEqual([
      ['Download part 1 of 3', false],
      ['Download part 2 of 3 again', false],
      ['Download part 3 of 3', false],
    ]);
    expect([status(), exported]).toEqual(['1 of 3 parts downloaded.', 0]);

    // The last part holds one .mtlib: that file as it is.
    buttons()[2]!.click();
    await settle();
    expect(saved[1]![0]).toBe('Librarian backups, part 3 of 3 - Acme Cardbox 2026-12-14 10-05.mtlib');
    expect([status(), exported]).toEqual(['2 of 3 parts downloaded.', 0]);

    buttons()[0]!.click();
    await settle();
    expect(saved.map(([n]) => n)).toEqual(['Librarian backups, part 2 of 3.zip', 'Librarian backups, part 3 of 3 - Acme Cardbox 2026-12-14 10-05.mtlib', 'Librarian backups, part 1 of 3.zip']);
    expect([status(), exported]).toEqual(['All 3 parts downloaded.', 1]);

    // Again: another download, the export not noted twice.
    buttons()[0]!.click();
    await settle();
    expect([saved.length, status(), exported]).toEqual([4, 'All 3 parts downloaded.', 1]);
  });

  test('a failure is said where the export was started, nothing is noted as exported, and it never rejects', async () => {
    const note = document.createElement('div');
    let exported = 0;
    await expect(
      exportAllInto(note, {
        backups: async () => [card(1)],
        save: () => {
          throw new Error('The browser refused the download.');
        },
        exported: async () => void exported++,
      }),
    ).resolves.toBeUndefined();
    expect(exported).toBe(0);
    expect(note.querySelector('h2')!.textContent).toBe('The backups could not be exported');
    expect(note.textContent).toContain('The browser refused the download.');
  });
});
