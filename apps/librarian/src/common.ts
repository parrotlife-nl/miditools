/** What the Librarian's screens share: the device model, the page context, designed states and slot labels. */
import type { DeviceProfile, MidiOutputPort, SysexPorts, TimerClock } from '@miditools/core';
import { stateCard, type Notice, type StateAction } from '@miditools/ui';
import type { LibraryEntry } from './library';
import { readableTypes, slotLabel, type SlotRef } from './slots';

/** One device on the Devices screen: a port pair, and what it turned out to be. */
export interface Device {
  key: string;
  name: string;
  /** Both ways, for reading; null without an input of the same name. */
  ports: SysexPorts | null;
  /** Where to send, also for a receive-only device, which has no input. */
  output: MidiOutputPort | null;
  simulated: boolean;
  /** asking: Identity Request out; found: a profile matched; unknown: it answered, no profile; silent: no answer; no-input: no input to hear it. */
  state: 'asking' | 'found' | 'unknown' | 'silent' | 'no-input';
  profile: DeviceProfile | null;
  deviceId: number;
  firmware?: string;
  /** The musician picked the profile (a receive-only device can't say who it is). */
  byHand?: boolean;
}

/** What the screens need from the page. */
export interface Ctx {
  clock: TimerClock;
  go(hash: string): void;
  library(): Promise<LibraryEntry[]>;
  /** The profile a backup was made with: the demo synth's, or a published one; null when it can't be loaded. */
  profileFor(id: string): Promise<DeviceProfile | null>;
  exportBackup(id: string): Promise<void>;
  exportAll(): Promise<void>;
  /** Longest wait for an answer during a backup, ms; undefined for core's default. */
  replyTimeoutMs(): number | undefined;
  /** Whether the device is still connected (its ports are still on the list). */
  isConnected(d: Device): boolean;
  /** Runs `fn` after every change to the port list; returns the function that stops it. */
  onPortsChange(fn: () => void): () => void;
  /** Every device on the Devices screen now. */
  devices(): Device[];
  /**
   * The page's one export reminder, checked again; a screen puts it where it shows it. One for the page, so "Not now"
   * holds until the page is loaded again, whichever screen it was pressed on.
   */
  exportReminder(): HTMLElement;
  /**
   * While a run writes to a device (a restore, a send) or makes a backup, the page can't be left: the top links are
   * off, a change of address is undone with `message` shown, and closing the tab asks first. Null lets go. Stop is the
   * way out.
   */
  blockLeaving(message: string | null): void;
  /**
   * Shows a notice in the shell's notice line (ui-conventions §3.7): one at a time, the newer replaces it. With
   * `until`, the notice clears itself once that device is listed again (it was unplugged). With `again`, it is said
   * again even when the same notice shows, and comes back if dismissed: a retry that failed the same way.
   */
  notify(notice: Notice, o?: { until?: Device; again?: boolean }): void;
  /** The state ended: clears the notice `id` if it is the one showing. */
  clearNotice(id: string): void;
}

/** Said while a device or folder backup reads (PM ruling, #7): leaving would drop it halfway. */
export const BACKUP_RUNNING = 'A backup is running: stop it first.';
/** Said while a finished backup is stored: there is no Stop then, only the wait. */
export const BACKUP_SAVING = 'A backup is being saved: wait for it to finish.';

/**
 * The profile notes and checklist lines a screen shows: a line starting with "TODO" (any case, after spaces) is a note
 * for whoever maintains the profile, not help for the musician.
 */
export const shownNotes = (notes: readonly string[] | undefined): string[] => (notes ?? []).filter((n) => !/^todo/i.test(n.trim()));

export interface StateOptions {
  /** 2 for a screen that is only this card, under the h1; 3 (the default) for a card in a page under its h2. */
  level?: 2 | 3;
  /** At most two, the first primary; a `{ label, href }` is a link styled as a button, so middle-click works. */
  buttons?: readonly StateAction[];
}

/** A card holds one to three lines (ui-conventions §3.7). */
const MAX_LINES = 3;

/**
 * A designed state in the shared state card: a heading, lines in musician language, at most two buttons. Lines past
 * the third run on in the third, so a long run summary keeps every word.
 */
export function state(heading: string, lines: readonly string[], o: StateOptions = {}): HTMLElement {
  const fitted = lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES - 1), lines.slice(MAX_LINES - 1).join(' ')] : lines;
  const card = stateCard({ heading, lines: fitted, buttons: o.buttons, level: o.level ?? 3 });
  // In a page the card sits in the flow with the page's other parts, not centred in the main area.
  card.el.classList.add('lib-state');
  return card.el;
}

/** The heading a result area's focus goes to (ui-conventions §4): its first section or state-card heading. */
export function resultHeading(area: HTMLElement): HTMLElement | null {
  return area.querySelector<HTMLElement>('h3, .mt-state-heading');
}

/** A slot as the device shows it ("A12"), from the profile; "bank 2, 12" without one. */
export function labelFor(profile: DeviceProfile | null, ref: SlotRef): string {
  const t = profile ? readableTypes(profile).find((x) => x.type === ref.type) : undefined;
  if (t) return slotLabel(t, ref);
  return ref.bank === undefined ? String(ref.slot + 1) : `bank ${ref.bank + 1}, ${ref.slot + 1}`;
}
