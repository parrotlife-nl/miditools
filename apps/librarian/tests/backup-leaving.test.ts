// @vitest-environment jsdom
/**
 * A device or folder backup blocks leaving from its start to its result (PM ruling, #7): what Ctx.blockLeaving is
 * asked, and when. The save and the making of the backup are held by gates here, so a test can act between the end
 * of the reading (Stop gone) and the result. Runs in virtual time on core's simulated device.
 */
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { describe, expect, test, vi } from 'vitest';
import { simulatedDeviceFor, VirtualClock, type TreeFile } from '@miditools/core';
import { CardView } from '../src/card-view';
import type { Ctx, Device } from '../src/common';
import { DeviceView } from '../src/device-view';
import { programs, testProfile } from './helpers';

// jsdom's Blob can't stream, which the folder backup hashes from: Node's Blob and File stand in, as in card-view.test.
Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });

/** Open gates let everything through; a held one waits until opened. `throwRun` makes the folder read throw. */
const gates = vi.hoisted(() => {
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open, reached: false };
  };
  return { gate, save: null as ReturnType<typeof gate> | null, make: null as ReturnType<typeof gate> | null, saves: 0, throwRun: false };
});
vi.mock('../src/library', async (orig) => ({
  ...(await orig<typeof import('../src/library')>()),
  saveBackup: async () => {
    gates.saves++;
    const g = gates.save;
    if (g) {
      g.reached = true;
      await g.p;
    }
    return `saved-${gates.saves}`;
  },
}));
vi.mock('../src/mtlib', async (orig) => {
  const m = await orig<typeof import('../src/mtlib')>();
  return {
    ...m,
    makeBackup: async (...a: Parameters<typeof m.makeBackup>) => {
      const g = gates.make;
      if (g) {
        g.reached = true;
        await g.p;
      }
      return m.makeBackup(...a);
    },
  };
});
vi.mock('../src/folder-backup', async (orig) => {
  const m = await orig<typeof import('../src/folder-backup')>();
  return { ...m, backUpFolder: (...a: Parameters<typeof m.backUpFolder>) => (gates.throwRun ? Promise.reject(new Error('the card went away')) : m.backUpFolder(...a)) };
});

const RUNNING = 'A backup is running: stop it first.';
const SAVING = 'A backup is being saved: wait for it to finish.';

function reset() {
  gates.save = null;
  gates.make = null;
  gates.saves = 0;
  gates.throwRun = false;
}

/** A ctx that records every blockLeaving call; the rest is what the screens ask for. */
function ctxFor(clock: VirtualClock, device?: Device) {
  const leaving: (string | null)[] = [];
  const ctx = {
    clock,
    go: () => {},
    library: async () => [],
    profileFor: async () => device?.profile ?? null,
    exportBackup: async () => {},
    exportAll: async () => {},
    replyTimeoutMs: () => undefined,
    isConnected: () => true,
    onPortsChange: () => () => {},
    devices: () => (device ? [device] : []),
    exportReminder: () => document.createElement('div'),
    blockLeaving: (m: string | null) => void leaving.push(m),
    notify: () => {},
    clearNotice: () => {},
  } as unknown as Ctx;
  return { ctx, leaving };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
/** Moves virtual time until `done()` holds, letting real tasks run now and then (WebCrypto works off the page). */
async function until(clock: VirtualClock, done: () => boolean, maxMs = 100_000) {
  for (let t = 0; t < maxMs && !done(); t++) {
    await flush();
    if (t % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    clock.advance(1);
  }
  await flush();
  if (!done()) throw new Error('never happened');
}
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;

async function deviceScreen() {
  reset();
  const clock = new VirtualClock();
  const profile = testProfile(8);
  const dev = simulatedDeviceFor(profile, { program: programs(8) }, { clock, sysex: true, writable: false });
  const device: Device = { key: 't', name: 'Testbox', ports: { input: dev.input, output: dev.output }, output: dev.output, simulated: true, state: 'found', profile, deviceId: 0x10 };
  const { ctx, leaving } = ctxFor(clock, device);
  const view = new DeviceView(device, ctx);
  await view.init();
  const result = () => view.el.querySelector('.result h3')?.textContent ?? null;
  return { clock, view, leaving, result, all: () => button(view.tools, 'Back up everything'), stop: () => button(view.tools, 'Stop') };
}

describe('device screen: leaving during a backup', () => {
  test('when Stop goes the message is the saving one, before the backup is even made', async () => {
    const s = await deviceScreen();
    gates.make = gates.gate();
    s.all().click();
    expect(s.leaving).toEqual([RUNNING]);
    await until(s.clock, () => gates.make!.reached);
    expect(s.stop().hidden).toBe(true);
    expect(s.leaving.at(-1)).toBe(SAVING);
    gates.make.open();
    await until(s.clock, () => s.result() !== null);
    expect(s.result()).toBe('8 programs backed up');
    expect(s.leaving).toEqual([RUNNING, SAVING, null]);
  });

  test('a start during the save is refused, and the block stays until the first run’s result', async () => {
    const s = await deviceScreen();
    gates.save = gates.gate();
    s.all().click();
    await until(s.clock, () => gates.save!.reached);
    expect(s.all().disabled).toBe(true);
    expect(s.stop().hidden).toBe(true);
    s.all().click();
    await until(s.clock, () => false, 200).catch(() => {});
    expect(s.leaving).toEqual([RUNNING, SAVING]);
    expect(s.stop().hidden).toBe(true);
    gates.save.open();
    await until(s.clock, () => s.result() !== null);
    expect(s.leaving).toEqual([RUNNING, SAVING, null]);
    expect(gates.saves).toBe(1);
    expect(s.all().disabled).toBe(false);
  });

  test('Esc during the save does nothing: the ticks stay as they are until the result', async () => {
    const s = await deviceScreen();
    const box = s.view.el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    gates.save = gates.gate();
    s.all().click();
    await until(s.clock, () => gates.save!.reached);
    // The tick a failed slot gets for another try, set before the save.
    box.checked = true;
    expect(s.view.escape()).toBeNull();
    expect(box.checked).toBe(true);
    gates.save.open();
    await until(s.clock, () => s.result() !== null);
  });

  test('left mid-run: the block goes with the screen, and the save that follows asks nothing more', async () => {
    const s = await deviceScreen();
    s.all().click();
    const slot = (label: string) => s.view.el.querySelector(`label.slot[data-slot="${label}"]`)!;
    await until(s.clock, () => slot('2').getAttribute('data-state') === 'done');
    s.view.dispose();
    expect(s.leaving).toEqual([RUNNING, null]);
    // The stopped run still saves what it read.
    await until(s.clock, () => gates.saves === 1);
    await until(s.clock, () => false, 200).catch(() => {});
    expect(s.leaving).toEqual([RUNNING, null]);
  });
});

const textFile = (path: string, text: string): TreeFile => ({ path, file: new File([text], path) as unknown as File });
/** A file whose read waits until `open()`: the folder backup is held mid-run. */
function heldFile(path: string) {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  const f = new File(['held'], path);
  const stream = () =>
    new ReadableStream<Uint8Array>({
      start: async (c) => {
        await p;
        c.enqueue(new TextEncoder().encode('held'));
        c.close();
      },
    });
  return { tree: { path, file: Object.assign(f, { stream }) as unknown as File }, open };
}

async function cardScreen(files: TreeFile[]) {
  const clock = new VirtualClock();
  const { ctx, leaving } = ctxFor(clock);
  const view = new CardView({ profile: null, picked: { name: 'SD', files, failed: [] } }, ctx, () => 0);
  await view.init();
  const result = () => view.el.querySelector('.result h3')?.textContent ?? null;
  return { clock, view, leaving, result, backUp: () => button(view.el, 'Back up this folder'), stop: () => button(view.el, 'Stop') };
}

// Unplugged while the backup is being saved (Stop already gone): checkPlugged swaps in the idle unplugged card, so the result lands off-screen.
test.todo('a device unplugged during the save still shows the backup’s result');

describe('card screen: leaving during a backup', () => {
  test('blocked while reading, then while saving, then let go, in that order', async () => {
    reset();
    gates.save = gates.gate();
    const s = await cardScreen([textFile('A.PRM', 'abc')]);
    s.backUp().click();
    expect(s.leaving).toEqual([RUNNING]);
    await until(s.clock, () => gates.save!.reached);
    expect(s.leaving).toEqual([RUNNING, SAVING]);
    expect(s.stop().hidden).toBe(true);
    gates.save.open();
    await until(s.clock, () => s.result() !== null);
    expect(s.result()).toBe('1 file, 3 bytes backed up');
    expect(s.leaving).toEqual([RUNNING, SAVING, null]);
  });

  test('a start during the save is refused, and the block stays until the first run’s result', async () => {
    reset();
    gates.save = gates.gate();
    const s = await cardScreen([textFile('A.PRM', 'abc')]);
    s.backUp().click();
    await until(s.clock, () => gates.save!.reached);
    expect(s.backUp().disabled).toBe(true);
    s.backUp().click();
    await until(s.clock, () => false, 200).catch(() => {});
    expect(s.leaving).toEqual([RUNNING, SAVING]);
    expect(s.stop().hidden).toBe(true);
    gates.save.open();
    await until(s.clock, () => s.result() !== null);
    expect(s.leaving).toEqual([RUNNING, SAVING, null]);
    expect(gates.saves).toBe(1);
    expect(s.backUp().disabled).toBe(false);
  });

  test('a run that throws says so, hides Stop, gives Back up back and lets go', async () => {
    reset();
    gates.throwRun = true;
    const s = await cardScreen([textFile('A.PRM', 'abc')]);
    s.backUp().click();
    await until(s.clock, () => s.result() !== null);
    expect(s.result()).toBe('The backup could not run');
    expect(s.view.el.querySelector('.result')!.textContent).toContain('the card went away');
    expect(s.leaving).toEqual([RUNNING, null]);
    expect(s.stop().hidden).toBe(true);
    expect(s.backUp().disabled).toBe(false);
  });

  test('left mid-run: the block goes with the screen, and the save that follows asks nothing more', async () => {
    reset();
    const held = heldFile('B.PRM');
    const s = await cardScreen([textFile('A.PRM', 'abc'), held.tree]);
    s.backUp().click();
    await until(s.clock, () => s.view.el.textContent!.includes('1 of 2 files'));
    s.view.dispose();
    expect(s.leaving).toEqual([RUNNING, null]);
    held.open();
    await until(s.clock, () => gates.saves === 1);
    await until(s.clock, () => false, 200).catch(() => {});
    expect(s.leaving).toEqual([RUNNING, null]);
  });
});
