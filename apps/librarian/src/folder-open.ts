/**
 * The Devices screen's "SD cards and drive folders" section (Librarian proposal §9): the device a folder is from, then
 * the folder, opened with the button (the browser's folder picker, from the click, before any other await) or dragged
 * onto the drop zone. The button stays the way in for keyboard and screen-reader users; the drop zone is an extra.
 */
import { readDroppedTree, readFolderTree, type DeviceProfile, type FolderPicker, type FolderTree } from '@miditools/core';
import { h, type Notice } from '@miditools/ui';
import type { OpenCard } from './card-view';

/** Core's error name for an empty folder picked through the file input, which can't name an empty folder. */
const EMPTY_FOLDER = 'EmptyFolderError';

export const EMPTY_FOLDER_TEXT = 'This folder is empty: nothing to back up.';
/** The notice of a folder that could not be opened: one id, so a new try clears it. */
export const FOLDER_NOTICE = 'folder-open-failed';

export const DROP_ONE_FOLDER_TEXT = 'Drop one folder here, the card or drive itself or a folder on it: not single files, and not several at once.';

/** Why a folder could not be opened, in the musician's words. */
export function openFailureText(e: unknown): string {
  if ((e as { name?: string } | null)?.name === EMPTY_FOLDER) return EMPTY_FOLDER_TEXT;
  return e instanceof Error ? e.message : String(e);
}

/** What the page says when something is dropped anywhere but the Devices screen's drop zone. */
export const STRAY_DROP_TEXT = 'To back up a folder, drop it on the drop zone of the Devices screen.';

/**
 * For the page's lifetime: a folder dropped anywhere but the drop zone would make the browser leave the page to show
 * it, losing what the page holds, so drags and drops of files anywhere on the window are taken by the page. A drop the zone did
 * not take calls `onStray`. Returns the function that removes the listeners again.
 */
export function guardWindowDrops(win: Window, onStray: () => void = () => {}): () => void {
  // Files and folders are the page's; text dragged into a note or tags field is the browser's to drop. Anything else
  // (a link from another app) would also make the browser leave the page, so it is taken too, but is no stray folder.
  const files = (e: Event) => Array.from((e as DragEvent).dataTransfer?.types ?? []).includes('Files');
  const editable = (e: Event) => {
    const t = e.target as HTMLElement | null;
    return !!t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable === true);
  };
  const ours = (e: Event) => files(e) || !editable(e);
  const over = (e: Event) => {
    if (ours(e)) e.preventDefault();
  };
  const drop = (e: Event) => {
    if (!ours(e)) return;
    // The drop zone, below the window, has taken its own drop by now.
    if (files(e) && !e.defaultPrevented) onStray();
    e.preventDefault();
  };
  win.addEventListener('dragover', over);
  win.addEventListener('drop', drop);
  return () => {
    win.removeEventListener('dragover', over);
    win.removeEventListener('drop', drop);
  };
}

export interface FolderSectionOptions {
  /** Profiles with a card or drive folder route, for the device choice. */
  profiles: Promise<DeviceProfile[]>;
  /** The device picked before ('' for any device); null picks the first. */
  choice: string | null;
  onChoice(id: string): void;
  /** A folder was read: open its screen. */
  onOpen(card: OpenCard): void;
  /** What the button opens; the browser's folder picker when absent (a simulated one in tests). */
  picker?: FolderPicker;
  /**
   * A folder could not be opened: the Devices screen goes on, so it is a notice (ui-conventions §3.7), which also
   * outlives the screen being drawn again when a device comes or goes.
   */
  notify(notice: Notice, o?: { again?: boolean }): void;
  clearNotice(id: string): void;
}

export function folderSection(o: FolderSectionOptions): HTMLElement {
  const pick = h('select', { id: 'card-device', 'aria-label': 'Which device is the folder from?' }, h('option', { value: '' }, 'Any device (whole folder)'));
  let list: DeviceProfile[] = [];
  void o.profiles.then((ps) => {
    list = ps;
    pick.replaceChildren(...ps.map((p) => h('option', { value: p.id }, `${p.manufacturer} ${p.model}`)), h('option', { value: '' }, 'Any device (whole folder)'));
    pick.value = o.choice ?? ps[0]?.id ?? '';
  });
  pick.addEventListener('change', () => o.onChoice(pick.value));
  /** Takes the device as it is when the folder is chosen, and waits for the read. */
  // Each failure follows a pick, so one that fails the same way again is said again (`again`).
  const failed = (state: string, text: string) => o.notify({ id: FOLDER_NOTICE, kind: 'problem', state, text }, { again: true });
  const read = (reading: Promise<FolderTree | null>, none?: () => void) => {
    const profile = list.find((p) => p.id === pick.value) ?? null;
    o.onChoice(pick.value);
    o.clearNotice(FOLDER_NOTICE);
    reading.then(
      (picked) => {
        if (!picked) return none?.();
        // The folder picker and a drop give an empty folder as an empty tree; the file input throws EmptyFolderError.
        if (!picked.files.length && !picked.failed.length) return failed('The folder could not be opened.', EMPTY_FOLDER_TEXT);
        o.onOpen({ profile, picked });
      },
      (e: unknown) => failed('The folder could not be opened.', openFailureText(e)),
    );
  };
  const open = h('button', { class: 'btn', type: 'button', onclick: () => read(readFolderTree(o.picker)) }, 'Open an SD card or drive folder');
  const zone = h('div', { class: 'drop-zone dim' }, 'Or drag the card’s folder here from your file manager.');
  zone.addEventListener('dragover', (e) => {
    // Without this the browser opens the dropped item itself instead of handing it to the page.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    zone.classList.add('over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    // readDroppedTree first, before anything awaits: the browser empties the drop's items once the handler yields.
    const reading = e.dataTransfer ? readDroppedTree(e.dataTransfer) : Promise.resolve(null);
    read(reading, () => failed('Drop one folder.', DROP_ONE_FOLDER_TEXT));
  });
  return h(
    'section',
    { class: 'group cards' },
    h('h3', {}, 'SD cards and drive folders'),
    h('p', { class: 'dim' }, 'Devices that keep their memory on a card, or show up as a USB drive in a backup mode: pick the device, then open the card or drive. The whole folder is kept byte for byte.'),
    h('div', { class: 'actions' }, pick, open),
    zone,
  );
}
