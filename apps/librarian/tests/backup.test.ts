/**
 * The backup engine against the simulated device with memory, in virtual time: a full backup, a dropped answer that
 * the retry recovers, slow answers, a damaged slot reported as failed, stopping halfway and a device that is not
 * listening. Expected values are worked out by hand from the test recipe (see helpers.ts).
 */
import { describe, expect, test } from 'vitest';
import { formatBytes, VirtualClock } from '@miditools/core';
import { missingSlots, runBackup, type BackupProgress } from '../src/backup';
import { storageDeviceFor, type StorageDeviceOptions } from '../src/sim/storage-device';
import { readableTypes, slotsOf } from '../src/slots';
import { drive, programs, SLOT2_DATA, SLOT2_DUMP, testProfile } from './helpers';

function setup(options: StorageDeviceOptions = {}, stored = 64) {
  const clock = new VirtualClock();
  const profile = testProfile(64);
  const dev = storageDeviceFor(profile, { program: programs(stored) }, { clock, sysex: true, ...options });
  const types = readableTypes(profile);
  const slots = slotsOf(types[0]!);
  return { clock, dev, types, slots, ports: { input: dev.input, output: dev.output } };
}

const dumpOf = (slot: number) => formatBytes([0xf0, 0x7d, 0x10, 0x11, slot, 0xf7]);

describe('backing up', () => {
  test('every slot of 64, with names and the raw dump as received', async () => {
    const s = setup();
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock }));
    expect(r.end).toBe('finished');
    expect(r.failed).toEqual([]);
    expect(r.notRead).toEqual([]);
    expect(r.done).toHaveLength(64);
    expect(r.done[0]!.name).toBe('PROG001');
    expect(r.done[63]!.name).toBe('PROG064');
    expect(r.done[2]!.name).toBe('BASS 01');
    expect(Array.from(r.done[2]!.data)).toEqual(SLOT2_DATA);
    expect(Array.from(r.done[2]!.raw)).toEqual(SLOT2_DUMP);
    // One request per slot, in order.
    expect(s.dev.requests).toHaveLength(64);
    expect(formatBytes(s.dev.requests[5]!.data)).toBe(dumpOf(5));
  });

  test('a dropped answer is asked for again, and the retry fills the slot', async () => {
    // Request 10 is the first try at slot 10.
    const s = setup({ drop: (_, i) => i === 10 });
    const progress: BackupProgress[] = [];
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock, onProgress: (p) => progress.push(p) }), 10);
    expect(r.end).toBe('finished');
    expect(r.failed).toEqual([]);
    expect(r.done).toHaveLength(64);
    expect(r.done[10]!.name).toBe('PROG011');
    // 64 requests and one retry.
    expect(s.dev.requests).toHaveLength(65);
    expect(formatBytes(s.dev.requests[11]!.data)).toBe(dumpOf(10));
    expect(progress.filter((p) => p.state === 'retrying')).toEqual([{ ref: { type: 'program', slot: 10 }, state: 'retrying', index: 10, total: 64, detail: 'no answer' }]);
    // The retry went out after the 2000 ms timeout of the first try.
    expect(s.dev.requests[11]!.t - s.dev.requests[10]!.t).toBeGreaterThanOrEqual(2000);
  });

  test('slow answers, inside the timeout, all arrive', async () => {
    const s = setup({ replyDelay: 1500 });
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock }), 10);
    expect(r.done).toHaveLength(64);
    expect(r.failed).toEqual([]);
    expect(s.dev.requests).toHaveLength(64);
    // Each request waits for the slow answer before the next: 63 gaps of at least 1500 ms.
    expect(s.dev.requests[63]!.t - s.dev.requests[0]!.t).toBeGreaterThanOrEqual(63 * 1500);
  });

  test('a slot whose answer has a wrong checksum twice is reported failed, and the backup goes on', async () => {
    const s = setup({ badChecksum: (req) => req[4] === 5 });
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock }));
    expect(r.end).toBe('finished');
    expect(r.failed).toEqual([{ type: 'program', slot: 5, reason: 'damaged answer: message 1: wrong checksum' }]);
    expect(r.done).toHaveLength(63);
    expect(r.done.map((d) => d.slot)).not.toContain(5);
    expect(s.dev.requests).toHaveLength(65);
  });

  test('a wrong checksum once is recovered by the retry', async () => {
    const s = setup({ badChecksum: (_, i) => i === 7 });
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock }));
    expect(r.failed).toEqual([]);
    expect(r.done[7]!.name).toBe('PROG008');
  });

  test('stopping halfway keeps what was read and lists the rest as not read', async () => {
    const s = setup();
    const stop = new AbortController();
    const r = await drive(
      s.clock,
      runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock, signal: stop.signal, onProgress: (p) => p.state === 'done' && p.index === 9 && stop.abort() }),
    );
    expect(r.end).toBe('stopped');
    expect(r.done.map((d) => d.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(r.notRead).toHaveLength(54);
    expect(r.notRead[0]).toEqual({ type: 'program', slot: 10 });
    expect(s.dev.requests).toHaveLength(10);
  });

  test('stopping while waiting for an answer ends at once', async () => {
    const s = setup({ drop: () => true });
    const stop = new AbortController();
    const job = runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock, signal: stop.signal });
    s.clock.advance(0);
    await Promise.resolve();
    stop.abort();
    const r = await drive(s.clock, job);
    expect(r.end).toBe('stopped');
    expect(r.done).toEqual([]);
    expect(r.notRead).toHaveLength(64);
    expect(s.clock.now()).toBeLessThan(2000);
  });

  test('a device that never answers ends the run after three silent slots', async () => {
    const s = setup({}, 0);
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots, { deviceId: 0x10, clock: s.clock }), 50);
    expect(r.end).toBe('not-answering');
    expect(r.failed).toEqual([0, 1, 2].map((slot) => ({ type: 'program', slot, reason: 'no answer' })));
    expect(r.notRead).toHaveLength(61);
    expect(s.dev.requests).toHaveLength(6);
  });

  test('the wrong device id gets no answer', async () => {
    const s = setup();
    const r = await drive(s.clock, runBackup(s.ports, s.types, s.slots.slice(0, 1), { deviceId: 0x11, clock: s.clock }), 50);
    expect(r.failed).toEqual([{ type: 'program', slot: 0, reason: 'no answer' }]);
  });
});

describe('what a partial backup lacks', () => {
  test('failed slots with why, then the slots never read', () => {
    const failed = [{ type: 'program' as const, slot: 1, reason: 'no answer' }];
    expect(missingSlots({ done: [], failed, notRead: [{ type: 'program', slot: 2 }], end: 'stopped' })).toEqual([
      { type: 'program', slot: 1, reason: 'no answer' },
      { type: 'program', slot: 2, reason: 'not read: the backup was stopped' },
    ]);
    expect(missingSlots({ done: [], failed: [], notRead: [{ type: 'program', slot: 7, bank: 1 }], end: 'not-answering' })).toEqual([
      { type: 'program', slot: 7, bank: 1, reason: 'not read: the device stopped answering' },
    ]);
  });
});
