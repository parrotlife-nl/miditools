/**
 * A MIDI file as Practice plays it (proposal §5 part bar, §11.1): every track and channel with notes is a row of the
 * part bar, each row plays, backs or is muted, and the timeline is in ms from bar 1, beat 1.
 */
import { PPQ, generalMidi, noteName as profileNoteName, programName, readMidiFile, tickToMs, type DeviceProfile, type Meter, type TempoMap } from '@miditools/core';
import { barStarts, expectedNotes, tempoMapOf } from './files';
import type { ExpectedNote } from './judge/types';

/** MIDI channel 10, where General MIDI puts the drums. */
export const DRUM_CHANNEL = 9;

export type Role = 'play' | 'backing' | 'mute';
export const ROLES: readonly Role[] = ['play', 'backing', 'mute'];

export interface PartRow {
  /** `<track>:<channel>`, stable for the file. */
  id: string;
  track: number;
  channel: number;
  name: string;
  drums: boolean;
  notes: number;
}

export interface SongNote {
  /** ms from bar 1, beat 1. */
  t: number;
  end: number;
  key: number;
  velocity: number;
  channel: number;
  row: string;
}

/** A channel message other than a note (program, controller, bend), sent to a MIDI output with the backing. */
export interface SongMessage {
  t: number;
  data: number[];
  row: string;
}

export interface Song {
  name: string;
  bytes: Uint8Array;
  rows: PartRow[];
  /** Every note of every row, by time. */
  notes: SongNote[];
  messages: SongMessage[];
  tempo: TempoMap;
  /** False when the file sets no tempo: it then plays at 120 BPM (§11.1). */
  hasTempo: boolean;
  /** Meter of bar 1. */
  meter: Meter;
  /** Meter changes in ticks of the shared grid (PPQ per quarter), for the metronome. */
  meters: { at: number; meter: Meter }[];
  /** Start of each bar, ms, bar 1 first. */
  barStarts: number[];
  /** End of the last note, ms. */
  durationMs: number;
}

export const rowId = (track: number, channel: number) => `${track}:${channel}`;

/** Reads a type 0 or 1 MIDI file. Throws with a plain message for files Practice cannot play. */
export function readSong(bytes: Uint8Array, name: string): Song {
  const { file } = readMidiFile(bytes);
  if (!('ppq' in file.division)) throw new RangeError('This file is timed in SMPTE frames; Practice needs a file timed in beats.');
  if (file.format === 2) throw new RangeError('This is a type 2 MIDI file (separate patterns); Practice plays type 0 and 1.');
  const scale = PPQ / file.division.ppq;
  const tempo = tempoMapOf(bytes);
  const ms = (tick: number) => tickToMs(tick * scale, tempo);
  let hasTempo = false;
  let meter: Meter = { count: 4, unit: 4 };
  const meters: { at: number; meter: Meter }[] = [];
  const rows = new Map<string, PartRow>();
  const notes: SongNote[] = [];
  const messages: SongMessage[] = [];
  file.tracks.forEach((tr, track) => {
    let trackName = '';
    const programs = new Map<number, number>();
    const open = new Map<number, SongNote[]>();
    const row = (channel: number) => {
      const id = rowId(track, channel);
      let r = rows.get(id);
      if (!r) rows.set(id, (r = { id, track, channel, name: '', drums: channel === DRUM_CHANNEL, notes: 0 }));
      return r;
    };
    for (const { tick, ev } of tr.events) {
      switch (ev.type) {
        case 'trackName':
          trackName ||= ev.text.trim();
          break;
        case 'setTempo':
          hasTempo = true;
          break;
        case 'timeSignature':
          if (tick === 0) meter = { count: ev.numerator, unit: ev.denominator };
          meters.push({ at: tick * scale, meter: { count: ev.numerator, unit: ev.denominator } });
          break;
        case 'noteOn':
        case 'noteOff': {
          const r = row(ev.channel);
          const k = (ev.channel << 7) | ev.noteNumber;
          const t = ms(tick);
          // A note-on ends a note still sounding on the same key, as a synth would.
          const held = open.get(k);
          const ending = held?.shift();
          if (ending) ending.end = t;
          if (ev.type === 'noteOn' && ev.velocity > 0) {
            const n: SongNote = { t, end: t, key: ev.noteNumber, velocity: ev.velocity, channel: ev.channel, row: r.id };
            notes.push(n);
            r.notes++;
            open.set(k, [...(held ?? []), n]);
          }
          break;
        }
        case 'programChange':
          programs.set(ev.channel, ev.programNumber);
          row(ev.channel);
          messages.push({ t: ms(tick), data: [0xc0 | ev.channel, ev.programNumber], row: rowId(track, ev.channel) });
          break;
        case 'controller':
          row(ev.channel);
          messages.push({ t: ms(tick), data: [0xb0 | ev.channel, ev.controllerType, ev.value], row: rowId(track, ev.channel) });
          break;
        case 'pitchBend': {
          row(ev.channel);
          const v = ev.value + 8192;
          messages.push({ t: ms(tick), data: [0xe0 | ev.channel, v & 0x7f, (v >> 7) & 0x7f], row: rowId(track, ev.channel) });
          break;
        }
        default:
      }
    }
    // Notes the file never ends stop at the track's end.
    for (const held of open.values()) for (const n of held) if (n.end === n.t) n.end = Math.max(n.t, ms(tr.end));
    const chans = [...rows.values()].filter((r) => r.track === track);
    for (const r of chans) r.name = rowName(trackName, track, r.channel, programs.get(r.channel), chans.length > 1);
  });
  notes.sort((a, b) => a.t - b.t || a.key - b.key);
  messages.sort((a, b) => a.t - b.t);
  return {
    name,
    bytes,
    rows: [...rows.values()].sort((a, b) => a.track - b.track || a.channel - b.channel),
    notes,
    messages,
    tempo,
    hasTempo,
    meter,
    meters: meters.sort((a, b) => a.at - b.at),
    barStarts: barStarts(bytes),
    durationMs: notes.reduce((m, n) => Math.max(m, n.end), 0),
  };
}

/** The track's name, else the General MIDI program, else the track number; the channel when a track has several. */
export function rowName(trackName: string, track: number, channel: number, program: number | undefined, several: boolean): string {
  const base =
    trackName ||
    (channel === DRUM_CHANNEL ? 'Drums' : program !== undefined ? (programName(generalMidi(), program) ?? `Track ${track + 1}`) : `Track ${track + 1}`);
  return several ? `${base} · ch ${channel + 1}` : base;
}

/**
 * Roles when a file opens: the first row with notes that is not drums plays (a drums-only file: its first drum
 * row), every other row with notes is backing; rows without notes are muted.
 */
export function defaultRoles(rows: readonly PartRow[]): Record<string, Role> {
  const withNotes = rows.filter((r) => r.notes > 0);
  const first = withNotes.find((r) => !r.drums) ?? withNotes[0];
  return Object.fromEntries(rows.map((r) => [r.id, r === first ? 'play' : r.notes > 0 ? 'backing' : 'mute']));
}

/** Whether the rows you play are drums: then keys are drum voices and the view shows lanes. */
export const playsDrums = (rows: readonly PartRow[], roles: Readonly<Record<string, Role>>) => {
  const played = rows.filter((r) => roles[r.id] === 'play');
  return played.length > 0 && played.every((r) => r.drums);
};

/** The expected notes of the rows you play, merged; a unison doubled in two rows is one note (as in expectedNotes). */
export function partNotes(song: Song, roles: Readonly<Record<string, Role>>): ExpectedNote[] {
  const all = song.rows
    .filter((r) => roles[r.id] === 'play')
    .flatMap((r) => expectedNotes(song.bytes, { tracks: [r.track], channels: [r.channel] }));
  all.sort((a, b) => a.t - b.t || Number(a.key) - Number(b.key) || (a.track ?? 0) - (b.track ?? 0));
  return all.filter((n, i) => i === 0 || n.t !== all[i - 1].t || n.key !== all[i - 1].key).map((n, id) => ({ ...n, id }));
}

/** Drum lanes for a drum part: one per voice it uses, in note order, named from the profile (General MIDI by default). */
export function drumLanes(keys: Iterable<number>, profile: DeviceProfile = generalMidi()): { key: number; name: string }[] {
  return [...new Set(keys)].sort((a, b) => a - b).map((key) => ({ key, name: profileNoteName(profile, key) ?? `Note ${key}` }));
}
