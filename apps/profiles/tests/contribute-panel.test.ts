// @vitest-environment jsdom
/**
 * Contribute's list of devices not in MIDI Guide yet, from a small hand-made upstream-todo file served by a fake
 * fetch: an entry with a chart, one whose manual has none, and a failed load that leaves the rest of the panel working.
 */
import { describe, expect, test } from 'vitest';
import { extensionFromProfile, loadUpstreamTodo } from '@miditools/core';
import type { DeviceProfile } from '@miditools/core';
import { contributePanel } from '../src/contribute-panel';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const PROFILE: DeviceProfile = {
  app: 'miditools',
  kind: 'device-profile',
  schemaVersion: 1,
  id: 'box',
  manufacturer: 'Acme',
  model: 'Box Two',
  identity: { id: 'box', manufacturer: 'Acme', model: 'Box Two' },
  controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'extension' }],
  triggers: [],
  voices: {},
  sources: [],
  notes: [],
  base: { midi_guide: null, overrides: [] },
  layers: { midi_guide: false, extension: true, overrides: 0 },
  attribution: [],
};

const TODO = {
  app: 'miditools',
  kind: 'upstream-todo',
  schemaVersion: 1,
  devices: [
    { manufacturer: 'Acme', model: 'Pad Nine', chart: { manual: 'Pad Nine Owner Guide', edition: 'rev. 3', pages: '40–42, 50' } },
    { manufacturer: 'Zed', model: 'Looper', chart: { manual: 'Looper Quick Start' } },
  ],
};

const served = (status: number, body: unknown) => async (url: string) => {
  expect(url).toBe('/data/test/upstream-todo.json');
  return { ok: status === 200, status, json: async () => body };
};

const section = (el: HTMLElement) => [...el.querySelectorAll('.group')].find((g) => g.querySelector('h3')?.textContent === 'Not in MIDI Guide yet') as HTMLElement;

describe('Contribute: not in MIDI Guide yet', () => {
  test('lists each device with its chart: manual, edition and PDF pages, or that the manual has none', async () => {
    const el = contributePanel(PROFILE, extensionFromProfile(PROFILE), { upstreamTodo: () => loadUpstreamTodo({ base: '/data/test/', fetch: served(200, TODO) }) });
    await flush();
    const sec = section(el);
    expect(sec.textContent).toContain('send it upstream to MIDI Guide');
    const items = [...sec.querySelectorAll('ul[aria-label="Not in MIDI Guide yet"] li')].map((li) => li.textContent);
    expect(items).toEqual(['Acme Pad Nine (Pad Nine Owner Guide (rev. 3), PDF pages 40–42, 50)', 'Zed Looper (Looper Quick Start: this manual has no MIDI chart)']);
  });

  test('a failed load is a quiet line with Try again; the exports still work, and Try again loads the list', async () => {
    let fail = true;
    const load = () => loadUpstreamTodo({ base: '/data/test/', fetch: fail ? served(404, null) : served(200, TODO) });
    const el = contributePanel(PROFILE, extensionFromProfile(PROFILE), { upstreamTodo: load, save: () => undefined });
    await flush();
    const sec = section(el);
    expect(sec.querySelector('[data-state="failed"]')!.textContent).toBe('The list could not be loaded. Try again');
    expect(sec.querySelector('ul')).toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();

    const csv = [...el.querySelectorAll('button')].find((b) => b.textContent === 'CC rows (.csv)')!;
    csv.click();
    expect(el.querySelector('.msg')!.textContent).toBe('Saved Box Two.csv.');

    fail = false;
    [...sec.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click();
    await flush();
    expect(sec.querySelector('[data-state="failed"]')).toBeNull();
    expect(sec.querySelectorAll('li')).toHaveLength(2);
  });
});
