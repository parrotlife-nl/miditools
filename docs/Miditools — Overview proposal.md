# Miditools — Overview proposal

Dec 11, 2026 · Build baseline

*A family of seven small, focused MIDI tools for musicians with hardware gear, sharing one core, one design and one site. This is the high-level picture; each tool has its own detailed proposal, and everything they share is in* Miditools — Core and conventions.

## 1. The idea

Musicians with synths, drum machines and keyboards have plenty of instruments but few good tools around them: to see what they played, understand it, practise it, look after their files and sounds, and check that their setup is tight. Miditools fills that gap with tools that each do one thing well, run in the browser (later also as a desktop app), and work with any MIDI gear.

## 2. The seven tools at a glance

| Tool | In one line |
| --- | --- |
| **Score** | Turns MIDI into editable sheet music; PDF, MIDI and MusicXML export |
| **Analyzer** | Live dashboard of what is played: tempo, key, chords, timing, groove |
| **Practice** | Learn to play: notes and timing, falling notes or notation, scored per take |
| **Toolbox** | Inspect, fix and batch-edit MIDI files: split, merge, transpose, quantize, map to a device |
| **Timing** | Measure clock stability, latency and drift of your gear and setup |
| **Librarian** | Back up, browse and restore sounds and sequencer patterns of your devices |
| **Profiles** | What Miditools knows about each device; the shared device data, built on MIDI Guide |

## 3. Score

**For:** seeing and keeping what you played or programmed as readable notation.

- One staff per voice (port + channel), drum staves, automatic key, clef and meter handling, chord symbols.
- Simple editing; PDF (A4/Letter), MIDI and MusicXML export; MIDI and MusicXML import.
- Details: *Score — Proposal*.

## 4. Analyzer

**For:** understanding what is being played, live and at a glance.

- Big readouts for tempo, key and current chord; question cards (Which notes? In time? How does it groove? What repeats?), a "describe it" line, MIDI activity, markers.
- Drag, resize and remove cards; card library; per-card view options; starting layouts.
- Several inputs at once; names from device profiles, General MIDI by default.
- Details: *Analyzer — Proposal*.

## 5. Practice

**For:** learning to play keyboard parts, and tightening your timing.

- **Two modes:** *groove* (play along with a pattern, see how tight you are per beat and per voice) and *notes and timing* (learn a part).
- **Views:** falling notes or real notation (from the shared notation package), with a keyboard or drum lanes at the bottom.
- **Practice aids:** wait mode, loop a section, slow down, metronome and count-in.
- **Feedback:** a score per take, misses and timing per voice with the shared timing visuals, progress over takes.
- **Material:** your own MIDI files, plus exercise packs rendered up front by a MIDI generator and shipped as files.
- Details: *Practice — Proposal*.

## 6. Toolbox

**For:** fixing and converting MIDI files without opening a DAW.

- See what's inside a file and what's wrong with it; fix it with operations or by hand in a piano roll.
- Save chains of operations as recipes and run them over many files.
- Map and check files for a specific device, using its profile.
- Works offline, and in Safari (no Web MIDI needed except for playing to hardware).
- Details: *Toolbox — Proposal*.

## 7. Timing

**For:** knowing how tight your setup really is.

- Clock stability, clock follow, round-trip latency and drift between devices, each with a verdict (*tight / acceptable / loose*) and the numbers behind it.
- Results per setup, so you can compare cables, interfaces, hubs and master clocks.
- Every result shows how precise the measurement was; *can't tell* instead of a guess.
- Details: *Timing — Proposal*.

## 8. Librarian

**For:** backing up, browsing and restoring the sounds and sequencer patterns stored in your devices, and sending them back via SysEx or SD card.

- Grooveboxes and file-based backups next to SysEx synths, in the browser, kept locally.
- Device waves: own gear and documented devices first; reverse-engineered formats later.
- Details: *Librarian — Proposal*.

## 9. Profiles

**For:** one place for everything Miditools knows about a device.

- Built on MIDI Guide (the open CC, NRPN and note dataset), plus a small extension for what it doesn't cover: voices, engine facts, storage recipes, timing hints.
- Browse devices, test a profile on the real device, make your own, contribute back.
- Also the home of the shared formats (schemas, music vocabulary).
- Details: *Profiles — Proposal*.

## 10. What all tools share

Everything shared (names, packages, runtime contracts, data formats, licences, design, hosting, testing) is in *Miditools — Core and conventions*. In short: one repository (`parrotlife-nl/miditools`) with shared packages, one site (`miditools.parrotlife.nl`), one design (`DESIGN.md`), standards first (standard MIDI files, MusicXML, `.syx`, MIDI Guide), MIT for code, and interfaces for MIDI, files and storage so a desktop app can swap them.

## 11. Desktop app (later)

A Tauri desktop app for Windows, macOS and Linux, in the same repository, with native MIDI (`midir`): precise driver timestamps, no browser limits on SysEx, virtual MIDI ports on macOS and Linux. Timing, the Librarian and Practice benefit most. See *Core and conventions* §12.

## 12. Open points

- Which devices make the Librarian's first wave beyond the author's own gear.
- Whether Practice should get live exercise generation in the browser later, or stay with rendered packs.
