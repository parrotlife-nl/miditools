import { describe, expect, test } from 'vitest';
import { createSysexDevice, formatBytes, IDENTITY_REQUEST, parseBytes, StorageRecipeError, verifyStorageChecksum, VirtualClock, type MidiMessage, type SysexDeviceOptions, type SysexStorageRecipe } from '../src/index';

// A made-up recipe: request, response and write with {slot}, a Roland checksum over slot and data, 7-bit packing.
const recipe: SysexStorageRecipe = {
  request: 'F0 7D {device} 11 {slot} {checksum} F7',
  response: 'F0 7D {device} 12 {slot} {data} {checksum} F7',
  write: 'F0 7D {device} 13 {slot} {data} {checksum} F7',
  checksum: { type: 'roland', from: 4 },
  packing: '7bit-msb-first',
};

// Slot 0 holds 01 02 (packed 00 01 02); its request's checksum is over 00, its reply's over 00 00 01 02 (sum 3).
const REQUEST_0 = 'F0 7D 10 11 00 00 F7';
const REPLY_0 = 'F0 7D 10 12 00 00 01 02 7D F7';
// Writing 81 02 03 to slot 2: packed 01 01 02 03 (the top bit of the first byte); checksum over 02 01 01 02 03 (sum 9).
const WRITE_2 = 'F0 7D 10 13 02 01 01 02 03 77 F7';
const REQUEST_2 = 'F0 7D 10 11 02 7E F7';
const REPLY_2 = 'F0 7D 10 12 02 01 01 02 03 77 F7';

// A second item type without a checksum or packing, on its own command bytes.
const pattern: SysexStorageRecipe = {
  request: 'F0 7D {device} 31 {slot} F7',
  response: 'F0 7D {device} 32 {slot} {data} F7',
  write: 'F0 7D {device} 33 {slot} {data} F7',
};

function device(extra: Partial<SysexDeviceOptions> & { writable: boolean }) {
  const clock = new VirtualClock();
  const dev = createSysexDevice({ clock, sysex: true, deviceId: 0x10, replyDelay: 5, storage: [{ type: 'sound', recipe, items: [{ slot: 0, data: [0x01, 0x02] }] }], ...extra });
  const got: MidiMessage[] = [];
  dev.input.addListener((m) => got.push(m));
  return { clock, dev, got, replies: () => got.map((m) => formatBytes(m.data)) };
}

describe('simulated SysEx device: writes', () => {
  test('writable: a write to slot 2 is stored, answered on the next dump request and read back from memory', () => {
    const { clock, dev, replies } = device({ writable: true });
    dev.output.send(parseBytes(WRITE_2), 0);
    dev.output.send(parseBytes(REQUEST_2), 10);
    clock.advanceTo(100);
    expect(replies()).toEqual([REPLY_2]);
    expect(Array.from(dev.memory('sound', 2)!)).toEqual([0x81, 0x02, 0x03]);
    expect(Array.from(dev.memory('sound', 0)!)).toEqual([0x01, 0x02]);
    expect(dev.memory('sound', 1)).toBeUndefined();
    expect(dev.memory('pattern', 2)).toBeUndefined();
  });

  test('writable: a write overrides the initial item of its slot', () => {
    const { clock, dev, replies } = device({ writable: true });
    // 7F to slot 0: packed 00 7F, checksum over 00 00 7F (sum 127) = 01.
    dev.output.send(parseBytes('F0 7D 10 13 00 00 7F 01 F7'), 0);
    dev.output.send(parseBytes(REQUEST_0), 10);
    clock.advanceTo(100);
    expect(replies()).toEqual(['F0 7D 10 12 00 00 7F 01 F7']);
    expect(Array.from(dev.memory('sound', 0)!)).toEqual([0x7f]);
  });

  test('writable: a write with a wrong checksum is not stored', () => {
    const { clock, dev, replies } = device({ writable: true });
    dev.output.send(parseBytes('F0 7D 10 13 02 01 01 02 03 76 F7'), 0);
    dev.output.send(parseBytes(REQUEST_2), 10);
    clock.advanceTo(100);
    expect(replies()).toEqual([]);
    expect(dev.memory('sound', 2)).toBeUndefined();
  });

  test('not writable: the write is ignored', () => {
    const { clock, dev, replies } = device({ writable: false });
    dev.output.send(parseBytes(WRITE_2), 0);
    dev.output.send(parseBytes(REQUEST_2), 10);
    dev.output.send(parseBytes(REQUEST_0), 20);
    clock.advanceTo(100);
    expect(replies()).toEqual([REPLY_0]);
    expect(dev.memory('sound', 2)).toBeUndefined();
    expect(Array.from(dev.memory('sound', 0)!)).toEqual([0x01, 0x02]);
  });
});

describe('simulated SysEx device: faults', () => {
  test('drop: the first request goes unanswered, the retry is answered', () => {
    const { clock, dev, got, replies } = device({ writable: false, drop: (_r, i) => i === 0 });
    dev.output.send(parseBytes(REQUEST_0), 0);
    dev.output.send(parseBytes(REQUEST_0), 100);
    clock.advanceTo(200);
    expect(replies()).toEqual([REPLY_0]);
    expect(got[0].timeStamp).toBe(105);
    expect(dev.requests).toHaveLength(2);
  });

  test('drop counts every request, answered or not', () => {
    const seen: number[] = [];
    const { clock, dev, replies } = device({ writable: false, drop: (_r, i) => (seen.push(i), i === 1) });
    dev.output.send(parseBytes('F0 7D 10 55 F7'), 0);
    dev.output.send(parseBytes(REQUEST_0), 10);
    dev.output.send(parseBytes(REQUEST_0), 20);
    clock.advanceTo(100);
    expect(replies()).toEqual([REPLY_0]);
    expect(seen).toEqual([1, 2]);
  });

  test('badChecksum: the first reply fails verifyStorageChecksum, the next passes', () => {
    const { clock, dev, got, replies } = device({ writable: false, badChecksum: (_r, i) => i === 0 });
    dev.output.send(parseBytes(REQUEST_0), 0);
    dev.output.send(parseBytes(REQUEST_0), 100);
    clock.advanceTo(200);
    expect(replies()).toEqual(['F0 7D 10 12 00 00 01 02 7E F7', REPLY_0]);
    expect(verifyStorageChecksum(recipe, got[0].data)).toBe(false);
    expect(verifyStorageChecksum(recipe, got[1].data)).toBe(true);
  });
});

describe('simulated SysEx device: README claims', () => {
  test('a dropped write is still stored', () => {
    const { clock, dev, replies } = device({ writable: true, drop: () => true });
    dev.output.send(parseBytes(WRITE_2), 0);
    dev.output.send(parseBytes(REQUEST_2), 10);
    clock.advanceTo(100);
    expect(replies()).toEqual([]);
    expect(Array.from(dev.memory('sound', 2)!)).toEqual([0x81, 0x02, 0x03]);
  });

  test('a write with data no dump can hold changes nothing', () => {
    // The dump holds 2 bytes: length 8 minus F0 7D <dev> 22 <slot> F7.
    const sized: SysexStorageRecipe = { request: 'F0 7D {device} 21 {slot} F7', response: 'F0 7D {device} 22 {slot} {data} F7', write: 'F0 7D {device} 23 {slot} {data} F7', length: 8 };
    const { clock, dev, replies } = device({ writable: true, storage: [{ type: 'sound', recipe: sized, items: [] }] });
    dev.output.send(parseBytes('F0 7D 10 23 02 0A 0B 0C F7'), 0);
    dev.output.send(parseBytes('F0 7D 10 23 01 0A 0B F7'), 10);
    dev.output.send(parseBytes('F0 7D 10 21 02 F7'), 20);
    dev.output.send(parseBytes('F0 7D 10 21 01 F7'), 30);
    clock.advanceTo(100);
    expect(replies()).toEqual(['F0 7D 10 22 01 0A 0B F7']);
    expect(dev.memory('sound', 2)).toBeUndefined();
  });

  test('badChecksum leaves the Identity Reply and replies from rules alone', () => {
    const a = device({ writable: false, badChecksum: () => true });
    a.dev.output.send(Uint8Array.from(IDENTITY_REQUEST), 0);
    a.dev.output.send(parseBytes(REQUEST_0), 10);
    a.clock.advanceTo(100);
    // Default identity: manufacturer 7D, family 1 and model 1 (LSB first), version 00 01 00 00.
    expect(a.replies()).toEqual(['F0 7E 10 06 02 7D 01 00 01 00 00 01 00 00 F7', 'F0 7D 10 12 00 00 01 02 7E F7']);
    const b = device({ writable: false, badChecksum: () => true, rules: [{ match: 'F0 7D 10 55 F7', reply: 'F0 7D 10 56 01 02 F7' }] });
    b.dev.output.send(parseBytes('F0 7D 10 55 F7'), 0);
    b.clock.advanceTo(100);
    expect(b.replies()).toEqual(['F0 7D 10 56 01 02 F7']);
  });

  test('badChecksum with a storage recipe whose response has no checksum throws when the device is created', () => {
    const storage = [{ type: 'pattern', recipe: pattern, items: [{ slot: 0, data: [5] }] }];
    expect(() => createSysexDevice({ writable: false, sysex: true, storage, badChecksum: () => false })).toThrow(StorageRecipeError);
    expect(() => createSysexDevice({ writable: false, sysex: true, storage })).not.toThrow();
  });

  test('memory() returns a copy', () => {
    const { clock, dev, replies } = device({ writable: false });
    dev.memory('sound', 0)![0] = 0x55;
    expect(Array.from(dev.memory('sound', 0)!)).toEqual([0x01, 0x02]);
    dev.output.send(parseBytes(REQUEST_0), 0);
    clock.advanceTo(100);
    expect(replies()).toEqual([REPLY_0]);
  });

  test('two item types share a slot number without touching each other', () => {
    const { clock, dev, replies } = device({
      writable: true,
      storage: [
        { type: 'sound', recipe, items: [{ slot: 0, data: [0x01, 0x02] }] },
        { type: 'pattern', recipe: pattern, items: [{ slot: 0, data: [0x05, 0x06] }] },
      ],
    });
    dev.output.send(parseBytes('F0 7D 10 31 00 F7'), 0);
    dev.output.send(parseBytes(REQUEST_0), 10);
    dev.output.send(parseBytes('F0 7D 10 33 00 07 F7'), 20);
    dev.output.send(parseBytes('F0 7D 10 31 00 F7'), 30);
    clock.advanceTo(100);
    expect(replies()).toEqual(['F0 7D 10 32 00 05 06 F7', REPLY_0, 'F0 7D 10 32 00 07 F7']);
    expect(Array.from(dev.memory('pattern', 0)!)).toEqual([0x07]);
    expect(Array.from(dev.memory('sound', 0)!)).toEqual([0x01, 0x02]);
  });
});
