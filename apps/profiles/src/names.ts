/**
 * The words the device page uses for its sections and fields. The page's headings and labels and the names of
 * `sources[].about` paths both come from here, so a source names a part of the profile exactly as the page shows it.
 */
import type { ProfileSection } from './provenance';

export const SECTION_TITLE: Record<ProfileSection, string> = {
  identity: 'Identity',
  voices: 'Voices',
  controls: 'CCs and NRPNs',
  triggers: 'Note map',
  programs: 'Programs',
  engine: 'Engine',
  sequencer: 'Sequencer',
  storage: 'Storage',
  timing: 'Timing',
};

/** The heading of the profile's notes, a section of the page that is not a data section. */
export const NOTES_TITLE = 'Notes';

export const IDENTITY_LABEL = {
  manufacturer: 'Maker',
  model: 'Model',
  sysex_manufacturer_id: 'SysEx maker id',
  sysex_model_id: 'SysEx model id',
  identity_reply: 'Identity Reply',
  firmware: 'Firmware',
} as const;

export const ENGINE_LABEL = {
  device_type: 'Type',
  pitch_mode: 'Pitch',
  polyphony: 'Polyphony',
  multitimbral_parts: 'Multitimbral parts',
  note_range: 'Note range',
  clock_sync: 'Clock sync',
  accent_velocity: 'Accent velocity',
  velocity_response: 'Velocity',
  cc_types: 'CC types',
} as const;

export const SEQUENCER_LABEL = { pattern_steps: 'Pattern length', step_resolutions: 'Step resolutions', patterns: 'Patterns', tracks: 'Tracks' } as const;

export const TIMING_LABEL = { follow_clock: 'Follow clock', send_notes: 'Send notes', ports: 'Ports' } as const;

export const STORAGE_LABEL = { item_types: 'Item types', checklist: 'Before you start' } as const;

/** A storage route's heading starts with this word and its number: `Route 1: SysEx`. */
export const ROUTE_HEADING = 'Route';
export const ROUTE_LABEL_FIELD = { items: 'Items', level: 'Level' } as const;
/** A recipe's heading: `Storage recipe: sound`. */
export const RECIPE_HEADING = 'Storage recipe';

/**
 * A label as it reads after `Section: `: its first letter lower case, unless the label starts with an abbreviation
 * (`SysEx maker id`, `CC types`) or is a name with capitals of its own (`Identity Reply`).
 */
export function inSentence(label: string): string {
  const [first, ...rest] = label.split(' ');
  if (/[A-Z]/.test(first.slice(1)) || rest.some((w) => /^[A-Z]/.test(w))) return label;
  return label[0].toLowerCase() + label.slice(1);
}

/** A named place in the profile: its words, the named places under it, and for a map the place each key names. */
interface Place {
  word: string;
  fields?: Record<string, Place>;
  /** A map (CC types, recipes by item type): every key is shown as it is written. */
  keys?: boolean;
}

const fieldsOf = (labels: Record<string, string>, extra: Record<string, Place> = {}): Record<string, Place> => ({
  ...Object.fromEntries(Object.entries(labels).map(([k, w]) => [k, { word: inSentence(w) }])),
  ...extra,
});

const RECIPES: Place = { word: `${inSentence(RECIPE_HEADING)}s`, keys: true };

const PLACES: Record<string, Place> = {
  ...Object.fromEntries(Object.entries(SECTION_TITLE).map(([k, w]) => [k, { word: w }])),
  notes: { word: NOTES_TITLE },
};
PLACES.identity.fields = fieldsOf(IDENTITY_LABEL);
PLACES.engine.fields = fieldsOf(ENGINE_LABEL, { cc_types: { word: ENGINE_LABEL.cc_types, keys: true } });
PLACES.sequencer.fields = fieldsOf(SEQUENCER_LABEL);
PLACES.timing.fields = fieldsOf(TIMING_LABEL);
PLACES.storage.fields = fieldsOf(STORAGE_LABEL, {
  routes: { word: `${inSentence(ROUTE_HEADING)}s`, fields: fieldsOf(ROUTE_LABEL_FIELD, { sysex_storage_recipes: RECIPES, file_storage_recipes: RECIPES }) },
});

/**
 * A `sources[].about` path as the page names it: a section by its heading (`Voices`), a place below it as
 * `Section: field` in the page's words (`Engine: polyphony`, `Engine: CC types, VCO 1 wave`). Segments the page has no
 * word for are shown as they are written after the named part; a path outside every section stays as it is.
 */
export function pathName(path: string): string {
  const [head, ...rest] = path.split('.');
  const section = PLACES[head];
  if (!section) return path;
  const words: string[] = [];
  let at: Place | undefined = section;
  for (const seg of rest) {
    const next: Place | undefined = at?.fields?.[seg] ?? (at?.keys ? { word: seg } : undefined);
    words.push(next ? next.word : seg);
    at = next;
  }
  return words.length ? `${section.word}: ${words.join(', ')}` : section.word;
}
