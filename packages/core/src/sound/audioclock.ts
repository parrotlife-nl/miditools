/**
 * performance.now() ms → AudioContext time (Core spec §4.2: audio is mapped onto the master clock, never the other
 * way round), so synth sounds scheduled from the shared scheduler are heard when MIDI sent with the same timestamp
 * would be.
 *
 * Why getOutputTimestamp(): it pairs the context time of the sample now leaving the speakers with the
 * performance.now() time it does so. Mapping through that pair includes the output latency, which mapping from
 * currentTime would not (currentTime runs ahead of what is heard by the output buffer). The pair is re-read on
 * every call, because the audio clock drifts against performance.now(), and smoothed, because each reading jitters
 * by a few ms with the audio callback; a jump past RESYNC_MS (a resume, a device change) is taken at once.
 */
export type AudioTimeSource = Pick<AudioContext, 'currentTime' | 'state'> & Partial<Pick<AudioContext, 'getOutputTimestamp'>>;

/** A reading this far from the running offset replaces it instead of being averaged in, ms. */
const RESYNC_MS = 20;
/** Weight of each new reading in the running offset. */
const SMOOTHING = 0.1;

export class AudioClock {
  /** Context time in ms minus performance.now() ms, smoothed. */
  private offset: number | null = null;

  constructor(
    private ctx: AudioTimeSource,
    private now: () => number = () => performance.now(),
  ) {}

  /** The context time (s) at which a sound is heard at performance.now() time `t` (ms). */
  toAudio(t: number): number {
    // Safari has no getOutputTimestamp(); there currentTime is the best there is, a buffer's length early.
    const ts = typeof this.ctx.getOutputTimestamp === 'function' ? this.ctx.getOutputTimestamp() : null;
    if (!ts || this.ctx.state !== 'running' || !ts.performanceTime || ts.contextTime === undefined) {
      // A suspended context has no output to time against (and a stale pair); start from currentTime instead.
      this.offset = null;
      return this.ctx.currentTime + (t - this.now()) / 1000;
    }
    const reading = ts.contextTime * 1000 - ts.performanceTime;
    if (this.offset === null || Math.abs(reading - this.offset) > RESYNC_MS) this.offset = reading;
    else this.offset += (reading - this.offset) * SMOOTHING;
    return (t + this.offset) / 1000;
  }
}
