import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkStorageItem,
  exchangeSysex,
  findByIdentity,
  formatBytes,
  IDENTITY_REQUEST,
  matchIdentity,
  matchStorageResponse,
  parseBytes,
  readStorageItem,
  resolveProfile,
  simulatedDeviceFor,
  splitSysex,
  StorageRecipeError,
  VirtualClock,
  type DeviceProfile,
  type SysexStorageRecipe,
} from '../src/index';

const hex = (bytes: Iterable<number>) => formatBytes(Array.from(bytes));

describe('splitSysex', () => {
  const split = (text: string) => {
    const { messages, stray } = splitSysex(parseBytes(text));
    return { messages: messages.map(hex), stray: hex(stray) };
  };

  test('whole messages back to back', () => {
    expect(split('F0 01 F7 F0 02 03 F7')).toEqual({ messages: ['F0 01 F7', 'F0 02 03 F7'], stray: '' });
    expect(split('')).toEqual({ messages: [], stray: '' });
  });

  test('bytes outside a message, a lone F7 included, are stray in order', () => {
    expect(split('05 F0 01 F7 06 F7 90 3C 40')).toEqual({ messages: ['F0 01 F7'], stray: '05 06 F7 90 3C 40' });
  });

  test('an F0 before the F7: the unfinished message is stray, the new one counts', () => {
    expect(split('F0 01 F0 02 F7')).toEqual({ messages: ['F0 02 F7'], stray: 'F0 01' });
  });

  test('a trailing message without F7 is stray', () => {
    expect(split('F0 01 F7 F0 02')).toEqual({ messages: ['F0 01 F7'], stray: 'F0 02' });
  });

  test('realtime bytes inside a message are stray; the message goes on', () => {
    expect(split('F0 01 F8 02 FE F7')).toEqual({ messages: ['F0 01 02 F7'], stray: 'F8 FE' });
  });

  test('realtime bytes outside a message are stray too', () => {
    expect(split('F8 F0 01 F7 FE')).toEqual({ messages: ['F0 01 F7'], stray: 'F8 FE' });
  });

  test('another status byte breaks the message; everything stays in stream order', () => {
    expect(split('F0 01 FE 90 3C 40 F0 7D F7')).toEqual({ messages: ['F0 7D F7'], stray: 'F0 01 FE 90 3C 40' });
  });
});

// A TB-3-shaped recipe (Roland RQ1/DT1, checksum from the address), cut down to an 8-byte block with a 4-byte name.
const named: SysexStorageRecipe = {
  request: 'F0 41 {device} 00 00 7B 11 00 20 00 00 00 00 00 08 {checksum} F7',
  response: 'F0 41 {device} 00 00 7B 12 00 20 00 00 {data} {checksum} F7',
  length: 21,
  checksum: { type: 'roland', from: 7 },
  name: { offset: 0, length: 4 },
};
// "ACID", then 01 64 40 7F.
const DATA = [0x41, 0x43, 0x49, 0x44, 0x01, 0x64, 0x40, 0x7f];
// 00+20+00+00+00+00+00+08 = 28H = 40; 128 - 40 = 88 = 58H.
const REQUEST = 'F0 41 10 00 00 7B 11 00 20 00 00 00 00 00 08 58 F7';
// 32 + (65+67+73+68) + (1+100+64+127) = 32 + 273 + 292 = 597; 597 mod 128 = 85; 128 - 85 = 43 = 2BH.
const DUMP = 'F0 41 10 00 00 7B 12 00 20 00 00 41 43 49 44 01 64 40 7F 2B F7';
const P = { slot: 0, deviceId: 0x10 };

describe('checkStorageItem', () => {
  test('a good dump: all match, checksum true, name decoded', () => {
    expect(checkStorageItem(named, [parseBytes(DUMP)], P)).toEqual({
      messages: [{ match: true, checksum: true }],
      length: [],
      count: null,
      name: 'ACID',
    });
  });

  test('one corrupted byte: the index and what the template wanted', () => {
    const model = parseBytes(DUMP);
    model[5] = 0x7c;
    expect(checkStorageItem(named, [model], P).messages).toEqual([{ match: false, mismatchAt: 5, expected: '7B', checksum: true }]);
    const device = parseBytes(DUMP);
    device[2] = 0x11;
    expect(checkStorageItem(named, [device], P).messages[0]).toMatchObject({ match: false, mismatchAt: 2, expected: '10' });
    // Without a device id in the params, {device} takes any byte.
    expect(checkStorageItem(named, [device], { slot: 0 }).messages[0].match).toBe(true);
  });

  test('a mismatch hides the name', () => {
    const model = parseBytes(DUMP);
    model[5] = 0x7c;
    expect(checkStorageItem(named, [model], P).name).toBeNull();
  });

  test('a message cut short: the end is read from the back, then a missing byte', () => {
    // 19 bytes ending in 7F: the template wants F7 last, at 18.
    const short = parseBytes(DUMP).slice(0, 19);
    expect(checkStorageItem(named, [short], P)).toEqual({
      messages: [{ match: false, mismatchAt: 18, expected: 'F7', checksum: false }],
      length: ['message 1: expected 21 bytes, got 19'],
      count: null,
      name: null,
    });
    // Only the 11 bytes before {data}: the checksum byte is missing at 11.
    const head = parseBytes(DUMP).slice(0, 11);
    expect(checkStorageItem(named, [head], P).messages[0]).toMatchObject({ match: false, mismatchAt: 11, expected: 'any byte' });
  });

  test('a bad checksum still matches the template', () => {
    const bad = parseBytes(DUMP);
    bad[19] = 0x2c;
    expect(checkStorageItem(named, [bad], P).messages).toEqual([{ match: true, checksum: false }]);
  });

  test('the wrong number of messages is in count, not in length', () => {
    const r = checkStorageItem(named, [parseBytes(DUMP), parseBytes(DUMP)], P);
    expect(r.count).toBe('expected 1 message, got 2');
    expect(r.length).toEqual([]);
    expect(checkStorageItem(named, [], P)).toEqual({ messages: [], length: [], count: 'expected 1 message, got 0', name: null });
  });

  test('several messages: message i is matched with {message} = i; no checksum in the recipe, none in the report', () => {
    const two: SysexStorageRecipe = { response: 'F0 7D {slot} {message} {data} F7', messages: 2 };
    const first = parseBytes('F0 7D 03 00 11 22 F7');
    const second = parseBytes('F0 7D 03 01 33 F7');
    expect(checkStorageItem(two, [first, second], { slot: 3 })).toEqual({ messages: [{ match: true }, { match: true }], length: [], count: null, name: null });
    expect(checkStorageItem(two, [second, first], { slot: 3 }).messages).toEqual([
      { match: false, mismatchAt: 3, expected: '00' },
      { match: false, mismatchAt: 3, expected: '01' },
    ]);
    expect(checkStorageItem(two, [first], { slot: 4 })).toEqual({
      messages: [{ match: false, mismatchAt: 2, expected: '04' }],
      length: [],
      count: 'expected 2 messages, got 1',
      name: null,
    });
  });

  test('matchStorageResponse gives the same verdict', () => {
    const cases = [DUMP, 'F0 41 10 00 00 7C 12 00 20 00 00 41 F7', 'F0 41 10 00 00 7B 12 00 20 00 00 F7', 'F0 41 10 00 00 7B 12 00 20 00 00 00 F7'];
    const want = [true, false, false, true];
    cases.forEach((c, i) => {
      expect(matchStorageResponse(named, parseBytes(c), P)).toBe(want[i]);
      expect(checkStorageItem(named, [parseBytes(c)], P).messages[0].match).toBe(want[i]);
    });
  });
});

function profile(id: string, identity: Partial<DeviceProfile['identity']>, storage?: DeviceProfile['storage']): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id,
    manufacturer: 'Test',
    model: id,
    identity: { id, manufacturer: 'Test', model: id, ...identity },
    controls: [],
    triggers: [],
    voices: {},
    storage,
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
  };
}

const bassline = profile(
  'bassline',
  { sysex_manufacturer_id: [0x41], identity_reply: 'F0 7E 10 06 02 41 xx 02 00 00 xx xx xx xx F7' },
  { routes: [{ type: 'sysex', items: ['sound'], level: 'read', sysex_storage_recipes: { sound: named } }] },
);
const other = profile('other', { identity_reply: 'F0 7E xx 06 02 42 .. F7' });

/** Runs `p` to the end on the virtual clock, 10 ms at a time. */
async function settle<T>(clock: VirtualClock, p: Promise<T>): Promise<T> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; i < 100 && !done; i++) {
    clock.advance(10);
    await Promise.resolve();
  }
  return p;
}

describe('simulatedDeviceFor', () => {
  test('answers a dump request through the profile recipe: readStorageItem round trip', async () => {
    const clock = new VirtualClock();
    const dev = simulatedDeviceFor(bassline, { sound: [{ slot: 0, data: DATA }] }, { clock, sysex: true, writable: false });
    const item = await settle(clock, readStorageItem({ input: dev.input, output: dev.output }, named, 0, { deviceId: 0x10, clock }));
    expect(hex(dev.requests[0].data)).toBe(REQUEST);
    expect(item.messages.map((m) => hex(m.data))).toEqual([DUMP]);
    expect(Array.from(item.data)).toEqual(DATA);
    expect(item.name).toBe('ACID');
    expect(item.problems).toEqual([]);
    expect(checkStorageItem(named, item.messages.map((m) => m.data), P).name).toBe('ACID');
  });

  test('its Identity Reply is recognised by findByIdentity in a list of two', async () => {
    const ask = async (p: DeviceProfile) => {
      const clock = new VirtualClock();
      const dev = simulatedDeviceFor(p, {}, { clock, sysex: true, writable: false });
      const [reply] = await settle(clock, exchangeSysex({ input: dev.input, output: dev.output }, Uint8Array.from(IDENTITY_REQUEST), { clock }));
      return reply.data;
    };
    const fromBassline = await ask(bassline);
    // xx → 00; the device id place is fixed at 10 by the pattern.
    expect(hex(fromBassline)).toBe('F0 7E 10 06 02 41 00 02 00 00 00 00 00 00 F7');
    expect(findByIdentity([other, bassline], fromBassline)).toBe(bassline);
    const fromOther = await ask(other);
    // xx in the device id place → the device id (default 10); .. → nothing.
    expect(hex(fromOther)).toBe('F0 7E 10 06 02 42 F7');
    expect(findByIdentity([bassline, other], fromOther)).toBe(other);
    expect(matchIdentity(fromOther, bassline.identity.identity_reply!)).toBe(false);
  });

  test('without a pattern: a Universal Identity Reply from the manufacturer id; without either: no reply', async () => {
    const clock = new VirtualClock();
    const maker = simulatedDeviceFor(profile('maker', { sysex_manufacturer_id: [0x41] }), {}, { clock, sysex: true, writable: false });
    const [reply] = await settle(clock, exchangeSysex({ input: maker.input, output: maker.output }, Uint8Array.from(IDENTITY_REQUEST), { clock }));
    expect(hex(reply.data)).toBe('F0 7E 10 06 02 41 00 00 00 00 00 00 00 00 F7');
    const silent = simulatedDeviceFor(profile('silent', {}), {}, { clock, sysex: true, writable: false });
    await expect(settle(clock, exchangeSysex({ input: silent.input, output: silent.output }, Uint8Array.from(IDENTITY_REQUEST), { clock, timeoutMs: 100 }))).rejects.toThrow();
    expect(silent.requests).toHaveLength(1);
  });

  test('an item type the profile has no recipe for throws', () => {
    expect(() => simulatedDeviceFor(bassline, { pattern: [{ slot: 0, data: DATA }] }, { writable: false })).toThrow(StorageRecipeError);
    expect(() => simulatedDeviceFor(other, { sound: [{ slot: 0, data: DATA }] }, { writable: false })).toThrow('other has no SysEx storage recipe for "sound"');
  });
});

describe('the Roland TB-3 profile in the sandbox', () => {
  const repo = join(__dirname, '../../../profiles');
  const source = JSON.parse(readFileSync(join(repo, 'midi-guide/source.json'), 'utf8'));
  const tb3 = resolveProfile({
    controlsCsv: readFileSync(join(repo, 'midi-guide/Roland/TB-3.csv'), 'utf8'),
    pin: { repository: source.repository, commit: source.commit, path: 'Roland/TB-3' },
    extension: JSON.parse(readFileSync(join(repo, 'extensions/Roland/TB-3.mtdevice'), 'utf8')),
    attribution: [],
  });
  const recipe = tb3.storage!.routes!.find((r) => r.sysex_storage_recipes?.sound)!.sysex_storage_recipes!.sound!;
  // A Patch block of 33 bytes: 00, 01, … 20H.
  const patch = Array.from({ length: 33 }, (_, i) => i);
  // Written from the TB-3 MIDI Implementation, not from the code. RQ1 for 00 20 00 00, size 00 00 00 21:
  // 20H + 21H = 41H = 65; 128 - 65 = 63 = 3FH.
  const request = 'F0 41 10 00 00 7B 11 00 20 00 00 00 00 00 21 3F F7';
  // DT1: address 20H = 32, data 0 + 1 + … + 32 = 528; 560 mod 128 = 48; 128 - 48 = 80 = 50H. 11 + 33 + 2 = 46 bytes.
  const reply =
    'F0 41 10 00 00 7B 12 00 20 00 00 ' +
    '00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F 10 11 12 13 14 15 16 17 18 19 1A 1B 1C 1D 1E 1F 20 ' +
    '50 F7';
  const params = { slot: 0, deviceId: 0x10 };

  test('a simulated TB-3 answers readStorageItem with a dump that checkStorageItem passes', async () => {
    const clock = new VirtualClock();
    const dev = simulatedDeviceFor(tb3, { sound: [{ slot: 0, data: patch }] }, { clock, sysex: true, writable: false });
    const item = await settle(clock, readStorageItem({ input: dev.input, output: dev.output }, recipe, 0, { deviceId: 0x10, clock }));
    expect(hex(dev.requests[0].data)).toBe(request);
    expect(item.messages.map((m) => hex(m.data))).toEqual([reply]);
    expect(item.messages[0].data).toHaveLength(46);
    expect(Array.from(item.data)).toEqual(patch);
    expect(item.problems).toEqual([]);
    expect(checkStorageItem(recipe, [item.messages[0].data], params)).toEqual({ messages: [{ match: true, checksum: true }], length: [], count: null, name: null });
  });

  test('a changed data byte fails the checksum only; a changed template byte fails the match at its index', () => {
    // {data} matches any byte: data byte 5 (message index 11 + 5 = 16) changed from 05 to 45.
    const data = parseBytes(reply);
    data[16] = 0x45;
    expect(checkStorageItem(recipe, [data], params).messages).toEqual([{ match: true, checksum: false }]);
    // DT1's command byte 12H at index 6 changed to 13H.
    const command = parseBytes(reply);
    command[6] = 0x13;
    expect(checkStorageItem(recipe, [command], params).messages).toEqual([{ match: false, mismatchAt: 6, expected: '12', checksum: true }]);
  });
});
