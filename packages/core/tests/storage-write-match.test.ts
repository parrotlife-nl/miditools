import { describe, expect, test } from 'vitest';
import { matchStorageWrite, parseBytes, storageWriteHead, type SysexStorageRecipe } from '@miditools/core';

// TB-3-shaped: one Patch block, roland checksum.
const tb3: SysexStorageRecipe = {
  request: 'F0 41 {device} 00 00 7B 11 00 20 00 00 00 00 00 08 {checksum} F7',
  response: 'F0 41 {device} 00 00 7B 12 00 20 00 00 {data} {checksum} F7',
  write: 'F0 41 {device} 00 00 7B 12 00 20 00 00 {data} {checksum} F7',
  checksum: { type: 'roland', from: 7 },
};
// A program write without data: the device stores its edit buffer to {slot}.
const store: SysexStorageRecipe = {
  request: 'F0 42 {channel+0x30} 10 {slot} F7',
  response: 'F0 42 {channel+0x30} 40 {data} F7',
  write: 'F0 42 {channel+0x30} 11 {slot} F7',
};

const WRITE = 'F0 41 10 00 00 7B 12 00 20 00 00 41 43 49 44 2B F7';

describe('matchStorageWrite', () => {
  test('a write with {data} matches whatever data it carries; the device id must match when given', () => {
    expect(matchStorageWrite(tb3, parseBytes(WRITE))).toBe(true);
    expect(matchStorageWrite(tb3, parseBytes(WRITE), { deviceId: 0x10 })).toBe(true);
    expect(matchStorageWrite(tb3, parseBytes(WRITE), { deviceId: 0x11 })).toBe(false);
    expect(matchStorageWrite(tb3, parseBytes('F0 41 10 00 00 7B 12 00 20 00 00 2B F7'))).toBe(true);
  });

  test('another command, address or maker is not the write', () => {
    expect(matchStorageWrite(tb3, parseBytes('F0 41 10 00 00 7B 11 00 20 00 00 41 43 49 44 2B F7'))).toBe(false);
    expect(matchStorageWrite(tb3, parseBytes('F0 41 10 00 00 7B 12 00 20 00 01 41 2B F7'))).toBe(false);
    expect(matchStorageWrite(tb3, parseBytes('F0 43 10 00 00 7B 12 00 20 00 00 41 2B F7'))).toBe(false);
    expect(matchStorageWrite(tb3, parseBytes('F0 41 10 00 00 7B 12 F7'))).toBe(false);
  });

  test('a write without {data} must match byte for byte at its length; {channel} is 0-based', () => {
    expect(matchStorageWrite(store, parseBytes('F0 42 30 11 05 F7'))).toBe(true);
    expect(matchStorageWrite(store, parseBytes('F0 42 31 11 05 F7'), { channel: 2, slot: 5 })).toBe(true);
    expect(matchStorageWrite(store, parseBytes('F0 42 31 11 05 F7'), { channel: 1 })).toBe(false);
    expect(matchStorageWrite(store, parseBytes('F0 42 30 11 05 00 F7'))).toBe(false);
    expect(matchStorageWrite(store, parseBytes('F0 42 30 10 05 F7'))).toBe(false);
  });

  test('a recipe without a write matches nothing', () => {
    expect(matchStorageWrite({ response: tb3.response }, parseBytes(WRITE))).toBe(false);
  });
});

describe('storageWriteHead', () => {
  test('literal bytes up to the first placeholder other than {device} or {channel}', () => {
    expect(storageWriteHead(tb3)).toEqual([0xf0, 0x41, null, 0x00, 0x00, 0x7b, 0x12, 0x00, 0x20, 0x00, 0x00]);
    expect(storageWriteHead(store)).toEqual([0xf0, 0x42, null, 0x11]);
  });

  test('null when the recipe has no write', () => {
    expect(storageWriteHead({ response: tb3.response })).toBeNull();
  });
});
