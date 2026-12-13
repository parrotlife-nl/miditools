/**
 * The notation view's pure parts (proposal §7.2): the part you play as a score from `notation`, where each played
 * note sits on it, the cursor's x from piece time, the scroll that keeps it a third from the left, and when the view
 * falls back to falling notes (§16). Grades come from `Transport.frame()`; nothing here decides one.
 */
import {
  PPQ,
  WHOLE,
  fracToTicks,
  rawFromMidiFile,
  readMidiFile,
  tickToMs,
  type RawEvent,
  type RawRecording,
  type TempoMap,
} from '@miditools/core';
import {
  CLEF_RANGE,
  FALLBACK_DRUM,
  defaultChannel,
  defaultDrumMap,
  defaultSettings,
  meiNoteId,
  suggestGrandStaff,
  transcribe,
  type ClefName,
  type DrumMapEntry,
  type ScoreModel,
} from '@miditools/notation';
import type { LiveStatus } from '../transport';
import { DRUM_CHANNEL, type Role, type Song } from '../song';

/**
 * Parts with more notes than this are not written out: engraving stalls the page and grows faster than the part
 * (a dense two-staff keys part, measured in Chromium: 1000 notes 0.4–0.5 s, 2000 1.3 s, 2500 2.0–2.1 s, 3000 3.4–3.9 s,
 * 6000 14–16 s), so the limit is the largest size that stayed under 2 s (§16).
 */
export const NOTATION_MAX_NOTES = 2000;
/**
 * Below this share of the part's notes placed on the score, the score would not follow what you play (§16): a note
 * without a place shows no grade on the score, and past one in ten the score no longer tells how the take went.
 */
export const MIN_PLACED_SHARE = 0.9;
/** A played note pairs with a written note of its pitch at most an eighth away (quantising and swing move notes). */
export const PLACE_TOLERANCE_TICKS = PPQ / 2;

/**
 * The part you play as a MIDI recording on one channel, so `notation` writes it as one part: the played rows'
 * notes only (backing is not shown), on channel 10 for drums, else on the first played row's channel.
 */
export function partRecording(song: Song, roles: Readonly<Record<string, Role>>, drums: boolean): { raw: RawRecording; channel: number } {
  const { file } = readMidiFile(song.bytes);
  const base = rawFromMidiFile(file, song.name);
  const played = song.rows.filter((r) => roles[r.id] === 'play');
  const channel = drums ? DRUM_CHANNEL : (played[0]?.channel ?? 0);
  const plays = new Set(played.map((r) => `${r.track}:${r.channel}`));
  const events: (RawEvent & { off: boolean; order: number })[] = [];
  let order = 0;
  file.tracks.forEach((tr, track) => {
    for (const { tick, ev } of tr.events) {
      if (ev.type !== 'noteOn' && ev.type !== 'noteOff') continue;
      if (!plays.has(`${track}:${ev.channel}`)) continue;
      const off = ev.type === 'noteOff' || ev.velocity === 0;
      events.push({ t: tick, bytes: [(off ? 0x80 : 0x90) | channel, ev.noteNumber, off ? 0 : ev.velocity], off, order: order++ });
    }
  });
  // Offs before ons at one tick, so a repeated note pairs with its own end (as core's file reader does).
  events.sort((a, b) => a.t - b.t || Number(b.off) - Number(a.off) || a.order - b.order);
  const name = played[0]?.name ?? '';
  return { raw: { ...base, events: events.map(({ t, bytes }) => ({ t, bytes })), names: { [channel]: name } }, channel };
}

/** The part as a score: one staff, a grand staff when `notation` would propose one, a drum staff for drums. */
export function partScore(song: Song, roles: Readonly<Record<string, Role>>, drums: boolean): ScoreModel {
  const { raw, channel } = partRecording(song, roles, drums);
  const pitches = raw.events.filter((e) => (e.bytes[0] & 0xf0) === 0x90).map((e) => e.bytes[1]);
  const ch = { ...defaultChannel(channel, raw.names?.[channel]), drum: drums, grandStaff: !drums && suggestGrandStaff(pitches), dynamics: false };
  const s = defaultSettings();
  s.title = song.name;
  s.meter = song.meter;
  s.bpm = song.tempo[0]?.bpm ?? 120;
  s.chordSymbols = false;
  return transcribe(raw, [ch], s).score;
}

/** A written note: its engraved element, where it is on the shared tick grid and in ms, and its staff. */
export interface ScoreNote {
  /** `data-id` of its element in the engraved SVG. */
  id: string;
  tick: number;
  ms: number;
  pitch: number;
  /** 0 = top staff. */
  staff: number;
}

export interface ScoreLayout {
  /** Notes to pair played notes with: no tied continuations. */
  notes: ScoreNote[];
  /** Every non-grace note, chord or rest, by its `data-id`: the cursor's anchors. */
  events: { id: string; ms: number }[];
  /** Start of each bar in ms, and the end of the last as the final entry. */
  barMs: number[];
  clefs: ClefName[];
  drum: boolean;
  drumMap: DrumMapEntry[];
}

/** Where everything in the first part of `score` is, in ticks and in ms of the piece at 100 %. */
export function scoreLayout(score: ScoreModel, tempo: TempoMap): ScoreLayout {
  const part = score.parts[0];
  const starts: number[] = [0];
  for (const m of score.measures) starts.push(starts[starts.length - 1] + (m.meter.count * WHOLE) / m.meter.unit);
  const notes: ScoreNote[] = [];
  const events = new Map<string, number>();
  part?.staves.forEach((st, staff) => {
    const tied = new Map<number, Set<number>>();
    st.measures.forEach((m, mi) =>
      m.voices.forEach((v, vi) => {
        for (const e of v.events) {
          const tick = starts[mi] + fracToTicks(e.at);
          const ms = tickToMs(tick, tempo);
          if (!e.grace) {
            const id = e.kind === 'note' && e.notes.length > 1 ? e.id : e.kind === 'note' ? meiNoteId(e, e.notes[0]) : e.id;
            if (!events.has(id)) events.set(id, ms);
          }
          if (e.kind !== 'note') continue;
          const from = tied.get(vi) ?? new Set<number>();
          const next = new Set<number>();
          for (const n of e.notes) {
            if (!from.has(n.pitch)) notes.push({ id: meiNoteId(e, n), tick, ms, pitch: n.pitch, staff });
            if (n.tieToNext) next.add(n.pitch);
          }
          if (!e.grace) tied.set(vi, next);
        }
      }),
    );
  });
  notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  return {
    notes,
    events: [...events].map(([id, ms]) => ({ id, ms })).sort((a, b) => a.ms - b.ms),
    barMs: starts.map((t) => tickToMs(t, tempo)),
    clefs: (part?.staves ?? []).map((st) => st.clefs[0]?.clef ?? (part?.drum ? 'perc' : 'treble')),
    drum: !!part?.drum,
    drumMap: part?.drumMap ?? defaultDrumMap(),
  };
}

/** The drum-map entry a key is written as; keys the map lacks share the fallback position. */
export const drumEntry = (map: readonly DrumMapEntry[], key: number) => map.find((d) => d.notes.includes(key)) ?? FALLBACK_DRUM;

/** Whether a played key is the written note: the same pitch, or for drums the same drum-map entry. */
export function sameNote(layout: Pick<ScoreLayout, 'drum' | 'drumMap'>, key: number, pitch: number): boolean {
  if (key === pitch) return true;
  if (!layout.drum) return false;
  const a = drumEntry(layout.drumMap, key);
  return a !== FALLBACK_DRUM && a === drumEntry(layout.drumMap, pitch);
}

/**
 * The written note each part note sits on (its `data-id`), or null when none is near. Closest pairs first: of all
 * (part note, written note of its pitch within the tolerance) pairs, nearest first (ties: earlier part note, then
 * lower key), each written note takes its closest free part note, one to one. A part note left over (a flam's grace,
 * a unison duplicate, a trill written as one note) then sits on its nearest written note even though it is taken.
 * Pairing in time order instead would let one extra played note push every later one onto the next written note.
 */
export function placeNotes(
  part: readonly { tick: number; key: number }[],
  layout: Pick<ScoreLayout, 'notes' | 'drum' | 'drumMap'>,
  toleranceTicks = PLACE_TOLERANCE_TICKS,
): (string | null)[] {
  const written = [...layout.notes].sort((a, b) => a.tick - b.tick);
  const pairs: { d: number; i: number; s: number }[] = [];
  const nearest: number[] = part.map(() => -1);
  part.forEach((n, i) => {
    let lo = 0;
    let hi = written.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (written[mid].tick < n.tick - toleranceTicks) lo = mid + 1;
      else hi = mid;
    }
    for (let s = lo; s < written.length && written[s].tick <= n.tick + toleranceTicks; s++) {
      if (!sameNote(layout, n.key, written[s].pitch)) continue;
      const d = Math.abs(written[s].tick - n.tick);
      pairs.push({ d, i, s });
      // Scanning in tick order, a strictly nearer one replaces: of two equally near, the earlier written note.
      if (nearest[i] < 0 || d < Math.abs(written[nearest[i]].tick - n.tick)) nearest[i] = s;
    }
  });
  pairs.sort((a, b) => a.d - b.d || part[a.i].tick - part[b.i].tick || part[a.i].key - part[b.i].key || a.s - b.s || a.i - b.i);
  const out: (string | null)[] = part.map(() => null);
  const taken = new Set<number>();
  for (const { i, s } of pairs) {
    if (out[i] !== null || taken.has(s)) continue;
    taken.add(s);
    out[i] = written[s].id;
  }
  part.forEach((_, i) => {
    if (out[i] === null && nearest[i] >= 0) out[i] = written[nearest[i]].id;
  });
  return out;
}

/** Order of statuses when several played notes share a written note: the worst shows. */
const RANK: Record<LiveStatus, number> = { pending: 0, on: 1, close: 2, off: 3, missed: 4 };
export const worstStatus = (a: LiveStatus, b: LiveStatus): LiveStatus => (RANK[b] > RANK[a] ? b : a);

/**
 * The mark under each written note, so a grade never rests on colour alone (§13): On a filled dot, Close a filled
 * diamond, Off a hollow ring, Missed a cross; nothing while still to play.
 */
export const NOTATION_MARK: Readonly<Record<LiveStatus, 'none' | 'dot' | 'diamond' | 'ring' | 'cross'>> = {
  pending: 'none',
  on: 'dot',
  close: 'diamond',
  off: 'ring',
  missed: 'cross',
};

/** Early or late tick above a note: for a hit graded Close or Off, from the sign of its offset; none for On. */
export function timingTick(status: LiveStatus, offsetMs: number | null): 'early' | 'late' | null {
  if ((status !== 'close' && status !== 'off') || offsetMs === null || offsetMs === 0) return null;
  return offsetMs < 0 ? 'early' : 'late';
}

export interface Anchor {
  ms: number;
  x: number;
}

/**
 * The cursor's anchors from engraved positions: one per time (the leftmost x of what starts then, as chord notes on
 * two staves sit slightly apart), in time order, dropping any that would make x go back.
 */
export function anchorsFrom(points: readonly Anchor[]): Anchor[] {
  const byMs = new Map<number, number>();
  for (const p of points) byMs.set(p.ms, Math.min(byMs.get(p.ms) ?? Infinity, p.x));
  const out: Anchor[] = [];
  for (const [ms, x] of [...byMs].sort((a, b) => a[0] - b[0])) if (!out.length || x >= out[out.length - 1].x) out.push({ ms, x });
  return out;
}

/** x of piece time `ms`: linear between anchors, held at the first before it and at the last after it. */
export function xAt(anchors: readonly Anchor[], ms: number): number {
  if (!anchors.length) return 0;
  if (ms <= anchors[0].ms) return anchors[0].x;
  const last = anchors[anchors.length - 1];
  if (ms >= last.ms) return last.x;
  let lo = 0;
  let hi = anchors.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid].ms <= ms) lo = mid;
    else hi = mid;
  }
  const a = anchors[lo];
  const b = anchors[hi];
  return a.x + ((ms - a.ms) / (b.ms - a.ms)) * (b.x - a.x);
}

/** Scroll that keeps the cursor a third from the left, never before the start nor past the end of the score. */
export function scrollFor(cursorX: number, viewWidth: number, contentWidth: number): number {
  const max = Math.max(0, contentWidth - viewWidth);
  return Math.min(max, Math.max(0, cursorX - viewWidth / 3));
}

const NATURAL = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];

/** Diatonic steps above the bottom line of a staff in `clef` where `pitch` is written (white-key spelling). */
export function staffStep(pitch: number, clef: Exclude<ClefName, 'perc'>): number {
  const r = CLEF_RANGE[clef];
  const dia = (Math.floor(pitch / 12) - 1) * 7 + NATURAL[((pitch % 12) + 12) % 12];
  return dia + r.shift - r.bottom;
}

/**
 * Where a played key is written: which staff (a grand staff splits at middle C) and how many steps above its bottom
 * line; drums at their drum-map position.
 */
export function keyPlace(layout: Pick<ScoreLayout, 'clefs' | 'drum' | 'drumMap'>, key: number): { staff: number; step: number } {
  if (layout.drum) return { staff: 0, step: drumEntry(layout.drumMap, key).position };
  const staff = layout.clefs.length > 1 && key < 60 ? 1 : 0;
  const clef = layout.clefs[staff];
  return { staff, step: staffStep(key, clef === 'perc' || !clef ? 'treble' : clef) };
}

/** Why the view shows falling notes instead of the score, or null when notation can show the part (§16). */
export function notationFallback(f: { song: boolean; notes: number; error?: string | null; placed?: number | null }): string | null {
  if (!f.song) return 'Notation needs a part from a MIDI file; against the grid there is none to write out.';
  if (f.notes > NOTATION_MAX_NOTES) return `This part has ${f.notes} notes; the notation view writes out parts of up to ${NOTATION_MAX_NOTES}.`;
  if (f.error) return `The score could not be engraved: ${f.error}`;
  if (f.placed !== null && f.placed !== undefined && f.notes > 0 && f.placed < f.notes * MIN_PLACED_SHARE)
    return `Only ${f.placed} of the part’s ${f.notes} notes have a place on the written score, so it would not follow your playing.`;
  return null;
}
