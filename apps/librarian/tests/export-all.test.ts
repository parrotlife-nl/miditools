// @vitest-environment jsdom
/**
 * Export all where it is started (the reminder's Export button): progress while the .mtlib files are hashed for the
 * ZIP, every part handed to the browser, and a failure said, never lost in a rejected promise.
 */
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { describe, expect, test, vi } from 'vitest';

/** Set to make core's crc32Blob fail once, as a browser does when a stored file can't be read. */
let failNextCrc = false;
vi.mock('@miditools/core', async (original) => {
  const core = await original<typeof import('@miditools/core')>();
  return {
    ...core,
    crc32Blob: (blob: Blob, o?: Parameters<typeof core.crc32Blob>[1]) => {
      if (!failNextCrc) return core.crc32Blob(blob, o);
      failNextCrc = false;
      return Promise.reject(new DOMException('gone', 'NotReadableError'));
    },
  };
});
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
  test('one backup: saved at once, inside the Export click, and noted; no button', async () => {
    const note = document.createElement('div');
    const saved: string[] = [];
    let exported = 0;
    await exportAllInto(note, { backups: async () => [card(1)], save: (_b, name) => saved.push(name), exported: async () => void exported++ });
    expect([saved, exported, note.querySelectorAll('button').length]).toEqual([['Acme Cardbox 2026-12-14 10-01.mtlib'], 1, 0]);
  });

  test('one ZIP part: Prepare (with progress), then Download saves inside that click; noted after it', async () => {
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
    const button = () => note.querySelector('button')!;
    const status = () => note.querySelector('[role="status"]')!.textContent;
    expect([button().textContent, button().disabled, status(), saved]).toEqual(['Prepare the export', false, 'Prepare the export, then download it.', []]);
    button().click();
    expect(button().disabled).toBe(true);
    await settle();
    expect(seen.some((x) => x.includes('Preparing the export: 3.8 MB of 3.8 MB'))).toBe(true);
    expect([button().textContent, button().disabled, status(), saved, exported]).toEqual(['Download the export', false, 'The export is ready: download it.', [], 0]);
    button().click();
    // Synchronously, before any microtask: the save comes from the click itself.
    expect(saved).toEqual(['Librarian backups.zip']);
    await settle();
    expect([button().textContent, status(), exported]).toEqual(['Prepare the export again', 'The export was downloaded.', 1]);
  });

  test('several parts: a ZIP part takes Prepare then Download, a lone .mtlib one click; each save inside its click; noted only after the last', async () => {
    const note = document.createElement('div');
    const seen = texts(note);
    const saved: string[] = [];
    let exported = 0;
    let t = 0;
    const backups = [1, 2, 3, 4, 5].map((m) => card(m, 1_000_000));
    // Each .mtlib is about 1.0 MB: two fit in 2.5 MiB, three do not. Parts of 2, 2 and 1.
    await exportAllInto(note, {
      backups: async () => backups,
      now: () => (t += 1000),
      save: (_blob, name) => saved.push(name),
      exported: async () => void exported++,
      maxBytes: 2.5 * MiB,
    });
    const buttons = () => [...note.querySelectorAll('button')].map((b) => [b.textContent, b.disabled]);
    const click = (i: number) => note.querySelectorAll('button')[i]!.click();
    const status = () => note.querySelector('[role="status"]')!.textContent;
    expect(buttons()).toEqual([
      ['Prepare part 1 of 3', false],
      ['Prepare part 2 of 3', false],
      ['Download part 3 of 3', false],
    ]);
    expect([status(), saved, exported]).toEqual(['The backups are too big for one download: download each of the 3 parts.', [], 0]);

    click(1);
    expect(buttons().map(([, d]) => d)).toEqual([true, true, true]);
    await settle();
    expect(seen.some((x) => x.includes('Preparing part 2 of 3: 1.9 MB of 1.9 MB'))).toBe(true);
    // Prepared, not downloaded: nothing saved or counted yet.
    expect(buttons()).toEqual([
      ['Prepare part 1 of 3', false],
      ['Download part 2 of 3', false],
      ['Download part 3 of 3', false],
    ]);
    expect([status(), saved, exported]).toEqual(['Part 2 of 3 is ready: download it.', [], 0]);
    click(1);
    expect(saved).toEqual(['Librarian backups, part 2 of 3.zip']);
    expect([buttons()[1], status()]).toEqual([['Prepare part 2 of 3 again', false], '1 of 3 parts downloaded.']);

    // The lone .mtlib: one click, saved within it.
    click(2);
    expect(saved[1]).toBe('Librarian backups, part 3 of 3 - Acme Cardbox 2026-12-14 10-05.mtlib');
    expect([buttons()[2], status(), exported]).toEqual([['Download part 3 of 3 again', false], '2 of 3 parts downloaded.', 0]);

    click(0);
    await settle();
    // Ready, and the count of what was downloaded still in sight.
    expect([saved.length, exported, status()]).toEqual([2, 0, 'Part 1 of 3 is ready: download it. 2 of 3 parts downloaded.']);
    click(0);
    expect(saved[2]).toBe('Librarian backups, part 1 of 3.zip');
    await settle();
    expect([status(), exported]).toEqual(['All 3 parts downloaded.', 1]);

    // Again: another download, the export not noted twice.
    click(2);
    await settle();
    expect([saved.length, status(), exported]).toEqual([4, 'All 3 parts downloaded.', 1]);
  });

  test('a prepared part takes focus to its Download button, unless focus went elsewhere on the page meanwhile', async () => {
    const note = document.createElement('div');
    const other = document.createElement('input');
    document.body.replaceChildren(note, other);
    await exportAllInto(note, { backups: async () => [card(1), card(2)], save: () => {}, exported: async () => {} });
    const button = note.querySelector('button')!;
    button.focus();
    button.click();
    // A browser drops focus from a button it disables, to the page; jsdom keeps it (and won't blur a disabled button),
    // so focus is sent to the page here by way of the other field.
    other.focus();
    other.blur();
    expect(document.activeElement).toBe(document.body);
    await settle();
    expect(button.textContent).toBe('Download the export');
    expect(document.activeElement).toBe(button);

    button.click();
    button.focus();
    button.click(); // Prepare again
    other.focus();
    await settle();
    expect(button.textContent).toBe('Download the export again');
    expect(document.activeElement).toBe(other);
    document.body.replaceChildren();
  });

  test('a part that fails to be prepared says so and gives focus back to its Prepare button', async () => {
    const note = document.createElement('div');
    const other = document.createElement('input');
    document.body.replaceChildren(note, other);
    await exportAllInto(note, { backups: async () => [card(1), card(2)], save: () => {}, exported: async () => {} });
    const button = note.querySelector('button')!;
    failNextCrc = true;
    button.focus();
    button.click();
    // As above: jsdom keeps focus on a disabled button, so focus goes to the page by way of the other field.
    other.focus();
    other.blur();
    expect(document.activeElement).toBe(document.body);
    await settle();
    expect([button.textContent, button.disabled, document.activeElement === button]).toEqual(['Prepare the export', false, true]);
    expect(note.querySelector('h3')!.textContent).toBe('The export could not be prepared');
    document.body.replaceChildren();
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
    expect(note.querySelector('h3')!.textContent).toBe('The backups could not be exported');
    expect(note.textContent).toContain('The browser refused the download.');
  });
});
