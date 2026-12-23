/**
 * A card or drive folder's screen (Librarian proposal §9, §12, §15): what was picked, whether it looks like the
 * device's card and what is missing, then Back up this folder at Keep level with progress and Stop. The Librarian
 * doesn't write to cards yet; a backup can be downloaded as a ZIP and copied back by hand.
 */
import { PROFILES_VERSION, type DeviceProfile, type FolderTree } from '@miditools/core';
import { formatBytes, h } from '@miditools/ui';
import { BACKUP_RUNNING, BACKUP_SAVING, resultHeading, shownNotes, state, type Ctx } from './common';
import { backUpFolder, filesText, folderLimitText, makeFolderBackup, PROGRESS_MS, saveFailureText, STOPPED_REASON, type FolderBackupResult } from './folder-backup';
import { checkLayout, fileRecipes, normalise, type LayoutCheck } from './layout';
import { saveBackup } from './library';
import type { BackupDevice } from './mtlib';

/** The "Any device (whole folder)" choice: no profile, the whole folder kept as it is. */
export const ANY_FOLDER_DEVICE: BackupDevice = { profile: 'anyfolder', manufacturer: 'Any device', model: '(whole folder)' };

export const NO_CARD_WRITES = 'The Librarian doesn’t write to cards yet. To put files back, open the backup in the Library, download it as a ZIP and copy its files to the card by hand.';

export interface OpenCard {
  /** Null for Any device. */
  profile: DeviceProfile | null;
  /** As core read it: the files, and the parts the browser could not read (kept in the backup as not read). */
  picked: FolderTree;
}

/** Paths of unreadable parts named on the card screen; the rest are counted. */
const FAILED_SHOWN = 5;

/** What the card screen says about the parts of the folder the browser could not read when it was opened. */
export function notReadText(failed: readonly { path: string }[]): string {
  const shown = failed.slice(0, FAILED_SHOWN).map((f) => f.path);
  const more = failed.length - shown.length;
  const one = failed.length === 1;
  return `The browser could not read ${one ? 'this part' : `${failed.length} parts`} of the folder: ${shown.join(', ')}${more ? ` and ${more} more` : ''}. The backup lists ${one ? 'it' : 'them'} as not read; check the card and open it again to read ${one ? 'it' : 'them'} too.`;
}

const list = (names: readonly string[]) => names.join(', ');

/** What the screen says about the layout: a title, lines, and the label of the backup button. */
export function layoutText(check: LayoutCheck, model: string, picked: string): { title: string; lines: string[]; button: string } {
  switch (check.kind) {
    case 'unknown':
      return { title: 'Folder layout not known yet for this device', lines: ['The whole folder is kept as it is, without checking that it is the device’s card.'], button: 'Back up this folder' };
    case 'found':
      return {
        title: `This looks like the ${model}’s card`,
        lines: [`Found its folders: ${list(check.found)}.`, ...(check.missing.length ? [`Not here: ${list(check.missing)}. That is fine if the ${model} never saved anything there.`] : [])],
        button: 'Back up this folder',
      };
    case 'above':
      return {
        title: `The ${model}’s folders are inside ${check.prefix.slice(0, -1)}`,
        lines: [
          `Everything in ${picked} is inside ${check.prefix.slice(0, -1)}, so the backup starts there: paths begin at ${list(check.found)}, as on the card.`,
          ...(check.missing.length ? [`Not here: ${list(check.missing)}.`] : []),
        ],
        button: 'Back up this folder',
      };
    case 'below':
      return {
        title: `You picked the ${picked} folder, not the whole card`,
        lines: [
          `${picked} is one of the ${model}’s own folders. Only it is backed up, its files kept under ${check.prefix.slice(0, -1)}/ as on the card.`,
          `To back up everything, open the card’s top folder instead: the one that holds ${list(check.expected)}.`,
        ],
        button: `Back up only ${picked}`,
      };
    case 'elsewhere':
      return {
        title: `The ${model}’s folders are in more than one place`,
        lines: [`Found them under ${list(check.places.map((p) => p.slice(0, -1)))}. The whole folder is kept as picked.`, `To back up one card, open the folder that holds ${list(check.expected)}.`],
        button: 'Back up the whole folder',
      };
    case 'missing':
      return {
        title: check.empty ? `${picked} is empty` : `This doesn’t look like the ${model}’s card`,
        lines: [
          `None of the folders the ${model} writes is here: ${list(check.expected)}.`,
          'Open the card’s top folder. If this is the card, the device may not have written to it yet: format the card on the device, or save something to it, then open it again.',
        ],
        button: 'Back up anyway',
      };
  }
}

/** What a finished run says: a title and lines. */
export function folderRunSummary(r: FolderBackupResult): { title: string; lines: string[]; save: boolean } {
  const notRead = r.failed.filter((f) => f.reason !== STOPPED_REASON);
  const stopped = r.failed.length - notRead.length;
  const skipped = r.skipped.length ? [`Left out of the backup: ${r.skipped.map((s) => `${s.path} (${s.detail})`).join(', ')}.`] : [];
  const failedLine = notRead.length ? [`Could not be read: ${notRead.map((f) => `${f.path} (${f.reason})`).join(', ')}.`] : [];
  const save = r.files.length > 0;
  const saved = save ? ['Saved in the library.'] : ['Nothing was read, so nothing was saved.'];
  const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;
  if (r.end === 'too-big') return { title: 'This folder is too large', lines: [r.limit ?? ''], save: false };
  if (r.end === 'stopped')
    return save
      ? { title: 'Backup stopped halfway', lines: [`${files(r.files.length)} read and saved as a partial backup; ${files(stopped)} not read.`, ...failedLine, ...skipped], save }
      : { title: 'Backup stopped', lines: [`It stopped before any file was read, so nothing was saved.`, ...failedLine, ...skipped], save };
  if (!save) return { title: 'Nothing could be read', lines: [...saved, ...failedLine, ...skipped], save };
  const total = r.files.length + notRead.length;
  if (notRead.length) return { title: `${r.files.length} of ${files(total)} backed up`, lines: ['Saved in the library as a partial backup.', ...failedLine, ...skipped], save };
  return { title: `${filesText(r.files)} backed up`, lines: [...saved, ...skipped], save };
}

/**
 * When the live progress line speaks: the first file, then at most every 10 % of the files or every 2 s, whichever
 * comes first, so a screen reader is not flooded with one line per file. The end is said by the result.
 */
export function progressAnnouncer(total: number, now: () => number): (index: number) => boolean {
  let lastIndex = -Infinity;
  let lastTime = -Infinity;
  const step = Math.max(1, Math.ceil(total / 10));
  return (index) => {
    const t = now();
    if (index - lastIndex < step && t - lastTime < 2000) return false;
    lastIndex = index;
    lastTime = t;
    return true;
  };
}

export class CardView {
  readonly el = h('div', { class: 'page card' });
  private stop: AbortController | null = null;
  /** Set while this screen blocks leaving (Ctx.blockLeaving), so only this screen lets go of its own block. */
  private locked = false;
  /** From a backup's start to its result, the stored copy's check included; Stop exists only while it reads (`stop`). */
  private busy = false;
  private disposed = false;
  private readonly backUpBtn = h('button', { class: 'btn', type: 'button', onclick: () => void this.backUp() }, 'Back up this folder');
  private readonly stopBtn = h('button', { class: 'btn', type: 'button', hidden: true, 'data-key': 'escape', onclick: () => this.stop?.abort() }, 'Stop');
  private readonly progress = h('div', { class: 'progress' });
  private readonly result = h('div', { class: 'result', tabindex: -1 });
  private readonly reminder = h('div', { class: 'reminder' });
  private readonly check: LayoutCheck;

  /** `now` paces the progress (tests give their own clock). */
  constructor(
    private readonly card: OpenCard,
    private readonly ctx: Ctx,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.check = checkLayout(
      [...card.picked.files, ...card.picked.failed].map((f) => f.path),
      card.picked.name,
      fileRecipes(card.profile),
    );
  }

  private get model(): string {
    return this.card.profile ? `${this.card.profile.manufacturer} ${this.card.profile.model}` : 'Any device';
  }

  async init(): Promise<void> {
    const { profile, picked } = this.card;
    const route = profile?.storage?.routes?.find((r) => r.type === 'files');
    const before = shownNotes([...(profile?.storage?.checklist ?? []), ...(route?.notes ?? [])]);
    const head = [h('a', { class: 'back', href: '#/' }, '← Devices'), h('h2', {}, `${this.model} · ${picked.name}`)];
    const layout = profile ? layoutText(this.check, profile.model, picked.name) : { title: '', lines: [], button: 'Back up this folder' };
    this.backUpBtn.textContent = layout.button;
    this.el.replaceChildren(
      ...head,
      h('p', { class: 'dim' }, `${filesText(picked.files.map((f) => f.file))} in the folder you picked.`),
      ...(picked.failed.length ? [h('p', { class: 'dim' }, notReadText(picked.failed))] : []),
      profile ? state(layout.title, layout.lines) : h('p', { class: 'dim' }, 'Every file in the folder is kept as it is, at Keep level: copied byte for byte, nothing read from inside it.'),
      ...(before.length ? [h('section', { class: 'checklist' }, h('h3', {}, 'Before you start'), h('ul', {}, before.map((c) => h('li', {}, c))))] : []),
      h('p', { class: 'dim' }, NO_CARD_WRITES),
      h('div', { class: 'actions' }, this.backUpBtn, this.stopBtn),
      this.progress,
      this.result,
      this.reminder,
    );
    if (!picked.files.length) this.backUpBtn.disabled = true;
    const limit = folderLimitText(picked.files, picked.failed);
    if (limit) {
      this.backUpBtn.disabled = true;
      this.result.replaceChildren(state('This folder is too large', [limit]));
      // The result of the user's pick: focus reads it (ui-conventions §4).
      this.focusResult();
    }
  }

  /** Esc (ui-conventions §5.1) stops a running backup, as Stop does. */
  escape(): (() => void) | null {
    const stop = this.stop;
    return stop ? () => stop.abort() : null;
  }

  dispose(): void {
    this.disposed = true;
    this.unlock();
    this.stop?.abort();
  }

  private lock(message: string): void {
    // A screen that is gone must not take the app's one block from the screen that replaced it.
    if (this.disposed) return;
    this.locked = true;
    this.ctx.blockLeaving(message);
  }

  private unlock(): void {
    if (!this.locked) return;
    this.locked = false;
    this.ctx.blockLeaving(null);
  }

  private async backUp(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const stop = (this.stop = new AbortController());
    // Until the result shows, the stored copy's check included: leaving would drop the backup (PM ruling, #7).
    this.lock(BACKUP_RUNNING);
    try {
      await this.run(stop);
    } catch (e) {
      // As on the device screen: the run ends with a result, not a rejection nobody hears.
      this.progress.replaceChildren();
      if (!this.disposed) {
        this.result.replaceChildren(state('The backup could not run', [e instanceof Error ? e.message : String(e)]));
        this.focusResult();
      }
    } finally {
      this.stop = null;
      this.busy = false;
      this.stopBtn.hidden = true;
      this.backUpBtn.disabled = false;
      this.unlock();
    }
  }

  private async run(stop: AbortController): Promise<void> {
    const { profile, picked } = this.card;
    this.result.replaceChildren();
    this.backUpBtn.disabled = true;
    this.stopBtn.hidden = false;
    this.stopBtn.focus();
    const files = normalise(picked.files, this.check);
    const failed = normalise(picked.failed, this.check);
    // By bytes, so a big file being hashed moves it; by files when they are all empty.
    const bar = h('progress', { max: 1, value: 0, 'aria-label': 'Read so far' });
    const line = h('span', {}, '');
    // Spoken: the count of files now and then (progressAnnouncer); shown: every report.
    const spoken = h('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' }, '');
    // Made on the first progress, when the count of files actually read (not those left out) is known.
    let speak: ((done: number) => boolean) | null = null;
    let lastDone = -1;
    this.progress.replaceChildren(line, bar, spoken);
    const r = await backUpFolder(files, {
      failed,
      signal: stop.signal,
      now: this.now,
      onProgress: (p) => {
        bar.max = p.bytesTotal || p.total;
        bar.value = p.bytesTotal ? p.bytesDone : p.done;
        line.textContent = `${p.done} of ${p.total} files · ${formatBytes(p.bytesDone)} of ${formatBytes(p.bytesTotal)} · ${p.path}`;
        speak ??= progressAnnouncer(p.total, this.now);
        if (p.done > 0 && p.done !== lastDone && speak(p.done)) spoken.textContent = `${p.done} of ${p.total} files read`;
        lastDone = p.done;
      },
    });
    // Stop goes, and with it the message that says to use it; Back up stays off until the result shows.
    this.stop = null;
    this.stopBtn.hidden = true;
    this.lock(BACKUP_SAVING);
    this.progress.replaceChildren();
    const sum = folderRunSummary(r);
    let saved: string | null = null;
    if (sum.save) {
      const device: BackupDevice = profile ? { profile: profile.id, manufacturer: profile.manufacturer, model: profile.model, profileVersion: PROFILES_VERSION } : ANY_FOLDER_DEVICE;
      const folder = this.check.kind === 'above' ? this.check.prefix.slice(0, -1).split('/').pop()! : picked.name;
      try {
        // What was stored is read back and checked against the hashes: a progress of its own.
        const checkBar = h('progress', { max: 1, value: 0, 'aria-label': 'Checked so far' });
        const checkLine = h('span', {}, 'Checking what was stored');
        this.progress.replaceChildren(checkLine, checkBar);
        let last = -Infinity;
        saved = await saveBackup(makeFolderBackup({ created: new Date().toISOString(), device, folder, result: r }), {
          onCheck: (done, total) => {
            const t = this.now();
            if (done < total && t - last < PROGRESS_MS) return;
            last = t;
            checkBar.max = total;
            checkBar.value = done;
            checkLine.textContent = `Checking what was stored · ${formatBytes(done)} of ${formatBytes(total)}`;
          },
        });
        this.progress.replaceChildren();
      } catch (e) {
        if (this.disposed) return;
        this.progress.replaceChildren();
        this.result.replaceChildren(state('The backup could not be saved', [saveFailureText(e)]));
        this.focusResult();
        return;
      }
    }
    if (this.disposed) return;
    this.result.replaceChildren(state(sum.title, sum.lines, { buttons: saved ? [{ label: 'Open in the library', href: `#/backup/${encodeURIComponent(saved)}` }] : [] }));
    this.focusResult();
    if (saved) this.reminder.replaceChildren(this.ctx.exportReminder());
  }

  private focusResult(): void {
    const heading = resultHeading(this.result);
    heading?.setAttribute('tabindex', '-1');
    (heading ?? this.result).focus();
  }
}
