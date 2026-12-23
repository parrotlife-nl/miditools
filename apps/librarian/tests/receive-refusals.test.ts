// @vitest-environment jsdom
/**
 * The send screen's refusals each follow a press of the user's, so focus goes to the refusal's heading, which reads it
 * (ui-conventions §4; Core README: a card after an action gets focus, not a live region). The receive-only profile is
 * the demo FM's; a refusal from the recipe is made by a stand-in that throws. Expected texts by hand.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { MidiOutputPort } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';

/** Set to make the recipe refuse what it is given, as a file it can't send does. */
let refuse: string | null = null;
vi.mock('../src/receive-only', async (original) => {
  const m = await original<typeof import('../src/receive-only')>();
  const guard =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (...a: A): R => {
      if (refuse) throw new Error(refuse);
      return fn(...a);
    };
  return { ...m, messagesFor: guard(m.messagesFor), keptLoadable: guard(m.keptLoadable) };
});

const { ReceiveView } = await import('../src/receive-view');
const { DEMO_FM_PROFILE } = await import('../src/demo');
const { saveBackup } = await import('../src/library');
const { makeBackup } = await import('../src/mtlib');
type Ctx = import('../src/common').Ctx;
type Device = import('../src/common').Device;
type LibraryEntry = import('../src/library').LibraryEntry;

const flush = async () => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

const output = { id: 'fm-out', name: 'FM', manufacturer: 'Acme', kind: 'simulated', direction: 'output', state: 'connected', send: () => {}, clear: () => true } as unknown as MidiOutputPort;

async function screen() {
  const device: Device = { key: 'fm', name: 'FM', ports: null, output, simulated: true, state: 'found', profile: DEMO_FM_PROFILE, deviceId: 0 };
  const ctx = {
    library: async () => [],
    exportReminder: () => document.createElement('div'),
    isConnected: () => true,
    onPortsChange: () => () => {},
    notify: () => {},
    clearNotice: () => {},
    blockLeaving: () => {},
  } as unknown as Ctx;
  const v = new ReceiveView(device, ctx);
  document.body.replaceChildren(v.el);
  await v.init();
  return v;
}

const focusedHeading = () => (document.activeElement!.classList.contains('mt-state-heading') ? document.activeElement!.textContent : null);

describe('the send screen’s refusals take focus', () => {
  beforeEach(() => {
    installFakeIndexedDB();
    refuse = null;
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  test('Send, refused by the recipe: This can’t be sent', async () => {
    const v = await screen();
    refuse = 'The recipe can’t send this.';
    await v['send']({ kind: 'single', type: 'sound', items: [] } as never, false);
    expect(focusedHeading()).toBe('This can’t be sent');
    v.dispose();
  });

  test('Send again…, its entry gone from the library: This library entry can’t be opened', async () => {
    const v = await screen();
    await v['again']({ id: 'gone', manifest: { created: '2026-12-14T10:00:00.000Z', items: [] } } as unknown as LibraryEntry);
    await flush();
    expect(focusedHeading()).toBe('This library entry can’t be opened');
    v.dispose();
  });

  test('Send again…, its entry refused by the recipe: This can’t be sent', async () => {
    const id = await saveBackup(
      await makeBackup({ created: '2026-12-14T10:00:00.000Z', device: { profile: DEMO_FM_PROFILE.id, manufacturer: 'Acme', model: 'FM' }, route: 'receive_only', done: [{ type: 'sound', slot: 0, name: 'X', data: new Uint8Array([1]), raw: new Uint8Array([0xf0, 0xf7]) }], failed: [] }),
    );
    const v = await screen();
    refuse = 'The recipe can’t send this.';
    await v['again']({ id, manifest: { created: '2026-12-14T10:00:00.000Z', items: [] } } as unknown as LibraryEntry);
    await flush();
    expect(focusedHeading()).toBe('This can’t be sent');
    v.dispose();
  });
});
