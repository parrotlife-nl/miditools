// @vitest-environment jsdom
/**
 * Contribute's list of devices not in MIDI Guide yet, from a small hand-made upstream-todo file served by a fake
 * fetch: every chart shape (edition and pages, either alone, neither), the busy and failed states, focus after Try
 * again, and one fetch per session.
 */
import { describe, expect, test } from 'vitest';
import { extensionFromProfile, loadUpstreamTodo } from '@miditools/core';
import type { DeviceProfile, UpstreamTodo } from '@miditools/core';
import { noticeBar } from '@miditools/ui';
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
/** The shell's notice slot, as the app passes it. */
let slot = document.createElement('div');
const notice = () => noticeBar(slot).test.read();
const noticeButton = (name: string) => [...slot.querySelectorAll('button')].find((b) => b.textContent === name)!;
const panel = (upstreamTodo: () => Promise<UpstreamTodo>, save: () => void = () => undefined) => {
  said = [];
  noticeBar(slot).dispose();
  slot = document.createElement('div');
  const el = contributePanel(PROFILE, extensionFromProfile(PROFILE), { upstreamTodo, save, say: (t) => void said.push(t), notice: slot });
  document.body.replaceChildren(slot, el);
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

  test('busy while loading; a failed load is a problem notice with its reason and Try again; the exports still work', async () => {
    let fail!: (e: Error) => void;
    const el = panel(() => new Promise<UpstreamTodo>((_ok, no) => (fail = no)));
    const sec = section(el);
    expect(sec.querySelector('[aria-busy="true"]')!.textContent).toBe('Loading the list…');
    expect(notice()).toBeNull();
    fail(new Error('Network down'));
    await flush();
    expect(sec.querySelector('[aria-busy]')).toBeNull();
    expect(notice()).toEqual({ id: 'not-in-guide-list', kind: 'problem', state: 'Not in MIDI Guide yet: the list could not be loaded.', text: 'Network down', actions: ['Try again'] });
    expect(sec.querySelector('.dim:last-child')!.textContent).toBe('The list could not be loaded.');
    expect(sec.querySelector('ul')).toBeNull();
    expect(sec.querySelector('button')).toBeNull();
    expect(el.querySelector('[role="alert"], [role="status"]')).toBeNull();

    button(el, 'CC rows (.csv)').click();
    // A done export is the status bar's message, not a line in the panel.
    expect(said).toEqual(['Saved Box Two.csv.']);
  });

  test('Try again in the notice keeps focus there while it loads and after another failure; on the heading once the list is there', async () => {
    const answers: (() => Promise<UpstreamTodo>)[] = [() => Promise.reject(new Error('Network down')), () => Promise.reject(new Error('Still down')), fromFile];
    const sec = section(panel(() => answers.shift()!()));
    await flush();
    expect(notice()?.text).toBe('Network down');

    noticeButton('Try again').focus();
    noticeButton('Try again').click();
    expect(document.activeElement).toBe(noticeButton('Try again'));
    expect(sec.querySelector('[aria-busy="true"]')!.textContent).toBe('Loading the list again…');
    await flush();
    // The newer notice takes the place of the one holding focus.
    expect(notice()?.text).toBe('Still down');
    expect(document.activeElement).toBe(noticeButton('Try again'));

    noticeButton('Try again').click();
    await flush();
    expect(sec.querySelectorAll('li')).toHaveLength(4);
    expect(notice()).toBeNull();
    expect(document.activeElement).toBe(sec.querySelector('h4'));
  });

  test('a failed export is a problem notice; the next done export clears it', () => {
    let broken = true;
    const el = panel(fromFile, () => {
      if (broken) throw new Error('disk full');
    });
    button(el, 'CC rows (.csv)').click();
    expect(notice()).toEqual({ id: 'export', kind: 'problem', state: 'Not exported.', text: 'disk full', actions: [] });
    expect(said).toEqual([]);
    broken = false;
    button(el, 'CC rows (.csv)').click();
    expect(notice()).toBeNull();
    expect(said).toEqual(['Saved Box Two.csv.']);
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
    expect(first.textContent).toContain('The list could not be loaded.');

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
