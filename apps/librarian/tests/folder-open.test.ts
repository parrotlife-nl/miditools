// @vitest-environment jsdom
/**
 * The Devices screen's folder section: a folder opened with the button or dragged onto the drop zone opens the card
 * screen with core's FolderTree, unreadable parts included; a drop that is not one folder, and an empty folder from the
 * file input, say why in a notice. Folders and drops are core's simulated ones; expected values by hand.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { simulatedDrop, simulatedFolder, SIMULATED_FOLDER_NAME, type DeviceProfile } from '@miditools/core';
import type { Notice } from '@miditools/ui';
import type { OpenCard } from '../src/card-view';
import { folderSection, guardWindowDrops } from '../src/folder-open';
import { testProfile } from './helpers';

const text = (s: string) => new TextEncoder().encode(s);
const flush = async () => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

function harness(picker?: Parameters<typeof folderSection>[0]['picker']) {
  const profile: DeviceProfile = { ...testProfile(8), id: 'cardbox', model: 'Cardbox' };
  const opened: OpenCard[] = [];
  // The notice showing, as the shell's notice line keeps it: one at a time, cleared by its id.
  let shown: Notice | null = null;
  // Every notice asked for, so a test sees that each attempt said its own, not one left over from the attempt before.
  const notices: Notice[] = [];
  const el = folderSection({
    profiles: Promise.resolve([profile]),
    choice: null,
    onChoice: () => {},
    onOpen: (c) => opened.push(c),
    picker,
    notify: (n) => {
      notices.push(n);
      shown = n;
    },
    clearNotice: (id) => void (shown?.id === id && (shown = null)),
  });
  document.body.replaceChildren(el);
  const zone = el.querySelector<HTMLElement>('.drop-zone')!;
  const drop = (data: DataTransfer | null) => {
    const e = new Event('drop', { cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: data });
    zone.dispatchEvent(e);
    return e;
  };
  const read = (n: Notice | null | undefined) => n && { state: n.state, text: n.text, kind: n.kind };
  /** The notices asked for since the last call: what each attempt said. */
  let seen = 0;
  const added = () => notices.slice(seen, (seen = notices.length)).map(read);
  return { el, opened, profile, drop, zone, shown: () => read(shown), added };
}

afterEach(() => vi.restoreAllMocks());

describe('folder section', () => {
  test('the button opens a picked folder with unreadable parts, not refusing it: they come along as failed', async () => {
    const files = [{ path: 'A.PRM', data: text('abc') }, { path: 'LOCKED/B.PRM', data: text('abc') }];
    const h = harness(simulatedFolder(files, { unreadable: { 'LOCKED/': 'NotAllowedError' } }));
    await flush();
    h.el.querySelector('button')!.click();
    await flush();
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]!.profile).toBe(h.profile);
    expect(h.opened[0]!.picked.files.map((f) => f.path)).toEqual(['A.PRM']);
    expect(h.opened[0]!.picked.failed).toEqual([{ path: 'LOCKED/', error: 'NotAllowedError' }]);
    expect(h.shown()).toBeNull();
  });

  test('a folder dropped on the drop zone opens the same way, read in the handler before the browser empties the drop', async () => {
    const h = harness();
    await flush();
    const data = simulatedDrop([{ path: 'SYNTHS/SYNT001.XML', data: text('abc') }], { unreadable: { 'KITS/': 'NotReadableError' } });
    // As in a browser: once the drop handler returns, the drop's items are gone.
    let gone = false;
    const items = data.items;
    const fleeting = { get items() { return gone ? Object.assign([], { length: 0 }) : items; } } as unknown as DataTransfer;
    const e = h.drop(fleeting);
    gone = true;
    expect(e.defaultPrevented).toBe(true);
    await flush();
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]!.profile).toBe(h.profile);
    expect(h.opened[0]!.picked.name).toBe(SIMULATED_FOLDER_NAME);
    expect(h.opened[0]!.picked.files.map((f) => f.path)).toEqual(['SYNTHS/SYNT001.XML']);
    expect(h.opened[0]!.picked.failed).toEqual([{ path: 'KITS/', error: 'NotReadableError' }]);
  });

  test('a drop of a single file, of two folders, or of nothing says to drop one folder, and opens nothing', async () => {
    const h = harness();
    await flush();
    const fileEntry = { isFile: true, isDirectory: false, name: 'A.PRM' };
    const one = { items: Object.assign([{ kind: 'file', type: '', webkitGetAsEntry: () => fileEntry }], { length: 1 }) } as unknown as DataTransfer;
    const folder = simulatedDrop([{ path: 'A.PRM', data: text('a') }]).items[0]!;
    const two = { items: Object.assign([folder, folder], { length: 2 }) } as unknown as DataTransfer;
    for (const data of [one, two, null]) {
      h.drop(data);
      await flush();
      expect(h.added()).toEqual([{ kind: 'problem', state: 'Drop one folder.', text: 'Drop one folder here, the card or drive itself or a folder on it: not single files, and not several at once.' }]);
      expect(h.shown()).toEqual({ kind: 'problem', state: 'Drop one folder.', text: 'Drop one folder here, the card or drive itself or a folder on it: not single files, and not several at once.' });
    }
    expect(h.opened).toEqual([]);
  });

  test('an empty folder picked through the file input (no folder picker in this browser) says so', async () => {
    // jsdom has no showDirectoryPicker, so core uses the webkitdirectory input; picking an empty folder gives no files.
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      this.dispatchEvent(new Event('change'));
    });
    const h = harness();
    await flush();
    h.el.querySelector('button')!.click();
    await flush();
    expect(h.opened).toEqual([]);
    expect(h.shown()).toEqual({ kind: 'problem', state: 'The folder could not be opened.', text: 'This folder is empty: nothing to back up.' });
  });

  test('an empty folder from the folder picker or a drop says so too, and opens nothing', async () => {
    const h = harness(simulatedFolder([]));
    await flush();
    h.el.querySelector('button')!.click();
    await flush();
    expect(h.added()).toEqual([{ kind: 'problem', state: 'The folder could not be opened.', text: 'This folder is empty: nothing to back up.' }]);
    h.drop(simulatedDrop([]));
    await flush();
    expect(h.added()).toEqual([{ kind: 'problem', state: 'The folder could not be opened.', text: 'This folder is empty: nothing to back up.' }]);
    expect(h.shown()).toEqual({ kind: 'problem', state: 'The folder could not be opened.', text: 'This folder is empty: nothing to back up.' });
    expect(h.opened).toEqual([]);
  });

  test('a pick that fails the same way twice is said again each time', async () => {
    const notified: [string, unknown][] = [];
    const el = folderSection({
      profiles: Promise.resolve([]),
      choice: null,
      onChoice: () => {},
      onOpen: () => {},
      picker: simulatedFolder([]),
      notify: (n, o) => void notified.push([n.text, o]),
      clearNotice: () => {},
    });
    document.body.replaceChildren(el);
    await flush();
    el.querySelector('button')!.click();
    await flush();
    el.querySelector('button')!.click();
    await flush();
    expect(notified).toEqual([
      ['This folder is empty: nothing to back up.', { again: true }],
      ['This folder is empty: nothing to back up.', { again: true }],
    ]);
  });

  test('the window guard takes drags and drops anywhere, says a stray drop, lets the zone open its folder, and is gone once removed', async () => {
    /** A drag of files from the file manager, as the browser types it. */
    const fire = (type: string) => {
      const e = new Event(type, { cancelable: true, bubbles: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'] } });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect([fire('dragover'), fire('drop')]).toEqual([false, false]);
    let strays = 0;
    const unguard = guardWindowDrops(window, () => strays++);
    expect([fire('dragover'), fire('drop')]).toEqual([true, true]);
    expect(strays).toBe(1);
    // A drop on the zone is the zone's: it opens the folder, and is not a stray.
    const h = harness();
    await flush();
    const e = new Event('drop', { cancelable: true, bubbles: true });
    Object.defineProperty(e, 'dataTransfer', { value: Object.assign(simulatedDrop([{ path: 'A.PRM', data: text('a') }]), { types: ['Files'] }) });
    h.zone.dispatchEvent(e);
    await flush();
    expect([h.opened.length, strays]).toEqual([1, 1]);
    unguard();
    expect([fire('dragover'), fire('drop')]).toEqual([false, false]);
    expect(strays).toBe(1);
  });

  test('text dragged into an input is left to the browser: not cancelled, not a stray drop', () => {
    let strays = 0;
    const unguard = guardWindowDrops(window, () => strays++);
    const input = document.createElement('input');
    document.body.replaceChildren(input);
    const fire = (type: string) => {
      const e = new Event(type, { cancelable: true, bubbles: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/plain'] } });
      input.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect([fire('dragover'), fire('drop'), strays]).toEqual([false, false, 0]);
    unguard();
  });

  test('a link dropped outside an input is taken, so the page stays, but is no stray folder', () => {
    let strays = 0;
    const unguard = guardWindowDrops(window, () => strays++);
    const div = document.createElement('div');
    document.body.replaceChildren(div);
    const fire = (type: string) => {
      const e = new Event(type, { cancelable: true, bubbles: true });
      Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/uri-list', 'text/plain'] } });
      div.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect([fire('dragover'), fire('drop'), strays]).toEqual([true, true, 0]);
    unguard();
  });

  test('the button stays the way in for keyboard and screen-reader users; the drop zone takes no focus', async () => {
    const h = harness();
    expect(h.el.querySelector('button')!.textContent).toBe('Open an SD card or drive folder');
    expect(h.zone.hasAttribute('tabindex')).toBe(false);
  });
});
