/**
 * What a profile says a device stores (Librarian proposal §8): the item types with a SysEx route the Librarian can
 * read, their banks and slots, and how a musician names a slot.
 */
import type { DeviceProfile, StorageItemType, StorageRoute, SysexStorageRecipe } from '@miditools/core';

/** One place in a device's memory. Bank and slot are 0-based, as devices number them in SysEx. */
export interface SlotRef {
  type: StorageItemType;
  slot: number;
  bank?: number;
}

/** An item type the Librarian can back up over SysEx, with its recipe and every slot it has. */
export interface ReadableType {
  type: StorageItemType;
  recipe: SysexStorageRecipe;
  route: StorageRoute;
  banks: string[] | null;
  /** Slots per bank (or in all, without banks). */
  slots: number;
}

/** Plural musician words for item types (proposal §12: "sounds", "patterns", "slots", never "items"). */
export const TYPE_WORDS: Record<StorageItemType, [string, string]> = {
  sound: ['sound', 'sounds'],
  program: ['program', 'programs'],
  kit: ['kit', 'kits'],
  pattern: ['pattern', 'patterns'],
  song: ['song', 'songs'],
  project: ['project', 'projects'],
  system: ['system setting', 'system settings'],
};

export const typeWord = (type: StorageItemType, n = 1) => TYPE_WORDS[type][n === 1 ? 0 : 1];

/**
 * The item types of the profile's SysEx routes that have both a request and a response, with the slots
 * `storage.item_types` gives them. A type the profile lists no slots for has one slot: the device gives up the item
 * it is playing, as the TB-3's sound.
 */
export function readableTypes(p: Pick<DeviceProfile, 'storage'>): ReadableType[] {
  const out: ReadableType[] = [];
  for (const route of p.storage?.routes ?? []) {
    if (route.type !== 'sysex') continue;
    for (const type of route.items) {
      const recipe = route.sysex_storage_recipes?.[type];
      if (!recipe?.request || !recipe.response || out.some((t) => t.type === type)) continue;
      const info = p.storage?.item_types?.find((t) => t.type === type);
      out.push({ type, recipe, route, banks: info?.banks?.length ? info.banks : null, slots: info?.slots ?? 1 });
    }
  }
  return out;
}

/** Every slot of a type, bank by bank. */
export function slotsOf(t: ReadableType): SlotRef[] {
  const out: SlotRef[] = [];
  if (t.banks) t.banks.forEach((_, bank) => {
    for (let slot = 0; slot < t.slots; slot++) out.push({ type: t.type, bank, slot });
  });
  else for (let slot = 0; slot < t.slots; slot++) out.push({ type: t.type, slot });
  return out;
}

/**
 * How the device shows a slot: the bank name and the 1-based slot number (A01–H16), or the number alone (001–128),
 * padded to the width of the largest number.
 */
export function slotLabel(t: Pick<ReadableType, 'banks' | 'slots'>, ref: Pick<SlotRef, 'slot' | 'bank'>): string {
  const n = String(ref.slot + 1).padStart(String(t.slots).length, '0');
  return t.banks && ref.bank !== undefined ? `${t.banks[ref.bank] ?? ref.bank + 1}${n}` : n;
}

/** A stable key for a slot, used to match slots between backups. */
export const slotKey = (r: SlotRef) => `${r.type}:${r.bank ?? '-'}:${r.slot}`;

/** File name stem of a slot in a backup: <type>-<slot>, or <type>-<bank>-<slot> on a device with banks. */
export const slotStem = (r: SlotRef) => (r.bank === undefined ? `${r.type}-${r.slot}` : `${r.type}-${r.bank}-${r.slot}`);
