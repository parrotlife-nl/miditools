/** From MIDI files to Practice's inputs: a performance as timed messages, a part as expected notes. */
import { PPQ, buildBars, importMidiFile, readMidiFile, tickToMs, type Meter, type PlayerEvent, type TempoMap } from '@miditools/core';
import type { ExpectedNote, Key, PlayedNote } from './judge/types';

/** SMF's tempo when a file sets none: 120 BPM. */
const DEFAULT_BPM = 120;
const DEFAULT_METER: Meter = { count: 4, unit: 4 };

interface Grid {
  /** File ticks → ticks of the shared grid. */
  scale: number;
  tempo: TempoMap;
  meters: { at: number; meter: Meter }[];
}

function grid(ppq: number, tempoMap: { at: number; bpm: number }[] = [], meterMap: { at: number; meter: Meter }[] = []): Grid {
  const scale = PPQ / ppq;
  const tempo = [...tempoMap].sort((a, b) => a.at - b.at).map((x) => ({ at: x.at * scale, bpm: x.bpm }));
  if (!tempo.length || tempo[0].at > 0) tempo.unshift({ at: 0, bpm: DEFAULT_BPM });
  const meters = [...meterMap].sort((a, b) => a.at - b.at).map((x) => ({ at: x.at * scale, meter: x.meter }));
  return { scale, tempo, meters };
}

/** A performance (`<case>.take.mid`) as the player's events: every channel message, ms from the file's start. */
export function takeEvents(bytes: Uint8Array): PlayerEvent[] {
  const raw = importMidiFile(bytes);
  const g = grid(raw.timing.ppq ?? PPQ, raw.timing.tempoMap);
  return raw.events.map((e) => ({ t: tickToMs(e.t * g.scale, g.tempo), data: [...e.bytes] }));
}

export interface PartSelection {
  /** Track indices to take notes from; all when absent. */
  tracks?: readonly number[];
  /** MIDI channels (0–15) to take notes from; all when absent. */
  channels?: readonly number[];
}

function readPart(bytes: Uint8Array) {
  const file = readMidiFile(bytes).file;
  if (!('ppq' in file.division)) throw new RangeError('SMPTE-timed MIDI files are not supported');
  const tempo: { at: number; bpm: number }[] = [];
  const meters: { at: number; meter: Meter }[] = [];
  let end = 0;
  for (const tr of file.tracks) {
    end = Math.max(end, tr.end);
    for (const { tick, ev } of tr.events) {
      if (ev.type === 'setTempo') tempo.push({ at: tick, bpm: 60000000 / ev.microsecondsPerBeat });
      if (ev.type === 'timeSignature') meters.push({ at: tick, meter: { count: ev.numerator, unit: ev.denominator } });
    }
  }
  const g = grid(file.division.ppq, tempo, meters);
  const bars = buildBars(end * g.scale, DEFAULT_METER, g.meters, []);
  return { file, g, bars };
}

/** The expected notes of a part (proposal §6): note-ons of the chosen tracks and channels, key = note number. */
export function expectedNotes(bytes: Uint8Array, select: PartSelection = {}): ExpectedNote[] {
  const { file, g, bars } = readPart(bytes);
  const notes: Omit<ExpectedNote, 'id'>[] = [];
  file.tracks.forEach((tr, track) => {
    if (select.tracks && !select.tracks.includes(track)) return;
    for (const { tick, ev } of tr.events) {
      if (ev.type !== 'noteOn' || ev.velocity === 0) continue;
      if (select.channels && !select.channels.includes(ev.channel)) continue;
      const at = tick * g.scale;
      let b = 0;
      while (b + 1 < bars.length && bars[b + 1].start <= at) b++;
      const bar = bars[b];
      const beatLen = (bar.length / bar.meter.count);
      notes.push({ t: tickToMs(at, g.tempo), key: ev.noteNumber, bar: b + 1, beatPos: 1 + (at - bar.start) / beatLen, track });
    }
  });
  // A unison doubled in two tracks (same key, same time) is one note to play.
  const sorted = notes.sort((a, b) => a.t - b.t || Number(a.key) - Number(b.key) || (a.track ?? 0) - (b.track ?? 0));
  return sorted.filter((n, i) => i === 0 || n.t !== sorted[i - 1].t || n.key !== sorted[i - 1].key).map((n, id) => ({ id, ...n }));
}

/** Start time (ms) of every bar of a file, bar 1 first. */
export function barStarts(bytes: Uint8Array): number[] {
  const { g, bars } = readPart(bytes);
  return bars.map((b) => tickToMs(b.start, g.tempo));
}

/** The tempo map of a file on the shared tick grid. */
export function tempoMapOf(bytes: Uint8Array): TempoMap {
  return readPart(bytes).g.tempo;
}

/** Played notes from received MIDI messages: every note-on with velocity > 0, key = note number. */
export function playedFromMessages(messages: readonly { t: number; data: ArrayLike<number> }[], channels?: readonly number[]): PlayedNote[] {
  const out: PlayedNote[] = [];
  for (const m of messages) {
    const d = m.data;
    if ((d[0] & 0xf0) !== 0x90 || d[2] === 0) continue;
    if (channels && !channels.includes(d[0] & 15)) continue;
    out.push({ t: m.t, key: d[1] as Key, velocity: d[2] });
  }
  return out;
}
