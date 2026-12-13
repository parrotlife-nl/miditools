/**
 * SysEx sandbox without the DOM: simulated items, a recipe read checked by core, and raw messages split into what is sent
 * and what isn't, with every reply collected until the line is quiet. Every expected byte
 * is worked out by hand from the recipe below.
 */
import { describe, expect, test } from 'vitest';
import { createSysexDevice, simulatedDeviceFor, VirtualClock } from '@miditools/core';
import type { DeviceProfile, SysexStorageRecipe } from '@miditools/core';
import { checkOk, checkProblems, hexRows, itemSize, matchStorageWrite, parseRaw, profileDeviceId, readableRecipes, readRecipe, replyGaps, screenRaw, sendRaw, simulatedItemData, simulatedItems, storageWriteHead } from '../src/sandbox';
import { simulatedDevice } from '../src/tester';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
async function step(clock: VirtualClock, ms: number) {
  await flush();
  clock.advance(ms);
  await flush();
}
/** Runs a sandbox exchange to its end: the send, a reply 5 ms later, then the quiet second. */
async function settle(clock: VirtualClock) {
  await step(clock, 0);
  await step(clock, 10);
  await step(clock, 1000);
  await step(clock, 1000);
}

/** A made-up recipe: request F0 7D dev 11 slot F7; a 16-byte dump of 9 data bytes, an 8-byte name and a Roland checksum. */
const RECIPE: SysexStorageRecipe = {
  request: 'F0 7D {device} 11 {slot} F7',
  response: 'F0 7D {device} 12 {slot} {data} {checksum} F7',
  length: 16,
  checksum: { type: 'roland', from: 4 },
  name: { offset: 0, length: 8 },
  write: 'F0 7D {device} 13 {slot} {data} {checksum} F7',
};

/**
 * Slot 1 (SysEx slot 00) holding "INIT 01 " and one 00: checksum over 00 49 4E 49 54 20 30 31 20 00 = 469;
 * 469 mod 128 = 85; 128 - 85 = 43 = 2B.
 */
const SLOT1_DUMP = [0xf0, 0x7d, 0x10, 0x12, 0x00, 0x49, 0x4e, 0x49, 0x54, 0x20, 0x30, 0x31, 0x20, 0x00, 0x2b, 0xf7];

function profile(recipe: SysexStorageRecipe | null = RECIPE): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
    controls: [],
    triggers: [],
    voices: {},
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
    ...(recipe ? { storage: { routes: [{ type: 'sysex', items: ['sound'], level: 'read', sysex_storage_recipes: { sound: recipe } }] } } : {}),
  };
}

/** A device that answers the slot 1 request with `replies` (5 ms later, `gapMs` apart). */
function device(clock: VirtualClock, replies: number[][], gapMs = 0) {
  const dev = createSysexDevice({ clock, sysex: true, gapMs, rules: [{ match: [0xf0, 0x7d, 0x10, 0x11, 0x00, 0xf7], reply: replies }] });
  return { dev, ports: { output: dev.output, input: dev.input } };
}

const PARAMS = { slot: 0, deviceId: 0x10, channel: 1 };

describe('recipes and simulated items', () => {
  test('only recipes with a request and a response are offered', () => {
    expect(readableRecipes(profile()).map((r) => r.key)).toEqual(['0:sound']);
    expect(readableRecipes(profile({ write: 'F0 7D 13 F7' }))).toEqual([]);
    expect(readableRecipes(profile(null))).toEqual([]);
  });

  test('a simulated item is zeros with its made-up name at the name location', () => {
    expect(itemSize(RECIPE)).toBe(9);
    expect(Array.from(simulatedItemData(RECIPE, 0)!)).toEqual([0x49, 0x4e, 0x49, 0x54, 0x20, 0x30, 0x31, 0x20, 0x00]);
    expect(simulatedItems(profile()).sound!.map((i) => i.slot)).toEqual([0, 1, 2, 3]);
  });

  test('a 7-bit packed recipe: 16 packed bytes hold 14 data bytes', () => {
    // Fixed part F0 7D 12 … F7 is 4 bytes; 20 - 4 = 16 packed = two groups of 8 = 14 data bytes.
    expect(itemSize({ request: 'F0 7D 11 F7', response: 'F0 7D 12 {data} F7', length: 20, packing: '7bit-msb-first' })).toBe(14);
  });
});

describe('recipe mode', () => {
  test('the simulated device answers slot 1 and the check is OK, with the decoded name', async () => {
    const clock = new VirtualClock();
    const p = profile();
    const dev = simulatedDeviceFor(p, simulatedItems(p), { clock, sysex: true });
    const read = readRecipe({ output: dev.output, input: dev.input }, RECIPE, PARAMS, { clock });
    await settle(clock);
    const r = await read;
    expect(Array.from(r.request)).toEqual([0xf0, 0x7d, 0x10, 0x11, 0x00, 0xf7]);
    expect(r.replies.map((x) => Array.from(x.data))).toEqual([SLOT1_DUMP]);
    expect(r.replies[0].t).toBe(5);
    expect(r.check!.name).toBe('INIT 01');
    expect(checkOk(r.check!)).toBe(true);
    expect(checkProblems(r.check!, r.replies.map((x) => x.data))).toEqual([]);
  });

  test('a reply with one wrong byte is marked at that byte, with what the recipe expects', async () => {
    const clock = new VirtualClock();
    const wrong = [...SLOT1_DUMP];
    wrong[3] = 0x13;
    const { ports } = device(clock, [wrong]);
    const read = readRecipe(ports, RECIPE, PARAMS, { clock });
    await settle(clock);
    const r = await read;
    expect(r.check!.messages[0]).toMatchObject({ match: false, mismatchAt: 3, expected: '12' });
    expect(checkOk(r.check!)).toBe(false);
    expect(checkProblems(r.check!, r.replies.map((x) => x.data))).toEqual(['Message 1, byte 3: got 13, the recipe expects 12.']);
    expect(r.check!.name).toBeNull();
  });

  test('a wrong checksum', async () => {
    const clock = new VirtualClock();
    const bad = [...SLOT1_DUMP];
    bad[14] = 0x2c;
    const { ports } = device(clock, [bad]);
    const read = readRecipe(ports, RECIPE, PARAMS, { clock });
    await settle(clock);
    const r = await read;
    expect(r.check!.messages[0]).toMatchObject({ match: true, checksum: false });
    expect(checkProblems(r.check!, r.replies.map((x) => x.data))).toEqual(['Message 1: wrong checksum.']);
  });

  test('too few messages', async () => {
    const clock = new VirtualClock();
    const { ports } = device(clock, [SLOT1_DUMP]);
    const two = { ...RECIPE, messages: 2, write: undefined };
    const read = readRecipe(ports, two, PARAMS, { clock });
    await settle(clock);
    const r = await read;
    expect(r.check!.count).toBe('expected 2 messages, got 1');
    expect(checkProblems(r.check!, r.replies.map((x) => x.data))).toEqual(['Count: expected 2 messages, got 1.']);
  });

  test('no answer: no replies and no check', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, rules: [] });
    const read = readRecipe({ output: dev.output, input: dev.input }, RECIPE, PARAMS, { clock });
    await settle(clock);
    expect(await read).toMatchObject({ replies: [], check: null });
  });
});

describe('raw mode', () => {
  test('whole messages are sent, stray bytes are not', () => {
    // 90 3C 64 a Note On outside SysEx, F8 a clock byte, F0 01 a message that never ends.
    expect(parseRaw('90 3C 64 F0 7E 7F 06 01 F7 F8 F0 01')).toEqual({
      messages: [Uint8Array.from([0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7])],
      stray: [0x90, 0x3c, 0x64, 0xf8, 0xf0, 0x01],
      error: null,
    });
    expect(parseRaw('F0 7G F7').error).toMatch(/^Not hex bytes/);
    expect(parseRaw('  ')).toEqual({ messages: [], stray: [], error: null });
  });

  test('each message gets its own replies, collected until the line is quiet', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, gapMs: 10, rules: [{ match: 'F0 7D 01 F7', reply: ['F0 7D 41 F7', 'F0 7D 42 F7'] }] });
    const done = sendRaw({ output: dev.output, input: dev.input }, [Uint8Array.from([0xf0, 0x7d, 0x01, 0xf7]), Uint8Array.from([0xf0, 0x7d, 0x02, 0xf7])], { clock });
    // 5 ms steps, so the second send is seen at its own time.
    for (let i = 0; i < 440; i++) await step(clock, 5);
    const r = await done;
    expect(r.map((x) => x.replies.map((y) => [y.t, Array.from(y.data)]))).toEqual([
      [
        [5, [0xf0, 0x7d, 0x41, 0xf7]],
        [15, [0xf0, 0x7d, 0x42, 0xf7]],
      ],
      [],
    ]);
    expect(replyGaps(r[0].replies)).toEqual([5, 10]);
    // The second message went out once the first one's line was quiet: 15 ms + 1000 ms.
    expect(dev.requests.map((q) => q.t)).toEqual([0, 1015]);
  });
});

/** The TB-3's Patch recipe, copied by hand from its profile (Roland TB-3 MIDI Implementation v1.10). */
const TB3: SysexStorageRecipe = {
  request: 'F0 41 {device} 00 00 7B 11 00 20 00 00 00 00 00 21 {checksum} F7',
  response: 'F0 41 {device} 00 00 7B 12 00 20 00 00 {data} {checksum} F7',
  length: 46,
  checksum: { type: 'roland', from: 7 },
  write: 'F0 41 {device} 00 00 7B 12 00 20 00 00 {data} {checksum} F7',
};
const hex = (t: string) => Uint8Array.from(t.split(' ').map((b) => parseInt(b, 16)));
/** DT1 of the Patch block, 33 zero bytes: checksum 128 - 20H = 60H. */
const TB3_DT1 = hex(`F0 41 10 00 00 7B 12 00 20 00 00 ${Array(33).fill('00').join(' ')} 60 F7`);
/** DT1 to Patch Distortion (00 20 10 00), one zero byte: checksum 128 - (20H + 10H) = 50H. */
const TB3_DT1_OTHER = hex('F0 41 10 00 00 7B 12 00 20 10 00 00 50 F7');
/** RQ1 of the Patch block: checksum 128 - (20H + 21H) = 3FH. */
const TB3_RQ1 = hex('F0 41 10 00 00 7B 11 00 20 00 00 00 00 00 21 3F F7');

describe('writes are recognised and not sent from raw mode', () => {
  test('matchStorageWrite reads a write like matchStorageResponse reads a response', () => {
    expect(matchStorageWrite(TB3, TB3_DT1)).toBe(true);
    expect(matchStorageWrite(TB3, TB3_DT1, { deviceId: 0x10 })).toBe(true);
    expect(matchStorageWrite(TB3, TB3_DT1, { deviceId: 0x11 })).toBe(false);
    expect(matchStorageWrite(TB3, TB3_RQ1)).toBe(false);
    expect(matchStorageWrite(TB3, TB3_DT1_OTHER)).toBe(false);
    expect(matchStorageWrite({ request: 'F0 7D 11 F7' }, TB3_DT1)).toBe(false);
    // No {data}: the length is fixed. Slot 3 is 02.
    expect(matchStorageWrite({ write: 'F0 7D 14 {slot} F7' }, hex('F0 7D 14 02 F7'), { slot: 2 })).toBe(true);
    expect(matchStorageWrite({ write: 'F0 7D 14 {slot} F7' }, hex('F0 7D 14 02 00 F7'))).toBe(false);
  });

  test('storageWriteHead runs to the first token that differs from the request', () => {
    expect(storageWriteHead(TB3)).toEqual([0xf0, 0x41, null, 0x00, 0x00, 0x7b, 0x12]);
    expect(storageWriteHead(RECIPE)).toEqual([0xf0, 0x7d, null, 0x13]);
    // Without a request: up to the first placeholder other than {device} and {channel}.
    expect(storageWriteHead({ write: 'F0 7D {channel+0x30} 13 {slot} {data} F7' })).toEqual([0xf0, 0x7d, null, 0x13]);
    expect(storageWriteHead({ request: 'F0 7D 11 F7' })).toBeNull();
  });

  test('a typed full DT1 and a DT1 to another address are refused; an RQ1 goes out; without recipes a DT1 goes out', () => {
    const tb3 = profile(TB3);
    expect(screenRaw(tb3, [TB3_DT1, TB3_DT1_OTHER, TB3_RQ1])).toEqual({ send: [TB3_RQ1], refused: [TB3_DT1, TB3_DT1_OTHER] });
    // A dump of this profile's own response (sent back, it restores the item) is refused too.
    expect(screenRaw(profile(), [Uint8Array.from(SLOT1_DUMP)]).refused).toHaveLength(1);
    expect(screenRaw(profile(null), [TB3_DT1])).toEqual({ send: [TB3_DT1], refused: [] });
  });
});

describe('device id, hex rows and odd profiles', () => {
  test('the device id is byte 2 of the identity reply when it is a fixed byte', () => {
    expect(profileDeviceId({ ...profile(), identity: { id: 'x', manufacturer: 'A', model: 'B', identity_reply: 'F0 7E 10 06 02 41 xx F7' } })).toBe(0x10);
    expect(profileDeviceId({ ...profile(), identity: { id: 'x', manufacturer: 'A', model: 'B', identity_reply: 'F0 7E xx 06 02 41 xx F7' } })).toBeNull();
    expect(profileDeviceId(profile())).toBeNull();
  });

  test('hex rows are views into the message, up to the limit', () => {
    const bytes = new Uint8Array(40).map((_, i) => i);
    const rows = hexRows(bytes, 16, 20);
    expect(rows.map((r) => [r.offset, r.bytes.length])).toEqual([
      [0, 16],
      [16, 4],
    ]);
    expect(rows[1].bytes.buffer).toBe(bytes.buffer);
    expect(rows[1].bytes[0]).toBe(16);
  });

  test('an item type whose first route is write only gets no simulated items, and the device is still built', () => {
    const p = profile();
    p.storage = {
      routes: [
        { type: 'receive_only', items: ['sound'], level: 'read', sysex_storage_recipes: { sound: { write: 'F0 7D {device} 13 {data} F7' } } },
        { type: 'sysex', items: ['sound'], level: 'read', sysex_storage_recipes: { sound: RECIPE } },
      ],
    };
    expect(simulatedItems(p)).toEqual({});
    expect(readableRecipes(p).map((r) => r.key)).toEqual(['1:sound']);
    expect(() => simulatedDevice(p)).not.toThrow();
  });
});
