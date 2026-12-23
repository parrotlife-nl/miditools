// @vitest-environment jsdom
/**
 * The device screen when the device is unplugged: while it loads (the grid must not cover the unplugged state) and
 * during a backup (the buttons stay off afterwards). Runs in virtual time on core's simulated device.
 */
import { describe, expect, test } from 'vitest';
import { simulatedDeviceFor, VirtualClock } from '@miditools/core';
import { registerKeys } from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import type { Notice } from '@miditools/ui';
import type { Ctx, Device } from '../src/common';
import { DeviceView } from '../src/device-view';
import { librarianKeys } from '../src/keys';
import type { LibraryEntry } from '../src/library';
import { programs, testProfile } from './helpers';

function harness(library: Promise<LibraryEntry[]> = Promise.resolve([]), banks?: string[]) {
  const clock = new VirtualClock();
  const profile = testProfile(8);
  if (banks) profile.storage!.item_types = [{ type: 'program', banks, slots: 8 / banks.length }];
  const dev = simulatedDeviceFor(profile, { program: programs(8) }, { clock, sysex: true, writable: false });
  const device: Device = { key: 't', name: 'Testbox', ports: { input: dev.input, output: dev.output }, output: dev.output, simulated: true, state: 'found', profile, deviceId: 0x10 };
  let connected = true;
  const listeners = new Set<() => void>();
  /** Every notify call: the notice, and the device it waits for. */
  const notices: [Notice, Device | undefined][] = [];
  /** Every blockLeaving call, in order. */
  const leaving: (string | null)[] = [];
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
    blockLeaving: (m) => void leaving.push(m),
    notify: (n, o) => void notices.push([n, o?.until]),
    clearNotice: () => {},
  };
  const unplug = () => {
    connected = false;
    for (const fn of [...listeners]) fn();
  };
  return { clock, dev, device, notices, leaving, view: new DeviceView(device, ctx), unplug };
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

  test('unplugged while idle: the card says so, and the unplugged notice is asked for until this device is back', async () => {
    const h = harness();
    await h.view.init();
    expect(h.notices).toEqual([]);
    // Tool-bar group 4 (ui-conventions §8.5 #8), out of the page; Stop only while a run goes.
    expect([...h.view.tools.querySelectorAll('button')].map((b) => [b.textContent, b.hidden])).toEqual([
      ['Back up everything', false],
      ['Back up selected', false],
      ['Restore…', false],
      ['Stop', true],
    ]);
    expect(h.view.el.querySelectorAll('button')).toHaveLength(0);
    h.unplug();
    expect(h.view.el.textContent).toContain('Device unplugged');
    // Nothing left to back up from: the group goes, and with it the tool bar.
    expect(h.view.tools.children).toHaveLength(0);
    expect(h.notices).toEqual([[{ id: 'unplugged', kind: 'problem', state: 'Testbox was unplugged.', text: 'Plug it back in and open it again from the Devices screen.' }, h.device]]);
    h.view.dispose();
  });

  test('unplugged during a backup: it stops, says so, and both backup buttons stay off', async () => {
    installFakeIndexedDB();
    const h = harness();
    await h.view.init();
    button(h.view.tools, 'Back up everything').click();
    const slot = (label: string) => h.view.el.querySelector(`label.slot[data-slot="${label}"]`)!;
    await until(h.clock, () => slot('2').getAttribute('data-state') === 'done');
    h.unplug();
    await until(h.clock, () => !!h.view.el.querySelector('.result h3'));
    expect(h.view.el.querySelector('.result h3')!.textContent).toBe('Device unplugged');
    expect(button(h.view.tools, 'Back up everything').disabled).toBe(true);
    // Ticking a slot doesn't bring Back up selected back.
    const box = slot('5').querySelector('input')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(button(h.view.tools, 'Back up selected').disabled).toBe(true);
    h.view.dispose();
  });

  test('Restore… left open when an idle unplug replaces the screen: Esc has nothing to close and goes on to the page', async () => {
    const h = harness();
    await h.view.init();
    document.body.replaceChildren(h.view.tools, h.view.el);
    const keys = registerKeys({ tool: 'librarian', keys: librarianKeys(() => h.view) });
    button(h.view.tools, 'Restore…').click();
    await flush();
    expect(h.view.el.querySelector<HTMLElement>('.restore-pick')!.hidden).toBe(false);
    h.unplug();
    expect(h.view.el.textContent).toContain('Device unplugged');
    expect(keys.test.press('Escape', document.body)).toBeNull();
    keys.dispose();
    h.view.dispose();
    document.body.replaceChildren();
  });

  test('Ctrl+A in a bank ticks all its slots and only those; other keys, Ctrl+Shift+A and a disabled box are left alone; Esc clears the ticks', async () => {
    const h = harness(Promise.resolve([]), ['A', 'B']);
    await h.view.init();
    document.body.replaceChildren(h.view.tools, h.view.el);
    // The Librarian's keys, run by the shared registry as the app registers them.
    const keys = registerKeys({ tool: 'librarian', keys: librarianKeys(() => h.view) });
    const [a, b] = [...h.view.el.querySelectorAll('fieldset.bank')] as HTMLFieldSetElement[];
    expect([a!.querySelector('legend')!.textContent, b!.querySelector('legend')!.textContent]).toEqual(['Bank A', 'Bank B']);
    const ticks = () => [...h.view.el.querySelectorAll<HTMLInputElement>('fieldset.bank input[type=checkbox]')].map((x) => (x.checked ? 1 : 0));
    const press = (on: Element, init: KeyboardEventInit) => {
      const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      on.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const boxB = b!.querySelector('input')!;
    boxB.focus();
    expect(press(boxB, { key: 'a' })).toBe(false);
    expect(press(boxB, { key: 'A', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(ticks()).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    b!.querySelectorAll('input')[3]!.disabled = true;
    expect(press(boxB, { key: 'a', ctrlKey: true })).toBe(true);
    expect(ticks()).toEqual([0, 0, 0, 0, 1, 1, 1, 0]);
    expect(button(h.view.tools, 'Back up selected').textContent).toBe('Back up selected (3)');
    const boxA = a!.querySelector('input')!;
    boxA.focus();
    expect(press(boxA, { key: 'a', metaKey: true })).toBe(true);
    expect(ticks()).toEqual([1, 1, 1, 1, 1, 1, 1, 0]);
    expect(button(h.view.tools, 'Back up selected').textContent).toBe('Back up selected (7)');
    // Focus outside a bank: the press is the page's.
    const all = button(h.view.tools, 'Back up everything');
    all.focus();
    expect(press(all, { key: 'a', ctrlKey: true })).toBe(false);
    // In a text field Ctrl+A selects the field's text, not slots.
    const field = document.createElement('input');
    b!.append(field);
    for (const x of b!.querySelectorAll<HTMLInputElement>('.slot input')) x.checked = false;
    field.focus();
    expect(press(field, { key: 'a', ctrlKey: true })).toBe(false);
    expect(ticks()).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
    // Esc clears the ticks; with none left it lets the press go on.
    expect(press(all, { key: 'Escape' })).toBe(true);
    expect(ticks()).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(button(h.view.tools, 'Back up selected').textContent).toBe('Back up selected');
    expect(press(all, { key: 'Escape' })).toBe(false);
    keys.dispose();
    h.view.dispose();
    document.body.replaceChildren();
  });
});

describe('device screen, leaving during a backup (PM ruling, #7)', () => {
  const RUNNING = 'A backup is running: stop it first.';
  const SAVING = 'A backup is being saved: wait for it to finish.';

  test('unplugged halfway: blocked while reading and while saving, then let go', async () => {
    installFakeIndexedDB();
    const h = harness();
    await h.view.init();
    button(h.view.tools, 'Back up everything').click();
    expect(h.leaving).toEqual([RUNNING]);
    const slot = (label: string) => h.view.el.querySelector(`label.slot[data-slot="${label}"]`)!;
    await until(h.clock, () => slot('2').getAttribute('data-state') === 'done');
    h.unplug();
    await until(h.clock, () => !!h.view.el.querySelector('.result h3'));
    expect(h.view.el.querySelector('.result h3')!.textContent).toBe('Device unplugged');
    expect(h.leaving).toEqual([RUNNING, SAVING, null]);
    h.view.dispose();
    expect(h.leaving).toEqual([RUNNING, SAVING, null]);
  });

  test('a backup that throws lets go of the page and says it could not run', async () => {
    const h = harness();
    await h.view.init();
    h.device.ports = { input: h.dev.input, output: { send: () => { throw new Error('port closed'); } } as unknown as typeof h.dev.output };
    button(h.view.tools, 'Back up everything').click();
    await until(h.clock, () => !!h.view.el.querySelector('.result h3'));
    expect(h.view.el.querySelector('.result h3')!.textContent).toBe('The backup could not run');
    expect(h.leaving).toEqual([RUNNING, null]);
  });
});
