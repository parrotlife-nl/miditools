/**
 * Compare two backups of one device (Librarian proposal §9), slot by slot, by the SHA-256 of each slot's unpacked
 * data. The name sits inside that data, so a renamed slot counts as changed.
 */
import type { BackupManifest, ManifestItem } from './mtlib';
import { slotKey, type SlotRef } from './slots';

/**
 * same / changed: both backups read the slot. added / removed: one backup read it and the other is a full backup that
 * did not have it, so the slot was empty there. not-read: one backup simply did not read it (it failed, or the backup
 * covered only some slots), so nothing is known about it there.
 */
export type SlotChange = 'same' | 'changed' | 'added' | 'removed' | 'not-read';

export interface SlotComparison extends SlotRef {
  change: SlotChange;
  /** For not-read: which backup lacks the slot. */
  missingIn?: 'older' | 'newer';
  /** Name in the older backup (null: read, without a name); absent when the older backup lacks the slot. */
  before?: string | null;
  after?: string | null;
}

const ORDER = ['sound', 'program', 'kit', 'pattern', 'song', 'project', 'system'];

const byPlace = (a: SlotRef, b: SlotRef) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || (a.bank ?? -1) - (b.bank ?? -1) || a.slot - b.slot;

const refOf = (i: SlotRef): SlotRef => ({ type: i.type, slot: i.slot, ...(i.bank !== undefined ? { bank: i.bank } : {}) });

type Side = Pick<BackupManifest, 'items' | 'failed'>;

/**
 * Whether a backup read every slot the device has, so a slot it lacks was empty: nothing failed, and it holds every
 * slot of `allSlots` (the profile's slots). Without `allSlots` (no profile to say) no backup can claim that.
 */
export function isFullBackup(m: Side, allSlots?: readonly SlotRef[]): boolean {
  if (!allSlots?.length || m.failed?.length) return false;
  const have = new Set(m.items.map(slotKey));
  return allSlots.every((s) => have.has(slotKey(s)));
}

/**
 * Every slot in either backup, in device order; `older` and `newer` as the musician picked them. A slot one backup
 * lacks is added or removed only when that backup is full (isFullBackup); otherwise it is not-read, never "empty",
 * because a slot a backup failed on or never asked for says nothing about what the device held. A SysEx device leaves
 * an empty slot unanswered, which a backup records as failed, so today a full backup holds every slot of the profile
 * and added or removed can only be a slot outside the profile's list; they become common once a route reports empty
 * slots as such.
 */
export function compareBackups(older: Side, newer: Side, allSlots?: readonly SlotRef[]): SlotComparison[] {
  const a = new Map<string, ManifestItem>(older.items.map((i) => [slotKey(i), i]));
  const b = new Map<string, ManifestItem>(newer.items.map((i) => [slotKey(i), i]));
  const olderFull = isFullBackup(older, allSlots);
  const newerFull = isFullBackup(newer, allSlots);
  const out: SlotComparison[] = [];
  for (const [key, x] of a) {
    const y = b.get(key);
    if (y) out.push({ ...refOf(x), change: x.sha256 === y.sha256 ? 'same' : 'changed', before: x.name, after: y.name });
    else if (newerFull) out.push({ ...refOf(x), change: 'removed', before: x.name });
    else out.push({ ...refOf(x), change: 'not-read', missingIn: 'newer', before: x.name });
  }
  for (const [key, y] of b) {
    if (a.has(key)) continue;
    out.push(olderFull ? { ...refOf(y), change: 'added', after: y.name } : { ...refOf(y), change: 'not-read', missingIn: 'older', after: y.name });
  }
  return out.sort(byPlace);
}

/** How many slots of each kind of change. */
export function changeCounts(rows: readonly SlotComparison[]): Record<SlotChange, number> {
  const n: Record<SlotChange, number> = { same: 0, changed: 0, added: 0, removed: 0, 'not-read': 0 };
  for (const r of rows) n[r.change]++;
  return n;
}
