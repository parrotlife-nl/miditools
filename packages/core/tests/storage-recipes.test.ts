import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildStorageDump,
  checkStorageLength,
  createSysexDevice,
  decodeStorageItem,
  decodeStorageName,
  exchangeSysex,
  fillStorageRequest,
  fillStorageWrite,
  formatBytes,
  matchIdentity,
  matchStorageFile,
  matchStorageResponse,
  pack7bit,
  parseBytes,
  ProfileError,
  readStorageItem,
  storageChecksum,
  storageFilePath,
  SysexTimeoutError,
  unpack7bit,
  validateExtension,
  verifyStorageChecksum,
  VirtualClock,
  type FileStorageRecipe,
  type ProfileStorage,
  type SysexStorageRecipe,
} from '../src/index';

// Made-up recipes in the shape of real devices; no real device's recipe belongs here.
const korgLike: SysexStorageRecipe = {
  request: 'F0 42 {channel+0x30} 00 01 51 1C {slot:2:lsb} F7',
  response: 'F0 42 {channel+0x30} 00 01 51 4C {slot:2:lsb} {data} F7',
  length: 47,
  packing: '7bit-msb-first',
  pace_ms: 50,
  write: 'F0 42 {channel+0x30} 00 01 51 11 {slot:2:lsb} F7',
  name: { offset: 4, length: 12, encoding: 'ascii' },
};

const rolandLike: SysexStorageRecipe = {
  request: 'F0 41 {device} 00 00 7B 11 10 {slot} 00 00 00 00 00 14 {checksum} F7',
  response: 'F0 41 {device} 00 00 7B 12 10 {slot} {message} 00 {data} {checksum} F7',
  messages: 2,
  length: [23, 23],
  checksum: { type: 'roland', from: 7 },
  name: { offset: 0, length: 8 },
};
const rolandWrite: SysexStorageRecipe = { checksum: rolandLike.checksum, write: 'F0 41 {device} 00 00 7B 12 10 {slot} 00 00 {data} {checksum} F7' };

/** 32 bytes: a 4-byte header, a 12-character name, then bytes that need the eighth bit. */
const korgItem = (name: string) => [0x50, 0x52, 0x4f, 0x47, ...[...name.padEnd(12, ' ')].map((c) => c.charCodeAt(0)), ...Array.from({ length: 16 }, (_, i) => (i * 37 + 0x80) & 0xff)];
const rolandItem = (name: string) => [...[...name.padEnd(8, ' ')].map((c) => c.charCodeAt(0)), ...Array.from({ length: 12 }, (_, i) => i * 9)];

const extension = (storage: ProfileStorage) => ({
  app: 'miditools',
  kind: 'device-extension',
  schemaVersion: 1,
  identity: { id: 'testdev', manufacturer: 'Test', model: 'Device' },
  storage,
});

describe('templates', () => {
  test('a request fills the channel nibble and splits the slot into 7-bit bytes, least significant first', () => {
    expect(formatBytes(fillStorageRequest(korgLike, { slot: 300, channel: 3 }))).toBe('F0 42 32 00 01 51 1C 2C 02 F7');
  });

  test('most significant first by default, offsets in decimal or hex, and a request checksum', () => {
    expect(formatBytes(fillStorageRequest({ request: 'F0 7D {bank+1} {slot:3} F7' }, { slot: 16384 + 128 + 5, bank: 2 }))).toBe('F0 7D 03 01 01 05 F7');
    expect(formatBytes(fillStorageRequest({ request: 'F0 7D {slot+0x10} {slot:2:msb} F7' }, { slot: 5 }))).toBe('F0 7D 15 00 05 F7');
  });

  test('values that do not fit, and placeholders without a value, are refused', () => {
    expect(() => fillStorageRequest({ request: 'F0 7D {slot} F7' }, { slot: 128 })).toThrow(/does not fit/);
    expect(() => fillStorageRequest(rolandLike, { slot: 1 })).toThrow(/deviceId/);
  });

  test('a Roland-style request carries its checksum', () => {
    expect(formatBytes(fillStorageRequest(rolandLike, { slot: 3, deviceId: 0x10 }))).toBe('F0 41 10 00 00 7B 11 10 03 00 00 00 00 00 14 59 F7');
  });

  test('the write message packs data and adds the checksum', () => {
    expect(formatBytes(fillStorageWrite(korgLike, { slot: 1, channel: 1 }))).toBe('F0 42 30 00 01 51 11 01 00 F7');
    const msg = fillStorageWrite(rolandWrite, { slot: 2, deviceId: 0x10 }, [0x40, 0x00, 0x7f]);
    // 10+02+00+00+40+00+7F = 0xD1; 0xD1 mod 128 = 0x51; 128 - 0x51 = 0x2F
    expect(formatBytes(msg)).toBe('F0 41 10 00 00 7B 12 10 02 00 00 40 00 7F 2F F7');
    expect(() => fillStorageWrite(rolandWrite, { slot: 2, deviceId: 0x10 }, [0x80])).toThrow(/7 bits/);
  });
});

describe('responses', () => {
  const dump = buildStorageDump(korgLike, { slot: 300, channel: 1 }, korgItem('Lead One'))[0];

  test('a dump matches its recipe, for its own slot only', () => {
    expect(matchStorageResponse(korgLike, dump)).toBe(true);
    expect(matchStorageResponse(korgLike, dump, { slot: 300, channel: 1 })).toBe(true);
    expect(matchStorageResponse(korgLike, dump, { slot: 301, channel: 1 })).toBe(false);
    expect(matchStorageResponse(korgLike, dump, { channel: 2 })).toBe(false);
    expect(matchStorageResponse(korgLike, parseBytes('F0 42 30 00 01 51 4D 2C 02 00 F7'))).toBe(false);
  });

  test('xx matches any byte; the shared pattern code still serves Identity Replies', () => {
    const r: SysexStorageRecipe = { response: 'F0 7D xx {data} F7' };
    expect(matchStorageResponse(r, parseBytes('F0 7D 55 01 02 F7'))).toBe(true);
    expect(matchStorageResponse(r, parseBytes('F0 7E 55 01 02 F7'))).toBe(false);
    expect(matchIdentity(parseBytes('F0 7E 10 06 02 41 01 02 F7'), 'F0 7E xx 06 02 41 .. F7')).toBe(true);
    expect(() => matchIdentity([0xf0], 'F0 zz F7')).toThrow(ProfileError);
  });

  test('length: the number of messages and the bytes of each', () => {
    expect(dump).toHaveLength(47);
    expect(checkStorageLength(korgLike, [dump])).toEqual([]);
    expect(checkStorageLength(korgLike, [dump.slice(1)])).toEqual(['message 1: expected 47 bytes, got 46']);
    expect(checkStorageLength(rolandLike, [dump])).toEqual(['expected 2 messages, got 1', 'message 1: expected 23 bytes, got 47']);
  });
});

describe('7-bit packing', () => {
  test('known vectors: top bits first, bit 0 for the first byte (or bit 6, reversed)', () => {
    expect(formatBytes(pack7bit([0x80, 0x01, 0xff]))).toBe('05 00 01 7F');
    expect(formatBytes(pack7bit([0x80, 0x01, 0xff], '7bit-msb-first-reversed'))).toBe('50 00 01 7F');
    expect(formatBytes(pack7bit([0x81, 2, 3, 4, 5, 6, 0x87, 0x88]))).toBe('41 01 02 03 04 05 06 07 01 08');
    expect(formatBytes(unpack7bit(parseBytes('41 01 02 03 04 05 06 07 01 08')))).toBe('81 02 03 04 05 06 87 88');
  });

  test('round trip for every length and both bit orders', () => {
    for (const packing of ['7bit-msb-first', '7bit-msb-first-reversed'] as const) {
      for (let n = 0; n < 30; n++) {
        const data = Array.from({ length: n }, (_, i) => (i * 73 + 11) & 0xff);
        const packed = pack7bit(data, packing);
        expect(packed.every((b) => b < 0x80)).toBe(true);
        expect(Array.from(unpack7bit(packed, packing))).toEqual(data);
      }
    }
  });
});

describe('checksums', () => {
  test('Roland: the GS reset message', () => {
    // F0 41 10 42 12 40 00 7F 00 41 F7: the checksum 41 covers address and data.
    expect(storageChecksum('roland', [0x40, 0x00, 0x7f, 0x00])).toBe(0x41);
    const gs: SysexStorageRecipe = { response: 'F0 41 10 42 12 {data} {checksum} F7', checksum: { type: 'roland', from: 5 } };
    expect(verifyStorageChecksum(gs, parseBytes('F0 41 10 42 12 40 00 7F 00 41 F7'))).toBe(true);
    expect(verifyStorageChecksum(gs, parseBytes('F0 41 10 42 12 40 00 7F 00 42 F7'))).toBe(false);
  });

  test('sum7 and xor7', () => {
    expect(storageChecksum('sum7', [0x7f, 0x02])).toBe(0x01);
    expect(storageChecksum('xor7', [0x0f, 0x3c])).toBe(0x33);
    expect(verifyStorageChecksum(korgLike, [0xf0, 0xf7])).toBe(true);
  });
});

describe('names and decoding', () => {
  test('the name is read from the unpacked data, trailing spaces dropped', () => {
    const dump = buildStorageDump(korgLike, { slot: 0, channel: 1 }, korgItem('Lead One'));
    const data = decodeStorageItem(korgLike, dump);
    expect(Array.from(data)).toEqual(korgItem('Lead One'));
    expect(decodeStorageName(korgLike, data)).toBe('Lead One');
  });

  test('stops at NUL, marks non-ASCII, null without a location or enough data', () => {
    const loc = { name: { offset: 1, length: 5 } };
    expect(decodeStorageName(loc, [0, 0x41, 0x7f, 0x42, 0, 0x43])).toBe('A?B');
    expect(decodeStorageName(loc, [0, 0x41])).toBeNull();
    expect(decodeStorageName({}, [0x41])).toBeNull();
  });

  test('a multi-message dump splits the data by length and reassembles it', () => {
    const item = rolandItem('Bass 303');
    const dump = buildStorageDump(rolandLike, { slot: 3, deviceId: 0x10 }, item);
    expect(dump.map((m) => m.length)).toEqual([23, 23]);
    expect(dump[1][9]).toBe(1);
    expect(dump.every((m) => verifyStorageChecksum(rolandLike, m))).toBe(true);
    expect(Array.from(decodeStorageItem(rolandLike, dump))).toEqual(item);
    expect(() => buildStorageDump(rolandLike, { slot: 3, deviceId: 0x10 }, item.slice(1))).toThrow(/hold 20/);
  });
});

describe('file storage recipes', () => {
  const ptn: FileStorageRecipe = { folder: 'ROLAND/BACKUP', file: 'PTN_{bank+1}_{slot+1:2}*.PRM' };
  const named: FileStorageRecipe = { folder: 'SYNTHS', file: 'SYNT{slot:3} {name}.XML' };

  test('paths are filled from slot, bank and name', () => {
    expect(storageFilePath({ ...ptn, file: 'PTN_{bank+1}_{slot+1:2}.PRM' }, { slot: 4, bank: 0 })).toBe('ROLAND/BACKUP/PTN_1_05.PRM');
    expect(storageFilePath(named, { slot: 7, name: 'Pad' })).toBe('SYNTHS/SYNT007 Pad.XML');
    expect(() => storageFilePath(ptn, { slot: 4, bank: 0 })).toThrow(/\*/);
  });

  test('a file on the card is matched to its slot, bank and name, case ignored', () => {
    expect(matchStorageFile(ptn, '/roland/backup/ptn_2_16 copy.prm')).toEqual({ bank: 1, slot: 15 });
    expect(matchStorageFile(ptn, 'ROLAND\\BACKUP\\PTN_1_03.PRM')).toEqual({ bank: 0, slot: 2 });
    expect(matchStorageFile(ptn, 'ROLAND/BACKUP/KIT_1_03.PRM')).toBeNull();
    expect(matchStorageFile(ptn, 'ROLAND/BACKUP/SUB/PTN_1_03.PRM')).toBeNull();
    expect(matchStorageFile(named, 'SYNTHS/SYNT012 Warm Pad.XML')).toEqual({ slot: 12, name: 'Warm Pad' });
  });
});

describe('schema and validation', () => {
  const sysexRoute = (recipe: SysexStorageRecipe) => ({ routes: [{ type: 'sysex' as const, items: ['program' as const], level: 'keep' as const, sysex_storage_recipes: { program: recipe } }] });
  const refused = (storage: unknown) => {
    try {
      validateExtension(extension(storage as ProfileStorage));
    } catch (err) {
      return (err as ProfileError).problems.map((p) => p.message).join('\n');
    }
    return '';
  };

  test('valid SysEx, receive-only and file storage recipes', () => {
    const storage: ProfileStorage = {
      routes: [
        { type: 'sysex', items: ['program', 'sound'], level: 'read', sysex_storage_recipes: { program: korgLike, sound: rolandLike } },
        { type: 'receive_only', items: ['sound'], level: 'keep', sysex_storage_recipes: { sound: { write: 'F0 43 {channel} 00 01 1B {data} {checksum} F7', checksum: { type: 'sum7', from: 6 } } } },
        { type: 'files', items: ['pattern'], level: 'keep', file_storage_recipes: { pattern: { folder: 'BACKUP', file: 'PTN{slot+1:2}.PRM', name: { offset: 16, length: 16 } } } },
      ],
    };
    expect(refused(storage)).toBe('');
  });

  test('schema problems: malformed templates, unknown keys, bad packing, bad item types', () => {
    expect(refused(sysexRoute({ ...korgLike, request: 'F0 42 {slt} F7' }))).toMatch(/request.*does not match/);
    expect(refused(sysexRoute({ ...korgLike, response: 'F0 42 .. F7' }))).toMatch(/response.*does not match/);
    expect(refused(sysexRoute({ ...korgLike, packing: 'nibbles' as never }))).toMatch(/packing: must be one of/);
    expect(refused(sysexRoute({ ...korgLike, recipe: 1 } as never))).toMatch(/unknown key recipe/);
    expect(refused(sysexRoute({ ...korgLike, length: 'many' as never }))).toMatch(/length: matches none/);
    expect(refused({ routes: [{ type: 'sysex', items: ['program'], level: 'keep', sysex_storage_recipes: { patch: korgLike } }] })).toMatch(/patch \(key\): must be one of/);
  });

  test('rules the schema cannot express', () => {
    expect(refused(sysexRoute({ request: korgLike.request }))).toMatch(/give request and response/);
    expect(refused(sysexRoute({ ...korgLike, response: 'F0 42 4C F7' }))).toMatch(/exactly one \{data\}/);
    expect(refused(sysexRoute({ ...korgLike, request: 'F0 42 9C F7' }))).toMatch(/not a data byte/);
    expect(refused(sysexRoute({ request: rolandLike.request, response: rolandLike.response }))).toMatch(/give checksum/);
    expect(refused(sysexRoute({ ...korgLike, checksum: { type: 'xor7', from: 2 } }))).toMatch(/response has no \{checksum\}/);
    expect(refused(sysexRoute({ ...rolandLike, length: [23] }))).toMatch(/length lists 1 messages/);
    expect(refused(sysexRoute({ ...rolandLike, ...rolandWrite }))).toMatch(/a write with \{data\} carries one message/);
    expect(refused(sysexRoute({ ...rolandLike, checksum: { type: 'roland', from: 30 } }))).toMatch(/checksum.from 30 is not before the request/);
    expect(refused({ routes: [{ type: 'files', items: ['pattern'], level: 'keep', sysex_storage_recipes: { pattern: korgLike } }] })).toMatch(/files route has file_storage_recipes/);
    expect(refused({ routes: [{ type: 'sysex', items: ['sound'], level: 'keep', sysex_storage_recipes: { program: korgLike } }] })).toMatch(/does not list in items/);
    expect(refused({ routes: [{ type: 'receive_only', items: ['sound'], level: 'keep', sysex_storage_recipes: { sound: korgLike } }] })).toMatch(/cannot be read/);
    expect(refused({ routes: [{ type: 'files', items: ['kit'], level: 'keep', file_storage_recipes: { kit: { folder: 'A', file: 'KIT{slt}.PRM' } } }] })).toMatch(/not \{slot\}/);
  });

  test('every profile in the repository still validates', () => {
    const root = join(__dirname, '../../../profiles/extensions');
    const files = readdirSync(root, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? readdirSync(join(root, d.name)).filter((f) => f.endsWith('.mtdevice')).map((f) => join(root, d.name, f)) : []));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(() => validateExtension(JSON.parse(readFileSync(f, 'utf8')))).not.toThrow();
  });
});

describe('reading from the simulated device', () => {
  const device = (storage: Partial<Parameters<typeof createSysexDevice>[0]> = {}) => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, deviceId: 0x10, channel: 1, replyDelay: 5, gapMs: 3, ...storage });
    return { clock, dev, ports: { input: dev.input, output: dev.output } };
  };

  /** Runs virtual time until the promise settles. */
  async function settle<T>(clock: VirtualClock, p: Promise<T>): Promise<T> {
    let done = false;
    p.then(
      () => (done = true),
      () => (done = true),
    );
    for (let i = 0; i < 1000 && !done; i++) {
      clock.advance(10);
      await Promise.resolve();
    }
    return p;
  }

  test('one-message items, paced by pace_ms', async () => {
    const { clock, dev, ports } = device({ storage: [{ type: 'program', recipe: korgLike, items: [{ slot: 0, data: korgItem('Lead One') }, { slot: 300, data: korgItem('Brass') }] }] });
    const a = await settle(clock, readStorageItem(ports, korgLike, 0, { channel: 1, clock }));
    expect(a.name).toBe('Lead One');
    expect(a.problems).toEqual([]);
    expect(Array.from(a.data)).toEqual(korgItem('Lead One'));
    const b = await settle(clock, readStorageItem(ports, korgLike, 300, { channel: 1, clock }));
    expect(b.name).toBe('Brass');
    expect(dev.requests[1].t - dev.requests[0].t).toBeGreaterThanOrEqual(50);
  });

  test('a multi-message item is reassembled', async () => {
    const { clock, ports } = device({ storage: [{ type: 'pattern', recipe: rolandLike, items: [{ slot: 3, data: rolandItem('Bass 303') }] }] });
    const r = await settle(clock, readStorageItem(ports, rolandLike, 3, { deviceId: 0x10, clock }));
    expect(r.messages).toHaveLength(2);
    expect(r.messages[1].timeStamp - r.messages[0].timeStamp).toBe(3);
    expect(r.name).toBe('Bass 303');
    expect(r.problems).toEqual([]);
    expect(Array.from(r.data)).toEqual(rolandItem('Bass 303'));
  });

  test('an empty slot times out, with what did arrive', async () => {
    const { clock, ports } = device({ storage: [{ type: 'program', recipe: korgLike, items: [{ slot: 0, data: korgItem('Lead One') }] }] });
    const err = await settle(clock, readStorageItem(ports, korgLike, 5, { channel: 1, clock, timeoutMs: 500 })).catch((e) => e);
    expect(err).toBeInstanceOf(SysexTimeoutError);
    expect(err.received).toEqual([]);
  });

  test('a wrong checksum is reported, the data still returned', async () => {
    const good = buildStorageDump(rolandLike, { slot: 3, deviceId: 0x10 }, rolandItem('Bass 303'));
    const bad = Uint8Array.from(good[1]);
    bad[bad.length - 2] ^= 1;
    const { clock, ports } = device({ rules: [{ match: fillStorageRequest(rolandLike, { slot: 3, deviceId: 0x10 }), reply: [good[0], bad] }] });
    const r = await settle(clock, readStorageItem(ports, rolandLike, 3, { deviceId: 0x10, clock }));
    expect(r.problems).toEqual(['message 2: wrong checksum']);
    expect(r.name).toBe('Bass 303');
  });

  test('other SysEx on the input is not taken for the answer', async () => {
    const { clock, ports } = device();
    const p = exchangeSysex(ports, [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7], { clock, accept: (d) => d[4] === 0x02 });
    const reply = await settle(clock, p);
    expect(formatBytes(reply[0].data).startsWith('F0 7E 10 06 02')).toBe(true);
  });
});
