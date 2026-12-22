// @vitest-environment jsdom
/**
 * The Devices screen's start card (ui-conventions §3.8, decisions in #239): above the Devices table while it lists no
 * real device, gone when one is plugged in, back when it goes. The whole page in jsdom (no Web MIDI, so the hub is
 * 'unsupported'); a real device is a hardware port added to the page's hub. Expected texts by hand.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { VirtualClock, type MidiOutputPort } from '@miditools/core';
import { noticeBar } from '@miditools/ui';
import { installFakeIndexedDB } from '../../../tests/fake-indexeddb';
import { App } from '../src/app';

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

let app: App | null = null;
afterEach(() => {
  app?.dispose();
  app = null;
  document.body.replaceChildren();
  location.hash = '';
});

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

    const card = startCard()!;
    expect(card).not.toBeNull();
    expect(card.querySelector('.mt-state-heading')!.textContent).toBe('Back up what is stored in your devices.');
    expect([...card.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Click Use MIDI devices and allow MIDI with SysEx when the browser asks.',
      'Open a device and click Back up everything.',
      'Find every backup under Library.',
    ]);
    // jsdom has no Web MIDI: only the demo synth; Use MIDI devices is offered only until access is granted, where it can be.
    expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Open the demo synth']);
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
    a['hub'].add(realSynth);
    location.hash = '#/library';
    await flush();
    expect(startCard()).toBeNull();
    const getStarted = () => {
      a.keys.test.open();
      [...document.querySelectorAll<HTMLButtonElement>('.mt-keys button')].find((b) => b.textContent === 'Getting started')!.click();
    };
    getStarted();
    await flush();
    expect(location.hash).toBe('#/');
    expect(a.keys.test.isOpen()).toBe(false);
    const card = startCard()!;
    expect(card).not.toBeNull();
    expect(document.querySelector('table.devices')!.textContent).toContain('Real Synth');
    expect(document.activeElement).toBe(card.querySelector('.mt-state-heading'));
    // Asked again on the Devices screen itself: the same card, focus back on its heading.
    (document.querySelector('#card-device') as HTMLElement).focus();
    getStarted();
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
