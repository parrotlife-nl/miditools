/**
 * Exports of Practice (proposal §12; Core spec §5.2, §9): a take as a MIDI file, take results as CSV and JSON (plain,
 * without the envelope), and all progress as `.mtprogress` in the shared envelope, read back on another machine.
 */
import { noteTracks, toTrack, writeSmf, type EventData, type Strictness, type Track } from '@miditools/core';
import { calibrate } from '../judge/calibrate';
import type { TakeResult } from '../judge/types';
import type { WaitResult } from '../judge/wait';
import { PRACTICE_SCHEMA_VERSION, isWaitResult, type FullTake, type PieceHistory, type PieceSettings, type TakeMeta } from './record';
import { ProgressError, versionMessage } from './store';

export const PPQ_OUT = 480;
/** A played note whose key was never let go (the take ended first) lasts this long in the MIDI file and replay, ms. */
export const OPEN_NOTE_MS = 100;
/** Takes without a musical timeline (wait mode) are laid out at this tempo, 4/4. */
const PLAIN_BPM = 120;

// ------------------------------------------------------------------ the take's timeline in bars and ticks

export interface TakeBar {
  /** 1-based bar number of the piece. */
  bar: number;
  /** Start in ticks (PPQ_OUT per quarter) from the file's tick 0. */
  tick: number;
  /** Start in ms of the take (calibrated time). */
  ms: number;
  count: number;
  unit: number;
}

const barLen = (count: number, unit: number) => Math.round((count * 4 * PPQ_OUT) / unit);

/**
 * The take's bars with a tick and an ms each, ticks from the take's first bar: a part's bars as it was played (a loop
 * pass from the loop's first bar, with the bar after its end), so tempo and bar lines come from real bar lengths.
 * Against the grid the bars follow its tempo in 4/4; a wait-mode take has no steady timeline and is laid out at
 * 120 BPM from 0.
 */
export function takeBars(take: FullTake, endMs: number): TakeBar[] {
  const tb = take.data.bars;
  const out: TakeBar[] = [];
  if (tb && tb.starts.length) {
    let tick = 0;
    tb.starts.forEach((ms, k) => {
      const [count, unit] = take.meters[tb.first - 1 + k] ?? [4, 4];
      out.push({ bar: tb.first + k, tick, ms, count, unit });
      tick += barLen(count, unit);
    });
    const last = out[out.length - 1];
    if (tb.end !== null) out.push({ bar: last.bar + 1, tick, ms: tb.end, count: last.count, unit: last.unit });
    return out;
  }
  const i = take.data.input;
  const bpm = i.kind === 'grid' ? i.bpm : PLAIN_BPM;
  const barMs = (4 * 60000) / bpm;
  const n = Math.max(1, Math.ceil(endMs / barMs) + 1);
  for (let k = 0; k < n; k++) out.push({ bar: k + 1, tick: k * barLen(4, 4), ms: k * barMs, count: 4, unit: 4 });
  return out;
}

/** ms per quarter in bar k of `bars` (to the next known start), or the nearest bar's that has one. */
function quarterMs(bars: readonly TakeBar[], k: number): number {
  const at = (j: number) => (bars[j + 1].ms - bars[j].ms) / ((bars[j + 1].tick - bars[j].tick) / PPQ_OUT);
  if (bars.length < 2) return 60000 / PLAIN_BPM;
  return at(Math.max(0, Math.min(bars.length - 2, k)));
}

/** Tick of take time `ms`: through the bar it falls in, by that bar's tempo; outside the known bars, by the nearest. */
export function msToTick(bars: readonly TakeBar[], ms: number): number {
  let k = 0;
  while (k + 1 < bars.length && bars[k + 1].ms <= ms) k++;
  return bars[k].tick + ((ms - bars[k].ms) / quarterMs(bars, k)) * PPQ_OUT;
}

export interface TakeNote {
  key: number;
  velocity: number;
  /** Calibrated ms of the take. */
  t: number;
  end: number;
}

/** The played notes with the latency subtracted once (as the judge saw them) and their ends from the releases. */
export function playedNotes(take: FullTake): TakeNote[] {
  const d = take.data;
  const cal = calibrate(d.played.slice(), d.latencyMs).notes;
  const offs = d.releases.map((r) => ({ t: r.t - d.latencyMs, key: r.key, used: false })).sort((a, b) => a.t - b.t);
  return cal.map((p) => {
    const key = Number(p.key);
    const off = offs.find((r) => !r.used && r.key === key && r.t >= p.t);
    if (off) off.used = true;
    return { key, velocity: p.velocity, t: p.t, end: off ? off.t : p.t + OPEN_NOTE_MS };
  });
}

/**
 * The take as a type 1 MIDI file: a tempo track that keeps the take's real timing and bar lines, and the played notes.
 * Notes played before the take's first bar (in the count-in) keep their timing in lead-in bars of the first bar's
 * meter and tempo; a marker names the take's first bar when it is not the file's bar 1.
 */
export function takeMidi(take: FullTake, pieceName: string): Uint8Array {
  const notes = playedNotes(take);
  const bars = takeBars(take, notes.reduce((m, n) => Math.max(m, n.end), 0));
  const first = bars[0];
  const firstBarTicks = barLen(first.count, first.unit);
  const firstBarMs = (firstBarTicks / PPQ_OUT) * quarterMs(bars, 0);
  const earliest = notes.reduce((m, n) => Math.min(m, n.t), first.ms);
  const leadBars = earliest < first.ms ? Math.ceil((first.ms - earliest) / firstBarMs - 1e-9) : 0;
  const lead = leadBars * firstBarTicks;
  const at = (ms: number) => lead + msToTick(bars, ms);
  const ch = take.drums ? 9 : 0;
  const tempo: { t: number; e: EventData }[] = [{ t: 0, e: { meta: true, type: 'trackName', text: pieceName } }];
  let us = 0;
  let meter = '';
  bars.forEach((b, k) => {
    // Lead-in bars run at the first bar's tempo and meter.
    const t = k === 0 ? 0 : lead + b.tick;
    const q = Math.round(quarterMs(bars, k) * 1000);
    if (q !== us) {
      us = q;
      tempo.push({ t, e: { meta: true, type: 'setTempo', microsecondsPerBeat: q } });
    }
    if (`${b.count}/${b.unit}` !== meter) {
      meter = `${b.count}/${b.unit}`;
      tempo.push({ t, e: { meta: true, type: 'timeSignature', numerator: b.count, denominator: b.unit, metronome: 24, thirtyseconds: 8 } });
    }
  });
  if (lead > 0 || first.bar !== 1) tempo.push({ t: lead, e: { meta: true, type: 'marker', text: `Bar ${first.bar}` } });
  // Whole ticks here, so a note-off never lands on or before its note-on once rounded.
  const smf = notes.map((n) => {
    const start = Math.max(0, Math.round(at(n.t)));
    return { ch, pitch: n.key, vel: n.velocity, start, end: Math.max(start + 1, Math.round(at(n.end))) };
  });
  const tracks: Track[] = [toTrack(tempo), ...noteTracks(smf, [{ ch, name: 'Played' }])];
  return writeSmf(tracks);
}

// ------------------------------------------------------------------ take results, plain

const num = (x: number | null) => (x === null ? '' : String(Math.round(x * 10) / 10));
const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const csv = (rows: (string | number)[][]) => rows.map((r) => r.map((c) => csvCell(String(c))).join(',')).join('\n') + '\n';

/**
 * Take results as CSV: one row per expected note (bar, beat, key, expected and played time, offset, grade, credit),
 * then one per extra note; times in ms of the take, after calibration. A wait-mode take: one row per played note with
 * what it did (advance, partial, wrong, repeat, done).
 */
export function takeCsv(result: TakeResult | WaitResult, take: FullTake): string {
  if (isWaitResult(result)) {
    const played = calibrate(take.data.played.slice(), take.data.latencyMs).notes;
    return csv([['played_ms', 'key', 'event'], ...result.events.map((e, i) => [num(played[i]?.t ?? null), String(played[i]?.key ?? ''), e.kind])]);
  }
  const rows: (string | number)[][] = [['bar', 'beat', 'key', 'expected_ms', 'played_ms', 'offset_ms', 'grade', 'credit']];
  for (const n of result.notes) {
    rows.push([n.expected.bar, n.expected.beatPos === undefined ? '' : num(n.expected.beatPos), String(n.expected.key), num(n.expected.t), num(n.played?.t ?? null), num(n.offsetMs), n.grade, n.credit]);
  }
  for (const x of result.extras) rows.push([x.bar, '', String(x.key), '', num(x.t), '', 'extra', 0]);
  return csv(rows);
}

/** Take results as plain JSON (no envelope, Core spec §5.2). */
export function takeJson(result: TakeResult | WaitResult, take: FullTake, piece: string): string {
  const meta: TakeMeta = { id: take.id, date: take.date, mode: take.mode, wait: take.wait, strictness: take.strictness, tempoPct: take.tempoPct, pass: take.pass, partial: take.partial };
  const base = { piece, ...meta, latencyMs: take.data.latencyMs };
  if (isWaitResult(result)) {
    return JSON.stringify({ ...base, score: result.score, notesPct: result.notesPct, chords: result.advanced, wrong: result.wrong, events: result.events.map((e) => e.kind) }, null, 2);
  }
  const s = result.summary;
  return JSON.stringify(
    {
      ...base,
      score: s.score,
      notesPct: s.notesPct,
      pushPullMs: s.pushPullMs,
      spreadMs: s.spreadMs,
      verdict: s.verdict?.verdict ?? null,
      grades: { ...s.grades, extra: s.extras },
      notes: result.notes.map((n) => ({ bar: n.expected.bar, beat: n.expected.beatPos ?? null, key: n.expected.key, expectedMs: n.expected.t, playedMs: n.played?.t ?? null, offsetMs: n.offsetMs, grade: n.grade, credit: n.credit })),
      extras: result.extras.map((x) => ({ bar: x.bar, key: x.key, playedMs: x.t })),
    },
    null,
    2,
  );
}

// ------------------------------------------------------------------ .mtprogress

export const PROGRESS_KIND = 'practice-progress';

export interface ProgressData {
  pieces: PieceHistory[];
  takes: { piece: string; take: FullTake }[];
  settings: PieceSettings[];
}

/** All progress in the shared envelope (Core spec §5.2). */
export function progressFile(data: ProgressData, created = new Date().toISOString()): string {
  return JSON.stringify({ app: 'miditools', kind: PROGRESS_KIND, schemaVersion: PRACTICE_SCHEMA_VERSION, created, ...data });
}

const MODES = ['notes', 'timing'];
const STRICT: Strictness[] = ['relaxed', 'normal', 'strict'];
const INPUTS = ['part', 'grid', 'wait'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A take's bars: null, or the first bar's number, the start of each and the end of the last (or null). */
const barsOk = (b: unknown) =>
  b === null ||
  (isObj(b) &&
    Number.isInteger(b.first) &&
    (b.first as number) >= 1 &&
    Array.isArray(b.starts) &&
    b.starts.every((t) => typeof t === 'number') &&
    (b.end === null || typeof b.end === 'number'));

/** What is wrong with the content of a progress file, as in profiles/schemas/mtprogress.schema.json; empty when fine. */
export function progressProblems(v: Record<string, unknown>): string[] {
  const out: string[] = [];
  const need = (ok: boolean, what: string) => ok || out.push(what);
  if (!Array.isArray(v.pieces) || !Array.isArray(v.takes) || !Array.isArray(v.settings)) return ['pieces, takes and settings must be lists'];
  const meta = (t: unknown, at: string) => {
    if (!isObj(t)) return void out.push(`${at} is not a take`);
    need(typeof t.id === 'string' && typeof t.date === 'string', `${at} has no id or date`);
    need(MODES.includes(t.mode as string), `${at}: unknown mode ${String(t.mode)}`);
    need(STRICT.includes(t.strictness as Strictness), `${at}: unknown strictness ${String(t.strictness)}`);
    need(typeof t.tempoPct === 'number' && typeof t.wait === 'boolean' && typeof t.partial === 'boolean', `${at}: tempo, wait or partial missing`);
  };
  v.pieces.forEach((p, i) => {
    if (!isObj(p) || typeof p.key !== 'string' || typeof p.name !== 'string' || !Array.isArray(p.takes)) return void out.push(`pieces[${i}] is not a piece`);
    p.takes.forEach((t, j) => meta(t, `pieces[${i}].takes[${j}]`));
  });
  v.takes.forEach((x, i) => {
    if (!isObj(x) || typeof x.piece !== 'string' || !isObj(x.take)) return void out.push(`takes[${i}] is not a take`);
    meta(x.take, `takes[${i}]`);
    const d = x.take.data;
    if (!isObj(d) || !isObj(d.input) || !INPUTS.includes(d.input.kind as string) || !Array.isArray(d.played) || !Array.isArray(d.releases) || typeof d.latencyMs !== 'number')
      out.push(`takes[${i}] has no played notes or judge input`);
    else if (!(d.played as unknown[]).every((p) => isObj(p) && typeof p.t === 'number' && typeof p.velocity === 'number')) out.push(`takes[${i}] has a damaged played note`);
    else if (!barsOk(d.bars)) out.push(`takes[${i}] has damaged bars`);
  });
  v.settings.forEach((s, i) => {
    if (!isObj(s) || typeof s.file !== 'string' || !isObj(s.roles) || !STRICT.includes(s.strictness as Strictness) || (s.view !== 'falling' && s.view !== 'notation')) out.push(`settings[${i}] is damaged`);
  });
  return out;
}

/** Reads a `.mtprogress` file; refuses other apps, kinds and versions, and damaged content, with a plain message. */
export function parseProgress(text: string): ProgressData {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new ProgressError('This file is not a Miditools progress file: it is not JSON.');
  }
  if (!isObj(v) || v.app !== 'miditools') throw new ProgressError('This file is not a Miditools file.');
  if (v.kind !== PROGRESS_KIND) throw new ProgressError(`This is a Miditools file of another kind (${String(v.kind)}), not practice progress (.mtprogress).`);
  if (v.schemaVersion !== PRACTICE_SCHEMA_VERSION) throw new ProgressError(versionMessage('This progress file', v.schemaVersion).replace(/ Delete .*$/, ''));
  const problems = progressProblems(v);
  if (problems.length) throw new ProgressError(`This progress file is damaged: ${problems.slice(0, 3).join('; ')}.`);
  return { pieces: v.pieces as PieceHistory[], takes: v.takes as ProgressData['takes'], settings: v.settings as PieceSettings[] };
}
