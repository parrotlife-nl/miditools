/**
 * Types of the profile files (Profiles proposal §4–§6). Field names follow the JSON exactly (MIDI Guide's CSV columns,
 * snake_case elsewhere) so Python and TypeScript read the same files; the schemas in profiles/schemas/ are the contract.
 */

/** One MIDI Guide CC/NRPN row, without its manufacturer and device columns (they sit on the profile). */
export interface MidiGuideControl {
  section?: string;
  parameter_name: string;
  parameter_description?: string;
  cc_msb?: number;
  cc_lsb?: number;
  cc_min_value?: number;
  cc_max_value?: number;
  cc_default_value?: number;
  nrpn_msb?: number;
  nrpn_lsb?: number;
  nrpn_min_value?: number;
  nrpn_max_value?: number;
  nrpn_default_value?: number;
  orientation?: string;
  notes?: string;
  usage?: string;
}

/** One MIDI Guide note row (`.triggers.csv`), without manufacturer and device. */
export interface MidiGuideTrigger {
  section?: string;
  sound_name: string;
  sound_description?: string;
  midi_channel?: number;
  note_number_min_value?: number;
  note_number_max_value?: number;
  note_number_default_value?: number;
  comments?: string;
  velocity_usage?: string;
}

export type VerificationStatus = 'hardware' | 'documentation' | 'community' | 'untested';
export type DeviceType = 'drum_machine' | 'synth' | 'groovebox' | 'sampler' | 'other';
export type StorageItemType = 'sound' | 'program' | 'kit' | 'pattern' | 'song' | 'project' | 'system';
export type NoteRange = [number, number];

export interface DeviceIdentity {
  id: string;
  manufacturer: string;
  model: string;
  sysex_manufacturer_id?: number[];
  sysex_model_id?: number[];
  identity_reply?: string;
  firmware?: string;
}

export interface ExtensionVoice {
  name?: string;
  trigger?: string;
  note?: number;
  controls?: string[];
}

export interface CcType {
  type: 'level' | 'offset' | 'choice' | 'switch';
  centre?: number;
  positions?: Record<string, NoteRange>;
}

export interface ProfileEngine {
  device_type?: DeviceType;
  pitch_mode?: 'fixed' | 'melodic';
  polyphony?: number;
  multitimbral_parts?: number;
  note_range?: NoteRange;
  registers?: Partial<Record<'low' | 'mid' | 'high', NoteRange>>;
  default_register?: 'low' | 'mid' | 'high';
  clock_sync?: boolean;
  accent_velocity?: number;
  velocity_response?: VelocityResponse;
  /** Keyed by MIDI Guide control reference. */
  cc_types?: Record<string, CcType>;
}

export interface ProfileSequencer {
  pattern_steps?: [number, number];
  step_resolutions?: ('4th' | '8th' | '8th_triplet' | '16th' | '16th_triplet' | '32nd')[];
  patterns?: number;
  tracks?: number;
}

/**
 * How data in a SysEx storage recipe is packed into 7-bit bytes. `7bit-msb-first`: each group of up to 7 bytes is
 * preceded by one byte holding their top bits, bit 0 for the first byte (KORG, Sequential). `7bit-msb-first-reversed`:
 * the same with bit 6 for the first byte (Elektron).
 */
export type StoragePacking = 'none' | '7bit-msb-first' | '7bit-msb-first-reversed';

/**
 * `roland`: 128 − (sum mod 128), mod 128. `sum7`: sum mod 128 (Access, Waldorf). `xor7`: all bytes XORed, low 7 bits.
 * `from` is the offset of the first byte covered; the coverage ends right before the `{checksum}` byte.
 */
export interface StorageChecksum {
  type: 'roland' | 'sum7' | 'xor7';
  from: number;
}

/** Where an item's name sits: byte offset in the unpacked data (SysEx) or in the file, length, encoding. */
export interface StorageNameLocation {
  offset: number;
  length: number;
  encoding?: 'ascii';
}

/** Reading and writing one item type over SysEx (templates: see packages/core/README.md, storage recipes). */
export interface SysexStorageRecipe {
  /** Dump request template, e.g. "F0 42 {channel+0x30} 00 01 51 1C {slot:2:lsb} F7". */
  request?: string;
  /** What each dump message looks like, with exactly one {data}; `xx` for any byte. */
  response?: string;
  /** Expected bytes per message: one number for all, or one per message. */
  length?: number | number[];
  /** Messages per item. Default 1. */
  messages?: number;
  /** Default none. */
  packing?: StoragePacking;
  checksum?: StorageChecksum;
  /** Least time between two requests (or two sent messages), ms. */
  pace_ms?: number;
  /** The store (or single-message write) message template; may carry {data} and {checksum}. */
  write?: string;
  name?: StorageNameLocation;
  notes?: string[];
}

/** Where one item type sits on a card or drive (templates: see packages/core/README.md, storage recipes). */
export interface FileStorageRecipe {
  /** Folder from the card or drive root, "/" separated, e.g. "ROLAND/TR-8S/BACKUP". */
  folder: string;
  /** File name pattern, e.g. "PTN{slot+1:2}.PRM"; a pattern without {slot} names one file holding every item. */
  file: string;
  name?: StorageNameLocation;
  notes?: string[];
}

export type StorageRouteType = 'sysex' | 'files' | 'receive_only';

export interface StorageRoute {
  type: StorageRouteType;
  items: StorageItemType[];
  level: 'keep' | 'read';
  /** sysex and receive_only routes, per item type. */
  sysex_storage_recipes?: Partial<Record<StorageItemType, SysexStorageRecipe>>;
  /** files routes, per item type. */
  file_storage_recipes?: Partial<Record<StorageItemType, FileStorageRecipe>>;
  notes?: string[];
}

export interface ProfileStorage {
  routes?: StorageRoute[];
  item_types?: { type: StorageItemType; banks?: string[]; slots?: number; slot_naming?: string }[];
  checklist?: string[];
}

export interface ProfileTiming {
  follow_clock?: string;
  send_notes?: string;
  ports?: string;
  hints?: string[];
}

export interface ProfileSource {
  /** Dotted paths into the profile the source speaks for, such as `engine.polyphony` or `timing`; checked by `sourcePathProblems`. */
  about: string[];
  /** What the paths can't say: page references, which part of a section, explanations. */
  detail?: string;
  source: string;
  status: VerificationStatus;
}

/** A `.mtdevice` file: an extension, or an override of MIDI Guide rows with its upstream pull request. */
export interface DeviceExtension {
  app: 'miditools';
  kind: 'device-extension' | 'device-override';
  schemaVersion: 1;
  created?: string;
  upstream?: string;
  identity: DeviceIdentity;
  voices?: Record<string, ExtensionVoice>;
  engine?: ProfileEngine;
  sequencer?: ProfileSequencer;
  storage?: ProfileStorage;
  timing?: ProfileTiming;
  sources?: ProfileSource[];
  notes?: string[];
  controls?: MidiGuideControl[];
  triggers?: MidiGuideTrigger[];
}

export interface VoiceControl {
  name: string;
  cc?: number;
  nrpn?: [number, number];
}

export interface ResolvedVoice {
  name: string;
  /** The note this voice plays; null for a melodic voice. */
  note: number | null;
  channel?: number;
  controls: VoiceControl[];
}

/**
 * Where a resolved row comes from: `midi_guide` the pinned MIDI Guide CSV, unchanged; `override` an override's row
 * (replacing a row with the same section and name, or adding one); `extension` Miditools' own rows (General MIDI;
 * an extension file carries no rows) or the user's own CSV rows (resolved with `pin: null`).
 */
export type RowOrigin = 'midi_guide' | 'override' | 'extension';

/** A control row of a resolved profile. */
export interface ProfileControl extends MidiGuideControl {
  origin: RowOrigin;
}

/** A trigger row of a resolved profile. */
export interface ProfileTrigger extends MidiGuideTrigger {
  origin: RowOrigin;
}

/** Which layers a resolved profile was built from. */
export interface ProfileLayers {
  /** MIDI Guide rows (controls or triggers CSV) were used. */
  midi_guide: boolean;
  /** Miditools data: an extension file, or a profile written by Miditools (General MIDI). */
  extension: boolean;
  /** Number of overrides applied. */
  overrides: number;
}

export interface ProgramName {
  program: number;
  name: string;
  family?: string;
}

/** The merged view every tool reads, published at /data/profiles/<version>/<id>.json. */
export interface DeviceProfile {
  app: 'miditools';
  kind: 'device-profile';
  schemaVersion: 1;
  id: string;
  manufacturer: string;
  model: string;
  identity: DeviceIdentity;
  controls: ProfileControl[];
  triggers: ProfileTrigger[];
  programs?: ProgramName[];
  voices: Record<string, ResolvedVoice>;
  engine?: ProfileEngine;
  sequencer?: ProfileSequencer;
  storage?: ProfileStorage;
  timing?: ProfileTiming;
  sources: ProfileSource[];
  notes: string[];
  base: { midi_guide: MidiGuidePin | null; overrides: string[] };
  layers: ProfileLayers;
  /** Every work the data comes from, with its licence: CC BY-SA 4.0 requires it to travel with the data. */
  attribution: Attribution[];
}

/** Creator, licence, link and what was changed, as CC BY-SA 4.0 §3(a) asks of shared adapted material. */
export interface Attribution {
  work: string;
  creator: string;
  licence: string;
  licence_url: string;
  source: string;
  changes: string;
  /** The licence text, published next to the data. */
  notice?: string;
}

export interface MidiGuidePin {
  repository: string;
  commit: string;
  /** manufacturer/device, without .csv */
  path: string;
}

/** One entry of /data/profiles/<version>/index.json: enough to browse and pick a device without loading it. */
export interface ProfileIndexEntry {
  id: string;
  manufacturer: string;
  model: string;
  device_type?: DeviceType;
  file: string;
  known: { notes: boolean; controls: boolean; voices: boolean; engine: boolean; sequencer: boolean; storage: boolean; timing: boolean };
  todo: number;
  /** Statuses its facts carry, strongest first; absent when no fact states one. */
  verification?: VerificationStatus[];
}

export interface ProfileIndex {
  app: 'miditools';
  kind: 'device-profile-index';
  schemaVersion: 1;
  version: string;
  profiles: ProfileIndexEntry[];
  attribution: Attribution[];
}

/** profiles/upstream-todo.json, published as /data/profiles/<version>/upstream-todo.json: devices MIDI Guide has no file for yet. */
export interface UpstreamTodo {
  app: 'miditools';
  kind: 'upstream-todo';
  schemaVersion: 1;
  /** Sorted by manufacturer, then model. */
  devices: UpstreamTodoDevice[];
}

export interface UpstreamTodoDevice {
  manufacturer: string;
  model: string;
  /** Where the maker documents the device's MIDI. `pages` are PDF page numbers ("17, 25, 28–29"), absent when the manual has no chart. */
  chart: { manual: string; edition?: string; pages?: string };
}

export type VelocityResponse = 'loudness' | 'accent' | 'program' | 'none';

/** How each `engine.velocity_response` value is shown: a short label and one plain sentence, so every tool words it the same. */
export const VELOCITY_RESPONSE: Record<VelocityResponse, { label: string; description: string }> = {
  loudness: { label: 'Loudness', description: 'Harder playing makes the note louder.' },
  accent: { label: 'Accent', description: 'Notes at or above the accent velocity play accented; softer ones play normally.' },
  program: { label: 'Set by the program', description: 'The sound program decides what velocity changes, so it differs from sound to sound.' },
  none: { label: 'No effect', description: 'Every note plays the same, however hard it is played.' },
};
