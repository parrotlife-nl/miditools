/**
 * Playback with the built-in sound (proposal §12) on the page's one scheduler (Core spec §4.2): each press of play is
 * an EventSource the scheduler pulls, and each note is a callback that schedules the Synth at the audio time of its
 * performance.now() time. Follows the tempo map, loops a range and switches between two versions (A/B) at the same
 * position. The position runs on the page clock, so the playhead moves even before the browser lets audio start.
 * To a MIDI output (proposal §9, §12) the same run hands the scheduler note-on and note-off messages instead.
 */
import { AudioClock, Synth, type EventSource, type MidiOutputPort, type ScheduledEvent, type ScheduleHandle, type Scheduler } from '@miditools/core';
import { pairNotes, tempoMap, ticksToSeconds, type TempoPoint } from '../notes';
import type { MidiFileModel } from '../types';

interface Sched {
  sec: number;
  dur: number;
  pitch: number;
  vel: number;
  drum: boolean;
  track: number;
  /** MIDI channel 0–15 in the file. */
  ch: number;
}

/** Playback to a MIDI output: the port, and the channel (0–15) each track's notes go out on. */
export interface PortOut {
  port: MidiOutputPort;
  channel: (track: number, ch: number) => number;
}

interface Version {
  file: MidiFileModel;
  notes: Sched[];
  tempos: TempoPoint[];
  /** End of the last note, s. */
  end: number;
}

/** Time between pressing play and the first note, so the first notes are handed over on time. */
const LEAD_MS = 60;
/** A note this late (a busy page, a restart mid-note) is skipped rather than played out of time. */
const MAX_LATE_MS = 50;
/** Playback runs on this long after the last note ends, s. */
const TAIL_SEC = 0.3;

/** From perf time `at` on, file time `sec` plays; every loop pass starts a new one. */
interface Segment {
  at: number;
  sec: number;
}

/** One press of play (or a restart at a new position, version or loop), pulled by the scheduler. */
class Run implements EventSource {
  private segs: Segment[] = [];
  private idx = 0;
  private finished = false;
  /** Port mode: note-offs not yet returned, in time order. */
  private offs: { t: number; data: number[] }[] = [];
  /** Port mode: every channel·128+pitch played, and the latest time handed out, for the note-offs on stop. */
  readonly touched = new Set<number>();
  lastT = 0;

  constructor(
    readonly v: Version,
    readonly loop: [number, number] | null,
    at: number,
    sec: number,
    private play: (n: Sched, t: number, dur: number, late: boolean) => void,
    private onFinish: (t: number) => void,
    readonly out: PortOut | null = null,
  ) {
    this.begin(at, sec);
  }

  get done() {
    return this.finished;
  }

  private begin(at: number, sec: number) {
    this.segs.push({ at, sec });
    this.idx = lowerBound(this.v.notes, sec);
  }

  private timeOf(sec: number): number {
    const seg = this.segs[this.segs.length - 1];
    return seg.at + (sec - seg.sec) * 1000;
  }

  /** File time heard at perf time `now`, s. */
  secAt(now: number): number {
    let i = this.segs.length - 1;
    while (i > 0 && this.segs[i].at > now) i--;
    if (i > 0) this.segs.splice(0, i); // earlier passes are over
    const seg = this.segs[0];
    return seg.sec + Math.max(0, now - seg.at) / 1000;
  }

  /** Port mode: the pending note-offs up to `upTo` (inclusive), or all of them. */
  private flushOffs(out: ScheduledEvent[], upTo: number) {
    while (this.offs.length && this.offs[0].t <= upTo) {
      const o = this.offs.shift()!;
      out.push({ t: o.t, output: this.out!.port, data: o.data });
    }
  }

  private note(out: ScheduledEvent[], n: Sched, t: number, dur: number) {
    const o = this.out;
    if (!o) return void out.push({ t, call: (at, late) => this.play(n, at, dur, late) });
    this.flushOffs(out, t); // a note ending where the same pitch starts again ends first
    const ch = o.channel(n.track, n.ch) & 15;
    out.push({ t, output: o.port, data: [0x90 | ch, n.pitch, Math.max(1, n.vel)] });
    const off = { t: t + dur * 1000, data: [0x80 | ch, n.pitch, 0] };
    let i = this.offs.length;
    while (i > 0 && this.offs[i - 1].t > off.t) i--;
    this.offs.splice(i, 0, off);
    this.touched.add(ch * 128 + n.pitch);
    this.lastT = Math.max(this.lastT, t);
  }

  pull(before: number): ScheduledEvent[] {
    const out: ScheduledEvent[] = [];
    const notes = this.v.notes;
    const stopSec = this.loop ? this.loop[1] : Infinity;
    while (!this.finished) {
      while (this.idx < notes.length && notes[this.idx].sec < stopSec) {
        const n = notes[this.idx];
        const t = this.timeOf(n.sec);
        if (t >= before) {
          if (this.out) this.flushOffs(out, before - 1e-9);
          return out;
        }
        this.note(out, n, t, Math.min(n.dur, stopSec - n.sec));
        this.idx++;
      }
      const endT = this.timeOf(this.loop ? this.loop[1] : this.v.end + TAIL_SEC);
      if (endT >= before) break;
      if (this.out) this.flushOffs(out, Infinity); // notes are cut at the loop's end, so these all fall before it
      // An empty loop range would start pass after pass at the same time.
      if (this.loop && this.loop[1] > this.loop[0]) this.begin(endT, this.loop[0]);
      else {
        this.finished = true;
        out.push({ t: endT, call: (t) => this.onFinish(t) });
      }
    }
    if (this.out) this.flushOffs(out, before - 1e-9);
    if (this.out) this.lastT = Math.max(this.lastT, ...out.map((e) => e.t));
    return out;
  }
}

export class Player {
  private sound: { synth: Synth; clock: AudioClock } | null = null;
  private soundFailed = false;
  private versions: Record<'a' | 'b', Version | null> = { a: null, b: null };
  which: 'a' | 'b' = 'b';
  private loopTicks: [number, number] | null = null;
  /** Position while stopped, s. */
  private posSec = 0;
  private run: Run | null = null;
  private handle: ScheduleHandle | null = null;
  private endTimer: (() => void) | null = null;
  private frame = 0;
  private portOut: PortOut | null = null;
  /** Called on every animation frame of playback with the position in ticks. */
  onTick: (tick: number) => void = () => {};
  onStop: () => void = () => {};

  constructor(readonly scheduler: Scheduler) {}

  get playing() {
    return this.run !== null;
  }

  /** Loop range in ticks; changing it during playback carries on from the same position. */
  get loop() {
    return this.loopTicks;
  }

  set loop(range: [number, number] | null) {
    const keep = this.playing ? this.pos() : null;
    this.loopTicks = range;
    if (keep !== null) this.restart(keep);
  }

  /** Where notes go: a MIDI output, or the built-in sound (null). Changing it during playback carries on. */
  get output(): PortOut | null {
    return this.portOut;
  }

  set output(o: PortOut | null) {
    const keep = this.playing ? this.pos() : null;
    this.portOut = o;
    if (keep !== null) this.restart(keep);
  }

  /** A: the original, B: the edited file. */
  setVersions(a: MidiFileModel, b: MidiFileModel) {
    const before = this.cur;
    const keep = this.playing ? this.tick() : null;
    this.versions = { a: this.prep(a, this.versions.a), b: this.prep(b, this.versions.b) };
    if (keep !== null && this.cur !== before) this.seekTick(keep);
  }

  private prep(file: MidiFileModel, old: Version | null): Version {
    if (old && old.file === file) return old;
    const tempos = tempoMap(file);
    const notes = pairNotes(file)
      .map((n) => {
        const sec = ticksToSeconds(file, n.start, tempos);
        return { sec, dur: ticksToSeconds(file, n.end, tempos) - sec, pitch: n.pitch, vel: n.vel, drum: n.ch === 9, track: n.track, ch: n.ch };
      })
      .sort((x, y) => x.sec - y.sec);
    return { file, notes, tempos, end: notes.reduce((m, n) => Math.max(m, n.sec + n.dur), 0) };
  }

  private get cur(): Version | null {
    return this.versions[this.which];
  }

  /** Position in seconds. */
  pos(): number {
    return this.run ? this.run.secAt(this.scheduler.now()) : this.posSec;
  }

  tick(): number {
    const v = this.cur;
    return v ? secondsToTicks(v.file, this.pos(), v.tempos) : 0;
  }

  seekTick(tick: number) {
    const v = this.cur;
    if (!v) return;
    const sec = Math.max(0, ticksToSeconds(v.file, tick, v.tempos));
    if (this.playing) this.restart(sec);
    else this.posSec = sec;
  }

  play() {
    const v = this.cur;
    if (this.playing || !v) return;
    if (!this.portOut) this.ensureSound();
    let sec = this.posSec;
    const loop = this.loopSec(v);
    if (loop) {
      if (sec < loop[0] || sec >= loop[1]) sec = loop[0];
    } else if (sec >= v.end) sec = 0;
    this.start(sec);
    const frame = () => {
      if (!this.playing) return;
      this.onTick(this.tick());
      this.frame = requestAnimationFrame(frame);
    };
    this.frame = requestAnimationFrame(frame);
  }

  stop() {
    if (!this.run) return;
    this.posSec = this.pos();
    this.halt();
    cancelAnimationFrame(this.frame);
    this.onStop();
  }

  toggle() {
    if (this.playing) this.stop();
    else this.play();
  }

  /** Switches between original and edited at the same position. */
  switchTo(which: 'a' | 'b') {
    if (which === this.which) return;
    const t = this.tick();
    this.which = which;
    this.seekTick(t);
  }

  private ensureSound() {
    if (!this.sound && !this.soundFailed) {
      try {
        const synth = new Synth();
        this.sound = { synth, clock: new AudioClock(synth.ctx) };
      } catch {
        this.soundFailed = true; // no audio here: the playhead still runs
      }
    }
    void this.sound?.synth.resume();
  }

  private start(sec: number) {
    const v = this.cur!;
    const loop = this.loopSec(v);
    // A loop set past the position starts over at its beginning; one ahead of it is played up to.
    if (loop && sec >= loop[1]) sec = loop[0];
    const run: Run = new Run(v, loop, this.scheduler.now() + LEAD_MS, sec, (n, t, dur, late) => this.voice(n, t, dur, late), (t) => {
      // The scheduler runs this up to its look-ahead early; playback ends at the end itself.
      this.endTimer = this.scheduler.clock.at(t, () => {
        if (this.run !== run) return;
        this.onTick(this.tick());
        this.stop();
        this.posSec = 0;
      });
    }, this.portOut);
    this.run = run;
    this.handle = this.scheduler.add(run);
  }

  private restart(sec: number) {
    this.halt();
    this.start(sec);
  }

  /**
   * Ends this playback's events only (the scheduler is the page's). The synth is handed notes at most the look-ahead
   * early, and stopAll() also stops voices whose start time has not come yet, so nothing scheduled is heard after this.
   */
  private halt() {
    this.handle?.cancel();
    this.handle = null;
    this.endTimer?.();
    this.endTimer = null;
    const run = this.run;
    this.run = null;
    this.sound?.synth.stopAll();
    if (run?.out) this.silence(run);
  }

  /**
   * Ends what a run to a port may still sound. Messages already handed to the port (up to the look-ahead) can't be
   * recalled, so the note-offs and All Notes Off go out after the last of them.
   */
  private silence(run: Run) {
    const { port } = run.out!;
    const t = Math.max(this.scheduler.now(), run.lastT);
    const chans = new Set<number>();
    for (const k of run.touched) {
      this.scheduler.send(port, [0x80 | (k >> 7), k & 127, 0], t);
      chans.add(k >> 7);
    }
    for (const ch of chans) this.scheduler.send(port, [0xb0 | ch, 123, 0], t);
  }

  private voice(n: Sched, t: number, dur: number, late: boolean) {
    const s = this.sound;
    if (!s || (late && this.scheduler.now() - t > MAX_LATE_MS)) return;
    const when = s.clock.toAudio(t);
    if (n.drum) s.synth.drum(n.pitch, n.vel, when);
    else s.synth.note(n.pitch, n.vel, when, dur, n.pitch < 48);
  }

  private loopSec(v: Version): [number, number] | null {
    const l = this.loopTicks;
    return l ? [ticksToSeconds(v.file, l[0], v.tempos), ticksToSeconds(v.file, l[1], v.tempos)] : null;
  }
}

function lowerBound(notes: Sched[], sec: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (notes[m].sec < sec - 1e-6) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** The tick at a time in seconds, following the tempo map. */
export function secondsToTicks(file: MidiFileModel, sec: number, tempos: TempoPoint[]): number {
  const dv = file.division;
  if (!('ppq' in dv)) return sec * (dv.fps === 29 ? 29.97 : dv.fps) * dv.ticksPerFrame;
  let s = 0;
  for (let i = 0; i < tempos.length; i++) {
    const a = tempos[i];
    const b = tempos[i + 1];
    const spt = a.usPerBeat / 1e6 / dv.ppq;
    const seg = b ? (b.tick - a.tick) * spt : Infinity;
    if (sec < s + seg) return a.tick + (sec - s) / spt;
    s += seg;
  }
  return 0;
}
