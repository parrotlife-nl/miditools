/**
 * The backup engine against the simulated device with memory, in virtual time: a full backup, a dropped answer that
 * the retry recovers, slow answers, a damaged slot reported as failed, stopping halfway and a device that is not
 * listening. Expected values are worked out by hand from the test recipe (see helpers.ts).
 */
import { describe, expect, test } from 'vitest';
import { buildStorageDump, formatBytes, simulatedDeviceFor, VirtualClock } from '@miditools/core';
import type { SysexDeviceOptions, SysexStorageRecipe } from '@miditools/core';
import { missingSlots, runBackup, type BackupProgress } from '../src/backup';
import { readableTypes, slotsOf } from '../src/slots';
import { drive, program, programs, RECIPE, SLOT2_DATA, SLOT2_DUMP, testProfile } from './helpers';

function setup(options: Partial<SysexDeviceOptions> = {}, stored = 64) {
  const clock = new VirtualClock();
  const profile = testProfile(64);
  const dev = simulatedDeviceFor(profile, { program: programs(stored) }, { clock, sysex: true, writable: false, ...options });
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

describe('retries on damaged answers', () => {
  test('an answer of the wrong length is asked for again: read when the retry is right, failed when it is wrong too', async () => {
    const clock = new VirtualClock();
    const profile = testProfile(8);
    const good = buildStorageDump(RECIPE, { slot: 4, deviceId: 0x10 }, program(4))[0]!;
    // One extra 00 before the checksum: 24 bytes, and the checksum still adds up (00 adds nothing).
    const long = [...good.slice(0, 21), 0x00, ...good.slice(21)];
    let tries = 0;
    const rules = [{ match: [0xf0, 0x7d, 0x10, 0x11, 0x04, 0xf7], reply: () => (++tries === 1 ? [long] : [good]) }];
    const dev = simulatedDeviceFor(profile, { program: programs(8) }, { clock, sysex: true, writable: false, rules });
    const types = readableTypes(profile);
    const progress: BackupProgress[] = [];
    const r = await drive(clock, runBackup({ input: dev.input, output: dev.output }, types, slotsOf(types[0]!), { deviceId: 0x10, clock, onProgress: (p) => progress.push(p) }));
    expect(r.failed).toEqual([]);
    expect(progress.filter((p) => p.state === 'retrying').map((p) => p.ref.slot)).toEqual([4]);
    // The slot holds the right answer, not the long one.
    expect(Array.from(r.done[4]!.raw)).toEqual(Array.from(good));
    expect(dev.requests).toHaveLength(9);

    const always = [{ match: [0xf0, 0x7d, 0x10, 0x11, 0x04, 0xf7], reply: () => [long] }];
    const bad = simulatedDeviceFor(profile, { program: programs(8) }, { clock, sysex: true, writable: false, rules: always });
    const r2 = await drive(clock, runBackup({ input: bad.input, output: bad.output }, types, slotsOf(types[0]!), { deviceId: 0x10, clock }));
    expect(r2.failed.map((f) => f.slot)).toEqual([4]);
    expect(r2.failed[0]!.reason).toMatch(/^damaged answer: /);
    expect(r2.done).toHaveLength(7);
    expect(bad.requests).toHaveLength(9);
  });

  test('an answer of two messages cut short after the first is asked for again', async () => {
    const clock = new VirtualClock();
    // The same message layout, an item of two messages: 28 bytes, 14 in each.
    const TWO: SysexStorageRecipe = { ...RECIPE, messages: 2, length: [23, 23] };
    const profile = testProfile(4, TWO);
    const data = (n: number) => [...program(n), ...program(n)];
    const whole = buildStorageDump(TWO, { slot: 1, deviceId: 0x10 }, data(1));
    let tries = 0;
    const rules = [{ match: [0xf0, 0x7d, 0x10, 0x11, 0x01, 0xf7], reply: () => (++tries === 1 ? [whole[0]!] : whole) }];
    const dev = simulatedDeviceFor(profile, { program: [0, 1, 2, 3].map((slot) => ({ slot, data: data(slot) })) }, { clock, sysex: true, writable: false, rules });
    const types = readableTypes(profile);
    const progress: BackupProgress[] = [];
    const r = await drive(clock, runBackup({ input: dev.input, output: dev.output }, types, slotsOf(types[0]!), { deviceId: 0x10, clock, onProgress: (p) => progress.push(p) }), 10);
    expect(r.failed).toEqual([]);
    expect(r.done).toHaveLength(4);
    expect(Array.from(r.done[1]!.data)).toEqual(data(1));
    expect(progress.find((p) => p.state === 'retrying')?.detail).toBe('answer cut short: 1 of 2 messages');
  });
});

describe('empty slots or a silent device', () => {
  test('three silent slots, then the device answers its Identity Request: they are empty, the backup goes on', async () => {
    const clock = new VirtualClock();
    const profile = testProfile(8);
    // Slots 2, 3 and 4 hold nothing, so the device leaves them unanswered.
    const dev = simulatedDeviceFor(profile, { program: programs(8).filter((p) => p.slot < 2 || p.slot > 4) }, { clock, sysex: true, writable: false });
    const types = readableTypes(profile);
    const r = await drive(clock, runBackup({ input: dev.input, output: dev.output }, types, slotsOf(types[0]!), { deviceId: 0x10, clock, askIdentity: true }), 50);
    expect(r.end).toBe('finished');
    expect(r.failed).toEqual([2, 3, 4].map((slot) => ({ type: 'program', slot, reason: 'no answer' })));
    expect(r.done.map((d) => d.slot)).toEqual([0, 1, 5, 6, 7]);
    // 8 slots, 3 retries, one Identity Request after slot 4.
    expect(dev.requests).toHaveLength(12);
    expect(formatBytes(dev.requests[8]!.data)).toBe('F0 7E 7F 06 01 F7');
  });

  test('three silent slots and no Identity Reply either: not answering', async () => {
    const clock = new VirtualClock();
    // A profile without identity bytes: the simulated device then answers no Identity Request.
    const profile = { ...testProfile(64), identity: { id: 'testbox', manufacturer: 'Acme', model: 'Testbox' } };
    const dev = simulatedDeviceFor(profile, {}, { clock, sysex: true, writable: false });
    const types = readableTypes(profile);
    const r = await drive(clock, runBackup({ input: dev.input, output: dev.output }, types, slotsOf(types[0]!), { deviceId: 0x10, clock, askIdentity: true }), 50);
    expect(r.end).toBe('not-answering');
    expect(r.notRead).toHaveLength(61);
    // The Identity Request went out, and was not answered.
    expect(dev.requests).toHaveLength(7);
    expect(formatBytes(dev.requests[6]!.data)).toBe('F0 7E 7F 06 01 F7');
  });

  test('the device answers its Identity Request but sends no dumps at all: the run ends early and says so', async () => {
    const clock = new VirtualClock();
    const profile = testProfile(64);
    // It holds programs in no slot, but answers the Identity Request.
    const dev = simulatedDeviceFor(profile, {}, { clock, sysex: true, writable: false });
    const types = readableTypes(profile);
    const progress: BackupProgress[] = [];
    const r = await drive(
      clock,
      runBackup({ input: dev.input, output: dev.output }, types, slotsOf(types[0]!), { deviceId: 0x10, clock, askIdentity: true, onProgress: (p) => progress.push(p) }),
      50,
    );
    expect(r.end).toBe('not-answering');
    expect(r.answersIdentity).toBe(true);
    expect(r.done).toEqual([]);
    expect(r.notRead).toHaveLength(61);
    // 3 slots with a retry each, then the Identity Request, which was answered; nothing after it.
    expect(dev.requests).toHaveLength(7);
    expect(progress.filter((p) => p.state === 'checking').map((p) => [p.index, p.detail])).toEqual([[2, 'checking the device…']]);
    expect(missingSlots(r)[3]).toEqual({ type: 'program', slot: 3, reason: 'not read: the device sends no dumps' });
  });
});
