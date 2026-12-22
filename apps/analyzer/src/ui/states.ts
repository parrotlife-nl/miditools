/** Designed states that depend only on what was opened, kept apart from the App so they can be tested alone. */
import type { Notice, StateButton, StateCardContent, StateTextLink } from '@miditools/ui';
import type { EngineInput } from '../engine';

export const NOTHING_PLAYING = 'Nothing playing yet.';
export const NO_NOTES_IN_FILE = 'No notes in this file.';

/** True when the stream has at least one note-on with velocity above 0 (a note-on at 0 is a note-off). */
export const hasNotes = (events: readonly EngineInput[]): boolean => events.some((e) => (e.bytes[0] & 0xf0) === 0x90 && (e.bytes[2] ?? 0) > 0);

/** What a card says when nothing is running: an opened file without notes says so instead of "nothing playing". */
export const idleText = (file: { events: readonly EngineInput[] } | null): string => (file && !hasNotes(file.events) ? NO_NOTES_IN_FILE : NOTHING_PLAYING);

/** The notice for a file that holds MIDI (tempo, controllers, SysEx) but no notes. */
export const noNotesNotice = (name: string): Notice => ({
  id: 'no-notes',
  kind: 'info',
  state: `No notes in ${name}.`,
  text: 'It holds MIDI, but no notes to analyse (only tempo, controllers or SysEx, for example).',
});

/** The start card's last line (ui-conventions §3.8): a file opens from anywhere on the page. */
export const DROP_NOTE = 'You can also drop a .mid file anywhere on this page.';

/**
 * The start card (ui-conventions §3.8): what the Analyzer gives, the zero-setup start first, and `link` the third way
 * in, `Use your own device`.
 */
export const startCard = (buttons: readonly StateButton[], link: StateTextLink): StateCardContent => ({
  id: 'start-card',
  heading: 'Play something, see what it is.',
  steps: [
    'Tick your keyboard or sequencer under Inputs in MIDI at the top right.',
    'Press Record (R) and play: tempo, key and chords show as you go.',
  ],
  buttons,
  link,
  note: DROP_NOTE,
});
