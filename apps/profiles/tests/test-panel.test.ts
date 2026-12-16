// @vitest-environment jsdom
/**
 * The Test on the device section on a device page and its MIDI chip: the no-Web-MIDI state (jsdom has no Web MIDI,
 * like Safari), the Play buttons and sliders that appear once an output is chosen, and the clean-up when the page goes.
 */
import { describe, expect, test } from 'vitest';
import { MidiHub, Scheduler, SimulatedOutput, VirtualClock } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { noticeBar } from '@miditools/ui';
import { devicePage } from '../src/device';
import { TestPanel } from '../src/test-panel';

function profile(identity_reply = 'F0 7E 10 06 02 7D xx F7'): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box', identity_reply },
    controls: [{ parameter_name: 'BD Tune', cc_msb: 20, cc_min_value: 0, cc_max_value: 127, origin: 'midi_guide' }],
    triggers: [{ sound_name: 'Rim shot', midi_channel: 10, note_number_default_value: 37, origin: 'midi_guide' }],
    voices: { kick: { name: 'Bass drum', note: 36, channel: 10, controls: [{ name: 'BD Tune', cc: 20 }] } },
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
  };
}

const hex = (panel: TestPanel) => panel.sim.requests.map((r) => Array.from(r.data));

function setup(p = profile()) {
  const clock = new VirtualClock();
  const hub = new MidiHub({ sysex: true });
  const slot = document.createElement('div');
  const midi = document.createElement('div');
  const panel = new TestPanel(hub, p, { scheduler: new Scheduler({ clock, ticks: clock.ticks() }), notice: slot, midi });
  const page = devicePage(p, { test: panel });
  document.body.replaceChildren(midi, slot, page);
  return { clock, hub, panel, page, slot, midi };
}

/** Picks the simulated device as the output in the MIDI chip, as the user would. */
const chooseSim = (panel: TestPanel) => panel.chip.test.pick('Box, silent (simulated)', 'output');
const picked = (panel: TestPanel, d: 'input' | 'output') => panel.chip.test.options(d).filter((o) => o.picked).map((o) => o.label);

describe('Test on the device', () => {
  test('without Web MIDI the chip says so, and the simulated device is still offered', () => {
    const { panel, page } = setup();
    expect(panel.chip.test.chipText()).toBe('No Web MIDI here');
    expect(panel.chip.test.heading()).toBe('Web MIDI is not available in this browser');
    expect(panel.chip.test.lines().at(-1)).toBe('Browsing works here, and the demo device shows what each Play button and slider would send.');
    expect(panel.chip.test.options('output')).toEqual([{ group: 'Simulated (no hardware)', label: 'Box, silent (simulated)', picked: false }]);
    // No state boxes in the page: the chip holds the MIDI states (ui-conventions §3.2, §3.7).
    expect(page.querySelector('#sec-test [role="status"] h4')).toBeNull();
    // The rest of the page is there as before.
    expect(page.querySelector('#sec-voices h3')!.textContent).toBe('Voices');
    panel.dispose();
  });

  test('play buttons and sliders show only once an output is chosen, on the profile’s channel', async () => {
    const { clock, panel, page } = setup();
    expect(page.hasAttribute('data-testing')).toBe(false);
    expect((page.querySelector<HTMLSelectElement>('#test-ch'))!.value).toBe('10');
    chooseSim(panel);
    expect(page.hasAttribute('data-testing')).toBe(true);
    // The simulated device's own input is picked for replies with it.
    expect(picked(panel, 'input')).toEqual(['Box, silent (simulated)']);

    page.querySelector<HTMLButtonElement>('button[aria-label="Play Bass drum"]')!.click();
    page.querySelector<HTMLButtonElement>('button[aria-label="Play Rim shot"]')!.click();
    const slider = page.querySelector<HTMLInputElement>('input[aria-label="BD Tune value"]')!;
    slider.value = '80';
    slider.dispatchEvent(new Event('input'));
    clock.advance(0);
    expect(hex(panel)).toEqual([
      [0x99, 0x24, 0x64],
      [0x99, 0x25, 0x64],
      [0xb9, 0x14, 0x50],
    ]);
    expect(page.querySelector('[aria-label="Sent"] li')!.textContent).toContain('BD Tune · CC · channel 10 · value 80');
    panel.dispose();
  });

  test('the Identity Reply is shown in hex with its match', async () => {
    const { clock, panel, page } = setup();
    chooseSim(panel);
    [...page.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Send Identity Request')!.click();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    clock.advance(10);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const result = page.querySelector('[aria-label="Identity Reply"]')!;
    expect(result.querySelector('dd.num')!.textContent).toBe('F0 7E 10 06 02 7D 00 F7');
    expect(result.querySelector('[data-match]')!.textContent).toBe('Matches this profile');
    // A simulated answer says so once, where the identity is shown (ui-conventions §3.6).
    expect(result.querySelector('h4 + p.dim')!.textContent).toBe('Acme Box · simulated in this page');
    panel.dispose();
  });

  test('on the simulated device, a profile without identity bytes says why there is no reply', async () => {
    const p = profile();
    p.identity = { id: 'box', manufacturer: 'Acme', model: 'Box' };
    const { clock, panel, page } = setup(p);
    chooseSim(panel);
    page.querySelector<HTMLButtonElement>('#test-identify')!.click();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    clock.advance(1100);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const result = page.querySelector('[aria-label="Identity Reply"]')!;
    expect(result.querySelector('h4')!.textContent).toBe('No reply');
    expect(result.querySelector('p')!.textContent).toBe(
      'This profile gives no Identity Reply pattern or SysEx manufacturer id, so the demo device has nothing to answer with. A real device may still answer.',
    );
    panel.dispose();
  });

  test('leaving the page ends the notes and takes the simulated device off the port list', () => {
    const { clock, hub, panel, page } = setup();
    chooseSim(panel);
    page.querySelector<HTMLButtonElement>('button[aria-label="Play Bass drum"]')!.click();
    clock.advance(10);
    panel.dispose();
    expect(hex(panel)).toEqual([
      [0x99, 0x24, 0x64],
      [0x89, 0x24, 0x00],
    ]);
    expect(hub.outputs()).toEqual([]);
    expect(hub.inputs()).toEqual([]);
    // Nothing more goes out once the page has gone.
    clock.advance(1000);
    expect(hex(panel)).toHaveLength(2);
  });

  test('an unplugged output is a notice while it is gone, and the controls go', () => {
    const { hub, panel, page, slot } = setup();
    chooseSim(panel);
    expect(page.hasAttribute('data-testing')).toBe(true);
    hub.remove(panel.sim.output);
    expect(page.hasAttribute('data-testing')).toBe(false);
    // ui-conventions §3.7, Device unplugged: a notice, not a box in the panel.
    expect(noticeBar(slot).test.read()).toEqual({ id: 'unplugged', kind: 'problem', state: 'Box, silent (simulated) was unplugged.', text: 'Plug it back in, or choose another port.', actions: [] });
    expect(page.textContent).not.toContain('Device unplugged');
    expect(picked(panel, 'output')).toEqual(['Box, silent (simulated) (unplugged)']);
    expect(panel.chip.test.chipText()).toBe('Box, silent unplugged');
    // Back again: the same choice works again.
    hub.add(panel.sim.output);
    expect(page.hasAttribute('data-testing')).toBe(true);
    expect(noticeBar(slot).test.read()).toBeNull();
    panel.dispose();
  });

  test('a port plugged in is offered and keeps the choice', () => {
    const { hub, panel, page } = setup();
    chooseSim(panel);
    const identify = page.querySelector('#test-identify');
    const other = new SimulatedOutput({ id: 'other', name: 'Other synth' }, () => {});
    hub.add(other);
    expect(panel.chip.test.options('output').map((o) => o.label)).toContain('Other synth');
    expect(picked(panel, 'output')).toEqual(['Box, silent (simulated)']);
    expect(page.hasAttribute('data-testing')).toBe(true);
    // Action buttons are the same nodes: a redraw never takes a button from under a click.
    expect(page.querySelector('#test-identify')).toBe(identify);
    panel.dispose();
  });

  test('Send Identity Request with an output and no input opens the MIDI popover and sends nothing', async () => {
    const { clock, panel, page } = setup();
    chooseSim(panel);
    panel.chip.test.pick(null, 'input');
    expect(picked(panel, 'input')).toEqual([]);
    const identify = page.querySelector<HTMLButtonElement>('#test-identify')!;
    expect(identify.disabled).toBe(false);
    expect(identify.hasAttribute('title')).toBe(false);
    expect(panel.chip.test.isOpen()).toBe(false);
    identify.click();
    expect(panel.chip.test.isOpen()).toBe(true);
    clock.advance(10);
    expect(hex(panel)).toEqual([]);
    expect(page.querySelector('[aria-label="Identity Reply"]')!.textContent).toBe('');
    panel.dispose();
  });

  test('a broken identity_reply pattern is reported as a profile problem', async () => {
    const { clock, panel, page } = setup(profile('F0 7E 10 06 02 7D zz F7'));
    chooseSim(panel);
    page.querySelector<HTMLButtonElement>('#test-identify')!.click();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    clock.advance(10);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(page.querySelector('[aria-label="Identity Reply"] h4')!.textContent).toBe('Profile problem');
    panel.dispose();
  });
});
