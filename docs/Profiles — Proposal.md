# Profiles — Proposal

Dec 11, 2026 · Build baseline

*The Profiles tool of Miditools: what Miditools knows about each MIDI device, and the home of the shared device data and formats. Built on MIDI Guide, extended only where it has nothing. Used by every Miditools tool. Shared conventions: see* Miditools — Core and conventions.

## 1. Summary

Every Miditools tool needs to know the gear: which note is the kick, what CC 74 does on this synth, how many voices it has, how to request a SysEx dump, how to make it follow clock. 

**Profiles** brings it into one place:

- **The data:** a device profile per device, built from **MIDI Guide** (the open CC, NRPN and note dataset) plus a small **Miditools extension** for what MIDI Guide doesn't cover.
- **The formats:** the extension schema, the music vocabulary file and the future exporters (such as MIDNAM and maybe MIDAS), versioned with the data.
- **The tool:** browse and search devices, see what Miditools knows, test it on the real device, make your own, and contribute back.

Standards first: Profiles adds no new format where an existing one works, and sends corrections to MIDI Guide rather than keeping its own copy of CC data.

## 2. Existing work

| Source | What | Licence | Role here |
| --- | --- | --- | --- |
| **MIDI Guide** (Pencil Research) | CSV per device: CCs and NRPNs with ranges, defaults and orientation; note maps ("triggers"); several hundred devices | CC BY-SA 4.0 | **Base layer.** Covers all of the author's gear (TR-8S, TR-8, TB-3, minilogue xd, Virus TI, Deluge, MBase 11, volca fm) |
| **MIDAS device profiles** | JSON per device: voices with notes and CC groups, CC type and centre, polyphony, pitch mode, registers, clock sync | Author's own | Source for the engine part of the extension; potentially could become a generated export later |
| **General MIDI** | Standard drum map and controller names | Standard | Built-in default profile |
| **MIDNAM** | MIDI Association XML for patch, note and control names, read by some DAWs | Standard | Export later; current status and DAW support to verify |
| **MIDI-CI Property Exchange** | MIDI 2.0 devices describe themselves | Standard | Future input when gear supports it |

MIDI Guide's CSV columns, for reference:

- CCs and NRPNs: `manufacturer, device, section, parameter_name, parameter_description, cc_msb, cc_lsb, cc_min_value, cc_max_value, cc_default_value, nrpn_msb, nrpn_lsb, nrpn_min_value, nrpn_max_value, nrpn_default_value, orientation, notes, usage`
- Notes (`.triggers.csv`): `manufacturer, device, section, sound_name, sound_description, midi_channel, note_number_min_value, note_number_max_value, note_number_default_value, comments, velocity_usage`

## 3. Goals and non-goals

**Goals**

- One device profile per device, used by every Miditools tool.
- Reuse MIDI Guide as it is; extend, don't fork.
- Make "what does Miditools know about my synth" visible and testable in one screen.
- Let users make profiles for their own gear and contribute them: CC data upstream to MIDI Guide, extensions to Miditools.
- Keep the formats small, versioned and validated by JSON Schema, so Python ( and TypeScript read them the same way.

**Non-goals**

- No own CC database next to MIDI Guide.
- No sound editing (that's a later Librarian step) and no backups (Librarian).
- No running engine logic: profiles describe devices, they don't play them.

## 4. What a device profile is

A **device profile** is the resolved view of one device model, built from three layers:

1. **Base: MIDI Guide CSV** (CCs, NRPNs, notes), taken unchanged from a pinned MIDI Guide version.
2. **Extension** (`.mtdevice`, JSON): what MIDI Guide has no columns for.
3. **Overrides** (optional, also `.mtdevice` files): a temporary correction to the base, each with a link to the upstream MIDI Guide pull request; removed when upstream has it.

The profile describes a **model**. Alias, port, channel and a polyphony override belong to the **device assignments** in the user's setup (*Core and conventions* §4.3).

### 4.1 Extension sections

| Section | Contents | Used by |
| --- | --- | --- |
| `identity` | Manufacturer and model (matching MIDI Guide's names), profile id (short, lower case), SysEx manufacturer/model ids, Identity Reply pattern, firmware notes | all |
| `voices` | Voice ids (`kick`, `hihat_closed`, `synth`) mapped to MIDI Guide note rows; which CCs belong to which voice; display names | Analyzer, Practice, Score, Toolbox |
| `engine` | Device type, pitch mode, polyphony, note range, registers, default register, clock sync, accent velocity, velocity response; CC type (level, offset with centre, named choice, on/off) where MIDI Guide's orientation isn't enough | Toolbox (fit to device), Analyzer, Practice (note range) |
| `sequencer` | Pattern length limits, step resolution, pattern count | Toolbox, Librarian |
| `storage` | Routes (SysEx, files, receive only; several per device); item types (sound, program, kit, pattern, song, project, system) with banks, slot count and slot naming; SysEx recipes per item type (request template, response matching, expected length, messages per item, 7-bit packing, checksum, pacing, write/store message); file recipes (folder layout, file name patterns, which file holds which item); name location (offset, encoding); "before you start" checklist; level (Keep or Read) with a parameter map for Read; plugin-twin export format (later) | Librarian |
| `timing` | Setup hints: how to make it follow clock, send its notes out, which port carries what | Timing |
| `sources` | Where each fact comes from (MIDI Guide version, maker document, own capture, Edisyn file) and verification status (hardware, documentation, community/untested) | all |

All sections are optional except `identity`. A device that only needs names has no extension at all: MIDI Guide alone gives a usable profile.

### 4.2 General MIDI

A built-in profile for any device without its own: the General MIDI drum map on channel 10, the standard controller names and the 128 General MIDI program names. It is the default in every tool.

## 5. Formats owned by Profiles

| Format | What | Licence |
| --- | --- | --- |
| Extension schema | JSON Schema for `.mtdevice` | CC0 |
| Resolved profile schema | The merged view every tool reads | CC0 |
| Vocabulary file | Scale and mode names with intervals (MusicXML names; aliases like *minor* = *aeolian*), Roman-numeral and accidental convention, chord-name suffixes, swing presets, drum voice ids with their General MIDI notes | CC0 |
| MIDAS export (later) | A resolved profile written as a MIDAS profile | follows the data |
| MIDNAM export (later) | Names for DAWs that read MIDNAM | follows the data |

Licences per folder (*Core and conventions* §6): MIDI Guide data, extensions and overrides CC BY-SA 4.0; vocabulary, schemas and the General MIDI profile CC0; exporters (code) MIT.

## 6. Data in the repository

```
profiles/
  midi-guide/            pinned copy of MIDI Guide (unchanged CSV), with its LICENSE
  extensions/<Manufacturer>/<Device>.mtdevice
  overrides/<Manufacturer>/<Device>.mtdevice temporary, each with an upstream PR link
  general-midi/          the built-in default profile
  vocabulary/            vocabulary.json
  schemas/               JSON Schemas (extension, resolved, envelope, other Miditools files)
  exporters/             later
packages/core/profiles   the profile API: resolve, search, validate
apps/profiles/           the tool
```

- **Resolving** happens at build time: base + extension + overrides → one resolved JSON per device, published with the site at `/data/profiles/<version>/…` and as a release artifact (the tool itself lives at `/profiles`). Tools load resolved profiles; user-made ones are resolved in the browser.
- **Updating MIDI Guide:** a script pulls a new MIDI Guide version, reports differences against extensions (a voice pointing at a note that moved, a CC that disappeared), and is reviewed like any change.

## 7. The tool

**Screens**

- **Browse:** search by maker or model, filter by type (drum machine, synth, groovebox), what is known (notes, CCs, engine, storage, timing) and verification status.
- **Device:** one page per device: voices and notes, CCs grouped by section and voice, engine facts, storage and timing support, sources. Each fact shows where it comes from.
- **Test on the device:** connect, then click a note to play it or move a CC to hear it change, so a profile can be checked by ear. Send an Identity Request and see the reply.
- **SysEx sandbox:** pick an item type from the profile's `storage` recipes (or type a raw message), send the request, see the raw answer in hex with message boundaries, check it against the recipe's response matcher, expected length and checksum, and see the decoded name and slot. Write messages are disabled unless the user switches on a clearly marked write mode, which first makes a backup through the Librarian. The Librarian uses this sandbox; it doesn't have its own.
- **My devices:** profiles and extensions the user made or changed, stored locally (*Core and conventions* §4.7). Start from MIDI Guide, from General MIDI, from a similar device, or by importing a MIDI Guide CSV.
- **Contribute:** export CC and note data as MIDI Guide CSV (for an upstream pull request or email to MIDI Guide), and the extension as a `.mtdevice` file (for a pull request to Miditools). A checklist says what's missing.

**In the other tools** there is only a device picker and a "open in Profiles" link; editing happens here.

## 8. Consumers

| Consumer | Reads |
| --- | --- |
| Score | voices and notes (drum staves), display names |
| Analyzer | voices, CC names, polyphony, General MIDI fallback |
| Practice | voices (drum lanes), note range (`engine`) |
| Timing | timing hints |
| Librarian | identity, storage, sequencer |
| Toolbox | voices (drum mapping), engine (ranges, polyphony), sequencer limits, CC names |

## 9. Versioning

- The profile data, schemas and vocabulary carry one version, released with the repository (semver tags). Adding devices or optional fields is a minor version; changing a field's meaning is a major version, and all data in the repository is updated in the same change (no backward compatibility).
- Consumers pin a version: Miditools builds against its own repository.

## 10. UI and design

Per *Core and conventions* §7. Facts always show their source and verification status; untested community data is clearly marked; anything that writes to a device (stores or deletes something on it) uses the accent colour; sending a note, a CC or a request does not. Browsing works in Safari (no Web MIDI needed); testing on a device needs Chrome, Edge or Firefox.

## 11. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| MIDI Guide data wrong or incomplete for a device | Wrong names or CCs in every tool | Test-on-device screen; override with upstream PR; report upstream |
| MIDI Guide changes names or layout | Extensions point at the wrong rows | Pinned version; update script with a difference report |
| Share-alike misunderstood | Licence problem | Data in its own folder with its licence and attribution; code stays MIT; exports carry the attribution |
| Extension grows into a second database | Duplication with MIDI Guide | Rule: if MIDI Guide has a column for it, it goes upstream, not in the extension |

## 12. Testing

- Schema validation of every extension, override and resolved profile in CI.
- Round trip: MIDI Guide CSV → resolved profile → MIDI Guide CSV gives identical rows.
- Test-on-device and the SysEx sandbox against simulated ports.
- After the build: each of the author's devices checked by ear in the test screen.

## 13. Open points

- MIDNAM: confirm its current status and which DAWs read it before building the export.
- Name clash: in MIDI 2.0, "Profile" means a standardized device behaviour (MIDI-CI). Keep "Profiles", or rename if the tool goes public.
- Whether to propose any extension fields upstream to MIDI Guide (for example voice ids or polyphony), so the extension shrinks over time.
