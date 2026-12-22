// @vitest-environment jsdom
/**
 * Profile notes starting with "TODO" are for whoever maintains the profile: no screen of the Librarian shows them. The
 * profiles are stripped-down ones built here; the card screen's list is tested in card-view.test.ts.
 */
import { describe, expect, test } from 'vitest';
import { simulatedDeviceFor, VirtualClock, type DeviceProfile } from '@miditools/core';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { channelHelp } from '../src/channel';
import { shownNotes, type Ctx, type Device } from '../src/common';
import { DEMO_FM_PROFILE } from '../src/demo';
import { DeviceView } from '../src/device-view';
import { ReceiveView } from '../src/receive-view';
import { programs, testProfile } from './helpers';

function ctxFor(profile: DeviceProfile, device: () => Device): Ctx {
  return {
    clock: new VirtualClock(),
    go: () => {},
    library: async () => [],
    profileFor: async () => profile,
    exportBackup: async () => {},
    exportAll: async () => {},
    replyTimeoutMs: () => undefined,
    isConnected: () => true,
    onPortsChange: () => () => {},
    devices: () => [device()],
    exportReminder: () => document.createElement('div'),
    blockLeaving: () => {},
    notify: () => {},
    clearNotice: () => {},
  };
}

describe('TODO notes are not shown', () => {
  test('a note starting with TODO, in any case and after spaces, is left out; one with TODO further in stays', () => {
    expect(shownNotes(['TODO: verify exported single patterns and kits.', '  todo check', 'Todo', 'Hold SHIFT. TODO later', 'Set SysEx on.'])).toEqual(['Hold SHIFT. TODO later', 'Set SysEx on.']);
    expect(shownNotes(undefined)).toEqual([]);
  });

  test('the device screen\'s "Before you start" list', async () => {
    installFakeIndexedDB();
    const base = testProfile(8);
    const profile: DeviceProfile = { ...base, storage: { ...base.storage!, checklist: ['Turn memory protect off.', 'TODO: check the menu name on firmware 2'] } };
    const dev = simulatedDeviceFor(profile, { program: programs(8) }, { clock: new VirtualClock(), sysex: true, writable: false });
    const device: Device = { key: 't', name: 'Testbox', ports: { input: dev.input, output: dev.output }, output: dev.output, simulated: true, state: 'found', profile, deviceId: 0x10 };
    const view = new DeviceView(device, ctxFor(profile, () => device));
    await view.init();
    expect([...view.el.querySelectorAll('.checklist li')].map((li) => li.textContent)).toEqual(['Turn memory protect off.']);
    view.dispose();
  });

  test('the receive-only screen\'s route notes', async () => {
    const profile: DeviceProfile = {
      ...DEMO_FM_PROFILE,
      storage: { ...DEMO_FM_PROFILE.storage!, routes: DEMO_FM_PROFILE.storage!.routes!.map((r) => ({ ...r, notes: ['Takes single voices.', 'TODO: confirm bank receive'] })) },
    };
    const device: Device = { key: 'fm', name: 'FM', ports: null, output: null, simulated: true, state: 'found', profile, deviceId: 0 };
    const view = new ReceiveView(device, ctxFor(profile, () => device));
    await view.init();
    const text = view.el.textContent!;
    expect(text).toContain('Takes single voices.');
    expect(text).not.toContain('confirm bank receive');
    view.dispose();
  });

  test('where the MIDI channel is set is not taken from a TODO note', () => {
    const base = testProfile(8);
    const withNote = (note: string): Device => ({
      key: 't',
      name: 'Testbox',
      ports: null,
      output: null,
      simulated: true,
      state: 'found',
      deviceId: 0,
      profile: { ...base, storage: { ...base.storage!, routes: base.storage!.routes!.map((r) => ({ ...r, notes: [note] })) } },
    });
    expect(channelHelp(withNote('TODO: the channel (GLOBAL > MIDI Ch) is unverified'))).toBe('Pick the MIDI channel the device is set to.');
    expect(channelHelp(withNote('Set the channel (GLOBAL > MIDI Ch) first.'))).toBe('Pick the MIDI channel the device is set to (on the device: GLOBAL > MIDI Ch).');
  });
});
