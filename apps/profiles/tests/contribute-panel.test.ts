// @vitest-environment jsdom
/**
 * Contribute's list of devices not in MIDI Guide yet, from a small hand-made upstream-todo file served by a fake
 * fetch: every chart shape (edition and pages, either alone, neither), the busy and failed states, focus after Try
 * again, and one fetch per session.
 */
import { describe, expect, test } from 'vitest';
import { extensionFromProfile, loadUpstreamTodo } from '@miditools/core';
import type { DeviceProfile, UpstreamTodo } from '@miditools/core';
import { onceUntilFailure } from '../src/contribute';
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
    { manufacturer: 'Acme', model: 'Strip', chart: { manual: 'Strip Manual', pages: '7' } },
    { manufacturer: 'Zed', model: 'Box', chart: { manual: 'Box Operation Manual', edition: '02' } },
    { manufacturer: 'Zed', model: 'Looper', chart: { manual: 'Looper Quick Start' } },
  ],
};

const served = (status: number, body: unknown) => async (url: string) => {
  expect(url).toBe('/data/test/upstream-todo.json');
  return { ok: status === 200, status, json: async () => body };
};
const fromFile = () => loadUpstreamTodo({ base: '/data/test/', fetch: served(200, TODO) });

const section = (el: HTMLElement) => [...el.querySelectorAll('.group')].find((g) => g.querySelector('h4')?.textContent === 'Not in MIDI Guide yet') as HTMLElement;
const button = (el: HTMLElement, name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === name)!;
/** What the panel put in the status bar, oldest first. */
let said: string[] = [];
const panel = (upstreamTodo: () => Promise<UpstreamTodo>) => {
  said = [];
  const el = contributePanel(PROFILE, extensionFromProfile(PROFILE), { upstreamTodo, save: () => undefined, say: (t) => void said.push(t) });
  document.body.replaceChildren(el);
  return el;
};

describe('Contribute: not in MIDI Guide yet', () => {
  test('lists each device with its chart: manual, its edition in brackets and PDF pages, or that the manual has none', async () => {
    const sec = section(panel(fromFile));
    await flush();
    expect(sec.textContent).toContain('send it upstream to MIDI Guide');
    const list = sec.querySelector('ul[aria-label="Not in MIDI Guide yet"]')!;
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Acme Pad Nine: Pad Nine Owner Guide (rev. 3), PDF pages 40–42, 50',
      'Acme Strip: Strip Manual, PDF pages 7',
      'Zed Box: Box Operation Manual (02); this manual has no MIDI chart',
      'Zed Looper: Looper Quick Start; this manual has no MIDI chart',
    ]);
    // The list is not a live region: it would be read aloud on every device page.
    expect(sec.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    expect(sec.querySelector('[aria-busy]')).toBeNull();
  });

  test('busy while loading; a failed load is a quiet status line with its reason and Try again; the exports still work', async () => {
    let fail!: (e: Error) => void;
    const el = panel(() => new Promise<UpstreamTodo>((_ok, no) => (fail = no)));
    const sec = section(el);
    expect(sec.querySelector('[aria-busy="true"]')!.textContent).toBe('Loading the list…');
    fail(new Error('Network down'));
    await flush();
    expect(sec.querySelector('[aria-busy]')).toBeNull();
    const failed = sec.querySelector('[data-state="failed"]')!;
    expect(failed.querySelector('[role="status"]')!.textContent).toBe('The list could not be loaded. Network down');
    expect(failed.querySelector('.dim')!.textContent).toBe('Network down');
    expect(button(sec, 'Try again').className).toBe('btn');
    expect(sec.querySelector('ul')).toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();

    button(el, 'CC rows (.csv)').click();
    // A done export is the status bar's message, not a line in the panel.
    expect(said).toEqual(['Saved Box Two.csv.']);
    expect(el.querySelector('.msg')!.textContent).toBe('');
  });

  test('Try again keeps focus while it loads, on the button after another failure and on the heading once the list is there', async () => {
    const answers: (() => Promise<UpstreamTodo>)[] = [() => Promise.reject(new Error('Network down')), () => Promise.reject(new Error('Still down')), fromFile];
    const sec = section(panel(() => answers.shift()!()));
    await flush();

    button(sec, 'Try again').focus();
    // One status line, whose text changes, so each new failure is announced.
    const status = sec.querySelector('[role="status"]')!;
    expect(status.textContent).toBe('The list could not be loaded. Network down');
    button(sec, 'Try again').click();
    expect(document.activeElement).toBe(button(sec, 'Try again'));
    expect(status.textContent).toBe('Loading the list again…');
    // Not busy during a retry, so the status line is announced.
    expect(sec.querySelector('[aria-busy]')).toBeNull();
    await flush();
    expect(sec.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(sec.querySelector('[role="status"]')).toBe(status);
    expect(status.textContent).toBe('The list could not be loaded. Still down');
    expect(document.activeElement).toBe(button(sec, 'Try again'));

    button(sec, 'Try again').click();
    await flush();
    expect(sec.querySelectorAll('li')).toHaveLength(4);
    expect(document.activeElement).toBe(sec.querySelector('h4'));
  });

  test('the list is fetched once per session; after a failure the next panel fetches again', async () => {
    let fetches = 0;
    let down = true;
    const shared = onceUntilFailure(() => {
      fetches++;
      return down ? Promise.reject(new Error('Network down')) : fromFile();
    });
    const first = section(panel(shared));
    await flush();
    expect(fetches).toBe(1);
    expect(first.querySelector('[data-state="failed"]')).not.toBeNull();

    down = false;
    const second = section(panel(shared));
    await flush();
    const third = section(panel(shared));
    await flush();
    expect(fetches).toBe(2);
    expect(second.querySelectorAll('li')).toHaveLength(4);
    expect(third.querySelectorAll('li')).toHaveLength(4);
  });
});
