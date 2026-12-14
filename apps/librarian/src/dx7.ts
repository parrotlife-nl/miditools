/**
 * The DX7 voice formats a receive-only DX7-compatible device takes (Librarian proposal §6, user goal 3): a single voice
 * (155 bytes, one byte per parameter) and a 32-voice bank (32 voices of 128 bytes, several parameters packed into one
 * byte). A file is checked before anything is sent.
 *
 * Facts from Edisyn (github.com/eclab/edisyn, Apache-2.0) at commit d17e89930ece5049c7873e71e7874298bb4db411, file
 * edisyn/synth/yamahadx7/YamahaDX7.java: recognize() and recognizeBulk() (a voice is 163 bytes F0 43 0n 00 01 1B, a
 * bank 4104 bytes F0 43 0n 09 20 00; recognizeBulk() leaves byte 4 unchecked, as some files carry byte count 10 00 by
 * mistake); emit() (the voice's 155 bytes from byte 6, its checksum at byte 161, F7); emitBank() (the bank's 4096
 * data bytes from byte 6, its checksum at byte 4102, F7); produceChecksum() (the checksum is
 * (128 − (sum of the data bytes mod 128)) mod 128, so data plus checksum sum to 0 mod 128, as the TX816 manual it
 * quotes says); emitBankPatch() and parseFromBank() (the 128-byte packed layout below: per operator 17 bytes, the name
 * in bytes 118–127). Only these facts are used; no code was copied.
 */
import type { SysexStorageRecipe } from '@miditools/core';

export const VOICE_BYTES = 155;
export const PACKED_VOICE_BYTES = 128;
export const BANK_VOICES = 32;
export const BANK_DATA_BYTES = BANK_VOICES * PACKED_VOICE_BYTES;
/** F0 43 0n 09 20 00, 4096 data bytes, checksum, F7. */
export const BANK_MESSAGE_BYTES = 6 + BANK_DATA_BYTES + 2;
/** F0 43 0n 00 01 1B, 155 data bytes, checksum, F7. */
export const VOICE_MESSAGE_BYTES = 6 + VOICE_BYTES + 2;
const NAME_AT = 145;
const NAME_BYTES = 10;

/** A file that is not a DX7 voice or bank the device can take; the message says why, for the musician. */
export class Dx7Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Dx7Error';
  }
}

/** The DX7 checksum of data bytes: the 7-bit value that makes data plus checksum sum to 0 mod 128. */
export function dx7Checksum(data: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum = (sum + data[i]!) & 0x7f;
  return (128 - sum) & 0x7f;
}

/**
 * Where each packed byte's parameters sit in the 155-byte voice: [voice index, mask, shift]. Per operator (six, 21
 * voice bytes and 17 packed bytes each): bytes 0–10 as they are; 11 = left curve | right curve << 2; 12 = rate
 * scaling | detune << 3; 13 = amp mod sensitivity | key velocity << 2; 14 output level; 15 = osc mode | coarse << 1;
 * 16 fine. Then 102–109 the pitch EG, 110 algorithm, 111 = feedback | osc key sync << 3, 112–115 LFO speed, delay,
 * pitch and amp mod depth, 116 = LFO sync | wave << 1 | pitch mod sensitivity << 4, 117 transpose, 118–127 the name.
 */
const LAYOUT: [number, number, number][][] = (() => {
  const out: [number, number, number][][] = [];
  for (let op = 0; op < 6; op++) {
    const u = op * 21;
    for (let i = 0; i < 11; i++) out.push([[u + i, 0x7f, 0]]);
    out.push([[u + 11, 3, 0], [u + 12, 3, 2]]);
    out.push([[u + 13, 7, 0], [u + 20, 15, 3]]);
    out.push([[u + 14, 3, 0], [u + 15, 7, 2]]);
    out.push([[u + 16, 0x7f, 0]]);
    out.push([[u + 17, 1, 0], [u + 18, 31, 1]]);
    out.push([[u + 19, 0x7f, 0]]);
  }
  for (let i = 0; i < 8; i++) out.push([[126 + i, 0x7f, 0]]);
  out.push([[134, 31, 0]]);
  out.push([[135, 7, 0], [136, 1, 3]]);
  for (let i = 0; i < 4; i++) out.push([[137 + i, 0x7f, 0]]);
  out.push([[141, 1, 0], [142, 7, 1], [143, 7, 4]]);
  out.push([[144, 63, 0]]);
  for (let i = 0; i < NAME_BYTES; i++) out.push([[NAME_AT + i, 0x7f, 0]]);
  return out;
})();

/** A 128-byte packed bank voice as the 155-byte single voice. */
export function unpackVoice(packed: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(VOICE_BYTES);
  LAYOUT.forEach((fields, p) => {
    for (const [u, mask, shift] of fields) out[u] = (packed[p]! >> shift) & mask;
  });
  return out;
}

/** A 155-byte single voice as the 128-byte packed bank voice. */
export function packVoice(voice: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(PACKED_VOICE_BYTES);
  LAYOUT.forEach((fields, p) => {
    out[p] = fields.reduce((b, [u, mask, shift]) => b | ((voice[u]! & mask) << shift), 0);
  });
  return out;
}

/** The voice name: 10 ASCII bytes at the end of the voice, trailing spaces dropped. */
export function voiceName(voice: ArrayLike<number>): string {
  return String.fromCharCode(...Array.from({ length: NAME_BYTES }, (_, i) => voice[NAME_AT + i]! & 0x7f)).replace(/[\s\0]+$/, '');
}

/** The 32-voice bank message of `voices` (155 bytes each), for MIDI channel 1–16. */
export function buildBank(voices: readonly ArrayLike<number>[], channel = 1): Uint8Array {
  if (voices.length !== BANK_VOICES) throw new Dx7Error(`A DX7 bank holds ${BANK_VOICES} voices, not ${voices.length}.`);
  const out = new Uint8Array(BANK_MESSAGE_BYTES);
  out.set([0xf0, 0x43, (channel - 1) & 0x0f, 0x09, 0x20, 0x00]);
  voices.forEach((v, i) => out.set(packVoice(v), 6 + i * PACKED_VOICE_BYTES));
  out[BANK_MESSAGE_BYTES - 2] = dx7Checksum(out.subarray(6, 6 + BANK_DATA_BYTES));
  out[BANK_MESSAGE_BYTES - 1] = 0xf7;
  return out;
}

export type Dx7File =
  /** `message` is the bank as read; `voices` its 32 voices, unpacked. */
  | { kind: 'bank'; message: Uint8Array; voices: Uint8Array[]; names: string[] }
  | { kind: 'voice'; voice: Uint8Array; name: string };

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');

function checkFrame(b: Uint8Array, what: string): void {
  if (b[b.length - 1] !== 0xf7) throw new Dx7Error(`This ${what} does not end with F7, so it is cut short or damaged.`);
  for (let i = 1; i < b.length - 1; i++) {
    if (b[i]! > 0x7f) throw new Dx7Error(`This ${what} has a byte above 7F at position ${i + 1} (${hex(b[i]!)}), so it is damaged.`);
  }
}

/**
 * Reads a .syx file as one DX7 bank or one DX7 single voice, checking length, header, data bytes and checksum. A
 * single voice may carry the DX7 checksum or 7F at the checksum place (a voice saved for the volca fm, which reads that
 * byte as the operators switched on). Throws Dx7Error saying why for anything else.
 */
export function readDx7File(bytes: Uint8Array): Dx7File {
  if (bytes.length < 6 || bytes[0] !== 0xf0) throw new Dx7Error('This file is not SysEx: it does not start with F0.');
  if (bytes[1] !== 0x43) throw new Dx7Error(`This file is not Yamaha DX7 SysEx: its maker byte is ${hex(bytes[1]!)}, not 43.`);
  if ((bytes[2]! & 0xf0) !== 0) throw new Dx7Error(`This file is not a DX7 voice dump: byte 3 is ${hex(bytes[2]!)}, not 00–0F.`);
  if (bytes[3] === 0x09) {
    // Byte count 20 00; some bank files carry 10 00 by mistake, which Edisyn's recognizeBulk() also accepts (it does
    // not check byte 4), so those load too.
    if ((bytes[4] !== 0x20 && bytes[4] !== 0x10) || bytes[5] !== 0x00) throw new Dx7Error(`This DX7 bank’s byte count is ${hex(bytes[4]!)} ${hex(bytes[5]!)}, not 20 00 (4096 bytes).`);
    if (bytes.length !== BANK_MESSAGE_BYTES) throw new Dx7Error(`A DX7 bank of 32 voices is ${BANK_MESSAGE_BYTES} bytes; this file has ${bytes.length}.`);
    checkFrame(bytes, 'bank');
    const data = bytes.subarray(6, 6 + BANK_DATA_BYTES);
    if (bytes[BANK_MESSAGE_BYTES - 2] !== dx7Checksum(data)) throw new Dx7Error('This DX7 bank has a wrong checksum, so it is damaged.');
    const voices = Array.from({ length: BANK_VOICES }, (_, i) => unpackVoice(data.subarray(i * PACKED_VOICE_BYTES, (i + 1) * PACKED_VOICE_BYTES)));
    return { kind: 'bank', message: Uint8Array.from(bytes), voices, names: voices.map(voiceName) };
  }
  if (bytes[3] === 0x00) {
    if (bytes[4] !== 0x01 || bytes[5] !== 0x1b) throw new Dx7Error(`This DX7 voice’s byte count is ${hex(bytes[4]!)} ${hex(bytes[5]!)}, not 01 1B (155 bytes).`);
    if (bytes.length !== VOICE_MESSAGE_BYTES) throw new Dx7Error(`A DX7 single voice is ${VOICE_MESSAGE_BYTES} bytes; this file has ${bytes.length}.`);
    checkFrame(bytes, 'voice');
    const voice = bytes.slice(6, 6 + VOICE_BYTES);
    const sum = bytes[VOICE_MESSAGE_BYTES - 2];
    if (sum !== dx7Checksum(voice) && sum !== 0x7f) throw new Dx7Error('This DX7 voice has a wrong checksum, so it is damaged.');
    return { kind: 'voice', voice, name: voiceName(voice) };
  }
  throw new Dx7Error(`This Yamaha file is not a DX7 voice or 32-voice bank: its format byte is ${hex(bytes[3]!)}, not 00 or 09.`);
}

/**
 * Whether a receive-only recipe is the DX7 single voice: a write starting F0 43 {channel} 00 01 1B {data}, 163 bytes.
 * Such a device takes DX7 banks too (the volca fm's profile notes say so); the bank is not a recipe of its own.
 */
export function isDx7VoiceRecipe(recipe: SysexStorageRecipe): boolean {
  const t = (recipe.write ?? '').trim().toUpperCase().split(/\s+/);
  return t.slice(0, 7).join(' ') === 'F0 43 {CHANNEL} 00 01 1B {DATA}' && recipe.length === VOICE_MESSAGE_BYTES;
}
