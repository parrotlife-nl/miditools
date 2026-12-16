/**
 * The MIDI chip in the app bar and the MIDI popover it opens (ui-conventions §3.2, §8.0 #2; DESIGN.md, Chip and
 * Popover). It works over a MidiHub: it shows the permission state, offers the ports the tool asks for and tells the
 * tool what is picked. It keeps the picked ports, because the chip's text is about them (§3.2); anything a tool keeps
 * across visits (a setup's ports) the tool restores with setSelection.
 */
import type { MidiHub, MidiInputPort, MidiOutputPort, MidiPort, MidiStatus, PortDirection, PortKind } from '@miditools/core';
import { h } from './dom';
import { attachPopover } from './popover';
import { noMidiDevicesCard, noWebMidiCard, type Notice } from './states';
import './midichip.css';

/** What the chip needs from a MidiHub; MidiHub itself and FakeMidiHub fit. */
export type MidiChipHub = Pick<
  MidiHub,
  'status' | 'error' | 'sysex' | 'inputs' | 'outputs' | 'request' | 'requestIfGranted' | 'onStateChange' | 'onStatusChange'
>;

/**
 * The chip's rows in ui-conventions §3.2, in the order they win: unplugged, asking, refused, no Web MIDI, connected
 * (granted, a port in use), demo (not asked yet, a port in use), none. `none` also covers granted with nothing in use.
 */
export type MidiChipState = 'none' | 'demo' | 'asking' | 'connected' | 'refused' | 'unsupported' | 'unplugged';

/** What the popover's permission part shows. `refused-firefox`: Firefox refused because it found no device. */
export type MidiPanelState = 'idle' | 'asking' | 'refused' | 'refused-firefox' | 'unsupported' | 'no-devices' | 'ready';

/**
 * Which inputs the tool takes: one (a select), several (checkboxes, Analyzer), all connected ones without a picker
 * (Librarian), or none here (Timing keeps its pickers in its tool bar and tells the chip with setSelection).
 */
export type MidiChipInputs = 'one' | 'several' | 'all' | 'none';

export interface MidiChipOptions {
  inputs: MidiChipInputs;
  /** An output select, for tools that send. */
  output?: boolean;
  /** Picker labels; default `Input`, `Inputs` (several) and `Output`. Profiles: `Input for replies`. */
  labels?: { input?: string; output?: string };
  /** SysEx tools (the hub asks for SysEx): the one line saying why (§3.2). Required with a SysEx hub. */
  sysexWhy?: string;
  /** The tool's line under the no-Web-MIDI text saying what still works (§3.2). */
  worksWithoutMidi: string;
  /** Every change of the state or of the ports in use, whatever caused it (a pick, setSelection, a replug). */
  onChange?: (selection: MidiChipSelection) => void;
}

export interface MidiChipSelection {
  state: MidiChipState;
  /**
   * Inputs in use and connected: the picked ones, or with `inputs: 'all'` every connected hardware input (the
   * simulated ports a tool always lists are offered, not in use).
   */
  inputs: MidiInputPort[];
  /** The picked output, when connected. */
  output: MidiOutputPort | null;
  /**
   * A picked port that is unplugged (its full name for the tool's notice, and which picker it was in), else null. The
   * chip and a notice name one port: with an input and the output both gone, the input is named.
   */
  unplugged: MidiChipUnplugged | null;
}

export interface MidiChipUnplugged {
  name: string;
  direction: 'input' | 'output';
}

/** One entry in a port list, as shown. */
export interface MidiChipOption {
  group: 'MIDI devices' | 'Simulated (no hardware)';
  label: string;
  picked: boolean;
}

/** What tools' tests read and drive, without the chip's DOM. */
export interface MidiChipTestHook {
  state(): MidiChipState;
  /** The chip's text without the dot: `Demo sequencer`, `No MIDI device`. */
  chipText(): string;
  /** The dot's colour token, or null when there is none. */
  dot(): 'data' | 'accent' | null;
  panel(): MidiPanelState;
  /** The popover's heading, when its permission part shows one. */
  heading(): string | null;
  /** The permission part's lines, in order (the no-devices line included). */
  lines(): string[];
  /** The permission button's text (`Use MIDI devices`, `Asking…`, `Ask again`), or null when there is none. */
  button(): string | null;
  isOpen(): boolean;
  open(): void;
  /** Closes as Escape does: focus goes back to the chip. */
  close(): void;
  /** The options of a picker, `Choose…` left out; empty when the tool has no such picker. */
  options(direction: PortDirection): MidiChipOption[];
  /**
   * Picks a port by its full name, as the user would: replaces the pick of a single select, adds a checkbox with
   * `inputs: 'several'`. Null clears the picker. Throws when no such port or picker exists.
   */
  pick(name: string | null, direction?: PortDirection): void;
  /** Presses Use MIDI devices or Ask again. Throws when the popover shows neither. */
  useMidi(): Promise<MidiStatus>;
}

export interface MidiChip {
  /** The chip and its popover. */
  readonly el: HTMLElement;
  /** The popover's Setup part (§3.2 #3): the tool fills it; it takes no space while empty. */
  readonly setup: HTMLElement;
  selection(): MidiChipSelection;
  /**
   * Opens the popover, for a tool's own way in: Record with no input, §3.8's `Use your own device`. It never asks for
   * MIDI permission; focus goes into the popover and back to the chip when it closes.
   */
  open(): void;
  /** Closes the popover, focus back on the chip. */
  close(): void;
  /**
   * Picks ports by id or by name (Core §4.1: devices are recognised by name) without a user action, such as a setup's
   * remembered ports. A port the hub doesn't list yet is picked as soon as it appears (after a grant, a plug-in).
   */
  setSelection(sel: { inputs?: readonly string[]; output?: string | null }): void;
  /** While a run, backup or restore needs its ports, the pickers are disabled. */
  setBusy(busy: boolean): void;
  readonly test: MidiChipTestHook;
  /** Removes the chip and every listener it put on the hub and the document. */
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------------- wording (§3.2)

const GROUP_HW = 'MIDI devices';
const GROUP_SIM = 'Simulated (no hardware)';
const ASK_LINE = 'The browser asks once before this page may use MIDI devices.';
const REFUSED_HEADING = 'MIDI access was refused';
const REFUSED_LINE =
  'Allow MIDI devices for this site: click the icon left of the address bar, then press Ask again. In Firefox, the add-on asks first.';
// The notice bar holds one line, so its texts are the short forms (PM ruling, #8).
const REFUSED_NOTICE = 'Allow MIDI devices for this site with the icon left of the address bar, then press Ask again.';
const FIREFOX_NOTICE = 'Firefox found no MIDI device: connect it, restart Firefox, then press Ask again.';
const FIREFOX_LINE =
  'Firefox found no MIDI device, so it did not offer access. Connect and switch on your device, quit Firefox completely, start it again and try again. Or use Chrome or Edge.';
// The designed states' wording lives once, in states.ts; the popover shows the no-devices card as one line.
const NO_DEVICES = noMidiDevicesCard();
const NO_DEVICES_LINE = `${NO_DEVICES.heading}. ${NO_DEVICES.lines![0]}`;

/** Firefox's refusal when it sees no device names its add-on; Analyzer's and Score's tests of it are the reference. */
const firefoxNoDevice = (error: string) => /site permission add-on/i.test(error);

/** `Demo sequencer (simulated)` → `Demo sequencer`: the chip uses the short name (§3.6). */
const shortName = (name: string) => name.replace(/ \(simulated\)$/, '');

// ---------------------------------------------------------------------------------------------------- refused notice

/**
 * The notice for a refused MIDI request while a take waited for it (ui-conventions §3.7): the short refused line, or
 * the short Firefox no-device line; Ask again asks the hub again.
 */
export function refusedNotice(hub: Pick<MidiChipHub, 'error' | 'request'>): Notice {
  return {
    id: 'midi-refused',
    kind: 'problem',
    state: 'MIDI access was refused.',
    text: firefoxNoDevice(hub.error) ? FIREFOX_NOTICE : REFUSED_NOTICE,
    actions: [{ label: 'Ask again', onClick: () => void hub.request() }],
  };
}

// ---------------------------------------------------------------------------------------------------- the chip

interface PortRef {
  id: string;
  name: string;
  kind: PortKind;
}

let counter = 0;

export function midiChip(slot: HTMLElement, hub: MidiChipHub, options: MidiChipOptions): MidiChip {
  if (hub.sysex && !options.sysexWhy) throw new Error('midiChip: a SysEx hub needs options.sysexWhy (ui-conventions §3.2)');
  const uid = `mt-midi-${++counter}`;
  const mode = options.inputs;
  const inputLabel = options.labels?.input ?? (mode === 'several' ? 'Inputs' : 'Input');
  const outputLabel = options.labels?.output ?? 'Output';

  const picked: { inputs: PortRef[]; output: PortRef | null } = { inputs: [], output: null };
  /** setSelection's ids or names the hub doesn't list yet; bound when they appear. */
  const pending: { inputs: string[]; output: string | null } = { inputs: [], output: null };
  let busy = false;

  // Chip.
  const dot = h('span', { class: 'mt-midi-dot', 'aria-hidden': 'true' });
  const text = h('span', { class: 'mt-midi-text' });
  const chip = h(
    'button',
    { class: 'chip mt-midi-chip', type: 'button', 'aria-haspopup': 'dialog', title: 'MIDI devices and ports' },
    dot,
    text,
    // DESIGN.md's app-bar drawing shows the chip as `● Demo sequencer ▾`: the caret says it opens something.
    h('span', { class: 'mt-midi-caret', 'aria-hidden': 'true' }, '▾'),
  );

  // Pickers.
  const inputSelect = mode === 'one' ? h('select', { class: 'mt-midi-select', id: `${uid}-in` }) : null;
  const inputChecks = mode === 'several' ? h('div', { class: 'mt-midi-checks' }) : null;
  const outputSelect = options.output ? h('select', { class: 'mt-midi-select', id: `${uid}-out` }) : null;
  const field = (sel: HTMLSelectElement, label: string) =>
    h('div', { class: 'mt-midi-field' }, h('label', { class: 'mt-midi-label', for: sel.id }, label), sel);
  const ports = h(
    'div',
    { class: 'mt-midi-ports' },
    inputSelect && field(inputSelect, inputLabel),
    inputChecks && h('fieldset', { class: 'mt-midi-fieldset' }, h('legend', { class: 'mt-midi-label' }, inputLabel), inputChecks),
    outputSelect && field(outputSelect, outputLabel),
  );
  ports.hidden = !inputSelect && !inputChecks && !outputSelect;

  // Permission.
  const heading = h('h2', { class: 'mt-midi-heading', id: `${uid}-heading` });
  const lines = h('div', { class: 'mt-midi-lines' });
  const permButton = h('button', { class: 'btn primary mt-midi-ask', type: 'button' });
  const perm = h('section', { class: 'mt-midi-perm', 'aria-labelledby': heading.id }, heading, lines, permButton);
  const noDevices = h('p', { class: 'mt-midi-line mt-midi-none' }, NO_DEVICES_LINE);

  const setup = h('div', { class: 'mt-midi-setup' });
  const pop = h('div', { class: 'mt-midi-pop', id: `${uid}-pop`, role: 'dialog', 'aria-label': 'MIDI devices' }, ports, perm, noDevices, setup);
  const el = h('div', { class: 'mt-midi' }, chip, pop);
  slot.append(el);
  const popover = attachPopover(chip, pop, el);

  // ------------------------------------------------------------------------------------------------ state

  const all = (): MidiPort[] => [...hub.inputs(), ...hub.outputs()];
  const listOf = (d: PortDirection): MidiPort[] => (d === 'input' ? hub.inputs() : hub.outputs());
  const live = (p: MidiPort | undefined | null): p is MidiPort => !!p && p.state === 'connected';

  /** A picked port that went away comes back by name, with whatever id the browser gives it now (Core §4.1). */
  function rebind(ref: PortRef, d: PortDirection) {
    const list = listOf(d);
    if (live(list.find((p) => p.id === ref.id))) return;
    const again = list.find((p) => p.name === ref.name && live(p));
    if (again) ref.id = again.id;
  }

  function panelState(): MidiPanelState {
    switch (hub.status) {
      case 'unsupported': return 'unsupported';
      case 'idle': return 'idle';
      case 'requesting': return 'asking';
      case 'denied': return firefoxNoDevice(hub.error) ? 'refused-firefox' : 'refused';
      case 'ready': return all().some((p) => p.kind === 'hardware' && live(p)) ? 'ready' : 'no-devices';
    }
  }

  const find = (key: string, d: PortDirection) => listOf(d).find((p) => p.id === key) ?? listOf(d).find((p) => p.name === key);

  /** Binds pending ids or names whose ports are listed now. */
  function bindPending() {
    pending.inputs = pending.inputs.filter((key) => {
      const p = find(key, 'input');
      if (!p) return true;
      if (!picked.inputs.some((r) => r.id === p.id)) picked.inputs.push({ id: p.id, name: p.name, kind: p.kind });
      return false;
    });
    if (pending.output) {
      const p = find(pending.output, 'output');
      if (p) {
        picked.output = { id: p.id, name: p.name, kind: p.kind };
        pending.output = null;
      }
    }
  }

  function snapshot(): MidiChipSelection & { label: string | null } {
    bindPending();
    for (const r of picked.inputs) rebind(r, 'input');
    if (picked.output) rebind(picked.output, 'output');
    const ins = hub.inputs();
    const outs = hub.outputs();
    const inputs = mode === 'all' ? ins.filter((p) => p.kind === 'hardware' && live(p)) : picked.inputs.map((r) => ins.find((p) => p.id === r.id)).filter(live) as MidiInputPort[];
    const out = picked.output ? outs.find((p) => p.id === picked.output!.id) : undefined;
    const output = live(out) ? (out as MidiOutputPort) : null;
    const goneIn = picked.inputs.find((r) => !live(ins.find((p) => p.id === r.id)));
    const gone: MidiChipUnplugged | undefined = goneIn
      ? { name: goneIn.name, direction: 'input' }
      : picked.output && !output
        ? { name: picked.output.name, direction: 'output' }
        : undefined;
    const label = inputs.length > 1 ? `${inputs.length} inputs` : inputs.length ? shortName(inputs[0]!.name) : output ? shortName(output.name) : null;
    let state: MidiChipState;
    // §3.2's table, top row first: a demo in use doesn't hide a refusal or a missing Web MIDI.
    if (gone) state = 'unplugged';
    else if (hub.status === 'requesting') state = 'asking';
    else if (hub.status === 'denied') state = 'refused';
    else if (hub.status === 'unsupported') state = 'unsupported';
    else if (!label) state = 'none';
    else state = hub.status === 'ready' ? 'connected' : 'demo';
    return { state, inputs, output, unplugged: gone ?? null, label: gone ? shortName(gone.name) : label };
  }

  const CHIP_TEXT: Record<MidiChipState, (label: string) => string> = {
    none: () => 'No MIDI device',
    demo: (l) => l,
    asking: () => 'Asking for MIDI…',
    connected: (l) => l,
    refused: () => 'MIDI refused',
    unsupported: () => 'No Web MIDI here',
    unplugged: (l) => `${l} unplugged`,
  };
  const DOT: Record<MidiChipState, 'data' | 'accent' | null> = {
    none: null, demo: 'data', asking: null, connected: 'data', refused: 'accent', unsupported: null, unplugged: 'accent',
  };

  // ------------------------------------------------------------------------------------------------ rendering

  /** Port options in §3.2's two groups; a picked port the hub no longer lists stays as `(unplugged)`. */
  function entries(d: PortDirection): { id: string; group: MidiChipOption['group']; label: string }[] {
    const refs = d === 'input' ? picked.inputs : picked.output ? [picked.output] : [];
    const listed: PortRef[] = listOf(d).map((p) => ({ id: p.id, name: p.name, kind: p.kind }));
    const ghosts = refs.filter((r) => !listed.some((p) => p.id === r.id));
    const stateOf = (id: string) => listOf(d).find((p) => p.id === id)?.state ?? 'disconnected';
    return [...listed, ...ghosts]
      .map((r) => ({
        id: r.id,
        group: (r.kind === 'hardware' ? GROUP_HW : GROUP_SIM) as MidiChipOption['group'],
        label: stateOf(r.id) === 'connected' ? r.name : `${r.name} (unplugged)`,
      }))
      // Hardware first, then simulated, each in the hub's order.
      .sort((a, b) => Number(a.group === GROUP_SIM) - Number(b.group === GROUP_SIM));
  }

  function fillSelect(sel: HTMLSelectElement, d: PortDirection, value: string) {
    const list = entries(d);
    const groups = [GROUP_HW, GROUP_SIM]
      .map((g) => [g, list.filter((e) => e.group === g)] as const)
      .filter(([, es]) => es.length)
      .map(([g, es]) => h('optgroup', { label: g }, es.map((e) => h('option', { value: e.id }, e.label))));
    sel.replaceChildren(h('option', { value: '' }, 'Choose…'), ...groups);
    sel.value = value;
    sel.disabled = busy;
  }

  function fillChecks(box: HTMLElement) {
    const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLInputElement).value : null;
    const list = entries('input');
    box.replaceChildren(
      ...[GROUP_HW, GROUP_SIM]
        .map((g) => [g, list.filter((e) => e.group === g)] as const)
        .filter(([, es]) => es.length)
        .map(([g, es], i) => {
          const gid = `${uid}-group-${i}`;
          return h(
            'div',
            { class: 'mt-midi-group', role: 'group', 'aria-labelledby': gid },
            h('p', { class: 'mt-midi-group-name', id: gid }, g),
            es.map((e) =>
              h(
                'label',
                { class: 'mt-midi-check' },
                h('input', { type: 'checkbox', value: e.id, checked: picked.inputs.some((r) => r.id === e.id), disabled: busy }),
                e.label,
              ),
            ),
          );
        }),
    );
    if (focused) [...box.querySelectorAll('input')].find((i) => i.value === focused)?.focus();
  }

  function renderPerm(p: MidiPanelState) {
    const sysex = hub.sysex;
    let head: string | null = null;
    let ls: string[] = [];
    let btn: string | null = null;
    if (p === 'idle' || p === 'asking') {
      head = 'Connect your devices';
      ls = [
        ASK_LINE,
        ...(sysex ? [options.sysexWhy!] : []),
        `Firefox asks you to add a site-permission add-on for MIDI${sysex ? ', and asks again for SysEx' : ''}.`,
      ];
      btn = p === 'asking' ? 'Asking…' : 'Use MIDI devices';
    } else if (p === 'refused' || p === 'refused-firefox') {
      head = REFUSED_HEADING;
      ls = [p === 'refused-firefox' ? FIREFOX_LINE : REFUSED_LINE];
      btn = 'Ask again';
    } else if (p === 'unsupported') {
      const card = noWebMidiCard(options.worksWithoutMidi);
      head = card.heading;
      ls = [...(card.lines ?? [])];
    }
    perm.hidden = !head;
    heading.textContent = head ?? '';
    lines.replaceChildren(...ls.map((l) => h('p', { class: 'mt-midi-line' }, l)));
    permButton.hidden = !btn;
    permButton.textContent = btn ?? '';
    // aria-disabled, not disabled: a disabled button drops focus to the page, and the user just pressed it.
    if (p === 'asking') permButton.setAttribute('aria-disabled', 'true');
    else permButton.removeAttribute('aria-disabled');
    noDevices.hidden = p !== 'no-devices';
  }

  let lastKey = '';
  function update() {
    const hadFocus = popover.isOpen() && pop.contains(document.activeElement);
    const snap = snapshot();
    text.textContent = CHIP_TEXT[snap.state](snap.label ?? '');
    chip.setAttribute('aria-label', `MIDI: ${text.textContent}`);
    const d = DOT[snap.state];
    dot.hidden = !d;
    if (d) dot.dataset.dot = d;
    else delete dot.dataset.dot;
    chip.dataset.state = snap.state;
    if (inputSelect) fillSelect(inputSelect, 'input', picked.inputs[0]?.id ?? '');
    if (inputChecks) fillChecks(inputChecks);
    if (outputSelect) fillSelect(outputSelect, 'output', picked.output?.id ?? '');
    renderPerm(panelState());
    // A control that held focus was hidden or disabled (the button while asking): keep focus in the popover.
    if (hadFocus && !pop.contains(document.activeElement)) pop.focus();

    const key = JSON.stringify([snap.state, snap.inputs.map((p) => p.id), snap.output?.id ?? null, snap.unplugged]);
    if (key === lastKey) return;
    const first = !lastKey;
    lastKey = key;
    if (!first) options.onChange?.({ state: snap.state, inputs: snap.inputs, output: snap.output, unplugged: snap.unplugged });
  }

  // ------------------------------------------------------------------------------------------------ actions

  /** A ref for a port the user or the tool picked: from the hub's list, or the ghost of a picked unplugged one. */
  function refFor(id: string, d: PortDirection): PortRef | null {
    const p = listOf(d).find((x) => x.id === id);
    if (p) return { id: p.id, name: p.name, kind: p.kind };
    const old = d === 'input' ? picked.inputs.find((r) => r.id === id) : picked.output?.id === id ? picked.output : null;
    return old ? { ...old } : null;
  }

  // Picking never asks for MIDI permission (§3.2): only the permission button calls request().
  function pickInput(id: string, on: boolean) {
    pending.inputs = [];
    if (mode === 'one') picked.inputs = [];
    picked.inputs = picked.inputs.filter((r) => r.id !== id);
    const ref = on && id ? refFor(id, 'input') : null;
    if (ref) picked.inputs.push(ref);
    update();
  }
  function pickOutput(id: string) {
    pending.output = null;
    picked.output = id ? refFor(id, 'output') : null;
    update();
  }

  inputSelect?.addEventListener('change', () => pickInput(inputSelect.value, true));
  outputSelect?.addEventListener('change', () => pickOutput(outputSelect.value));
  inputChecks?.addEventListener('change', (e) => {
    const box = e.target as HTMLInputElement;
    pickInput(box.value, box.checked);
  });
  const asking = () => permButton.getAttribute('aria-disabled') === 'true';
  permButton.addEventListener('click', () => {
    if (!asking()) void hub.request();
  });

  const offStatus = hub.onStatusChange(() => update());
  const offPorts = hub.onStateChange(() => update());
  update();
  // A page that was granted MIDI before connects silently on load (§3.2); a no-op otherwise.
  void hub.requestIfGranted();

  const selection = (): MidiChipSelection => {
    const { label: _label, ...sel } = snapshot();
    return sel;
  };

  let disposed = false;
  const api: MidiChip = {
    el,
    setup,
    selection,
    setSelection(sel) {
      if (sel.inputs && mode !== 'all') {
        picked.inputs = [];
        pending.inputs = [...(mode === 'one' ? sel.inputs.slice(0, 1) : sel.inputs)];
      }
      if (sel.output !== undefined && options.output) {
        picked.output = null;
        pending.output = sel.output || null;
      }
      update();
    },
    open: () => popover.open(),
    close: () => popover.close(true),
    setBusy(b) {
      busy = b;
      update();
    },
    test: {
      state: () => snapshot().state,
      chipText: () => text.textContent ?? '',
      dot: () => (dot.hidden ? null : (dot.dataset.dot as 'data' | 'accent')),
      panel: panelState,
      heading: () => (perm.hidden ? null : heading.textContent),
      lines: () => [...(perm.hidden ? [] : [...lines.children].map((p) => p.textContent ?? '')), ...(noDevices.hidden ? [] : [noDevices.textContent ?? ''])],
      button: () => (perm.hidden || permButton.hidden ? null : permButton.textContent),
      isOpen: () => popover.isOpen(),
      open: () => popover.open(),
      close: () => popover.close(true),
      options(d) {
        const has = d === 'input' ? mode === 'one' || mode === 'several' : !!options.output;
        if (!has) return [];
        const ids = d === 'input' ? picked.inputs.map((r) => r.id) : picked.output ? [picked.output.id] : [];
        return entries(d).map((e) => ({ group: e.group, label: e.label, picked: ids.includes(e.id) }));
      },
      pick(name, d = 'input') {
        const has = d === 'input' ? mode === 'one' || mode === 'several' : !!options.output;
        if (!has) throw new Error(`midiChip: no ${d} picker`);
        if (busy) throw new Error('midiChip: the pickers are disabled while busy');
        if (name === null) {
          if (d === 'input') {
            picked.inputs = [];
            update();
          } else pickOutput('');
          return;
        }
        const port = listOf(d).find((p) => p.name === name);
        if (!port) throw new Error(`midiChip: no ${d} named ${name}`);
        if (d === 'input') pickInput(port.id, true);
        else pickOutput(port.id);
      },
      useMidi() {
        if (perm.hidden || permButton.hidden || asking()) throw new Error('midiChip: no Use MIDI devices or Ask again button now');
        return hub.request();
      },
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      popover.dispose();
      offStatus();
      offPorts();
      el.remove();
    },
  };
  return api;
}
