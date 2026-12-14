import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodeStorageName,
  fillStorageWrite,
  matchStorageWrite,
  storageChecksum,
  storageRecipeProblems,
  validateExtension,
  type SysexStorageRecipe,
} from '../src/index';

// Expected bytes are written from Edisyn's YamahaDX7.java (commit d17e899, emit() and produceChecksum()), not from the code.
const extension = JSON.parse(readFileSync(join(__dirname, '../../../profiles/extensions/KORG/volca fm.mtdevice'), 'utf8'));
const recipe = extension.storage.routes[0].sysex_storage_recipes.sound as SysexStorageRecipe;

// 155 voice bytes: 63H at offset 0, the name "VOLCA TEST" at offsets 145-154, the rest 00.
const NAME = [0x56, 0x4f, 0x4c, 0x43, 0x41, 0x20, 0x54, 0x45, 0x53, 0x54];
const voice = [0x63, ...Array(144).fill(0), ...NAME];
const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

// Channel 3: the header's third byte is 02. The byte before F7 is 7F (all operators on), not a checksum.
const DUMP = [0xf0, 0x43, 0x02, 0x00, 0x01, 0x1b, ...voice, 0x7f, 0xf7];

describe('KORG volca fm DX7 single-voice recipe', () => {
  test('the profile validates and its receive_only recipe has no problems', () => {
    expect(() => validateExtension(extension)).not.toThrow();
    expect(storageRecipeProblems(extension.storage)).toEqual([]);
  });

  test('the write is the 163-byte DX7 single-voice dump with 7F where a DX7 takes its checksum', () => {
    expect(voice.length).toBe(155);
    expect(DUMP.length).toBe(163);
    const out = Array.from(fillStorageWrite(recipe, { slot: 0, channel: 3 }, voice));
    expect(hex(out)).toBe(hex(DUMP));
  });

  test('matchStorageWrite accepts the dump and refuses a changed header byte or a DX7 checksum byte', () => {
    expect(matchStorageWrite(recipe, DUMP, { channel: 3 })).toBe(true);
    expect(matchStorageWrite(recipe, DUMP, { channel: 4 })).toBe(false);
    const format = DUMP.slice();
    format[3] = 0x09;
    expect(matchStorageWrite(recipe, format, { channel: 3 })).toBe(false);
    // The DX7 checksum: 99 + 86+79+76+67+65+32+84+69+83+84 = 824; 824 mod 128 = 56; 128 - 56 = 72 = 48H.
    expect(storageChecksum('roland', voice)).toBe(0x48);
    const dx7 = DUMP.slice();
    dx7[161] = 0x48;
    expect(matchStorageWrite(recipe, dx7, { channel: 3 })).toBe(false);
  });

  test('the name is 10 bytes at offset 145 of the voice data (given in the notes; a receive_only recipe has no name)', () => {
    expect(recipe.name).toBeUndefined();
    expect(decodeStorageName({ name: { offset: 145, length: 10 } }, voice)).toBe('VOLCA TEST');
  });
});
