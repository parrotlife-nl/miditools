/**
 * SysEx sandbox (Profiles proposal §7) without the DOM: the recipes it can read with, the simulated items the page's
 * simulated device holds, a recipe read checked by core's checkStorageItem, and raw messages split into what is sent
 * and what is not. Writing is never sent from here: write mode needs a backup through the Librarian first.
 */
import { buildStorageDump, checkStorageItem, exchangeSysex, fillStorageRequest, matchStorageResponse, parseBytes, splitSysex, StorageRecipeError } from '@miditools/core';
import type { DeviceProfile, StorageItemCheck, StorageItemType, StorageParams, SysexPorts, SysexStorageRecipe, TimedSysex, TimerClock } from '@miditools/core';

/** Collection ends a second after the last reply (or the send): devices answer within a few ms, a busy USB hub slower. */
export const SANDBOX_QUIET_MS = 1000;
/** And ten seconds after the send at the latest, so a device that keeps sending cannot hold the sandbox. */
export const SANDBOX_MAX_MS = 10000;
/** Most bytes drawn in the hex view per answer; the rest is counted, not drawn, so a big dump can't stall the page. */
export const HEX_DRAW_LIMIT = 4096;
/** Slots the simulated device holds per item type (fewer where the recipe has no {slot}). */
export const SIMULATED_SLOTS = 4;
/** The made-up name of simulated slot `slot` (0-based). */
export const simulatedName = (slot: number) => `INIT ${String(slot + 1).padStart(2, '0')}`;

/** One storage recipe the sandbox can read with: it has a request and a response. */
export interface SandboxRecipe {
  /** `<route index>:<item type>`, unique on the page. */
  key: string;
  route: number;
  type: StorageItemType;
  recipe: SysexStorageRecipe;
  label: string;
}

export function readableRecipes(p: DeviceProfile): SandboxRecipe[] {
  const out: SandboxRecipe[] = [];
  (p.storage?.routes ?? []).forEach((r, i) => {
    for (const [type, recipe] of Object.entries(r.sysex_storage_recipes ?? {})) {
      if (!recipe?.request || !recipe.response) continue;
      out.push({ key: `${i}:${type}`, route: i, type: type as StorageItemType, recipe, label: `${type} · route ${i + 1}` });
    }
  });
  return out;
}

/** Whether a template has the placeholder `{field…}`, so the sandbox asks for its value. */
export const templateUses = (template: string | undefined, field: 'device' | 'channel' | 'bank' | 'slot'): boolean =>
  !!template && new RegExp(`\\{${field}[}+:]`).test(template);

/** The profile's banks and slot count for an item type, when it lists them. */
export function itemLayout(p: DeviceProfile, type: StorageItemType): { banks?: string[]; slots?: number } {
  const t = p.storage?.item_types?.find((x) => x.type === type);
  return { banks: t?.banks, slots: t?.slots };
}

/**
 * The SysEx device id the profile gives: byte 2 of its `identity_reply` when that is a fixed hex byte (the device
 * answers with its own id there); null otherwise, and the sandbox asks for it.
 */
export function profileDeviceId(p: DeviceProfile): number | null {
  const t = p.identity.identity_reply?.trim().split(/\s+/)[2];
  if (!t || !/^[0-7][0-9A-Fa-f]$/.test(t)) return null;
  return parseInt(t, 16);
}

const unpackedSize = (packed: number, recipe: SysexStorageRecipe) =>
  (recipe.packing ?? 'none') === 'none' ? packed : Math.floor(packed / 8) * 7 + Math.max(0, (packed % 8) - 1);

/**
 * Bytes of item data a dump of this recipe carries, from its `length`; null where the recipe cannot say. The fixed
 * part of each message is measured by building one empty dump with core.
 */
export function itemSize(recipe: SysexStorageRecipe): number | null {
  const count = recipe.messages ?? 1;
  if (recipe.length === undefined) return count === 1 ? (recipe.name ? recipe.name.offset + recipe.name.length : 16) : null;
  // Placeholder values don't change a message's size: any that fit will do for measuring.
  const fixed = buildStorageDump({ ...recipe, length: undefined, messages: 1 }, { slot: 0, bank: 0, deviceId: 0, channel: 1, message: 0 }, [])[0].length;
  let total = 0;
  for (let i = 0; i < count; i++) {
    const len = Array.isArray(recipe.length) ? recipe.length[i] : recipe.length;
    if (len === undefined || len < fixed) return null;
    total += unpackedSize(len - fixed, recipe);
  }
  return total;
}

/** One simulated item's data: zeros, with its made-up name at the recipe's name location when there is room. */
export function simulatedItemData(recipe: SysexStorageRecipe, slot: number): Uint8Array | null {
  const size = itemSize(recipe);
  if (size === null) return null;
  const data = new Uint8Array(size);
  const loc = recipe.name;
  if (loc && loc.offset + loc.length <= size) {
    const name = simulatedName(slot).padEnd(loc.length, ' ').slice(0, loc.length);
    for (let i = 0; i < loc.length; i++) data[loc.offset + i] = name.charCodeAt(i);
  }
  return data;
}

/**
 * The items the page's simulated device holds, per item type, for core's simulatedDeviceFor: slots 1–4 named
 * INIT 01–INIT 04 (only slot 1 where the request has no {slot}), in the first bank. simulatedDeviceFor answers an
 * item type with the first route that has a recipe for it, so a type whose first recipe can't be read (write only) is
 * left out, as is a recipe whose dump can't be built: the device just doesn't answer them.
 */
export function simulatedItems(p: DeviceProfile, deviceId: number | null = profileDeviceId(p)): Record<string, { slot: number; bank?: number; data: Uint8Array }[]> {
  const out: Record<string, { slot: number; bank?: number; data: Uint8Array }[]> = {};
  const seen = new Set<string>();
  for (const route of p.storage?.routes ?? []) {
    for (const [type, recipe] of Object.entries(route.sysex_storage_recipes ?? {})) {
      if (!recipe || seen.has(type)) continue;
      seen.add(type);
      if (!recipe.request || !recipe.response) continue;
      const slots = templateUses(recipe.request, 'slot') ? SIMULATED_SLOTS : 1;
      const bank = templateUses(recipe.request, 'bank') ? 0 : undefined;
      try {
        out[type] = Array.from({ length: slots }, (_, slot) => {
          const data = simulatedItemData(recipe, slot);
          if (!data) throw new StorageRecipeError('the dump size is not known');
          // Checks the dump builds; the device builds its own.
          buildStorageDump(recipe, { slot, bank, deviceId: deviceId ?? 0, channel: 1 }, data);
          return { slot, ...(bank !== undefined ? { bank } : {}), data };
        });
      } catch {
        // Left out: the recipe's dump can't be built.
      }
    }
  }
  return out;
}

/** A recipe read: what was sent, every SysEx reply with its time, and core's check (null without replies). */
export interface RecipeRead {
  request: Uint8Array;
  replies: TimedSysex[];
  check: StorageItemCheck | null;
}

export interface ExchangeOptions {
  clock?: TimerClock;
  signal?: AbortSignal;
}

/**
 * Sends the recipe's dump request and collects every SysEx reply until the line is quiet, so a reply with a wrong
 * byte is shown and checked rather than waited past. Throws core's StorageRecipeError before sending when the
 * request can't be filled.
 */
export async function readRecipe(ports: SysexPorts, recipe: SysexStorageRecipe, params: StorageParams, options: ExchangeOptions = {}): Promise<RecipeRead> {
  const request = fillStorageRequest(recipe, params);
  const replies = await exchangeSysex(ports, request, { until: { quietMs: SANDBOX_QUIET_MS, maxMs: SANDBOX_MAX_MS }, paceMs: recipe.pace_ms, ...options });
  return { request, replies, check: replies.length ? checkStorageItem(recipe, replies.map((r) => r.data), params) : null };
}

/** Whether a check finds nothing wrong: every message matches with a right checksum, and count and lengths are right. */
export const checkOk = (c: StorageItemCheck): boolean => c.messages.every((m) => m.match && m.checksum !== false) && c.count === null && c.length.length === 0;

/** Every problem of a check, in reading order, as the sandbox lists them. */
export function checkProblems(c: StorageItemCheck, replies: readonly ArrayLike<number>[]): string[] {
  const hex = (b: number) => b.toString(16).toUpperCase().padStart(2, '0');
  const out: string[] = [];
  if (c.count) out.push(`Count: ${c.count}.`);
  for (const l of c.length) out.push(`Length: ${l}.`);
  c.messages.forEach((m, i) => {
    if (!m.match) {
      const got = replies[i]?.[m.mismatchAt!];
      out.push(
        got === undefined
          ? `Message ${i + 1} ends at byte ${m.mismatchAt}: the recipe expects ${m.expected} there.`
          : `Message ${i + 1}, byte ${m.mismatchAt}: got ${hex(got)}, the recipe expects ${m.expected}.`,
      );
    }
    if (m.checksum === false) out.push(`Message ${i + 1}: wrong checksum.`);
  });
  return out;
}

/** Raw text parsed: the messages to send, the bytes that are not part of a whole SysEx message, or why it isn't hex. */
export interface RawParse {
  messages: Uint8Array[];
  stray: number[];
  error: string | null;
}

export function parseRaw(text: string): RawParse {
  if (!text.trim()) return { messages: [], stray: [], error: null };
  let bytes: Uint8Array;
  try {
    bytes = parseBytes(text);
  } catch {
    return { messages: [], stray: [], error: 'Not hex bytes: write two hex digits per byte, such as F0 7E 7F 06 01 F7.' };
  }
  return { ...splitSysex(bytes), error: null };
}

/** One raw message sent and the replies it got. */
export interface RawExchange {
  sent: Uint8Array;
  replies: TimedSysex[];
}

/** Sends each message in turn, collecting every SysEx reply to it until the line is quiet. */
export async function sendRaw(ports: SysexPorts, messages: readonly Uint8Array[], options: ExchangeOptions = {}): Promise<RawExchange[]> {
  const out: RawExchange[] = [];
  for (const sent of messages) {
    const replies = await exchangeSysex(ports, sent, { until: { quietMs: SANDBOX_QUIET_MS, maxMs: SANDBOX_MAX_MS }, ...options });
    out.push({ sent, replies });
  }
  return out;
}

/** Each reply's gap: from the send for the first, from the previous reply for the others, ms. */
export const replyGaps = (replies: readonly TimedSysex[]): number[] => replies.map((r, i) => (i === 0 ? r.t : r.t - replies[i - 1].t));

/** Bytes in rows of `per`, each a view into `bytes` with the offset of its first byte; only the first `limit` bytes. */
export function hexRows(bytes: Uint8Array, per = 16, limit = Infinity): { offset: number; bytes: Uint8Array }[] {
  const out: { offset: number; bytes: Uint8Array }[] = [];
  const end = Math.min(bytes.length, limit);
  for (let i = 0; i < end; i += per) out.push({ offset: i, bytes: bytes.subarray(i, Math.min(i + per, end)) });
  return out;
}

// Writes. Write mode is off (Profiles proposal §7), so raw mode refuses what it can recognise as a write.

type Want = number | null;
type WriteTok = { k: 'byte'; v: number } | { k: 'any'; width: number; wild: boolean; field?: { name: string; offset: number; width: number; lsb: boolean } } | { k: 'data' };

const FIELD = /^\{(device|channel|bank|slot|message)(?:\+(0x[0-9A-Fa-f]+|\d+))?(?::([1-4])(?::(msb|lsb))?)?\}$/;

function writeTokens(template: string): WriteTok[] {
  return template
    .trim()
    .split(/\s+/)
    .map((w): WriteTok => {
      if (/^[0-9A-Fa-f]{2}$/.test(w)) return { k: 'byte', v: parseInt(w, 16) };
      if (w === '{data}') return { k: 'data' };
      if (w === '{checksum}') return { k: 'any', width: 1, wild: false };
      const m = FIELD.exec(w);
      if (!m) throw new StorageRecipeError(`write template "${template}": "${w}" is not allowed here`);
      const width = m[3] ? Number(m[3]) : 1;
      return { k: 'any', width, wild: m[1] === 'device' || m[1] === 'channel', field: { name: m[1], offset: m[2] ? Number(m[2]) : 0, width, lsb: m[4] === 'lsb' } };
    });
}

/** A field's bytes for a value given in `params`, null where none is given; false when the value doesn't fit. */
function fieldWants(f: NonNullable<Extract<WriteTok, { k: 'any' }>['field']>, params: Partial<StorageParams>): Want[] | false {
  const raw = f.name === 'device' ? params.deviceId : f.name === 'channel' ? (params.channel === undefined ? undefined : params.channel - 1) : f.name === 'bank' ? params.bank : f.name === 'slot' ? params.slot : params.message;
  if (raw === undefined) return Array<Want>(f.width).fill(null);
  const v = raw + f.offset;
  if (!Number.isInteger(v) || v < 0 || v >= 128 ** f.width) return false;
  const out: number[] = [];
  for (let i = f.width - 1; i >= 0; i--) out.push(Math.floor(v / 128 ** i) % 128);
  return f.lsb ? out.reverse() : out;
}

/**
 * Whether one message is the recipe's write message, the way core's matchStorageResponse reads a response: fixed
 * bytes must match; placeholders with a value in `params` must match it, the others (and {checksum}) any byte;
 * {data} takes whatever lies between the bytes before it and after it. False for a recipe without a write. Local
 * until Core has it (asked in #8).
 */
export function matchStorageWrite(recipe: SysexStorageRecipe, message: ArrayLike<number>, params: Partial<StorageParams> = {}): boolean {
  if (!recipe.write) return false;
  const head: Want[] = [];
  const tail: Want[] = [];
  let side = head;
  let data = false;
  for (const t of writeTokens(recipe.write)) {
    if (t.k === 'byte') side.push(t.v);
    else if (t.k === 'data') {
      side = tail;
      data = true;
    } else if (t.field) {
      const w = fieldWants(t.field, params);
      if (!w) return false;
      side.push(...w);
    } else side.push(null);
  }
  if (data ? message.length < head.length + tail.length : message.length !== head.length) return false;
  const fits = (want: Want, at: number) => want === null || message[at] === want;
  return head.every((w, i) => fits(w, i)) && tail.every((w, i) => fits(w, message.length - tail.length + i));
}

/**
 * The fixed start of the recipe's write message, by which raw mode knows a write to another address of the same
 * kind: its tokens up to and including the first one that differs from the recipe's request ({device} and {channel}
 * count as the same on both sides), or, without a request, up to the first placeholder other than {device} and
 * {channel}. {device} and {channel} are null (any byte). Null for a recipe without a write. Local until Core has it
 * (asked in #8).
 */
export function storageWriteHead(recipe: SysexStorageRecipe): (number | null)[] | null {
  if (!recipe.write) return null;
  const toks = writeTokens(recipe.write);
  const words = recipe.write.trim().split(/\s+/);
  const norm = (w: string) => (/^\{(device|channel)[}+:]/.test(w) ? '??' : w.toUpperCase());
  const req = recipe.request?.trim().split(/\s+/).map(norm);
  const out: (number | null)[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!req && !(t.k === 'byte' || (t.k === 'any' && t.wild))) break;
    if (t.k === 'byte') out.push(t.v);
    else if (t.k === 'any') out.push(...Array<null>(t.width).fill(null));
    if (req && norm(words[i]) !== req[i]) break;
  }
  return out;
}

/**
 * Whether a typed message could write to the device, by this profile's recipes: it matches a recipe's write or
 * response (a dump sent back restores it), or starts with a write's fixed head. A broken template recognises nothing.
 */
export function isWriteMessage(p: DeviceProfile, message: Uint8Array): boolean {
  for (const route of p.storage?.routes ?? []) {
    for (const recipe of Object.values(route.sysex_storage_recipes ?? {})) {
      if (!recipe) continue;
      try {
        if (matchStorageWrite(recipe, message)) return true;
        if (recipe.response && matchStorageResponse(recipe, message)) return true;
        const head = storageWriteHead(recipe);
        if (head && message.length >= head.length && head.every((b, i) => b === null || message[i] === b)) return true;
      } catch {
        // A broken template: nothing to recognise by.
      }
    }
  }
  return false;
}

/** Raw messages split into those sent and the writes refused. */
export function screenRaw(p: DeviceProfile, messages: readonly Uint8Array[]): { send: Uint8Array[]; refused: Uint8Array[] } {
  const send: Uint8Array[] = [];
  const refused: Uint8Array[] = [];
  for (const m of messages) (isWriteMessage(p, m) ? refused : send).push(m);
  return { send, refused };
}
