/** What the Librarian's screens share: the device model, the page context, designed states and slot labels. */
import type { DeviceProfile, MidiOutputPort, SysexPorts, TimerClock } from '@miditools/core';
import { h } from '@miditools/ui';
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
   * While a run writes to a device (a restore, a send), the page can't be left: the top links are off, a change of
   * address is undone with `message` shown, and closing the tab asks first. Null lets go. Stop is the way out.
   */
  blockLeaving(message: string | null): void;
}

/**
 * The profile notes and checklist lines a screen shows: a line starting with "TODO" (any case, after spaces) is a note
 * for whoever maintains the profile, not help for the musician.
 */
export const shownNotes = (notes: readonly string[] | undefined): string[] => (notes ?? []).filter((n) => !/^todo/i.test(n.trim()));

/** A designed state: a title, lines in musician language, an optional action. */
/** A state box; a screen that is only this box gives it the page heading's level, h2, so the outline skips none (§2.2). */
export function state(title: string, lines: string[], action?: HTMLElement | null, level: 'h2' | 'h3' = 'h3'): HTMLElement {
  return h('div', { class: 'midi-state', role: 'status' }, h(level, {}, title), ...lines.map((l) => h('p', { class: 'dim' }, l)), action ?? null);
}

/** A slot as the device shows it ("A12"), from the profile; "bank 2, 12" without one. */
export function labelFor(profile: DeviceProfile | null, ref: SlotRef): string {
  const t = profile ? readableTypes(profile).find((x) => x.type === ref.type) : undefined;
  if (t) return slotLabel(t, ref);
  return ref.bank === undefined ? String(ref.slot + 1) : `bank ${ref.bank + 1}, ${ref.slot + 1}`;
}
