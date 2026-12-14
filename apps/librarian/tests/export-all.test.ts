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
/** A card backup of one file of 2,000,000 zero bytes; its digest is not checked here, only its size is used. */
const card = (minute: number): Backup =>
  makeFolderBackup({
    created: `2026-12-14T10:0${minute}:00.000Z`,
    device: DEVICE,
    folder: 'CARD',
    result: {
      files: [{ path: 'A.WAV', size: 2_000_000, sha256: '0'.repeat(64), file: 'raw/files/A.WAV', data: new Blob([new Uint8Array(2_000_000)]), digest: { sha256: '0'.repeat(64), crc32: 0, size: 2_000_000 } }],
      failed: [],
      skipped: [],
    },
  });

describe('Export all', () => {
  test('progress while preparing, each part saved in order, then the export noted and the parts named', async () => {
    const note = document.createElement('div');
    const saved: [string, string][] = [];
    let exported = 0;
    let t = 0;
    await exportAllInto(note, {
      backups: async () => [card(1), card(2)],
      // Every chunk a second later, so each one shows; at each save, what the line said.
      now: () => (t += 1000),
      save: (_blob, name) => saved.push([name, note.textContent!]),
      exported: async () => void exported++,
      // Room for one .mtlib (about 2 MB) a ZIP: two parts.
      maxBytes: 3 * MiB,
    });
    expect(saved).toEqual([
      ['Librarian backups, part 1 of 2.zip', 'Preparing the export: 2.0 of 4.0 MB'],
      ['Librarian backups, part 2 of 2.zip', 'Preparing the export: 4.0 of 4.0 MB'],
    ]);
    expect(exported).toBe(1);
    expect(note.textContent).toBe('Exported in 2 downloads: Librarian backups, part 1 of 2.zip, Librarian backups, part 2 of 2.zip.');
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
