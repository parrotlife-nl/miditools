/** ★ How does it groove?: a strip of 16th steps (one bar) per drum voice with velocity and timing offset per step. */
import { GrooveStrip, h, type GrooveRow } from '@miditools/ui';
import type { Snapshot, VoiceId } from '../../engine';
import { waiting } from '../format';
import { memo, type CardEnv, type CardModule } from './card';

/** A row is a drum voice and note: the same note on two ports or channels is two rows. */
const rowId = (voice: VoiceId, note: number) => `${voice}|${note}`;
const TABLE = { caption: 'Drum hits per step: average velocity and timing offset (ms)', rowHeader: 'Drum' };

export const grooveCard: CardModule = {
  id: 'groove',
  title: 'How does it groove?',
  explain: 'Where do the drum hits fall in the bar, how hard, how early or late?',
  min: { w: 4, h: 3 },
  max: { w: 12, h: 8 },
  views: [{ id: 'show', label: 'Show', options: [['velocity', 'Velocity'], ['timing', 'Timing'], ['both', 'Both']], initial: 'both' }],
  create() {
    const el = h('div', { class: 'card-body groove' });
    // The card's own waiting text, like every other card, rather than the strip's empty line.
    const host = h('div', {});
    const empty = waiting('');
    el.append(host, empty);
    // The strip calls back long after an update; it must reach the env and voices of the latest one.
    let env: CardEnv | null = null;
    let steps = 0;
    let notes = new Map<string, { voice: VoiceId; note: number }>();
    // Hovering or focusing a step lights that drum note's hits on that step in the piano roll.
    const onPoint = (p: { row: string; step: number } | null) => {
      const n = p && notes.get(p.row);
      env?.setLink(n ? { kind: 'step', voice: n.voice, note: n.note, step: p.step, steps } : null);
    };
    const strip = new GrooveStrip(host, {
      steps: 0,
      beats: [],
      rows: [],
      show: 'both',
      numbers: 'none',
      toleranceMs: null,
      empty: '',
      table: TABLE,
      stepLabels: null,
      onPoint,
    });
    const update = memo(
      ({ steps: s, beats, voices }, views, e) => {
        env = e;
        steps = s;
        notes = new Map(voices.map((v) => [rowId(v.voice, v.note), { voice: v.voice, note: v.note }]));
        const rows: GrooveRow[] = voices.map((v) => ({ id: rowId(v.voice, v.note), label: v.name, title: `${e.voiceName(v.voice)}, note ${v.note}`, velocity: v.velocity, offsetMs: v.offsetMs, hits: v.hits }));
        host.hidden = !voices.length;
        empty.hidden = !!voices.length;
        empty.textContent = e.live ? 'Listening… drum voices (channel 10) appear here.' : 'No drums in this session.';
        strip.update({
          steps: s,
          // Beat starts from the meter: 6/8 marks steps 1 and 7, 7/8 2+2+3 steps 1, 5 and 9.
          beats,
          rows,
          show: views.show as 'velocity' | 'timing' | 'both',
          numbers: 'none',
          toleranceMs: null,
          empty: '',
          table: TABLE,
          stepLabels: null,
          onPoint,
        });
      },
      (snap: Snapshot) => ({
        steps: snap.groove.steps,
        beats: snap.groove.beats,
        voices: snap.groove.voices.map((v) => ({ ...v, velocity: v.velocity.map((x) => (x === null ? null : Math.round(x))), offsetMs: v.offsetMs.map((x) => (x === null ? null : Math.round(x))) })),
      }),
    );
    return { el, update };
  },
};
