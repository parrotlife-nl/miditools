/**
 * Compare: slot by slot by data hash, and what a backup that did not read a slot can (not) say about it.
 * Expected rows written by hand.
 */
import { describe, expect, test } from 'vitest';
import { changeCounts, compareBackups, isFullBackup } from '../src/compare';
import type { ManifestFailed, ManifestItem } from '../src/mtlib';
import type { SlotRef } from '../src/slots';

const item = (n: number, sha: string, name: string, bank?: number): ManifestItem => ({
  type: 'program',
  slot: n,
  ...(bank !== undefined ? { bank } : {}),
  name,
  size: 3,
  sha256: sha.repeat(64),
  file: `raw/program-${n}.syx`,
});
const fail = (n: number): ManifestFailed => ({ type: 'program', slot: n, reason: 'no answer' });
/** The profile's slots: a device with three programs. */
const THREE: SlotRef[] = [0, 1, 2].map((slot) => ({ type: 'program', slot }));

describe('compare', () => {
  test('both backups read the slot: same or changed by data; a renamed slot is changed, its name being in the data', () => {
    const older = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass'), item(2, 'c', 'Lead')] };
    const newer = { items: [item(2, 'c', 'Lead'), item(1, 'e', 'Bass 2'), item(0, 'a', 'Pad')] };
    expect(compareBackups(older, newer, THREE)).toEqual([
      { type: 'program', slot: 0, change: 'same', before: 'Pad', after: 'Pad' },
      { type: 'program', slot: 1, change: 'changed', before: 'Bass', after: 'Bass 2' },
      { type: 'program', slot: 2, change: 'same', before: 'Lead', after: 'Lead' },
    ]);
  });

  test('a slot the newer backup failed on is not read there, never empty', () => {
    const older = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass'), item(2, 'c', 'Lead')] };
    const newer = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass')], failed: [fail(2)] };
    const rows = compareBackups(older, newer, THREE);
    expect(rows[2]).toEqual({ type: 'program', slot: 2, change: 'not-read', missingIn: 'newer', before: 'Lead' });
    expect(changeCounts(rows)).toEqual({ same: 2, changed: 0, added: 0, removed: 0, 'not-read': 1 });
  });

  test('an older backup of selected slots says nothing about the others: they are not in the older backup', () => {
    const older = { items: [item(0, 'a', 'Pad')] };
    const newer = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass'), item(2, 'c', 'Lead')] };
    expect(compareBackups(older, newer, THREE).slice(1)).toEqual([
      { type: 'program', slot: 1, change: 'not-read', missingIn: 'older', after: 'Bass' },
      { type: 'program', slot: 2, change: 'not-read', missingIn: 'older', after: 'Lead' },
    ]);
  });

  test('without the profile’s slot list no backup counts as full, so a missing slot is not read', () => {
    const older = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass')] };
    const newer = { items: [item(0, 'a', 'Pad')] };
    expect(compareBackups(older, newer)[1]).toEqual({ type: 'program', slot: 1, change: 'not-read', missingIn: 'newer', before: 'Bass' });
  });

  test('added and removed only against a full backup', () => {
    // Slot 3 is outside the profile's three, so a full backup can lack it: it was empty there.
    const full = { items: [item(0, 'a', 'Pad'), item(1, 'b', 'Bass'), item(2, 'c', 'Lead')] };
    const withExtra = { items: [...full.items, item(3, 'd', 'Bell')] };
    expect(isFullBackup(full, THREE)).toBe(true);
    expect(isFullBackup({ ...full, failed: [fail(1)] }, THREE)).toBe(false);
    expect(isFullBackup({ items: full.items.slice(0, 2) }, THREE)).toBe(false);
    expect(compareBackups(withExtra, full, THREE)[3]).toEqual({ type: 'program', slot: 3, change: 'removed', before: 'Bell' });
    expect(compareBackups(full, withExtra, THREE)[3]).toEqual({ type: 'program', slot: 3, change: 'added', after: 'Bell' });
  });

  test('the same slot number in two banks is two slots', () => {
    const a = { items: [item(0, 'a', 'Pad', 0), item(0, 'b', 'Keys', 1)] };
    const b = { items: [item(0, 'a', 'Pad', 0), item(0, 'c', 'Keys', 1)] };
    expect(compareBackups(a, b).map((r) => [r.bank, r.change])).toEqual([
      [0, 'same'],
      [1, 'changed'],
    ]);
  });
});
