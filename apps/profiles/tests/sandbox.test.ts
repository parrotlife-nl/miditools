/**
 * SysEx sandbox without the DOM: simulated items, a recipe read checked by core, and raw messages split into what is sent
 * and what isn't, with every reply collected until the line is quiet. Every expected byte
 * is worked out by hand from the recipe below.
 */
import { describe, expect, test } from 'vitest';
import { createSysexDevice, simulatedDeviceFor, VirtualClock } from '@miditools/core';
import type { DeviceProfile, SysexStorageRecipe } from '@miditools/core';
import { checkOk, checkProblems, itemSize, parseRaw, readableRecipes, readRecipe, replyGaps, sendRaw, simulatedItemData, simulatedItems } from '../src/sandbox';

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
