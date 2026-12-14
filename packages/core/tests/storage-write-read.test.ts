import { describe, expect, test } from 'vitest';
import { parseBytes, readStorageWrite, storageChecksumIndex, StorageRecipeError, type SysexStorageRecipe } from '../src/index';

// Made-up recipes; checksums worked out by hand. Roland: (128 - sum % 128) % 128.
const banked: SysexStorageRecipe = {
  request: 'F0 7D {device} 11 {bank} {slot} {checksum} F7',
  response: 'F0 7D {device} 12 {bank} {slot} {data} {checksum} 00 F7',
  write: 'F0 7D {device} 13 {bank} {slot} {data} {checksum} F7',
  checksum: { type: 'roland', from: 4 },
};

describe('readStorageWrite', () => {
  test('{bank} and {slot} are read from the message; the checksum is checked', () => {
    // Bank 2, slot 5, data 11 22: sum 02 + 05 + 11 + 22 = 58, so the checksum is 128 - 58 = 70 (46).
    const w = readStorageWrite(banked, parseBytes('F0 7D 10 13 02 05 11 22 46 F7'), { deviceId: 0x10 });
    expect(w).not.toBeNull();
    expect(w!.bank).toBe(2);
    expect(w!.slot).toBe(5);
    expect(Array.from(w!.data!)).toEqual([0x11, 0x22]);
    expect(w!.checksum).toBe(true);
    expect(readStorageWrite(banked, parseBytes('F0 7D 10 13 02 05 11 22 47 F7'), { deviceId: 0x10 })!.checksum).toBe(false);
    // Another device id: not this device's write.
    expect(readStorageWrite(banked, parseBytes('F0 7D 10 13 02 05 11 22 46 F7'), { deviceId: 0x11 })).toBeNull();
  });

  test('a template without {slot} or {bank} gives neither', () => {
    const recipe: SysexStorageRecipe = { response: 'F0 7D 12 {data} F7', write: 'F0 7D {device} 14 {data} F7' };
    const w = readStorageWrite(recipe, parseBytes('F0 7D 10 14 01 02 03 F7'));
    expect(w).not.toBeNull();
    expect('slot' in w!).toBe(false);
    expect('bank' in w!).toBe(false);
    expect(Array.from(w!.data!)).toEqual([1, 2, 3]);
    expect(w!.checksum).toBe(true);
  });

  test('a write without {data} (a store command) gives data null and must match at its exact length', () => {
    const recipe: SysexStorageRecipe = { response: 'F0 7D 12 {slot} {data} F7', write: 'F0 7D {device} 15 {slot} F7' };
    expect(readStorageWrite(recipe, parseBytes('F0 7D 10 15 03 F7'))).toEqual({ slot: 3, data: null, checksum: true });
    expect(readStorageWrite(recipe, parseBytes('F0 7D 10 15 03 00 F7'))).toBeNull();
  });

  test('a placeholder twice: the same value is read once; two values address no one slot and are refused', () => {
    const recipe: SysexStorageRecipe = { response: 'F0 7D 12 {slot} {data} F7', write: 'F0 7D {device} 16 {slot} {slot+1} {data} F7' };
    const w = readStorageWrite(recipe, parseBytes('F0 7D 10 16 04 05 09 F7'));
    expect(w!.slot).toBe(4);
    expect(Array.from(w!.data!)).toEqual([9]);
    expect(readStorageWrite(recipe, parseBytes('F0 7D 10 16 04 04 09 F7'))).toBeNull();
  });

  test('data no dump can hold is still read: refusing it is the caller’s choice', () => {
    // The dump holds 2 bytes (length 8 minus 6 fixed); the write carries 3.
    const recipe: SysexStorageRecipe = { response: 'F0 7D {device} 22 {slot} {data} F7', write: 'F0 7D {device} 23 {slot} {data} F7', length: 8 };
    expect(Array.from(readStorageWrite(recipe, parseBytes('F0 7D 10 23 01 0A 0B 0C F7'))!.data!)).toEqual([0x0a, 0x0b, 0x0c]);
  });

  test('a recipe without a checksum: right by definition; a {checksum} in its write template is refused', () => {
    const plain: SysexStorageRecipe = { response: 'F0 7D 12 {slot} {data} F7', write: 'F0 7D {device} 17 {slot} {data} F7' };
    expect(readStorageWrite(plain, parseBytes('F0 7D 10 17 00 01 F7'))!.checksum).toBe(true);
    const broken: SysexStorageRecipe = { response: 'F0 7D 12 {slot} {data} F7', write: 'F0 7D {device} 18 {slot} {data} {checksum} F7' };
    expect(() => readStorageWrite(broken, parseBytes('F0 7D 10 18 00 01 7F F7'))).toThrow(StorageRecipeError);
  });
});

describe('storageChecksumIndex', () => {
  test('a fixed distance from the end, whatever the data length', () => {
    // F0 7D 10 12 01 02 0A 0B <cs> 00 F7: the checksum is byte 8, two before the end.
    expect(storageChecksumIndex(banked, parseBytes('F0 7D 10 12 01 02 0A 0B 00 00 F7'))).toBe(8);
    expect(storageChecksumIndex(banked, parseBytes('F0 7D 10 12 01 02 0A 0B 0C 00 00 F7'))).toBe(9);
  });

  test('-1 when the message is too short to put it at or after checksum.from', () => {
    // Length 6: 6 - 1 - 2 = 3, before from (4).
    expect(storageChecksumIndex(banked, parseBytes('F0 7D 10 12 00 F7'))).toBe(-1);
  });

  test('-1 for a recipe without a checksum, or whose response has none', () => {
    expect(storageChecksumIndex({ response: 'F0 7D 12 {slot} {data} F7' }, parseBytes('F0 7D 12 00 01 F7'))).toBe(-1);
    expect(storageChecksumIndex({ response: 'F0 7D 12 {slot} {data} F7', checksum: { type: 'roland', from: 3 } }, parseBytes('F0 7D 12 00 01 F7'))).toBe(-1);
  });
});
