// @vitest-environment jsdom
/** The start card and the notices, as the App derives them from its state (ui-conventions §3.7, §3.8). */
import { expect, onTestFinished, test, vi } from 'vitest';
import { writeMidiFile } from '@miditools/core';
import { mountAppShell, noMidiDevicesCard, noticeBar, refusedNotice, registerKeys, type AppShell, type KeyDef, type Keys, type StateCard } from '@miditools/ui';

// The refusal's id is packages/ui's; the unplugged ids are the Analyzer's own, one per port.
const REFUSED = refusedNotice({ error: '', request: async () => 'idle' }).id;

type TestApp = {
  shell: AppShell;
  keys: Keys;
  keyDefs(): KeyDef[];
  startCard: StateCard;
  el: { dash: HTMLElement };
  openMenu: { open(): void; pick(): void; refresh(): void };
  inputs: { hub: object };
  chip: object;
  takeWaitsForMidi: boolean;
  onMidiChange(sel: object): void;
  transport: string;
  startedAt: number;
  lastMessage: number;
  lastClock: Map<string, number>;
  renderBar(): void;
  openBytes(name: string, data: Uint8Array): void;
};

/** An App without init (no timers, no MIDI, no worker), in a shell of its own that goes when the test ends. */
async function app(): Promise<TestApp> {
  onTestFinished(() => void vi.unstubAllGlobals());
  vi.stubGlobal('Worker', class { postMessage() {} });
  const { App } = await import('../src/ui/app');
  const a = new App() as unknown as TestApp;
  const shell = mountAppShell(document.createElement('div'), { tool: 'analyzer', main: { name: 'Dashboard' }, toolbar: true });
  a.shell = shell;
  a.keys = registerKeys({ tool: 'analyzer', shell, keys: a.keyDefs() });
  onTestFinished(() => {
    a.keys.dispose();
    shell.dispose();
  });
  return a;
}

/**
 * Stands in for what the browser's MIDI access and the MIDI chip report: the hub's status, the input the chip says
 * is unplugged, and whether Record was pressed with no input before this answer.
 */
function midi(a: TestApp, status: string, unplugged: string | null = null, takeWaited = false) {
  Object.defineProperty(a.inputs.hub, 'status', { configurable: true, get: () => status });
  Object.defineProperty(a.inputs.hub, 'error', { configurable: true, get: () => '' });
  const sel = { state: 'none', inputs: [], output: null, unplugged: unplugged ? { name: unplugged, direction: 'input' } : null };
  a.chip = { selection: () => sel };
  if (takeWaited) a.takeWaitsForMidi = true;
  a.onMidiChange(sel);
}

const oneNote = () =>
  writeMidiFile({
    format: 0,
    division: { ppq: 480 },
    tracks: [{ events: [{ tick: 0, ev: { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100 } }, { tick: 480, ev: { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 0 } }], end: 480 }],
    chunks: [],
  });

test('the start card shows before anything plays, and goes once a file is opened', async () => {
  const a = await app();
  midi(a, 'idle');
  a.renderBar();
  expect(a.el.dash.contains(a.startCard.el)).toBe(true);
  expect(a.startCard.test.read()).toEqual({
    heading: 'Play something, see what it is.',
    lines: [],
    checks: [],
    steps: [
      'Tick your keyboard or sequencer under Inputs in MIDI at the top right.',
      'Press Record (R) and play: tempo, key and chords show as you go.',
    ],
    buttons: [
      { label: 'Try the demo sequencer', primary: true, disabled: false },
      { label: 'Open a MIDI file…', primary: false, disabled: false },
    ],
    link: 'Use your own device',
    note: 'You can also drop a .mid file anywhere on this page.',
  });
  // No notice while nothing is wrong: the card is the only state shown.
  expect(noticeBar(a.shell.notice).current()).toBeNull();

  // Open a MIDI file… goes straight to the file dialog, not through the Open… menu.
  const open = vi.fn();
  const pick = vi.fn();
  a.openMenu = { open, pick, refresh: () => {} };
  a.startCard.card.querySelectorAll<HTMLButtonElement>('.mt-state-actions button')[1].click();
  expect(pick).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();

  a.openBytes('one.mid', oneNote());
  expect(a.el.dash.contains(a.startCard.el)).toBe(false);
});

test('granted with no MIDI device, the card is the shared no-devices card with the same buttons', async () => {
  const a = await app();
  midi(a, 'ready');
  a.renderBar();
  const read = a.startCard.test.read();
  expect(read.heading).toBe(noMidiDevicesCard().heading);
  expect(read.buttons.map((b) => b.label)).toEqual(['Try the demo sequencer', 'Open a MIDI file…']);
  expect(read.link).toBe('Use your own device');
  expect(read.note).toBe('You can also drop a .mid file anywhere on this page.');
  expect(noticeBar(a.shell.notice).current()).toBeNull();
});

test('one notice: the newest state wins, an ended one gives way to the one before, a dismissed one stays away', async () => {
  const a = await app();
  const bar = noticeBar(a.shell.notice);
  midi(a, 'denied', null, true);
  expect(bar.current()).toBe(REFUSED);
  expect(bar.test.read()!.actions).toEqual(['Ask again']);

  midi(a, 'denied', 'MicroFreak');
  a.renderBar();
  expect(bar.current()).toBe('unplugged:MicroFreak');
  expect(bar.test.read()!.text).toBe('The other inputs keep running; it rejoins when you plug it back in.');
  expect(a.shell.notice.querySelectorAll('.mt-notice')).toHaveLength(1);

  midi(a, 'denied');
  a.renderBar();
  expect(bar.current()).toBe(REFUSED);

  bar.test.dismiss();
  a.renderBar();
  expect(bar.current()).toBeNull();
  // The refusal ended and came back while a take waited: news again.
  midi(a, 'idle');
  midi(a, 'denied', null, true);
  expect(bar.current()).toBe(REFUSED);
});

test('the unplugged notice names the input the chip says is unplugged; the next one is news of its own', async () => {
  const a = await app();
  const bar = noticeBar(a.shell.notice);
  midi(a, 'ready', 'MicroFreak');
  expect(bar.current()).toBe('unplugged:MicroFreak');
  // MicroFreak is back; the chip now names Digitone, also unplugged.
  midi(a, 'ready', 'Digitone');
  expect(bar.current()).toBe('unplugged:Digitone');
  midi(a, 'ready');
  expect(bar.current()).toBeNull();
});

test('a refusal with no take waiting shows in the chip only: no notice (ui-conventions §3.7)', async () => {
  const a = await app();
  midi(a, 'denied');
  expect(noticeBar(a.shell.notice).current()).toBeNull();
});

test('Ask again refused once more: the notice comes back while the take still waits for MIDI', async () => {
  const a = await app();
  const bar = noticeBar(a.shell.notice);
  midi(a, 'denied', null, true);
  expect(bar.current()).toBe(REFUSED);
  // Ask again: the browser is asked, and refuses again.
  midi(a, 'requesting');
  expect(bar.current()).toBeNull();
  midi(a, 'denied');
  expect(bar.current()).toBe(REFUSED);
});

test('a dismissed refusal stays away while it lasts, also after another notice came and went', async () => {
  const a = await app();
  const bar = noticeBar(a.shell.notice);
  midi(a, 'denied', null, true);
  expect(bar.current()).toBe(REFUSED);
  bar.test.dismiss();
  a.renderBar();
  expect(bar.current()).toBeNull();
  midi(a, 'denied', 'MicroFreak');
  expect(bar.current()).toBe('unplugged:MicroFreak');
  midi(a, 'denied');
  expect(bar.current()).toBeNull();
});

test('while recording: nothing coming in, then clock lost; Clock back. goes to the status bar', async () => {
  const a = await app();
  const bar = noticeBar(a.shell.notice);
  midi(a, 'idle');
  // The test's own clock: a fresh process can be under 4 s old, where now - 4000 would be before time began.
  let now = 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  onTestFinished(() => void vi.restoreAllMocks());
  a.transport = 'recording';
  a.startedAt = now - 4000;
  a.lastMessage = 0;
  a.renderBar();
  expect(bar.current()).toBe('nothing-coming-in');
  expect(a.el.dash.contains(a.startCard.el)).toBe(false);

  a.startedAt = now;
  a.lastMessage = now;
  a.lastClock.set('demo', now - 1000);
  a.renderBar();
  expect(bar.current()).toBe('clock-lost');
  expect(bar.test.read()!.text).toMatch(/ Tempo is estimated from the notes until it comes back\.$/);

  now += 10;
  a.lastClock.set('demo', now);
  a.renderBar();
  expect(bar.current()).toBeNull();
  expect(a.shell.test.status().text).toBe('Clock back.');
});
