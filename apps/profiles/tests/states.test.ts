// @vitest-environment jsdom
/**
 * Profiles' states and problems on Core's shared parts (ui-conventions §3.7): a state card's heading level follows
 * where it sits, and the My devices problems the work goes on through are notices in the shell's slot.
 */
import { describe, expect, test } from 'vitest';
import { exportMenu, noticeBar, stateCard } from '@miditools/ui';
import JSZip from 'jszip';
import { fromFiles, recordFile, type MyDevice } from '../src/mine';
import { minePage, type MinePageDeps } from '../src/mine-page';
import { withLinks } from '../src/state-card';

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

describe('links next to a card (#7, 08:08 UTC)', () => {
  test('a page to go to stays a real link after the card; the card holds the buttons only', () => {
    const c = stateCard({ heading: 'No device with this id', lines: ['dnone'], buttons: [{ label: 'Try again', onClick: () => undefined }] });
    const group = withLinks(c.el, [
      { label: 'All devices', href: '#/' },
      { label: 'Open General MIDI', href: '#/device/gm' },
    ]);
    expect(group.firstElementChild).toBe(c.el);
    expect([...group.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['All devices', '#/'],
      ['Open General MIDI', '#/device/gm'],
    ]);
    expect(c.test.read().buttons.map((b) => b.label)).toEqual(['Try again']);
    expect(withLinks(c.el, [])).toBe(c.el);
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

  test('Export, then All my devices: a failure is a problem notice; a complete export clears it and goes to the status bar', async () => {
    let broken = true;
    const saved: [string, string][] = [];
    const d = deps({
      saveFile: (_data, name, type) => {
        if (broken) throw new Error('disk full');
        saved.push([name, type]);
      },
    });
    const page = minePage({ devices: [device('dbox', 'Box')], refused: [] }, d);
    const slot = document.createElement('div');
    const menu = exportMenu(slot, { say: d.say, items: page.exportItems });
    document.body.replaceChildren(slot, d.notice, page.element);
    // The page itself has no export button: Export in the tool bar has it (ui-conventions §8.7 #8).
    expect([...page.element.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Export all (.zip)');
    expect(menu.test.items()).toEqual([{ label: 'All my devices (.zip)', disabled: false, why: null, note: null }]);
    await menu.test.pick('All my devices (.zip)');
    await flush();
    expect(noticeBar(d.notice).test.read()).toEqual({ id: 'export', kind: 'problem', state: 'Not exported.', text: 'Nothing was saved (disk full), so choose Export, then All my devices (.zip).', actions: [] });
    expect(page.element.textContent).not.toContain('Not exported');
    broken = false;
    await menu.test.pick('All my devices (.zip)');
    await flush();
    expect(saved).toEqual([['My devices.zip', 'application/zip']]);
    expect(noticeBar(d.notice).test.read()).toBeNull();
    expect(d.said).toEqual(['Saved My devices.zip.']);
    menu.dispose();
  });

  test('no devices of your own: All my devices is disabled and says why', () => {
    const page = minePage({ devices: [], refused: [] }, deps());
    const slot = document.createElement('div');
    const menu = exportMenu(slot, { say: () => undefined, items: page.exportItems });
    expect(menu.test.items()).toEqual([{ label: 'All my devices (.zip)', disabled: true, why: 'No devices of your own yet: start one below.', note: null }]);
    menu.dispose();
  });

  test('a restore that saves nothing is a notice, one period at the end; a new restore clears it first', async () => {
    let broken = true;
    const d = deps({
      save: async (x) => {
        if (broken) throw new Error('Quota exceeded.');
        return x;
      },
    });
    const zip = new JSZip();
    const rec = recordFile(device('dold1', 'Box'));
    zip.file(rec.name, rec.data);
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const page = minePage({ devices: [], refused: [] }, d);
    document.body.replaceChildren(d.notice, page.element);
    const kind = page.element.querySelector<HTMLSelectElement>('#start-kind')!;
    kind.value = 'files';
    kind.dispatchEvent(new Event('change'));
    const input = page.element.querySelector<HTMLInputElement>('#start-exported')!;
    Object.defineProperty(input, 'files', { value: [{ name: 'My devices.zip', arrayBuffer: async () => bytes.slice().buffer, text: async () => '' }] });
    input.dispatchEvent(new Event('change'));
    const submit = () => page.element.querySelector('form.start-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    submit();
    await flush();
    expect(noticeBar(d.notice).test.read()).toEqual({
      id: 'restore',
      kind: 'problem',
      state: 'Not every device was restored.',
      text: '0 of 1 device restored; then saving failed: Quota exceeded.',
      actions: [],
    });
    broken = false;
    submit();
    await flush();
    expect(noticeBar(d.notice).test.read()).toBeNull();
    expect(d.said).toEqual(['1 of 1 device restored.']);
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
