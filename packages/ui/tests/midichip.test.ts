// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedInput, SimulatedOutput, type MidiPort } from '@miditools/core';
import { FakeMidiHub, midiChip, noticeBar, refusedNotice, showNotice, type MidiChip, type MidiChipOptions, type MidiChipSelection } from '@miditools/ui';

// Expected texts are ui-conventions §3.2, §3.6 and §3.7, copied by hand; the refused lines are the PM's ruling (#8).
const ASK = 'The browser asks once before this page may use MIDI devices.';
const FIREFOX_ADDON = 'Firefox asks you to add a site-permission add-on for MIDI.';
const FIREFOX_ADDON_SYSEX = 'Firefox asks you to add a site-permission add-on for MIDI, and asks again for SysEx.';
const REFUSED = 'Allow MIDI devices for this site: click the icon left of the address bar, then press Ask again. In Firefox, the add-on asks first.';
const FIREFOX_NO_DEVICE =
  'Firefox found no MIDI device, so it did not offer access. Connect and switch on your device, quit Firefox completely, start it again and try again. Or use Chrome or Edge.';
const REFUSED_NOTICE = 'Allow MIDI devices for this site with the icon left of the address bar, then press Ask again.';
const FIREFOX_NOTICE = 'Firefox found no MIDI device: connect it, restart Firefox, then press Ask again.';
const SAFARI = 'Safari and iPhone/iPad have no Web MIDI. Open this page in Chrome, Edge or Firefox to use your devices.';
const NO_DEVICES = 'No MIDI devices found. Plug one in: the list updates by itself. Or try the demo.';
const STILL_WORKS = 'The demo sequencer and MIDI files work here.';
const LIBRARIAN_WHY = 'Librarian reads what is stored in your devices with SysEx, the messages devices use for their memory.';
// Firefox's real refusal text when it sees no device names its add-on.
const FIREFOX_ERROR = 'SecurityError: WebMIDI requires a site permission add-on to activate';

const demo = () => new SimulatedInput({ id: 'sim-demo', name: 'Demo sequencer (simulated)' });
const receiver = () => new SimulatedOutput({ id: 'sim-recv', name: 'Demo receiver (simulated)' }, () => {});

let slot: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = '';
  slot = document.body.appendChild(document.createElement('div'));
});
// Every chip is disposed after its test, so no listener and no open popover carries over to the next one.
const mounted: MidiChip[] = [];
afterEach(() => {
  for (const c of mounted.splice(0)) c.dispose();
  vi.restoreAllMocks();
});

function mount(hub: FakeMidiHub, opts: Partial<MidiChipOptions> = {}, into: HTMLElement = slot) {
  const changes: MidiChipSelection[] = [];
  const chip = midiChip(into, hub, { inputs: 'one', worksWithoutMidi: STILL_WORKS, onChange: (s) => changes.push(s), ...opts });
  mounted.push(chip);
  return { chip, changes };
}
const chipButton = () => slot.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
const dialog = () => slot.querySelector<HTMLElement>('[role="dialog"]')!;
const key = (target: EventTarget, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

describe('MIDI chip states (§3.2)', () => {
  it('not asked yet, nothing in use: No MIDI device, no dot', () => {
    const { chip } = mount(new FakeMidiHub());
    expect(chip.test.state()).toBe('none');
    expect(chip.test.chipText()).toBe('No MIDI device');
    expect(chip.test.dot()).toBeNull();
    expect(chipButton().getAttribute('aria-label')).toBe('MIDI: No MIDI device');
  });

  it('not asked yet, demo in use: the short name with the --data dot', () => {
    const hub = new FakeMidiHub();
    hub.add(demo());
    const { chip } = mount(hub);
    chip.test.pick('Demo sequencer (simulated)');
    expect(chip.test.state()).toBe('demo');
    expect(chip.test.chipText()).toBe('Demo sequencer');
    expect(chip.test.dot()).toBe('data');
  });

  it('asking: Asking for MIDI…, no dot', () => {
    const hub = new FakeMidiHub();
    const { chip } = mount(hub);
    void chip.test.useMidi();
    expect(chip.test.state()).toBe('asking');
    expect(chip.test.chipText()).toBe('Asking for MIDI…');
    expect(chip.test.dot()).toBeNull();
  });

  it('connected: the input name, or 2 inputs', async () => {
    const hub = new FakeMidiHub();
    hub.device('MicroFreak', 'input');
    hub.device('TR-8S', 'input');
    const { chip } = mount(hub, { inputs: 'several' });
    const asked = chip.test.useMidi();
    hub.grant();
    expect(await asked).toBe('ready');
    chip.test.pick('MicroFreak');
    expect(chip.test.state()).toBe('connected');
    expect(chip.test.chipText()).toBe('MicroFreak');
    expect(chip.test.dot()).toBe('data');
    chip.test.pick('TR-8S');
    expect(chip.test.chipText()).toBe('2 inputs');
  });

  it('refused: MIDI refused with the --accent dot', () => {
    const hub = new FakeMidiHub();
    const { chip } = mount(hub);
    void chip.test.useMidi();
    hub.refuse();
    expect(chip.test.state()).toBe('refused');
    expect(chip.test.chipText()).toBe('MIDI refused');
    expect(chip.test.dot()).toBe('accent');
  });

  it('no Web MIDI: No Web MIDI here, no dot', () => {
    const { chip } = mount(new FakeMidiHub({ status: 'unsupported' }));
    expect(chip.test.state()).toBe('unsupported');
    expect(chip.test.chipText()).toBe('No Web MIDI here');
    expect(chip.test.dot()).toBeNull();
  });

  it('unplugged: <name> unplugged with the --accent dot', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const port = hub.device('MicroFreak', 'input');
    const { chip } = mount(hub);
    chip.test.pick('MicroFreak');
    hub.unplug(port);
    expect(chip.test.state()).toBe('unplugged');
    expect(chip.test.chipText()).toBe('MicroFreak unplugged');
    expect(chip.test.dot()).toBe('accent');
  });

  it('refused wins over a demo in use; the popover still offers the demo', () => {
    const hub = new FakeMidiHub();
    hub.add(demo());
    const { chip } = mount(hub);
    chip.test.pick('Demo sequencer (simulated)');
    void chip.test.useMidi();
    hub.refuse();
    expect(chip.test.state()).toBe('refused');
    expect(chip.test.chipText()).toBe('MIDI refused');
    expect(chip.test.dot()).toBe('accent');
    expect(chip.test.options('input')).toEqual([{ group: 'Simulated (no hardware)', label: 'Demo sequencer (simulated)', picked: true }]);
    expect(chip.selection().inputs.map((p) => p.name)).toEqual(['Demo sequencer (simulated)']);
  });

  it('no Web MIDI wins over a demo in use', () => {
    const hub = new FakeMidiHub({ status: 'unsupported' });
    hub.add(demo());
    const { chip } = mount(hub);
    chip.test.pick('Demo sequencer (simulated)');
    expect(chip.test.state()).toBe('unsupported');
    expect(chip.test.chipText()).toBe('No Web MIDI here');
    expect(chip.test.dot()).toBeNull();
  });

  it('unplugged wins over refused', () => {
    const hub = new FakeMidiHub();
    const d = demo();
    hub.add(d);
    const { chip } = mount(hub);
    chip.test.pick('Demo sequencer (simulated)');
    void chip.test.useMidi();
    hub.refuse();
    hub.remove(d);
    expect(chip.test.chipText()).toBe('Demo sequencer unplugged');
  });

  it('granted with nothing in use: No MIDI device', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.device('MicroFreak', 'input');
    const { chip } = mount(hub);
    expect(chip.test.state()).toBe('none');
    expect(chip.test.chipText()).toBe('No MIDI device');
    expect(chip.test.dot()).toBeNull();
  });

  it('granted with the demo in use: connected, its short name', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.add(demo());
    const { chip } = mount(hub);
    chip.test.pick('Demo sequencer (simulated)');
    expect(chip.test.state()).toBe('connected');
    expect(chip.test.chipText()).toBe('Demo sequencer');
    expect(chip.test.dot()).toBe('data');
  });

  it('a tool with only an output picked names the output', () => {
    const hub = new FakeMidiHub();
    hub.add(receiver());
    const { chip } = mount(hub, { inputs: 'none', output: true });
    chip.test.pick('Demo receiver (simulated)', 'output');
    expect(chip.test.chipText()).toBe('Demo receiver');
  });

  it('inputs: all with only the demo: No MIDI device, before and after the grant', async () => {
    const hub = new FakeMidiHub();
    hub.add(new SimulatedInput({ id: 'sim-synth', name: 'Demo synth (simulated)' }));
    const { chip } = mount(hub, { inputs: 'all' });
    expect(chip.test.state()).toBe('none');
    expect(chip.test.chipText()).toBe('No MIDI device');
    const asked = chip.test.useMidi();
    hub.grant();
    await asked;
    expect(chip.test.chipText()).toBe('No MIDI device');
    expect(chip.selection().inputs).toEqual([]);
  });

  it('inputs: all counts connected hardware inputs only, without a picker', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.add(new SimulatedInput({ id: 'sim-synth', name: 'Demo synth (simulated)' }));
    const { chip } = mount(hub, { inputs: 'all' });
    hub.device('JD-Xi', 'input');
    expect(chip.test.chipText()).toBe('JD-Xi');
    hub.device('TB-3', 'input');
    expect(chip.test.chipText()).toBe('2 inputs');
    expect(chip.selection().inputs.map((p) => p.name)).toEqual(['JD-Xi', 'TB-3']);
    expect(chip.test.options('input')).toEqual([]);
    expect(() => chip.test.pick('JD-Xi')).toThrow();
  });
});

describe('MIDI popover states (§3.2)', () => {
  it('idle: Connect your devices, the lines and Use MIDI devices', () => {
    const { chip } = mount(new FakeMidiHub());
    expect(chip.test.panel()).toBe('idle');
    expect(chip.test.heading()).toBe('Connect your devices');
    expect(chip.test.lines()).toEqual([ASK, FIREFOX_ADDON]);
    expect(chip.test.button()).toBe('Use MIDI devices');
  });

  it('asking: the button reads Asking…, is disabled for the user and keeps focus', () => {
    const hub = new FakeMidiHub();
    const { chip } = mount(hub);
    chip.test.open();
    const btn = dialog().querySelector<HTMLButtonElement>('.mt-midi-ask')!;
    btn.focus();
    btn.click();
    expect(chip.test.panel()).toBe('asking');
    expect(chip.test.button()).toBe('Asking…');
    // aria-disabled, so focus stays on it (a disabled button drops focus to the page in Chromium).
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.disabled).toBe(false);
    expect(document.activeElement).toBe(btn);
    btn.click();
    expect(hub.requests).toBe(1);
    expect(() => chip.test.useMidi()).toThrow();
  });

  it('refused: heading, the refused line and Ask again, which asks again', async () => {
    const hub = new FakeMidiHub();
    const { chip } = mount(hub);
    void chip.test.useMidi();
    hub.refuse('SecurityError: Permission denied');
    expect(chip.test.panel()).toBe('refused');
    expect(chip.test.heading()).toBe('MIDI access was refused');
    expect(chip.test.lines()).toEqual([REFUSED]);
    expect(chip.test.button()).toBe('Ask again');
    // No raw browser error text in the popover (§3.7 Don't).
    expect(dialog().textContent).not.toContain('SecurityError');
    const again = dialog().querySelector<HTMLButtonElement>('.mt-midi-ask')!;
    again.click();
    expect(hub.requests).toBe(2);
    hub.grant();
    expect(chip.test.panel()).toBe('no-devices');
  });

  it('Firefox found no device: the Firefox line instead', () => {
    const hub = new FakeMidiHub();
    const { chip } = mount(hub);
    void chip.test.useMidi();
    hub.refuse(FIREFOX_ERROR);
    expect(chip.test.panel()).toBe('refused-firefox');
    expect(chip.test.heading()).toBe('MIDI access was refused');
    expect(chip.test.lines()).toEqual([FIREFOX_NO_DEVICE]);
    expect(chip.test.button()).toBe('Ask again');
  });

  it('no Web MIDI: heading, the Safari line and the tool line, no button', () => {
    const { chip } = mount(new FakeMidiHub({ status: 'unsupported' }));
    expect(chip.test.panel()).toBe('unsupported');
    expect(chip.test.heading()).toBe('Web MIDI is not available in this browser');
    expect(chip.test.lines()).toEqual([SAFARI, STILL_WORKS]);
    expect(chip.test.button()).toBeNull();
  });

  it('no devices: the no-devices line, no permission part', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.add(demo());
    const { chip } = mount(hub);
    expect(chip.test.panel()).toBe('no-devices');
    expect(chip.test.heading()).toBeNull();
    expect(chip.test.lines()).toEqual([NO_DEVICES]);
    expect(chip.test.button()).toBeNull();
  });

  it('lines() reads the no-devices line from the page', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const { chip } = mount(hub);
    chip.test.open();
    const shown = [...dialog().querySelectorAll('p')].find((p) => !p.closest('[hidden]') && p.textContent === NO_DEVICES)!;
    shown.textContent = 'Changed in the page';
    expect(chip.test.lines()).toEqual(['Changed in the page']);
  });

  it('ready with a device: no permission part and no lines', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const { chip } = mount(hub);
    hub.device('MicroFreak', 'input');
    expect(chip.test.panel()).toBe('ready');
    expect(chip.test.lines()).toEqual([]);
    expect(dialog().querySelector('section')!.hidden).toBe(true);
  });

  it('the permission part is a section named by its heading, which is a heading', () => {
    mount(new FakeMidiHub());
    const h2 = dialog().querySelector('h2')!;
    expect(h2.textContent).toBe('Connect your devices');
    expect(dialog().querySelector('section')!.getAttribute('aria-labelledby')).toBe(h2.id);
    expect(dialog().getAttribute('aria-label')).toBe('MIDI devices');
  });
});

describe('SysEx (only when the tool asks)', () => {
  it('a SysEx hub adds the why line and the SysEx add-on clause', () => {
    const { chip } = mount(new FakeMidiHub({ sysex: true }), { sysexWhy: LIBRARIAN_WHY });
    expect(chip.test.lines()).toEqual([ASK, LIBRARIAN_WHY, FIREFOX_ADDON_SYSEX]);
  });

  it('a hub without SysEx says nothing of SysEx, even with a why line given', () => {
    const { chip } = mount(new FakeMidiHub(), { sysexWhy: LIBRARIAN_WHY });
    expect(chip.test.lines()).toEqual([ASK, FIREFOX_ADDON]);
    expect(dialog().textContent).not.toContain('SysEx');
  });

  it('a SysEx hub without a why line is refused at mount', () => {
    expect(() => mount(new FakeMidiHub({ sysex: true }))).toThrow(/sysexWhy/);
  });
});

describe('port pickers', () => {
  it('Choose… first, then the groups MIDI devices and Simulated (no hardware)', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.add(demo());
    hub.device('MicroFreak', 'input');
    const { chip } = mount(hub);
    const sel = dialog().querySelector('select')!;
    expect(sel.options[0]!.textContent).toBe('Choose…');
    expect(sel.options[0]!.value).toBe('');
    expect([...sel.querySelectorAll('optgroup')].map((g) => [g.label, [...g.children].map((o) => o.textContent)])).toEqual([
      ['MIDI devices', ['MicroFreak']],
      ['Simulated (no hardware)', ['Demo sequencer (simulated)']],
    ]);
    expect(chip.test.options('input')).toEqual([
      { group: 'MIDI devices', label: 'MicroFreak', picked: false },
      { group: 'Simulated (no hardware)', label: 'Demo sequencer (simulated)', picked: false },
    ]);
    // The select is labelled, so tools' e2e find it with getByLabel('Input', { exact: true }).
    expect(dialog().querySelector(`label[for="${sel.id}"]`)!.textContent).toBe('Input');
  });

  it('several inputs are checkboxes in the same two groups under Inputs', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.add(demo());
    hub.device('MicroFreak', 'input');
    mount(hub, { inputs: 'several' });
    expect(dialog().querySelector('legend')!.textContent).toBe('Inputs');
    const groups = [...dialog().querySelectorAll('[role="group"]')];
    expect(groups.map((g) => document.getElementById(g.getAttribute('aria-labelledby')!)!.textContent)).toEqual(['MIDI devices', 'Simulated (no hardware)']);
    expect(groups.map((g) => [...g.querySelectorAll('label')].map((l) => l.textContent))).toEqual([['MicroFreak'], ['Demo sequencer (simulated)']]);
    expect(dialog().querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
  });

  it('input and output pickers with the tool’s labels (Profiles)', () => {
    const hub = new FakeMidiHub();
    hub.add(receiver());
    const { chip } = mount(hub, { output: true, labels: { input: 'Input for replies', output: 'Output' } });
    expect([...dialog().querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Input for replies', 'Output']);
    expect(chip.test.options('output')).toEqual([{ group: 'Simulated (no hardware)', label: 'Demo receiver (simulated)', picked: false }]);
  });

  it('picking a simulated port never asks for MIDI permission, nor does opening the popover', () => {
    const hub = new FakeMidiHub();
    hub.add(demo());
    const { chip, changes } = mount(hub);
    chip.test.open();
    const sel = dialog().querySelector('select')!;
    sel.value = 'sim-demo';
    sel.dispatchEvent(new Event('change'));
    expect(hub.requests).toBe(0);
    expect(hub.status).toBe('idle');
    expect(changes).toHaveLength(1);
    expect(changes[0]!.state).toBe('demo');
    expect(changes[0]!.inputs.map((p) => p.name)).toEqual(['Demo sequencer (simulated)']);
  });

  it('a user’s checkbox tick and untick reach the tool', () => {
    const hub = new FakeMidiHub();
    hub.add(demo());
    hub.add(new SimulatedInput({ id: 'sim-two', name: 'Second (simulated)' }));
    const { chip, changes } = mount(hub, { inputs: 'several' });
    // Each pick redraws the list, so each click finds its box again, as a user's next click would.
    const box = (i: number) => dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[i]!;
    box(0).click();
    box(1).click();
    expect(chip.test.chipText()).toBe('2 inputs');
    expect(box(0).checked && box(1).checked).toBe(true);
    box(0).click();
    expect(chip.test.chipText()).toBe('Second');
    expect(changes.map((c) => c.inputs.map((p) => p.id))).toEqual([['sim-demo'], ['sim-demo', 'sim-two'], ['sim-two']]);
  });

  it('requestIfGranted is called once on mount; a page granted before connects silently', () => {
    const hub = new FakeMidiHub();
    hub.grantedBefore = true;
    const { chip } = mount(hub);
    expect(hub.silentRequests).toBe(1);
    expect(hub.requests).toBe(0);
    expect(chip.test.panel()).toBe('no-devices');
  });

  it('setSelection by name binds a remembered hardware port once the grant lists it', async () => {
    const hub = new FakeMidiHub();
    hub.device('MicroFreak', 'input');
    const { chip, changes } = mount(hub);
    chip.setSelection({ inputs: ['MicroFreak'] });
    expect(chip.test.chipText()).toBe('No MIDI device');
    const asked = chip.test.useMidi();
    hub.grant();
    await asked;
    expect(chip.test.state()).toBe('connected');
    expect(chip.test.chipText()).toBe('MicroFreak');
    expect(changes.at(-1)!.inputs.map((p) => p.name)).toEqual(['MicroFreak']);
  });

  it('setSelection by name binds a device plugged in later; a user pick drops what is pending', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    hub.add(demo());
    const { chip } = mount(hub, { output: true });
    chip.setSelection({ inputs: ['MicroFreak'], output: 'TB-3' });
    hub.device('TB-3', 'output');
    expect(chip.test.options('output')).toEqual([{ group: 'MIDI devices', label: 'TB-3', picked: true }]);
    chip.test.pick('Demo sequencer (simulated)');
    hub.device('MicroFreak', 'input');
    expect(chip.test.chipText()).toBe('Demo sequencer');
  });

  it('setBusy disables the checkboxes too', () => {
    const hub = new FakeMidiHub();
    hub.add(demo());
    const { chip } = mount(hub, { inputs: 'several' });
    chip.setBusy(true);
    expect([...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((b) => b.disabled)).toEqual([true]);
  });

  it('setSelection picks by id and tells the tool; setBusy disables the pickers', () => {
    const hub = new FakeMidiHub();
    hub.add(demo());
    const { chip, changes } = mount(hub);
    chip.setSelection({ inputs: ['sim-demo'] });
    expect(chip.test.chipText()).toBe('Demo sequencer');
    expect(changes).toHaveLength(1);
    chip.setBusy(true);
    expect(dialog().querySelector('select')!.disabled).toBe(true);
    expect(() => chip.test.pick(null)).toThrow(/busy/);
    chip.setBusy(false);
    chip.test.pick(null);
    expect(chip.test.chipText()).toBe('No MIDI device');
  });
});

describe('unplugging a picked port', () => {
  it('stays listed as (unplugged), the tool hears it, and a replug by name picks it again', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const port = hub.device('MicroFreak', 'input');
    const { chip, changes } = mount(hub);
    chip.test.pick('MicroFreak');
    hub.unplug(port);
    expect(chip.test.options('input')).toEqual([{ group: 'MIDI devices', label: 'MicroFreak (unplugged)', picked: true }]);
    expect(changes.at(-1)).toEqual({ state: 'unplugged', inputs: [], output: null, unplugged: { name: 'MicroFreak', direction: 'input' } });
    hub.plugIn(port);
    expect(chip.test.state()).toBe('connected');
    expect(chip.test.chipText()).toBe('MicroFreak');
  });

  it('a port the hub forgets stays as a ghost; a new port of the same name takes its place', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const port = hub.device('MicroFreak', 'input');
    const { chip, changes } = mount(hub);
    chip.test.pick('MicroFreak');
    hub.remove(port);
    expect(chip.test.chipText()).toBe('MicroFreak unplugged');
    expect(chip.test.options('input')).toEqual([{ group: 'MIDI devices', label: 'MicroFreak (unplugged)', picked: true }]);
    const back = hub.device('MicroFreak', 'input');
    expect(chip.test.chipText()).toBe('MicroFreak');
    expect(changes.at(-1)!.inputs).toEqual([back]);
  });

  it('an unplugged picked output (Profiles) is named on the chip and to the tool', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const tb3 = hub.device('TB-3', 'output');
    const { chip, changes } = mount(hub, { inputs: 'one', output: true, labels: { input: 'Input for replies' } });
    chip.test.pick('TB-3', 'output');
    hub.unplug(tb3);
    expect(chip.test.state()).toBe('unplugged');
    expect(chip.test.chipText()).toBe('TB-3 unplugged');
    expect(chip.test.dot()).toBe('accent');
    expect(chip.test.options('output')).toEqual([{ group: 'MIDI devices', label: 'TB-3 (unplugged)', picked: true }]);
    expect(changes.at(-1)).toEqual({ state: 'unplugged', inputs: [], output: null, unplugged: { name: 'TB-3', direction: 'output' } });
  });

  it('with an input and the output both unplugged, the input is the one named', () => {
    const hub = new FakeMidiHub({ status: 'ready' });
    const mf = hub.device('MicroFreak', 'input');
    const tb3 = hub.device('TB-3', 'output');
    const { chip, changes } = mount(hub, { inputs: 'one', output: true });
    chip.test.pick('MicroFreak', 'input');
    chip.test.pick('TB-3', 'output');
    hub.unplug(tb3);
    hub.unplug(mf);
    expect(chip.test.chipText()).toBe('MicroFreak unplugged');
    expect(changes.at(-1)).toEqual({ state: 'unplugged', inputs: [], output: null, unplugged: { name: 'MicroFreak', direction: 'input' } });
  });

  it('a simulated port removed shows its short name unplugged', () => {
    const hub = new FakeMidiHub();
    const d: MidiPort = demo();
    hub.add(d);
    const { chip } = mount(hub);
    chip.test.pick('Demo sequencer (simulated)');
    hub.remove(d);
    expect(chip.test.chipText()).toBe('Demo sequencer unplugged');
  });
});

describe('popover mechanics', () => {
  it('a click opens it and focuses it; Escape closes it with focus back on the chip', () => {
    const { chip } = mount(new FakeMidiHub());
    chipButton().click();
    expect(chip.test.isOpen()).toBe(true);
    expect(chipButton().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(dialog());
    key(dialog(), 'Escape');
    expect(chip.test.isOpen()).toBe(false);
    expect(chipButton().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chipButton());
  });

  it("the tool's own way in (Record with no input): open() opens it and focuses it without asking; close() returns focus", () => {
    const hub = new FakeMidiHub();
    const { chip } = mount(hub);
    const record = document.createElement('button');
    document.body.append(record);
    record.focus();
    chip.open();
    expect(chip.test.isOpen()).toBe(true);
    expect(chipButton().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(dialog());
    expect(hub.requests).toBe(0);
    chip.close();
    expect(chip.test.isOpen()).toBe(false);
    expect(document.activeElement).toBe(chipButton());
    record.remove();
  });

  it('Escape stops there: the tool’s own Escape does not run while it closes the popover', () => {
    const { chip } = mount(new FakeMidiHub());
    const tool = vi.fn();
    document.addEventListener('keydown', tool);
    chip.test.open();
    key(dialog(), 'Escape');
    expect(tool).not.toHaveBeenCalled();
    key(document.body, 'Escape');
    expect(tool).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', tool);
  });

  it('a press outside closes it; focus that was inside goes back to the chip', () => {
    const { chip } = mount(new FakeMidiHub());
    const outside = document.body.appendChild(document.createElement('div'));
    chip.test.open();
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(chip.test.isOpen()).toBe(false);
    expect(document.activeElement).toBe(chipButton());
  });

  it('a press inside does not close it', () => {
    const { chip } = mount(new FakeMidiHub());
    chip.test.open();
    dialog().querySelector('h2')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(chip.test.isOpen()).toBe(true);
  });

  it('the chip pressed again closes it', () => {
    const { chip } = mount(new FakeMidiHub());
    chipButton().click();
    chipButton().click();
    expect(chip.test.isOpen()).toBe(false);
  });

  it('one popover open at a time', () => {
    const a = mount(new FakeMidiHub()).chip;
    const b = mount(new FakeMidiHub(), {}, document.body.appendChild(document.createElement('div'))).chip;
    a.test.open();
    b.test.open();
    expect(a.test.isOpen()).toBe(false);
    expect(b.test.isOpen()).toBe(true);
  });

  it('Tab out of the popover closes it', () => {
    const { chip } = mount(new FakeMidiHub());
    const after = document.body.appendChild(document.createElement('button'));
    chip.test.open();
    dialog().dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: after }));
    expect(chip.test.isOpen()).toBe(false);
  });

  it('Escape in a text field, textarea or contenteditable is the field’s; elsewhere it closes', () => {
    const { chip } = mount(new FakeMidiHub());
    const field = document.createElement('input');
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    // jsdom has no layout, so isContentEditable is false there; the attribute is what browsers go by.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    const select = document.createElement('select');
    chip.setup.append(field, area, editable, select);
    chip.test.open();
    for (const t of [field, area, editable]) {
      expect(key(t, 'Escape')).toBe(true); // not prevented
      expect(chip.test.isOpen()).toBe(true);
    }
    key(select, 'Escape');
    expect(chip.test.isOpen()).toBe(false);
  });

  it('the Setup slot takes the tool’s content', () => {
    const { chip } = mount(new FakeMidiHub());
    chip.setup.append('Setup: Studio');
    expect(dialog().lastElementChild!.textContent).toBe('Setup: Studio');
  });
});

describe('dispose', () => {
  it('removes every listener on the hub and the document, and the chip', () => {
    const hub = new FakeMidiHub();
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const winAdd = vi.spyOn(window, 'addEventListener');
    const { chip } = mount(hub);
    expect(hub.listeners).toBe(2);
    chip.test.open();
    chip.dispose();
    expect(hub.listeners).toBe(0);
    expect(winAdd).not.toHaveBeenCalled();
    const key = (c: unknown[]) => `${String(c[0])}:${String(c[2])}`;
    expect(remove.mock.calls.map(key).sort()).toEqual(add.mock.calls.map(key).sort());
    expect(add.mock.calls.map(key).sort()).toEqual(['keydown:true', 'pointerdown:true']);
    expect(slot.children).toHaveLength(0);
  });
});

describe('refusedNotice (§3.7: a take was waiting for MIDI)', () => {
  it('the refused line, kind problem, and Ask again asking the hub', () => {
    const request = vi.fn(async () => 'denied' as const);
    const n = refusedNotice({ error: 'SecurityError: Permission denied', request });
    expect(n).toEqual({ id: 'midi-refused', kind: 'problem', state: 'MIDI access was refused.', text: REFUSED_NOTICE, actions: [{ label: 'Ask again', onClick: expect.any(Function) }] });
    n.actions![0]!.onClick();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('Firefox found no device: the short Firefox line', () => {
    const n = refusedNotice({ error: FIREFOX_ERROR, request: async () => 'denied' });
    expect(n.state).toBe('MIDI access was refused.');
    expect(n.text).toBe(FIREFOX_NOTICE);
    expect(n.actions!.map((a) => a.label)).toEqual(['Ask again']);
  });

  it('shows in the real notice bar, and its Ask again asks the hub', () => {
    const hub = new FakeMidiHub();
    void hub.request();
    hub.refuse('SecurityError: Permission denied');
    const bar = showNotice(slot, refusedNotice(hub));
    expect(bar.test.read()).toEqual({ id: 'midi-refused', kind: 'problem', state: 'MIDI access was refused.', text: REFUSED_NOTICE, actions: ['Ask again'] });
    expect(noticeBar(slot).current()).toBe('midi-refused');
    [...slot.querySelectorAll('button')].find((b) => b.textContent === 'Ask again')!.click();
    expect(hub.requests).toBe(2);
    expect(hub.status).toBe('requesting');
    bar.dispose();
  });
});
