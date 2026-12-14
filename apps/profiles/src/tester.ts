/**
 * Test on the device (Profiles proposal §7) without the DOM: the messages a click or a slider sends, the channel a
 * profile suggests, and a tester that plays them on a port through core's scheduler, so tests run in virtual time.
 */
import { drumVoices, exchangeSysex, IDENTITY_REQUEST, matchIdentity, Scheduler, simulatedDeviceFor, SysexTimeoutError } from '@miditools/core';
import type { DeviceProfile, MidiGuideControl, MidiGuideTrigger, MidiInputPort, MidiOutputPort, ScheduleHandle, SysexDevice, TimerClock } from '@miditools/core';
import { profileDeviceId, simulatedItems } from './sandbox';

/** Velocity of a test note: loud enough to hear, below the 127 some devices treat as accent. */
export const TEST_VELOCITY = 100;
/** How long a test note sounds, ms: long enough to hear a drum's tail start and a synth's envelope open. */
export const TEST_NOTE_MS = 300;
/** How long to wait for an Identity Reply, ms. Devices answer within a few ms; a second leaves room for a busy USB hub. */
export const IDENTITY_TIMEOUT_MS = 1000;

const status = (kind: number, channel: number) => kind | ((channel - 1) & 0x0f);

export const noteOn = (channel: number, note: number, velocity = TEST_VELOCITY): number[] => [status(0x90, channel), note & 0x7f, velocity & 0x7f];
export const noteOff = (channel: number, note: number): number[] => [status(0x80, channel), note & 0x7f, 0];
export const controlChange = (channel: number, cc: number, value: number): number[] => [status(0xb0, channel), cc & 0x7f, value & 0x7f];

/** Panic for one channel: All Sound Off (CC 120), then All Notes Off (CC 123). */
export const panicMessages = (channel: number): number[][] => [controlChange(channel, 120, 0), controlChange(channel, 123, 0)];

/** What a CC row's slider sends and over which range. */
export interface ControlSpec {
  kind: 'cc' | 'nrpn';
  min: number;
  max: number;
  /** Where the slider starts: MIDI Guide's default, else the minimum. */
  initial: number;
}

/**
 * The slider for a MIDI Guide row: CC when the row has a CC number, else NRPN when it has both NRPN numbers, else none.
 * The range is MIDI Guide's min–max, 0–127 where it gives none.
 */
export function controlSpec(row: MidiGuideControl): ControlSpec | null {
  const kind = row.cc_msb !== undefined ? 'cc' : row.nrpn_msb !== undefined && row.nrpn_lsb !== undefined ? 'nrpn' : null;
  if (!kind) return null;
  const lo = kind === 'cc' ? row.cc_min_value : row.nrpn_min_value;
  const hi = kind === 'cc' ? row.cc_max_value : row.nrpn_max_value;
  const def = kind === 'cc' ? row.cc_default_value : row.nrpn_default_value;
  const min = Math.max(0, Math.min(lo ?? 0, 16383));
  const max = Math.max(min, Math.min(hi ?? 127, 16383));
  return { kind, min, max, initial: def !== undefined && def >= min && def <= max ? def : min };
}

/**
 * A 14-bit pair for a value. MIDI Guide gives the coarse range (0–127, a bank number 0–4) for most rows that have an
 * LSB, so a range within 0–127 is the MSB with the LSB at 0; only a range above 127 is a full 14-bit value.
 */
function wide(value: number, max: number): [number, number] {
  return max > 127 ? [(value >> 7) & 0x7f, value & 0x7f] : [value & 0x7f, 0];
}

/**
 * The messages a slider at `value` sends on `channel`: one CC, or MSB then LSB for a row with an LSB number; for an
 * NRPN row, CC 99 and 98 (parameter MSB, LSB) then 6 and 38 (value MSB, LSB).
 */
export function controlMessages(row: MidiGuideControl, value: number, channel: number): number[][] {
  const spec = controlSpec(row);
  if (!spec) return [];
  const v = Math.round(Math.max(spec.min, Math.min(spec.max, value)));
  if (spec.kind === 'cc') {
    if (row.cc_lsb === undefined) return [controlChange(channel, row.cc_msb!, v)];
    const [msb, lsb] = wide(v, spec.max);
    return [controlChange(channel, row.cc_msb!, msb), controlChange(channel, row.cc_lsb, lsb)];
  }
  const [msb, lsb] = wide(v, spec.max);
  return [controlChange(channel, 99, row.nrpn_msb!), controlChange(channel, 98, row.nrpn_lsb!), controlChange(channel, 6, msb), controlChange(channel, 38, lsb)];
}

/** The note a MIDI Guide note row plays when clicked: its default, else the bottom of its range. */
export const triggerNote = (t: MidiGuideTrigger): number | undefined => t.note_number_default_value ?? t.note_number_min_value;

/**
 * The channel a test starts on: the channel MIDI Guide gives the device's voices (drum voices first), else the channel
 * of its note rows, else 1.
 */
export function defaultChannel(p: DeviceProfile): number {
  const ok = (c: number | undefined): c is number => c !== undefined && Number.isInteger(c) && c >= 1 && c <= 16;
  const voices = [...drumVoices(p).map(([, v]) => v), ...Object.values(p.voices)];
  return voices.map((v) => v.channel).find(ok) ?? p.triggers.map((t) => t.midi_channel).find(ok) ?? 1;
}

/** The note a melodic test plays: middle C, moved into the device's note range when it has one. */
export function melodicTestNote(p: DeviceProfile): number {
  const r = p.engine?.note_range;
  return r ? Math.max(r[0], Math.min(r[1], 60)) : 60;
}

/**
 * An Identity Request's outcome: a reply (`match` null when the profile has no `identity_reply` to compare with), no
 * reply in time, or cancelled by a newer request or by leaving the page.
 */
export type IdentityResult = { state: 'reply'; reply: Uint8Array; match: boolean | null } | { state: 'none' } | { state: 'cancelled' };

/** Universal non-realtime Identity Reply: F0 7E <device> 06 02 … */
const isIdentityReply = (d: Uint8Array) => d.length >= 6 && d[1] === 0x7e && d[3] === 0x06 && d[4] === 0x02;

/** One line of what was sent, for the page's log. */
export interface SentLine {
  t: number;
  what: string;
  messages: number[][];
}

export interface TesterOptions {
  output: MidiOutputPort;
  /** Where replies arrive; without one, Identity Requests can't be answered. */
  input: MidiInputPort | null;
  channel: number;
  /** The page's one scheduler (Core spec §4.2); its clock also times the Identity Request. */
  scheduler: Scheduler;
  onSend?: (line: SentLine) => void;
}

/** A note still sounding: its Note Off, when it is due, and the scheduled Note Off to cancel. */
interface Held {
  off: number[];
  until: number;
  handle: ScheduleHandle;
  /** The scheduler already gave the Note Off to the port (up to the look-ahead early): it goes out on time by itself. */
  handed: boolean;
}

/**
 * Plays test messages to one output (and listens on one input) on the page's scheduler. `dispose()` ends held notes,
 * cancels what it scheduled and stops listening; the scheduler itself belongs to the page.
 */
export class DeviceTester {
  channel: number;
  readonly output: MidiOutputPort;
  readonly input: MidiInputPort | null;
  private readonly scheduler: Scheduler;
  /**
   * Notes whose Note Off is not yet due, by channel and note. Pruned only by time (never from a scheduler callback,
   * which runs up to the look-ahead early, while the Note Off may still wait in the port).
   */
  private held = new Map<string, Held>();
  private identity: AbortController | null = null;
  private disposed = false;
  private readonly offSent: () => void;

  constructor(private readonly options: TesterOptions) {
    this.output = options.output;
    this.input = options.input;
    this.channel = options.channel;
    this.scheduler = options.scheduler;
    this.offSent = this.scheduler.onSent((e) => {
      if (e.output !== this.output || !e.data) return;
      for (const h of this.held.values()) if (h.until === e.t && h.off.length === e.data.length && h.off.every((b, i) => b === e.data![i])) h.handed = true;
    });
  }

  private now(): number {
    return this.scheduler.now();
  }

  private log(what: string, messages: number[][]): void {
    this.options.onSend?.({ t: this.now(), what, messages });
  }

  /**
   * Note On now, Note Off TEST_NOTE_MS later, both through the scheduler. Playing a note that still sounds cancels its
   * earlier Note Off, so the new note gets its full length (unless the port already holds that Note Off).
   */
  playNote(note: number, label = `Note ${note}`): void {
    if (this.disposed) return;
    const t = this.now();
    for (const [k, h] of this.held) if (h.until <= t) this.held.delete(k);
    const ch = this.channel;
    const on = noteOn(ch, note);
    const off = noteOff(ch, note);
    const key = `${ch}:${note}`;
    this.held.get(key)?.handle.cancel();
    this.scheduler.send(this.output, on, t);
    const until = t + TEST_NOTE_MS;
    const held: Held = { off, until, handle: { cancel: () => undefined }, handed: false };
    this.held.set(key, held);
    held.handle = this.scheduler.send(this.output, off, until);
    this.log(`${label} · channel ${ch} · velocity ${TEST_VELOCITY} · ${TEST_NOTE_MS} ms`, [on, off]);
  }

  /** The messages for a slider position, sent now. */
  sendControl(row: MidiGuideControl, value: number): void {
    if (this.disposed) return;
    const msgs = controlMessages(row, value, this.channel);
    if (!msgs.length) return;
    for (const m of msgs) this.output.send(m);
    const spec = controlSpec(row)!;
    this.log(`${row.parameter_name} · ${spec.kind === 'cc' ? 'CC' : 'NRPN'} · channel ${this.channel} · value ${Math.round(Math.max(spec.min, Math.min(spec.max, value)))}`, msgs);
  }

  /** All Sound Off and All Notes Off on the current channel. */
  panic(): void {
    if (this.disposed) return;
    const msgs = panicMessages(this.channel);
    for (const m of msgs) this.output.send(m);
    this.log(`All notes off · channel ${this.channel}`, msgs);
  }

  /**
   * Sends the Universal Identity Request and waits IDENTITY_TIMEOUT_MS for an Identity Reply on the input. A new
   * request cancels one still waiting. A broken `identity_reply` pattern throws core's ProfileError.
   */
  async requestIdentity(pattern: string | undefined): Promise<IdentityResult> {
    if (this.disposed || !this.input) return { state: 'none' };
    this.identity?.abort();
    const ctl = new AbortController();
    this.identity = ctl;
    this.log('Identity Request', [IDENTITY_REQUEST]);
    let reply: Uint8Array;
    try {
      [{ data: reply }] = await exchangeSysex({ input: this.input, output: this.output }, IDENTITY_REQUEST, {
        accept: isIdentityReply,
        timeoutMs: IDENTITY_TIMEOUT_MS,
        signal: ctl.signal,
        clock: this.scheduler.clock,
      });
    } catch (e) {
      if (e instanceof SysexTimeoutError) return { state: 'none' };
      if (ctl.signal.aborted) return { state: 'cancelled' };
      throw e;
    } finally {
      if (this.identity === ctl) this.identity = null;
    }
    return { state: 'reply', reply, match: pattern === undefined ? null : matchIdentity(reply, pattern) };
  }

  /**
   * Cancels what it scheduled first, then sends the Note Off of every note still sounding at once, so none is left
   * hanging; a send to a port that has gone does not stop the rest of the clean-up.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offSent();
    this.identity?.abort();
    const now = this.now();
    for (const h of this.held.values()) h.handle.cancel();
    for (const h of this.held.values()) {
      // A Note Off the port already holds goes out on time (within the look-ahead); sending another would double it.
      if (h.until <= now || h.handed) continue;
      try {
        this.output.send(h.off);
      } catch {
        // Unplugged or closed: nothing more can reach the device.
      }
    }
    this.held.clear();
  }
}

/** Whether a message is the Universal Identity Request, to any device id. */
const isIdentityRequest = (d: Uint8Array) => d.length === 6 && d[0] === 0xf0 && d[1] === 0x7e && d[3] === 0x06 && d[4] === 0x01 && d[5] === 0xf7;

/** Bytes an `identity_reply` pattern matches: each `xx` as 00, each `..` as one 00. */
export function replyFromPattern(pattern: string): number[] {
  return pattern
    .trim()
    .split(/\s+/)
    .map((t) => (t === 'xx' || t === '..' ? 0 : parseInt(t, 16)));
}

/**
 * A stand-in for the device, to try the screen without one: it records what it receives (`requests`), answers an
 * Identity Request with a reply the profile's `identity_reply` matches (core's profileIdentityReply when the profile
 * has none, and no answer without identity bytes), and answers the dump requests of the profile's SysEx storage
 * recipes with the sandbox's simulated items, on the device id the profile gives. A profile core can't build a
 * storage device for still gets one that answers identity only, so the page never breaks on it.
 */
export function simulatedDevice(p: DeviceProfile, clock?: TimerClock): SysexDevice {
  const pattern = p.identity.identity_reply;
  const deviceId = profileDeviceId(p);
  const options = {
    name: `Simulated ${p.model} (no sound)`,
    writable: false,
    ...(deviceId !== null ? { deviceId } : {}),
    channel: defaultChannel(p),
    ...(clock ? { clock } : {}),
    rules: pattern ? [{ match: isIdentityRequest, reply: [replyFromPattern(pattern)] }] : [],
  };
  try {
    return simulatedDeviceFor(p, simulatedItems(p, deviceId), options);
  } catch {
    return simulatedDeviceFor(p, {}, options);
  }
}
