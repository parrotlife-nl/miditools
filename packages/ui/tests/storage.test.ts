// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storeKeys, storePut } from '@miditools/core';
import { exportReminderBanner, formatBytes, mountStorageView } from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

/** Lets the view's IndexedDB reads (fake: microtasks) and re-renders settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

function stubStorage(s: Partial<StorageManager> | undefined) {
  Object.defineProperty(navigator, 'storage', { value: s, configurable: true });
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined;

beforeEach(() => {
  installFakeIndexedDB();
  document.body.innerHTML = '';
});
afterEach(() => stubStorage(undefined));
const names = (root: ParentNode) => [...root.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-label')]);

describe('storage view', () => {
  it('formats sizes in plain units', () => {
    expect(formatBytes(0)).toBe('0 bytes');
    expect(formatBytes(1)).toBe('1 byte');
    expect(formatBytes(2)).toBe('2 bytes');
    expect(formatBytes(1023)).toBe('1023 bytes');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(12 * 1024 * 1024)).toBe('12 MB');
  });

  it('shows space per tool and the browser figures', async () => {
    stubStorage({ estimate: async () => ({ usage: 2048, quota: 1024 ** 3 }), persisted: async () => false, persist: async () => true });
    await storePut('timing', 'run:1', 'x'.repeat(1536));
    await storePut('score', 'current', 'abc');
    const el = document.body.appendChild(document.createElement('div'));
    mountStorageView(el);
    await settle();
    const rows = [...el.querySelectorAll('.mt-storage-row')].map((r) => r.textContent);
    expect(rows).toEqual(['Score3 bytesDelete…', 'Timing1.5 KBDelete…']);
    // Two "Delete…" buttons, each named for its own tool's data.
    expect([...el.querySelectorAll('.mt-storage-row button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Delete your Score projects…',
      'Delete your Timing runs…',
    ]);
    expect(el.textContent).toContain('2.0 KB');
    expect(el.textContent).toContain('1.0 GB');
    expect(button(el, 'Keep my data')).toBeTruthy();
  });

  it('never shows a total below what the tools store, though the estimate lags behind writes', async () => {
    // The browser still reports 100 bytes while the tools hold 1536 + 3000 bytes: the total is 4536 bytes, 4.4 KB.
    stubStorage({ estimate: async () => ({ usage: 100, quota: 1024 ** 3 }), persisted: async () => true });
    await storePut('timing', 'run:1', 'x'.repeat(1536));
    await storePut('score', 'current', 'y'.repeat(3000));
    const el = document.body.appendChild(document.createElement('div'));
    // One tool's view still counts every tool in the total.
    mountStorageView(el, { ns: 'timing' });
    await settle();
    expect(el.querySelector('.mt-storage-browser')!.textContent).toBe('All Miditools together use 4.4 KB of the 1.0 GB this browser allows.The browser keeps this data until you clear it yourself.');
  });

  it("names Analyzer's takes and the Librarian's backups (ui-conventions §7.3, §8.0 #10)", async () => {
    await storePut('analyzer', 'autosave', '{}');
    await storePut('librarian', 'backup:1', '{}');
    const el = document.body.appendChild(document.createElement('div'));
    mountStorageView(el);
    await settle();
    expect([...el.querySelectorAll('.mt-storage-row button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Delete your Analyzer takes…',
      'Delete your Librarian backups…',
    ]);
    const banner = document.body.appendChild(document.createElement('div'));
    exportReminderBanner(banner, 'librarian', () => {});
    await settle();
    expect(banner.textContent).toContain('Your Librarian backups are only in this browser.');
  });

  it('names the shelf row in a sentence, like the tool rows', async () => {
    await storePut('shelf', 'index', '{}');
    const el = document.body.appendChild(document.createElement('div'));
    mountStorageView(el);
    await settle();
    expect(names(el.querySelector('[data-ns="shelf"]')!)).toEqual([['Delete…', 'Delete the files on the shared shelf…']]);
    button(el, 'Delete…')!.click();
    await settle();
    expect(names(el.querySelector('.mt-storage-confirm')!)).toEqual([
      ['Delete', 'Delete the files on the shared shelf now'],
      ['Keep', 'Keep the files on the shared shelf'],
    ]);
  });

  it('asks before deleting, names what will be lost, and deletes only that tool', async () => {
    await storePut('timing', 'run:1', '{}');
    await storePut('score', 'current', '{}');
    const el = document.body.appendChild(document.createElement('div'));
    const onDeleted = vi.fn();
    mountStorageView(el, { onDeleted });
    await settle();
    button(el.querySelector('[data-ns="timing"]')!, 'Delete…')!.click();
    await settle();
    expect(await storeKeys('timing')).toEqual(['run:1']);
    expect(el.querySelector('.mt-storage-confirm')!.textContent).toContain('Your Timing runs');
    // Each accessible name starts with the button's visible text (WCAG 2.5.3, label in name).
    expect(names(el.querySelector('.mt-storage-confirm')!)).toEqual([
      ['Delete', 'Delete your Timing runs now'],
      ['Keep', 'Keep your Timing runs'],
    ]);
    button(el, 'Keep')!.click();
    await settle();
    expect(el.querySelector('.mt-storage-confirm')).toBeNull();
    expect(await storeKeys('timing')).toEqual(['run:1']);
    button(el.querySelector('[data-ns="timing"]')!, 'Delete…')!.click();
    await settle();
    button(el, 'Delete')!.click();
    await settle();
    expect(await storeKeys('timing')).toEqual([]);
    expect(await storeKeys('score')).toEqual(['current']);
    expect(onDeleted).toHaveBeenCalledWith('timing');
    expect(el.querySelector('[data-ns="timing"]')).toBeNull();
  });

  it('shows one tool only when asked, and says when the browser has no figures', async () => {
    await storePut('score', 'current', '{}');
    const el = document.body.appendChild(document.createElement('div'));
    mountStorageView(el, { ns: 'timing' });
    await settle();
    expect(el.querySelectorAll('.mt-storage-row')).toHaveLength(0);
    expect(el.textContent).not.toContain('Score');
    expect(el.textContent).toContain('Nothing saved yet.');
    expect(el.textContent).toContain("doesn't say how much space");
  });
});

describe('export reminder banner', () => {
  it('shows when due, and hides after an export the tool records', async () => {
    const { noteExport } = await import('@miditools/core');
    await storePut('timing', 'run:1', '{}');
    const el = document.body.appendChild(document.createElement('div'));
    const onExport = vi.fn(() => noteExport('timing'));
    exportReminderBanner(el, 'timing', onExport);
    await settle();
    expect(el.textContent).toContain('Your Timing runs are only in this browser.');
    button(el, 'Export')!.click();
    await settle();
    expect(onExport).toHaveBeenCalledOnce();
    expect(el.textContent).toBe('');
  });

  it('stays hidden when nothing is saved, and Not now hides it', async () => {
    const el = document.body.appendChild(document.createElement('div'));
    const b = exportReminderBanner(el, 'timing', () => {});
    await settle();
    expect(el.textContent).toBe('');
    await storePut('timing', 'run:1', '{}');
    expect(await b.refresh()).toBe(true);
    button(el, 'Not now')!.click();
    await settle();
    expect(el.textContent).toBe('');
  });
});
