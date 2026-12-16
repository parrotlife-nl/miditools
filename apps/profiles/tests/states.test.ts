// @vitest-environment jsdom
/**
 * Profiles' states and problems on Core's shared parts (ui-conventions §3.7): a state card's heading level follows
 * where it sits, and the My devices problems the work goes on through are notices in the shell's slot.
 */
import { describe, expect, test } from 'vitest';
import { noticeBar } from '@miditools/ui';
import { fromFiles, type MyDevice } from '../src/mine';
import { minePage, type MinePageDeps } from '../src/mine-page';
import { stateCard } from '../src/state-card';

const CSV = 'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage\nAcme,Box,Filter,Cutoff,,74,,0,127,,,,,,,,,\n';

function device(key: string, label: string): MyDevice {
  const r = fromFiles([{ name: 'Box.csv', text: CSV }], { rows: { from: 'own' }, extension: null }, { key, now: new Date('2026-12-01T00:00:00Z') });
  if (!('device' in r)) throw new Error('fixture does not import');
  return { ...r.device, label };
}

function deps(over: Partial<MinePageDeps> = {}): MinePageDeps & { said: string[] } {
  const said: string[] = [];
  return {
    said,
    index: null,
    indexError: null,
    say: (t) => void said.push(t),
    notice: document.createElement('div'),
    profile: async () => {
      throw new Error('not used');
    },
    save: async (d) => d,
    remove: async () => undefined,
    rename: async () => {
      throw new Error('not used');
    },
    exported: async () => undefined,
    saveFile: () => undefined,
    go: () => undefined,
    refresh: () => undefined,
    newStart: () => ({ key: 'dnew', now: new Date('2026-12-01T00:00:00Z') }),
    reminder: document.createElement('div'),
    storage: document.createElement('div'),
    fetchText: async () => '',
    ...over,
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

const levelOf = (heading: Element) => Number(heading.tagName.slice(1));

describe('state card level (the PM ruling in #7: h2 filling the main area, h3 inside a section headed h2)', () => {
  test('level 2 by default, 3 when asked; another level on update is refused', () => {
    const page = stateCard({ heading: 'No device with this id', lines: ['dnone'] });
    expect(levelOf(page.card.querySelector('.mt-state-heading')!)).toBe(2);
    const inner = stateCard({ heading: 'No devices match', lines: ['General MIDI works for any device without its own profile.'], level: 3 });
    expect(levelOf(inner.card.querySelector('.mt-state-heading')!)).toBe(3);
    inner.update({ heading: 'No devices match', lines: ['Nothing in the list matches “x” with these filters.'], level: 3 });
    expect(inner.test.read().lines).toEqual(['Nothing in the list matches “x” with these filters.']);
    expect(() => inner.update({ heading: 'No devices match', lines: ['x'] })).toThrow(RangeError);
    expect(() => page.update({ heading: 'No device with this id', lines: ['x'], level: 3 })).toThrow(RangeError);
    // The h3 is the card's name and its focus target, and follows an update.
    document.body.replaceChildren(inner.el);
    const h3 = inner.card.querySelector('h3')!;
    expect(inner.card.querySelector('h2')).toBeNull();
    expect(inner.card.getAttribute('aria-labelledby')).toBe(h3.id);
    inner.update({ heading: 'Still nothing', lines: ['x'], level: 3 });
    expect(h3.textContent).toBe('Still nothing');
    expect(inner.test.read().heading).toBe('Still nothing');
    inner.focus();
    expect(document.activeElement).toBe(h3);
  });
});

describe('My devices', () => {
  test('no devices of your own: a state card under the page heading, at level 3', () => {
    const page = minePage({ devices: [], refused: [] }, deps());
    document.body.replaceChildren(page.element);
    const card = page.element.querySelector('section.mt-state')!;
    const heading = card.querySelector('.mt-state-heading')!;
    expect(heading.textContent).toBe('No devices of your own yet');
    expect(levelOf(heading)).toBe(3);
    expect(card.textContent).toContain('Start one below: change a device from the list, start from General MIDI, copy a similar device’s extension, import a MIDI Guide CSV file, or restore exported files.');
    expect(page.element.querySelector('.empty')).toBeNull();
  });

  test('Export all that fails is a problem notice; a complete export clears it and goes to the status bar', async () => {
    let broken = true;
    const d = deps({
      saveFile: () => {
        if (broken) throw new Error('disk full');
      },
    });
    const page = minePage({ devices: [device('dbox', 'Box')], refused: [] }, d);
    document.body.replaceChildren(d.notice, page.element);
    const exportAll = [...page.element.querySelectorAll('button')].find((b) => b.textContent === 'Export all (.zip)')!;
    exportAll.click();
    await flush();
    expect(noticeBar(d.notice).test.read()).toEqual({ id: 'export', kind: 'problem', state: 'Not exported.', text: 'disk full. Nothing was saved; try again.', actions: [] });
    expect(page.element.textContent).not.toContain('Not exported');
    broken = false;
    exportAll.click();
    await flush();
    expect(noticeBar(d.notice).test.read()).toBeNull();
    expect(d.said).toEqual(['Saved My devices.zip.']);
  });

  test('a rename that storage refuses is a problem notice; the form stays', async () => {
    const d = deps({
      rename: async () => {
        throw new Error('This device is no longer in My devices.');
      },
    });
    const page = minePage({ devices: [device('dbox', 'Box')], refused: [] }, d);
    document.body.replaceChildren(d.notice, page.element);
    page.element.querySelector<HTMLButtonElement>('[aria-label="Rename Box"]')!.click();
    page.element.querySelector('form.rename-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(noticeBar(d.notice).test.read()).toEqual({ id: 'rename', kind: 'problem', state: 'Not renamed.', text: 'This device is no longer in My devices.', actions: [] });
    expect(page.element.querySelector('form.rename-form')).not.toBeNull();
  });
});
