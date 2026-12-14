/**
 * The local simulated device with memory, and recognising it by its Identity Reply. Bytes worked out by hand.
 */
import { describe, expect, test } from 'vitest';
import { exchangeSysex, readStorageItem, VirtualClock } from '@miditools/core';
import { askIdentity, recognise, replyDeviceId, replyFirmware } from '../src/detect';
import { storageDeviceFor } from '../src/sim/storage-device';
import { readableTypes, slotLabel, slotsOf } from '../src/slots';
import { drive, programs, RECIPE, SLOT2_DATA, SLOT2_DUMP, testProfile } from './helpers';

/** SLOT2_DUMP as a write to slot 2: byte 3 is 13 (store) instead of 12; the checksum (from the slot on) is the same. */
const WRITE_SLOT2 = SLOT2_DUMP.map((b, i) => (i === 3 ? 0x13 : b));

describe('simulated device with memory', () => {
  test('a write stores the data, and a dump request reads it back', async () => {
    const clock = new VirtualClock();
    const dev = storageDeviceFor(testProfile(4), {}, { clock, sysex: true, writable: true });
    const ports = { input: dev.input, output: dev.output };
    expect(dev.memory('program', 2)).toBeUndefined();
    await drive(clock, exchangeSysex(ports, WRITE_SLOT2, { count: 0, clock }));
    expect(Array.from(dev.memory('program', 2)!)).toEqual(SLOT2_DATA);
    const read = await drive(clock, readStorageItem(ports, RECIPE, 2, { deviceId: 0x10, clock }));
    expect(Array.from(read.messages[0]!.data)).toEqual(SLOT2_DUMP);
  });

  test('a write with a wrong checksum is ignored, and a device that is not writable ignores writes', async () => {
    const clock = new VirtualClock();
    const damaged = WRITE_SLOT2.map((b, i) => (i === 21 ? 0x75 : b));
    const dev = storageDeviceFor(testProfile(4), {}, { clock, sysex: true, writable: true });
    await drive(clock, exchangeSysex({ input: dev.input, output: dev.output }, damaged, { count: 0, clock }));
    expect(dev.memory('program', 2)).toBeUndefined();
    const fixed = storageDeviceFor(testProfile(4), {}, { clock, sysex: true, writable: false });
    await drive(clock, exchangeSysex({ input: fixed.input, output: fixed.output }, WRITE_SLOT2, { count: 0, clock }));
    expect(fixed.memory('program', 2)).toBeUndefined();
  });

  test('a bad checksum changes only the checksum byte', async () => {
    const clock = new VirtualClock();
    const dev = storageDeviceFor(testProfile(4), { program: programs(4) }, { clock, sysex: true, writable: false, badChecksum: () => true });
    const read = await drive(clock, readStorageItem({ input: dev.input, output: dev.output }, RECIPE, 2, { deviceId: 0x10, clock }));
    // 74 with its lowest bit flipped.
    expect(Array.from(read.messages[0]!.data)).toEqual(SLOT2_DUMP.map((b, i) => (i === 21 ? 0x75 : b)));
    expect(read.problems).toEqual(['message 1: wrong checksum']);
  });

  test('store() changes a slot, as editing on the device would', () => {
    const dev = storageDeviceFor(testProfile(4), { program: programs(4) }, { writable: false });
    dev.store('program', 1, SLOT2_DATA);
    expect(Array.from(dev.memory('program', 1)!)).toEqual(SLOT2_DATA);
  });
});

describe('recognising the device', () => {
  test('the Identity Reply finds the profile, its device id and firmware', async () => {
    const clock = new VirtualClock();
    const p = testProfile(4);
    const other = { ...testProfile(4), id: 'other', identity: { ...p.identity, id: 'other', identity_reply: 'F0 7E xx 06 02 7D 09 00 09 00 xx xx xx xx F7' } };
    const dev = storageDeviceFor(p, {}, { clock, sysex: true, writable: false, deviceId: 0x12 });
    const reply = await drive(clock, askIdentity({ input: dev.input, output: dev.output }, { clock }));
    // The pattern with xx in byte 2 as the device id (12) and the other xx as 00.
    expect(Array.from(reply!)).toEqual([0xf0, 0x7e, 0x12, 0x06, 0x02, 0x7d, 0x02, 0x00, 0x03, 0x00, 0, 0, 0, 0, 0xf7]);
    expect(recognise([other, p], reply!)?.id).toBe('testbox');
    expect(replyDeviceId(reply!)).toBe(0x12);
    expect(replyFirmware(reply!)).toBe('0.0.0.0');
  });

  test('no answer in time is null', async () => {
    const clock = new VirtualClock();
    const p = { ...testProfile(4), identity: { id: 'testbox', manufacturer: 'Acme', model: 'Testbox' } };
    const dev = storageDeviceFor(p, {}, { clock, sysex: true, writable: false });
    expect(await drive(clock, askIdentity({ input: dev.input, output: dev.output }, { clock }), 10)).toBeNull();
  });
});

describe('slots', () => {
  test('banks and slot labels as the device shows them', () => {
    const p = testProfile(64);
    p.storage!.item_types = [{ type: 'program', banks: ['A', 'B'], slots: 16 }];
    const [t] = readableTypes(p);
    const all = slotsOf(t!);
    expect(all).toHaveLength(32);
    expect(slotLabel(t!, all[0]!)).toBe('A01');
    expect(slotLabel(t!, all[31]!)).toBe('B16');
    expect(slotLabel({ banks: null, slots: 128 }, { slot: 6 })).toBe('007');
  });

  test('a type without item_types has one slot; a route without a response is not readable', () => {
    const p = testProfile(1);
    p.storage!.item_types = [];
    expect(slotsOf(readableTypes(p)[0]!)).toEqual([{ type: 'program', slot: 0 }]);
    expect(readableTypes(testProfile(1, { write: RECIPE.write }))).toEqual([]);
  });
});
