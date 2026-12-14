/**
 * The built-in demo device: a made-up synth (manufacturer id 7D, for non-commercial use) with 64 programs in two
 * banks, simulated in the page, so the Librarian can be tried, and tested end to end, without hardware.
 */
import type { DeviceProfile } from '@miditools/core';

/** SysEx device id the demo synth answers to. */
export const DEMO_DEVICE_ID = 0x10;

export const DEMO_PROFILE: DeviceProfile = {
  app: 'miditools',
  kind: 'device-profile',
  schemaVersion: 1,
  id: 'demo',
  manufacturer: 'Miditools',
  model: 'Demo synth',
  identity: {
    id: 'demo',
    manufacturer: 'Miditools',
    model: 'Demo synth',
    sysex_manufacturer_id: [0x7d],
    identity_reply: 'F0 7E xx 06 02 7D 01 00 01 00 xx xx xx xx F7',
  },
  controls: [],
  triggers: [],
  voices: {},
  storage: {
    item_types: [{ type: 'program', banks: ['A', 'B'], slots: 32, slot_naming: 'A01–B32' }],
    checklist: ['Nothing to set up: the demo synth lives in this page.'],
    routes: [
      {
        type: 'sysex',
        items: ['program'],
        level: 'keep',
        sysex_storage_recipes: {
          program: {
            request: 'F0 7D {device} 11 {bank} {slot} F7',
            response: 'F0 7D {device} 12 {bank} {slot} {data} {checksum} F7',
            // 21 data bytes pack into 24: 6 bytes before the data, checksum and F7 after.
            length: 32,
            packing: '7bit-msb-first',
            checksum: { type: 'roland', from: 4 },
            pace_ms: 10,
            write: 'F0 7D {device} 13 {bank} {slot} {data} {checksum} F7',
            name: { offset: 0, length: 12 },
          },
        },
      },
    ],
  },
  sources: [{ about: ['storage'], source: 'Made up for the demo; no real device.', status: 'untested' }],
  notes: [],
  base: { midi_guide: null, overrides: [] },
  layers: { midi_guide: false, extension: true, overrides: 0 },
  attribution: [],
};

const WORDS_A = ['Warm', 'Glass', 'Dark', 'Soft', 'Bright', 'Hollow', 'Wide', 'Dusty'];
const WORDS_B = ['Pad', 'Bell', 'Bass', 'Lead', 'Keys', 'Pluck', 'Choir', 'Brass'];

/** A demo program: a 12-character name, then 9 sound bytes (some above 7F, so packing matters). */
export function demoProgram(name: string, seed: number): Uint8Array {
  const out = new Uint8Array(21);
  const n = name.slice(0, 12).padEnd(12, ' ');
  for (let i = 0; i < 12; i++) out[i] = n.charCodeAt(i) & 0x7f;
  for (let i = 0; i < 9; i++) out[12 + i] = (seed * 37 + i * 53) & 0xff;
  return out;
}

/** The 64 programs the demo synth starts with. */
export function demoPrograms(): Record<string, { slot: number; bank: number; data: Uint8Array }[]> {
  const list: { slot: number; bank: number; data: Uint8Array }[] = [];
  for (let bank = 0; bank < 2; bank++) {
    for (let slot = 0; slot < 32; slot++) {
      const k = bank * 32 + slot;
      list.push({ bank, slot, data: demoProgram(`${WORDS_A[k % 8]} ${WORDS_B[Math.floor(k / 8)]}`, k) });
    }
  }
  return { program: list };
}

/**
 * The built-in receive-only demo device: a made-up FM synth with MIDI in only, that takes DX7 voice SysEx as the volca
 * fm does (one voice through its recipe, or a 32-voice bank). It records what it receives, so the page and its tests
 * can see exactly what was sent.
 */
export const DEMO_FM_PROFILE: DeviceProfile = {
  app: 'miditools',
  kind: 'device-profile',
  schemaVersion: 1,
  id: 'demo-fm',
  manufacturer: 'Miditools',
  model: 'Demo FM',
  identity: { id: 'demo-fm', manufacturer: 'Miditools', model: 'Demo FM' },
  controls: [],
  triggers: [],
  voices: {},
  storage: {
    routes: [
      {
        type: 'receive_only',
        items: ['sound'],
        level: 'keep',
        sysex_storage_recipes: {
          sound: { write: 'F0 43 {channel} 00 01 1B {data} 7F F7', length: 163, packing: 'none', pace_ms: 200 },
        },
        notes: ['Takes DX7 voices one at a time and 32-voice banks. It has no MIDI out, so the library lives on the computer.'],
      },
    ],
  },
  sources: [{ about: ['storage'], source: 'Made up for the demo; no real device.', status: 'untested' }],
  notes: [],
  base: { midi_guide: null, overrides: [] },
  layers: { midi_guide: false, extension: true, overrides: 0 },
  attribution: [],
};
