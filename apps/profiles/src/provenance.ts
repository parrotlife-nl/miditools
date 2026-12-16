/**
 * Where each part of a resolved profile comes from (Profiles proposal §4, §10): MIDI Guide, an extension, an override,
 * or the built-in General MIDI profile, and the verification status its sources give. A resolved profile keeps its
 * layers' sources, each naming the profile paths it speaks about (`about`); a source belongs to every section its paths start with.
 */
import { EXTENSIONS_ATTRIBUTION, GENERAL_MIDI_ID, profileIdFor } from '@miditools/core';
import type { DeviceProfile, ProfileSource, VerificationStatus } from '@miditools/core';
import { pathName } from './names';

export type ProfileSection = 'identity' | 'voices' | 'controls' | 'triggers' | 'programs' | 'engine' | 'sequencer' | 'storage' | 'timing';
export type FactOrigin = 'general_midi' | 'midi_guide' | 'extension' | 'override' | 'mine' | 'none';

const STATUS_ORDER: VerificationStatus[] = ['hardware', 'documentation', 'community', 'untested'];

/**
 * What a source speaks about, as shown: its paths named as the page names them, then its detail in brackets, so a line
 * that goes on with ` — source` has one dash.
 */
export const sourceAbout = (s: ProfileSource): string => s.about.map(pathName).join('; ') + (s.detail ? ` (${s.detail})` : '');

/**
 * A source's text as shown, and the repository file it names at its end in brackets
 * (`MIDI Guide (profiles/midi-guide/source.json)`), which the page makes the text's link target instead.
 */
export function sourceText(source: string): { text: string; file?: string } {
  const m = /^(.*\S)\s+\((profiles\/[^\s()]+)\)$/.exec(source);
  return m ? { text: m[1], file: m[2] } : { text: source };
}

/**
 * The Miditools repository and branch, from the extensions credit: the one place the app names its repository. The
 * build knows no commit for the profile data, so a repository file links to that branch.
 */
const REPOSITORY = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/tree\/([^/]+)\/profiles$/.exec(EXTENSIONS_ATTRIBUTION.source);

/** A file in the Miditools repository (`profiles/midi-guide/source.json`) on GitHub. */
export function repositoryFileUrl(file: string): string {
  if (!REPOSITORY) throw new Error(`The extensions credit names no GitHub repository folder: ${EXTENSIONS_ATTRIBUTION.source}`);
  return `${REPOSITORY[1]}/blob/${REPOSITORY[2]}/${file.split('/').map(encodeURIComponent).join('/')}`;
}

/** The profile's sources that speak about `section`. */
export function profileSectionSources(p: DeviceProfile, section: ProfileSection): ProfileSource[] {
  return p.sources.filter((s) => s.about.some((path) => path.split('.')[0] === section));
}

/** Whether the profile has anything in `section`. */
export function sectionHasData(p: DeviceProfile, section: ProfileSection): boolean {
  switch (section) {
    case 'identity':
      return true;
    case 'voices':
      return Object.keys(p.voices).length > 0;
    case 'controls':
      return p.controls.length > 0;
    case 'triggers':
      return p.triggers.length > 0;
    case 'programs':
      return (p.programs?.length ?? 0) > 0;
    default:
      return p[section] !== undefined;
  }
}

export interface SectionProvenance {
  origin: FactOrigin;
  /** Upstream pull requests of the overrides that correct this section's layer (MIDI Guide rows or extension). */
  overrides: string[];
  sources: ProfileSource[];
  /** Statuses of the section's sources, strongest first. MIDI Guide rows without a source line count as community. */
  statuses: VerificationStatus[];
}

/**
 * Whether a device-extension layer went into the profile. The extensions attribution is added for an extension or for
 * overrides alone; without an extension the resolver builds the identity from MIDI Guide's names only (id from
 * profileIdFor), so with overrides present an identity that is exactly that came from MIDI Guide.
 */
export function hasExtensionLayer(p: DeviceProfile): boolean {
  if (!p.attribution.some((a) => a.work === EXTENSIONS_ATTRIBUTION.work)) return false;
  if (p.base.overrides.length === 0) return true;
  const { id, manufacturer, model, ...rest } = p.identity;
  return Object.keys(rest).length > 0 || id !== profileIdFor(model) || manufacturer !== p.manufacturer || model !== p.model;
}

/** Sections whose data is MIDI Guide rows: the ones an override corrects. */
const ROW_SECTIONS: ProfileSection[] = ['controls', 'triggers', 'programs'];

/**
 * Where one section of the profile comes from and how far it is verified. A My device (`mine`) is the user's own data
 * whatever it started from: its facts are as checked as its sources say, untested where none speaks; rows that started
 * from a MIDI Guide copy stay community data.
 */
export function sectionProvenance(p: DeviceProfile, section: ProfileSection, mine = false): SectionProvenance {
  const sources = profileSectionSources(p, section);
  const statuses = new Set(sources.map((s) => s.status));
  if (mine) {
    const has = sectionHasData(p, section);
    if (has && p.base.midi_guide && ROW_SECTIONS.includes(section)) statuses.add('community');
    if (has && statuses.size === 0) statuses.add('untested');
    return { origin: has ? 'mine' : 'none', overrides: [], sources, statuses: has ? STATUS_ORDER.filter((s) => statuses.has(s)) : [] };
  }
  let origin: FactOrigin;
  if (!sectionHasData(p, section)) origin = 'none';
  else if (p.id === GENERAL_MIDI_ID) origin = 'general_midi';
  else if (ROW_SECTIONS.includes(section)) origin = p.base.midi_guide ? 'midi_guide' : 'override';
  else if (section === 'identity') origin = hasExtensionLayer(p) ? 'extension' : 'midi_guide';
  else origin = 'extension';
  // MIDI Guide data is community data whatever else is said about it (as the index counts it, scripts/profiles.ts).
  if (origin === 'midi_guide') statuses.add('community');
  // Overrides replace MIDI Guide rows; another section is only said to be corrected when one of its sources says so.
  const corrected = origin === 'midi_guide' || origin === 'override' ? ROW_SECTIONS.includes(section) : origin === 'extension' && sources.some((s) => /\boverride/i.test(`${s.detail ?? ''} ${s.source}`));
  return {
    origin,
    overrides: corrected ? p.base.overrides : [],
    sources,
    // A section with nothing in it has nothing to verify.
    statuses: origin === 'none' ? [] : STATUS_ORDER.filter((s) => statuses.has(s)),
  };
}

export const ORIGIN_LABEL: Record<FactOrigin, string> = {
  general_midi: 'General MIDI',
  midi_guide: 'MIDI Guide',
  extension: 'Miditools extension',
  override: 'Override',
  mine: 'My device',
  none: 'Nothing yet',
};

/** One line of the verification summary: a section, where it comes from, its statuses (strongest first) and its sources. */
export interface SectionSummary {
  section: ProfileSection;
  origin: FactOrigin;
  statuses: VerificationStatus[];
  sources: ProfileSource[];
}

export interface VerificationSummary {
  /** `overallStatus` of the profile's statuses; null when no source checks anything. */
  overall: CheckedStatus | null;
  sections: SectionSummary[];
}

/** A status that says someone checked the fact somewhere: everything but untested. */
export type CheckedStatus = Exclude<VerificationStatus, 'untested'>;

/**
 * The device's overall status: the least checked of its statuses, leaving out untested (an untested fact is marked
 * where it stands and does not pull the whole device down). Fed by the page from the profile and by the list from the
 * index's `verification`, so both say the same; null when nothing is checked at all.
 */
export function overallStatus(statuses: readonly VerificationStatus[]): CheckedStatus | null {
  const checked = statuses.filter((s): s is CheckedStatus => s !== 'untested');
  return checked.length ? (STATUS_ORDER[Math.max(...checked.map((s) => STATUS_ORDER.indexOf(s)))] as CheckedStatus) : null;
}

/** Statuses a profile's facts carry, strongest first, counted as the index counts them: MIDI Guide rows are community data. */
export function profileStatuses(p: DeviceProfile): VerificationStatus[] {
  const has = new Set(p.sources.map((s) => s.status));
  if (p.base.midi_guide) has.add('community');
  return STATUS_ORDER.filter((s) => has.has(s));
}

/** The device page's verification summary: the overall status, then one line per section of `sections`, in that order. */
export function verificationSummary(p: DeviceProfile, sections: readonly ProfileSection[], mine = false): VerificationSummary {
  const lines = sections.map((section): SectionSummary => {
    const pv = sectionProvenance(p, section, mine);
    return { section, origin: pv.origin, statuses: pv.statuses, sources: pv.sources };
  });
  return { overall: overallStatus(profileStatuses(p)), sections: lines };
}
