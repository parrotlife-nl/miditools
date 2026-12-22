// @vitest-environment jsdom
/**
 * Every storage recipe shipped in profiles/extensions, through the Librarian's own call path on core's simulated
 * device: the device screen backs up slot 1 of every readable item type, and a receive-only item goes out through the
 * send path. Every placeholder of a recipe (device id, channel, bank, slot) must be filled by the screens, so a recipe
 * with one the Librarian leaves empty fails here, not on a musician's device.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { buildStorageDump, checkStorageLength, fillStorageWrite, readStorageWrite, resolveProfile, simulatedDeviceFor, VirtualClock, type DeviceProfile, type SysexStorageRecipe } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import type { Ctx, Device } from '../src/common';
import { DeviceView } from '../src/device-view';
import { messagesFor, receiveOnlyTypes, sendMessages } from '../src/receive-only';
import { readableTypes } from '../src/slots';
import { isDx7VoiceRecipe } from '../src/dx7';

const ROOT = join(__dirname, '../../../profiles/extensions');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.mtdevice') ? [p] : [];
  });
}

/**
 * Each extension with storage recipes, resolved on its own: storage and identity come from the extension alone, and
 * without MIDI Guide's rows its voices and CC types are left out (they point at those rows).
 */
const shipped = files(ROOT)
  .map((f) => ({ name: relative(ROOT, f).replace(/\\/g, '/'), ext: JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown> & { storage?: { routes?: { sysex_storage_recipes?: unknown }[] } } }))
  .filter(({ ext }) => ext.storage?.routes?.some((r) => r.sysex_storage_recipes))
  .map(({ name, ext: { voices: _v, engine: _e, ...rest } }) => ({ name, profile: resolveProfile({ extension: rest, attribution: [] }) }));

/** Item data of the length the recipe's messages hold: the shortest whose dump (or write) has the recipe's length. */
function itemData(recipe: SysexStorageRecipe, fill: (data: number[]) => Uint8Array[]): number[] {
  for (let n = 1; n <= 4096; n++) {
    // 7-bit values, so an unpacked recipe can carry them too.
    const data = Array.from({ length: n }, (_, i) => (i * 7 + 1) & 0x7f);
    try {
      const msgs = fill(data);
      if (recipe.length === undefined ? n === 32 : !checkStorageLength(recipe, msgs).length) return data;
    } catch {
      // Not a length the recipe's messages hold.
    }
  }
  throw new Error('no item length fits the recipe');
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

async function until(clock: VirtualClock, done: () => boolean, maxMs = 200_000) {
  for (let t = 0; t < maxMs && !done(); t++) {
    await flush();
    if (t % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    clock.advance(1);
  }
  await flush();
  if (!done()) throw new Error('never happened');
}

const ALL = { slot: 0, bank: 0, deviceId: 0x10, channel: 1 };

describe('every shipped storage recipe through the Librarian', () => {
  test('there are shipped recipes to check, and each goes through backup or the receive-only send', () => {
    expect(shipped.map((s) => s.name)).toEqual(expect.arrayContaining(['KORG/minilogue xd.mtdevice', 'KORG/volca fm.mtdevice', 'Roland/TB-3.mtdevice']));
    // A recipe the Librarian can neither read nor send would get no test below.
    expect(shipped.filter((s) => !readableTypes(s.profile).length && !receiveOnlyTypes(s.profile).length).map((s) => s.name)).toEqual([]);
  });

  test.each(shipped.filter((s) => readableTypes(s.profile).some((t) => t.recipe.write)).map((s) => [s.name, s.profile] as const))('%s: the restore write is filled with what restore passes (slot, bank, device id, channel)', (_, profile: DeviceProfile) => {
    for (const t of readableTypes(profile).filter((r) => r.recipe.write)) {
      // restore.ts fills its write with exactly these four; a placeholder beyond them throws here.
      const params = { slot: 0, bank: t.banks ? 0 : undefined, deviceId: 0x10, channel: 3 };
      const data = itemData(t.recipe, (d) => [fillStorageWrite(t.recipe, params, d)]);
      const got = readStorageWrite(t.recipe, fillStorageWrite(t.recipe, params, data), { channel: 3, deviceId: 0x10 });
      expect(Array.from(got!.data ?? []), `${t.type}: the write carries the item`).toEqual(data);
    }
  });

  test.each(shipped.filter((s) => readableTypes(s.profile).length).map((s) => [s.name, s.profile] as const))('%s: the device screen backs up slot 1 of each type', async (_, profile: DeviceProfile) => {
    installFakeIndexedDB();
    const clock = new VirtualClock();
    const types = readableTypes(profile);
    const items = Object.fromEntries(types.map((t) => [t.type, [{ slot: 0, ...(t.banks ? { bank: 0 } : {}), data: itemData(t.recipe, (d) => buildStorageDump(t.recipe, ALL, d)) }]]));
    const dev = simulatedDeviceFor(profile, items, { clock, sysex: true, writable: false, deviceId: 0x10 });
    const device: Device = { key: 'd', name: `${profile.model} port`, ports: { input: dev.input, output: dev.output }, output: dev.output, simulated: true, state: 'found', profile, deviceId: 0x10 };
    const ctx: Ctx = {
      clock,
      go: () => {},
      library: async () => [],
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
    const view = new DeviceView(device, ctx);
    await view.init();
    // One section per type, in the profile's order; its first box is slot 1 (of the first bank).
    const sections = view.el.querySelectorAll('section.slots');
    expect(sections).toHaveLength(types.length);
    for (const section of sections) {
      const box = section.querySelector<HTMLInputElement>('label.slot input')!;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
    }
    [...view.tools.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Back up selected'))!.click();
    await until(clock, () => !!view.el.querySelector('.result h3'));
    const result = view.el.querySelector('.result')!.textContent;
    expect(view.el.querySelector('.result h3')!.textContent, result ?? '').toMatch(/ backed up$/);
    expect(view.el.querySelector('.result h3')!.textContent).not.toMatch(/ of /);
    view.dispose();
  });

  test.each(shipped.filter((s) => receiveOnlyTypes(s.profile).length).map((s) => [s.name, s.profile] as const))('%s: a receive-only item goes out on channel 3 and the device takes it', async (_, profile: DeviceProfile) => {
    const clock = new VirtualClock();
    for (const t of receiveOnlyTypes(profile)) {
      const params = { ...ALL, channel: 3 };
      const data = itemData(t.recipe, (d) => [fillStorageWrite(t.recipe, params, d)]);
      const dev = simulatedDeviceFor(profile, { [t.type]: [] }, { clock, sysex: true, writable: false, deviceId: 0x10 });
      // A file holds the whole message; the send path puts the picked channel into a DX7 voice.
      const file = fillStorageWrite(t.recipe, params, data);
      const messages = messagesFor(t, { kind: 'single', type: t.type, items: [{ slot: 0, name: null, data: isDx7VoiceRecipe(t.recipe) ? Uint8Array.from(data) : file }] }, 3);
      const sent = sendMessages(dev.output, messages, { paceMs: t.recipe.pace_ms, clock });
      await until(clock, () => dev.requests.length === messages.length);
      await sent;
      const got = readStorageWrite(t.recipe, dev.requests[0]!.data, { channel: 3, deviceId: 0x10 });
      expect(got, `${t.type}: the device reads the message as a write on channel 3`).not.toBeNull();
      expect(Array.from(got!.data ?? [])).toEqual(data);
    }
  });
});
