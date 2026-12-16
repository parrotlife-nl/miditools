// @vitest-environment jsdom
/**
 * The Devices screen's start card (ui-conventions §3.8, decisions in #239): above the Devices table while it lists no
 * real device, gone when one is plugged in, back when it goes. The whole page in jsdom (no Web MIDI, so the hub is
 * 'unsupported'); a real device is a hardware port added to the page's hub. Expected texts by hand.
 */
import { afterEach, describe, expect, test } from 'vitest';
import type { MidiOutputPort } from '@miditools/core';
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

describe('the start card', () => {
  test('shows on a cold start with its heading and three steps; hides when a real device appears and returns when it goes', async () => {
    installFakeIndexedDB();
    const root = document.createElement('div');
    document.body.append(root);
    app = new App();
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
    // jsdom has no Web MIDI: only the demo synth; Use MIDI devices is offered only while the hub is idle.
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
    app = new App();
    app.init(root);
    await flush();
    expect(document.querySelectorAll('.midi-state')).toHaveLength(0);
    // The Web MIDI box is the shared card, a section under the Devices heading.
    const box = [...document.querySelectorAll('.mt-state')].find((s) => s.textContent!.startsWith('Web MIDI is not available in this browser'));
    expect(box).toBeTruthy();
  });
});
