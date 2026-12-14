/**
 * Compare two backups of one device (Librarian proposal §9), slot by slot, by the SHA-256 of each slot's unpacked
 * data: the same, changed, added (only in the newer one), or empty in the newer one (removed).
 */
import type { BackupManifest, ManifestItem } from './mtlib';
import { slotKey, type SlotRef } from './slots';

export type SlotChange = 'same' | 'changed' | 'added' | 'removed';

export interface SlotComparison extends SlotRef {
  change: SlotChange;
  /** Name in the older backup; null when it has the slot without a name; undefined when it lacks the slot. */
  before?: string | null;
  after?: string | null;
}

const ORDER = ['sound', 'program', 'kit', 'pattern', 'song', 'project', 'system'];

const byPlace = (a: SlotRef, b: SlotRef) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || (a.bank ?? -1) - (b.bank ?? -1) || a.slot - b.slot;

const refOf = (i: ManifestItem): SlotRef => ({ type: i.type, slot: i.slot, ...(i.bank !== undefined ? { bank: i.bank } : {}) });

/** Every slot in either backup, in device order; `older` and `newer` as the musician picked them. */
export function compareBackups(older: Pick<BackupManifest, 'items'>, newer: Pick<BackupManifest, 'items'>): SlotComparison[] {
  const a = new Map(older.items.map((i) => [slotKey(i), i]));
  const b = new Map(newer.items.map((i) => [slotKey(i), i]));
  const out: SlotComparison[] = [];
  for (const [key, x] of a) {
    const y = b.get(key);
    if (!y) out.push({ ...refOf(x), change: 'removed', before: x.name });
    else out.push({ ...refOf(x), change: x.sha256 === y.sha256 ? 'same' : 'changed', before: x.name, after: y.name });
  }
  for (const [key, y] of b) if (!a.has(key)) out.push({ ...refOf(y), change: 'added', after: y.name });
  return out.sort(byPlace);
}

/** How many slots of each kind of change. */
export function changeCounts(rows: readonly SlotComparison[]): Record<SlotChange, number> {
  const n: Record<SlotChange, number> = { same: 0, changed: 0, added: 0, removed: 0 };
  for (const r of rows) n[r.change]++;
  return n;
}
