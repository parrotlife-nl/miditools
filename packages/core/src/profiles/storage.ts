/**
 * Storage recipes (Profiles proposal §4.1 `storage`, Librarian §6 and §8): how a device gives up and takes back one
 * item type, over SysEx or as files on a card or drive. Profiles' SysEx sandbox and the Librarian both use these
 * functions, so a recipe means the same everywhere. Only reading runs here; writing is left to the tools, which own
 * the safety rules around it (Librarian §11), and gets just the message builder.
 *
 * SysEx templates are hex bytes and placeholders, separated by spaces:
 *   {device} {channel} {bank} {slot} {message}   a value, as one 7-bit byte
 *   {slot+1} {channel+0x30}                      plus an offset (decimal, or hex with 0x)
 *   {slot:2} {slot:2:lsb}                        as 2 (up to 4) 7-bit bytes, most significant first unless :lsb
 *   {data}                                       the item's data, packed; in responses the run of any length
 *   {checksum}                                   one checksum byte over recipe.checksum.from up to here
 *   xx                                           (responses) any one byte
 * {channel} is the 0-based channel nibble (channel 1 → 0); {bank} and {slot} are 0-based, as devices number them
 * in SysEx; {message} is the index of the message within a multi-message item.
 */
import { exchangeSysex, type SysexPorts } from '../midi/exchange';
import type { MidiMessage } from '../midi/types';
import type { TimerClock } from '../scheduler/clock';
import type { ProfileProblem } from './schema';
import type { FileStorageRecipe, ProfileStorage, StorageChecksum, StorageNameLocation, StoragePacking, SysexStorageRecipe } from './types';

/** A storage recipe that cannot be used as written (a broken template, a value that does not fit). */
export class StorageRecipeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageRecipeError';
  }
}

/** The values a template is filled with. */
export interface StorageParams {
  /** 0-based slot. */
  slot: number;
  /** 0-based bank. */
  bank?: number;
  /** SysEx device id, 0–127. */
  deviceId?: number;
  /** MIDI channel 1–16 (the template's {channel} is 0-based). */
  channel?: number;
  /** Index of the message within the item. */
  message?: number;
}

type FieldName = 'device' | 'channel' | 'bank' | 'slot' | 'message';
type Tok =
  | { k: 'byte'; v: number }
  | { k: 'any' }
  | { k: 'field'; field: FieldName; offset: number; width: number; lsb: boolean }
  | { k: 'data' }
  | { k: 'checksum' };
type TemplateKind = 'request' | 'response' | 'write';

const FIELD = /^\{(device|channel|bank|slot|message)(?:\+(0x[0-9A-Fa-f]+|\d+))?(?::([1-4])(?::(msb|lsb))?)?\}$/;
const ALLOWED: Record<TemplateKind, { any: boolean; message: boolean; data: [number, number]; checksum: boolean }> = {
  request: { any: false, message: false, data: [0, 0], checksum: true },
  response: { any: true, message: true, data: [1, 1], checksum: true },
  write: { any: false, message: false, data: [0, 1], checksum: true },
};

const parsed = new Map<string, Tok[]>();

function parseTemplate(text: string, kind: TemplateKind): Tok[] {
  const key = `${kind}:${text}`;
  const hit = parsed.get(key);
  if (hit) return hit;
  const allow = ALLOWED[kind];
  const fail = (why: string): never => {
    throw new StorageRecipeError(`${kind} template "${text}": ${why}`);
  };
  const words = text.trim().split(/\s+/);
  const toks = words.map((w, i): Tok => {
    if (/^[0-9A-Fa-f]{2}$/.test(w)) {
      const v = parseInt(w, 16);
      const edge = i === 0 ? 0xf0 : i === words.length - 1 ? 0xf7 : -1;
      if (edge >= 0 && v !== edge) fail(`must ${i === 0 ? 'start with F0' : 'end with F7'}`);
      if (edge < 0 && v > 0x7f) fail(`${w} is not a data byte (00–7F)`);
      return { k: 'byte', v };
    }
    if (i === 0 || i === words.length - 1) fail(`must start with F0 and end with F7`);
    if (w === 'xx' && allow.any) return { k: 'any' };
    if (w === '{data}') return { k: 'data' };
    if (w === '{checksum}' && allow.checksum) return { k: 'checksum' };
    const m = FIELD.exec(w);
    if (m && (m[1] !== 'message' || allow.message)) {
      return { k: 'field', field: m[1] as FieldName, offset: m[2] ? Number(m[2]) : 0, width: m[3] ? Number(m[3]) : 1, lsb: m[4] === 'lsb' };
    }
    return fail(`"${w}" is not allowed here`);
  });
  const count = (k: Tok['k']) => toks.filter((t) => t.k === k).length;
  const [minData, maxData] = allow.data;
  if (count('data') < minData || count('data') > maxData) fail(minData ? 'needs exactly one {data}' : maxData ? 'has more than one {data}' : '{data} is not allowed here');
  if (count('checksum') > 1) fail('has more than one {checksum}');
  parsed.set(key, toks);
  return toks;
}

const tokWidth = (t: Tok) => (t.k === 'field' ? t.width : t.k === 'data' ? 0 : 1);

function fieldValue(t: Extract<Tok, { k: 'field' }>, p: Partial<StorageParams>): number | undefined {
  switch (t.field) {
    case 'device':
      return p.deviceId;
    case 'channel':
      return p.channel === undefined ? undefined : p.channel - 1;
    case 'bank':
      return p.bank;
    case 'slot':
      return p.slot;
    case 'message':
      return p.message;
  }
}

function fieldBytes(t: Extract<Tok, { k: 'field' }>, value: number): number[] {
  const v = value + t.offset;
  if (!Number.isInteger(v) || v < 0 || v >= 128 ** t.width) {
    throw new StorageRecipeError(`{${t.field}} = ${value}${t.offset ? ` + ${t.offset}` : ''} does not fit in ${t.width} 7-bit byte${t.width > 1 ? 's' : ''}`);
  }
  const out: number[] = [];
  for (let i = t.width - 1; i >= 0; i--) out.push(Math.floor(v / 128 ** i) % 128);
  return t.lsb ? out.reverse() : out;
}

function render(toks: Tok[], p: Partial<StorageParams>, packed: ArrayLike<number> | null, checksum: StorageChecksum | undefined): Uint8Array {
  const out: number[] = [];
  let checksumAt = -1;
  for (const t of toks) {
    if (t.k === 'byte') out.push(t.v);
    else if (t.k === 'any') out.push(0);
    else if (t.k === 'checksum') {
      checksumAt = out.length;
      out.push(0);
    } else if (t.k === 'data') {
      if (!packed) throw new StorageRecipeError('the template has {data}: give the item data');
      out.push(...Array.from(packed));
    } else {
      const v = fieldValue(t, p);
      if (v === undefined) throw new StorageRecipeError(`the template has {${t.field}}: give ${t.field === 'device' ? 'deviceId' : t.field}`);
      out.push(...fieldBytes(t, v));
    }
  }
  if (checksumAt >= 0) {
    if (!checksum) throw new StorageRecipeError('the template has {checksum} but the recipe no checksum');
    out[checksumAt] = storageChecksum(checksum.type, out.slice(checksum.from, checksumAt));
  }
  return Uint8Array.from(out);
}

/** The dump request for one item. */
export function fillStorageRequest(recipe: SysexStorageRecipe, params: StorageParams): Uint8Array {
  if (!recipe.request) throw new StorageRecipeError('the storage recipe has no request');
  return render(parseTemplate(recipe.request, 'request'), params, null, recipe.checksum);
}

/** The write (store) message for one item; `data` (unpacked) fills {data}, packed as the recipe says. */
export function fillStorageWrite(recipe: SysexStorageRecipe, params: StorageParams, data?: ArrayLike<number>): Uint8Array {
  if (!recipe.write) throw new StorageRecipeError('the storage recipe has no write message');
  return render(parseTemplate(recipe.write, 'write'), params, data ? pack7bit(data, recipe.packing ?? 'none') : null, recipe.checksum);
}

/** One response byte: a value to match, or null for any byte. */
type Want = number | null;

/**
 * A template for `params` as the bytes before {data} and after it; a template without {data} is all head. Placeholders
 * without a value in `params`, `xx` and {checksum} are null (any byte).
 */
function templateBytes(text: string, kind: TemplateKind, params: Partial<StorageParams>): { head: Want[]; tail: Want[]; data: boolean } {
  const head: Want[] = [];
  const tail: Want[] = [];
  let side = head;
  let data = false;
  for (const t of parseTemplate(text, kind)) {
    if (t.k === 'byte') side.push(t.v);
    else if (t.k === 'data') {
      side = tail;
      data = true;
    } else if (t.k === 'field') {
      const v = fieldValue(t, params);
      side.push(...(v === undefined ? Array<Want>(t.width).fill(null) : fieldBytes(t, v)));
    } else side.push(null);
  }
  return { head, tail, data };
}

function responseBytes(recipe: SysexStorageRecipe, params: Partial<StorageParams>): { head: Want[]; tail: Want[] } {
  if (!recipe.response) throw new StorageRecipeError('the storage recipe has no response');
  return templateBytes(recipe.response, 'response', params);
}

/**
 * The first byte of `message` that does not fit the response template, and what the template wanted there; null when
 * it fits. {data} takes whatever lies between the bytes before it (from the start) and after it (from the end). A
 * message too short for both is read as if {data} were empty, so the index can be the message length (a missing byte).
 */
function responseMismatch(recipe: SysexStorageRecipe, message: ArrayLike<number>, params: Partial<StorageParams>): { at: number; want: Want } | null {
  const { head, tail } = responseBytes(recipe, params);
  const fits = (want: Want, at: number) => at < message.length && (want === null || message[at] === want);
  for (let i = 0; i < head.length; i++) if (!fits(head[i], i)) return { at: i, want: head[i] };
  const start = Math.max(head.length, message.length - tail.length);
  for (let i = 0; i < tail.length; i++) if (!fits(tail[i], start + i)) return { at: start + i, want: tail[i] };
  return null;
}

/**
 * Whether one message matches the recipe's response. Placeholders with a value in `params` must match it (the
 * device answered for that slot); the others match any byte.
 */
export function matchStorageResponse(recipe: SysexStorageRecipe, message: ArrayLike<number>, params: Partial<StorageParams> = {}): boolean {
  return responseMismatch(recipe, message, params) === null;
}

/**
 * Whether one message is the recipe's write (store) message, with the same rules as `matchStorageResponse`. A write
 * without {data} must match byte for byte, at its exact length. False when the recipe has no write.
 */
export function matchStorageWrite(recipe: SysexStorageRecipe, message: ArrayLike<number>, params: Partial<StorageParams> = {}): boolean {
  if (!recipe.write) return false;
  const { head, tail, data } = templateBytes(recipe.write, 'write', params);
  if (data ? message.length < head.length + tail.length : message.length !== head.length) return false;
  const fits = (want: Want, at: number) => want === null || message[at] === want;
  if (!head.every((w, i) => fits(w, i))) return false;
  const start = message.length - tail.length;
  return tail.every((w, i) => fits(w, start + i));
}

/** What a received write message says (see readStorageWrite). */
export interface StorageWriteRead {
  /** Read from the message where the template has {slot}; absent when it has none. */
  slot?: number;
  /** Read from the message where the template has {bank}; absent when it has none. */
  bank?: number;
  /** The {data} run unpacked as the recipe packs it; null when the template has no {data}. */
  data: Uint8Array | null;
  /** Whether the {checksum} byte is right; true when the template has none. */
  checksum: boolean;
}

/**
 * Reads a write (store) message: the {slot} and {bank} it addresses and its unpacked data. Null when the message is not
 * the recipe's write for `params` (matchStorageWrite) or a placeholder that occurs twice holds two values: such a
 * message addresses no one slot. Throws StorageRecipeError for a write template with {checksum} in a recipe without a
 * checksum, as fillStorageWrite does.
 */
export function readStorageWrite(recipe: SysexStorageRecipe, message: ArrayLike<number>, params: Partial<StorageParams> = {}): StorageWriteRead | null {
  if (!recipe.write || !matchStorageWrite(recipe, message, params)) return null;
  const toks = parseTemplate(recipe.write, 'write');
  const dataAt = toks.findIndex((t) => t.k === 'data');
  const tailWidth = dataAt < 0 ? 0 : toks.slice(dataAt + 1).reduce((n, t) => n + tokWidth(t), 0);
  const bytes = Array.from(message);
  const read: Partial<Record<FieldName, number>> = {};
  let checksum = true;
  let at = 0;
  for (const [i, t] of toks.entries()) {
    if (i === dataAt) {
      at = bytes.length - tailWidth;
      continue;
    }
    if (t.k === 'field') {
      const raw = bytes.slice(at, at + t.width);
      const v = (t.lsb ? raw.reverse() : raw).reduce((n, b) => n * 128 + b, 0) - t.offset;
      if (read[t.field] !== undefined && read[t.field] !== v) return null;
      read[t.field] = v;
    } else if (t.k === 'checksum') {
      if (!recipe.checksum) throw new StorageRecipeError('the template has {checksum} but the recipe no checksum');
      checksum = bytes[at] === storageChecksum(recipe.checksum.type, bytes.slice(recipe.checksum.from, at));
    }
    at += tokWidth(t);
  }
  const headWidth = dataAt < 0 ? 0 : toks.slice(0, dataAt).reduce((n, t) => n + tokWidth(t), 0);
  const out: StorageWriteRead = {
    data: dataAt < 0 ? null : unpack7bit(bytes.slice(headWidth, bytes.length - tailWidth), recipe.packing ?? 'none'),
    checksum,
  };
  if (read.slot !== undefined) out.slot = read.slot;
  if (read.bank !== undefined) out.bank = read.bank;
  return out;
}

/**
 * The response message's checksum byte index, a fixed distance from the end (only {data} before it has a variable
 * length); -1 when the recipe has no checksum or response, or the message is too short to hold one.
 */
export function storageChecksumIndex(recipe: SysexStorageRecipe, message: ArrayLike<number>): number {
  if (!recipe.checksum || !recipe.response) return -1;
  const toks = parseTemplate(recipe.response, 'response');
  const i = toks.findIndex((t) => t.k === 'checksum');
  if (i < 0) return -1;
  const after = toks.slice(i + 1).reduce((n, t) => n + tokWidth(t), 0);
  const at = message.length - 1 - after;
  return at < recipe.checksum.from ? -1 : at;
}

/**
 * The write template's fixed start: its tokens up to and including the first that differs from the request template,
 * so the head ends at the byte that makes a message a write (a DT1 rather than an RQ1) and catches a write to any
 * address. It also ends before any placeholder other than {device} and {channel}, which count as any byte (null) and
 * as equal on both sides. Without a request template it runs to that first placeholder. Null when the recipe has no
 * write.
 */
export function storageWriteHead(recipe: SysexStorageRecipe): (number | null)[] | null {
  if (!recipe.write) return null;
  const request = recipe.request ? parseTemplate(recipe.request, 'request') : null;
  const out: (number | null)[] = [];
  const wildcard = (t: Tok | undefined) => t?.k === 'field' && (t.field === 'device' || t.field === 'channel');
  const same = (a: Tok, b: Tok | undefined) =>
    b !== undefined && (a.k === 'byte' ? b.k === 'byte' && b.v === a.v : wildcard(a) && wildcard(b) && (a as { width: number }).width === (b as { width: number }).width);
  parseTemplate(recipe.write, 'write').every((t, i) => {
    if (t.k === 'byte') out.push(t.v);
    else if (wildcard(t)) out.push(...Array<null>((t as { width: number }).width).fill(null));
    else return false;
    return !request || same(t, request[i]);
  });
  return out;
}

function layout(recipe: SysexStorageRecipe): { head: number; tail: number } {
  if (!recipe.response) throw new StorageRecipeError('the storage recipe has no response');
  const toks = parseTemplate(recipe.response, 'response');
  const at = toks.findIndex((t) => t.k === 'data');
  const sum = (ts: Tok[]) => ts.reduce((n, t) => n + tokWidth(t), 0);
  return { head: sum(toks.slice(0, at)), tail: sum(toks.slice(at + 1)) };
}

const countProblem = (recipe: SysexStorageRecipe, got: number): string | null => {
  const want = recipe.messages ?? 1;
  return got === want ? null : `expected ${want} message${want === 1 ? '' : 's'}, got ${got}`;
};

function sizeProblems(recipe: SysexStorageRecipe, messages: readonly ArrayLike<number>[]): string[] {
  if (recipe.length === undefined) return [];
  const out: string[] = [];
  messages.forEach((m, i) => {
    const len = Array.isArray(recipe.length) ? recipe.length[i] : (recipe.length as number);
    if (len !== undefined && m.length !== len) out.push(`message ${i + 1}: expected ${len} bytes, got ${m.length}`);
  });
  return out;
}

/** Problems with the number and sizes of an item's messages against `messages` and `length` (empty when right). */
export function checkStorageLength(recipe: SysexStorageRecipe, messages: readonly ArrayLike<number>[]): string[] {
  const count = countProblem(recipe, messages.length);
  return [...(count ? [count] : []), ...sizeProblems(recipe, messages)];
}

/** The checksum byte over `bytes`. */
export function storageChecksum(type: StorageChecksum['type'], bytes: ArrayLike<number>): number {
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) acc = type === 'xor7' ? acc ^ bytes[i] : acc + bytes[i];
  if (type === 'roland') return (128 - (acc % 128)) % 128;
  return acc & 0x7f;
}

/** Whether one response message carries the right checksum; true when the recipe has none. */
export function verifyStorageChecksum(recipe: SysexStorageRecipe, message: ArrayLike<number>): boolean {
  if (!recipe.checksum || !recipe.response || !parseTemplate(recipe.response, 'response').some((t) => t.k === 'checksum')) return true;
  const at = storageChecksumIndex(recipe, message);
  if (at < 0) return false;
  return message[at] === storageChecksum(recipe.checksum.type, Array.from(message).slice(recipe.checksum.from, at));
}

/** 8-bit data → 7-bit bytes. `none` passes data through and refuses bytes above 7F. */
export function pack7bit(data: ArrayLike<number>, packing: StoragePacking = '7bit-msb-first'): Uint8Array {
  const bytes = Array.from(data);
  if (packing === 'none') {
    const bad = bytes.findIndex((b) => b > 0x7f);
    if (bad >= 0) throw new StorageRecipeError(`byte ${bad} (${bytes[bad]}) does not fit in 7 bits and the recipe packs nothing`);
    return Uint8Array.from(bytes);
  }
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i += 7) {
    const group = bytes.slice(i, i + 7);
    let top = 0;
    group.forEach((b, j) => {
      if (b & 0x80) top |= 1 << (packing === '7bit-msb-first' ? j : 6 - j);
    });
    out.push(top, ...group.map((b) => b & 0x7f));
  }
  return Uint8Array.from(out);
}

/** 7-bit bytes → 8-bit data; a last, shorter group is unpacked as far as it goes. */
export function unpack7bit(packed: ArrayLike<number>, packing: StoragePacking = '7bit-msb-first'): Uint8Array {
  const bytes = Array.from(packed);
  if (packing === 'none') return Uint8Array.from(bytes);
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i += 8) {
    const top = bytes[i];
    bytes.slice(i + 1, i + 8).forEach((b, j) => {
      const bit = 1 << (packing === '7bit-msb-first' ? j : 6 - j);
      out.push((b & 0x7f) | (top & bit ? 0x80 : 0));
    });
  }
  return Uint8Array.from(out);
}

const unpackedSize = (packed: number, packing: StoragePacking) =>
  packing === 'none' ? packed : Math.floor(packed / 8) * 7 + Math.max(0, (packed % 8) - 1);

/** An item's data: every message's {data} run unpacked, in order. */
export function decodeStorageItem(recipe: SysexStorageRecipe, messages: readonly ArrayLike<number>[]): Uint8Array {
  const { head, tail } = layout(recipe);
  const parts = messages.map((m) => unpack7bit(Array.from(m).slice(head, m.length - tail), recipe.packing ?? 'none'));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The dump messages a device sends for one item (the simulated device answers with these, and tools can build test
 * dumps). With several messages, `length` says how the data is split; `xx` bytes are sent as 00.
 */
export function buildStorageDump(recipe: SysexStorageRecipe, params: StorageParams, data: ArrayLike<number>): Uint8Array[] {
  if (!recipe.response) throw new StorageRecipeError('the storage recipe has no response');
  const toks = parseTemplate(recipe.response, 'response');
  const packing = recipe.packing ?? 'none';
  const count = recipe.messages ?? 1;
  const fixed = toks.reduce((n, t) => n + tokWidth(t), 0);
  const bytes = Array.from(data);
  const out: Uint8Array[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const len = Array.isArray(recipe.length) ? recipe.length[i] : recipe.length;
    if (count > 1 && len === undefined) throw new StorageRecipeError('a dump of several messages needs length to split its data');
    const take = i === count - 1 && len === undefined ? bytes.length - at : unpackedSize(len! - fixed, packing);
    out.push(render(toks, { ...params, message: i }, pack7bit(bytes.slice(at, at + take), packing), recipe.checksum));
    at += take;
  }
  if (at !== bytes.length) throw new StorageRecipeError(`the item has ${bytes.length} bytes; the recipe's messages hold ${at}`);
  return out;
}

/** The item name at the recipe's name location, trailing spaces and NULs dropped; null without a location or data. */
export function decodeStorageName(recipe: { name?: StorageNameLocation }, data: ArrayLike<number>): string | null {
  const loc = recipe.name;
  if (!loc || data.length < loc.offset + loc.length) return null;
  let s = '';
  for (let i = loc.offset; i < loc.offset + loc.length; i++) {
    const c = data[i];
    if (c === 0) break;
    s += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '?';
  }
  return s.replace(/\s+$/, '');
}

/** The verdict on one received message of an item (see checkStorageItem). */
export interface StorageMessageCheck {
  /** It fits the response template for these params. */
  match: boolean;
  /** Index of the first byte that doesn't fit; the message length when the message ends early. Absent when match. */
  mismatchAt?: number;
  /** What the template wanted there: two hex digits ("41"), or "any byte" where the message ended early. */
  expected?: string;
  /** verifyStorageChecksum; absent when the recipe has no checksum. */
  checksum?: boolean;
}

export interface StorageItemCheck {
  messages: StorageMessageCheck[];
  /** Messages whose size differs from the recipe's `length`. */
  length: string[];
  /** The number of messages differs from `messages` (default 1); else null. */
  count: string | null;
  /** The item name, when every message matches and the recipe has a name location; else null. */
  name: string | null;
}

/**
 * One report on a received item, so every tool gives the same verdict. Message i is matched with `message: i`, as
 * readStorageItem reads it. The count problem is in `count` only, not repeated in `length`.
 */
export function checkStorageItem(recipe: SysexStorageRecipe, messages: readonly ArrayLike<number>[], params: StorageParams): StorageItemCheck {
  const checks = messages.map((m, i): StorageMessageCheck => {
    const miss = responseMismatch(recipe, m, { ...params, message: i });
    const out: StorageMessageCheck = { match: miss === null };
    if (miss) {
      out.mismatchAt = miss.at;
      out.expected = miss.want === null ? 'any byte' : miss.want.toString(16).toUpperCase().padStart(2, '0');
    }
    if (recipe.checksum) out.checksum = verifyStorageChecksum(recipe, m);
    return out;
  });
  const allMatch = messages.length > 0 && checks.every((c) => c.match);
  return {
    messages: checks,
    length: sizeProblems(recipe, messages),
    count: countProblem(recipe, messages.length),
    name: allMatch && recipe.name ? decodeStorageName(recipe, decodeStorageItem(recipe, messages)) : null,
  };
}

export interface StorageReadOptions {
  bank?: number;
  deviceId?: number;
  /** 1–16. */
  channel?: number;
  /** Longest wait for the next message, ms. Default 2000. */
  timeoutMs?: number;
  clock?: TimerClock;
  /** Cancels the read, e.g. when the user stops a backup. */
  signal?: AbortSignal;
}

export interface StorageItemRead {
  request: Uint8Array;
  /** The item's messages as they arrived. */
  messages: MidiMessage[];
  /** Unpacked data. */
  data: Uint8Array;
  name: string | null;
  /** Wrong lengths and checksums; the data is still returned, for the sandbox to show. */
  problems: string[];
}

/**
 * Reads one item: sends the dump request (paced by `pace_ms`) and collects `messages` matching responses. Rejects
 * with a SysexTimeoutError when the device does not answer in time.
 */
export async function readStorageItem(ports: SysexPorts, recipe: SysexStorageRecipe, slot: number, options: StorageReadOptions = {}): Promise<StorageItemRead> {
  const params: StorageParams = { slot, bank: options.bank, deviceId: options.deviceId, channel: options.channel };
  const request = fillStorageRequest(recipe, params);
  const messages = await exchangeSysex(ports, request, {
    count: recipe.messages ?? 1,
    accept: (d, i) => matchStorageResponse(recipe, d, { ...params, message: i }),
    timeoutMs: options.timeoutMs,
    paceMs: recipe.pace_ms,
    clock: options.clock,
    signal: options.signal,
  });
  const bytes = messages.map((m) => m.data);
  const problems = checkStorageLength(recipe, bytes);
  bytes.forEach((b, i) => {
    if (!verifyStorageChecksum(recipe, b)) problems.push(`message ${i + 1}: wrong checksum`);
  });
  const data = decodeStorageItem(recipe, bytes);
  return { request, messages, data, name: decodeStorageName(recipe, data), problems };
}

// File storage recipes.

type FilePart = string | { field: 'slot' | 'bank'; offset: number; width: number } | { field: 'name' } | { field: 'any' };
const FILE_FIELD = /\{(slot|bank)(?:\+(\d+))?(?::(\d))?\}|\{name\}|\*/g;

function parseFileTemplate(text: string): FilePart[] {
  const parts: FilePart[] = [];
  let last = 0;
  for (const m of text.matchAll(FILE_FIELD)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[0] === '*') parts.push({ field: 'any' });
    else if (m[0] === '{name}') parts.push({ field: 'name' });
    else parts.push({ field: m[1] as 'slot' | 'bank', offset: m[2] ? Number(m[2]) : 0, width: m[3] ? Number(m[3]) : 0 });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  for (const p of parts) if (typeof p === 'string' && /[{}]/.test(p)) throw new StorageRecipeError(`file template "${text}": "${p}" has a placeholder that is not {slot}, {bank} or {name}`);
  return parts;
}

/** The path (from the card or drive root) of one item's file. */
export function storageFilePath(recipe: FileStorageRecipe, params: { slot?: number; bank?: number; name?: string }): string {
  const fill = (text: string) =>
    parseFileTemplate(text)
      .map((p) => {
        if (typeof p === 'string') return p;
        if (p.field === 'any') throw new StorageRecipeError(`"${text}" has * and names no single file`);
        const v = params[p.field];
        if (v === undefined) throw new StorageRecipeError(`"${text}" has {${p.field}}: give ${p.field}`);
        return p.field === 'name' ? String(v) : String((v as number) + p.offset).padStart(p.width, '0');
      })
      .join('');
  return `${fill(recipe.folder)}/${fill(recipe.file)}`;
}

/**
 * Whether `path` (from the card or drive root, / or \ separated) is a file of this recipe, and which slot, bank and
 * name it holds. Case is ignored: cards and USB drives are FAT, where devices and computers disagree on case.
 */
export function matchStorageFile(recipe: FileStorageRecipe, path: string): { slot?: number; bank?: number; name?: string } | null {
  const fields: FilePart[] = [];
  const re = (text: string) =>
    parseFileTemplate(text)
      .map((p) => {
        if (typeof p === 'string') return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        fields.push(p);
        if (p.field === 'any' || p.field === 'name') return p.field === 'any' ? '[^/]*?' : '([^/]*?)';
        return p.width ? `(\\d{${p.width},})` : '(\\d+)';
      })
      .join('');
  const full = new RegExp(`^${re(recipe.folder)}/${re(recipe.file)}$`, 'i');
  const m = full.exec(path.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (!m) return null;
  const out: { slot?: number; bank?: number; name?: string } = {};
  let g = 1;
  for (const p of fields) {
    if (typeof p === 'string' || p.field === 'any') continue;
    const v = m[g++];
    if (p.field === 'name') out.name = v;
    else {
      const n = Number(v) - p.offset;
      if (n < 0) return null;
      out[p.field] = n;
    }
  }
  return out;
}

// Validation: what the schema cannot say.

/** Problems with the storage recipes of a profile's `storage` section (empty when every recipe is usable). */
export function storageRecipeProblems(storage: ProfileStorage | undefined): ProfileProblem[] {
  const out: ProfileProblem[] = [];
  // The message names where the problem was found; the path can point further in.
  const push = (where: string, path: string, why: string) => out.push({ path, message: `${where}: ${why}` });
  (storage?.routes ?? []).forEach((route, r) => {
    const at = `storage.routes[${r}]`;
    const sysex = Object.entries(route.sysex_storage_recipes ?? {});
    const files = Object.entries(route.file_storage_recipes ?? {});
    if (sysex.length && route.type === 'files') push(at, `${at}.sysex_storage_recipes`, 'a files route has file_storage_recipes, not sysex_storage_recipes');
    if (files.length && route.type !== 'files') push(at, `${at}.file_storage_recipes`, `a ${route.type} route has sysex_storage_recipes, not file_storage_recipes`);
    for (const [map, recipes] of [['sysex_storage_recipes', sysex], ['file_storage_recipes', files]] as const) {
      for (const [item] of recipes) {
        if (!route.items.includes(item as never)) push(at, `${at}.${map}.${item}`, `a storage recipe for ${item}, which the route does not list in items`);
      }
    }
    for (const [item, recipe] of sysex) {
      const where = `${at}.sysex_storage_recipes.${item}`;
      const problem = (field: string | null, why: string) => push(where, field ? `${where}.${field}` : where, why);
      if (route.type === 'sysex' && (!recipe.request || !recipe.response)) problem(null, 'a sysex route reads: give request and response');
      if (route.type === 'receive_only') {
        if (recipe.request || recipe.response) problem(null, 'a receive_only route cannot be read: no request or response');
        if (!recipe.write) problem(null, 'a receive_only route needs write');
      }
      const templates: [TemplateKind, string | undefined][] = [
        ['request', recipe.request],
        ['response', recipe.response],
        ['write', recipe.write],
      ];
      const toks: Partial<Record<TemplateKind, Tok[]>> = {};
      for (const [kind, text] of templates) {
        if (text === undefined) continue;
        try {
          toks[kind] = parseTemplate(text, kind);
        } catch (err) {
          problem(kind, (err as Error).message);
        }
      }
      for (const kind of ['request', 'response', 'write'] as const) {
        const ts = toks[kind];
        if (!ts) continue;
        const i = ts.findIndex((t) => t.k === 'checksum');
        if (i >= 0 && !recipe.checksum) problem(kind, `the ${kind} has {checksum}: give checksum`);
        if (i >= 0 && recipe.checksum && ts.slice(0, i).reduce((n, t) => n + tokWidth(t), 0) <= recipe.checksum.from && !ts.slice(0, i).some((t) => t.k === 'data')) {
          problem('checksum.from', `checksum.from ${recipe.checksum.from} is not before the ${kind}'s {checksum}`);
        }
      }
      if (recipe.checksum && toks.response && !toks.response.some((t) => t.k === 'checksum')) problem('response', 'checksum is given but the response has no {checksum}');
      const messages = recipe.messages ?? 1;
      if (Array.isArray(recipe.length) && recipe.length.length !== messages) problem('length', `length lists ${recipe.length.length} messages, messages says ${messages}`);
      if (toks.write?.some((t) => t.k === 'data') && messages > 1) problem('write', 'a write with {data} carries one message; an item of several messages is restored by sending its dump back');
      if (recipe.name && !recipe.response) problem('name', 'name needs a response to read the data from');
    }
    for (const [item, recipe] of files) {
      const where = `${at}.file_storage_recipes.${item}`;
      for (const field of ['folder', 'file'] as const) {
        try {
          parseFileTemplate(recipe[field]);
        } catch (err) {
          push(where, `${where}.${field}`, (err as Error).message);
        }
      }
    }
  });
  return out;
}
