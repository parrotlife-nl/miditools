/**
 * Sending to a receive-only device (Librarian proposal §6, user goal 3): a device with MIDI in only, such as the volca
 * fm. A .syx file is checked before anything is sent, then sent paced by the recipe's pace_ms. Nothing can be read
 * back, so nothing is verified; what was sent is kept in the library (route receive_only), so the library lives on the
 * computer.
 */
import { exchangeSysex, fillStorageWrite, matchStorageWrite, SimulatedInput } from '@miditools/core';
import type { DeviceProfile, MidiOutputPort, StorageItemType, StorageRoute, SysexStorageRecipe, TimerClock } from '@miditools/core';
import type { BackedUpSlot } from './backup';
import { BANK_VOICES, buildBank, Dx7Error, isDx7VoiceRecipe, readDx7File, VOICE_BYTES, VOICE_MESSAGE_BYTES } from './dx7';
import { sha256Hex, type Backup } from './mtlib';

/** An item type a receive-only route takes, with its write recipe. */
export interface ReceiveOnlyType {
  type: StorageItemType;
  recipe: SysexStorageRecipe;
  route: StorageRoute;
}

/** The item types of the profile's receive_only routes that have a write recipe. */
export function receiveOnlyTypes(p: Pick<DeviceProfile, 'storage'>): ReceiveOnlyType[] {
  const out: ReceiveOnlyType[] = [];
  for (const route of p.storage?.routes ?? []) {
    if (route.type !== 'receive_only') continue;
    for (const type of route.items) {
      const recipe = route.sysex_storage_recipes?.[type];
      if (recipe?.write && !out.some((t) => t.type === type)) out.push({ type, recipe, route });
    }
  }
  return out;
}

/**
 * What a checked file will send: a whole bank (one message), or one item through the recipe. `items` are the
 * single items it holds, unpacked, slot by slot (a bank's voices 0–31), for the library.
 */
export interface Loadable {
  kind: 'bank' | 'single';
  type: StorageItemType;
  items: { slot: number; name: string | null; data: Uint8Array }[];
  /** For a bank: the message as read from the file. */
  bank?: Uint8Array;
  /** The file as it came in, kept in the library beside the items and sent again byte for byte. */
  original?: { name: string; data: Uint8Array };
}

/** A file that can't be sent; the message says why, for the musician. */
export class LoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LoadError';
  }
}

/**
 * Checks a .syx file against the receive-only recipe before anything is sent. A DX7 voice recipe takes a DX7 32-voice
 * bank or one DX7 voice; any other recipe takes one message that is its write, at its length. Throws LoadError.
 */
export function checkSyx(t: ReceiveOnlyType, bytes: Uint8Array, name = 'file.syx'): Loadable {
  return { ...checkBytes(t, bytes), original: { name, data: Uint8Array.from(bytes) } };
}

function checkBytes(t: ReceiveOnlyType, bytes: Uint8Array): Loadable {
  if (!bytes.length) throw new LoadError('This file is empty.');
  if (isDx7VoiceRecipe(t.recipe)) {
    try {
      const f = readDx7File(bytes);
      if (f.kind === 'bank') return { kind: 'bank', type: t.type, bank: f.message, items: f.voices.map((data, slot) => ({ slot, name: f.names[slot]!, data })) };
      return { kind: 'single', type: t.type, items: [{ slot: 0, name: f.name, data: f.voice }] };
    } catch (e) {
      if (e instanceof Dx7Error) throw new LoadError(e.message);
      throw e;
    }
  }
  const len = typeof t.recipe.length === 'number' ? t.recipe.length : undefined;
  if (len !== undefined && bytes.length !== len) throw new LoadError(`This device takes one message of ${len} bytes; this file has ${bytes.length}.`);
  if (!matchStorageWrite(t.recipe, bytes)) throw new LoadError('This file is not a message this device takes: its bytes do not fit the profile’s recipe.');
  return { kind: 'single', type: t.type, items: [{ slot: 0, name: null, data: bytes.slice() }] };
}

/** The messages that send a loadable on MIDI channel 1–16: the bank with its channel set, or the item through the recipe. */
export function messagesFor(t: ReceiveOnlyType, l: Loadable, channel: number): Uint8Array[] {
  if (l.kind === 'bank') {
    // The DX7 listens to bank dumps on its own channel only: byte 3 carries it. The checksum covers the data alone.
    const m = Uint8Array.from(l.bank!);
    m[2] = (channel - 1) & 0x0f;
    // Banks read with byte count 10 00 (a known mistake in some files) go out as 20 00: Edisyn's emitBank() always
    // writes 20 00, and whether a volca fm accepts 10 00 is unchecked (#58). The kept original is not touched.
    m[4] = 0x20;
    m[5] = 0x00;
    return [m];
  }
  if (!isDx7VoiceRecipe(t.recipe)) return [l.items[0]!.data];
  const m = fillStorageWrite(t.recipe, { slot: 0, channel }, l.items[0]!.data);
  if (m.length !== VOICE_MESSAGE_BYTES || !matchStorageWrite(t.recipe, m)) throw new LoadError('The profile’s recipe makes a message of the wrong size for this voice.');
  return [m];
}

/** A loadable rebuilt from a library entry's items: all 32 voices of a DX7 recipe as a bank, else the first item. */
export function loadableFromItems(t: ReceiveOnlyType, items: { slot: number; name: string | null; data: Uint8Array }[]): Loadable {
  const sorted = [...items].sort((a, b) => a.slot - b.slot);
  if (isDx7VoiceRecipe(t.recipe) && sorted.length === BANK_VOICES && sorted.every((it, i) => it.slot === i)) {
    return { kind: 'bank', type: t.type, bank: buildBank(sorted.map((i) => i.data)), items: sorted };
  }
  if (!sorted.length) throw new LoadError('This library entry holds nothing to send.');
  return { kind: 'single', type: t.type, items: [sorted[0]!] };
}

/** The items for the library: each one as the message the recipe sends for it. */
export function libraryItems(t: ReceiveOnlyType, l: Loadable): BackedUpSlot[] {
  return l.items.map((it) => ({
    type: t.type,
    slot: it.slot,
    name: it.name,
    data: it.data,
    raw: isDx7VoiceRecipe(t.recipe) ? fillStorageWrite(t.recipe, { slot: 0, channel: 1 }, it.data) : it.data,
  }));
}

/**
 * The items of a library entry kept by libraryItems, back as data: a DX7 voice from its message (the 155 bytes after
 * the 6-byte header), anything else as kept. Throws LoadError when an item's data does not match its fingerprint.
 */
export async function keptItems(t: ReceiveOnlyType, b: Backup): Promise<Loadable['items']> {
  const out: Loadable['items'] = [];
  for (const it of b.manifest.items) {
    const raw = b.raw.get(it.file) ?? new Uint8Array();
    const data = isDx7VoiceRecipe(t.recipe) && matchStorageWrite(t.recipe, raw) ? raw.slice(6, 6 + VOICE_BYTES) : raw;
    if ((await sha256Hex(data)) !== it.sha256) throw new LoadError(`Sound ${it.slot + 1} in this library entry does not match its fingerprint, so it is not sent.`);
    out.push({ slot: it.slot, name: it.name, data });
  }
  return out;
}

/**
 * What a library entry sends again: its kept original, checked as when it was opened, so it goes out byte for byte
 * (only the channel byte follows the chosen channel, as for any file); without one, rebuilt from its items.
 */
export async function keptLoadable(t: ReceiveOnlyType, b: Backup): Promise<Loadable> {
  const o = b.manifest.originals?.[0];
  const bytes = o ? b.raw.get(o.file) : undefined;
  if (o && bytes) {
    if (bytes.length !== o.size || (await sha256Hex(bytes)) !== o.sha256) throw new LoadError('The file kept in this library entry does not match its fingerprint, so it is not sent.');
    return checkSyx(t, bytes, o.file.slice(o.file.lastIndexOf('/') + 1));
  }
  return loadableFromItems(t, await keptItems(t, b));
}

export interface SendOptions {
  /** Least time between two messages, ms: the recipe's pace_ms. */
  paceMs?: number;
  clock?: TimerClock;
  signal?: AbortSignal;
  onProgress?: (sent: number, total: number) => void;
}

export interface SendResult {
  /** Messages sent. */
  sent: number;
  total: number;
  end: 'finished' | 'stopped';
}

/** A receive-only device has no input; core's exchange needs one, never listened to when no answer is awaited. */
let noInput: SimulatedInput | null = null;

/** Sends `messages` one after the other, `paceMs` apart (core paces per output port), waiting for no answer. */
export async function sendMessages(output: MidiOutputPort, messages: readonly Uint8Array[], opts: SendOptions = {}): Promise<SendResult> {
  noInput ??= new SimulatedInput({ id: 'librarian-no-input', name: 'No input (receive-only device)' });
  const ports = { input: noInput, output };
  let sent = 0;
  for (const m of messages) {
    try {
      await exchangeSysex(ports, m, { count: 0, paceMs: opts.paceMs, clock: opts.clock, signal: opts.signal });
    } catch (e) {
      if (opts.signal?.aborted) return { sent, total: messages.length, end: 'stopped' };
      throw e;
    }
    sent++;
    opts.onProgress?.(sent, messages.length);
  }
  return { sent, total: messages.length, end: 'finished' };
}
