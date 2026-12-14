// @vitest-environment jsdom
/**
 * The card screen: a folder over the size limit is refused before anything is read, saying its size and the limit;
 * during a backup the progress bar has a name and the line that speaks is not the one that changes per file.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import type { TreeFile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { CardView } from '../src/card-view';
import type { Ctx } from '../src/common';

const ctx = { exportReminder: () => document.createElement('div') } as unknown as Ctx;
const file = (path: string, size: number, read: () => Promise<ArrayBuffer>): TreeFile => {
  const f = new File([new Uint8Array(3)], path);
  Object.defineProperty(f, 'size', { value: size });
  return { path, file: Object.assign(f, { arrayBuffer: read }) };
};

describe('card screen', () => {
  beforeEach(() => installFakeIndexedDB());

  test('a folder over 256 MB: its size and the limit are said, and Back up is off', async () => {
    let reads = 0;
    const read = async () => (reads++, new ArrayBuffer(3));
    const v = new CardView({ profile: null, picked: { name: 'SD', files: [file('A.WAV', 300 * 1048576, read)] } }, ctx);
    await v.init();
    expect(v.el.textContent).toContain('This folder holds 300 MB; the Librarian keeps card backups up to 256 MB for now.');
    const btn = [...v.el.querySelectorAll('button')].find((b) => b.textContent === 'Back up this folder')!;
    expect(btn.disabled).toBe(true);
    btn.click();
    expect(reads).toBe(0);
  });

  test('while reading: a named progress bar; the live region is not the per-file line', async () => {
    let release: (b: ArrayBuffer) => void = () => {};
    const pending = new Promise<ArrayBuffer>((r) => (release = r));
    const files = Array.from({ length: 20 }, (_, i) => file(`F${String(i).padStart(2, '0')}.PRM`, 3, () => (i === 5 ? pending : Promise.resolve(new ArrayBuffer(3)))));
    const v = new CardView({ profile: null, picked: { name: 'SD', files } }, ctx);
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
