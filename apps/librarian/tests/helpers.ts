/**
 * A stripped-down, made-up test device (manufacturer id 7D, for non-commercial use), and a driver that runs an async
 * job in virtual time. Every byte expected in the tests is worked out by hand from the recipe here.
 */
import type { DeviceProfile, SysexStorageRecipe, VirtualClock } from '@miditools/core';

/**
 * Request F0 7D dev 11 slot F7. A program is 14 bytes (an 8-byte name, then 6 sound bytes), packed 7bit-msb-first
 * into 16; the dump is F0 7D dev 12 slot <16> checksum F7 = 23 bytes, Roland checksum from byte 4 (the slot).
 */
export const RECIPE: SysexStorageRecipe = {
  request: 'F0 7D {device} 11 {slot} F7',
  response: 'F0 7D {device} 12 {slot} {data} {checksum} F7',
  length: 23,
  packing: '7bit-msb-first',
  checksum: { type: 'roland', from: 4 },
  name: { offset: 0, length: 8 },
  write: 'F0 7D {device} 13 {slot} {data} {checksum} F7',
};

export function testProfile(slots = 64, recipe: SysexStorageRecipe = RECIPE): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'testbox',
    manufacturer: 'Acme',
    model: 'Testbox',
    identity: { id: 'testbox', manufacturer: 'Acme', model: 'Testbox', sysex_manufacturer_id: [0x7d], identity_reply: 'F0 7E xx 06 02 7D 02 00 03 00 xx xx xx xx F7' },
    controls: [],
    triggers: [],
    voices: {},
    storage: {
      item_types: [{ type: 'program', slots }],
      routes: [{ type: 'sysex', items: ['program'], level: 'keep', sysex_storage_recipes: { program: recipe } }],
    },
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
  };
}

/** Slot 2's program: "BASS 01 " then 80 00 7F FF 10 20. */
export const SLOT2_DATA = [0x42, 0x41, 0x53, 0x53, 0x20, 0x30, 0x31, 0x20, 0x80, 0x00, 0x7f, 0xff, 0x10, 0x20];

/**
 * Slot 2's dump, device id 10, by hand. Packed: group 1 (42 41 53 53 20 30 31) has no high bits: 00 then the seven;
 * group 2 (20 80 00 7F FF 10 20) has them at positions 1 and 4: 12 then 20 00 00 7F 7F 10 20. Checksum over
 * 02 + group 1 (0+66+65+83+83+32+48+49 = 426) + group 2 (18+32+0+0+127+127+16+32 = 352) = 780; 780 mod 128 = 12;
 * 128 - 12 = 116 = 74.
 */
export const SLOT2_DUMP = [
  0xf0, 0x7d, 0x10, 0x12, 0x02, 0x00, 0x42, 0x41, 0x53, 0x53, 0x20, 0x30, 0x31, 0x12, 0x20, 0x00, 0x00, 0x7f, 0x7f, 0x10, 0x20, 0x74, 0xf7,
];

/** Program in 0-based slot n: "PROG " + the 1-based number in three digits, then six bytes from n. Slot 2 is SLOT2_DATA. */
export function program(n: number): number[] {
  if (n === 2) return SLOT2_DATA;
  const name = `PROG${String(n + 1).padStart(3, '0')} `;
  return [...Array.from(name, (c) => c.charCodeAt(0)), n, 0x80 | n, 1, 2, 3, 4];
}

export const programs = (count: number) => Array.from({ length: count }, (_, slot) => ({ slot, data: program(slot) }));

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Runs `job` to its end, moving virtual time on in `stepMs` steps; fails past `maxMs` of virtual time. */
export async function drive<T>(clock: VirtualClock, job: Promise<T>, stepMs = 1, maxMs = 1_000_000): Promise<T> {
  let settled = false;
  job.then(
    () => (settled = true),
    () => (settled = true),
  );
  const end = clock.now() + maxMs;
  while (!settled) {
    await flush();
    if (settled) break;
    if (clock.now() >= end) throw new Error(`still running after ${maxMs} ms of virtual time`);
    clock.advance(stepMs);
  }
  return job;
}
