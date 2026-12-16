// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { verdict, writeMidiFile } from '@miditools/core';
import { emptySnapshot, fileToInputs, type Snapshot } from '../src/engine';
import { CARDS } from '../src/ui/cards';
import type { CardEnv } from '../src/ui/cards/card';
import { hasNotes, idleText, noNotesNotice, NO_NOTES_IN_FILE, NOTHING_PLAYING } from '../src/ui/states';

const env = (idle: string): CardEnv => ({ portName: (p) => p, voiceName: (v) => v, highlight: new Set(), setHighlight: () => {}, live: false, idle, setLink: () => {}, markers: [], viewing: null, openMarker: () => {}, nominalBpm: null, setNominalBpm: () => {} });

function render(id: string, snap: Snapshot, idle = NOTHING_PLAYING): HTMLElement {
  const card = CARDS[id];
  const body = card.create();
  const views = Object.fromEntries(card.views.map((v) => [v.id, v.initial]));
  body.update(snap, views, env(idle));
  return body.el;
}

/** A Standard MIDI File with tempo, a controller and SysEx, but no notes. */
function fileWithoutNotes(): Uint8Array {
  return writeMidiFile({
    format: 0,
    division: { ppq: 480 },
    tracks: [
      {
        events: [
          { tick: 0, ev: { meta: true, type: 'setTempo', microsecondsPerBeat: 500000 } },
          { tick: 0, ev: { type: 'controller', channel: 0, controllerType: 7, value: 100 } },
          { tick: 480, ev: { type: 'sysEx', data: [0x7e, 0x7f, 0x09, 0x01, 0xf7] } },
          { tick: 960, ev: { type: 'controller', channel: 0, controllerType: 10, value: 64 } },
        ],
        end: 960,
      },
    ],
    chunks: [],
  });
}

describe('Tempo card: clock stability explanation', () => {
  const floor = { precisionFloorMs: 0.01 };
  const jitter = verdict('clock-jitter-live', 0.05, { samples: 1000, ...floor });
  const clockSnap = (judged: boolean): Snapshot => {
    const s = emptySnapshot(10_000);
    s.tempo = { bpm: 120, source: 'clock', confidence: 1, history: [] };
    s.clock = { ...s.clock, port: 'seq', ports: ['seq'], running: true, pulses: 1000, jitterMs: 0.05, jitter, stability: jitter };
    if (judged) {
      const accuracy = verdict('tempo-accuracy-live', 20, { samples: 1000, ...floor });
      Object.assign(s.clock, { tempoPpm: 20, tempoAccuracy: accuracy, stability: accuracy });
    }
    return s;
  };
  const title = (el: HTMLElement) => [...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title')!).find((t) => t.startsWith('Clock stability'));

  test('without the device tempo it says only jitter is judged', () => {
    const t = title(render('tempo', clockSnap(false)));
    expect(t).toMatch(/^Clock stability: clock jitter only; tempo accuracy needs the tempo set on the device\./);
    expect(t).not.toMatch(/worse of/);
  });

  test('with the device tempo it says the worse of the two decides', () => {
    const t = title(render('tempo', clockSnap(true)));
    expect(t).toMatch(/^Clock stability: the worse of clock jitter and tempo accuracy\./);
  });
});

describe('a file with only tempo, controllers and SysEx', () => {
  const events = fileToInputs(fileWithoutNotes(), { clock: true, port: 'file', startMs: 0 });

  test('has MIDI events but no notes', () => {
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((e) => (e.bytes[0] & 0xf0) === 0xb0)).toBe(true);
    expect(hasNotes(events)).toBe(false);
    expect(hasNotes([{ port: 'file', t: 0, bytes: [0x90, 60, 0] }])).toBe(false); // velocity 0 is a note-off
    expect(hasNotes([{ port: 'file', t: 0, bytes: [0x90, 60, 80] }])).toBe(true);
  });

  test('cards say "No notes in this file." instead of "Nothing playing yet."', () => {
    expect(idleText({ events })).toBe(NO_NOTES_IN_FILE);
    expect(idleText(null)).toBe(NOTHING_PLAYING);
    for (const id of ['tempo', 'key', 'chord', 'notes', 'timing', 'repeats']) {
      const text = render(id, emptySnapshot(0, 'all'), idleText({ events })).textContent;
      expect(text, id).toContain(NO_NOTES_IN_FILE);
      expect(text, id).not.toContain(NOTHING_PLAYING);
    }
  });

  test('the notice names the file and says why, as information', () => {
    const n = noNotesNotice('cc-only.mid');
    expect(n.state).toBe('No notes in cc-only.mid.');
    expect(n.text).toMatch(/no notes to analyse \(only tempo, controllers or SysEx/);
    expect(n.kind).toBe('info');
  });
});

describe('a damaged MIDI file', () => {
  test('is analysed as far as it reads, and what was skipped is reported', () => {
    const whole = writeMidiFile({
      format: 0,
      division: { ppq: 480 },
      tracks: [
        {
          events: [
            { tick: 0, ev: { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100 } },
            { tick: 480, ev: { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 0 } },
            { tick: 480, ev: { type: 'noteOn', channel: 0, noteNumber: 64, velocity: 100 } },
            { tick: 960, ev: { type: 'noteOff', channel: 0, noteNumber: 64, velocity: 0 } },
          ],
          end: 960,
        },
      ],
      chunks: [],
    });
    let skipped: string[] = [];
    // Cut off in the middle of the second note.
    const inputs = fileToInputs(whole.subarray(0, whole.length - 8), { clock: false, onSkipped: (s) => (skipped = s) });
    expect(inputs.some((e) => e.bytes[0] === 0x90 && e.bytes[1] === 60)).toBe(true);
    expect(skipped.length).toBeGreaterThan(0);
  });

  test('an SMPTE-timed file is refused before any note about it is reported', () => {
    const smpte = writeMidiFile({ format: 0, division: { fps: 25, ticksPerFrame: 40 }, tracks: [{ events: [], end: 0 }], chunks: [] });
    const onSkipped = vi.fn();
    expect(() => fileToInputs(smpte, { clock: false, onSkipped })).toThrow('SMPTE-timed MIDI files are not supported; save it with ticks per quarter note');
    expect(onSkipped).not.toHaveBeenCalled();
  });

  test('a file without a MIDI header is refused', () => {
    expect(() => fileToInputs(new Uint8Array([1, 2, 3, 4]), { clock: false })).toThrow(/not a MIDI file/);
  });
});

describe('repeats card: drum loop', () => {
  const snap = (loop: number, drums: number | null) => {
    const s = emptySnapshot();
    s.repeats.loopBars = loop;
    s.repeats.drumLoopBars = drums;
    return s;
  };
  const labels = (el: HTMLElement) => [...el.querySelectorAll('.stat .dim')].map((x) => x.textContent);

  test('shows the drums\' own loop when it differs from the whole loop', () => {
    const el = render('repeats', snap(4, 1));
    expect(labels(el)).toContain('drum loop');
    expect(el.textContent).toContain('1 bar');
  });

  test('no second number when the drums loop with everything, or there are no drums', () => {
    expect(labels(render('repeats', snap(4, 4)))).not.toContain('drum loop');
    expect(labels(render('repeats', snap(4, null)))).not.toContain('drum loop');
  });
});
