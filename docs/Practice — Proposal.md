# Practice — Proposal

Dec 11, 2026 · Build baseline

*A browser tool for practising with your own MIDI gear: learn keyboard parts and tighten your timing on keys, pads or drum machines, with falling notes or real notation and a clear score per take. The Practice tool of Miditools. Shared conventions: see* Miditools — Core and conventions.

## 1. Summary

Practice plays a part you want to learn, from your own MIDI file or a bundled exercise pack, and listens to what you play on any MIDI keyboard, pad controller or drum machine. It shows the part as **falling notes** or as **notation**, judges every note you play against the part, and gives a **score per take** with feedback on which notes you missed, where you were early or late, and how tight you were per voice.

It has two modes: **groove** (play along with a pattern and see how tight you are) and **notes and timing** (learn a part: the right notes at the right time). Keyboard players and players working on timing are equal audiences. Practice aids: wait mode, loop a section, slow down, metronome and count-in. Progress is kept per piece, in the browser.

It uses the shared notation package for the notation view and the shared timing statistics and visuals for feedback, and adds note matching, scoring, the practice views and progress tracking. Everything ships in **one release**.

## 2. Goals and non-goals

**Goals**

- Make practising with your own files and gear as easy as opening a file and pressing play.
- Give honest, specific feedback: which notes, which bars, how early or late, how tight; not only one number.
- Treat keys and pads/drums equally, in both modes.
- Make "what good looks like" explicit: fixed, explained timing grades, the same verdict wording as the rest of Miditools.
- Show progress over takes so improvement is visible.
- Run entirely in the browser: no backend, no account.

**Non-goals**

- No lessons, courses or teacher content; Practice supplies the tools, the user or the packs supply the material.
- No one-hand-at-a-time mode.
- No audio input (acoustic piano via microphone); MIDI only.
- No live generation of exercises in the browser; packs are rendered up front.
- No editing of the music (that's Score).
- No scoring of velocity or note length in v1 (velocity is shown).
- No following an external MIDI clock in v1; Practice runs the timeline and can send clock (§8).
- No leaderboards, badges or streaks.
- No mobile support: browser MIDI access is missing on iOS.

## 3. Users and setting

- **Keyboard learners:** a synth or keyboard player who wants to learn a bassline, a lead, chords or a whole part from a MIDI file, or work through scales and arpeggios.
- **Timing practice:** a producer or player who wants to finger-drum tighter on pads, play a groove on a drum machine's pads, or keep 16ths steady on keys against a click.

Typical sessions: 10–45 minutes, short loops repeated many times, often slowed down first. Gear: a MIDI keyboard or synth, a pad controller or drum machine, the player usually hearing their own instrument.

## 4. Uses from core

- **`core`:** MIDI (several inputs), timeline and scheduled output (backing, click, clock), MIDI file import, timing statistics and the verdict scale, precision and setups (the calibration is stored there, §9.6), built-in sound, metronome and count-in, storage and the shared shelf.
- **`notation`:** transcription and engraving for the notation view (§7.2).
- **`ui`:** piano roll (replay mode) and falling notes, "In time?" and groove-strip visuals, channel panel, device picker.
- **Profiles:** drum lanes and names (`voices`), note ranges (`engine`).
- **Own (`apps/practice`):** note matching and grading (§9), wait mode and loop logic (§8), take feedback and progress (§10), packs (§11).

## 5. Screen layout

- **Top bar:** input ports and status, output for backing and click (browser sound or a MIDI port), mode (groove / notes and timing), strictness, tempo %, count-in, metronome, wait mode, loop on/off, open file or pack.
- **Part bar:** which tracks or channels you play, which play as backing, which are muted; for drums, which voices you play.
- **Main view:** falling notes with a keyboard or drum lanes at the bottom, or notation with a moving cursor (§7). Switch with one key.
- **Overview strip** (below the top bar): the whole piece in miniature, bar numbers, loop range (drag to set), and after a take a colour per bar showing how it went.
- **Take panel** (right, opens after each take): score, notes %, timing verdict, push/pull, worst bars, buttons to replay or loop the worst bars (§10).

## 6. Modes

### 6.1 Groove

For tightening timing, on pads, drums or keys.

- **With a pattern:** a groove or part from a file or pack. Each played note is matched to an expected hit on the same voice (drums) or pitch (keys); the score is about timing, and misses and extra hits count.
- **Against the grid:** no pattern, just a click. You choose a subdivision (8ths, 16ths, triplets) and play anything; every note is judged against the nearest grid line. No misses, only timing. Good for steady 16ths on a hi-hat pad or a single key.
- Feedback per beat position and per voice: the groove strip (from `ui`) (timing offset per step) and push/pull per voice.

### 6.2 Notes and timing

For learning a part.

- Each expected note must be played at the right pitch and the right time; wrong notes count as extras.
- Chords: every note judged separately; the spread between the first and last note of a chord is shown, not scored.
- Works with drums too: then "the right note" means the right drum voice.

## 7. Views

### 7.1 Falling notes

- Notes fall towards a hit line above a keyboard (keys) or a row of lanes, one per drum voice (drums). The keyboard range fits the part's range; lanes follow the device profile's voices.
- Tracks told apart by lightness or pattern of the one data colour, never by hue alone; after you play, each note shows its grade (§9.1) and a small mark for early or late.
- Look-ahead (how many seconds are visible) adjustable.
- Keys you press light up on the keyboard, right or wrong.

### 7.2 Notation

- Engraving from `notation`: one staff for the part you play (grand staff, from the `notation` baseline, when the part spans both clefs), drum staff for drums; backing tracks not shown.
- A cursor moves along; played notes are coloured by grade, early/late shown as small ticks above the note, wrong notes as small grey noteheads.
- Page turns: continuous horizontal scroll, the current bar kept at one third from the left.

## 8. Practice aids and transport

- **Wait mode** (only in the notes and timing mode): playback stops at each expected note or chord until it is played; wrong notes are shown but don't advance. Takes in wait mode score notes only.
- **Loop:** drag a range in the overview strip, or use "loop worst bars" after a take. Each pass of the loop counts as one take.
- **Slow down / speed up:** 25–120%. Optional **speed trainer**: after a pass that scores at least 90, the tempo goes up 5% until 100%.
- **Metronome and count-in:** count-in of 1 or 2 bars, accent on beat 1, click on or off during the take; volume separate from the backing.
- **Backing:** the tracks you don't play play along, through the browser's sound or sent to a MIDI output so your own gear plays them. Practice can also send MIDI clock and Start/Stop on that output, so a drum machine or sequencer can follow along.
- **Your own part:** usually silent (you hear your instrument); optional guide sound that plays the expected part quietly.
- **Keyboard shortcuts:** Space play/stop, L loop, W wait mode, V switch view, +/− tempo, Enter restart take (R stays record, *Core and conventions* §7).

## 9. Scoring: what good looks like

### 9.1 Timing grades

Grades are fixed in milliseconds, not in fractions of a beat, because how early or late a hit sounds depends on absolute time. For reference: top-tier windows in rhythm games sit around ±15–25 ms; drummers push or lay back on purpose on the order of 10–40 ms; Synthesia only checks whether a note lands within about ±200 ms; Melodics gives full credit for perfect notes, part credit for early or late ones and takes points off for misses.

| Grade (Normal) | Offset from the expected time | Credit |
| --- | --- | --- |
| On | ≤ 20 ms | 1.0 |
| Close | ≤ 45 ms | 0.7 |
| Off | ≤ 90 ms | 0.4 |
| Missed | further off, or not played | 0 |
| Extra | a played note that matches no expected note | 0, and counts against the score |

Grades use their own words, so *tight / acceptable / loose* keep one meaning across Miditools (*Core and conventions* §4.4).

**Strictness:** Relaxed (windows × 1.5), Normal, Strict (× 0.6, so On is 12 ms).

### 9.2 Score per take

**Score = 100 × total credit ÷ (expected notes + extra notes).**

Two readouts next to it:

- **Notes:** % of expected notes played, whatever their timing.
- **Timing:** a verdict, *tight / acceptable / loose* (the shared verdict scale, *Core and conventions* §4.4; thresholds in its performance-spread row), from the spread of the offsets of matched notes: tight when the spread is ≤ 15 ms, loose above 30 ms. Plus **push/pull**: on average ahead or behind, in ms.

Against-the-grid takes (§6.1) have no misses or extras; their score is 100 × average credit.

### 9.3 Matching

- Each expected note pairs with the closest played note of the same pitch (notes and timing) or the same voice (groove, drums), within the Off window.
- The window never reaches beyond half the distance to the neighbouring expected note on that pitch or voice, so pairing stays unambiguous in fast passages.
- One played note pairs with at most one expected note.
- **Retrigger filter** for pads: a second hit on the same voice within 8 ms is ignored (pad crosstalk and double triggers), adjustable; it always stays below the flam window (*Core and conventions* §4.4).

### 9.4 Slowed-down and looped takes

- Windows stay in ms at every tempo; the history stores tempo %, so progress is compared like for like.
- Each loop pass is a take of its own.

### 9.5 Not scored in v1

Velocity (shown per voice in the feedback) and note length.

### 9.6 Latency calibration

- A one-off tap test: tap along with 16 clicks on any pad or key; the median offset is saved in the shared setup (*Core and conventions* §4.3) as the audio output latency and subtracted from every offset.
- The tap test is **required whenever the backing or click comes through browser audio**, because Timing measures no audio. Timing's MIDI-side figures (MIDI round-trip latency, precision floor) are reused when they exist.
- Needed because the browser's audio output delay differs per machine and per audio device (Bluetooth headphones are much worse). Not needed when the player only hears their own hardware and the backing comes from MIDI gear; then the test measures close to zero.
- Shown in the top bar ("calibrated: 23 ms"); a warning when no calibration exists for the current setup.

### 9.7 Tuning

All thresholds are starting values. They are tuned in the structured test with real gear after the build and kept in `core`'s threshold config (*Core and conventions* §4.4).

## 10. Feedback and progress

**After each take** (take panel):

- Big score, Notes %, Timing verdict, push/pull.
- Per bar: a colour in the overview strip; the three worst bars named ("bars 9–12: 6 misses, late") with a **loop these bars** button.
- Per voice (drums) or per track: tightness and push/pull, using the "In time?" visual from `ui`; for drums also the groove strip (timing per step).
- **Replay:** the take in the piano roll, your notes over the expected ones, with offsets.

**Progress per piece:**

- Score over takes as a chart, points shaded by tempo %; best take per tempo.
- A short line in musician language: "Up from 64 to 81 at 80%; timing now tight, still late on the snare."

## 11. Material

### 11.1 Your own files

- Open any MIDI file (type 0 or 1); pick the tracks or channels you play, the rest becomes backing or is muted.
- Tempo map and meter from the file; files without a tempo play at 120 BPM, adjustable.
- Names and drum lanes from the device's profile (General MIDI by default).

### 11.2 Packs

Rendered up front by a MIDI generator that knows what it intended, shipped as static files: a `.mid` per exercise plus a pack metadata file (`.mtpack`, in the shared envelope with kind `pack`, *Core and conventions* §5.2) with title, key, difficulty (1–5), tempo range, mode and tags. Practice never depends on the generator.

**v1 contents:**

- **Keys:** scales (major, natural and harmonic minor, the modes) in all 12 keys; arpeggios (triads, sevenths, inversions); short melodies; basslines per style (house, techno, funk, disco, acid).
- **Drums:** grooves per style and difficulty (four-on-the-floor, breakbeat, half-time, shuffle, Afro/Latin basics) and fills.
- **Timing drills:** 8ths, 16ths, triplets, off-beats and accents against a click, for pads or keys.

Packs are CC0 (*Core and conventions* §6); more can be added by dropping files in.

**Shared shelf** (*Core and conventions* §4.7): MIDI files on the shelf open here as practice material; a take can be put on the shelf as a MIDI file (for the Analyzer or Score).

## 12. Storage and export

- **Local only,** through `core`'s storage interface (browser storage now, an app data folder in the desktop app); no account.
- **Per piece,** keyed by file content plus chosen tracks: a summary of every take (date, mode, strictness, tempo %, score, notes %, push/pull, spread, per bar) and the last 20 takes in full for replay.
- **Settings:** part choices per piece, view and strictness (calibration lives in the shared setup).
- **Export:** a take as a MIDI file; take results as CSV/JSON (plain exports, without the envelope); all progress as `.mtprogress` (import on another machine).

## 13. UI and design principles

Per *Core and conventions* §7, plus:

- **One glance:** during a take, only the part and the hit feedback; numbers come after the take.
- **Grades in lightness** of the one data colour (On darkest… Off lightest), misses in the accent (`--accent`), extra notes dim (`--text-dim`); grade also shown by mark or symbol. Colours: the `--grade-*` tokens in `DESIGN.md`.
- **Honest feedback:** a low score always comes with *where* and *why*; no confetti, no praise copy, no game-style explosions.
- **Practice states:** not calibrated, input unplugged mid-take, file without notes on the chosen track, part out of the keyboard's range.

## 14. Technology

Per *Core and conventions* §3–§8. Practice specifics:

- Click and backing through Web Audio, scheduled ahead and mapped onto `core`'s timeline (`performance.now()` is the master, *Core and conventions* §4.2). All judging runs on that timeline, never on animation frames.
- Falling notes on `<canvas>`; notation from `notation` (SVG); grading in the main thread, or a worker if the spike shows jank.
- Packs served as static files under `/practice`.

## 15. Prior art

| Project | What it is | Relevance | Licence |
| --- | --- | --- | --- |
| **Synthesia** | Falling-notes piano learning app; wait mode, loop, hands | Benchmark for the falling-notes experience; very loose timing (about ±200 ms) | Proprietary |
| **Melodics** | Lessons for pads, keys and drums with timing-based scoring and streaks | Benchmark for pad and drum practice and timing feedback | Proprietary |
| **Neothesia** | Open-source Synthesia-like app (Rust) | Reference for falling-notes rendering; read, don't copy | GPL-3.0 |
| **PianoBooster** | Open-source piano practice from MIDI files, notation view, follow mode | Reference for notation-based practice and wait mode; read, don't copy | GPL-3.0 |
| **osu!mania** | Rhythm game with documented hit windows (PERFECT about ±16 ms) | Reference for tiered timing windows | MIT (code) |

Miditools' edge: your own files and gear, keys and pads equally, real timing analysis, a notation view, free and in the browser.

## 16. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| MIDI timestamps less precise in some browsers (Firefox) | Grades blurred | Precision floor from `core` (*Core and conventions* §4.3), shown with the result; widen On automatically when precision is too low, and say so |
| MIDI input and audio clock not aligned | Every offset shifted or drifting | One timeline (*Core and conventions* §4.2); calibration (§9.6); the shared spike checks drift over 10 minutes |
| Audio output latency (Bluetooth, some interfaces) | Players hit late to the sound, scores look late | Calibration per setup; warning when uncalibrated; MIDI-out backing as alternative |
| Ambiguous matching in fast passages or trills | Wrong grades, false misses | Half-distance window rule (§9.3); fixtures with fast passages |
| Pad crosstalk and double triggers | Extras that the player didn't mean | Retrigger filter (§9.3), adjustable |
| Notation following complex files (tempo changes, odd meters, dense parts) | Cursor out of step, cluttered staff | Reuse Score's handling; fall back to falling notes when engraving fails, with a message |

**Additions to the shared spike** (*Core and conventions* §10): prototype the calibration tap test; render falling notes at 60 fps with 500 visible notes.

## 17. Testing and acceptance

**Test material** (*Core and conventions* §5.5, §9). Rendered up front: for each case an expected part (`<case>.mid`), one or more **performances** of it with known offsets, misses, extras and double triggers (`<case>.take.mid`), and the expected judgments and scores (`<case>.expected.json`, with tolerances). During the build, Claude Code plays the performances through the built-in demo sequencer as live input, so the live path is tested without hardware.

- Cases: a scale played perfectly, played late by a known amount, with a known spread; chords with spread; a fast trill (matching); a drum groove with flams and crosstalk; an against-the-grid 16ths take; a looped section with speed trainer; a wait-mode take.
- Unit tests for matching, grades, score, verdict and retrigger filter; tests that calibration offsets are applied once and only once.
- Views rendered with and without a take, keys and drums, all strictness levels.
- After the build: the structured test with real gear (*Core and conventions* §9).
- **Usability test:** two or three musicians who haven't seen the tool, without help: open a MIDI file, pick their part, calibrate, play a take, find their worst bars, loop them slowed down, see their progress. Target: under five minutes and no questions.

**User goals.** Each is an end-to-end test with a large, real-size file (a full song of several tracks, 3–5 minutes):

1. "Open a song's MIDI file, pick the bassline, play it on my keyboard at 70 % and see which bars I got wrong."
2. "Play a groove on my drum machine's pads against the click and see whether I'm tight and whether I push or pull, per drum."
3. "Loop my worst four bars and speed them up each pass until I get them right."
4. "Calibrate once with the click through browser audio, come back later, and see my progress on the same piece at the same tempo."

**Guessing features:** none. Matching, grades and scores are fixed rules (§9), tested with the cases above.

**Test devices** (for Core to provide as simulated ports):

- A **player**: plays a `<case>.take.mid` as live input on a chosen port, with the offsets, misses, extras and double triggers it contains, from the accelerated clock.
- **Pad crosstalk**: a second hit on another voice 2–8 ms after a hard hit, at a set level.
- **Audio delay**: the click reaches the player a set number of ms late, for the calibration tap test.
- A **receiver** on the output port that records backing notes, click and clock with their times.

## 18. Desktop app (later)

See *Core and conventions* §12. Native MIDI timestamps let the On grade be trusted at the tight end, and virtual ports let a DAW send a part straight in; no changes to Practice itself.

## 19. Open points

- Following an external MIDI clock (so a sequencer runs the timeline) after v1.
- Velocity scoring (dynamics) as an optional readout after v1.
