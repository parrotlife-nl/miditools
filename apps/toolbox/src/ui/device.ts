/**
 * Devices on the page (proposal §9, §12): the profile index and loaded profiles, the target device chosen for the
 * session, the drum mapping table of Map to device, and playing to a MIDI output with a channel per track.
 */
import { GENERAL_MIDI_ID, MidiHub, SimulatedOutput, drumVoices, profileLoader, type DeviceProfile, type MidiOutputPort, type ProfileIndexEntry } from '@miditools/core';
import { h, select } from '@miditools/ui';
import { ProfileCache } from '../devices';
import { channelsOf, isDrumTrack, trackName } from '../notes';
import { drumMapRows, soundLabel } from '../ops/device';
import { deviceLabel } from '../ops/profile';
import { parsePairs } from '../ops/util';
import type { MidiFileModel, Options } from '../types';
import { setNamingProfile } from './names';
import type { PortOut } from './player';

const TARGET_KEY = 'miditools.toolbox.target';

export class Devices {
  private loader = profileLoader();
  readonly cache = new ProfileCache(this.loader);
  index: ProfileIndexEntry[] = [];
  indexError = '';
  /** The target device's id; '' for none. */
  target = '';
  onChange: () => void = () => {};

  async init() {
    try {
      this.index = (await this.loader.index()).profiles.filter((p) => p.id !== GENERAL_MIDI_ID);
    } catch (e) {
      this.indexError = (e as Error).message;
    }
    const saved = sessionStorage.getItem(TARGET_KEY);
    if (saved) await this.setTarget(saved);
    else this.onChange();
  }

  /** Device choices for a select: General MIDI and every published profile. */
  choices(): [string, string][] {
    return [[GENERAL_MIDI_ID, 'General MIDI'], ...this.index.map((p) => [p.id, `${p.manufacturer} ${p.model}`] as [string, string])];
  }

  profile(id: string): DeviceProfile | undefined {
    return this.cache.profile(id);
  }

  get targetProfile(): DeviceProfile | null {
    return (this.target && this.cache.profile(this.target)) || null;
  }

  async setTarget(id: string) {
    this.target = id;
    sessionStorage.setItem(TARGET_KEY, id);
    if (id) await this.cache.ensure([id]);
    setNamingProfile(this.targetProfile);
    this.onChange();
  }

  /** Loads profiles a form or step needs, then redraws. */
  need(ids: string[]) {
    const missing = ids.filter((id) => id && id !== '?' && !this.cache.profile(id) && !this.cache.failed.has(id));
    if (missing.length) void this.cache.ensure(missing).then(() => this.onChange());
  }

  private picker: { el: HTMLElement; select: HTMLSelectElement; choices: string } | null = null;

  /**
   * The Target device picker for the top bar: one element, brought up to date on each call. A new one on every render
   * would take the focus away from someone choosing with the keyboard.
   */
  pickerEl(): HTMLElement {
    const choices: [string, string][] = [['', 'None'], ...this.choices()];
    const key = JSON.stringify(choices);
    if (!this.picker) {
      const sel = select(choices, this.target, (v) => void this.setTarget(v), { 'aria-label': 'Target device' });
      this.picker = { el: h('label', { class: 'target' }, h('span', { class: 'lbl' }, 'Target device'), sel), select: sel, choices: key };
    } else if (this.picker.choices !== key) {
      this.picker.select.replaceChildren(...choices.map(([v, label]) => h('option', { value: v }, label)));
      this.picker.choices = key;
    }
    this.picker.select.value = this.target;
    const err = this.target && this.cache.failed.get(this.target);
    this.picker.el.title = err || 'Device the file is meant for: its problems join the list, and drum and controller names come from it';
    return this.picker.el;
  }
}

export const devices = new Devices();

/** Writes a table-changes map as the `overrides` text of Map to device. */
const overridesText = (m: Map<number, number>) => [...m].sort((a, b) => a[0] - b[0]).map(([a, b]) => `${a}=${b}`).join(', ');

/**
 * The mapping table of Map to device: each drum note of the file, its sound in the source map, and where it goes on
 * the device. Changing a row edits the `overrides` option, so what Apply does is what the table shows.
 */
export function mappingTable(file: MidiFileModel, values: Options, onOverrides: (text: string) => void): HTMLElement {
  const src = devices.profile(String(values.from));
  const tgt = devices.profile(String(values.device));
  if (!src || !tgt) {
    devices.need([String(values.from), String(values.device)]);
    return h('p', { class: 'lbl' }, 'Loading the device profiles…');
  }
  const { pairs, bad } = parsePairs(String(values.overrides ?? ''), (n) => Number.isInteger(n) && n >= 0 && n <= 127);
  if (bad !== undefined) return h('p', { class: 'lbl err' }, `Fix “${bad}” in the table changes to see the table.`);
  const over = new Map(pairs);
  const rows = drumMapRows(file, src, tgt, over, undefined, values.close !== false);
  if (!rows.length) return h('p', { class: 'lbl' }, 'No drum notes in this file.');
  const sounds: [string, string][] = drumVoices(tgt).map(([, v]) => [String(v.note), `${v.note} ${v.name}`]);
  const dev = deviceLabel(tgt);
  return h('table', { class: 'drummap', 'aria-label': 'Drum mapping' },
    h('thead', {}, h('tr', {}, h('th', {}, deviceLabel(src)), h('th', {}, 'Notes'), h('th', {}, `On the ${dev}`))),
    h('tbody', {}, ...rows.map((r) => {
      const opts: [string, string][] = [['', r.auto === null ? 'No sound: leave as it is' : 'Leave as it is'], ...sounds];
      const cur = r.target === null || (over.get(r.note) === r.note && r.auto !== null) ? '' : String(r.target);
      if (cur && !opts.some(([v]) => v === cur)) opts.push([cur, `${cur}`]);
      const choose = (v: string) => {
        const m = new Map(over);
        const to = v === '' ? null : Number(v);
        if (to === r.auto) m.delete(r.note);
        else if (to === null) {
          if (r.auto === null) m.delete(r.note);
          else m.set(r.note, r.note);
        } else m.set(r.note, to);
        onOverrides(overridesText(m));
      };
      return h('tr', { class: r.target === null ? 'unmapped' : '' },
        h('td', {}, soundLabel(src, r.note)),
        h('td', { class: 'num' }, String(r.count)),
        h('td', {}, select(opts, cur, choose, { 'aria-label': `On the ${dev} for ${soundLabel(src, r.note)}` }),
          r.close && r.target === r.auto ? h('span', { class: 'lbl', title: `The ${dev} has no ${r.source ?? 'such sound'}: this is the closest it has` }, ' closest') : ''));
    })));
}

// ── playing to a MIDI output ──

const BUILT_IN = '';

/**
 * Where playback goes: the built-in sound, or the output picked in the MIDI chip's popover (the app sets `portId`),
 * with a channel per track in the popover's Setup part.
 */
export class OutputPicker {
  readonly hub = new MidiHub();
  /** A stand-in device for trying playback without gear: counts what it receives. */
  readonly sim: SimulatedOutput;
  received = 0;
  portId = BUILT_IN;
  /** Per track: 'file' (as in the file) or a channel 1–16; tracks not listed follow the target device or the file. */
  channels = new Map<number, string>();

  constructor(private changed: () => void) {
    this.sim = new SimulatedOutput({ id: 'sim-out', name: 'Silent device (simulated)' }, () => {
      this.received++;
      this.counted();
    });
    this.hub.add(this.sim);
    this.hub.onStateChange(() => this.changed());
  }

  /** Updates the received count without a full redraw. */
  private counted = () => {
    const el = document.querySelector('.outcount');
    if (el) el.textContent = this.countText();
  };

  private countText() {
    return this.portId === this.sim.id ? `${this.received} MIDI messages received` : '';
  }

  get port(): MidiOutputPort | null {
    return this.portId ? this.hub.output(this.portId) : null;
  }

  /** The default channel of a track: the target device's, else as in the file. */
  private defaultChannel(file: MidiFileModel, track: number): string {
    const p = devices.targetProfile;
    if (!p) return 'file';
    const drum = isDrumTrack(file.tracks[track]);
    const ch = Object.values(p.voices).find((v) => v.channel && (v.note !== null) === drum)?.channel;
    return ch ? String(ch) : 'file';
  }

  /** What the player sends to, or null for the built-in sound. */
  out(file: MidiFileModel): PortOut | null {
    const port = this.port;
    if (!port) return null;
    const pick = file.tracks.map((_, i) => this.channels.get(i) ?? this.defaultChannel(file, i));
    return { port, channel: (track, ch) => (pick[track] === 'file' || pick[track] === undefined ? ch : Number(pick[track]) - 1) };
  }

  /** The popover's Setup part: a channel per track that plays, and what the simulated device received. Empty with no output. */
  setupEl(file: MidiFileModel | null, onPick: () => void): HTMLElement {
    const wrap = h('div', { class: 'output', role: 'group', 'aria-label': 'Channels' });
    if (this.port && file) {
      const playing = file.tracks.flatMap((t, i) => (t.events.some((e) => e.ev.type === 'noteOn') ? [i] : []));
      const chOpts = (i: number): [string, string][] => [['file', `As in file (${channelsOf(file.tracks[i]).map((c) => c + 1).join(', ') || '–'})`], ...Array.from({ length: 16 }, (_, c) => [String(c + 1), `Channel ${c + 1}`] as [string, string])];
      wrap.append(...playing.map((i) => {
        const name = trackName(file.tracks[i]) || `Track ${i + 1}`;
        return h('label', { class: 'outch' }, h('span', { class: 'lbl' }, name),
          select(chOpts(i), this.channels.get(i) ?? this.defaultChannel(file, i), (v) => { this.channels.set(i, v); onPick(); }, { 'aria-label': `Channel for ${name}`, class: 'small' }));
      }), h('span', { class: 'lbl outcount', role: 'status', 'aria-label': 'MIDI out' }, this.countText()));
    }
    return wrap;
  }
}
