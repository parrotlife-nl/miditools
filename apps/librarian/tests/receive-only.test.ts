/**
 * Sending to a receive-only device: a DX7 32-voice bank and a single voice, checked before anything is sent and sent
 * paced, recorded by core's receiver in virtual time. The bank and voice are built here by hand; their checksums are
 * worked out by hand in the comments (DX7 rule: data plus checksum sum to 0 mod 128).
 */
import { describe, expect, test } from 'vitest';
import { createReceiver, VirtualClock } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { packVoice, readDx7File, unpackVoice } from '../src/dx7';
import { drive } from './helpers';
import { checkSyx, keptLoadable, libraryItems, loadableFromItems, messagesFor, receiveOnlyTypes, sendMessages } from '../src/receive-only';
import { makeBackup, readMtlib, writeMtlib } from '../src/mtlib';

/** A stripped-down receive-only DX7 device, as the volca fm's recipe describes one (not the live profile). */
const PROFILE: Pick<DeviceProfile, 'storage'> = {
  storage: {
    routes: [
      {
        type: 'receive_only',
        items: ['sound'],
        level: 'keep',
        sysex_storage_recipes: { sound: { write: 'F0 43 {channel} 00 01 1B {data} 7F F7', length: 163, packing: 'none', pace_ms: 200 } },
      },
    ],
  },
};
const TYPE = receiveOnlyTypes(PROFILE)[0]!;

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const INIT = ascii('INIT VOICE');
const EPIANO = ascii('E.PIANO 1 ');

/**
 * 32 packed voices, all zero but their names: "INIT VOICE", except voice 3 (index 2) "E.PIANO 1 " with a few packed
 * parameters: op 1 byte 11 = 0E (left curve 2, right curve 3), byte 12 = 3B (rate scaling 3, detune 7), byte 15 = 03
 * (osc mode 1, coarse 1); byte 110 = 04 (algorithm 4), 111 = 0D (feedback 5, key sync 1), 116 = 35 (LFO sync 1, wave 2,
 * pitch mod sensitivity 3), 117 = 18 (transpose 24).
 * Checksum: "INIT VOICE" sums to 714, ×31 = 22134; "E.PIANO 1 " 603; the parameters 14+59+3+4+13+53+24 = 170.
 * 22134 + 603 + 170 = 22907; 22907 mod 128 = 123; 128 − 123 = 5.
 */
function bank(): Uint8Array {
  const b = new Uint8Array(4104);
  b.set([0xf0, 0x43, 0x00, 0x09, 0x20, 0x00]);
  for (let v = 0; v < 32; v++) b.set(v === 2 ? EPIANO : INIT, 6 + v * 128 + 118);
  const at = 6 + 2 * 128;
  b[at + 11] = 0x0e;
  b[at + 12] = 0x3b;
  b[at + 15] = 0x03;
  b[at + 110] = 0x04;
  b[at + 111] = 0x0d;
  b[at + 116] = 0x35;
  b[at + 117] = 0x18;
  b[4102] = 0x05;
  b[4103] = 0xf7;
  return b;
}

/** One voice of 155 bytes: zero but algorithm (byte 134) 31 and the name "INIT VOICE". Checksum: 714 + 31 = 745; mod 128 = 105; 128 − 105 = 23 = 17. */
function voiceFile(sum = 0x17): Uint8Array {
  const v = new Uint8Array(163);
  v.set([0xf0, 0x43, 0x00, 0x00, 0x01, 0x1b]);
  v[6 + 134] = 31;
  v.set(INIT, 6 + 145);
  v[161] = sum;
  v[162] = 0xf7;
  return v;
}

describe('DX7 files', () => {
  test('a bank: 32 names, and the packed parameters unpacked where the single voice keeps them', () => {
    const f = readDx7File(bank());
    if (f.kind !== 'bank') throw new Error('not a bank');
    expect(f.names).toEqual([...Array(2).fill('INIT VOICE'), 'E.PIANO 1', ...Array(29).fill('INIT VOICE')]);
    const v = f.voices[2]!;
    const set = Object.fromEntries([...v.entries()].filter(([i, b]) => b && i < 145));
    // Op 1: left curve 11, right curve 12, rate scaling 13, osc mode 17, coarse 18, detune 20; then algorithm 134,
    // feedback 135, key sync 136, LFO sync 141, wave 142, pitch mod sensitivity 143, transpose 144.
    expect(set).toEqual({ 11: 2, 12: 3, 13: 3, 17: 1, 18: 1, 20: 7, 134: 4, 135: 5, 136: 1, 141: 1, 142: 2, 143: 3, 144: 24 });
    expect(Array.from(packVoice(v))).toEqual(Array.from(bank().subarray(6 + 256, 6 + 384)));
    expect(Array.from(unpackVoice(packVoice(v)))).toEqual(Array.from(v));
  });

  test('refused before sending: wrong length, header or checksum, a byte above 7F, a missing F7', () => {
    const cases: [string, (b: Uint8Array) => Uint8Array, string][] = [
      ['short', (b) => b.slice(0, 4103), 'A DX7 bank of 32 voices is 4104 bytes; this file has 4103.'],
      ['byte count', (b) => ((b[4] = 0x11), b), 'This DX7 bank’s byte count is 11 00, not 20 00 (4096 bytes).'],
      ['maker', (b) => ((b[1] = 0x42), b), 'This file is not Yamaha DX7 SysEx: its maker byte is 42, not 43.'],
      ['format', (b) => ((b[3] = 0x02), b), 'This Yamaha file is not a DX7 voice or 32-voice bank: its format byte is 02, not 00 or 09.'],
      ['checksum', (b) => ((b[4102] = 0x06), b), 'This DX7 bank has a wrong checksum, so it is damaged.'],
      ['data', (b) => ((b[100] = 0x80), b), 'This bank has a byte above 7F at position 101 (80), so it is damaged.'],
      ['end', (b) => ((b[4103] = 0x00), b), 'This bank does not end with F7, so it is cut short or damaged.'],
    ];
    for (const [what, spoil, message] of cases) {
      expect(() => checkSyx(TYPE, spoil(bank())), what).toThrow(message);
    }
    expect(() => checkSyx(TYPE, voiceFile(0x18))).toThrow('This DX7 voice has a wrong checksum, so it is damaged.');
    expect(() => checkSyx(TYPE, new Uint8Array())).toThrow('This file is empty.');
  });

  test('a bank with byte count 10 00, a known mistake in some files, is taken as Edisyn takes it', () => {
    const b = bank();
    b[4] = 0x10;
    const l = checkSyx(TYPE, b);
    expect([l.kind, l.items.length, l.items[2]!.name]).toEqual(['bank', 32, 'E.PIANO 1']);
  });

  test('a 10 00 bank goes out with 20 00, as Edisyn sends banks; the file it came from keeps 10 00', () => {
    const b = bank();
    b[4] = 0x10;
    const l = checkSyx(TYPE, b);
    const [sent] = messagesFor(TYPE, l, 1);
    expect([sent![4], sent![5]]).toEqual([0x20, 0x00]);
    // Every other byte is the file's (channel 1 = 00 in byte 3, as the file has it).
    expect([...sent!.slice(6)]).toEqual([...b.slice(6)]);
    expect([...sent!.slice(0, 4)]).toEqual([...b.slice(0, 4)]);
    expect(b[4]).toBe(0x10);
  });

  test('a single voice is taken with its DX7 checksum or with 7F there (saved for the volca fm)', () => {
    expect(checkSyx(TYPE, voiceFile()).items.map((i) => i.name)).toEqual(['INIT VOICE']);
    expect(checkSyx(TYPE, voiceFile(0x7f)).kind).toBe('single');
  });
});

describe('sending to a receive-only device', () => {
  test('the receiver gets exactly the bank, then the voice through the recipe, 200 ms or more apart', async () => {
    const clock = new VirtualClock();
    const rx = createReceiver({ clock, sysex: true });
    const b = checkSyx(TYPE, bank());
    const v = checkSyx(TYPE, voiceFile());
    const messages = [...messagesFor(TYPE, b, 1), ...messagesFor(TYPE, v, 1)];
    const job = sendMessages(rx.output, messages, { paceMs: TYPE.recipe.pace_ms, clock });
    expect(await drive(clock, job)).toEqual({ sent: 2, total: 2, end: 'finished' });
    expect(rx.received).toHaveLength(2);
    expect(rx.received[0]!.data).toEqual(Array.from(bank()));
    // The voice as the recipe writes it: the file's bytes with 7F where the DX7 checksum was.
    const expected = Array.from(voiceFile());
    expected[161] = 0x7f;
    expect(rx.received[1]!.data).toEqual(expected);
    expect(rx.received[1]!.t - rx.received[0]!.t).toBeGreaterThanOrEqual(200);
  });

  test('on MIDI channel 3, byte 3 of the bank and of the voice is 02; the bank keeps its checksum', () => {
    const [m] = messagesFor(TYPE, checkSyx(TYPE, bank()), 3);
    expect([m![2], m![4102]]).toEqual([0x02, 0x05]);
    expect(messagesFor(TYPE, checkSyx(TYPE, voiceFile()), 3)[0]![2]).toBe(0x02);
  });

  test('Stop before the second message: one sent', async () => {
    const clock = new VirtualClock();
    const rx = createReceiver({ clock, sysex: true });
    const stop = new AbortController();
    const msgs = messagesFor(TYPE, checkSyx(TYPE, voiceFile()), 1);
    const job = sendMessages(rx.output, [...msgs, ...msgs], { paceMs: 200, clock, signal: stop.signal, onProgress: (n) => n === 1 && stop.abort() });
    expect(await drive(clock, job)).toEqual({ sent: 1, total: 2, end: 'stopped' });
    expect(rx.received).toHaveLength(1);
  });

  test('kept in the library as 32 sounds, and sent again from there as the same bank', () => {
    const l = checkSyx(TYPE, bank());
    const items = libraryItems(TYPE, l);
    expect(items.map((i) => i.slot)).toEqual(Array.from({ length: 32 }, (_, i) => i));
    expect(items[2]!.name).toBe('E.PIANO 1');
    // Each kept as the single-voice message the recipe sends: 163 bytes, 7F before F7.
    expect([items[2]!.raw.length, items[2]!.raw[161], items[2]!.raw[162]]).toEqual([163, 0x7f, 0xf7]);
    const again = loadableFromItems(TYPE, items.map((i) => ({ slot: i.slot, name: i.name, data: i.data })));
    expect(Array.from(messagesFor(TYPE, again, 1)[0]!)).toEqual(Array.from(bank()));
  });
  test('sent again from the library: the kept original byte for byte, stray bits in unused fields included', async () => {
    // Voice 1's packed byte 11 holds the two curves in bits 0–3; here bits 4–6 are set too (70), which no parameter
    // uses. Checksum: 22907 + 112 = 23019; mod 128 = 107; 128 − 107 = 21 = 15.
    const stray = bank();
    stray[6 + 11] = 0x70;
    stray[4102] = 0x15;
    const l = checkSyx(TYPE, stray, 'stray.syx');
    const b = await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { profile: 'fm', manufacturer: 'Acme', model: 'FM' }, route: 'receive_only', done: libraryItems(TYPE, l), failed: [], originals: [l.original!] });
    const kept = await readMtlib(new Uint8Array(await (await writeMtlib(b)).arrayBuffer()));
    expect(Array.from(messagesFor(TYPE, await keptLoadable(TYPE, kept), 1)[0]!)).toEqual(Array.from(stray));
    // Rebuilt from the items alone, the unused bits are gone: why the original is kept.
    const { originals: _, ...withoutOriginals } = kept.manifest;
    const rebuilt = messagesFor(TYPE, await keptLoadable(TYPE, { ...kept, manifest: withoutOriginals }), 1)[0]!;
    expect([rebuilt[6 + 11], rebuilt[4102]]).toEqual([0x00, 0x05]);
  });
});
