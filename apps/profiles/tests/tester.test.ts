/**
 * Test on the device: the bytes a note, a CC slider and an NRPN slider send, and the Identity Request, against core's
 * simulated ports in virtual time. Every expected byte is written by hand from the MIDI 1.0 spec.
 */
import { describe, expect, test } from 'vitest';
import { createSysexDevice, Scheduler, SimulatedInput, SimulatedOutput, VirtualClock } from '@miditools/core';
import type { DeviceProfile, MidiGuideControl } from '@miditools/core';
import { controlMessages, controlSpec, defaultChannel, DeviceTester, melodicTestNote, replyFromPattern, simulatedDevice } from '../src/tester';

/** Lets queued promise callbacks run between clock steps. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
async function step(clock: VirtualClock, ms: number) {
  await flush();
  clock.advance(ms);
  await flush();
}

/** An output that records what reaches the device behind it, with the time. */
function recorder(clock: VirtualClock) {
  const got: { t: number; data: number[] }[] = [];
  const output = new SimulatedOutput({ id: 'rec-out', name: 'Recorder', clock }, (d, t) => got.push({ t, data: Array.from(d) }));
  return { output, got };
}

function tester(clock: VirtualClock, output: SimulatedOutput, channel = 1, input: SimulatedInput | null = null) {
  return new DeviceTester({ output, input, channel, scheduler: new Scheduler({ clock, ticks: clock.ticks() }) });
}

const TB3_PATTERN = 'F0 7E 10 06 02 41 xx 02 00 00 xx xx xx xx F7';

function profile(extra: Partial<DeviceProfile> = {}): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
    controls: [],
    triggers: [],
    voices: {},
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
    ...extra,
  };
}

describe('notes', () => {
  test('Note On now on the chosen channel, Note Off 300 ms later', async () => {
    const clock = new VirtualClock(1000);
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 10);
    t.playNote(36);
    await step(clock, 0);
    expect(got).toEqual([{ t: 1000, data: [0x99, 0x24, 0x64] }]);
    await step(clock, 299);
    expect(got).toHaveLength(1);
    await step(clock, 1);
    expect(got).toEqual([
      { t: 1000, data: [0x99, 0x24, 0x64] },
      { t: 1300, data: [0x89, 0x24, 0x00] },
    ]);
    t.dispose();
  });

  // Regression: the scheduler runs callbacks up to its 200 ms look-ahead early, so a note pruned from a callback was
  // forgotten while its Note Off still waited in the port, and leaving then dropped it.
  for (const at of [100, 150, 250, 299])
    test(`leaving ${at} ms into a note still ends it`, async () => {
      const clock = new VirtualClock();
      const { output, got } = recorder(clock);
      const t = tester(clock, output, 1);
      t.playNote(60);
      await step(clock, at);
      t.dispose();
      await step(clock, 1000);
      expect(got.filter((g) => g.data[0] === 0x80).map((g) => g.data)).toContainEqual([0x80, 0x3c, 0x00]);
    });

  test('playing a sounding note again cancels its earlier Note Off', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1);
    t.playNote(60);
    await step(clock, 50);
    t.playNote(60);
    await step(clock, 1000);
    // Before the look-ahead reaches the first Note Off (at 300, handed over from 100), so only the second is sent.
    expect(got).toEqual([
      { t: 0, data: [0x90, 0x3c, 0x64] },
      { t: 50, data: [0x90, 0x3c, 0x64] },
      { t: 350, data: [0x80, 0x3c, 0x00] },
    ]);
    t.dispose();
  });

  test('leaving the page ends a sounding note at once', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1);
    t.playNote(60);
    await step(clock, 50);
    t.dispose();
    expect(got.map((g) => g.data)).toContainEqual([0x80, 0x3c, 0x00]);
    expect(got.find((g) => g.data[0] === 0x80)!.t).toBe(50);
  });

  test('leaving after the Note Off was handed to the port does not send it twice', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1);
    t.playNote(60);
    // The Note Off at 300 is handed over from 100 (200 ms look-ahead): the port holds it.
    await step(clock, 150);
    t.dispose();
    await step(clock, 1000);
    expect(got).toEqual([
      { t: 0, data: [0x90, 0x3c, 0x64] },
      { t: 300, data: [0x80, 0x3c, 0x00] },
    ]);
  });

  test('a changed channel applies to the next note', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1);
    t.channel = 16;
    t.playNote(38);
    await step(clock, 0);
    expect(got[0].data).toEqual([0x9f, 0x26, 0x64]);
    t.dispose();
  });

  test('panic sends All Sound Off and All Notes Off on the channel', () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 3);
    t.panic();
    expect(got.map((g) => g.data)).toEqual([
      [0xb2, 0x78, 0x00],
      [0xb2, 0x7b, 0x00],
    ]);
    t.dispose();
  });
});

describe('CC and NRPN sliders', () => {
  const cutoff: MidiGuideControl = { parameter_name: 'Cutoff', cc_msb: 74, cc_min_value: 0, cc_max_value: 127 };

  test('a 7-bit CC: one message, clamped to the MIDI Guide range', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1);
    t.sendControl(cutoff, 90);
    t.sendControl({ parameter_name: 'Tune', cc_msb: 20, cc_min_value: 10, cc_max_value: 20 }, 200);
    expect(got.map((g) => g.data)).toEqual([
      [0xb0, 0x4a, 0x5a],
      [0xb0, 0x14, 0x14],
    ]);
    t.dispose();
  });

  test('a CC row with an LSB and a 0–127 range: the value is the MSB, LSB 0', () => {
    expect(controlMessages({ parameter_name: 'Modulation wheel', cc_msb: 1, cc_lsb: 33, cc_min_value: 0, cc_max_value: 127 }, 64, 2)).toEqual([
      [0xb1, 0x01, 0x40],
      [0xb1, 0x21, 0x00],
    ]);
  });

  test('a 14-bit CC over 0–16383: MSB and LSB of the value', () => {
    // 1000 = 7 × 128 + 104
    expect(controlMessages({ parameter_name: 'Volume fine', cc_msb: 7, cc_lsb: 39, cc_min_value: 0, cc_max_value: 16383 }, 1000, 1)).toEqual([
      [0xb0, 0x07, 0x07],
      [0xb0, 0x27, 0x68],
    ]);
  });

  test('an NRPN row: CC 99, 98, then 6 and 38', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1);
    t.sendControl({ parameter_name: 'Drive', nrpn_msb: 1, nrpn_lsb: 5, nrpn_min_value: 0, nrpn_max_value: 127 }, 100);
    expect(got.map((g) => g.data)).toEqual([
      [0xb0, 0x63, 0x01],
      [0xb0, 0x62, 0x05],
      [0xb0, 0x06, 0x64],
      [0xb0, 0x26, 0x00],
    ]);
    t.dispose();
  });

  test('a wide NRPN value is split into data entry MSB and LSB', () => {
    // 600 = 4 × 128 + 88
    expect(controlMessages({ parameter_name: 'Pitch', nrpn_msb: 0, nrpn_lsb: 64, nrpn_min_value: 0, nrpn_max_value: 1023 }, 600, 5)).toEqual([
      [0xb4, 0x63, 0x00],
      [0xb4, 0x62, 0x40],
      [0xb4, 0x06, 0x04],
      [0xb4, 0x26, 0x58],
    ]);
  });

  test('ranges: MIDI Guide min–max and default, 0–127 when not given, no slider without a full address', () => {
    expect(controlSpec({ parameter_name: 'Bank', cc_msb: 0, cc_lsb: 32, cc_min_value: 0, cc_max_value: 4 })).toEqual({ kind: 'cc', min: 0, max: 4, initial: 0 });
    expect(controlSpec({ parameter_name: 'Tune', cc_msb: 20, cc_default_value: 64 })).toEqual({ kind: 'cc', min: 0, max: 127, initial: 64 });
    expect(controlSpec({ parameter_name: 'Half NRPN', nrpn_msb: 3 })).toBeNull();
    expect(controlMessages({ parameter_name: 'Half NRPN', nrpn_msb: 3 }, 10, 1)).toEqual([]);
  });
});

describe('Identity Request', () => {
  /** A device that answers like a TB-3 (Roland 41, family 02 00 … as in the TB-3 extension's pattern), on the same clock. */
  function tb3Like(clock: VirtualClock, reply: string) {
    return createSysexDevice({ clock, sysex: true, writable: false, rules: [{ match: 'F0 7E 7F 06 01 F7', reply }] });
  }

  test('sends F0 7E 7F 06 01 F7 and shows a reply that matches the profile', async () => {
    const clock = new VirtualClock();
    const dev = tb3Like(clock, 'F0 7E 10 06 02 41 5A 02 00 00 00 03 00 00 F7');
    const t = tester(clock, dev.output, 1, dev.input);
    const r = t.requestIdentity(TB3_PATTERN);
    await step(clock, 0);
    await step(clock, 10);
    const res = await r;
    expect(dev.requests.map((q) => Array.from(q.data))).toEqual([[0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]]);
    expect(res.state).toBe('reply');
    if (res.state !== 'reply') return;
    expect(Array.from(res.reply)).toEqual([0xf0, 0x7e, 0x10, 0x06, 0x02, 0x41, 0x5a, 0x02, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0xf7]);
    expect(res.match).toBe(true);
    t.dispose();
  });

  test('a reply from another device does not match', async () => {
    const clock = new VirtualClock();
    // KORG (42) instead of Roland (41).
    const dev = tb3Like(clock, 'F0 7E 10 06 02 42 5A 02 00 00 00 03 00 00 F7');
    const t = tester(clock, dev.output, 1, dev.input);
    const r = t.requestIdentity(TB3_PATTERN);
    await step(clock, 0);
    await step(clock, 10);
    expect(await r).toMatchObject({ state: 'reply', match: false });
    t.dispose();
  });

  test('a profile without an identity_reply cannot say whether it matches', async () => {
    const clock = new VirtualClock();
    const dev = tb3Like(clock, 'F0 7E 10 06 02 41 5A 02 00 00 00 03 00 00 F7');
    const t = tester(clock, dev.output, 1, dev.input);
    const r = t.requestIdentity(undefined);
    await step(clock, 0);
    await step(clock, 10);
    expect(await r).toMatchObject({ state: 'reply', match: null });
    t.dispose();
  });

  test('no reply after one second', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [] });
    const t = tester(clock, dev.output, 1, dev.input);
    let settled = false;
    const r = t.requestIdentity(TB3_PATTERN).finally(() => (settled = true));
    await step(clock, 0);
    await step(clock, 999);
    expect(settled).toBe(false);
    await step(clock, 1);
    expect(await r).toEqual({ state: 'none' });
    t.dispose();
  });

  test('a waiting request is cancelled when the page goes', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [] });
    const t = tester(clock, dev.output, 1, dev.input);
    const r = t.requestIdentity(TB3_PATTERN);
    await step(clock, 100);
    t.dispose();
    expect(await r).toEqual({ state: 'cancelled' });
  });

  test('without an input there is nothing to wait for', async () => {
    const clock = new VirtualClock();
    const { output, got } = recorder(clock);
    const t = tester(clock, output, 1, null);
    expect(await t.requestIdentity(TB3_PATTERN)).toEqual({ state: 'none' });
    expect(got).toEqual([]);
    t.dispose();
  });
});

describe('profile defaults', () => {
  test('channel: the voices’ MIDI Guide channel, else the note rows’, else 1', () => {
    expect(defaultChannel(profile({ voices: { kick: { name: 'Bass drum', note: 36, channel: 10, controls: [] } } }))).toBe(10);
    expect(defaultChannel(profile({ triggers: [{ sound_name: 'Kick', midi_channel: 11, note_number_default_value: 36, origin: 'midi_guide' }] }))).toBe(11);
    expect(defaultChannel(profile())).toBe(1);
  });

  test('a melodic test note is middle C, moved into the note range', () => {
    expect(melodicTestNote(profile())).toBe(60);
    expect(melodicTestNote(profile({ engine: { note_range: [12, 48] } }))).toBe(48);
    expect(melodicTestNote(profile({ engine: { note_range: [21, 108] } }))).toBe(60);
  });

  test('the simulated device answers with a reply its profile matches', async () => {
    expect(replyFromPattern(TB3_PATTERN)).toEqual([0xf0, 0x7e, 0x10, 0x06, 0x02, 0x41, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xf7]);
    expect(replyFromPattern('F0 7E .. 06 02 41 .. F7')).toEqual([0xf0, 0x7e, 0x00, 0x06, 0x02, 0x41, 0x00, 0xf7]);
    const clock = new VirtualClock();
    const dev = simulatedDevice(profile({ identity: { id: 'tb3', manufacturer: 'Roland', model: 'TB-3', identity_reply: TB3_PATTERN } }), clock);
    dev.output.sysex = true;
    dev.input.sysex = true;
    const t = tester(clock, dev.output, 1, dev.input);
    const r = t.requestIdentity(TB3_PATTERN);
    await step(clock, 0);
    await step(clock, 10);
    expect(await r).toMatchObject({ state: 'reply', match: true });
    t.dispose();
  });
});
