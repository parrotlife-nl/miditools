/**
 * Recognising a device by its Identity Reply (core's simulated device answers it), and the slots a profile gives.
 * Bytes worked out by hand.
 */
import { describe, expect, test } from 'vitest';
import { simulatedDeviceFor, VirtualClock } from '@miditools/core';
import { askIdentity, recognise, replyDeviceId, replyFirmware } from '../src/detect';
import { readableTypes, slotLabel, slotsOf } from '../src/slots';
import { drive, RECIPE, testProfile } from './helpers';

describe('recognising the device', () => {
  test('the Identity Reply finds the profile, its device id and firmware', async () => {
    const clock = new VirtualClock();
    const p = testProfile(4);
    const other = { ...testProfile(4), id: 'other', identity: { ...p.identity, id: 'other', identity_reply: 'F0 7E xx 06 02 7D 09 00 09 00 xx xx xx xx F7' } };
    const dev = simulatedDeviceFor(p, {}, { clock, sysex: true, writable: false, deviceId: 0x12 });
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
    const dev = simulatedDeviceFor(p, {}, { clock, sysex: true, writable: false });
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
