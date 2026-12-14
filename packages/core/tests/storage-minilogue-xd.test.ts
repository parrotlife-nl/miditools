import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkStorageItem,
  decodeStorageItem,
  decodeStorageName,
  fillStorageRequest,
  fillStorageWrite,
  formatBytes,
  matchIdentity,
  matchStorageWrite,
  parseBytes,
  validateExtension,
  type SysexStorageRecipe,
} from '../src/index';

// Expected bytes are written by hand from the KORG minilogue xd MIDI Implementation rev 1.01 (MIDI EXCLUSIVE FORMAT
// (2) and (5), NOTE 1, TABLE 2), not from the code.
const extension = JSON.parse(readFileSync(join(__dirname, '../../../profiles/extensions/KORG/minilogue xd.mtdevice'), 'utf8'));
const recipe = extension.storage.routes[0].sysex_storage_recipes.program as SysexStorageRecipe;

// 336 unpacked bytes: 'PROG' at 0~3, the name "TEST PRG" padded with spaces at 4~15, 81H at 21, 80H at 335.
const data = new Array<number>(336).fill(0);
[0x50, 0x52, 0x4f, 0x47, 0x54, 0x45, 0x53, 0x54, 0x20, 0x50, 0x52, 0x47, 0x20, 0x20, 0x20, 0x20].forEach((b, i) => (data[i] = b));
data[21] = 0x81;
data[335] = 0x80;

// NOTE 1: each group of 7 bytes is sent as 8, the first holding bit 7 of byte 7n+0 in b0 up to 7n+6 in b6.
const PACKED =
  '00 50 52 4F 47 54 45 53 ' + // bytes 0-6
  '00 54 20 50 52 47 20 20 ' + // 7-13
  '00 20 20 00 00 00 00 00 ' + // 14-20
  '01 01 00 00 00 00 00 00 ' + // 21-27: 81H is the first of its group
  '00 00 00 00 00 00 00 00 '.repeat(43) + // groups 4-46
  '40 00 00 00 00 00 00 00'; // 329-335: 80H is the last of its group

// Program 499 = 1F3H: low 7 bits 73H, the rest 03H. Global channel 1: 3g = 30H.
const DUMP_499 = `F0 42 30 00 01 51 4C 73 03 ${PACKED} F7`;

describe('KORG minilogue xd program storage recipe', () => {
  test('the profile validates', () => {
    expect(() => validateExtension(extension)).not.toThrow();
    expect(extension.storage.item_types).toEqual([{ type: 'program', slots: 500, slot_naming: '001–500' }]);
  });

  test('the program dump request, for the first and the last program', () => {
    expect(formatBytes(fillStorageRequest(recipe, { slot: 0, channel: 1 }))).toBe('F0 42 30 00 01 51 1C 00 00 F7');
    expect(formatBytes(fillStorageRequest(recipe, { slot: 499, channel: 1 }))).toBe('F0 42 30 00 01 51 1C 73 03 F7');
    expect(formatBytes(fillStorageRequest(recipe, { slot: 499, channel: 16 }))).toBe('F0 42 3F 00 01 51 1C 73 03 F7');
  });

  test('a program dump is accepted, unpacks to 336 bytes and names "TEST PRG"', () => {
    const msg = parseBytes(DUMP_499);
    expect(msg).toHaveLength(394);
    const check = checkStorageItem(recipe, [msg], { slot: 499, channel: 1 });
    expect(check).toEqual({ messages: [{ match: true }], length: [], count: null, name: 'TEST PRG' });
    const unpacked = decodeStorageItem(recipe, [msg]);
    expect(Array.from(unpacked)).toEqual(data);
    expect(decodeStorageName(recipe, unpacked)).toBe('TEST PRG');
  });

  test('a dump of another program, or a short one, is told apart', () => {
    const msg = parseBytes(DUMP_499);
    expect(checkStorageItem(recipe, [msg], { slot: 498, channel: 1 }).messages[0]).toMatchObject({ match: false, mismatchAt: 7, expected: '72' });
    expect(checkStorageItem(recipe, [msg.slice(0, 393)], { slot: 499, channel: 1 }).length).toEqual(['message 1: expected 394 bytes, got 393']);
  });

  test('the write is a program dump to that program number', () => {
    const write = fillStorageWrite(recipe, { slot: 499, channel: 1 }, data);
    expect(formatBytes(write)).toBe(formatBytes(parseBytes(DUMP_499)));
    expect(matchStorageWrite(recipe, write, { slot: 499, channel: 1 })).toBe(true);
    expect(matchStorageWrite(recipe, write)).toBe(true);
    expect(matchStorageWrite(recipe, write, { slot: 0, channel: 1 })).toBe(false);
    // A dump request is not a write.
    expect(matchStorageWrite(recipe, parseBytes('F0 42 30 00 01 51 1C 73 03 F7'))).toBe(false);
  });

  test('Identity Reply: KORG, family 51H 01H, member 00H 00H, any channel and version', () => {
    const pattern = extension.identity.identity_reply as string;
    expect(matchIdentity(parseBytes('F0 7E 00 06 02 42 51 01 00 00 01 00 02 00 F7'), pattern)).toBe(true);
    expect(matchIdentity(parseBytes('F0 7E 0F 06 02 42 51 01 00 00 7F 7F 7F 7F F7'), pattern)).toBe(true);
    expect(matchIdentity(parseBytes('F0 7E 00 06 02 42 52 01 00 00 01 00 02 00 F7'), pattern)).toBe(false);
  });
});
