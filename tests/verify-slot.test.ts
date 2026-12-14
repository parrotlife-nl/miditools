import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WAITING_MESSAGE, releaseSlot, tryTakeSlot, waitForSlot } from '../scripts/verify-slot.mjs';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'verify-slot-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const live = new Set<number>();
const alive = (pid: number) => live.has(pid);
const take = (pid: number, extra: { now?: () => number } = {}) => {
  live.add(pid);
  return tryTakeSlot({ dir, slots: 2, pid, alive, ...extra });
};
const holder = (n: number) => readFileSync(join(dir, `slot-${n}.lock`), 'utf8');

describe('verify slots', () => {
  beforeEach(() => live.clear());

  it('gives out two slots, then none', () => {
    expect(take(101)).toBe(join(dir, 'slot-1.lock'));
    expect(take(102)).toBe(join(dir, 'slot-2.lock'));
    expect(take(103)).toBeNull();
    expect(holder(1)).toBe('101');
    expect(holder(2)).toBe('102');
  });

  it('a released slot is free again', () => {
    const first = take(101)!;
    take(102);
    releaseSlot(first, 101);
    expect(take(103)).toBe(join(dir, 'slot-1.lock'));
    expect(holder(1)).toBe('103');
  });

  it('takes over a slot whose owner is gone', () => {
    take(201);
    take(202);
    live.delete(201);
    expect(take(203)).toBe(join(dir, 'slot-1.lock'));
    expect(holder(1)).toBe('203');
    expect(holder(2)).toBe('202');
  });

  it('takes over a slot older than an hour even if its pid is alive (pid reuse)', () => {
    take(301);
    take(302);
    const t = 1_700_000_000; // seconds
    utimesSync(join(dir, 'slot-1.lock'), t, t);
    expect(take(303, { now: () => t * 1000 + 59 * 60 * 1000 })).toBeNull();
    expect(take(303, { now: () => t * 1000 + 61 * 60 * 1000 })).toBe(join(dir, 'slot-1.lock'));
    expect(holder(1)).toBe('303');
  });

  it('takes over a slot whose file holds no pid', () => {
    writeFileSync(join(dir, 'slot-1.lock'), new TextEncoder().encode('garbage'));
    expect(take(402)).toBe(join(dir, 'slot-1.lock'));
    expect(holder(1)).toBe('402');
  });

  it('release leaves a slot alone once another process has taken it over', () => {
    const file = take(501)!;
    take(502);
    live.delete(501);
    take(503);
    releaseSlot(file, 501);
    expect(holder(1)).toBe('503');
  });

  it('leaves only lock files behind', () => {
    take(601);
    take(602);
    live.delete(601);
    take(603);
    take(604);
    expect(readdirSync(dir).sort()).toEqual(['slot-1.lock', 'slot-2.lock']);
  });

  it('waits, says so once, and takes the slot that frees up', async () => {
    take(701);
    const second = take(702)!;
    live.add(703);
    const lines: string[] = [];
    let sleeps = 0;
    const file = await waitForSlot({
      dir,
      slots: 2,
      pid: 703,
      alive,
      log: (line) => lines.push(line),
      sleep: async () => {
        sleeps++;
        if (sleeps === 3) releaseSlot(second, 702);
      },
    });
    expect(file).toBe(join(dir, 'slot-2.lock'));
    expect(sleeps).toBe(3);
    expect(lines).toEqual([WAITING_MESSAGE]);
    expect(WAITING_MESSAGE).toBe('waiting for a verify slot');
  });

  it('does not wait when a slot is free', async () => {
    const lines: string[] = [];
    live.add(801);
    const file = await waitForSlot({ dir, slots: 2, pid: 801, alive, log: (l) => lines.push(l), sleep: async () => {} });
    expect(file).toBe(join(dir, 'slot-1.lock'));
    expect(lines).toEqual([]);
  });
});
