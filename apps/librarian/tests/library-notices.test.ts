// @vitest-environment jsdom
/**
 * The Library's notices (ui-conventions §3.7): a failed export or a note that could not be saved is a notice, and the
 * next export or save that works ends that state, so it clears its notice. Expected texts by hand.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Notice } from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

/** Set to make the next write to storage fail, as a full or private-window store does. */
let failNextPut = false;
vi.mock('@miditools/core', async (original) => {
  const core = await original<typeof import('@miditools/core')>();
  return {
    ...core,
    storePut: (...a: Parameters<typeof core.storePut>) => {
      if (!failNextPut) return core.storePut(...a);
      failNextPut = false;
      return Promise.reject(new Error('The store refused the write.'));
    },
  };
});

const { saveBackup } = await import('../src/library');
const { makeBackup } = await import('../src/mtlib');
const { backupView, libraryView } = await import('../src/library-view');
type Ctx = import('../src/common').Ctx;

const flush = async () => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('Library notices', () => {
  beforeEach(() => {
    installFakeIndexedDB();
    failNextPut = false;
  });

  test('a failed export, then a failed note, each say so; the next one that works clears its notice', async () => {
    await saveBackup(
      await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' }, route: 'sysex', done: [{ type: 'program', slot: 1, name: 'X', data: new Uint8Array([1]), raw: new Uint8Array([0xf0, 0xf7]) }], failed: [] }),
    );
    const log: (Notice | string)[] = [];
    let exportFails = true;
    const ctx = {
      exportBackup: async () => {
        if (exportFails) throw new Error('The browser refused the download.');
      },
      exportReminder: () => document.createElement('div'),
      notify: (n: Notice) => void log.push(n),
      clearNotice: (id: string) => void log.push(`clear ${id}`),
    } as unknown as Ctx;
    const page = await libraryView(ctx, () => {});
    document.body.replaceChildren(page);
    const exportButton = [...page.querySelectorAll('button')].find((b) => b.textContent === 'Export .mtlib')!;

    exportButton.click();
    await flush();
    expect(log).toEqual([{ id: 'export-failed', kind: 'problem', state: 'This backup could not be exported.', text: 'The browser refused the download.' }]);
    exportFails = false;
    exportButton.click();
    await flush();
    expect(log.slice(1)).toEqual(['clear export-failed']);

    const note = page.querySelector<HTMLInputElement>('input[aria-label^="Note for backup"]')!;
    failNextPut = true;
    note.value = 'before the gig';
    note.dispatchEvent(new Event('change'));
    await flush();
    // Each row's note has its own notice, so another row's save can't clear it.
    const id = (log[2] as { id: string }).id;
    expect(id).toMatch(/^save-failed:.+:note$/);
    expect(log.slice(2)).toEqual([{ id, kind: 'problem', state: 'The note could not be saved.', text: 'The store refused the write.' }]);
    note.value = 'before the gig, again';
    note.dispatchEvent(new Event('change'));
    await flush();
    expect(log.slice(3)).toEqual([`clear ${id}`]);
    document.body.replaceChildren();
  });

  test('an export that fails the same way twice is said again: each failure follows a press', async () => {
    await saveBackup(
      await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' }, route: 'sysex', done: [{ type: 'program', slot: 1, name: 'X', data: new Uint8Array([1]), raw: new Uint8Array([0xf0, 0xf7]) }], failed: [] }),
    );
    const log: unknown[] = [];
    const ctx = {
      exportBackup: async () => {
        throw new Error('The browser refused the download.');
      },
      exportReminder: () => document.createElement('div'),
      notify: (n: Notice, o?: unknown) => void log.push([n.id, o]),
      clearNotice: (id: string) => void log.push(`clear ${id}`),
    } as unknown as Ctx;
    const page = await libraryView(ctx, () => {});
    document.body.replaceChildren(page);
    const exportButton = [...page.querySelectorAll('button')].find((b) => b.textContent === 'Export .mtlib')!;
    exportButton.click();
    await flush();
    exportButton.click();
    await flush();
    expect(log).toEqual([
      ['export-failed', { again: true }],
      ['export-failed', { again: true }],
    ]);
    document.body.replaceChildren();
  });

  test('a MIDI backup’s Export menu: Backup (.mtlib) says when it failed and clears that; Backup as ZIP is off, saying why', async () => {
    const id = await saveBackup(
      await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { profile: 'testbox', manufacturer: 'Acme', model: 'Testbox' }, route: 'sysex', done: [{ type: 'program', slot: 1, name: 'X', data: new Uint8Array([1]), raw: new Uint8Array([0xf0, 0xf7]) }], failed: [] }),
    );
    const log: (Notice | string)[] = [];
    let exportFails = true;
    const ctx = {
      exportBackup: async () => {
        if (exportFails) throw new Error('The browser refused the download.');
      },
      profileFor: async () => null,
      notify: (n: Notice) => void log.push(n),
      clearNotice: (id: string) => void log.push(`clear ${id}`),
    } as unknown as Ctx;
    const { el, exports } = await backupView(ctx, id);
    expect(el.querySelectorAll('button')).toHaveLength(0);
    expect(exports!.map((i) => [i.label, i.why ?? null])).toEqual([
      ['Backup (.mtlib)', null],
      ['Backup as ZIP', 'Only a backup of a card or drive folder has files to put in a ZIP.'],
    ]);
    await exports![0]!.run!();
    expect(log).toEqual([{ id: 'export-failed', kind: 'problem', state: 'This backup could not be exported.', text: 'The browser refused the download.' }]);
    exportFails = false;
    await exports![0]!.run!();
    expect(log.slice(1)).toEqual(['clear export-failed']);
  });
});

// Nothing holds an import at a known point yet, so leaving the Library mid-import can only be reached by timing.
test.todo('an import that finishes after the user left the Library redraws nothing: a backup started meanwhile goes on');
