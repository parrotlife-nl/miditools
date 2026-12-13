/**
 * Where backing and click go (proposal §5, §8): the browser's built-in sound or a MIDI output, behind one
 * interface. Times are ms on the performance.now() timeline; calls come from scheduler callbacks, up to the
 * look-ahead early.
 */
import type { MidiOutputPort, Scheduler, Synth } from '@miditools/core';
import { AudioClock } from './audioclock';
import { DRUM_CHANNEL } from '../song';

export interface Sound {
  note(key: number, velocity: number, t: number, durMs: number, channel: number): void;
  /** A channel message other than a note (program, controller, bend); the browser's sound ignores it. */
  message(data: number[], t: number): void;
  click(t: number, accent: boolean): void;
  /** End everything sounding, at once. */
  silence(): void;
}

export class BrowserSound implements Sound {
  private audio: AudioClock;

  constructor(private synth: Synth) {
    this.audio = new AudioClock(synth.ctx);
  }

  note(key: number, velocity: number, t: number, durMs: number, channel: number) {
    if (channel === DRUM_CHANNEL) this.synth.drum(key, velocity, this.audio.toAudio(t));
    else this.synth.note(key, velocity, this.audio.toAudio(t), durMs / 1000, key < 48);
  }

  message() {}

  click(t: number, accent: boolean) {
    this.synth.click(this.audio.toAudio(t), accent);
  }

  silence() {
    this.synth.stopAll();
  }
}

/** General MIDI's hi and low wood block on channel 10: a click any GM drum kit plays. */
export const CLICK_NOTES = { accent: 76, beat: 77 } as const;
const CLICK_MS = 30;

export class MidiSound implements Sound {
  private channels = new Set<number>();

  constructor(
    private scheduler: Scheduler,
    readonly output: MidiOutputPort,
  ) {}

  note(key: number, velocity: number, t: number, durMs: number, channel: number) {
    this.channels.add(channel);
    this.scheduler.send(this.output, [0x90 | channel, key, velocity], t);
    this.scheduler.send(this.output, [0x80 | channel, key, 0], t + Math.max(1, durMs));
  }

  message(data: number[], t: number) {
    this.scheduler.send(this.output, data, t);
  }

  click(t: number, accent: boolean) {
    const key = accent ? CLICK_NOTES.accent : CLICK_NOTES.beat;
    this.note(key, accent ? 110 : 80, t, CLICK_MS, DRUM_CHANNEL);
  }

  /** All Notes Off on every channel used; the scheduler has already dropped the note-offs still queued. */
  silence() {
    for (const ch of this.channels) this.output.send([0xb0 | ch, 123, 0]);
    this.channels.clear();
  }
}
