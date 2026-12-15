# Score — MIDI to Notation — Proposal

Dec 11, 2026 · Build baseline

*A browser tool that listens to MIDI input and turns what it hears into editable sheet music. The Score tool of Miditools. Shared conventions: see* Miditools — Core and conventions.

## 1. Summary

A static web app that listens to one or more MIDI inputs (a hardware sequencer, drum machine, keyboard or DAW), records everything it receives, and turns it into readable notation: **one staff per voice** (port + channel), drum voices on a percussion staff. The user names each voice, marks which are drums, corrects the result in a simple editor, plays it back, and exports it as **PDF (A4 or Letter)**, **MIDI file** and **MusicXML**.

The hard part is not drawing notes. It is turning a stream of timestamped MIDI events into musical decisions: where the beat is, which grid a note belongs to, which key and meter to write, which clef suits a part, and how long a note "really" is. This proposal fixes those decisions so the builder does not have to invent them.

## 2. Goals and non-goals

**Goals**

- Capture MIDI from the browser without loss, with accurate timing.
- Produce notation a musician can read without cleaning it up for basic material: loops, basslines, drum patterns, chord parts, chord notation, simple melodies.
- Let the user correct what the algorithm got wrong, quickly.
- Export print-ready PDF, a clean MIDI file and MusicXML (so heavy editing can continue in MuseScore, Sibelius or Dorico).
- Run entirely in the browser: no backend, no account.

**Non-goals**

- Not a full score editor. Complex editing is handed off through MusicXML.
- No audio-to-notation (only MIDI in).
- No lyrics, tablature or multi-movement scores in the first versions.
- No mobile support: browser MIDI access is missing on iOS (see §9).

## 3. Users and setting

A musician with hardware synths and drum machines, or a keyboard player, who wants to see and keep what they just played or programmed: to document a pattern, share it with a bandmate, study it, or carry on writing it elsewhere. Typical material: 4–64 bars, 1–8 channels, electronic or pop/rock idioms, mostly 4/4, mostly sequenced (on the grid) but sometimes played by hand.

## 4. User flow

1. **Connect.** Open the page, grant MIDI permission, pick one or more input ports (and optionally an output port for playback to hardware).
2. **Set up timing.** The app shows whether MIDI clock is coming in. If it is, tempo and beat come from the clock. If not, the user sets BPM and time signature and uses the count-in click.
3. **Record.** Press Record (or start the external sequencer: a MIDI Start message starts recording at bar 1). Every channel that sends notes gets a row in the channel panel automatically. A live view shows what is coming in (§5.3).
4. **Name voices.** For each channel: name (e.g. "Bass"), drum checkbox (channel 10 checked by default), show/hide, staff order (drag).
5. **Stop.** The app transcribes the recording (§6) and shows the score.
6. **Review and correct.** Change key, time signature, clef or grid per staff/bar; fix individual notes (§5.5).
7. **Play back** in the browser or to the hardware, with a cursor following the score.
8. **Export** PDF / MIDI / MusicXML, or save the project to continue later.

## 5. Functional requirements

### 5.1 Capture

- Capture and the raw recording come from `core` (*Core and conventions* §4.1): several inputs at once, a voice identified by port + channel.
- Use the Web MIDI API. Use each message's own timestamp (`event.timeStamp`), never the time the handler runs.
- Store the **raw recording** untouched: every message (note on/off, CC, pitch bend, clock, start/stop/continue, song position) with its timestamp. Everything afterwards is derived from this, so transcription can always be re-run with other settings.
- Note-on with velocity 0 is a note-off. Pair on/off per (channel, pitch), first in first out; a note still held at Stop ends at Stop.
- Recording must survive at least 15 minutes and 16 channels without dropping events or slowing the page.

### 5.2 Channel panel

Per channel seen (port + channel): device, name, drum checkbox, visible, order. Names and the drum voices come from the device's profile (*Profiles — Proposal*; General MIDI by default); Score adds an editable notation layer per drum voice (staff position, notehead; default in §6.7). Settings, including channel names such as "Bass", persist with the project. Voice display names belong to the device profile and are changed in Profiles (through the "open in Profiles" link).

### 5.3 Live view

While recording, show a **scrolling piano roll per channel** with bar lines (when timing is known). Optional in phase 2: a provisional notation of each bar once it is complete (one bar behind). Do not try to engrave the bar that is still being played: its ties, rests and spelling depend on notes that have not arrived yet, so it would keep changing.

### 5.4 Score view

- Full score: staves ordered melodic high-to-low, drums at the bottom (user order wins once set).
- Part name and abbreviation on each staff; title, tempo marking and time/key signatures at the start.
- Bar numbers at each system start.
- Toggle between "page view" (exactly as it will print, A4 or Letter) and "scroll view" (one long system).

### 5.5 Editing

Edits work on the **score model** (§7), never on the drawing. After each edit the affected part is re-rendered.

**Phase 1 (core set)**

- Select a note or rest by clicking it; move selection with arrow keys or mouse.
- Pitch up/down by semitone (and by octave with a modifier); respell enharmonically (F♯ ↔ G♭).
- Change duration (keyboard shortcuts for whole … 16th, dot) within the bar: a longer value takes time from the following events, a shorter one leaves a rest; delete a note (becomes a rest).
- Toggle tie.
- Per staff: clef, octave transposition (8va/8vb clef). Global: key signature override.
- Undo/redo for everything.

**Phase 2 (rest of the set)**

- Enter a note on a rest (pitch from the last note on that staff, then adjust).
- Toggle accent, staccato, ghost note. Edit, add or delete a chord symbol.
- Per bar range: time signature, quantization grid, re-transcribe this range (edited bars are skipped unless the user confirms).
- "Re-transcribe all" warns that manual edits will be lost.

Anything beyond this goes out through MusicXML.

### 5.6 Playback

- Play the **score model** (so edits are heard), not the raw recording; option to play the raw recording for comparison.
- Output: a simple built-in sound set or the selected MIDI output port to drive the hardware. The built-in set is synthesized with Web Audio (oscillator voices for melodic staves, noise/sine drum voices per drum-map instrument), so no sample files are shipped.
- Cursor highlights the notes as they play; click a bar to start from there; loop a bar range.

### 5.7 Export and save

- **PDF**: A4 (210 × 297 mm) or Letter (8.5 × 11 in), portrait; margins 15 mm; header with title, optional composer, tempo; page numbers; part names on the first system, abbreviations after.
- **MIDI file**: Standard MIDI File type 1, one track per voice (port + channel) with track names from the panel, tempo, time-signature and key-signature meta events. Two variants: *as notated* (quantized, edited) and *as played* (raw timing). Phase 1.
- **MusicXML 4.0** (uncompressed `.musicxml`): generated from the score model. Phase 2.
- **Shared shelf:** the MIDI behind a score can be put on the shelf (*Core and conventions* §4.7), for the Toolbox or the Analyzer.
- **Project file** (`.mtproj`, *Core and conventions* §5.2): raw recording + settings + score model + edits. Auto-save to browser storage (IndexedDB), plus download/upload. Phase 1.

### 5.8 Import

- **MIDI file (MVP).** Standard MIDI File type 0 and 1 becomes a raw recording, with exact timing taken from the file: ticks per quarter note, tempo map, and time-signature and key-signature meta events as defaults for transcription. Type 1: usually one channel per track; type 0: split by channel. Track names fill in the voice names; channel 10 is marked as drums. Then the normal transcription (§6) runs; no beat-finding is needed.
- **MusicXML (phase 3, supported subset).** `.musicxml` and compressed `.mxl`. Goes straight into the score model, without transcription. Everything the model supports at that point is imported as editable notation; anything else is kept as "extras" (§7.1), written back on export, and listed in an **import report** (e.g. "kept but not editable: 3 lyric lines, 2 repeat endings"). An imported score has no raw recording, so the "as played" MIDI export equals "as notated".
- PDF is export only: no reading of printed music.

### 5.9 UI and design principles

`DESIGN.md` and `docs/ui-conventions.md` are shared by all Miditools tools (*Core and conventions* §7) and win where this section differs. Score's paper is the reference for the work surface.

The tool should feel like music software, not a generic web app. The notes below are what Score adds to the shared docs; whoever builds the UI (person or AI coding tool) follows both, and reviews are done on screenshots, not code.

**Character**

- The score is the hero: a sheet of paper in the middle, everything else a thin frame around it.
- References: MuseScore and Dorico for the score view; a hardware sequencer or DAW transport bar for record and play. A tool, not a website.
- Anti-references: no gradients, glass effects, glowing buttons, card grids, emoji icons, hero banners, or marketing copy ("Unleash your creativity"). No unstyled default look of a component library.

**Design tokens (fixed in DESIGN.md)**

- Two fonts at most: one quiet UI font and a monospaced font for numbers (BPM, bar counts, positions). Both are the operating system's own (`system-ui`, `ui-monospace`), so no font files are downloaded. The music font is separate and belongs to the engraver.
- Colours per *Core and conventions* §7: one data colour (blue), one accent (`--accent`, red) for record, writing to a device and anything needing attention.
- A fixed spacing scale and only a few radius and shadow values.
- Light theme for the paper; a dark frame is allowed, the score itself stays black on white so it matches the PDF.

**Screens.** Four, designed as wireframes with real content (an actual recorded drum loop and bassline, never placeholder text) before they are built:

1. Connect and timing setup (input/output port, clock status, BPM and meter, count-in).
2. Recording (transport, live piano roll, channel panel).
3. Review and edit (score, channel panel, per-staff and per-bar settings).
4. Export (PDF page size and header, MIDI variant, MusicXML, project file).

**Behaviour**

- Keyboard first, with the shortcuts musicians expect: the shared keys (*Core and conventions* §7: Space play/stop, R record, left/right move the selection, up/down change the selected note's pitch, Ctrl/Cmd+Z undo), plus number keys for durations.
- The transport bar is always visible; no dialogs for everyday actions; undo for everything.
- Musician language everywhere: bars, voices, count-in, staff, not items, sessions or tracks-as-files.
- Every real-world state has a designed message, in the place *ui-conventions* §3.7 gives for its severity: no MIDI device, permission denied, Web MIDI not available (Safari, iOS: file import, editing and export still work), nothing recorded yet, clock lost during recording, MIDI device unplugged.
- Accessibility: visible keyboard focus, sufficient contrast, all controls reachable by keyboard.

**Acceptance test for the UI.** Two or three musicians who haven't seen the tool, one task without help: plug in, record 8 bars, fix one note, export a PDF. Target: under three minutes and no questions. Every hesitation is a UI bug.

## 6. Transcription: the decisions

Transcription runs **after recording stops** (and again whenever the user changes a setting). It is a pipeline:

`raw events → notes → time in beats → meter & bars → quantized notes → key → per-staff notation (clef, spelling, note values, ties, rests, beams, marks)`

### 6.1 Real time or after the fact: hybrid

- **Capture** is real-time and lossless.
- **Live view** is a piano roll (later: notation of completed bars).
- **Notation** is made after the fact, on the whole recording, because good decisions need context: key, clef and meter need the whole piece; a note's notated length depends on the next note.

### 6.2 Where the beat is (tempo and downbeat)

In order of preference:

1. **MIDI clock present** (24 pulses per quarter note). Count clock pulses; a note's position in beats is `pulses_before_it / 24`, plus interpolation between the two surrounding pulses. Do not derive positions from wall-clock time and BPM: clock jitters and tempo can drift. *Start* = bar 1, beat 1. *Continue* plus *Song Position Pointer* gives the position when the sequencer resumes mid-song. Tempo for display and export = moving average over the last 24 pulses, rounded to 0.1 BPM; write tempo changes only if the tempo moves more than 2 BPM for more than one bar.
2. **No clock, user sets BPM** and time signature. A count-in click (one bar) is played; bar 1 starts after the count-in. Positions = elapsed time × BPM / 60.
3. **Tap tempo** as a convenience for option 2.
4. *(Phase 3)* **Estimate tempo** from the note onsets (inter-onset-interval histogram / autocorrelation) and the downbeat from where the low drums and accents fall. Always show the estimate for the user to confirm.

Internal time unit: **ticks at 480 per quarter note** (the usual MIDI file resolution).

### 6.3 Time signature

Cannot be detected reliably, so the user decides, and the app offers a guess.

- Default **4/4**.
- Guess (phase 2): for candidate meters 4/4, 3/4, 6/8, 2/4, score how well kick/bass/accented onsets line up with each meter's strong beats, and how well the pattern repeats at the bar length. Show "This looks like 6/8 — switch?" only if one candidate clearly wins.
- Meter can change per bar range (user sets it).
- Compound meters (6/8, 9/8, 12/8): the beat is a dotted quarter; group and beam by dotted quarter; count "1 & a 2 & a".

### 6.4 Quantization

Grid inference (which grid per beat, below) is Score's own logic in `notation`; the snapping itself uses `core`'s quantize (*Core and conventions* §4.5).

Sequenced material is already on the grid; quantization mainly matters for playing by hand. Two separate steps: **onsets**, then **lengths**.

**Onsets**

- Grid per beat chosen from candidates: straight 16ths (default), straight 8ths, 8th-note triplets; 32nds and 16th triplets as options.
- Per beat, choose the candidate grid with the lowest cost: sum of squared distances of the onsets to their nearest grid point, plus a **complexity penalty** for triplets and finer grids (so a slightly late 16th is not written as a triplet). The user can force a grid per bar range.
- **Swing**: if off-beat 8ths (or 16ths) consistently land at 55–70% of the beat instead of 50%, write them straight and put "Swing" above the first bar with its percentage, and the preset name where it matches (*Core and conventions* §4.5). Don't write dotted rhythms.
- Notes whose onsets snap to the same grid point on one channel form a **chord**.
- Keep the raw timing on every note; quantizing never destroys data.

**Lengths (melodic channels).** The notated length runs from the onset to the "gap end" = the next onset on that channel, or the bar line if that comes first:

- held at least to the gap end → it fills the gap;
- held for at least 40% of the gap → it fills the gap (short gaps between legato notes are not written as rests);
- shorter → its own length rounded to the grid, the rest of the gap becomes rests.
- If the note fills the gap in notation but was actually held for less than 75% of it, mark it **staccato** (see §6.10) instead of writing a short note plus rest. Only for notated values of an 8th or longer (16th staccato is noise), and not when more than 80% of the staff's notes would get one (a sequencer gate setting, not articulation). Keep the thresholds configurable.

**Lengths (drum channels).** Drum machines send very short notes, so their MIDI length means nothing. A drum hit lasts until the next drum onset on that staff; if that gap is longer than a half note, write a quarter note and rests after it.

### 6.5 Note values, ties and rests (inside a bar)

Turn each length into notatable values, left to right, always taking the largest value that fits and is **properly aligned**:

- Allowed values (in 16ths): 16 (whole), 12 (dotted half), 8 (half), 6 (dotted quarter), 4 (quarter), 3 (dotted 8th), 2 (8th), 1 (16th). Triplet values when the grid is a triplet.
- Alignment rules in simple meters: a half note starts on beat 1 or 3; a quarter starts on a beat or on an 8th position; a dotted quarter starts on an 8th position; whole and dotted half only from beat 1. In compound meters a dotted quarter starts on a beat.
- What does not fit becomes several values joined by **ties**. Never tie across the middle of a 4/4 bar where a half note would hide beat 3.
- Notes held over a bar line are tied into the next bar.
- **Rests**: a completely empty bar gets a whole-bar rest (centred, any meter). Otherwise fill gaps with the largest rest that fits and starts on a multiple of its own length (half, quarter, 8th, 16th); no half rests in compound meters.
- Drum staves never use the dotted-half value.

### 6.6 Beams

Consecutive notes with flags (8ths and shorter) inside the same beat are beamed (in compound meters: inside the same dotted-quarter beat). 16ths next to each other get a second beam; a lone 16th inside a beamed group gets a short stub. Stem direction for a group: by majority of the notes in it.

### 6.7 Drum staves

Voices come from the device profile (General MIDI notes by default); the table below is Score's notation layer: staff position and notehead per voice.

- One percussion staff per drum voice source (port + channel; all its instruments together), percussion clef, single voice in the MVP (stems up).
- Default map (General MIDI note numbers), staff position given as steps above the bottom line (0 = bottom line, 1 = first space, …):

| Instrument | GM notes | Position | Notehead |
| --- | --- | --- | --- |
| Kick | 35, 36 | 1 (bottom space) | normal |
| Low/floor tom | 41, 43, 45 | 3 | normal |
| Clap | 39 | 4 | x |
| Snare | 38, 40 | 5 | normal |
| Rimshot / side stick | 37 | 5 | x |
| Mid tom | 47, 48 | 6 | normal |
| High tom | 50 | 7 | normal |
| Ride | 51, 59 | 8 (top line) | x |
| Hi-hat closed / pedal | 42, 44 | 9 (above staff) | x |
| Hi-hat open | 46 | 9 | x, with a small "o" above |
| Crash | 49, 57 | 10 | x |
| Anything else | — | 4 | normal |

- Which note is which voice is edited in Profiles (drum machines often deviate from GM); in Score the user edits only the notation layer (staff position, notehead) per voice.
- Ghost notes: velocity below 45 → notehead in parentheses.

### 6.8 Key and spelling

Key detection is `core`'s single implementation (*Core and conventions* §4.5): major/minor first, with an optional mode stage. Score writes the key signature from the major/minor result and shows a detected mode by name.

- **Detect** the key with the Krumhansl–Schmuckler method: build a histogram of the 12 pitch classes over all melodic channels, weighted by notated duration; correlate it with the 24 major/minor key profiles; take the best. Drums are excluded. Show the result with its runner-up ("A minor — or C major?") so the user can switch with one click.
- Modal material (Dorian, Phrygian…) usually comes out as its relative major/minor. That's acceptable: the key signature is the same; the user can rename it.
- **Spelling** follows the key: scale notes use the key's letters; chromatic notes use sharps in sharp keys and when the line goes up, flats in flat keys and when it goes down. Accidentals hold until the bar line; add cautionary accidentals only after a tie into a new bar.
- *(Phase 3)* Key changes: run detection on sliding 8-bar windows and propose a change only if it lasts at least 8 bars.

### 6.9 Clef (automatic, user can override)

Per staff, from the **median pitch** of its notes (MIDI note numbers, middle C = 60):

- median < 40 → bass clef with "8" below (sounds an octave lower than written);
- 40–54 → bass clef;
- 55–83 → treble clef;
- ≥ 84 → treble clef with "8" above.

Then a refinement: if the other clef (or octave clef) needs clearly fewer ledger lines over the whole part, choose that instead. If a part spans more than about 2.5 octaves with many notes at both ends (piano-like playing), propose a **grand staff** (part of the `notation` baseline, *Core and conventions* §11, because Practice needs it: split notes between the two staves at middle C, keeping chords together). No mid-piece clef changes in the MVP.

### 6.10 Dynamics, articulation and ornaments

| Feature | Feasibility | Method | Phase |
| --- | --- | --- | --- |
| Accents | Easy | Velocity ≥ max(100, staff median velocity + 12) → accent mark | 1 |
| Ghost notes (drums) | Easy | Velocity < 45 → parentheses | 1 |
| Staccato | Easy | Note fills its gap in notation but was held < 75% of it; 8th or longer; not if > 80% of the staff qualifies (§6.4) | 1 |
| Dynamics | Medium | Per staff, median velocity per bar mapped to levels (default: < 32 pp, < 52 p, < 72 mp, < 90 mf, < 108 f, else ff; configurable, since velocity ranges differ per instrument). Write a marking only when the level changes and stays changed for ≥ 2 bars. | 2 |
| Hairpins (cresc./dim.) | Medium | A steady velocity rise or fall over ≥ 4 notes and ≥ 20 velocity points | 2 |
| Slurs / legato | Medium | Consecutive notes that overlap (next note starts before the previous one ends) → slur over the run. This is also how synth slides/portamento usually arrive. | 2 |
| Tenuto | Medium | Held ≥ 95% of the gap in a part that is otherwise mostly staccato | 2 |
| Grace notes | Medium | A very short note (< a 32nd) ending at or just before another note on the same channel, not on the grid → grace note attached to the main note | 3 |
| Trills | Hard | ≥ 4 fast alternations between two pitches 1–2 semitones apart → trill on the first pitch over the total length | 3 |
| Mordents, turns, other ornaments | Not worth it | Too ambiguous; leave to the editor or MusicXML | — |

Everything here stays editable and can be switched off per staff.

### 6.11 Chord symbols (phase 2)

Chord symbols (Am7, F/C, Gsus4) above the top staff, derived from the melodic staves. Drawing them is easy; recognising them is the work.

- **Which staves count.** All melodic staves by default; per staff a checkbox "use for chords" (switch off a lead melody that would add passing notes).
- **Where chords change (segmentation).** Per bar, try three splits: whole bar, half bars, single beats. Score each split as how well each segment fits a chord template, minus a penalty per chord change; take the best. Harmonic rhythm in pop and electronic music is usually a half bar or longer, so the penalty should favour fewer changes.
- **What sounds in a segment.** A histogram of the 12 pitch classes, weighted by duration, with extra weight for notes on strong beats and less for short off-beat notes (likely passing notes). The **bass note** is the lowest pitch sounding at the segment start.
- **Templates:** major, minor, diminished, augmented, sus2, sus4, 6, m6, 7, maj7, m7, m7♭5, dim7, add9, 9. Pick the best match; on a near-tie prefer the simpler chord, then the one whose root is the bass note, then the one that fits the key.
- **Writing it.** Root spelled by the key (§6.8); a slash chord (C/E) when the bass is not the root; repeat a symbol only when it changes.
- Editable (type a symbol), and switchable off per score. Exported to MusicXML (`harmony`) and drawn by Verovio (MEI `harm`); written into the MIDI file as text events only.
- Style (Am7 vs A–7, Cmaj7 vs C△7) is a setting.

## 7. Architecture

All in the browser, in layers with clear data in between:

```
Web MIDI  ──► Capture ────────┐
MIDI file ──► MIDI import ────┴──► RawRecording ──► Transcription ◄── settings
                                                         │
MusicXML  ──► MusicXML import (phase 3) ─────────────► ScoreModel ◄── Editor (commands, undo/redo)
                                                         │
                    ┌────────────────────┬───────────────┴────────────────┐
                    ▼                    ▼                                ▼
              Engraving              Playback                          Export
         (MEI → Verovio → SVG)   (Web Audio / MIDI out)   (PDF, MIDI, MusicXML, project)
```

**Data model (sketch)**

```ts
// Raw input: live capture and imported MIDI files both become this
RawRecording {
  source: "live" | "midifile"
  events: {t: number /* ms (live) or ticks (file) */, bytes: number[]}[]
  timing: {clock: boolean, ppq?: number, tempoMap?: {at, bpm}[], meterMap?: {at, meter}[], keyMap?: {at, fifths, mode}[]}
}

// Notation: shaped after MusicXML/MEI from day one (see 7.1)
ScoreModel {
  schemaVersion: number                 // a project of another version is not loaded
  meta: {title, composer?, pageSize: "A4" | "Letter", chordStyle}
  measures: {meter, key?, tempo?, barline?, repeat?, ending?, grid?, edited?: boolean}[]   // global per bar; repeats unused until phase 3
  parts: Part[]
  harmony: {measure, at: Fraction, symbol: ChordSymbol, extras?: Extra[]}[]                  // chord symbols, phase 2
}
Part  { id, name, abbr, port?, channel?, drum: boolean, drumNotation?, transpose?, staves: Staff[], extras?: Extra[] }  // 1 staff now, 2 for grand staff
Staff { id, clefs: {measure, at: Fraction, clef}[], measures: {voices: Voice[], extras?: Extra[]}[] }       // 1 voice now, more later
Voice { events: Event[] }
Event = Note | Chord | Rest  // Chord { notes: Note[] } shares one duration; Rest { measureRest?: boolean }; each with
  { id, at: Fraction /* exact position in the bar */, dur: {base, dots, tuplet?: {actual, normal, group}},
    grace?: boolean, tieToNext?: boolean, marks: Mark[], slurs?: string[], dynamic?: string,
    source?: {tOn, tOff} /* link to raw notes */, extras?: Extra[] }
Note  { pitch, spelling: {step, alter, octave}, vel, head? }
Extra { format: "musicxml", element: string, xml: string }   // imported content the model doesn't understand yet
```

- The **ScoreModel** is the single source of truth after transcription. The renderer, playback and all exports read from it.
- Edits are commands on the model (for undo/redo); a manual edit marks that bar as "edited" (`measures[i].edited`) so re-transcribing a range can protect it. Undo/redo keeps model snapshots (structural sharing is not needed at the sizes in §3).
- `measures[i].tempo` is set only where the tempo changes (bar 1 always has one).
- **Engraving**: convert the ScoreModel to MEI and hand it to Verovio (§8), which does the layout, pagination and SVG. Use the ScoreModel ids as MEI `xml:id`s; Verovio carries them into the SVG, so a click on the drawing maps straight back to a note.
- **MusicXML export** is generated from the ScoreModel directly (Verovio exports MEI, not MusicXML).
- Transcription is pure functions (raw recording + settings → ScoreModel), so it can be unit-tested with fixture files and run in a Web Worker.

### 7.1 Ready for MusicXML from day one

MusicXML import arrives in phase 3, but the architecture is built for it from the start, so phase 3 adds an importer and features, not a rewrite.

- **Model hierarchy matches MusicXML:** part → staff → measure → voice → event, with global per-measure attributes (meter, key, tempo, barlines, repeats) kept apart. The MVP fills one staff and one voice per part, but all code loops over arrays and never assumes "one".
- **Exact positions:** positions and durations are fractions of a whole note, not 16th-steps, so triplets, tuplets and grace notes fit later without changing types.
- **Extras:** imported content the model doesn't support yet is kept as opaque `Extra` items attached to the nearest element, written back on MusicXML export, shown with a "not editable" badge, and listed in the import report. Deleting the element deletes its extras. Each later phase can turn an extra into a real feature without touching the importer's structure.
- **Adapters:** every source and target sits behind an interface. Sources produce either a RawRecording (live capture, MIDI file) or a ScoreModel (MusicXML). Transcription only ever reads a RawRecording. Engraving, playback, editing and all exports only ever read the ScoreModel, never raw input or MusicXML. Engraving sits behind its own small interface: ScoreModel + page settings in; SVG pages, a click-to-element-id mapping and a playback timemap out. Verovio is the only implementation, but nothing outside this module imports Verovio or uses MEI, so the engraver can be replaced (licence, size or quality reasons) without touching the rest of the app.
- **Export first, import as its mirror:** MusicXML export (phase 2) is written against the full hierarchy, so the phase-3 importer is its counterpart. From phase 2 on, round-trip tests check that model → MusicXML → model is lossless for everything the model supports.
- **Schema version:** saved projects carry a schema version. The model grows freely in each phase; a project saved with another version is not loaded, with a clear message (no migrations, no backward compatibility).
- **Capabilities list:** one place in the code that lists which notation features the model, editor, playback and each exporter support. The import report and the "not editable" badges read from it.

## 8. Technology

Repository layout, package rules, licences and hosting for all tools: *Core and conventions* §3, §6 and §8.

**Uses from core**

- **`core`:** MIDI (several inputs, clock), timeline and scheduled output, raw recording, lossless MIDI file read/write, key detection, quantize and swing, built-in sound, metronome and count-in, storage, files and the shared shelf (put a score's MIDI on it; open MIDI files from it).
- **`notation`:** the score model, transcription, engraving (Verovio) and MusicXML, shared with Practice.
- **`ui`:** piano roll (live view), channel panel, device picker, transport.
- **Profiles:** voices and names per device.
- **Own (`apps/score`):** the score view and editor, PDF export, the Score screens.

| Need | Choice | Notes |
| --- | --- | --- |
| Language / build | TypeScript, Vite | Static output |
| Hosting | Cloudflare, static assets only (§8.1) | Must be HTTPS: browsers only offer MIDI on secure pages |
| MIDI in/out | Web MIDI API | Permission prompt in Chrome and Firefox |
| Engraving | **Verovio** (WebAssembly toolkit, npm `verovio`) | Professional layout, pagination, SVG output, page width/height options for A4/Letter, a timemap for cursor sync, basic MIDI output. Licence: LGPL-3.0 — compatible with an MIT project when shipped as a separate, unmodified file with its licence notice (§8.1). |
| MIDI file reading and writing | `core`'s lossless reader and writer (*Core and conventions* §3) | From the ScoreModel, not via Verovio, to get track names and both variants |
| Playback | Own Web Audio synth (oscillators + noise) + Web MIDI out | No samples, no runtime downloads; `smplr` was rejected because it loads samples from a CDN |
| PDF | Render each Verovio page to SVG, then `svg2pdf.js` + `jsPDF` | Check that the music font's glyphs end up embedded or as paths |
| Storage | IndexedDB (auto-save), JSON download/upload |  |

**Import.** MIDI files through `core`'s reader (tempo map, meters, track names). MusicXML: an own parser on the browser's DOMParser (plus JSZip for `.mxl`) that maps into the ScoreModel; Verovio can render a MusicXML file directly, which is a useful visual reference when testing the importer.

### 8.1 Verovio and licences

Repository, hosting, licences and free-plan safeguards for all tools: *Core and conventions* §2, §6 and §8. Score-specific:

- Verovio is **LGPL-3.0**, not MIT. Allowed in an MIT project when it stays a separate, unmodified, replaceable file (the WASM toolkit loaded at runtime from `public/`, not merged into the app bundle), with its licence text and a link to its source in the repo and in the app's "About" screen. The repo must not present Verovio as MIT. **No Verovio forks or patches:** released versions only; bugs and missing features are reported or contributed upstream, or worked around in our own code (e.g. in the MEI we generate).
- CI checks the Verovio WASM against the 25 MiB file limit.

**Alternatives considered**

- **VexFlow**: good drawing primitives, but layout, line breaks and pagination are left to you — too much work for print output.
- **abcjs**: very quick to start, text-based editing, playback built in; weaker multi-staff engraving and page control.
- **OpenSheetMusicDisplay**: displays MusicXML well (built on VexFlow), but is a viewer — editing and pagination control are limited.

## 9. Constraints and risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| No Web MIDI in Safari / on iOS | Tool doesn't work there | State "Chrome, Edge or Firefox on desktop" on the start page; detect and explain. A third-party Safari extension exists on macOS but don't depend on it. MIDI file import, editing and export still work in Safari. |
| Firefox gates Web MIDI behind a "site permission add-on" prompt | Users think it failed | The connect screen says what the prompt is before MIDI is requested |
| No MIDI clock and inaccurate playing | Wrong bars, messy rhythms | Count-in + BPM by default; quantization with complexity penalty; per-bar grid override; raw data kept for re-transcribing |
| Hand-played polyphony on one channel (e.g. piano with independent lines) | Unreadable chords and ties | MVP: chords + length rule. Phase 3: split into two voices per staff / grand staff |
| Editing grows into a full score editor | Scope explosion | Fixed MVP edit set (§5.5); MusicXML for everything else |
| Velocity ranges differ per instrument | Wrong dynamics/accents | Accents relative to the staff median; dynamics thresholds configurable per staff |
| Drum machines using non-GM notes | Drums on wrong lines | Device profiles (General MIDI by default), corrected in Profiles |
| PDF fonts/glyphs | Broken symbols in PDF | Test the export early (phase 0 spike) |
| MusicXML import needs more than the model, editor and playback support | Data loss on round trips, or a rewrite in phase 3 | MusicXML-shaped model from day one; unsupported content kept as extras and re-exported; import report; round-trip tests from phase 2 (§7.1) |
| Chord recognition is ambiguous (C6 vs Am7, passing notes) | Wrong chord symbols | Bass note and key as tie-breakers; simpler chord wins near-ties; per-staff opt-out; one-click edit; can be switched off |

## 10. Phasing

**Phase 0 — spike (about a week).** Web MIDI capture to a raw log; a hand-written MEI file with one melodic staff and one drum staff rendered by Verovio; that page exported to an A4 PDF. Goal: prove the three risky integrations.

**Phase 1 — MVP.**

- Capture with MIDI clock, or BPM + count-in; channel panel with device, names and drum checkbox (voices from profiles).
- Live piano roll.
- After-the-fact transcription: straight 16th grid, length rules, note values/ties/rests, beams, key detection + spelling, automatic clef, drum staves, accents, ghost notes, staccato.
- Score view (page + scroll), playback (built-in sounds + MIDI out) with cursor.
- MIDI file import (§5.8). Export PDF (A4/Letter) and MIDI (both variants); project save/load. ScoreModel built to §7.1 from the start.
- Core editing set (§5.5, phase 1 list) with undo/redo.

**Phase 2.**

- Rest of the editing set (§5.5, phase 2 list).
- MusicXML export.
- Chord symbols (§6.11); triplets and swing; per-bar grid; time signature guess; dynamics, hairpins, slurs, tenuto.
- Live notation of completed bars.

**Phase 3.**

- MusicXML import, supported subset with import report (§5.8); tempo estimation without clock; key changes; two voices per staff; grace notes and trills; tempo changes.

## 11. Testing and acceptance

- **Fixture recordings** (MIDI files, plus raw event logs for the live-capture cases; kept in the repo) with a hand-checked expected ScoreModel for each:
  1. 4/4 drum loop, 2 bars, GM notes, with ghost notes and open hi-hat;
  2. 16th-note bassline with accents and overlapping (sliding) notes;
  3. four-note chord pad with long tied notes across bar lines;
  4. a 6/8 melody;
  5. a melody played by hand with swing and timing errors;
  6. a recording without clock (BPM + count-in).
- Unit tests for the length rule, note-value splitting, rests, beaming, key detection, clef choice and chord recognition. From phase 2: round-trip tests (model → MusicXML → model must be lossless); from phase 3: a set of MusicXML files from MuseScore and other editors, checked against their expected import report.
- Visual check: render each fixture to PDF and compare with a reference image.
- **Acceptance for the MVP**: fixtures 1–4 transcribe to the expected notation with no manual edits; a 32-bar, 4-staff recording renders in under 2 seconds on a normal laptop; the PDF prints correctly on A4 and Letter; the exported MIDI file re-imports into a DAW with correct tracks, tempo and meter.

## 12. Open questions

Each has a proposed answer that the build follows until decided otherwise.

- Record and notate CC data too (e.g. sustain pedal as pedal marks, filter movements as text)? Proposed: store it always (the raw recording already does), notate only the sustain pedal, in phase 3.
- Maximum recording length? Proposed: 30 minutes; recording stops with a message after that. The capture requirement (§5.1) is tested at 15 minutes.
- Should a project hold several takes that can be compared? Proposed: no; one take per project. Saving a project file per take covers it for now.

## 13. Prior art and references

No open-source tool found (December 2026) that does the whole job: live MIDI from a sequencer → one staff per channel, drum staves, editing, PDF/MIDI export, in the browser. Parts exist; use them as references or, where the licence allows, as dependencies. Check every licence before copying code (§8.1).

| Project | What it is | Relevance | Licence |
| --- | --- | --- | --- |
| **music21j** | JavaScript version of the music21 toolkit: score model (streams), rendering via VexFlow, MIDI playback, Web MIDI connection to devices, music theory and analysis modules | Closest browser toolkit. Candidate source for key analysis, pitch spelling and theory helpers (MIT-compatible). Not used as our score model or renderer: it brings its own model and VexFlow, and its author warns the API still changes between releases (pin a version if used). | BSD-3-Clause |
| **music21** (Python) | Mature musicology toolkit: MIDI import with quantization, key analysis, MusicXML output | Reference implementation for quantization, key finding and MusicXML structure; not usable in the browser | BSD-3-Clause |
| **partitura** (Python) | Loads MusicXML, MEI, MIDI; pitch spelling, key identification, voice separation | Reference for spelling and for phase-3 voice separation | Check before reuse |
| **midi2abc** (abcMIDI) | Command-line MIDI → ABC converter; picks the key with the fewest accidentals when the file has none | Simple fallback idea next to Krumhansl–Schmuckler; read, don't copy | GPL (not MIT-compatible) |
| **MuseScore** | Desktop notation editor; MIDI file import with quantization, note entry from a MIDI keyboard | The editor users hand off to via MusicXML; not a live multi-channel recorder | GPL |
| **Rosegarden** | Linux desktop sequencer that records MIDI and shows notation | Closest in spirit, but a full desktop sequencer | GPL |
| **Music Moose** | Small React + VexFlow + Web MIDI demo drawing incoming notes on a staff | Shows the live-input idea; no rhythm, one staff, no export | Check |
| **AnalyticPiano** | Music-theory practice app: MIDI keyboard in, staff notation out | Teaching tool, needs a Python/Postgres server | Check |
| **Soundslice** (commercial) | Sheet-music platform with MIDI listening, notation editor, practice tools | Benchmark for user experience | Proprietary |

Research on turning hand-played MIDI into scores (performance-MIDI-to-score, increasingly with transformer models) is the state of the art for unquantized playing. Out of scope for this tool, but the place to look if hand-played transcription quality becomes the bottleneck.
