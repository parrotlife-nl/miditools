/**
 * A simulated SysEx device with memory (Core spec §4.1, Librarian proposal §16), written as if it lived in core next
 * to simulatedDeviceFor, which it wraps: dump requests are answered from memory, so a restore can be read back;
 * `writable` makes the recipe's write message store its data; `drop` and `badChecksum` make it lose or damage
 * chosen answers, to test retries. Core takes this over later; until then the Librarian keeps it here (Core spec §3).
 */
import { buildStorageDump, fillStorageRequest, fillStorageWrite, formatBytes, matchStorageWrite, SIMULATED_DEVICE_ID, simulatedDeviceFor, unpack7bit } from '@miditools/core';
import type { DeviceProfile, StorageItemType, SysexDevice, SysexDeviceOptions, SysexRule, SysexStorageRecipe } from '@miditools/core';
import { readableTypes, slotKey, slotsOf, type SlotRef } from '../slots';

export interface StorageDeviceOptions extends Omit<SysexDeviceOptions, 'identity' | 'storage'> {
  /** Whether a message matching a recipe's write (with {data}) stores the data in that slot. Required: a test says which device it means. */
  writable: boolean;
  /**
   * Answer nothing to this request. `index` counts every request the device received, from 0 (Identity Requests
   * too), so a test can drop the first try at a slot and let the retry through.
   */
  drop?: (request: Uint8Array, index: number) => boolean;
  /** Answer with a wrong checksum (the checksum byte of the last message, changed by one). Same `index`. */
  badChecksum?: (request: Uint8Array, index: number) => boolean;
}

export interface StorageDevice extends SysexDevice {
  /** A copy of the unpacked data in a slot, or undefined when the slot holds nothing. */
  memory(type: StorageItemType, slot: number, bank?: number): Uint8Array | undefined;
  /** Puts data in a slot, as editing a sound on the device would. */
  store(type: StorageItemType, slot: number, data: ArrayLike<number>, bank?: number): void;
}

/** Bytes a template word takes: {x:N} N bytes, {data} none (its length varies), the rest one. */
function widths(template: string): { words: string[]; width: (w: string) => number } {
  return { words: template.trim().split(/\s+/), width: (w) => (w === '{data}' ? 0 : Number(/^\{[a-z]+(?:\+[^:}]+)?:([1-4])/.exec(w)?.[1] ?? 1)) };
}

/** How many fixed bytes sit before and after {data} in a template. */
function around(template: string): { head: number; tail: number } {
  const { words, width } = widths(template);
  const at = words.indexOf('{data}');
  const sum = (ws: string[]) => ws.reduce((n, w) => n + width(w), 0);
  return { head: sum(words.slice(0, at)), tail: sum(words.slice(at + 1)) };
}

/** Bytes after the response's {checksum}, so its place counts from the end; null without one. */
function checksumFromEnd(recipe: SysexStorageRecipe): number | null {
  if (!recipe.checksum || !recipe.response) return null;
  const { words, width } = widths(recipe.response);
  const at = words.indexOf('{checksum}');
  return at < 0 ? null : words.slice(at + 1).reduce((n, w) => n + width(w), 0);
}

/**
 * A device for `profile` holding `items` (unpacked data per type and slot). It answers the Identity Request as
 * simulatedDeviceFor does, and dump requests for any slot of the profile's readable item types that holds data; an
 * empty slot gets no answer.
 */
export function storageDeviceFor(
  profile: Pick<DeviceProfile, 'id' | 'identity' | 'storage'>,
  items: Partial<Record<StorageItemType, { slot: number; bank?: number; data: ArrayLike<number> }[]>> = {},
  options: StorageDeviceOptions,
): StorageDevice {
  const { writable, drop, badChecksum, rules = [], ...rest } = options;
  const deviceId = rest.deviceId ?? SIMULATED_DEVICE_ID;
  const channel = rest.channel ?? 1;
  const types = readableTypes(profile);
  const mem = new Map<string, Uint8Array>();
  const store = (type: StorageItemType, slot: number, data: ArrayLike<number>, bank?: number) => mem.set(slotKey({ type, slot, bank }), Uint8Array.from(data));
  for (const [type, list] of Object.entries(items)) for (const it of list ?? []) store(type as StorageItemType, it.slot, it.data, it.bank);

  const params = (r: SlotRef) => ({ slot: r.slot, bank: r.bank, deviceId, channel });
  // Every dump request the device knows, by its bytes.
  const requests = new Map<string, { ref: SlotRef; recipe: SysexStorageRecipe }>();
  for (const t of types) for (const ref of slotsOf(t)) requests.set(formatBytes(fillStorageRequest(t.recipe, params(ref))), { ref, recipe: t.recipe });

  function writeOf(msg: Uint8Array): { ref: SlotRef; data: Uint8Array } | null {
    if (!writable) return null;
    for (const t of types) {
      const w = t.recipe.write;
      if (!w || !w.includes('{data}')) continue;
      for (const ref of slotsOf(t)) {
        if (!matchStorageWrite(t.recipe, msg, params(ref))) continue;
        const { head, tail } = around(w);
        const data = unpack7bit(msg.slice(head, msg.length - tail), t.recipe.packing ?? 'none');
        // Only a write with the right checksum is stored, as a device ignores a damaged one.
        if (formatBytes(fillStorageWrite(t.recipe, params(ref), data)) === formatBytes(msg)) return { ref, data };
      }
    }
    return null;
  }

  let dev: SysexDevice;
  const index = () => dev.requests.length - 1;
  const memoryRule: SysexRule = {
    match: (req) => requests.has(formatBytes(req)) || writeOf(req) !== null,
    reply: (req) => {
      const i = index();
      const write = writeOf(req);
      if (write) {
        store(write.ref.type, write.ref.slot, write.data, write.ref.bank);
        return [];
      }
      const hit = requests.get(formatBytes(req))!;
      const data = mem.get(slotKey(hit.ref));
      if (!data || drop?.(req, i)) return [];
      const dump = buildStorageDump(hit.recipe, params(hit.ref), data);
      const back = checksumFromEnd(hit.recipe);
      if (back !== null && badChecksum?.(req, i)) {
        const last = dump[dump.length - 1]!;
        last[last.length - 1 - back] ^= 0x01;
      }
      return dump;
    },
  };
  dev = simulatedDeviceFor(profile, {}, { ...rest, rules: [...rules, memoryRule] });
  return {
    ...dev,
    memory: (type, slot, bank) => {
      const d = mem.get(slotKey({ type, slot, bank }));
      return d ? Uint8Array.from(d) : undefined;
    },
    store,
  };
}
