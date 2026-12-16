/**
 * Editing a My device (Profiles proposal §7): identity, CC and note rows in MIDI Guide's columns, voices (vocabulary
 * ids only), the engine's plain fields, sources with their status, notes. Kept small and honest: what it doesn't edit
 * (sequencer, storage, timing, registers, CC types) is kept as it is and said so. Saving validates with core's schema
 * and resolver, and every problem is shown next to its field, and in a list on top.
 */
import { isVocabularyVoice, MIDI_GUIDE_CONTROL_COLUMNS, MIDI_GUIDE_TRIGGER_COLUMNS, VELOCITY_RESPONSE, vocabulary } from '@miditools/core';
import type { DeviceExtension, DeviceType, ExtensionVoice, MidiGuideControl, MidiGuideTrigger, ProfileEngine, ProfileSource, VelocityResponse, VerificationStatus } from '@miditools/core';
import { h, noticeBar, showNotice } from '@miditools/ui';
import { deviceProblems, deviceRows, withRows, type FieldProblem, type MyDevice } from './mine';
import { STATUS_LABEL, TYPE_LABEL } from './model';
import { stateCard } from './state-card';

type Row = Record<string, string>;

const CONTROL_COLS = MIDI_GUIDE_CONTROL_COLUMNS.filter((c) => c !== 'manufacturer' && c !== 'device');
const TRIGGER_COLS = MIDI_GUIDE_TRIGGER_COLUMNS.filter((c) => c !== 'manufacturer' && c !== 'device');
const NUMERIC = new Set<string>([
  'cc_msb', 'cc_lsb', 'cc_min_value', 'cc_max_value', 'cc_default_value', 'nrpn_msb', 'nrpn_lsb', 'nrpn_min_value',
  'nrpn_max_value', 'nrpn_default_value', 'midi_channel', 'note_number_min_value', 'note_number_max_value', 'note_number_default_value',
]);
const LABEL: Record<string, string> = {
  section: 'Section',
  parameter_name: 'Parameter name',
  parameter_description: 'Description',
  cc_msb: 'CC MSB',
  cc_lsb: 'CC LSB',
  cc_min_value: 'CC min',
  cc_max_value: 'CC max',
  cc_default_value: 'CC default',
  nrpn_msb: 'NRPN MSB',
  nrpn_lsb: 'NRPN LSB',
  nrpn_min_value: 'NRPN min',
  nrpn_max_value: 'NRPN max',
  nrpn_default_value: 'NRPN default',
  orientation: 'Orientation',
  notes: 'Notes',
  usage: 'Usage',
  sound_name: 'Sound name',
  sound_description: 'Description',
  midi_channel: 'Channel',
  note_number_min_value: 'Note min',
  note_number_max_value: 'Note max',
  note_number_default_value: 'Note default',
  comments: 'Comments',
  velocity_usage: 'Velocity usage',
};

interface VoiceDraft {
  id: string;
  name: string;
  trigger: string;
  note: string;
  /** One control reference per line. */
  controls: string;
}

interface SourceDraft {
  /** Paths, comma separated. */
  about: string;
  detail: string;
  source: string;
  status: VerificationStatus;
}

const ENGINE_NUMS = ['polyphony', 'multitimbral_parts', 'accent_velocity', 'note_low', 'note_high'] as const;
interface EngineDraft {
  device_type: string;
  pitch_mode: string;
  polyphony: string;
  multitimbral_parts: string;
  note_low: string;
  note_high: string;
  clock_sync: string;
  accent_velocity: string;
  velocity_response: string;
}

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const hexText = (b?: number[]) => (b ? b.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(' ') : '');
const WHOLE = /^-?\d+$/;

/** Voice ids the vocabulary has: drums, their alternates, melodic voices. */
export function vocabularyVoiceIds(): string[] {
  const v = vocabulary().voices;
  return [...Object.keys(v.drums), ...Object.keys(v.drums).map((id) => id + v.alt_suffix), ...Object.keys(v.melodic)];
}

export interface EditorOptions {
  /** Stores the device and returns it as stored; rejects when storage fails. */
  save(d: MyDevice): Promise<MyDevice>;
  cancelHref: string;
  /** The status bar message: saving and saved (ui-conventions §3.7). The problems of a refused save stay in the editor. */
  say: (text: string) => void;
  /** The shell's notice slot: a save that storage refused (ui-conventions §3.7). */
  notice: HTMLElement;
  /** Ids of the built-in profiles, with their names: a My device may share one, but is warned. */
  builtInIds?: ReadonlyMap<string, string>;
}

type Inputs = Map<string, HTMLElement | HTMLElement[]>;
const asList = (x: HTMLElement | HTMLElement[] | undefined): HTMLElement[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

export class DeviceEditor {
  readonly element: HTMLElement;
  private label: string;
  private identity: Record<'manufacturer' | 'model' | 'id' | 'sysex_manufacturer_id' | 'sysex_model_id' | 'identity_reply' | 'firmware', string>;
  private controls: Row[];
  private triggers: Row[];
  private voices: VoiceDraft[];
  private engine: EngineDraft;
  private sources: SourceDraft[];
  private notes: string;
  private readonly summary = h('div', { class: 'problems-summary', role: 'alert' });
  private readonly said = h('p', { class: 'msg', role: 'status' });
  private readonly parts = {
    controls: h('div', { class: 'edit-rows' }),
    triggers: h('div', { class: 'edit-rows' }),
    voices: h('div', { class: 'edit-rows' }),
    sources: h('div', { class: 'edit-rows' }),
  };
  /** Field key → where its problems are said, and the inputs to mark; rebuilt with every render. */
  private holders = new Map<string, { el: HTMLElement; inputs: Inputs }>();
  private saving = false;
  private readonly leave = h('div', { class: 'leave' });
  private readonly idWarning = h('span', { class: 'id-warning hint', role: 'status' });
  /** The form holds changes not saved yet. */
  dirty = false;

  constructor(private device: MyDevice, private readonly opts: EditorOptions) {
    const ext = device.extension;
    const id = ext.identity;
    this.label = device.label;
    this.identity = {
      manufacturer: id.manufacturer,
      model: id.model,
      id: id.id,
      sysex_manufacturer_id: hexText(id.sysex_manufacturer_id),
      sysex_model_id: hexText(id.sysex_model_id),
      identity_reply: str(id.identity_reply),
      firmware: str(id.firmware),
    };
    const rows = deviceRows(device);
    this.controls = rows.controls.map((r) => Object.fromEntries(CONTROL_COLS.map((c) => [c, str((r as unknown as Row)[c])])));
    this.triggers = rows.triggers.map((r) => Object.fromEntries(TRIGGER_COLS.map((c) => [c, str((r as unknown as Row)[c])])));
    this.voices = Object.entries(ext.voices ?? {}).map(([vid, v]) => ({ id: vid, name: str(v.name), trigger: str(v.trigger), note: str(v.note), controls: (v.controls ?? []).join('\n') }));
    const e = ext.engine ?? {};
    this.engine = {
      device_type: str(e.device_type),
      pitch_mode: str(e.pitch_mode),
      polyphony: str(e.polyphony),
      multitimbral_parts: str(e.multitimbral_parts),
      note_low: str(e.note_range?.[0]),
      note_high: str(e.note_range?.[1]),
      clock_sync: e.clock_sync === undefined ? '' : e.clock_sync ? 'yes' : 'no',
      accent_velocity: str(e.accent_velocity),
      velocity_response: str(e.velocity_response),
    };
    this.sources = (ext.sources ?? []).map((s) => ({ about: s.about.join(', '), detail: str(s.detail), source: s.source, status: s.status }));
    this.notes = (ext.notes ?? []).join('\n');
    this.element = this.render();
    this.warnId();
  }

  // ---- building the device from the form ----

  /** The device the form describes, and the problems found before core sees it (numbers, hex bytes). */
  build(): { device: MyDevice; problems: FieldProblem[] } {
    const problems: FieldProblem[] = [];
    const int = (field: string, v: string): number | undefined => {
      const t = v.trim();
      if (t === '') return undefined;
      if (!WHOLE.test(t)) {
        problems.push({ field, message: `${field}: “${t}” is not a whole number` });
        return undefined;
      }
      return Number(t);
    };
    const bytes = (field: string, v: string): number[] | undefined => {
      const t = v.trim();
      if (!t) return undefined;
      const parts = t.split(/[\s,]+/);
      if (!parts.every((x) => /^(0x)?[0-9a-f]{1,2}$/i.test(x))) {
        problems.push({ field, message: `${field}: write hex bytes such as “00 20 33”` });
        return undefined;
      }
      return parts.map((x) => parseInt(x.replace(/^0x/i, ''), 16));
    };
    const rows = <T>(list: Row[], cols: readonly string[], kind: 'controls' | 'triggers'): T[] =>
      list.map((r, i) => {
        const out: Record<string, string | number> = {};
        for (const c of cols) {
          const v = (r[c] ?? '').trim();
          if (v === '') continue;
          if (NUMERIC.has(c)) {
            const n = int(`${kind}.${i}.${c}`, v);
            if (n !== undefined) out[c] = n;
          } else out[c] = v;
        }
        return out as T;
      });
    const id = this.identity;
    const identity: DeviceExtension['identity'] = {
      id: id.id.trim(),
      manufacturer: id.manufacturer.trim(),
      model: id.model.trim(),
    };
    const smid = bytes('identity.sysex_manufacturer_id', id.sysex_manufacturer_id);
    const smod = bytes('identity.sysex_model_id', id.sysex_model_id);
    if (smid) identity.sysex_manufacturer_id = smid;
    if (smod) identity.sysex_model_id = smod;
    if (id.identity_reply.trim()) identity.identity_reply = id.identity_reply.trim();
    if (id.firmware.trim()) identity.firmware = id.firmware.trim();

    const voices: Record<string, ExtensionVoice> = {};
    this.voices.forEach((v) => {
      const key = v.id.trim();
      if (key in voices) problems.push({ field: `voices.${key}`, message: `voice ${key}: listed twice` });
      const note = int(`voices.${key}`, v.note);
      const controls = v.controls.split('\n').map((c) => c.trim()).filter(Boolean);
      voices[key] = {
        ...(v.name.trim() ? { name: v.name.trim() } : {}),
        ...(v.trigger.trim() ? { trigger: v.trigger.trim() } : {}),
        ...(note !== undefined ? { note } : {}),
        ...(controls.length ? { controls } : {}),
      };
    });

    const old = this.device.extension.engine ?? {};
    const en = this.engine;
    const nums = Object.fromEntries(ENGINE_NUMS.map((k) => [k, int(`engine.${k === 'note_low' || k === 'note_high' ? 'note_range' : k}`, en[k])]));
    const engine: ProfileEngine = {
      ...(en.device_type ? { device_type: en.device_type as DeviceType } : {}),
      ...(en.pitch_mode ? { pitch_mode: en.pitch_mode as 'fixed' | 'melodic' } : {}),
      ...(nums.polyphony !== undefined ? { polyphony: nums.polyphony } : {}),
      ...(nums.multitimbral_parts !== undefined ? { multitimbral_parts: nums.multitimbral_parts } : {}),
      // The editor shows only the plain fields; these stay as they were.
      ...(old.registers ? { registers: old.registers } : {}),
      ...(old.default_register ? { default_register: old.default_register } : {}),
      ...(en.clock_sync ? { clock_sync: en.clock_sync === 'yes' } : {}),
      ...(nums.accent_velocity !== undefined ? { accent_velocity: nums.accent_velocity } : {}),
      ...(en.velocity_response ? { velocity_response: en.velocity_response as VelocityResponse } : {}),
      ...(old.cc_types ? { cc_types: old.cc_types } : {}),
    };
    if ((nums.note_low === undefined) !== (nums.note_high === undefined)) problems.push({ field: 'engine.note_range', message: 'engine.note_range: give the lowest and the highest note' });
    else if (nums.note_low !== undefined) engine.note_range = [nums.note_low, nums.note_high!];

    const sources: ProfileSource[] = this.sources.map((s) => ({
      about: s.about.split(',').map((x) => x.trim()).filter(Boolean),
      ...(s.detail.trim() ? { detail: s.detail.trim() } : {}),
      source: s.source.trim(),
      status: s.status,
    }));
    const notes = this.notes.split('\n').map((n) => n.trim()).filter(Boolean);
    const { voices: _v, engine: _e, sources: _s, notes: _n, identity: _i, ...kept } = this.device.extension;
    const extension: DeviceExtension = {
      ...kept,
      identity,
      ...(this.voices.length ? { voices } : {}),
      ...(Object.keys(engine).length ? { engine } : {}),
      ...(sources.length ? { sources } : {}),
      ...(notes.length ? { notes } : {}),
    };
    const device = withRows(
      { ...this.device, label: this.label.trim() || this.device.label, extension },
      { controls: rows<MidiGuideControl>(this.controls, CONTROL_COLS, 'controls'), triggers: rows<MidiGuideTrigger>(this.triggers, TRIGGER_COLS, 'triggers') },
    );
    return { device, problems };
  }

  /** Builds, checks with core and saves when nothing is wrong; resolves to the problems shown (empty: saved). */
  async submit(): Promise<FieldProblem[]> {
    if (this.saving) return [];
    const { device, problems } = this.build();
    const all = problems.length ? problems : deviceProblems(device, isVocabularyVoice);
    // An earlier storage refusal no longer holds once the user saves again.
    noticeBar(this.opts.notice).clear('not-saved');
    this.showProblems(all);
    if (all.length) {
      // An earlier "Saved." no longer holds; the refusal itself stands next to the form.
      this.opts.say('');
      this.said.textContent = `Not saved: ${all.length === 1 ? '1 problem' : `${all.length} problems`} to fix.`;
      (this.summary.querySelector('a') as HTMLElement | null)?.focus();
      return all;
    }
    this.saving = true;
    this.said.textContent = '';
    this.opts.say('');
    try {
      this.device = await this.opts.save(device);
      this.dirty = false;
      this.leave.replaceChildren();
      this.opts.say('Saved.');
    } catch (e) {
      showNotice(this.opts.notice, { id: 'not-saved', kind: 'problem', state: 'Not saved.', text: e instanceof Error ? e.message : String(e) });
    } finally {
      this.saving = false;
    }
    return [];
  }

  // ---- problems ----

  /** A row problem as the form names things, from its field: "CC row 1, CC MSB: above 127" for controls.0.cc_msb. */
  private say(p: FieldProblem): string {
    const f = /^(controls|triggers)\.(\d+)(?:\.(\w+))?$/.exec(p.field ?? '');
    if (!f) return p.message;
    // Core's message starts with where it is ("/controls[0]/cc_msb: …"); the field says that already.
    return `${f[1] === 'controls' ? 'CC row' : 'Note row'} ${Number(f[2]) + 1}${f[3] ? `, ${LABEL[f[3]] ?? f[3]}` : ''}: ${p.message.replace(/^\S+:\s*/, '')}`;
  }

  /**
   * Asks inline, next to the form, whether to leave with unsaved changes: Stay keeps the form as it is, Discard
   * changes calls `discard` (the caller then goes where the user was going).
   */
  askLeave(discard: () => void): void {
    const card = stateCard({
      heading: 'Unsaved changes',
      lines: ['This device has changes that are not saved. Leave without saving them?'],
      buttons: [
        {
          label: 'Stay and keep editing',
          onClick: () => {
            card.dispose();
            (this.element.querySelector('input, select, textarea') as HTMLElement | null)?.focus();
          },
        },
        {
          label: 'Discard changes',
          onClick: () => {
            this.dirty = false;
            card.dispose();
            discard();
          },
        },
      ],
      // Under the editor page's h2.
      level: 3,
    });
    this.leave.replaceChildren(card.el);
    this.leave.scrollIntoView?.({ block: 'nearest' });
    card.focus();
  }

  private holder(key: string, el: HTMLElement, inputs: Inputs = new Map()): HTMLElement {
    this.holders.set(key, { el, inputs });
    return el;
  }

  private showProblems(list: FieldProblem[]): void {
    for (const { el, inputs } of this.holders.values()) {
      el.replaceChildren();
      for (const i of [...inputs.values()].flatMap(asList)) i.removeAttribute('aria-invalid');
    }
    const voiceIndex = new Map(this.voices.map((v, i) => [v.id.trim(), i]));
    const loose: FieldProblem[] = [];
    list.forEach((p, n) => {
      let key = p.field;
      // Voices are keyed by their id in core's paths (voices.kick.trigger), by their place in the form.
      const v = key ? /^voices\.([^.]+)(.*)$/.exec(key) : null;
      if (v) key = voiceIndex.has(v[1]) ? `voices.${voiceIndex.get(v[1])}${v[2]}` : 'voices';
      const segs = key ? key.split('.') : [];
      let found: { el: HTMLElement; inputs: Inputs } | undefined;
      let rest = '';
      for (let k = segs.length; k > 0 && !found; k--) {
        found = this.holders.get(segs.slice(0, k).join('.'));
        rest = segs.slice(k).join('.');
      }
      if (!found) {
        loose.push(p);
        return;
      }
      const msgId = `problem-${n}`;
      found.el.append(h('span', { class: 'problem', id: msgId }, this.say(p)));
      for (const input of asList(found.inputs.get(rest) ?? found.inputs.get(rest.split('.')[0]) ?? found.inputs.get(''))) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', msgId);
      }
    });
    this.summary.replaceChildren(
      ...(list.length
        ? [
            h('h3', {}, list.length === 1 ? '1 problem to fix before saving' : `${list.length} problems to fix before saving`),
            h('ul', { class: 'problems' }, ...list.map((p, n) => h('li', {}, loose.includes(p) ? this.say(p) : h('a', { href: `#problem-${n}`, onclick: (e: Event) => (e.preventDefault(), this.focusProblem(n)) }, this.say(p))))),
          ]
        : []),
    );
  }

  private focusProblem(n: number): void {
    const msg = this.element.querySelector(`#problem-${n}`);
    const input = this.element.querySelector<HTMLElement>(`[aria-describedby="problem-${n}"]`);
    (input ?? (msg as HTMLElement | null))?.scrollIntoView({ block: 'center' });
    input?.focus();
  }

  // ---- rendering ----

  private input(value: string, label: string, set: (v: string) => void, attrs: Record<string, string | number | boolean> = {}): HTMLInputElement {
    return h('input', { type: 'text', value, 'aria-label': label, oninput: (e: Event) => set((e.target as HTMLInputElement).value), ...attrs });
  }

  private field(key: string, label: string, control: HTMLElement, hint?: string, extra?: HTMLElement): HTMLElement {
    const id = `f-${key.replace(/\W/g, '-')}`;
    control.id = id;
    control.removeAttribute('aria-label');
    const problems = h('span', { class: 'field-problems' });
    this.holder(key, problems, new Map([['', control]]));
    return h('div', { class: 'efield' }, h('label', { for: id }, label), control, hint ? h('span', { class: 'dim hint' }, hint) : null, extra ?? null, problems);
  }

  /** Says when the profile id is a built-in profile's: right for a changed copy of it, a clash for a new device. */
  private warnId(): void {
    const name = this.opts.builtInIds?.get(this.identity.id.trim());
    this.idWarning.textContent = name ? `${name} has this id in the device list. Keep it only if this is a changed copy of that device; a new device needs an id of its own.` : '';
  }

  private select(value: string, options: [string, string][], set: (v: string) => void): HTMLSelectElement {
    const s = h('select', { onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    s.value = value;
    return s;
  }

  private render(): HTMLElement {
    const id = this.identity;
    const idField = (k: keyof typeof id, label: string, hint?: string) => this.field(`identity.${k}`, label, this.input(id[k], label, (v) => (id[k] = v)), hint);
    const en = this.engine;
    const enNum = (k: (typeof ENGINE_NUMS)[number], label: string) => this.field(`engine.${k}`, label, this.input(en[k], label, (v) => (en[k] = v), { inputmode: 'numeric', class: 'narrow' }));
    // Lowest and highest note: one fact (note_range), two inputs with their own ids and labels, one problem holder.
    const rangeInput = (k: 'note_low' | 'note_high', i: 0 | 1) => {
      const el = this.input(en[k], '', (v) => (en[k] = v), { inputmode: 'numeric', class: 'narrow', id: `f-engine-note_range-${i}` });
      el.removeAttribute('aria-label');
      return el;
    };
    const low = rangeInput('note_low', 0);
    const high = rangeInput('note_high', 1);
    const rangeProblems = h('span', { class: 'field-problems' });
    const noteRange = h(
      'div',
      { class: 'efield' },
      h('span', { class: 'flabel' }, 'Note range'),
      h('span', { class: 'range-pair' }, h('label', { for: low.id }, 'Lowest note'), low, h('label', { for: high.id }, 'Highest note'), high),
      rangeProblems,
    );
    const idInput = this.input(id.id, 'Profile id', (v) => {
      id.id = v;
      this.warnId();
    });
    this.holders.clear();
    this.holder('engine.note_range', rangeProblems, new Map<string, HTMLElement | HTMLElement[]>([['', [low, high]], ['0', low], ['1', high]]));
    const sec = (key: string, title: string, ...body: (HTMLElement | null)[]) =>
      h('section', { class: 'esec', 'aria-labelledby': `e-${key}-h` }, h('h3', { id: `e-${key}-h` }, title), this.holder(key, h('p', { class: 'field-problems' })), ...body);
    this.renderControls();
    this.renderTriggers();
    this.renderVoices();
    this.renderSources();
    const notes = h('textarea', { rows: 5, oninput: (e: Event) => (this.notes = (e.target as HTMLTextAreaElement).value) });
    notes.value = this.notes;
    const kept = (['sequencer', 'storage', 'timing'] as const).filter((s) => this.device.extension[s] !== undefined);
    const keptEngine = (['registers', 'default_register', 'cc_types'] as const).filter((k) => this.device.extension.engine?.[k] !== undefined);
    return h(
      'form',
      {
        class: 'editor',
        'aria-label': 'Edit device',
        novalidate: true,
        oninput: () => (this.dirty = true),
        onchange: () => (this.dirty = true),
        onsubmit: (e: Event) => {
          e.preventDefault();
          void this.submit();
        },
      },
      this.leave,
      this.summary,
      sec('name', 'Name in My devices', this.field('label', 'Name', this.input(this.label, 'Name', (v) => (this.label = v)), 'Only for this list; the profile keeps the maker and model below.')),
      sec(
        'identity',
        'Identity',
        h(
          'div',
          { class: 'efields' },
          idField('manufacturer', 'Maker', 'As MIDI Guide writes it.'),
          idField('model', 'Model', 'As MIDI Guide writes it (its device column).'),
          this.field('identity.id', 'Profile id', idInput, 'Short, lower-case letters and digits.', this.idWarning),
          idField('sysex_manufacturer_id', 'SysEx maker id', 'Hex bytes, such as 41 or 00 20 33.'),
          idField('sysex_model_id', 'SysEx model id', 'Hex bytes.'),
          idField('identity_reply', 'Identity Reply', 'Hex bytes from F0 to F7; xx for any byte, .. for any run.'),
          idField('firmware', 'Firmware'),
        ),
      ),
      sec('controls', 'CCs and NRPNs', h('p', { class: 'dim' }, 'MIDI Guide’s columns; empty cells stay empty in the CSV.'), this.parts.controls, h('button', { type: 'button', class: 'btn', onclick: () => this.addRow('controls') }, 'Add CC row')),
      sec('triggers', 'Note map', this.parts.triggers, h('button', { type: 'button', class: 'btn', onclick: () => this.addRow('triggers') }, 'Add note row')),
      sec(
        'voices',
        'Voices',
        h('p', { class: 'dim' }, 'Voice ids come from the Miditools vocabulary. A voice plays a note row (by sound name), or a note number, or neither (melodic). Controls: one CC row name per line.'),
        this.parts.voices,
        h('button', { type: 'button', class: 'btn', onclick: () => this.addVoice() }, 'Add voice'),
      ),
      sec(
        'engine',
        'Engine',
        h(
          'div',
          { class: 'efields' },
          this.field('engine.device_type', 'Type', this.select(en.device_type, [['', 'Not known'], ...(Object.entries(TYPE_LABEL) as [string, string][])], (v) => (en.device_type = v))),
          this.field('engine.pitch_mode', 'Pitch', this.select(en.pitch_mode, [['', 'Not known'], ['fixed', 'Fixed (each note is a sound)'], ['melodic', 'Melodic']], (v) => (en.pitch_mode = v))),
          enNum('polyphony', 'Polyphony'),
          enNum('multitimbral_parts', 'Multitimbral parts'),
          noteRange,
          this.field('engine.clock_sync', 'Clock sync', this.select(en.clock_sync, [['', 'Not known'], ['yes', 'Follows MIDI clock'], ['no', 'Does not follow MIDI clock']], (v) => (en.clock_sync = v))),
          enNum('accent_velocity', 'Accent velocity'),
          this.field(
            'engine.velocity_response',
            'Velocity',
            this.select(en.velocity_response, [['', 'Not known'], ...(Object.entries(VELOCITY_RESPONSE) as [string, { label: string }][]).map(([k, v]) => [k, v.label] as [string, string])], (v) => (en.velocity_response = v)),
          ),
        ),
        keptEngine.length ? h('p', { class: 'dim' }, `Kept as they are (not edited here): ${keptEngine.join(', ')}.`) : null,
      ),
      sec('sources', 'Sources', h('p', { class: 'dim' }, 'About: the profile paths a source speaks for, comma separated (controls, voices, engine.polyphony, timing).'), this.parts.sources, h('button', { type: 'button', class: 'btn', onclick: () => this.addSource() }, 'Add source')),
      sec('notes', 'Notes', this.field('notes', 'Notes, one per line; start a line with TODO for data still to be sourced', notes)),
      kept.length ? h('p', { class: 'dim' }, `${kept.map((k) => k[0].toUpperCase() + k.slice(1)).join(', ')}: kept as they are; edit them in the .mtdevice file.`) : null,
      h('p', { class: 'actions' }, h('button', { type: 'submit', class: 'btn primary' }, 'Save'), h('a', { class: 'btn', href: this.opts.cancelHref }, 'Back to the device')),
      this.said,
    );
  }

  private rowTable(kind: 'controls' | 'triggers'): void {
    const list = kind === 'controls' ? this.controls : this.triggers;
    const cols = kind === 'controls' ? CONTROL_COLS : TRIGGER_COLS;
    const what = kind === 'controls' ? 'CC rows' : 'Note rows';
    for (const k of [...this.holders.keys()]) if (k.startsWith(`${kind}.`)) this.holders.delete(k);
    if (!list.length) {
      this.parts[kind].replaceChildren(h('p', { class: 'empty-sec' }, kind === 'controls' ? 'No CC rows yet.' : 'No note rows yet.'));
      return;
    }
    this.parts[kind].replaceChildren(
      h(
        'div',
        { class: 'scroll' },
        h(
          'table',
          { class: 'grid edit', 'aria-label': what },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '#'), ...cols.map((c) => h('th', { scope: 'col', title: c }, LABEL[c])), h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Remove')), h('th', { scope: 'col' }, 'Problems'))),
          h(
            'tbody',
            {},
            ...list.map((r, i) => {
              const inputs = new Map<string, HTMLElement>();
              const cells = cols.map((c) => {
                const el = this.input(r[c] ?? '', `${LABEL[c]}, row ${i + 1}`, (v) => (r[c] = v), NUMERIC.has(c) ? { inputmode: 'numeric', class: 'narrow' } : {});
                inputs.set(c, el);
                return h('td', {}, el);
              });
              const problems = this.holder(`${kind}.${i}`, h('span', { class: 'field-problems' }), inputs);
              return h(
                'tr',
                {},
                h('td', { class: 'num dim' }, String(i + 1)),
                ...cells,
                h('td', {}, h('button', { type: 'button', class: 'btn', 'aria-label': `Remove ${what.toLowerCase().replace(/s$/, '')} ${i + 1}`, onclick: () => this.removeRow(kind, i) }, 'Remove')),
                h('td', {}, problems),
              );
            }),
          ),
        ),
      ),
    );
  }

  private renderControls(): void {
    this.rowTable('controls');
  }

  private renderTriggers(): void {
    this.rowTable('triggers');
  }

  private addRow(kind: 'controls' | 'triggers'): void {
    this.dirty = true;
    (kind === 'controls' ? this.controls : this.triggers).push({});
    this.rowTable(kind);
    this.parts[kind].querySelector<HTMLElement>('tbody tr:last-child input')?.focus();
  }

  private removeRow(kind: 'controls' | 'triggers', i: number): void {
    this.dirty = true;
    (kind === 'controls' ? this.controls : this.triggers).splice(i, 1);
    this.rowTable(kind);
    const rows = this.parts[kind].querySelectorAll<HTMLElement>('tbody tr');
    (rows[Math.min(i, rows.length - 1)]?.querySelector('input') ?? this.parts[kind].nextElementSibling as HTMLElement | null)?.focus();
  }

  private renderVoices(): void {
    for (const k of [...this.holders.keys()]) if (/^voices\.\d+$/.test(k)) this.holders.delete(k);
    if (!this.voices.length) {
      this.parts.voices.replaceChildren(h('p', { class: 'empty-sec' }, 'No voices yet.'));
      return;
    }
    const ids = vocabularyVoiceIds();
    const soundNames = h('datalist', { id: 'e-sound-names' }, ...this.triggers.map((t) => t.sound_name).filter(Boolean).map((n) => h('option', { value: n })));
    this.parts.voices.replaceChildren(
      soundNames,
      h(
        'table',
        { class: 'grid edit', 'aria-label': 'Voices' },
        h('thead', {}, h('tr', {}, ...['Voice id', 'Name', 'Note row', 'Note', 'Controls'].map((c) => h('th', { scope: 'col' }, c)), h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Remove')), h('th', { scope: 'col' }, 'Problems'))),
        h(
          'tbody',
          {},
          ...this.voices.map((v, i) => {
            const n = i + 1;
            const idSel = this.select(v.id, [...(ids.includes(v.id) ? [] : [[v.id, `${v.id} (not in the vocabulary)`] as [string, string]]), ...ids.map((x) => [x, x] as [string, string])], (x) => (v.id = x));
            idSel.setAttribute('aria-label', `Voice id, voice ${n}`);
            const controls = h('textarea', { rows: 2, 'aria-label': `Controls, voice ${n}`, oninput: (e: Event) => (v.controls = (e.target as HTMLTextAreaElement).value) });
            controls.value = v.controls;
            const name = this.input(v.name, `Name, voice ${n}`, (x) => (v.name = x));
            const trigger = this.input(v.trigger, `Note row, voice ${n}`, (x) => (v.trigger = x), { list: 'e-sound-names' });
            const note = this.input(v.note, `Note, voice ${n}`, (x) => (v.note = x), { inputmode: 'numeric', class: 'narrow' });
            // Keys as core's paths name a voice's parts (voices.<id>.trigger, voices.<id>.controls[0]).
            const inputs = new Map<string, HTMLElement>([['', idSel], ['name', name], ['trigger', trigger], ['note', note], ['controls', controls]]);
            return h(
              'tr',
              {},
              h('td', {}, idSel),
              h('td', {}, name),
              h('td', {}, trigger),
              h('td', {}, note),
              h('td', {}, controls),
              h('td', {}, h('button', { type: 'button', class: 'btn', 'aria-label': `Remove voice ${n}`, onclick: () => this.removeVoice(i) }, 'Remove')),
              h('td', {}, this.holder(`voices.${i}`, h('span', { class: 'field-problems' }), inputs)),
            );
          }),
        ),
      ),
    );
  }

  private addVoice(): void {
    this.dirty = true;
    const ids = vocabularyVoiceIds();
    const free = ids.find((x) => !this.voices.some((v) => v.id === x)) ?? ids[0];
    this.voices.push({ id: free, name: '', trigger: '', note: '', controls: '' });
    this.renderVoices();
    this.parts.voices.querySelector<HTMLElement>('tbody tr:last-child select')?.focus();
  }

  private removeVoice(i: number): void {
    this.dirty = true;
    this.voices.splice(i, 1);
    this.renderVoices();
    (this.parts.voices.querySelector<HTMLElement>('tbody tr select') ?? (this.parts.voices.nextElementSibling as HTMLElement | null))?.focus();
  }

  private renderSources(): void {
    for (const k of [...this.holders.keys()]) if (/^sources\.\d+$/.test(k)) this.holders.delete(k);
    if (!this.sources.length) {
      this.parts.sources.replaceChildren(h('p', { class: 'empty-sec' }, 'No sources yet: every fact counts as untested.'));
      return;
    }
    const statuses = Object.entries(STATUS_LABEL) as [VerificationStatus, string][];
    this.parts.sources.replaceChildren(
      h(
        'table',
        { class: 'grid edit', 'aria-label': 'Sources' },
        h('thead', {}, h('tr', {}, ...['About', 'Detail', 'Source', 'Status'].map((c) => h('th', { scope: 'col' }, c)), h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Remove')), h('th', { scope: 'col' }, 'Problems'))),
        h(
          'tbody',
          {},
          ...this.sources.map((s, i) => {
            const n = i + 1;
            const about = this.input(s.about, `About, source ${n}`, (x) => (s.about = x));
            const status = this.select(s.status, statuses, (x) => (s.status = x as VerificationStatus));
            status.setAttribute('aria-label', `Status, source ${n}`);
            return h(
              'tr',
              {},
              h('td', {}, about),
              h('td', {}, this.input(s.detail, `Detail, source ${n}`, (x) => (s.detail = x))),
              h('td', {}, this.input(s.source, `Source, source ${n}`, (x) => (s.source = x))),
              h('td', {}, status),
              h('td', {}, h('button', { type: 'button', class: 'btn', 'aria-label': `Remove source ${n}`, onclick: () => this.removeSource(i) }, 'Remove')),
              h('td', {}, this.holder(`sources.${i}`, h('span', { class: 'field-problems' }), new Map([['', about]]))),
            );
          }),
        ),
      ),
    );
  }

  private addSource(): void {
    this.dirty = true;
    this.sources.push({ about: '', detail: '', source: '', status: 'untested' });
    this.renderSources();
    this.parts.sources.querySelector<HTMLElement>('tbody tr:last-child input')?.focus();
  }

  private removeSource(i: number): void {
    this.dirty = true;
    this.sources.splice(i, 1);
    this.renderSources();
    (this.parts.sources.querySelector<HTMLElement>('tbody tr input') ?? (this.parts.sources.nextElementSibling as HTMLElement | null))?.focus();
  }
}
