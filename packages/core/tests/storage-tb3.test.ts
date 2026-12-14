import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkStorageLength,
  createSysexDevice,
  decodeStorageItem,
  decodeStorageName,
  fillStorageRequest,
  fillStorageWrite,
  formatBytes,
  matchIdentity,
  matchStorageResponse,
  parseBytes,
  readStorageItem,
  storageChecksum,
  validateExtension,
  verifyStorageChecksum,
  VirtualClock,
  type SysexStorageRecipe,
} from '../src/index';

// Expected bytes are written from the Roland TB-3 MIDI Implementation v1.10 (pp. 1, 2, 5), not from the code.
const extension = JSON.parse(readFileSync(join(__dirname, '../../../profiles/extensions/Roland/TB-3.mtdevice'), 'utf8'));
const recipe = extension.storage.routes[1].sysex_storage_recipes.sound as SysexStorageRecipe;

// RQ1 for the Patch block, address 00 20 00 00, size 00 00 00 21:
// 00+20+00+00+00+00+00+21 = 41H = 65; 65 mod 128 = 65; 128 - 65 = 63 = 3FH.
const REQUEST = 'F0 41 10 00 00 7B 11 00 20 00 00 00 00 00 21 3F F7';

// A Patch block of 33 bytes: SW SAW on, MIXER SAW 100, the other oscillators off, decay 64 (at 10H), volume 127 (at 20H).
const patch = [0x01, 0x64, 0, 0, 0, 0, 0, 0, ...Array(8).fill(0), 0x40, ...Array(15).fill(0), 0x7f];
// DT1 checksum over address and data: 00+20+00+00 + 01+64+40+7F = 32+1+100+64+127 = 324;
// 324 mod 128 = 68; 128 - 68 = 60 = 3CH.
const REPLY =
  'F0 41 10 00 00 7B 12 00 20 00 00 ' +
  '01 64 00 00 00 00 00 00 ' +
  '00 00 00 00 00 00 00 00 ' +
  '40 ' +
  '00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ' +
  '7F 3C F7';

describe('Roland TB-3 SysEx storage recipe', () => {
  test('the profile validates', () => {
    expect(() => validateExtension(extension)).not.toThrow();
  });

  test('the request: one Patch block, whatever the slot', () => {
    expect(formatBytes(fillStorageRequest(recipe, { slot: 0, deviceId: 0x10 }))).toBe(REQUEST);
    // The TB-3 also takes device ID 7FH; the checksum does not cover it.
    expect(formatBytes(fillStorageRequest(recipe, { slot: 0, deviceId: 0x7f }))).toBe('F0 41 7F 00 00 7B 11 00 20 00 00 00 00 00 21 3F F7');
  });

  test("the manual's worked examples, through the recipe's templates", () => {
    // p. 5, Example 2: RQ1 of Patch EFX1 (00 20 20 00, size 1AH), checksum 26H.
    const efx1 = { ...recipe, request: recipe.request!.replace('00 20 00 00 00 00 00 21', '00 20 20 00 00 00 00 1A') };
    expect(formatBytes(fillStorageRequest(efx1, { slot: 0, deviceId: 0x10 }))).toBe('F0 41 10 00 00 7B 11 00 20 20 00 00 00 00 1A 26 F7');
    // p. 5, Example 1: DT1 setting Patch Distortion TYPE (00 20 10 01) to Blues OD (03), checksum 4CH.
    const example1 = parseBytes('F0 41 10 00 00 7B 12 00 20 10 01 03 4C F7');
    const distortionType = { ...recipe, write: recipe.write!.replace('00 20 00 00', '00 20 10 01'), response: recipe.response!.replace('00 20 00 00', '00 20 10 01') };
    expect(Array.from(fillStorageWrite(distortionType, { slot: 0, deviceId: 0x10 }, [0x03]))).toEqual(Array.from(example1));
    expect(verifyStorageChecksum(distortionType, example1)).toBe(true);
    expect(storageChecksum('roland', [0x00, 0x20, 0x10, 0x01, 0x03])).toBe(0x4c);
  });

  test('a reply built from the address map matches, has the right length and checksum, and decodes', () => {
    const msg = parseBytes(REPLY);
    expect(msg).toHaveLength(46);
    expect(matchStorageResponse(recipe, msg, { slot: 0, deviceId: 0x10 })).toBe(true);
    expect(checkStorageLength(recipe, [msg])).toEqual([]);
    expect(verifyStorageChecksum(recipe, msg)).toBe(true);
    const data = decodeStorageItem(recipe, [msg]);
    expect(Array.from(data)).toEqual(patch);
    expect(data[0x10]).toBe(0x40);
    expect(data[0x20]).toBe(0x7f);
    // The Patch block has no name.
    expect(decodeStorageName(recipe, data)).toBeNull();
  });

  test('a wrong checksum, a short reply and another block are told apart', () => {
    const bad = parseBytes(REPLY);
    bad[44] = 0x3d;
    expect(verifyStorageChecksum(recipe, bad)).toBe(false);
    expect(checkStorageLength(recipe, [parseBytes(REPLY).slice(1)])).toEqual(['message 1: expected 46 bytes, got 45']);
    // Patch Distortion, 00 20 10 00, size 7 (switch on, Blues OD, drive 120, bottom 0, tone 50, effect 50, dry 100):
    // 00+20+10+00 + 01+03+78+00+32+32+64 = 32+16 + 1+3+120+0+50+50+100 = 372; 372 mod 128 = 116; 128 - 116 = 12 = 0CH.
    const distortion = parseBytes('F0 41 10 00 00 7B 12 00 20 10 00 01 03 78 00 32 32 64 0C F7');
    expect(verifyStorageChecksum(recipe, distortion)).toBe(true);
    expect(matchStorageResponse(recipe, distortion)).toBe(false);
  });

  test('the write sets the sound being played with the same DT1 layout', () => {
    expect(formatBytes(fillStorageWrite(recipe, { slot: 0, deviceId: 0x10 }, patch))).toBe(REPLY);
  });

  test("Identity Reply: both of the manual's versions match", () => {
    const pattern = extension.identity.identity_reply as string;
    expect(matchIdentity(parseBytes('F0 7E 10 06 02 41 41 02 00 00 00 03 00 00 F7'), pattern)).toBe(true);
    expect(matchIdentity(parseBytes('F0 7E 10 06 02 41 7B 02 00 00 00 03 01 00 F7'), pattern)).toBe(true);
    expect(matchIdentity(parseBytes('F0 7E 10 06 02 42 7B 02 00 00 00 03 01 00 F7'), pattern)).toBe(false);
  });

  test('the simulated TB-3 answers readStorageItem on a virtual clock', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, deviceId: 0x10, replyDelay: 5, storage: [{ type: 'sound', recipe, items: [{ slot: 0, data: patch }] }] });
    const p = readStorageItem({ input: dev.input, output: dev.output }, recipe, 0, { deviceId: 0x10, clock });
    let done = false;
    p.then(
      () => (done = true),
      () => (done = true),
    );
    for (let i = 0; i < 100 && !done; i++) {
      clock.advance(10);
      await Promise.resolve();
    }
    const item = await p;
    expect(formatBytes(dev.requests[0].data)).toBe(REQUEST);
    expect(item.messages).toHaveLength(1);
    expect(formatBytes(item.messages[0].data)).toBe(REPLY);
    expect(item.problems).toEqual([]);
    expect(Array.from(item.data)).toEqual(patch);
    expect(item.name).toBeNull();
  });
});
