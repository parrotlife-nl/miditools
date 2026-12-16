// @vitest-environment jsdom
/** Editing a My device: a change is saved; problems from core's schema stand next to their fields and nothing is saved. */
import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import type { DeviceProfile } from '@miditools/core';
import { noticeBar } from '@miditools/ui';
import { mineRowsFact } from '../src/device';
import { DeviceEditor } from '../src/editor';
import { minePage, saveAll, type MineFocus } from '../src/mine-page';
import { deviceRows, fromFiles, recordFile, type MyDevice } from '../src/mine';
import { sectionProvenance } from '../src/provenance';

const CSV = 'manufacturer,device,section,parameter_name,parameter_description,cc_msb,cc_lsb,cc_min_value,cc_max_value,cc_default_value,nrpn_msb,nrpn_lsb,nrpn_min_value,nrpn_max_value,nrpn_default_value,orientation,notes,usage\nAcme,Box,Filter,Cutoff,,74,,0,127,,,,,,,,,\n';

function device(): MyDevice {
  const r = fromFiles([{ name: "Box.csv", text: CSV }], { rows: { from: 'own' }, extension: null }, { key: 'dedit', now: new Date('2026-12-01T00:00:00Z') });
  if (!('device' in r)) throw new Error('fixture does not import');
  return r.device;
}

function editor(builtInIds?: ReadonlyMap<string, string>, start: MyDevice = device()) {
  const saved: MyDevice[] = [];
  const ed = new DeviceEditor(start, { save: async (d) => (saved.push(d), d), cancelHref: '#/mine/dedit', say: () => undefined, notice: document.createElement('div'), builtInIds });
  document.body.replaceChildren(ed.element);
  const set = (label: string, value: string) => {
    const el = [...ed.element.querySelectorAll<HTMLInputElement>('input, textarea')].find((i) => i.getAttribute('aria-label') === label || (i.id && ed.element.querySelector(`label[for="${i.id}"]`)?.textContent === label))!;
    el.value = value;
    el.dispatchEvent(new Event('input'));
    return el;
  };
  return { ed, saved, set };
}

describe('editing', () => {
  test('a failed save after a saved one leaves no "Saved." in the status bar', async () => {
    const said: string[] = [];
    let fail = false;
    const slot = document.createElement('div');
    const ed = new DeviceEditor(device(), { save: async (d) => { if (fail) throw new Error('disk full'); return d; }, cancelHref: '#/mine/dedit', say: (t) => said.push(t), notice: slot, builtInIds: undefined });
    document.body.replaceChildren(slot, ed.element);
    expect(await ed.submit()).toEqual([]);
    expect(said.at(-1)).toBe('Saved.');
    fail = true;
    await ed.submit();
    expect(said.at(-1)).toBe('');
    // Storage refused the save: a problem notice (ui-conventions §3.7), not a line in the form.
    expect(noticeBar(slot).test.read()).toEqual({ id: 'not-saved', kind: 'problem', state: 'Not saved.', text: 'disk full', actions: [] });
    expect(ed.element.textContent).not.toContain('disk full');
    // Refused for a problem: the earlier "Saved." goes as well.
    fail = false;
    expect(await ed.submit()).toEqual([]);
    expect(said.at(-1)).toBe('Saved.');
    expect(noticeBar(slot).test.read()).toBeNull();
    const cc = [...ed.element.querySelectorAll<HTMLInputElement>('input')].find((i) => i.getAttribute('aria-label') === 'CC MSB, row 1')!;
    cc.value = '300';
    cc.dispatchEvent(new Event('input'));
    expect((await ed.submit()).length).toBeGreaterThan(0);
    expect(said.at(-1)).toBe('');
  });

  test('a save refused for problems after a storage refusal leaves no old notice beside its summary', async () => {
    const slot = document.createElement('div');
    let fail = true;
    const ed = new DeviceEditor(device(), { save: async (d) => { if (fail) throw new Error('disk full'); return d; }, cancelHref: '#/mine/dedit', say: () => undefined, notice: slot, builtInIds: undefined });
    document.body.replaceChildren(slot, ed.element);
    await ed.submit();
    expect(noticeBar(slot).test.read()?.state).toBe('Not saved.');
    fail = false;
    const cc = [...ed.element.querySelectorAll<HTMLInputElement>('input')].find((i) => i.getAttribute('aria-label') === 'CC MSB, row 1')!;
    cc.value = '300';
    cc.dispatchEvent(new Event('input'));
    expect(await ed.submit()).toHaveLength(1);
    expect(noticeBar(slot).test.read()).toBeNull();
    expect(ed.element.textContent).toContain('Not saved: 1 problem to fix.');
  });

  test('a renamed CC row is saved as MIDI Guide CSV', async () => {
    const { ed, saved, set } = editor();
    set('Parameter name, row 1', 'Filter cutoff');
    expect(await ed.submit()).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(deviceRows(saved[0]).controls).toEqual([{ section: 'Filter', parameter_name: 'Filter cutoff', cc_msb: 74, cc_min_value: 0, cc_max_value: 127 }]);
    expect(saved[0].controlsCsv.split('\n')[1]).toBe('Acme,Box,Filter,Filter cutoff,,74,,0,127,,,,,,,,,');
  });

  test('a CC number the schema refuses: said next to the cell, nothing saved', async () => {
    const { ed, saved, set } = editor();
    const cc = set('CC MSB, row 1', '300');
    const problems = await ed.submit();
    expect(problems).toEqual([{ field: 'controls.0.cc_msb', message: '/controls[0]/cc_msb: above 127' }]);
    expect(saved).toEqual([]);
    expect(cc.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(cc.getAttribute('aria-describedby')!)?.textContent).toBe('CC row 1, CC MSB: above 127');
    expect(ed.element.querySelector('[role="alert"]')?.textContent).toContain('1 problem to fix before saving');
  });

  test('a number that is not whole and a bad profile id stand next to their fields', async () => {
    const { ed, saved, set } = editor();
    set('Polyphony', 'four');
    const problems = await ed.submit();
    expect(problems).toEqual([{ field: 'engine.polyphony', message: 'engine.polyphony: “four” is not a whole number' }]);
    set('Polyphony', '4');
    const id = set('Profile id', 'Box 2');
    const again = await ed.submit();
    expect(again.map((p) => p.field)).toEqual(['identity.id']);
    expect(id.getAttribute('aria-invalid')).toBe('true');
    expect(saved).toEqual([]);
  });
});

describe('problems placed by core’s paths', () => {
  test('a voice whose note row is gone: said in its row, on its Note row input', async () => {
    const d = device();
    const { ed, saved } = editor(undefined, { ...d, extension: { ...d.extension, voices: { kick: { trigger: 'Kick' } } } });
    const problems = await ed.submit();
    expect(problems).toEqual([{ field: 'voices.kick.trigger', message: 'voice kick: trigger "Kick" matches 0 MIDI Guide note rows, needs exactly 1' }]);
    const trigger = ed.element.querySelector<HTMLInputElement>('[aria-label="Note row, voice 1"]')!;
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(trigger.getAttribute('aria-describedby')!)?.textContent).toBe('voice kick: trigger "Kick" matches 0 MIDI Guide note rows, needs exactly 1');
    expect(ed.element.querySelector('[aria-label="Voice id, voice 1"]')?.hasAttribute('aria-invalid')).toBe(false);
    expect(saved).toEqual([]);
  });
});

describe('the note range, a built-in id, unsaved changes', () => {
  test('lowest and highest note have their own ids and labels and share one problem holder', async () => {
    const { ed, saved, set } = editor();
    const low = set('Lowest note', '36');
    const high = ed.element.querySelector<HTMLInputElement>('#f-engine-note_range-1')!;
    expect(low.id).toBe('f-engine-note_range-0');
    expect(ed.element.querySelector(`label[for="${high.id}"]`)?.textContent).toBe('Highest note');
    expect(await ed.submit()).toEqual([{ field: 'engine.note_range', message: 'engine.note_range: give the lowest and the highest note' }]);
    expect(low.getAttribute('aria-invalid')).toBe('true');
    expect(high.getAttribute('aria-invalid')).toBe('true');
    expect(low.getAttribute('aria-describedby')).toBe(high.getAttribute('aria-describedby'));
    set('Highest note', '96');
    expect(await ed.submit()).toEqual([]);
    expect(saved[0].extension.engine?.note_range).toEqual([36, 96]);
  });

  test('a profile id that a built-in profile has is warned about, not refused', () => {
    const { ed, set } = editor(new Map([['tr8', 'Roland TR-8']]));
    const warning = () => ed.element.querySelector('.id-warning')?.textContent;
    expect(warning()).toBe('');
    set('Profile id', 'tr8');
    expect(warning()).toBe('Roland TR-8 has this id in the device list. Keep it only if this is a changed copy of that device; a new device needs an id of its own.');
    set('Profile id', 'box');
    expect(warning()).toBe('');
  });

  test('typing makes the form dirty; saving makes it clean; leaving asks Stay or Discard', async () => {
    const { ed, set } = editor();
    expect(ed.dirty).toBe(false);
    set('Parameter name, row 1', 'Cut');
    ed.element.dispatchEvent(new Event('input'));
    expect(ed.dirty).toBe(true);
    let left = 0;
    ed.askLeave(() => left++);
    // A state card under the page's h2: its heading is level 3, and focus goes to it.
    const card = () => ed.element.querySelector<HTMLElement>('section.mt-state');
    const buttons = () => [...card()!.querySelectorAll<HTMLButtonElement>('button')];
    const heading = card()!.querySelector('h3')!;
    expect(heading.textContent).toBe('Unsaved changes');
    expect(document.activeElement).toBe(heading);
    expect(card()!.textContent).toContain('This device has changes that are not saved. Leave without saving them?');
    expect(buttons().map((b) => b.textContent)).toEqual(['Stay and keep editing', 'Discard changes']);
    buttons()[0].click();
    expect(card()).toBeNull();
    expect(left).toBe(0);
    expect(ed.dirty).toBe(true);
    ed.askLeave(() => left++);
    buttons()[1].click();
    expect(left).toBe(1);
    expect(ed.dirty).toBe(false);
    set('Parameter name, row 1', 'Cutoff');
    ed.element.dispatchEvent(new Event('input'));
    expect(await ed.submit()).toEqual([]);
    expect(ed.dirty).toBe(false);
  });
});

describe('a My device’s provenance', () => {
  const p = (extra: Partial<DeviceProfile>): DeviceProfile => ({
    app: 'miditools',
    kind: 'device-profile',
    schemaVersion: 1,
    id: 'box',
    manufacturer: 'Acme',
    model: 'Box',
    identity: { id: 'box', manufacturer: 'Acme', model: 'Box' },
    controls: [{ parameter_name: 'Cutoff', cc_msb: 74, origin: 'extension' }],
    triggers: [],
    voices: {},
    engine: { polyphony: 2 },
    sources: [],
    notes: [],
    base: { midi_guide: null, overrides: [] },
    layers: { midi_guide: false, extension: true, overrides: 0 },
    attribution: [],
    ...extra,
  });

  test('“My device”, untested unless a source says otherwise; rows from a MIDI Guide copy stay community data', () => {
    expect(sectionProvenance(p({}), 'engine', true)).toEqual({ origin: 'mine', overrides: [], sources: [], statuses: ['untested'] });
    expect(sectionProvenance(p({}), 'controls', true).statuses).toEqual(['untested']);
    const src = { about: ['engine'], source: 'Manual', status: 'documentation' as const };
    expect(sectionProvenance(p({ sources: [src] }), 'engine', true).statuses).toEqual(['documentation']);
    const pinned = p({ base: { midi_guide: { repository: 'https://github.com/pencilresearch/midi', commit: 'c'.repeat(40), path: 'Acme/Box' }, overrides: [] } });
    expect(sectionProvenance(pinned, 'controls', true).statuses).toEqual(['community']);
    expect(sectionProvenance(p({}), 'timing', true)).toEqual({ origin: 'none', overrides: [], sources: [], statuses: [] });
  });
});

describe('restoring exported devices', () => {
  test('says how many were restored, and why it stopped when storage fails midway', async () => {
    const d = device();
    const devices = [d, { ...d, key: 'd2' }, { ...d, key: 'd3' }];
    const kept: string[] = [];
    expect(await saveAll(devices, async (x) => kept.push(x.key))).toEqual({ done: 3, error: null, said: '3 of 3 devices restored.' });
    let n = 0;
    const failing = async () => {
      if (++n === 2) throw new Error('QuotaExceededError');
    };
    expect(await saveAll(devices, failing)).toEqual({ done: 1, error: 'QuotaExceededError', said: '1 of 3 devices restored; then saving failed: QuotaExceededError' });
    expect(await saveAll([d], async () => undefined)).toEqual({ done: 1, error: null, said: '1 of 1 device restored.' });
  });
});

describe('a restore that stops partway', () => {
  test('the list is drawn again with the devices saved so far, and says what failed', async () => {
    const one = { ...device(), key: 'done1' };
    const two = { ...device(), key: 'done2' };
    const zip = new JSZip();
    for (const f of [recordFile(one), recordFile(two)]) zip.file(f.name, f.data);
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const refreshed: unknown[] = [];
    let saves = 0;
    const deps = {
      index: null,
      indexError: null,
      say: () => undefined,
      profile: async () => {
        throw new Error('not used');
      },
      save: async (d: MyDevice) => {
        if (++saves === 2) throw new Error('storage full');
        return d;
      },
      remove: async () => undefined,
      rename: async (_k: string, _l: string) => one,
      exported: async () => undefined,
      saveFile: () => undefined,
      go: () => undefined,
      refresh: (f?: unknown) => void refreshed.push(f),
      newStart: () => ({ key: 'dnew', now: new Date('2026-12-01T00:00:00Z') }),
      reminder: document.createElement('div'),
      storage: document.createElement('div'),
      notice: document.createElement('div'),
    };
    const page = minePage({ devices: [], refused: [] }, deps);
    document.body.replaceChildren(page.element);
    const kind = page.element.querySelector<HTMLSelectElement>('#start-kind')!;
    kind.value = 'files';
    kind.dispatchEvent(new Event('change'));
    const input = page.element.querySelector<HTMLInputElement>('#start-exported')!;
    // jsdom's File has no arrayBuffer(): a file with just what the page reads.
    const file = { name: 'My devices.zip', arrayBuffer: async () => bytes.slice().buffer, text: async () => '' };
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));
    page.element.querySelector('form.start-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await expect.poll(() => (refreshed.length ? 'refreshed' : page.element.querySelector('.import-problems')?.textContent ?? '')).toBe('refreshed');
    const focus = { kind: 'heading', notRestored: '1 of 2 devices restored; then saving failed: storage full' };
    expect(refreshed).toEqual([focus]);
    expect(noticeBar(deps.notice).test.read()).toBeNull();
    // What the app does with it: the page drawn again says it in a problem notice.
    const again = minePage({ devices: [one], refused: [] }, deps);
    document.body.replaceChildren(again.element);
    again.focus(focus as MineFocus);
    expect(noticeBar(deps.notice).test.read()).toEqual({
      id: 'restore',
      kind: 'problem',
      state: 'Not every device was restored.',
      text: '1 of 2 devices restored; then saving failed: storage full.',
      actions: [],
    });
  });
});

describe('a My device page: where its rows come from', () => {
  const text = (c: ReturnType<typeof mineRowsFact>) => (typeof c === 'string' ? c : (c as Node | null)?.textContent ?? '');
  const pin = { repository: 'https://github.com/pencilresearch/midi', commit: 'c'.repeat(40), path: 'Acme/Box Two' };

  test('one line per case', () => {
    const started = mineRowsFact({ kind: 'midi-guide', pin, changed: null }) as HTMLElement;
    expect(text(started)).toBe('Started from MIDI Guide Acme/Box Two.csv @ ccccccc');
    expect(started.querySelector('a')?.getAttribute('href')).toBe(`https://github.com/pencilresearch/midi/blob/${'c'.repeat(40)}/Acme/Box%20Two.csv`);
    expect(text(mineRowsFact({ kind: 'midi-guide', pin, changed: '2026-12-07T08:00:00.000Z' }))).toBe('Started from MIDI Guide Acme/Box Two.csv @ ccccccc; rows changed here on 2026-12-07');
    expect(text(mineRowsFact({ kind: 'midi-guide-unpinned', source: 'version unknown', changed: null }))).toBe('MIDI Guide, version unknown');
    expect(text(mineRowsFact({ kind: 'midi-guide-unpinned', source: 'version unknown', changed: '2026-12-09T00:00:00.000Z' }))).toBe('MIDI Guide, version unknown; rows changed here on 2026-12-09');
    expect(text(mineRowsFact({ kind: 'own' }))).toBe('Your own rows');
    expect(text(mineRowsFact({ kind: 'none' }))).toBe('No CC or note rows yet');
  });
});

describe('a record this version refuses', () => {
  test('is offered for download exactly as stored, with wording that does not send the user elsewhere', () => {
    const files: { data: Blob; name: string; type: string }[] = [];
    const page = minePage(
      { devices: [], refused: [{ key: 'dold', reason: 'Saved by another version of Profiles (My devices format version 1); this version reads version 2 only, so it is not opened.', text: '{"schemaVersion":1}' }] },
      {
        index: null,
        indexError: null,
        say: () => undefined,
        profile: async () => {
          throw new Error('not used');
        },
        save: async (d: MyDevice) => d,
        remove: async () => undefined,
        rename: async () => device(),
        exported: async () => undefined,
        saveFile: (data: Blob, name: string, type: string) => void files.push({ data, name, type }),
        go: () => undefined,
        refresh: () => undefined,
        newStart: () => ({ key: 'dnew', now: new Date('2026-12-01T00:00:00Z') }),
        reminder: document.createElement('div'),
        storage: document.createElement('div'),
        notice: document.createElement('div'),
      },
    );
    document.body.replaceChildren(page.element);
    const refused = page.element.querySelector('section.refused')!;
    expect(refused.textContent).toContain('Download a saved record to keep it exactly as it is stored, or delete it here.');
    expect(refused.textContent).not.toContain('version of Miditools that saved');
    refused.querySelector<HTMLButtonElement>('[aria-label="Download the saved record dold (.json)"]')!.click();
    expect(files.map((f) => [f.name, f.type, f.data.size])).toEqual([['dold.json', 'application/json', '{"schemaVersion":1}'.length]]);
  });
});
