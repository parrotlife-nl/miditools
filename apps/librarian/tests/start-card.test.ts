// @vitest-environment jsdom
/**
 * The Devices screen's start card (ui-conventions §3.8, decisions in #239): above the Devices table while it lists no
 * real device, gone when one is plugged in, back when it goes. The whole page in jsdom, which has no Web MIDI, so the
 * hub is 'unsupported' unless a test sets another status, as the browser would (asIn); a real device is a hardware
 * port added to the page's hub. Expected texts by hand.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { simulatedDeviceFor, VirtualClock, type MidiInputPort, type MidiOutputPort } from '@miditools/core';
import { noticeBar } from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { App } from '../src/app';
import { DEMO_DEVICE_ID, DEMO_PROFILE, demoPrograms } from '../src/demo';

const flush = async () => {
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
};

/** An output the browser would list for a cable to a real synth, with no input of its name (nothing to identify). */
const realSynth: MidiOutputPort = {
  id: 'hw-1',
  name: 'Real Synth',
  manufacturer: 'Acme',
  kind: 'hardware',
  direction: 'output',
  state: 'connected',
  send: () => {},
  clear: () => true,
};

/** The MIDI in of a real synth on a cable, as the browser would list it once access is given. */
const realIn = (id: string, name: string): MidiInputPort => ({
  id,
  name,
  manufacturer: 'Acme',
  kind: 'hardware',
  direction: 'input',
  state: 'connected',
  addListener: () => () => {},
});

/** A port as the browser lists it (kind hardware), passing everything to `port`. */
function hardware<P extends MidiInputPort | MidiOutputPort>(port: P, id: string): P {
  return new Proxy(port, {
    get: (t, k) => {
      if (k === 'kind') return 'hardware';
      if (k === 'id') return id;
      const v = Reflect.get(t, k, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

/** The hub's status as a browser would leave it ('idle': Web MIDI, nothing asked yet), and the Devices screen drawn for it. */
async function asIn(a: App, status: 'idle' | 'denied' | 'ready'): Promise<void> {
  a['hub'].status = status;
  a['renderDevices']();
  await flush();
}

let app: App | null = null;
afterEach(() => {
  app?.dispose();
  app = null;
  document.body.replaceChildren();
  location.hash = '';
});

const steps = () => [...startCard()!.querySelectorAll('ol li')].map((li) => li.textContent);
const buttons = (card: HTMLElement) => [...card.querySelectorAll('button')].map((b) => b.textContent);
/** The heading of every state card on the page, in order. */
const cardHeadings = () => [...document.querySelectorAll('.mt-state-heading')].map((e) => e.textContent);
const getStarted = (a: App) => {
  a.keys.test.open();
  [...document.querySelectorAll<HTMLButtonElement>('.mt-keys button')].find((b) => b.textContent === 'Getting started')!.click();
};

const startCard = () => document.querySelector<HTMLElement>('#start-card');

function start(): App {
  installFakeIndexedDB();
  const root = document.createElement('div');
  document.body.append(root);
  app = new App(new VirtualClock());
  app.init(root);
  return app;
}

/** Moves the app's virtual clock until `done()` holds (the demo synth answers on it); now and then lets queued tasks run. */
async function until(clock: VirtualClock, done: () => boolean, maxMs = 100_000) {
  for (let t = 0; t < maxMs && !done(); t++) {
    await flush();
    if (t % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    clock.advance(1);
  }
  await flush();
  if (!done()) throw new Error('never happened');
}

describe('the start card', () => {
  test('shows on a cold start with its heading and three steps; hides when a real device appears and returns when it goes', async () => {
    installFakeIndexedDB();
    const root = document.createElement('div');
    document.body.append(root);
    app = new App(new VirtualClock());
    app.init(root);
    await flush();
    await asIn(app, 'idle');

    const card = startCard()!;
    expect(card).not.toBeNull();
    expect(card.querySelector('.mt-state-heading')!.textContent).toBe('Back up what is stored in your devices.');
    // Core's numbered steps: an ol.
    expect(steps()).toEqual([
      'Click Use MIDI devices, then Use MIDI devices in the popover, and allow MIDI with SysEx when the browser asks.',
      'Open a device and click Back up everything.',
      'Find every backup under Library.',
    ]);
    expect(buttons(card)).toEqual(['Open the demo synth', 'Use MIDI devices']);
    // Above the Devices table.
    const table = document.querySelector('table.devices')!;
    expect(card.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    app['hub'].add(realSynth);
    await flush();
    expect(document.querySelector('table.devices')!.textContent).toContain('Real Synth');
    expect(startCard()).toBeNull();

    app['hub'].remove(realSynth);
    await flush();
    expect(document.querySelector('table.devices')!.textContent).not.toContain('Real Synth');
    expect(startCard()!.querySelector('.mt-state-heading')!.textContent).toBe('Back up what is stored in your devices.');
  });

  test('its first step is true in each state: a refusal says Ask again; with access given there is no button to name', async () => {
    const a = start();
    await flush();
    await asIn(a, 'denied');
    expect(steps()).toEqual([
      'Click Use MIDI devices, allow MIDI with SysEx for this site at the icon left of the address bar, then press Ask again.',
      'Open a device and click Back up everything.',
      'Find every backup under Library.',
    ]);
    expect(buttons(startCard()!)).toEqual(['Open the demo synth', 'Use MIDI devices']);
    await asIn(a, 'ready');
    expect(steps()).toEqual(['Find your device in the Devices table; if it isn’t there, plug it in and switch it on.', 'Open a device and click Back up everything.', 'Find every backup under Library.']);
    expect(buttons(startCard()!)).toEqual(['Open the demo synth']);
    // Getting started with a real device already listed: the same step, still true.
    a['hub'].add(realSynth);
    await flush();
    getStarted(a);
    await flush();
    expect(steps()[0]).toBe('Find your device in the Devices table; if it isn’t there, plug it in and switch it on.');
    a['hub'].remove(realSynth);
  });

  test.todo('while the browser is asking (requesting), the popover’s button reads Asking…, so step 1’s “then Use MIDI devices in the popover” is briefly untrue');
  test.todo('after Firefox’s refusal with no device, the popover says to connect it and restart Firefox before Ask again, so step 1’s address-bar wording doesn’t fit');

  test('without Web MIDI the Devices screen shows one card, no Web MIDI, with the demo synth’s button', async () => {
    const a = start();
    await flush();
    // ui-conventions §3.7: one card at a time. Without Web MIDI the start card's first step can't be done.
    expect(cardHeadings()).toEqual(['Web MIDI is not available in this browser']);
    expect(startCard()).toBeNull();
    const card = document.querySelector<HTMLElement>('#no-web-midi')!;
    // It never changes: no live region (Core's role is for a card that changes with no action of the user's).
    expect(card.parentElement!.hasAttribute('role')).toBe(false);
    expect(buttons(card)).toEqual(['Open the demo synth']);
    expect(card.querySelector('button')!.classList.contains('primary')).toBe(true);
    // A port change draws the screen again: still the one card, the same element.
    a['hub'].add(realSynth);
    await flush();
    expect(cardHeadings()).toEqual(['Web MIDI is not available in this browser']);
    expect(document.querySelector('#no-web-midi')).toBe(card);
    a['hub'].remove(realSynth);
    await flush();
    // Getting started shows the card in the start card's place, focus on its heading.
    location.hash = '#/library';
    await flush();
    getStarted(a);
    await flush();
    expect(location.hash).toBe('#/');
    expect(cardHeadings()).toEqual(['Web MIDI is not available in this browser']);
    expect(document.activeElement).toBe(document.querySelector('#no-web-midi .mt-state-heading'));
    card.querySelector('button')!.click();
    await flush();
    expect(location.hash).toBe('#/device/demo');
  });

  test('no dashed state box is left on the Devices screen', async () => {
    installFakeIndexedDB();
    const root = document.createElement('div');
    document.body.append(root);
    app = new App(new VirtualClock());
    app.init(root);
    await flush();
    expect(document.querySelectorAll('.midi-state')).toHaveLength(0);
    // The Web MIDI box is the shared card, a section under the Devices heading.
    const box = [...document.querySelectorAll('.mt-state')].find((s) => s.textContent!.startsWith('Web MIDI is not available in this browser'));
    expect(box).toBeTruthy();
    // The shared no-Web-MIDI wording (ui-conventions §3.2, §3.7), with what still works in the Librarian.
    expect([...box!.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Safari and iPhone/iPad have no Web MIDI. Open this page in Chrome, Edge or Firefox to use your devices.',
      'The demo synth and the library work here.',
    ]);
    // The MIDI chip in the app bar says so too, and its popover has no permission button to press.
    expect(app.chip.test.chipText()).toBe('No Web MIDI here');
    expect(app.chip.test.heading()).toBe('Web MIDI is not available in this browser');
    expect(app.chip.test.button()).toBeNull();
  });

  test('a control that had the keyboard keeps it when the Devices screen is drawn again for a port change', async () => {
    const a = start();
    await flush();
    const pick = document.querySelector<HTMLSelectElement>('#card-device')!;
    pick.focus();
    a['hub'].add(realSynth);
    await flush();
    // Drawn anew: another element, the same control.
    expect(document.querySelector('#card-device')).not.toBe(pick);
    expect(document.activeElement).toBe(document.querySelector('#card-device'));
    const open = document.querySelector<HTMLElement>('a[aria-label="Open Demo FM (simulated)"]')!;
    open.focus();
    a['hub'].remove(realSynth);
    await flush();
    expect(document.activeElement).toBe(document.querySelector('a[aria-label="Open Demo FM (simulated)"]'));
    expect(document.activeElement).not.toBe(open);
  });
});

describe('Getting started in the keys overlay', () => {
  test('with a real device listed, it shows the start card on the Devices screen, focus on its heading, until another screen opens', async () => {
    const a = start();
    await asIn(a, 'idle');
    a['hub'].add(realSynth);
    location.hash = '#/library';
    await flush();
    expect(startCard()).toBeNull();
    getStarted(a);
    await flush();
    expect(location.hash).toBe('#/');
    expect(a.keys.test.isOpen()).toBe(false);
    const card = startCard()!;
    expect(card).not.toBeNull();
    expect(document.querySelector('table.devices')!.textContent).toContain('Real Synth');
    expect(document.activeElement).toBe(card.querySelector('.mt-state-heading'));
    // Asked again on the Devices screen itself: the same card, focus back on its heading.
    (document.querySelector('#card-device') as HTMLElement).focus();
    getStarted(a);
    await flush();
    expect(document.activeElement).toBe(startCard()!.querySelector('.mt-state-heading'));
    // Another screen and back: with a real device listed the card is gone again.
    location.hash = '#/library';
    await flush();
    location.hash = '#/';
    await flush();
    expect(startCard()).toBeNull();
    a['hub'].remove(realSynth);
  });
});

describe('the unplugged notice', () => {
  test('unplugging the demo synth on its idle page shows the notice; plugging it back in clears it', async () => {
    const a = start();
    location.hash = '#/device/demo';
    await until(a.clock as VirtualClock, () => !!document.querySelector('fieldset.bank'));
    a.demoUnplug();
    await flush();
    const bar = noticeBar(a.shell.notice);
    expect(bar.test.read()).toEqual({ id: 'unplugged', kind: 'problem', state: 'Demo synth (simulated) was unplugged.', text: 'Plug it back in and open it again from the Devices screen.', actions: [] });
    // Back in: the same ports, connected again.
    a.demo.output.state = 'connected';
    a.demo.input.state = 'connected';
    a['hub'].add(a.demo.output);
    a['hub'].add(a.demo.input);
    await flush();
    expect(bar.current()).toBeNull();
  });
});

describe('the MIDI chip', () => {
  test('names the real input in use and counts two; an unplug on its device page counts down, says so, and ends at No MIDI device', async () => {
    const a = start();
    await flush();
    const hub = a['hub'];
    // jsdom has no Web MIDI: the hub is told access was given, as a granted request leaves it.
    hub.status = 'ready';
    // The published profiles, as the network would give them: the demo synth's, so a real one like it is recognised.
    a['profiles'] = Promise.resolve([DEMO_PROFILE]);
    // A real synth on a cable: a device that answers like the demo synth, behind ports the browser would list.
    const synth = simulatedDeviceFor(DEMO_PROFILE, demoPrograms(), { clock: a.clock, writable: false, deviceId: DEMO_DEVICE_ID, name: 'Real Synth', sysex: true });
    const synthIn = hardware(synth.input, 'hw-in-1');
    const synthOut = hardware(synth.output, 'hw-out-1');
    const other = realIn('hw-in-2', 'Second Synth');
    // In first: the Librarian pairs an output with the input already listed.
    hub.add(synthIn);
    hub.add(synthOut);
    await flush();
    expect(a.chip.test.chipText()).toBe('Real Synth');
    expect(a.chip.test.dot()).toBe('data');
    hub.add(other);
    await flush();
    expect(a.chip.test.chipText()).toBe('2 inputs');

    // Recognised by its Identity Reply, then opened.
    await until(a.clock as VirtualClock, () => !!document.querySelector('a[aria-label="Open Real Synth"]'));
    location.hash = `#/device/${encodeURIComponent('port:hw-out-1')}`;
    await until(a.clock as VirtualClock, () => !!document.querySelector('fieldset.bank'));

    // Pulled out while its page is open: one input left, and the notice names the device.
    hub.remove(synthIn);
    hub.remove(synthOut);
    await flush();
    expect(a.chip.test.chipText()).toBe('Second Synth');
    // The device screen names it too: its heading stays, with the unplugged card under it.
    expect(document.querySelector('main h2')!.textContent).toBe('Real Synth');
    expect([...document.querySelectorAll('main .mt-state-heading')].map((e) => e.textContent)).toContain('Device unplugged');
    expect(noticeBar(a.shell.notice).test.read()).toEqual({ id: 'unplugged', kind: 'problem', state: 'Real Synth was unplugged.', text: 'Plug it back in and open it again from the Devices screen.', actions: [] });

    hub.remove(other);
    await flush();
    expect(a.chip.test.chipText()).toBe('No MIDI device');
    expect(a.chip.test.dot()).toBeNull();
    expect(a.chip.test.panel()).toBe('no-devices');
  });
});
