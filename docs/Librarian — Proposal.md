# Librarian — Proposal

Dec 11, 2026 · Build baseline

*A browser tool that backs up, browses and restores the sounds, kits and patterns stored in your hardware, over SysEx or through the device's own backup files. The Librarian tool of Miditools. Shared conventions: see* Miditools — Core and conventions.

## 1. Summary

Musicians spend hours on sounds and patterns that live only inside a box. When the box breaks, resets or gets sold, that work is gone. Every maker solves this differently: some publish their SysEx, some write backup files to an SD card or a USB drive, some only allow their own app, and some offer nothing.

The Librarian puts all of this behind one screen: **connect, back up everything, browse, restore**. It handles three ways in, *SysEx over MIDI*, *backup files on an SD card or USB drive*, and *receive-only* devices that accept sounds but can't send them. It knows each device from its **device profile** (*Profiles — Proposal*). It always keeps the raw bytes, so a backup is complete even when The Librarian can't yet read what's inside.

It supports devices at two levels. **Keep** means back up and restore the raw data, with slot numbers and names where possible. **Read** means the data is decoded too, so users can see parameters and compare two versions. For file-based devices, Keep needs no knowledge of the format at all, so any groovebox that backs up to a card can be supported from day one.

**Positioning.** SysEx librarians for synths already exist and are maintained (§2). The Librarian's reason to exist is the combination they don't offer: **grooveboxes, drum machines and file-based backups next to SysEx, in the browser, with backups kept locally**, as part of Miditools. Documented synths are included because they are cheap to add, not because they are the main differentiator.

## 2. Existing tools

| Tool | What | Platform | Licence / price | Overlap and gap |
| --- | --- | --- | --- | --- |
| **KnobKraft Orm** | SysEx librarian, ~100 synths, actively maintained | Desktop (Win, Mac, Linux) | AGPL-3.0, free; MidiKraft library also offered under a commercial MIT licence on request | Covers many documented synths (minilogue xd, DeepMind, Sequential, Novation, Roland JV/D-50/JD-Xi, DX7, older Viruses, Analog Rytm/Digitone in beta/alpha). No file-based grooveboxes; no Virus TI, TB-3, TR-8S, Deluge, MBase, volca fm |
| **Edisyn** | Patch editor and librarian, ~43 entries (some families) | Desktop (Java) | Apache-2.0, free | Editor-first; DX7 and 4-op FM, volca series, Blofeld, microKORG, Matrix 1000, Prophet Rev2 and more. No grooveboxes. **MIT-compatible: code can be ported with attribution** |
| **Patch Base** | Editors and librarians, many vintage and modern synths | iPad, Mac | Per editor or ~$60/year | Includes Virus TI, volca fm, microKORG, minilogue, Circuit, DeepMind, many Rolands and Yamahas. Synths only |
| **MIDI Quest** | Universal editor/librarian | Desktop | Commercial | Broad, mostly older synths |
| **Elektroid** | Sample and preset manager | Desktop (Linux, Mac) | GPL-3.0, free | Elektron family, MicroFreak, some Korg and Novation |
| **knob.monster** | Browser SysEx librarian with cloud backup | Browser (Chromium) | Commercial | Vintage synths (DX7, Juno-106, M1, CZ, D-50, …); cloud storage |
| **Synth Explorer, D-50 web librarian** | Single-family browser editors/librarians | Browser | Free tier / free | Sequential/Oberheim; Roland D-50 |
| **Maker apps** | Elektron Transfer, Behringer SynthTribe, Arturia MIDI Control Center, TE EP sample tool | Desktop / browser | Free, closed | One brand each |

**Conclusion.** For SysEx-only synths, KnobKraft (desktop) and Patch Base (Apple) are good answers today. No tool covers the file route (TR-8S, TR-8, TB-3, Deluge, SP-404MKII, MPC, Octatrack, M8, hardware sequencers) together with SysEx, in the browser, local-first. That combination is the product.

## 3. Goals and non-goals

**Goals**

- One-click full backup of everything a device can export, and restore all of it or a single slot.
- Never lose data: raw bytes always kept; an automatic backup before every restore.
- Browse a backup without the device connected: names, types, slots, and parameters where decoded.
- Compare two backups, or a backup against the device: what changed, which slots differ.
- Many brands, not one: new devices are added as device profiles, and users can contribute their own (through Profiles).
- Run entirely in the browser: no backend, no account, no cloud copy.

**Non-goals**

- No full sound editor per device. Read shows parameters but doesn't edit them in the first release (§17).
- No sample management (uploading or trimming WAV files). Samples inside a backup are kept, not edited.
- No firmware updates.
- No devices that can only be reached through the maker's app, unless their format becomes documented or available under compatible terms (wave 3).

## 4. Users and setting

Musicians with a handful of synths and drum machines who want a safety net before a firmware update, a factory reset, a sale or a gig. Also users who want to move patterns between two units, share a bank with a friend, or load sound packs they downloaded. Typical use: a few minutes per device, a few times a year, plus quick restores of single slots.

## 5. Uses from core

- **`core`:** MIDI with the SysEx transport (request/response with timeouts, message reassembly, pacing, progress; part of `core`'s MIDI layer so the desktop app can swap it), simulated SysEx device, files (folder access, ZIP), storage and the shared shelf.
- **`ui`:** device picker, designed states, progress and verify views.
- **Profiles:** the `identity`, `storage` and `sequencer` sections of each device profile (§8); writing and testing those happens in the Profiles tool.
- **Own (`apps/librarian`):** the device screen, backup library, compare, restore, safety logic, and the Read decoders (code, MIT) that turn raw data into parameters and patterns into MIDI.

## 6. How devices store and give up their data

| Route | How it works | Browser support | Examples |
| --- | --- | --- | --- |
| **SysEx, documented** | The Librarian sends a dump request and the device answers with its data; restore sends it back. Format published by the maker. | Web MIDI with SysEx permission (Chrome, Edge, Firefox) | Korg minilogue xd, Roland TB-3 sounds, Access Virus TI, Jomox MBase 11 |
| **SysEx, reverse-engineered** | Same as above, but the format comes from community work rather than the maker. | Same | Elektron Digitakt, Digitone, Syntakt and Analog Rytm; Arturia MicroFreak; Behringer TD-3; Teenage Engineering EP-133 |
| **Backup files** | The device writes backup files to an SD card, or shows up as a USB drive in a backup mode. The Librarian reads and writes those files. | Folder access in Chrome and Edge; drag-and-drop and ZIP download elsewhere | Synthstrom Deluge, Roland TR-8S, TR-8 and TB-3 patterns, Akai MPC |
| **Receive only** | The device accepts sounds but can't send them (no MIDI out). The Librarian keeps the library on the computer and sends from there. | Web MIDI with SysEx | Korg volca fm (DX7 voices) |
| **Not reachable** | Nothing stored, or only through the maker's app with an undocumented format. | — | Moog DFAM, Make Noise 0-coast, Behringer Neutron settings, Ableton Push 2 |

## 7. Research: device waves

### 7.1 Selection rule

Sources: **the author's own gear**, **Reverb's 2025 best-seller lists** (synths, plus drum machines, samplers and controllers), and **widely used devices** beyond those lists. Each device is placed by how its data can be obtained:

- **Wave 1:** the format is documented by the maker, available from an MIT-compatible source (Edisyn under Apache-2.0, MIT-licensed community code), or not needed (Keep for file-based devices: copying the card or drive folder needs no format knowledge).
- **Wave 2:** the format is known only from reverse-engineering, mostly in GPL/AGPL code, or Read needs a format that still has to be studied. Licence rules for wave 2: §14.
- **Wave 3:** only reachable through the maker's app. Enters when that changes.

Anything marked *verify* is confirmed against hardware or the published MIDI implementation before its profile ships. Wave 1 is large, so it is built in two steps: **1a** own gear (checked in the shared spike, *Core and conventions* §10) and **1b** the rest, added profile by profile.

### 7.2 Wave 1: documented, MIT-compatible, or file-based Keep

**1a. Own gear**

| Device | Route | What | Level | Notes |
| --- | --- | --- | --- | --- |
| Synthstrom Deluge | Backup files (SD) | Songs, synth and kit presets (XML), sample references | Read | Presets are XML files on the card; the firmware is open source, so the format is visible |
| Roland TR-8S | Backup files (SD) | Full backup: patterns, kits, system | Keep (Read in wave 2) | Device writes a backup file to `ROLAND/TR-8S/BACKUP`; exported single patterns and kits *verify* |
| Roland TR-8 | Backup files (USB drive mode) | 16 kits, 16 patterns as `.PRM` files | Keep | Boot holding STEP 2; files in a BACKUP folder, restore by copying into RESTORE |
| Roland TB-3 | USB drive mode + SysEx | Patterns (files); sounds (SysEx) | Keep; Read for sounds | Pattern backup since v1.10; Roland publishes a SysEx implementation (RQ1/DT1) |
| Korg minilogue xd | SysEx, documented | Programs, including sequence data | Read | Korg publishes the MIDI implementation; current-program and program dumps |
| Access Virus TI | SysEx | Single and multi programs, RAM banks | Keep → Read | Dump format known from long-standing librarian support; decoding *verify* |
| Jomox MBase 11 | SysEx | Presets (single and all) | Keep | Manual has a SysEx dump section; Jomox ships its own dump tool |
| Korg volca fm | Receive only | DX7 single voices and 32-voice banks | Read | Takes standard DX7 `.syx`; no MIDI out, so the library lives on the computer |

**1b. Documented SysEx synths** (best-sellers and widely used)

| Group | Devices | Source | Notes |
| --- | --- | --- | --- |
| Yamaha | DX7 voice format (also TX7, reface DX); reface CP (Synth 14) | Yamaha documentation; Edisyn (Apache-2.0) for DX7/4-op | DX7 banks come free with volca fm; reface MIDI reference *verify* |
| Korg | microKORG (Synth 11; microKORG Crystal Synth 5 *verify*), minilogue (Synth 18), prologue, monologue, M1 | Korg MIDI implementations; Edisyn for microKORG | Same documented style as the minilogue xd |
| Roland | JD-Xi, Boutique series; Juno-106, Alpha Juno, D-50, JV-1080 | Roland MIDI implementations (RQ1/DT1 address scheme for the newer ones) | Vintage ones need a 5-pin MIDI interface; large `.syx` libraries online |
| Sequential / Oberheim | Prophet-6, OB-6, Rev2, Take 5 | Manuals include the SysEx implementation; official guide to backing up over MIDI; Edisyn for Rev2 | *verify* per model |
| Behringer | DeepMind 12 | Behringer's documented SysEx (packed bulk dumps) | Most other Behringer clones only via SynthTribe (wave 3) |
| Waldorf | Blofeld | Waldorf SysEx documentation; Edisyn | Long-standing librarian staple |
| Novation | Circuit (Tracks / Rhythm *verify*) | Official Circuit Programmer's Reference Guide | Peak/Summit and Bass Station II are wave 2 |

**1c. File-based devices at Keep level** (Read where the format is already readable)

| Device | Best-seller rank | Medium | Level |
| --- | --- | --- | --- |
| Roland SP-404MKII | DM 2 | SD | Keep |
| Akai MPC One / One+ / Live II | DM 8, 17, 19 | SD / USB / internal drive | Keep; Read for pre-3.9 XML programs and projects |
| Elektron Octatrack MKII | (widely used) | CF card | Keep |
| Dirtywave M8, Polyend Tracker+ | Synth 8, 19 | SD | Keep |
| Squarp Pyramid and Hapax, Sequentix Cirklon | (widely used) | SD | Keep; Read where sequences are stored as MIDI files *verify* |
| Roland MC-101 / MC-707 | (widely used) | SD | Keep |

For these devices a device profile is mostly a folder layout: which folders hold which items, so a backup can show "projects", "patterns" and "samples" instead of raw files, and compare can say which project changed.

### 7.3 Wave 2: reverse-engineered or still to study

| Device | Best-seller rank | Route | Notes |
| --- | --- | --- | --- |
| Elektron Digitakt / II, Digitone / II, Syntakt, Analog Rytm MKII | DM 3, 6, 14; Synth 2, 9, 13 | SysEx, reverse-engineered | No official documentation; community work (libanalogrytm, Elektroid GPL-3.0, elk-herd, KnobKraft AGPL-3.0) |
| Arturia MicroFreak | Synth 1 | SysEx, reverse-engineered | Arturia has declined to share the dump request; Elektroid (GPL) has reverse-engineered presets |
| Behringer TD-3 | Synth 15 | SysEx, reverse-engineered | Pattern dumps work via SynthTribe and third-party web tools; licence of community code *verify* |
| Teenage Engineering EP-133 K.O. II | DM 5 | SysEx, reverse-engineered | TE's own web tool backs up projects over Web MIDI; protocol reverse-engineered by the community |
| Novation Peak / Summit, Bass Station II | (widely used) | SysEx | Peak/Summit in Elektroid and KnobKraft; Bass Station II reverse-engineered; official documentation *verify* (would move them to wave 1) |
| Moog Sub 37 / Subsequent 37 | (widely used) | SysEx | Preset dumps work with generic librarians; format documentation *verify* |
| Teenage Engineering OP-1 / OP-1 Field | DM 4, 10 | Disk / USB mode | Access method per model *verify* |
| **Read for file formats still to study** | | Files | TR-8S backup file, SP-404MKII projects, MPC 3.9 (gzip JSON), Octatrack, M8, Tracker+ |

### 7.4 Wave 3: maker's app only

Arturia MiniFreak (Synth 3), KeyStep Pro (DM 13), BeatStep Pro (DM 11), Minibrute 2S sequences (own gear), Behringer clones other than the DeepMind (SynthTribe). These enter when a format is documented, reverse-engineered under compatible terms, or obtained through a licence (§14).

### 7.5 Out of scope (nothing to back up, or no route)

- **Own gear:** Volca Bass, Volca Kick, Neutron, DFAM, 0-coast (no transferable memory); controllers Arturia KeyLab, Korg SQ-1, AKAI LPD8 (configuration only, through maker editors). NLDR: *to check*.
- **Best-sellers:** Ableton Push 2 and Move, Native Instruments Maschine, Akai MPK Mini (controllers, settings live in software); Make Noise Maths and Morphagene, Moog Model D, Grandmother, Korg ARP 2600M, Roland S-1 (no or few stored sounds; S-1 and Alesis SR-16 *verify*).
- **Software instruments and DAWs as targets.** Plugin presets are already files managed by the DAW, and a browser tool can't host or reach plugins. See §17 for the two links that are in scope: plugin-twin export and DAW recall.

### 7.6 What the research changes

- **Files matter as much as SysEx.** Roland's AIRA line, the Deluge, MPC and most modern grooveboxes back up to a card or a USB drive, not over MIDI. The Librarian needs a solid file route from day one, and that route is also the main gap in existing tools.
- **Popularity and openness don't line up.** The most popular devices (Elektron, Arturia) are the least documented. Wave 1 favours devices that can be supported properly and cleanly; wave 2 takes on the popular ones with community formats.
- **Keep for files is nearly free.** Copying a card folder needs no format knowledge, so every file-based groovebox gets Keep in wave 1; Read follows per format.

## 8. Device profiles: what the Librarian needs

The Librarian reads the `identity`, `storage` and `sequencer` sections of a device profile (*Profiles — Proposal* §4.1). It needs:

- **Identity:** manufacturer, model, SysEx manufacturer and model IDs, Identity Reply pattern for auto-detection, firmware notes.
- **Route(s):** SysEx, files, receive only; a device can have several (TB-3: files for patterns, SysEx for sounds).
- **Item types:** sound, program, kit, pattern, song, project, system; with banks, slot count and slot naming (A01–H16, 001–128).
- **SysEx recipe per item type:** request message template, response matching, expected length, how many messages make up one item, pacing (delay between messages), 7-bit packing scheme, checksum, write/store message.
- **File recipe:** folder layout on the card or drive, file name patterns, which file holds which item.
- **Names:** where the name sits in the data (offset and encoding) so Keep-level devices still show names.
- **Before you start:** steps the user must take on the device (boot holding STEP 2, memory protect off, SysEx receive enabled), shown as a checklist with pictures.
- **Level:** Keep or Read; for Read, a parameter map (name, offset, range, display).
- **Sources and status** (the profile's `sources` section): where the format knowledge comes from and whether it is verified against hardware, documentation, or community-contributed (untested).

Users write and test these sections in the Profiles tool, including its SysEx sandbox (*Profiles — Proposal* §7), and contribute them from there.

## 9. Screens and workflow

- **Devices** (start): connected MIDI devices auto-detected via Identity Request where supported, plus "Add a device by hand" and "Open an SD card or drive folder". Each device card shows route, level and last backup date.
- **Device screen:** banks and slots as a grid with names; buttons **Back up everything**, **Back up selected**, **Restore…**; progress per item with a clear stop button; the "before you start" checklist first.
- **Library:** all backups per device, newest first, with a note field and tags ("before firmware 3.0", "gig set"). Opens without the device connected.
- **Item view:** name, slot, size, raw hex view; for Read devices, the parameters grouped like the device's panel.
- **Pattern as MIDI** (Read level, for patterns): export a pattern as a standard MIDI file, or put it on the shared shelf with its device and slot, so the Toolbox, Score and the Analyzer can open it.
- **Compare:** two backups side by side, or a backup against the device: slots changed, added, empty; for Read devices, which parameters differ.
- **Restore:** pick items and target slots (drag a sound to another slot), see what will be overwritten, confirm. An automatic backup of the target slots runs first.

## 10. Backup file format

A backup is a ZIP (`.mtlib`, *Core and conventions* §5.2) with:

- `manifest.json`: device, profile version, firmware if known, date, note, tags, and per item its type, slot, name, size and SHA-256 hash.
- `raw/`: the untouched bytes, `.syx` per item for SysEx, or the original files for card and drive backups.
- `decoded/` (Read devices only): one JSON per item with parameters; always derivable from `raw/`, never the source of truth.

Single items can also be exported as plain `.syx` or the device's own file format, so they work in other tools.

## 11. Safety

Restoring overwrites memory in someone's instrument, so this tool must be the most careful in Miditools.

- **Backup before restore**, always, automatically, of everything the restore will touch.
- **Verify after write** where the device allows reading back: request the slot again and compare hashes.
- **Dry run:** the restore screen lists every slot that will change before anything is sent.
- **Pacing and retries:** conservative delays by default (from the profile), one retry, then a clear stop with what was and wasn't written.
- **Unknown firmware:** a warning when the device reports a firmware the profile hasn't been checked against; restore still allowed after confirmation.
- **Community profiles** are marked untested and restore asks for an extra confirmation.

## 12. UI and design principles

Per *Core and conventions* §7 (dark studio variant), plus: musician language ("sounds", "patterns", "slots", not "items" or "payloads"); the accent (`--accent`) for anything that writes to a device; Librarian states for every failure: no SysEx permission, device not answering, wrong boot mode, card not formatted by the device, dump stopped halfway.

## 13. Technology

Per *Core and conventions* §3–§8. Librarian specifics: Web MIDI with `sysex: true` (the connect screen explains the permission prompt first); File System Access for card and drive folders in Chrome and Edge, with drag-and-drop and ZIP download as fallback; backups in `core`'s storage with export and import of `.mtlib` files and an export reminder.

## 14. Licence

Per *Core and conventions* §6:

- **Code is MIT**, including the Read decoders.
- **Device data** (storage recipes, parameter maps) lives in `profiles/` under CC BY-SA 4.0 with the rest of the profile data.
- **Allowed sources:** maker documentation, own captures, Apache-2.0 code from Edisyn (ported with attribution and its licence notice in `THIRD_PARTY_NOTICES.md`), and MIT/BSD-licensed community code.
- **GPL/AGPL code (Elektroid, KnobKraft) is not copied**, and the repository is not relicensed. Facts about a format (offsets, message layouts, checksums) are not protected by copyright, but copying structure, tables or comments would be; each profile records its sources. *Not legal advice.*
- **Wave 2** therefore works from own captures and community facts, or asks KnobKraft's author for MIT terms (he offers MidiKraft under a commercial MIT licence on request).

## 15. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Large SysEx dumps dropped or truncated in the browser | Incomplete backup | Spike: full dumps from Virus TI and minilogue xd in Chrome, Edge and Firefox; length and checksum check per item; retry per item |
| Wrong data written to a device | Lost sounds | Backup before restore, dry run, verify after write, conservative pacing (§11) |
| Undocumented formats change with firmware | Broken Read decoding | Keep raw bytes always; profiles carry tested firmware versions; Read falls back to Keep |
| Users confuse boot modes and card formats | "It doesn't work" | Per-device checklists with pictures; detect the expected folder layout and explain what's missing |
| GPL code influence | Licence problem | No code copied from GPL/AGPL projects (§14); sources recorded per profile |
| Overlap with KnobKraft and Patch Base for synths | Effort spent where good tools exist | Lead with grooveboxes and the file route; synths only where documented and cheap |
| Wave 1 too large | Never finishes | Split into 1a (own gear) and 1b/1c (profiles added one by one after the app works) |
| Browser storage cleared | Backups gone | Export reminder after each backup; one-click "export all" |
| Scope creep into editing | Never finishes | Read is view-only in this release; editing is a later, separate step |

**Additions to the shared spike** (*Core and conventions* §10): Full SysEx dump and restore of one slot on the minilogue xd and the Virus TI in Chrome, Edge and Firefox; read and write the TR-8S backup folder and a Deluge card through the File System Access API; open the TR-8 and TB-3 in USB backup mode and read their backup files (`.PRM` on the TR-8); confirm the TB-3 sound SysEx against Roland's document; MBase 11 preset dump.

## 16. Testing and acceptance

- **Fixtures:** small synthetic dumps and backup folders built in each device's documented format, with the same traits as real ones (expected names, slots and hashes in `<case>.expected.json`). Dumps and folders captured from The Boss's devices stay in `private/` and are used locally only. Decoders are tested round trip: raw → decoded → raw must give identical bytes.
- **Simulated SysEx device** (*Core and conventions* §4.1) that answers dump requests from a fixture, so the SysEx path is tested without hardware, including dropped messages and slow responses.
- **Real-gear test after the build**, device by device: full backup, restore one slot to another slot, verify, compare, restore everything, power cycle, check.
- **Usability test:** two or three musicians back up a device, change a sound, compare, and restore the old one, without help. Target: under five minutes per device.

**User goals.** Each is an end-to-end test on a full-size device, built synthetically in the device's documented format:

1. "Back up everything on my minilogue xd over SysEx, change one program, see which slot changed, and restore only that one." All 500 programs through the simulated device, with a dropped message and a slow reply on the way; the safety backup of the target slot runs first, and the slot is read back and its hash checked after the write.
2. "Back up my TR-8S card folder, and after a month see what changed." A folder the size of a full card backup in the device's folder layout, backed up at Keep level; a second copy with some files changed, added and removed is compared against it, file by file and by hash.
3. "Load a downloaded 32-voice DX7 bank into my volca fm." A receive-only device: the bank is checked against the DX7 format before sending, sent with the profile's pacing, and the simulated device confirms it received the exact bytes. Nothing is read back, and the screen says so.
4. "Open last year's backup without the device connected, find a program by name, and put its sequence on the shared shelf as MIDI." A full minilogue xd backup opened from its `.mtlib` file; the search finds the program; the exported sequence is a standard MIDI file with the notes, steps and tempo of the program's sequence, and Score opens it from the shelf.

**Guessing features:** none. Backups, compare and restore are exact (hashes and bytes); decoders follow the documented formats.

**Test devices** (for Core to provide as simulated ports, or already in `core`):

- A **simulated SysEx device** that answers dump requests from a fixture, accepts writes into its memory and answers a read-back from it; with dropped messages, slow replies, and a wrong checksum on request.
- A **receive-only device** that records every message it receives, so a test can compare the bytes.
- A **simulated card folder**: a folder handle over files built by the test, for the file route.

**Real-device sources:** the published MIDI implementations (Korg minilogue xd, Roland TB-3), Roland's published TR-8S and TR-8 backup instructions, and the documented DX7 voice format (§ Sources). Manuals The Boss has put in `private/manuals/` are used locally only.

## 17. Later

- **Desktop app** (*Core and conventions* §12): no browser limits on SysEx size and timing, direct card and drive access on every system.
- **MIDI as pattern:** import a MIDI file into a device's pattern format and restore it, per device, the reverse of Read's pattern export.
- **Editing** for Read devices (start with DX7 voices and minilogue xd programs).
- **Waves 2 and 3** (§7.3, §7.4), starting with the Elektron family, the TD-3 and Read for the TR-8S and SP-404MKII.
- **Plugin twins (export):** open a backup in the software version of the same instrument, so hardware sounds work in a DAW project without the box. DX7 banks in Dexed; Virus TI singles in the open-source Virus emulators that read the same SysEx. Cheap: one export format per device, defined in the device profile.
- **Total recall in the DAW (desktop only):** a VST/CLAP plugin built on the Tauri app that stores each hardware synth's patch inside the DAW project and sends it back when the project opens. Known commercial alternatives: Patch Base, Sound Quest. Only after the desktop app exists.
- **Moving between devices:** e.g. TB-3 patterns to TD-3, DX7 banks between volca fm and reface DX.

## 18. Open points

- NLDR: which device is this, and does it store anything?
- TR-8S: can single patterns and kits be read from the backup file, or only the full backup?
- Order within wave 1b/1c, and of wave 2.
- Whether to email KnobKraft's author early about MIT terms for wave 2.
- Whether Read for the Virus TI is worth the effort, given its parameter count.
- Which plugin twins to support first, beyond Dexed and the Virus emulators.

## Sources

- Reverb best-sellers 2025: musicradar.com (Reverb's annual lists)
- Roland TR-8S backup: support.roland.com/hc/en-us/articles/360050277752
- Roland TR-8 backup: support.roland.com/hc/en-us/articles/115001300863
- Roland TB-3 v1.10 update (backup/restore) and TB-3 MIDI implementation: cdn.roland.com/assets/media/pdf/TB-3_MI_1.pdf
- Korg minilogue xd MIDI implementation: korg.com support downloads
- Jomox MBase 11 manual (SysEx dump): analoguehaven.com/jomox/mbase-11/manual.pdf
- Deluge presets as XML on SD: seangoodvibes.github.io/DelugeDocs
- Elektron SysEx: elektronauts.com threads; github.com/bsp2/libanalogrytm; github.com/dagargo/elektroid (GPL-3.0)
- MicroFreak: forum.arturia.com (Elektroid support), lists.linuxaudio.org
- EP-133 backup in EP sample tool: support.teenage.engineering
- TD-3 patterns: echolevel.github.io/Acid-Injector; gearnews TD-3 Pattern Tool
- MPC file formats: mpc-forums.com; kvraudio.com (MPC 3.9 JSON)
- volca fm and DX7 SysEx: synthmata.github.io/volca-fm; mindworkshop.com/voxman.html
- Web MIDI SysEx permission: developer.chrome.com/blog/web-midi-permission-prompt
- Sequential backups over MIDI: support.sequential.com/hc/en-gb/articles/5316363282706
- Novation Circuit Programmer's Reference Guide (SysEx patch formats)
- Behringer DeepMind SysEx (bulk dump packed format)
- KnobKraft Orm (AGPL-3.0, supported synths): github.com/christofmuc/KnobKraft-orm; MidiKraft dual licence: github.com/christofmuc/MidiKraft-BCR2000
- Edisyn (Apache-2.0): github.com/eclab/edisyn
- Patch Base: apps.apple.com/app/id1070270299
- knob.monster: synthtopia.com; alternativeto.net
- Synth Explorer: synthtopia.com
