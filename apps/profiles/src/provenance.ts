/**
 * Where each part of a resolved profile comes from (Profiles proposal §4, §10): MIDI Guide, an extension, an override,
 * or the built-in General MIDI profile, and the verification status its sources give. A resolved profile keeps its
 * layers' sources as free text (`about`), so a source belongs to every section its text names.
 */
import { EXTENSIONS_ATTRIBUTION, GENERAL_MIDI_ID } from '@miditools/core';
import type { DeviceProfile, ProfileSource, VerificationStatus } from '@miditools/core';

export type ProfileSection = 'identity' | 'voices' | 'controls' | 'triggers' | 'programs' | 'engine' | 'sequencer' | 'storage' | 'timing';
export type FactOrigin = 'general_midi' | 'midi_guide' | 'extension' | 'override' | 'none';

const STATUS_ORDER: VerificationStatus[] = ['hardware', 'documentation', 'community', 'untested'];

/** Words in a source's `about` that put it under a section; engine facts are often named on their own. */
const ABOUT: Record<ProfileSection, RegExp> = {
  identity: /\bidentity\b/i,
  voices: /\bvoices\b/i,
  controls: /\bcontrols\b/i,
  triggers: /\btriggers\b|\bdrum map\b/i,
  programs: /\bprograms\b/i,
  engine: /\bengine\b|\bpolyphony\b|\bmultitimbral\b|\bvelocity_response\b|\bcc_types\b/i,
  sequencer: /\bsequencer\b/i,
  storage: /\bstorage\b/i,
  timing: /\btiming\b/i,
};

/** The profile's sources that speak about `section`. */
export function profileSectionSources(p: DeviceProfile, section: ProfileSection): ProfileSource[] {
  return p.sources.filter((s) => ABOUT[section].test(s.about));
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

const hasExtension = (p: DeviceProfile) => p.attribution.some((a) => a.work === EXTENSIONS_ATTRIBUTION.work);

/** Where one section of the profile comes from and how far it is verified. */
export function sectionProvenance(p: DeviceProfile, section: ProfileSection): SectionProvenance {
  const sources = profileSectionSources(p, section);
  const statuses = new Set(sources.map((s) => s.status));
  const overrides = p.base.overrides;
  let origin: FactOrigin;
  if (!sectionHasData(p, section)) origin = 'none';
  else if (p.id === GENERAL_MIDI_ID) origin = 'general_midi';
  else if (section === 'controls' || section === 'triggers' || section === 'programs') {
    origin = p.base.midi_guide ? 'midi_guide' : 'override';
    if (origin === 'midi_guide' && statuses.size === 0) statuses.add('community');
  } else if (section === 'identity') origin = hasExtension(p) ? 'extension' : 'midi_guide';
  else origin = 'extension';
  return {
    origin,
    overrides: origin === 'midi_guide' || origin === 'extension' ? overrides : [],
    sources,
    statuses: STATUS_ORDER.filter((s) => statuses.has(s)),
  };
}

export const ORIGIN_LABEL: Record<FactOrigin, string> = {
  general_midi: 'General MIDI',
  midi_guide: 'MIDI Guide',
  extension: 'Miditools extension',
  override: 'Override',
  none: 'Nothing yet',
};
