// @vitest-environment jsdom
/**
 * The device screen when the device is unplugged: while it loads (the grid must not cover the unplugged state) and
 * during a backup (the buttons stay off afterwards). Runs in virtual time on core's simulated device.
 */
import { describe, expect, test } from 'vitest';
import { simulatedDeviceFor, VirtualClock } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import type { Ctx, Device } from '../src/common';
import { DeviceView } from '../src/device-view';
import type { LibraryEntry } from '../src/library';
import { programs, testProfile } from './helpers';

function harness(library: Promise<LibraryEntry[]> = Promise.resolve([])) {
  const clock = new VirtualClock();
  const profile = testProfile(8);
  const dev = simulatedDeviceFor(profile, { program: programs(8) }, { clock, sysex: true, writable: false });
  const device: Device = { key: 't', name: 'Testbox', ports: { input: dev.input, output: dev.output }, output: dev.output, simulated: true, state: 'found', profile, deviceId: 0x10 };
  let connected = true;
  const listeners = new Set<() => void>();
  const ctx: Ctx = {
    clock,
    go: () => {},
    library: () => library,
    profileFor: async () => profile,
    exportBackup: async () => {},
    exportAll: async () => {},
    replyTimeoutMs: () => undefined,
    isConnected: () => connected,
    onPortsChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    devices: () => [device],
    exportReminder: () => document.createElement('div'),
    blockLeaving: () => {},
  };
  const unplug = () => {
    connected = false;
    for (const fn of [...listeners]) fn();
  };
  return { clock, dev, view: new DeviceView(device, ctx), unplug };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;

/** Moves virtual time until `done()` holds; now and then lets real tasks run too (SHA-256 is computed off the page). */
async function until(clock: VirtualClock, done: () => boolean, maxMs = 100_000) {
  for (let t = 0; t < maxMs && !done(); t++) {
    await flush();
    if (t % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    clock.advance(1);
  }
  await flush();
  if (!done()) throw new Error('never happened');
}

describe('device screen, unplugged', () => {
  test('unplugged while the library loads: the unplugged state stays, no slot grid is painted over it', async () => {
    let release!: (v: LibraryEntry[]) => void;
    const h = harness(new Promise((r) => (release = r)));
    const init = h.view.init();
    h.unplug();
    expect(h.view.el.textContent).toContain('Device unplugged');
    release([]);
    await init;
    expect(h.view.el.textContent).toContain('Device unplugged');
    expect(h.view.el.querySelectorAll('.slot')).toHaveLength(0);
  });

  test('unplugged during a backup: it stops, says so, and both backup buttons stay off', async () => {
    installFakeIndexedDB();
    const h = harness();
    await h.view.init();
    button(h.view.el, 'Back up everything').click();
    const slot = (label: string) => h.view.el.querySelector(`label.slot[data-slot="${label}"]`)!;
    await until(h.clock, () => slot('2').getAttribute('data-state') === 'done');
    h.unplug();
    await until(h.clock, () => !!h.view.el.querySelector('.result h2'));
    expect(h.view.el.querySelector('.result h2')!.textContent).toBe('Device unplugged');
    expect(button(h.view.el, 'Back up everything').disabled).toBe(true);
    // Ticking a slot doesn't bring Back up selected back.
    const box = slot('5').querySelector('input')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(button(h.view.el, 'Back up selected').disabled).toBe(true);
    h.view.dispose();
  });
});
