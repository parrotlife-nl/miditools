// @vitest-environment jsdom
/**
 * Raw SysEx typed or pasted in many steps is parsed once, after the input settles. A multi-line paste or insert
 * reaches the textarea as one input event per line (Chromium does this for inserted text with line breaks); parsing
 * the whole text on each made a 100 KB paste cost lines × text length. The cost is counted in parses, not timed.
 */
import { describe, expect, test, vi } from 'vitest';
import { Scheduler, VirtualClock } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import * as sandbox from '../src/sandbox';
import { SandboxPanel } from '../src/sandbox-panel';

vi.mock('../src/sandbox', async (original) => {
  const mod = await original<typeof import('../src/sandbox')>();
  return { ...mod, parseRaw: vi.fn(mod.parseRaw) };
});

const PROFILE: DeviceProfile = {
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
};

const LINE = 'F0 7E 7F 06 01 F7';

describe('raw SysEx input', () => {
  test('200 input events in a row are parsed once, when they settle', () => {
    const clock = new VirtualClock();
    const queued: (() => void)[] = [];
    const panel = new SandboxPanel(PROFILE, { scheduler: new Scheduler({ clock, ticks: clock.ticks() }), ports: () => null, channel: () => 1, defer: (fn) => queued.push(fn) });
    document.body.replaceChildren(panel.section);
    const raw = panel.section.querySelector<HTMLTextAreaElement>('#sbx-raw')!;
    const parse = panel.section.querySelector('#sbx-raw-parse')!;
    const parseRaw = vi.mocked(sandbox.parseRaw);
    parseRaw.mockClear();

    // As a 200-line insert arrives: the text grows by a line per event.
    for (let i = 1; i <= 200; i++) {
      raw.value = Array.from({ length: i }, () => LINE).join('\n');
      raw.dispatchEvent(new Event('input'));
    }
    expect(parseRaw).toHaveBeenCalledTimes(0);
    expect(queued).toHaveLength(1);

    queued.shift()!();
    expect(parseRaw).toHaveBeenCalledTimes(1);
    expect(parse.textContent).toBe('200 SysEx messages to send, each waiting for its replies.');

    // The next input starts a new wait.
    raw.value = LINE;
    raw.dispatchEvent(new Event('input'));
    expect(queued).toHaveLength(1);
    queued.shift()!();
    expect(parse.textContent).toBe('1 SysEx message to send, each waiting for its replies.');
    expect(parseRaw).toHaveBeenCalledTimes(2);
    panel.dispose();
  });
});
