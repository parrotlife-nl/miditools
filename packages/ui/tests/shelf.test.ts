// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shelfList, shelfPut, storePut, type ShelfEntry } from '@miditools/core';
import { mountShelf, putOnShelfButton, type ShelfView } from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

const smf = (extra: number[] = []) =>
  new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0x00, 0xff, 0x2f, 0x00, ...extra]);

const views: ShelfView[] = [];
let el: HTMLElement;
beforeEach(() => {
  installFakeIndexedDB();
  el = document.createElement('div');
  document.body.replaceChildren(el);
});
afterEach(() => {
  views.splice(0).forEach((v) => v.destroy());
});

const mount = (opts: Partial<Parameters<typeof mountShelf>[1]> = {}) => {
  const v = mountShelf(el, { onOpen: () => {}, ...opts });
  views.push(v);
  return v;
};
const rows = () => [...el.querySelectorAll<HTMLLIElement>('.mt-shelf-row')];
const button = (root: ParentNode, text: string) => {
  const b = [...root.querySelectorAll('button')].find((x) => x.textContent === text);
  if (!b) throw new Error(`no button ${text}`);
  return b;
};
const message = () => el.querySelector('.mt-shelf-message')!;

describe('shelf panel', () => {
  it('says the shelf is empty in plain words', async () => {
    mount();
    await vi.waitFor(() => expect(message().textContent).toMatch(/The shelf is empty/));
    expect(rows()).toHaveLength(0);
  });

  it('lists name, source tool, date, device, slot and size, newest first', async () => {
    await shelfPut({ name: 'Older', source: 'score', data: smf() });
    await shelfPut({ name: 'A01 kit', source: 'librarian', data: smf([1, 2]), device: { profile: 'tr8s', alias: 'Studio TR' }, slot: 'A01' });
    mount();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const [first, second] = rows();
    expect(first!.querySelector('.mt-shelf-name')!.textContent).toBe('A01 kit');
    expect(first!.querySelector('.mt-shelf-facts')!.textContent).toMatch(/^Librarian · .+ · Studio TR · slot A01 · 28 bytes$/);
    expect(second!.querySelector('.mt-shelf-facts')!.textContent).toMatch(/^Score · .+ · 26 bytes$/);
    expect(message().hasAttribute('hidden')).toBe(true);
  });

  it('opens a file with its exact bytes', async () => {
    const data = smf([9, 8, 7]);
    await shelfPut({ name: 'Take 1', source: 'practice', data });
    const opened: [ShelfEntry, Uint8Array][] = [];
    mount({ onOpen: (e, d) => opened.push([e, d]) });
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    button(el, 'Open').click();
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]![0].name).toBe('Take 1');
    expect(opened[0]![1]).toEqual(data);
  });

  it('asks inline before removing, and Keep leaves the file', async () => {
    await shelfPut({ name: 'Keep me', source: 'toolbox', data: smf() });
    mount();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    button(el, 'Remove').click();
    expect(el.textContent).toContain('Remove from the shelf?');
    expect(document.querySelector('dialog')).toBeNull();
    button(el, 'Keep').click();
    expect(el.textContent).not.toContain('Remove from the shelf?');
    expect(await shelfList()).toHaveLength(1);

    button(el, 'Remove').click();
    expect(await shelfList()).toHaveLength(1);
    button(el, 'Remove').click();
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(await shelfList()).toEqual([]);
    expect(message().textContent).toMatch(/The shelf is empty/);
  });

  it('renames inline', async () => {
    await shelfPut({ name: 'Old name', source: 'analyzer', data: smf() });
    mount();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    button(el, 'Rename').click();
    const input = el.querySelector<HTMLInputElement>('.mt-shelf-input')!;
    input.value = 'New name';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(el.querySelector('.mt-shelf-name')?.textContent).toBe('New name'));
    expect((await shelfList())[0]!.name).toBe('New name');
  });

  it('names every button for its file and keeps focus where the user is', async () => {
    await shelfPut({ name: 'First', source: 'toolbox', data: smf() });
    await shelfPut({ name: 'Second', source: 'score', data: smf() });
    mount();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const labels = [...rows()[0]!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual(['Open Second', 'Rename Second', 'Remove Second']);

    // Remove asks, with Keep focused; Keep puts focus back on that row's Remove.
    button(rows()[0]!, 'Remove').click();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Keep Second');
    button(rows()[0]!, 'Keep').click();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Second');

    // Renaming ends on that row's Rename button.
    button(rows()[0]!, 'Rename').click();
    const input = el.querySelector<HTMLInputElement>('.mt-shelf-input')!;
    input.value = 'Second, renamed';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Rename Second, renamed'));

    // Removing moves focus to the next file's Open.
    button(rows()[0]!, 'Remove').click();
    button(rows()[0]!, 'Remove').click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Open First');
  });

  it('refreshes when the shelf changes and applies the filter', async () => {
    mount({ filter: (e) => e.source === 'librarian' });
    await vi.waitFor(() => expect(message().textContent).toMatch(/No files on the shelf that this tool can open/));
    await shelfPut({ name: 'Score file', source: 'score', data: smf() });
    await shelfPut({ name: 'Device file', source: 'librarian', data: smf(), device: { profile: 'tr8' } });
    await vi.waitFor(() => expect(rows().map((r) => r.querySelector('.mt-shelf-name')!.textContent)).toEqual(['Device file']));
  });

  it('shows a refused shelf as a message', async () => {
    await storePut('shelf', 'index', JSON.stringify({ app: 'miditools', kind: 'shelf-index', schemaVersion: 2, entries: [] }));
    mount();
    await vi.waitFor(() => expect(message().textContent).toMatch(/another version of Miditools/));
  });
});

describe('put on shelf button', () => {
  it('reports through say() instead of a span when given one, with a custom label', async () => {
    const said: [string, boolean][] = [];
    const b = putOnShelfButton(el, () => ({ name: 'Groove', source: 'toolbox', data: smf() }), { label: 'Shelve', say: (t, e) => said.push([t, e]) });
    expect(b.textContent).toBe('Shelve');
    expect(el.querySelector('.mt-shelf-status')).toBeNull();
    expect(el.children).toHaveLength(1);
    b.click();
    await vi.waitFor(() => expect(said).toEqual([['"Groove" is on the shelf.', false]]));
    const bad = putOnShelfButton(el, () => ({ name: 'Not MIDI', source: 'toolbox', data: new Uint8Array(20) }), { say: (t, e) => said.push([t, e]) });
    bad.click();
    await vi.waitFor(() => expect(said).toHaveLength(2));
    expect(said[1]![1]).toBe(true);
    expect(said[1]![0]).toMatch(/MIDI/);
  });

  it('puts the file and confirms in plain words', async () => {
    const b = putOnShelfButton(el, () => ({ name: 'Groove', source: 'toolbox', data: smf() }));
    b.click();
    await vi.waitFor(() => expect(el.querySelector('.mt-shelf-status')!.textContent).toBe('"Groove" is on the shelf.'));
    expect((await shelfList()).map((e) => e.name)).toEqual(['Groove']);
  });

  it('says why a file was refused', async () => {
    putOnShelfButton(el, () => ({ name: 'Not MIDI', source: 'toolbox', data: new Uint8Array(20) })).click();
    await vi.waitFor(() => expect(el.querySelector('.mt-shelf-status')!.textContent).toMatch(/Only MIDI files can go on the shelf/));
  });
});
