# Miditools — Core and conventions

Dec 11, 2026 · Build baseline

*What every Miditools tool shares: names, packages, runtime contracts, data formats, licences, design, hosting and testing. The tool proposals refer to this document instead of repeating it. Where a tool proposal and this document disagree, this document wins until the proposal is updated.*

## 1. Purpose

The seven tool proposals were written independently. This spec settles everything they share, so each tool can be built on a fixed foundation, in any order. It is deliberately short: the device data and its formats have their own proposal (*Profiles — Proposal*).

## 2. Product and names

- **Product:** Miditools. One site, one repository, one design.
- **Tools** (same name in the UI, the URL path and the app folder):

| Tool | Path and folder | In one line |
| --- | --- | --- |
| Score | `/score`, `apps/score` | MIDI to editable notation |
| Analyzer | `/analyzer`, `apps/analyzer` | Live analysis dashboard |
| Practice | `/practice`, `apps/practice` | Learn parts, tighten timing |
| Timing | `/timing`, `apps/timing` | Clock, latency and drift tests |
| Librarian | `/librarian`, `apps/librarian` | Back up and restore what is stored in devices |
| Toolbox | `/toolbox`, `apps/toolbox` | Inspect, fix and batch-edit MIDI files |
| Profiles | `/profiles`, `apps/profiles` | What Miditools knows about each device; the shared device data |

- Repository: `parrotlife-nl/miditools`. Site: `miditools.parrotlife.nl`, start page at `/`. The old `midiscore.parrotlife.nl` domain is removed, with no redirect.

## 3. Repository and packages

```
packages/core/       runtime: MIDI, timeline, scheduler, storage, files, statistics,
                     music theory, sound, setups, precision, shelf, simulated ports,
                     profile API and vocabulary loading
packages/notation/   score model, transcription, engraving (Verovio), MusicXML
packages/ui/         design tokens, piano roll, timing visuals, channel panel,
                     transport, report and verdict components, designed states
profiles/            device data: MIDI Guide base, extensions, vocabulary, schemas
apps/<tool>/         one folder per tool; thin
site/                start page
```

**Rules**

- Apps depend on packages, never on each other. Packages never import from apps.
- `ui` and `notation` may use `core`; `core` uses nothing else in the repository.
- Packages are defined up front from this spec, not grown "when a second tool needs it". A tool may keep code in its own folder until a second tool needs it; then it moves to the package this spec names.
- **How code moves into a package:** a tool's local copy is written with the package's names and signatures. The package change lands first, with its tests; the tool then switches to it and deletes its copy in its own pull request. The tool owner first lists what its version does (keys, gestures, labels, test needs), and the package version covers that list.
- Every app reads device data only through `core`'s profile API, which reads `profiles/` (see the Profiles proposal).

**Ownership** (where each shared capability lives)

| Capability | Package | Used by |
| --- | --- | --- |
| MIDI in/out, several ports, SysEx transport | core | all |
| Simulated ports (demo sequencer, clock, loopback, SysEx device) | core | all (tests, demos) |
| Timeline and scheduled output | core | Score, Analyzer, Practice, Timing, Toolbox |
| Raw recording, MIDI file read/write (lossless) | core | all but Profiles |
| Statistics (percentiles, line fit, timing and clock statistics) | core | Analyzer, Practice, Timing |
| Verdict scale and threshold tables | core | Analyzer, Practice, Timing |
| Precision self-test and setups | core | all live tools |
| Key, chords, spelling, quantize, swing | core | Score, Analyzer, Practice, Toolbox |
| Built-in sound, metronome, count-in | core | Score, Analyzer, Practice, Toolbox |
| Storage, files, shared shelf | core | all |
| Profile API, vocabulary | core | all |
| Score model, transcription, engraving (incl. grand staff), MusicXML | notation | Score, Practice |
| Piano roll (read-only, editable, replay modes), falling notes | ui | Score, Analyzer, Practice, Toolbox |
| Timing visuals ("In time?", groove strip) | ui | Analyzer, Practice, Timing |
| Report and verdict components | ui | Analyzer, Practice, Timing |
| Channel panel, device picker, drum-map view | ui | all live tools, Toolbox |

## 4. Runtime contracts

### 4.1 MIDI

- One interface for input and output. Web MIDI now; a native implementation (`midir`) in the desktop app later. Nothing outside `core` touches Web MIDI (enforced by the architecture test), except the spike pages (`spike/`), which measure raw Web MIDI.
- **Several inputs and outputs at once.** A voice is identified by **port + channel**.
- SysEx is requested only by tools that need it (Librarian, Profiles' tester); the permission prompt is explained first.
- Devices are recognised by **port name** in every tool; an Identity Request (SysEx) is sent only by the Librarian and Profiles.
- **Simulated ports** with programmable behaviour: the demo sequencer (patterns, clock), a clock with tempo error, jitter, drift and dropped pulses, a loopback with a delay distribution and losses, a SysEx device that answers from fixtures.
- **Input timestamps are corrected in `core`.** On Windows, Chromium stamps input about 20 ms early and Firefox about 125 ms, a constant offset from `performance.now()`. For each port, `core` learns the offset from the smallest gap between handler time and timestamp, and applies it when that gap is negative or more than 2 ms. Tools never read raw event timestamps.
- `core` never calls `open()` (setting the message handler opens a port). In Firefox, `open()` on an already open port never settles (spike, #8).
- Firefox asks for a site-permission add-on for Web MIDI, and again for SysEx; tools say so in the permission state.

### 4.2 Timeline and scheduling

- **Master clock: `performance.now()` in milliseconds.** Corrected MIDI input timestamps (§4.1) and scheduled sends use it. Audio is mapped onto it (`AudioContext.getOutputTimestamp`), never the other way round. The audio clock drifts against it (about 350 ppm, +21 ms a minute, in the spike), so that mapping is read again continuously, never once.
- Judging and measuring always use timestamps on this timeline, never animation frames.
- **Scheduled output:** clock, Start/Stop, notes and pings scheduled about 200 ms ahead and refilled from a worker. One scheduler implementation in `core`, one instance per page.
- **Hidden tabs:** refilling from a worker keeps a 24 ppq clock clean in a hidden tab for short runs (Chrome and Edge, 30 s); main-thread timers don't (most pulses go out late). Edge can freeze a hidden page entirely, workers included, so long runs that must be exact (Timing) ask for the tab to stay visible and are marked invalid when it was hidden.

### 4.3 Precision and setups

- **Precision self-test** (implemented in `core`, shown in full in Timing), in two parts:
  - **Timestamp resolution** runs quietly the first time per browser and setup; the result, the **precision floor**, is shown by every live tool.
  - **Output scheduling jitter** needs a loopback cable, so it runs only in Timing (or when a loopback is present).
- **Setup:** a named combination of ports, cables and interface, with browser, OS, precision floor, MIDI round-trip latency (measured in Timing), audio output latency (calibrated in Practice's tap test), and the **device assignments**: per device an alias, its profile, port, channel and a polyphony override.
- Practice may reuse Timing's MIDI-side figures; audio output latency always comes from Practice's tap test, because Timing measures no audio.
- **Names:** channel names for a session ("Bass") live in the tool's project; voice display names belong to the device profile and are changed in Profiles.

### 4.4 Statistics and verdicts

- Percentiles over all samples, no smoothing first. Each row below names its statistic; where a figure is a deviation (interval jitter, scheduling jitter), it is reported as P50/P99 of the absolute deviation, in ms.
- **Verdict words, everywhere:** *tight / acceptable / loose*, plus the states *can't tell* (precision too coarse) and *short* (too few samples).
- **One threshold table per measurement type** in one config file in `core`. Tools add rows, never their own words. Each row names its statistic:

| Measurement | Statistic | Used by |
| --- | --- | --- |
| Performance spread | Standard deviation of note offsets after removing the mean (push/pull) | Analyzer, Practice |
| Clock jitter | P99 of absolute phase residuals (line fit through pulses); at least 1,000 pulses | Timing |
| Clock jitter (live) | Same statistic; at least 240 pulses (10 beats), so a live readout leaves *short* quickly | Analyzer |
| Tempo accuracy | Deviation of the measured tempo from the nominal tempo, in ppm; at least 1,000 pulses | Timing |
| Tempo accuracy (live) | Same statistic; at least 240 pulses | Analyzer |
| Follow spread | P99 − P1 of offsets | Timing |
| Latency median | Median of round-trip delays | Timing |
| Latency spread | P99 − median of delays | Timing |
| Drift offset | Mean offset (ms) | Timing |
| Drift trend | Trend of the offset (ms per minute) | Timing |

- A measurement judged on several rows (clock stability: clock jitter and tempo accuracy, each with its live row in Analyzer; latency: median and spread; drift: offset and trend) takes the worse verdict. Interval spread of clock pulses (P50/P99 of each interval against the median) is shown as extra information, never as the verdict.
- Practice's per-note grades use their own words: *on / close / off / missed*, plus *extra* for a played note that matches nothing.
- Close hits: the retrigger filter (default 8 ms) always stays below the flam window's lower bound (default 10 ms).

### 4.5 Music theory

- One implementation each of key detection (major/minor first, with an optional mode stage), chord recognition, spelling, quantize (grid incl. triplets, strength, swing, window) and swing measurement.
- Names come from the vocabulary file in `profiles/` (§5.4): mode names, numerals, chord suffixes, swing presets.
- **Swing** is shown as a percentage and, where it matches, a preset name. Conversion to a delay in steps (if needed): percentage = (1 + delay) ÷ 2 × 100 (delay 0.16 ≈ 58%).

### 4.6 Sound

- Built-in sound is **synthesized** (Web Audio oscillators and noise): no samples, no licences, works offline. A General MIDI sample set may come later, in `core`.
- Metronome and count-in (1 or 2 bars, accent on beat 1) from `core`.

### 4.7 Files, storage and the shelf

- **Files:** one interface for open, save, folder access (File System Access, in Chrome and Edge only; elsewhere folders are read through a `webkitdirectory` input and written as downloads or a ZIP; the origin-private file system is not a user folder), ZIP (JSZip, MIT), and midicsv-style CSV read and write; native dialogs in the desktop app later.
- **Storage:** one IndexedDB database, one namespace per tool plus two shared ones (`shelf` for files passed between tools, `setups` for the setup model of §4.3), a schema version per record type; records and files of another version are not loaded, with a notice (no migrations, no backward compatibility). A storage view (space used, delete) and export reminders, because browser storage can be cleared. UI preferences (collapsed panels, toggles such as the metronome) are not stored data: they live in `localStorage` under `miditools.<tool>.*`, outside the storage view.
- **Shared shelf:** a list of MIDI files that any tool can put on and any tool can open, with name, source tool, date and (for Librarian files) device and slot. Producers in the first releases: Analyzer, Score, Practice, Toolbox, Librarian.

## 5. Data and interchange formats

**Standards first.** Where an industry format exists, Miditools uses it; own formats only where none exists.

### 5.1 Standard formats

| Data | Format |
| --- | --- |
| Notes | Standard MIDI File: read type 0, 1 and 2 into the lossless model, which keeps the type, every track as its own sequence and unknown chunks, and writes the file back as found. A new file is written as type 1. MIDI Clip File later |
| Notation, key, chord symbols | MusicXML 4.0 (`.musicxml`, `.mxl`) |
| Raw device dumps | `.syx` |
| Event logs | MIDI file, plus midicsv-style CSV |
| Device CC, NRPN and note maps | MIDI Guide CSV (see the Profiles proposal) |
| Printable reports and scores | PDF |

### 5.2 Own files

All own files are JSON, or a ZIP whose `manifest.json` carries the envelope: `{"app": "miditools", "kind": "...", "schemaVersion": N, "created": "...", ...}`, schemas in `profiles/schemas/`.

| Extension | Kind | Tool |
| --- | --- | --- |
| `.mtproj` | Take or score project (raw recording, settings, model, markers) | Score, Analyzer |
| `.mtlib` | Device backup (ZIP: manifest, raw, decoded) | Librarian |
| `.mtrecipe` | Chain of operations | Toolbox |
| `.mtrun` | Test run or comparison with raw timestamps | Timing |
| `.mtprogress` | Practice history and takes | Practice |
| `.mtdevice` | Device profile extension or override | Profiles |
| `.mtpack` | Practice pack metadata (next to each exercise `.mid`) | Practice |

Result exports (analysis or take results as CSV or JSON) are plain exports, without the envelope.

### 5.3 Device profiles

Defined in the Profiles proposal. Every tool reads profiles through `core`; General MIDI is the built-in default profile. Profile ids are short, lower case. Resolved profiles are published under `/data/profiles/<version>/`.

### 5.4 Music vocabulary

One data file in `profiles/vocabulary/`: scale and mode names with intervals (MusicXML mode names), Roman-numeral and accidental convention, chord-name suffixes, swing presets, drum voice ids with their General MIDI notes.

### 5.5 Test fixtures

`<case>.mid` (input), optional `<case>.take.mid` (a performance, Practice) or `<case>.expected.mid` (an operation result, Toolbox), and `<case>.expected.json` (expected values with tolerances). Simulated-port cases use the same `expected.json`.

- Each fixture set has a `CONVENTIONS.md` next to it (grid labels, swing %, offset signs, how "straight" is written), kept by the set's owner. A change to a convention re-runs every tool's fixture tests on the latest `main` before it merges.
- Before a case is rendered, its `expected.json` is checked against the material it needs: enough bars for the loop length it expects, the pulse a meter needs, fixed (not random) offsets for values it asserts.
- Committed fixtures are synthetic. Recordings and files from real devices or other sources stay in the git-ignored `private/` folder; a committed fixture reproduces their traits.

## 6. Licences

| What | Licence |
| --- | --- |
| Code | MIT |
| Device profile data (`profiles/midi-guide/`, `extensions/`, `overrides/`, built on MIDI Guide) | CC BY-SA 4.0, with attribution to MIDI Guide |
| `profiles/vocabulary/`, `schemas/`, `general-midi/` | CC0 |
| `profiles/exporters/` (code) | MIT |
| Other own data: vocabulary, packs, fixtures, built-in recipes | CC0 |
| Verovio | LGPL-3.0, shipped as a separate unmodified file, no forks |

- No GPL or AGPL code is copied, in any tool; the Librarian works from documentation, own captures and permissively licensed code. Relicensing the repository is ruled out.
- `THIRD_PARTY_NOTICES.md` and a CI licence check with an allow-list (MIT, BSD, ISC, Apache-2.0, CC0, CC BY-SA for the profile data folders only, LGPL for Verovio only).

## 7. Design

- **`DESIGN.md` is the only source** for tokens, the app shell's geometry and the visual components; token values live there only. **`docs/ui-conventions.md`** holds the shell's contents, the shared patterns, keys and words, and each tool's changes towards them.
- One app shell for every tool: app bar with tool switcher, tool bar (where the page has something for it), optional notice bar, left and right panels, status bar. One dark frame round every tool's work surface; paper (Score's score, Practice's notation) stays black on white.
- System UI and monospace fonts, no web fonts. One data colour (`--data`, blue) and one accent (`--accent`, red) for recording, writing to a device and anything needing attention; never colour alone.
- **Shared keys:** Space play/stop, R record, Esc (close the popover or panel view, else clear the selection, else stop), M marker, L loop, K metronome, Home back to the start, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, Ctrl/Cmd+O open, ? shortcut overlay, [ and ] hide or show the left and right panel, arrows move the selection or change the selected value (pitch, step), Delete or Backspace delete the selection. A tool may add keys, never reassign these (ui-conventions §5).
- **Words:** British spelling, with the tool name Analyzer and the terms quantize and humanize as fixed exceptions; sentence case; one word per concept (ui-conventions §7).
- Musician language; every statistic has a one-line explanation.
- **Shared designed states:** no MIDI device, permission denied (MIDI or SysEx), Web MIDI not available (Safari, iOS), device unplugged, clock lost, nothing coming in, storage nearly full. Tools that work without Web MIDI (Toolbox, browsing in Profiles) stay usable in Safari and say which features need another browser.
- Accessibility: real controls, visible focus, keyboard reachable, contrast 4.5:1, charts with a table alternative.

## 8. Hosting

- One static site on Cloudflare (assets only, no Worker script), deployed by GitHub Actions on push to `main`.
- **Cross-origin isolation (COOP/COEP) for the whole site**, for finer timers in every live tool; everything is self-hosted, so nothing breaks. Web MIDI, SysEx included, works under it in Chrome, Edge and Firefox, and Firefox needs it (timer step 1 ms without it, 0.02 ms with it).
- Free-plan limits: no server code; deploys only from `main`; CI checks file sizes (≤ 25 MiB) and file count.

## 9. Testing

- **One harness:** the simulated ports (§4.1) and the fixture convention (§5.5) for every tool.
- **Rendered fixtures** from MIDAS (issue #249), extended with Practice performances and Toolbox operation cases; captured dumps and folders from the author's devices for the Librarian.
- **Simulations follow real devices:** the simulated devices are built to reproduce the raw recordings made in the spike (§10), not only what a spec assumes.
- **User goals:** each tool's spec names three or four goals in plain words; each has an end-to-end test with a large, real-size file.
- **Raw data is kept:** every tool that measures or analyses saves the raw input with its results (as Timing's run files do), so results can be re-analysed and fixes re-checked offline. Exports are also offered as `.zip`, so they can be attached to a GitHub issue.
- After each build: a structured test with real gear, feature by feature; findings fixed in a follow-up session. Then a usability test with two or three musicians on the tool's main task.

## 10. Shared spike

The spike pages (`spike/`, plain and cross-origin isolated) measure raw Web MIDI in each browser. Results from Windows 11, Chrome, Edge and Firefox, a USB interface with a DIN loopback (issue #8):

| Check | Result |
| --- | --- |
| Input round-trip jitter (Chromium) | P99 about 1 ms (Chrome 1.1 plain, 0.9 isolated; Edge 1.3 isolated); 500 of 500 notes, none lost |
| Output scheduling jitter (Chromium) | P99 1–2 ms |
| Clock sent from a worker | jitter P99 1.6–4 ms: a browser-sent clock rarely reads *tight*, and Timing's own-clock result says so |
| Input timestamps | early by a constant offset: about 20 ms in Chromium, about 125 ms in Firefox (Windows). Corrected in `core` (§4.1). Confirmed on real gear: Chrome round trip median 1.89 ms, spread 1.55 ms |
| Timer step | Chromium 0.1 ms plain, 0.005 ms isolated; Firefox 1 ms plain, 0.02 ms isolated |
| Web MIDI under COOP/COEP | works in all three, SysEx included |
| Hidden tab, worker refill | 30 s: clean in Chrome and Edge (0 missed), not in Firefox (533 pulses late, one 4.6 s gap); 30 minutes (Edge): 43,233 of 86,401 pulses sent, the page frozen for 17 minutes |
| Firefox (162) | Web MIDI and SysEx work, after a site-permission add-on for each. Input jitter P99 2 ms plain, 1.1 ms isolated. Output jitter P99 2 ms plain, 1 ms isolated. No folder access |
| Audio clock against `performance.now()` | +21 ms a minute |
| Folder access | Chrome and Edge only (§4.7) |
| Safari | untested (no Mac available) |

The measured browser floor sits at the edge of *tight* in §4.4, which the precision floor and *can't tell* handle. Tool-specific checks (SysEx dumps, falling notes at 60 fps) are added to the spike pages when a tool needs them.

## 11. Build order

1. **Foundation:** rename the repository; extract `core`, `notation` and `ui` from the existing Score code; add what isn't there yet: the scheduler, simulated ports, the precision self-test, statistics and verdict tables, the profile API and `profiles/` with General MIDI and the author's devices, and the grand staff in `notation`.
2. **Tools in any order**, possibly in parallel, each against this spec.

## 12. Desktop app (later)

A Tauri app in the same repository (`apps/desktop`) with native MIDI (`midir`), native files and an app data folder, swapped in behind `core`'s interfaces. Benefits Timing, Librarian and Practice most. No tool changes needed.

## 13. Decisions

| # | Decision |
| --- | --- |
| 1 | Short tool names under Miditools; paths and folders follow |
| 2 | Packages defined up front: `core`, `notation`, `ui`, plus `profiles/` data |
| 3 | One verdict vocabulary with per-measurement thresholds and statistics; Practice grades on/close/off/missed/extra |
| 4 | `performance.now()` is the master timeline |
| 5 | One precision service and one setup model; cross-origin isolation site-wide |
| 6 | Code MIT; profile data CC BY-SA (MIDI Guide); other data CC0; no GPL/AGPL code |
| 7 | Device profiles: MIDI Guide base plus Miditools extension, General MIDI default; one concept for user-made profiles |
| 8 | Synthesized built-in sound |
| 9 | Shared shelf in `core` |
| 10 | Standards first: SMF, MusicXML, `.syx`, midicsv, MIDI Guide |
| 11 | Device data and its formats live in Miditools Profiles tool |
| 12 | One app shell, one set of shared UI components in `ui`, and one set of UI conventions for all seven tools |


