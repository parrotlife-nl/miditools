// @vitest-environment jsdom
/**
 * The SysEx sandbox section on a device page: the filled request, a checked answer in the hex view (a wrong byte
 * marked at its offset), No answer, raw mode with stray bytes, write mode off, the state without recipes, and the
 * clean-up on a port change. Expected bytes are worked out by hand from the recipe below.
 */
import { describe, expect, test } from 'vitest';
import { createSysexDevice, MidiHub, Scheduler, VirtualClock } from '@miditools/core';
import type { DeviceProfile, SysexPorts, SysexStorageRecipe } from '@miditools/core';
import { devicePage } from '../src/device';
import { SandboxPanel } from '../src/sandbox-panel';
import { TestPanel } from '../src/test-panel';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
async function step(clock: VirtualClock, ms: number) {
  await flush();
  clock.advance(ms);
  await flush();
}
async function settle(clock: VirtualClock) {
  await step(clock, 0);
  await step(clock, 10);
  await step(clock, 1000);
  await step(clock, 1000);
}

const RECIPE: SysexStorageRecipe = {
  request: 'F0 7D {device} 11 {slot} F7',
  response: 'F0 7D {device} 12 {slot} {data} {checksum} F7',
  length: 16,
  checksum: { type: 'roland', from: 4 },
  name: { offset: 0, length: 8 },
  write: 'F0 7D {device} 13 {slot} {data} {checksum} F7',
};
/** Slot 1 holding "INIT 01 " and 00; Roland checksum over bytes 4–13 = 2B (see sandbox.test.ts). */
const SLOT1_DUMP = [0xf0, 0x7d, 0x10, 0x12, 0x00, 0x49, 0x4e, 0x49, 0x54, 0x20, 0x30, 0x31, 0x20, 0x00, 0x2b, 0xf7];

function profile(withRecipe = true): DeviceProfile {
  return {
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box', identity_reply: 'F0 7E 10 06 02 7D xx F7' },
    controls: [],
    triggers: [],
    voices: {},
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
    storage: withRecipe
      ? { routes: [{ type: 'sysex', items: ['sound'], level: 'read', sysex_storage_recipes: { sound: RECIPE } }], item_types: [{ type: 'sound', slots: 4 }] }
      : { routes: [{ type: 'files', items: ['song'], level: 'read', file_storage_recipes: { song: { folder: 'SONGS', file: 'SONG{slot:3}.XML' } } }] },
  };
}

/** Raw text is parsed at once in these tests; sandbox-raw-burst.test.ts checks the deferred parse. */
const now = (fn: () => void) => fn();

/** The page with Test on the device and the sandbox, as App builds it, on a virtual clock. */
function page(p = profile()) {
  const clock = new VirtualClock();
  const scheduler = new Scheduler({ clock, ticks: clock.ticks() });
  let sandbox: SandboxPanel | null = null;
  const test = new TestPanel(new MidiHub({ sysex: true }), p, { scheduler, notice: document.createElement('div'), midi: document.createElement('div'), onChange: () => sandbox?.portsChanged() });
  sandbox = new SandboxPanel(p, { scheduler, ports: () => test.sysexPorts(), openMidi: () => test.chip.open(), channel: () => test.midiChannel, defer: now });
  const el = devicePage(p, { test, sandbox });
  document.body.replaceChildren(el);
  test.chip.test.pick(test.sim.output.name, 'output');
  return { clock, test, sandbox, el, sec: el.querySelector<HTMLElement>('#sec-sandbox')! };
}

/** The sandbox alone, on ports the test gives it. */
function alone(ports: SysexPorts | null, clock: VirtualClock, p = profile()) {
  const sandbox = new SandboxPanel(p, { scheduler: new Scheduler({ clock, ticks: clock.ticks() }), ports: () => ports, openMidi: () => {}, channel: () => 1, defer: now });
  document.body.replaceChildren(sandbox.section);
  return sandbox;
}

const text = (el: Element | null) => el?.textContent ?? '';

describe('SysEx sandbox', () => {
  test('recipe mode shows the filled request, then reads slot 1 from the simulated device: OK, with name and slot', async () => {
    const { clock, test, sandbox, sec } = page();
    expect(text(sec.querySelector('#sbx-request'))).toBe('F0 7D 10 11 00 F7');
    const slot = sec.querySelector<HTMLInputElement>('#sbx-slot')!;
    slot.value = '3';
    slot.dispatchEvent(new Event('input'));
    expect(text(sec.querySelector('#sbx-request'))).toBe('F0 7D 10 11 02 F7');
    slot.value = '1';
    slot.dispatchEvent(new Event('input'));

    sec.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await settle(clock);
    const answer = sec.querySelector('#sbx-recipe-answer')!;
    expect(answer.querySelector('[data-verdict]')!.getAttribute('data-verdict')).toBe('ok');
    expect(text(answer.querySelector('#sbx-name'))).toBe('INIT 01');
    expect(text(answer.querySelector('dd.num'))).toBe('1');
    const msg = answer.querySelector('[aria-label="Message 1"]')!;
    expect(text(msg.querySelector('.msg-head .dim'))).toBe('16 bytes · 5 ms after the request');
    // Two rows of 16 and 0 bytes: one row at offset 0 holding all 16.
    expect([...msg.querySelectorAll('.hex th')].map(text)).toEqual(['0']);
    expect([...msg.querySelectorAll('.hex td span')].map(text).join(' ')).toBe('F0 7D 10 12 00 49 4E 49 54 20 30 31 20 00 2B F7');
    expect(msg.querySelector('[data-checksum]')!.getAttribute('data-checksum')).toBe('ok');
    // The simulated device got the request and nothing else: no write message.
    expect(test.sim.requests.map((r) => Array.from(r.data))).toEqual([[0xf0, 0x7d, 0x10, 0x11, 0x00, 0xf7]]);
    sandbox.dispose();
    test.dispose();
  });

  test('a reply with one wrong byte is marked at its offset with the expected value', async () => {
    const clock = new VirtualClock();
    const wrong = [...SLOT1_DUMP];
    wrong[3] = 0x13;
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [{ match: 'F0 7D 10 11 00 F7', reply: [wrong] }] });
    const sandbox = alone({ output: dev.output, input: dev.input }, clock);
    sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await settle(clock);
    const answer = sandbox.section.querySelector('#sbx-recipe-answer')!;
    expect(answer.querySelector('[data-verdict]')!.getAttribute('data-verdict')).toBe('problem');
    const marks = [...answer.querySelectorAll('mark.miss')];
    expect(marks.map((m) => [m.getAttribute('data-offset'), text(m), m.getAttribute('title')])).toEqual([['3', '13', 'Byte 3: expected 12']]);
    expect([...answer.querySelectorAll('[aria-label="Problems"] li')].map(text)).toEqual(['Message 1, byte 3: got 13, the recipe expects 12.']);
    expect(text(answer.querySelector('#sbx-name'))).toBe('Not decoded: the answer doesn’t fit the recipe');
    sandbox.dispose();
  });

  test('a wrong checksum and too few messages are listed', async () => {
    const clock = new VirtualClock();
    const bad = [...SLOT1_DUMP];
    bad[14] = 0x2c;
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [{ match: 'F0 7D 10 11 00 F7', reply: [bad] }] });
    const p = profile();
    p.storage!.routes![0].sysex_storage_recipes!.sound = { ...RECIPE, messages: 2 };
    const sandbox = alone({ output: dev.output, input: dev.input }, clock, p);
    sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await settle(clock);
    const answer = sandbox.section.querySelector('#sbx-recipe-answer')!;
    expect([...answer.querySelectorAll('[aria-label="Problems"] li')].map(text)).toEqual(['Count: expected 2 messages, got 1.', 'Message 1: wrong checksum.']);
    expect(answer.querySelector('[data-checksum]')!.getAttribute('data-checksum')).toBe('wrong');
    sandbox.dispose();
  });

  test('no answer has its designed state', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [] });
    const sandbox = alone({ output: dev.output, input: dev.input }, clock);
    sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await settle(clock);
    expect(text(sandbox.section.querySelector('#sbx-recipe-answer [data-state="none"] h5'))).toBe('No answer');
    sandbox.dispose();
  });

  test('raw mode: stray bytes are shown and not sent; the Identity Reply comes back with its time', async () => {
    const { clock, test, sandbox, sec } = page();
    const raw = sec.querySelector<HTMLTextAreaElement>('#sbx-raw')!;
    raw.value = '90 3C 64 F0 7E 7F 06 01 F7';
    raw.dispatchEvent(new Event('input'));
    expect(text(sec.querySelector('#sbx-stray'))).toBe('Stray bytes, not sent: 90 3C 64 (3 bytes outside a whole F0 … F7 message).');
    sec.querySelector<HTMLButtonElement>('#sbx-send')!.click();
    await settle(clock);
    expect(test.sim.requests.map((r) => Array.from(r.data))).toEqual([[0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]]);
    const answer = sec.querySelector('#sbx-raw-answer')!;
    // The profile's identity_reply with xx as 00.
    expect([...answer.querySelectorAll('.hex td span')].map(text).join(' ')).toBe('F0 7E 10 06 02 7D 00 F7');
    expect(text(answer.querySelector('.msg-head .dim'))).toBe('8 bytes · 5 ms after the request');

    raw.value = 'F0 7G';
    raw.dispatchEvent(new Event('input'));
    expect(sec.querySelector<HTMLButtonElement>('#sbx-send')!.disabled).toBe(true);
    sandbox.dispose();
    test.dispose();
  });

  test('write mode is off and can’t be switched on; nothing is written', async () => {
    const { clock, test, sandbox, sec } = page();
    const sw = sec.querySelector<HTMLInputElement>('#sbx-write')!;
    expect(sw.disabled).toBe(true);
    expect(sw.getAttribute('role')).toBe('switch');
    sw.click();
    expect(sw.checked).toBe(false);
    expect(text(sec.querySelector('#sbx-write-why'))).toContain('Librarian');
    sec.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await settle(clock);
    // After a read that fits, the write message is shown filled (13 = write), never sent.
    expect(text(sec.querySelector('#sbx-write-msg'))).toBe('F0 7D 10 13 00 49 4E 49 54 20 30 31 20 00 2B F7');
    expect(test.sim.requests.every((r) => r.data[3] !== 0x13)).toBe(true);
    expect(test.sim.requests).toHaveLength(1);
    sandbox.dispose();
    test.dispose();
  });

  test('a device without SysEx recipes says so; raw mode is still there', () => {
    const { test, sandbox, sec } = page(profile(false));
    expect(text(sec.querySelector('#sbx-no-recipes h4.mt-state-heading'))).toBe('No SysEx storage recipes for this device');
    expect(text(sec.querySelector('#sbx-no-recipes'))).toContain('files on a card or drive');
    expect(sec.querySelector('#sbx-read')).toBeNull();
    expect(sec.querySelector<HTMLButtonElement>('#sbx-send')).not.toBeNull();
    sandbox.dispose();
    test.dispose();
  });

  test('without ports it asks for them and sends nothing; a port change aborts the read in flight', async () => {
    const clock = new VirtualClock();
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [{ match: 'F0 7D 10 11 00 F7', reply: [SLOT1_DUMP] }] });
    let ports: SysexPorts | null = null;
    let opened = 0;
    const sandbox = new SandboxPanel(profile(), { scheduler: new Scheduler({ clock, ticks: clock.ticks() }), ports: () => ports, openMidi: () => opened++, channel: () => 1 });
    document.body.replaceChildren(sandbox.section);
    const card = sandbox.section.querySelector('.sbx-ports section.mt-state')!;
    expect(text(card.querySelector('h4'))).toBe('Choose the ports first');
    expect(text(card.querySelector('p'))).toBe('Choose an output and an input for replies under MIDI in the top bar; the sandbox sends and listens through them.');
    expect(sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.title).toBe('Choose an output and an input under MIDI in the top bar first');
    // The card's action opens the MIDI popover, where the ports are.
    const choose = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Choose ports')!;
    choose.click();
    expect(opened).toBe(1);
    expect(sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.disabled).toBe(true);

    ports = { output: dev.output, input: dev.input };
    sandbox.portsChanged();
    expect(sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.disabled).toBe(false);
    sandbox.section.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await step(clock, 0);
    ports = null;
    sandbox.portsChanged();
    await settle(clock);
    // The reply arrived on the old port after the change: nothing is drawn for it, and the summary says why.
    expect(text(sandbox.section.querySelector('[aria-label="Recipe answer"]'))).toBe('Stopped: the ports changed.');
    expect(text(sandbox.section.querySelector('#sbx-recipe-answer'))).toBe('');
    expect(dev.requests).toHaveLength(1);
    sandbox.dispose();
  });

  test('the answer summary is one line in the live region; the hex tables sit outside it, labelled per message', async () => {
    const { clock, test, sandbox, sec } = page();
    sec.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await settle(clock);
    const summary = sec.querySelector('[aria-label="Recipe answer"]')!;
    expect(text(summary)).toBe('Fits the recipe · 1 message · no problems');
    expect(summary.querySelector('table')).toBeNull();
    expect(sec.querySelector('#sbx-recipe-answer table')!.getAttribute('aria-label')).toBe('Message 1 of 1, 16 bytes');
    sandbox.dispose();
    test.dispose();
  });

  test('a typed write is refused in raw mode and only the rest is sent', async () => {
    const { clock, test, sandbox, sec } = page();
    const raw = sec.querySelector<HTMLTextAreaElement>('#sbx-raw')!;
    // The slot 1 write (13) with the simulated item, then the slot 1 request.
    raw.value = 'F0 7D 10 13 00 49 4E 49 54 20 30 31 20 00 2B F7 F0 7D 10 11 00 F7';
    raw.dispatchEvent(new Event('input'));
    expect([...sec.querySelectorAll('.sbx-refused')].map(text)).toEqual(['Write message, not sent: F0 7D 10 13 00 49 4E 49 54 20 30 31 20 00 2B F7 (write mode is off).']);
    sec.querySelector<HTMLButtonElement>('#sbx-send')!.click();
    await settle(clock);
    expect(test.sim.requests.map((r) => Array.from(r.data))).toEqual([[0xf0, 0x7d, 0x10, 0x11, 0x00, 0xf7]]);
    sandbox.dispose();
    test.dispose();
  });

  test('without a device id in the profile the field starts empty and the request waits for one', () => {
    const p = profile();
    p.identity = { ...p.identity, identity_reply: 'F0 7E xx 06 02 7D xx F7' };
    const { test, sandbox, sec } = page(p);
    const dev = sec.querySelector<HTMLInputElement>('#sbx-device')!;
    expect(dev.value).toBe('');
    expect(sec.querySelector<HTMLButtonElement>('#sbx-read')!.disabled).toBe(true);
    dev.value = '10';
    dev.dispatchEvent(new Event('input'));
    expect(text(sec.querySelector('#sbx-request'))).toBe('F0 7D 10 11 00 F7');
    expect(sec.querySelector<HTMLButtonElement>('#sbx-read')!.disabled).toBe(false);
    sandbox.dispose();
    test.dispose();
  });

  test('a big answer draws its first 4096 bytes and says how many more there are', async () => {
    const clock = new VirtualClock();
    // F0, 4998 data bytes, F7: 5000 bytes, so 904 are not drawn.
    const big = [0xf0, ...Array<number>(4998).fill(0x01), 0xf7];
    const dev = createSysexDevice({ clock, sysex: true, writable: false, rules: [{ match: 'F0 7D 01 F7', reply: [big] }] });
    const sandbox = alone({ output: dev.output, input: dev.input }, clock);
    const raw = sandbox.section.querySelector<HTMLTextAreaElement>('#sbx-raw')!;
    raw.value = 'F0 7D 01 F7';
    raw.dispatchEvent(new Event('input'));
    sandbox.section.querySelector<HTMLButtonElement>('#sbx-send')!.click();
    await settle(clock);
    const answer = sandbox.section.querySelector('#sbx-raw-answer')!;
    expect(answer.querySelectorAll('.hex td span').length).toBe(4096);
    expect(text(answer.querySelector('.sbx-hidden'))).toBe('Only the first 4096 bytes of this answer are drawn; 904 more bytes not drawn.');
    sandbox.dispose();
  });

  test('while an exchange runs both Send buttons are disabled; Stop ends it and the other mode can send', async () => {
    const { clock, test, sandbox, sec } = page();
    const read = sec.querySelector<HTMLButtonElement>('#sbx-read')!;
    const send = sec.querySelector<HTMLButtonElement>('#sbx-send')!;
    const raw = sec.querySelector<HTMLTextAreaElement>('#sbx-raw')!;
    raw.value = 'F0 7E 7F 06 01 F7';
    raw.dispatchEvent(new Event('input'));
    read.click();
    await step(clock, 0);
    expect([read.disabled, send.disabled, sec.querySelector<HTMLButtonElement>('#sbx-read-stop')!.hidden]).toEqual([true, true, false]);
    sec.querySelector<HTMLButtonElement>('#sbx-read-stop')!.click();
    expect(text(sec.querySelector('[aria-label="Recipe answer"]'))).toBe('Stopped.');
    expect([read.disabled, send.disabled]).toEqual([false, false]);
    send.click();
    await settle(clock);
    // The stopped request had already gone out: its dump still arrives on the line, so raw mode shows it too.
    expect(text(sec.querySelector('[aria-label="Raw answer"]'))).toBe('1 message sent · 2 replies');
    // The stopped read never shows a late answer.
    expect(text(sec.querySelector('[aria-label="Recipe answer"]'))).toBe('Stopped.');
    sandbox.dispose();
    test.dispose();
  });

  test('changing the recipe stops a read in flight', async () => {
    const p = profile();
    p.storage!.routes![0].sysex_storage_recipes!.kit = { ...RECIPE, request: 'F0 7D {device} 21 {slot} F7', response: 'F0 7D {device} 22 {slot} {data} {checksum} F7', write: undefined };
    p.storage!.routes![0].items.push('kit');
    const { clock, test, sandbox, sec } = page(p);
    sec.querySelector<HTMLButtonElement>('#sbx-read')!.click();
    await step(clock, 0);
    const sel = sec.querySelector<HTMLSelectElement>('#sbx-recipe')!;
    sel.value = '0:kit';
    sel.dispatchEvent(new Event('change'));
    await settle(clock);
    expect(text(sec.querySelector('[aria-label="Recipe answer"]'))).toBe('Stopped: the recipe changed.');
    expect(text(sec.querySelector('#sbx-recipe-answer'))).toBe('');
    expect(text(sec.querySelector('#sbx-request'))).toBe('F0 7D 10 21 00 F7');
    sandbox.dispose();
    test.dispose();
  });

  test('focus on Send moves to Stop while waiting, and back to Send when the exchange ends or is stopped', async () => {
    const { clock, test, sandbox, sec } = page();
    const read = sec.querySelector<HTMLButtonElement>('#sbx-read')!;
    const stop = sec.querySelector<HTMLButtonElement>('#sbx-read-stop')!;
    read.focus();
    read.click();
    expect(document.activeElement).toBe(stop);
    await settle(clock);
    expect(stop.hidden).toBe(true);
    expect(document.activeElement).toBe(read);

    read.click();
    expect(document.activeElement).toBe(stop);
    stop.click();
    expect(document.activeElement).toBe(read);
    sandbox.dispose();
    test.dispose();
  });

  test('without a device id in the profile, the simulated data note names the id the simulated device answers to', () => {
    const p = profile();
    p.identity = { ...p.identity, identity_reply: undefined };
    const { test, sandbox, sec } = page(p);
    // Core's simulated device answers to 10H by default (packages/core/src/simulated/sysex.ts, deviceId).
    expect(text(sec.querySelector('.sim-note'))).toContain('answers to device id 10, core’s simulated default.');
    sandbox.dispose();
    test.dispose();
  });
});
