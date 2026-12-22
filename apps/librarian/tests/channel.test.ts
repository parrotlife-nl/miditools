// @vitest-environment jsdom
/**
 * A device whose SysEx carries its MIDI channel (as the minilogue xd's header byte 3g does): the device screen asks for
 * the channel, backs up and restores on it, and names it when the device stays silent. Runs the screens themselves,
 * in virtual time, on core's simulated device set to channel 3. Bytes are worked out by hand from the recipe here.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { fillStorageWrite, simulatedDeviceFor, VirtualClock, type MidiOutputPort, type SysexStorageRecipe } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { forgetChannels } from '../src/channel';
import type { Ctx, Device } from '../src/common';
import { DeviceView } from '../src/device-view';
import { listBackups } from '../src/library';
import { RestoreView } from '../src/restore-view';
import { programs, testProfile } from './helpers';

/** helpers' recipe with the channel in byte 3, KORG style: channel 1 is 30, channel 3 is 32. */
const CHANNEL_RECIPE: SysexStorageRecipe = {
  request: 'F0 7D {channel+0x30} 11 {slot} F7',
  response: 'F0 7D {channel+0x30} 12 {slot} {data} {checksum} F7',
  length: 23,
  packing: '7bit-msb-first',
  checksum: { type: 'roland', from: 4 },
  name: { offset: 0, length: 8 },
  write: 'F0 7D {channel+0x30} 13 {slot} {data} {checksum} F7',
};

function harness(deviceChannel: number) {
  const clock = new VirtualClock();
  const base = testProfile(8, CHANNEL_RECIPE);
  const profile = { ...base, storage: { ...base.storage!, routes: base.storage!.routes!.map((r) => ({ ...r, notes: ['Header byte 3g: g is the MIDI global channel (GLOBAL EDIT MIDI Ch).'] })) } };
  const dev = simulatedDeviceFor(profile, { program: programs(8) }, { clock, sysex: true, writable: true, channel: deviceChannel });
  const device: Device = { key: 't', name: 'Testbox', ports: { input: dev.input, output: dev.output }, output: dev.output, simulated: true, state: 'found', profile, deviceId: 0x10 };
  const ctx: Ctx = {
    clock,
    go: () => {},
    library: async () => (await listBackups()).entries,
    profileFor: async () => profile,
    exportBackup: async () => {},
    exportAll: async () => {},
    replyTimeoutMs: () => undefined,
    isConnected: () => true,
    onPortsChange: () => () => {},
    devices: () => [device],
    exportReminder: () => document.createElement('div'),
    blockLeaving: () => {},
    notify: () => {},
    clearNotice: () => {},
  };
  return { clock, dev, device, ctx };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;
const title = (el: HTMLElement) => el.querySelector('.result h3')?.textContent ?? '';

/** Moves virtual time until `done()` holds; now and then lets real tasks run too (SHA-256 and IndexedDB). */
async function until(clock: VirtualClock, done: () => boolean, maxMs = 200_000) {
  for (let t = 0; t < maxMs && !done(); t++) {
    await flush();
    if (t % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    clock.advance(1);
  }
  await flush();
  if (!done()) throw new Error('never happened');
}

async function backUpEverything(h: ReturnType<typeof harness>, pick?: number): Promise<DeviceView> {
  const view = new DeviceView(h.device, h.ctx);
  await view.init();
  if (pick !== undefined) {
    const select = view.el.querySelector<HTMLSelectElement>('select#channel');
    expect(select, 'the device screen asks for the MIDI channel').not.toBeNull();
    select!.value = String(pick);
    select!.dispatchEvent(new Event('change'));
  }
  button(view.tools, 'Back up everything').click();
  await until(h.clock, () => !!title(view.el));
  return view;
}

afterEach(() => forgetChannels());

describe('a device whose SysEx carries its MIDI channel', () => {
  test('channel 1 by default: the backup reads every slot, the requests carry 30', async () => {
    installFakeIndexedDB();
    const h = harness(1);
    const view = await backUpEverything(h);
    expect(title(view.el)).toBe('8 programs backed up');
    expect(view.el.querySelector<HTMLSelectElement>('select#channel')!.value).toBe('1');
    expect(view.el.querySelector('#channel-help')!.textContent).toBe('Pick the MIDI channel the device is set to (on the device: GLOBAL EDIT MIDI Ch).');
    // Request for slot 0 on channel 1: F0 7D 30 11 00 F7.
    expect(Array.from(h.dev.requests.find((r) => r.data[3] === 0x11)!.data)).toEqual([0xf0, 0x7d, 0x30, 0x11, 0x00, 0xf7]);
    view.dispose();
  });

  test('channel 3 picked for a device on channel 3: every slot read, requests carry 32', async () => {
    installFakeIndexedDB();
    const h = harness(3);
    const view = await backUpEverything(h, 3);
    expect(title(view.el)).toBe('8 programs backed up');
    expect(view.el.querySelectorAll('.slot-name')[4]!.textContent).toBe('PROG005');
    expect(Array.from(h.dev.requests.find((r) => r.data[3] === 0x11)!.data)).toEqual([0xf0, 0x7d, 0x32, 0x11, 0x00, 0xf7]);
    view.dispose();
  });

  test('channel 1 for a device on channel 3: it answers but sends no dumps, and the hint names channel 1', async () => {
    installFakeIndexedDB();
    const h = harness(3);
    const view = await backUpEverything(h);
    expect(title(view.el)).toBe('The device answers but sends no dumps');
    expect(view.el.querySelector('.result')!.textContent).toContain('Check that the device’s MIDI channel is 1.');
    view.dispose();
  });

  test('restore on channel 3: the screen says so, reads, writes and verifies on 32', async () => {
    installFakeIndexedDB();
    const h = harness(3);
    const dv = await backUpEverything(h, 3);
    expect(title(dv.el)).toBe('8 programs backed up');
    dv.dispose();
    // Slot 5 changes on the device after the backup: the restore puts PROG006 back.
    const other = [...'OTHER   '].map((c) => c.charCodeAt(0)).concat([1, 2, 3, 4, 5, 6]);
    (h.dev.output as MidiOutputPort).send(fillStorageWrite(CHANNEL_RECIPE, { slot: 5, channel: 3 }, other));
    await flush();
    const id = (await listBackups()).entries[0]!.id;
    const view = new RestoreView(h.ctx, id, 't');
    void view.init();
    await until(h.clock, () => !!view.el.querySelector('button'));
    expect(view.el.querySelector('.channel-used')!.textContent).toBe('Uses MIDI channel 3, set on the device screen.');
    const before = h.dev.requests.length;
    button(view.el, 'Check what will change').click();
    await until(h.clock, () => !!view.el.querySelector('button.write'));
    for (const box of view.el.querySelectorAll<HTMLInputElement>('.confirm-extra input')) {
      box.checked = true;
      box.dispatchEvent(new Event('change'));
    }
    view.el.querySelector<HTMLButtonElement>('button.write')!.click();
    await until(h.clock, () => !!title(view.el));
    expect(title(view.el)).toBe('1 program restored and verified');
    // The write into slot 5 went out on channel 3: F0 7D 32 13 05 …
    const write = h.dev.requests.slice(before).find((r) => r.data[3] === 0x13)!;
    expect(Array.from(write.data.slice(0, 5))).toEqual([0xf0, 0x7d, 0x32, 0x13, 0x05]);
    view.dispose();
  });
});
