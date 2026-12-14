# Analyzer — Proposal

Dec 11, 2026 · Build baseline

*A browser tool that listens to MIDI and shows, live and at a glance, what is being played: tempo, key, chords, timing and groove. The Analyzer tool of Miditools. Shared conventions: see* Miditools — Core and conventions.

## 1. Summary

The Analyzer listens to one or more MIDI inputs at once (hardware sequencers, drum machines, keyboards, a DAW) or plays back a MIDI file, and analyses the music while it plays. The screen has a **piano roll at the bottom** and a **dashboard of cards above it**. Each card answers one musician question: what tempo, what key, what chord, which notes, am I in time, how does it groove, what repeats. The user arranges the dashboard: drag, resize and remove cards, and drag new ones in from a card library on the right.

It builds on the shared packages (*Core and conventions* §3) and adds a real-time analysis engine and the dashboard. Everything ships in **one release**.

## 2. Goals and non-goals

**Goals**

- Show what is being played, live, so a musician understands it in one glance.
- Be extremely intuitive and visual: big readouts, pictures instead of tables, uncertainty shown honestly.
- Let users shape their own dashboard and switch views with one click.
- Work with any MIDI gear out of the box (General MIDI naming), adjustable per channel.
- Keep a full log of the session that can be exported and revisited.
- Run entirely in the browser: no backend, no account.

**Non-goals**

- No notation (that's Score) and no editing of the music. No compare mode (two sessions or takes side by side).
- No audio input; MIDI only.
- No generating or suggesting music.
- No mobile support: browser MIDI access is missing on iOS (*Core and conventions* §7).

## 3. Users and setting

Musicians with hardware synths, drum machines or keyboards who want to understand what they or their machines play: checking the key before adding a part, seeing how a groove swings, seeing how tight one take is and how a groove has changed between takes, learning why a progression works, or debugging gear that doesn't respond. Typical sessions: a few minutes to an hour, 1–8 channels, mostly electronic, pop and jazz idioms.

## 4. Uses from core

- **`core`:** MIDI (several inputs, clock), timeline, raw recording, MIDI file import, timing and clock statistics, verdict scale, key, chords, spelling and swing, precision and setups, built-in sound, storage and the shared shelf.
- **`ui`:** piano roll (read-only mode), timing visuals ("In time?" and groove strip, shared with Practice and Timing), channel panel, device picker.
- **Profiles:** channel, drum and CC names (§9).
- **Own (`apps/analyzer`):** the streaming analysis engine, dashboard and cards, the "describe it" card, markers, event-log export.

## 5. Screen layout

- **Top bar**: input ports and their status, clock source and MIDI clock status, analysis window switch (last 4 bars / last 16 bars / whole take), bar position, record / play / stop, open file, export.
- **Dashboard**: a grid of cards (§7). Default layout leads with three large readouts: Tempo, Key, Chord now.
- **Card library bar** (right, collapsible): every card not on the dashboard, with a small preview; drag one onto the grid to add it.
- **Piano roll** (bottom, height adjustable): one lane per channel, chord names above each bar, playhead, off-key notes highlighted. Linked to the cards (§10).

## 6. Analysis engine

The engine turns the incoming stream into numbers the cards display. It is separate from the UI and runs in a **Web Worker**, so drawing never stutters.

**Principles**

- **Rolling windows**: every metric is computed for the selected window (last 4 bars, last 16 bars, whole take). Windows are measured in bars when timing is known, otherwise in seconds.
- **Update rate**: results about 10 times a second; chord and key decisions per beat.
- **Stable readouts**: smoothing plus hysteresis, so a value only changes when the new one is clearly better for a while (e.g. the key changes only after the new key wins for at least 2 bars).
- **Confidence everywhere**: each result carries a confidence 0–1. Cards show it visually: solid when confident, faded when not, and the runner-up where useful.
- **Same results live and from a file**: a MIDI file is analysed by streaming it through the same engine at playback speed, or instantly for the whole-session view.

**Metrics**

| Metric | How |
| --- | --- |
| Tempo | From MIDI clock (24 pulses per quarter, moving average). Without clock: estimated from note onsets (inter-onset histogram and autocorrelation), shown with confidence. Tempo drift over time is kept for the stability graph. |
| Beat grid | From clock (Start/Song Position) or from the estimated tempo plus the first strong downbeat; needed for all timing metrics. |
| Key and mode | `core`'s key detection (*Core and conventions* §4.5): Krumhansl–Schmuckler on a pitch-class histogram weighted by duration (major/minor), then the optional mode stage (Dorian, Phrygian, Lydian, Mixolydian, Aeolian, Locrian, harmonic minor). The Analyzer always runs the mode stage. Best and runner-up with confidence. Drums excluded. |
| Chords | Same recognition as Score: segment per beat / half bar / bar, match chord templates, bass note for inversions; plus Roman numerals relative to the current key. About one beat behind live. |
| Note histogram | Pitch classes weighted by duration, per channel or all. |
| Outside the key | Share of notes (by count and by duration) outside the detected scale, and which notes. |
| Timing deviation | Per note: distance to the nearest grid position, in ms and as % of a 16th. Per voice: average (push/pull: ahead or behind) and spread (tightness). |
| Swing | Position of off-beat 8ths/16ths as % of the beat (50% = straight), per voice. |
| Flams | Two hits on the same or related drum voices within roughly 10–40 ms. |
| Groove per step | Per drum voice and 16th step: average velocity and average timing offset over the window. |
| Repetition | Similarity between bars (notes compared per step); the shortest repeating length is the loop length; % identical. Chord cycle length from the progression. |
| Density, range, polyphony | Notes per bar, lowest/highest note, maximum notes at once, per channel. |
| Velocity | Distribution per voice; how dynamic vs flat the playing is. |
| Clock stability | Clock jitter as *Core and conventions* §4.4 defines it (P99 of phase residuals after a line fit; the live row), tempo drift, and interval spread as extra information. |
| Activity | Messages per second per channel and per type (notes, CC, clock, other). |

### 6.1 Several MIDI inputs

Several inputs at once, with a voice identified by port + channel (*Core and conventions* §4.1). Analyzer specifics:

- Default lane names include the port ("TR-8S · ch 10").
- **One clock source**: if several ports send MIDI clock, the user picks one in the top bar (default: the first port that sends clock); clock from the others is logged but ignored for timing.
- A port that disconnects is shown as such; the others keep running, and the port rejoins when reconnected.

## 7. Cards

Every card answers one question, works at every size it allows, and has a small view switch in its header. Default layout cards are marked ★.

| Card | Shows | View options |
| --- | --- | --- |
| ★ Tempo | Big BPM, source (clock/estimate), stability sparkline | Sparkline: tempo / clock jitter |
| ★ Key | Big key and mode, confidence bar, runner-up | Mode names / major-minor only |
| ★ Chord now | Current chord big, last 4 chords with Roman numerals | Symbols / Roman numerals / both |
| ★ Which notes? | Circle of fifths weighted by use, scale notes vs outside notes, % outside the key, buttons to highlight outside notes in the roll | Note names / intervals from the tonic / scale degrees / both; circle of fifths / chromatic circle; all channels / one channel |
| ★ In time? | Push/pull per voice (ahead/behind), tightness, swing, flam count, clock jitter | ms / % of a 16th |
| ★ How does it groove? | 16-step strip per drum voice: velocity and timing offset per step | Velocity / timing / both |
| ★ What repeats? | Loop length, % identical, chord cycle, density/range/polyphony per channel | Bars / similarity map |
| Chord progression | Timeline of chords over the window, with Roman numerals | Symbols / numerals |
| Velocity | Distribution per voice | Histogram / over time |
| Describe it | One line in musician language summarising what plays (§8) | Short / detailed |
| MIDI activity | 16 channel lights flashing by message type, messages per second, counters for notes / CC / clock / SysEx | Lights / sparklines |
| Markers | Timeline of markers with notes; click to jump | — |

Cards declare their minimum and maximum grid size; at small sizes they show only the main number or picture, at large sizes the detail. Every card is tested at its smallest and largest size.

## 8. "Describe it" card

Turns detected features into one line, rule-based (no AI), e.g. *"Four-on-the-floor kick, offbeat hats with 58% swing, bass laid back 11 ms, chords i–VI–III–VII in A minor, 2-bar loop."*

- Built from fragments, each tied to one detection and its confidence. A fragment only appears when its detection is confident; below the threshold the card says less rather than something wrong.
- Fragments for: kick pattern (four-on-the-floor, broken, half-time), hat placement and swing, snare/clap position and ghost notes, bass timing, harmony (key, progression, numerals), loop length, density changes, tempo source.
- "Detailed" view lists every fragment with its confidence.

## 9. Channel naming: profiles

- Names come from the device's profile (*Profiles — Proposal*) when the user picks a device for a port and channel, or the device is recognised by its port name; otherwise from the built-in General MIDI profile: drum notes on channel 10, standard controller names, and instrument names from program changes when the gear sends them.
- A channel name for this session ("Bass") is set in the channel panel (from `ui`) and saved with the Analyzer's session. Voice display names belong to the device profile and are changed in Profiles, through the panel's "open in Profiles" link, so every tool sees them.

## 10. Dashboard mechanics

- **Grid**: cards snap to a column grid; drag to move, drag the corner to resize, a close button to remove (the card returns to the library).
- **Card library bar** on the right: drag a card onto the grid, or click to add it at the first free spot.
- **Keyboard**: every card can be focused, moved (arrow keys) and resized (Shift + arrows) without a mouse; the library is reachable by keyboard too.
- **Starting layouts**: Groove (timing and drum cards), Harmony (key, chords, notes), Live (big readouts only), plus Reset. A user layout can be saved under a name.
- **Persistence**: the layout and per-card view options are saved in browser storage and in the project file.
- **Linking**: cards and the piano roll highlight each other. Clicking "F♯ × 6" in Which notes? lights those notes in the roll; hovering a groove step highlights its hits; hovering a chord highlights its bar.
- Library: gridstack.js (MIT) or an own CSS-grid implementation; decide in the shared spike (*Core and conventions* §10).

## 11. Markers

- Press **M** (or the marker button) during a session to drop a marker at the current bar; optionally type a short note. Markers come from the computer keyboard only, not from MIDI messages. Space stays play/stop, as in Score and most music software.
- Each marker stores a **snapshot of the analysis** at that moment (all metrics and their confidence), so it can be reopened later exactly as it was.
- The Markers card shows them on a timeline; click one to jump the piano roll and dashboard to that moment.
- Markers are saved in the project file and included in exports.

## 12. Event log and export

- **Always recording**: every incoming message is kept with its timestamp in the background (the raw recording from `core`), whether or not a card shows it. Limit: a session of at least 60 minutes without slowing down.
- **Export**: the session as a MIDI file; the event log as midicsv-style CSV; the analysis results (per bar) as CSV/JSON; markers with their snapshots; a PNG snapshot of the dashboard.
- **Shared shelf** (*Core and conventions* §4.7): the session, or the range between two markers, can be put on the shelf as a MIDI file, for Score or the Toolbox; MIDI files on the shelf open here for analysis.
- **Project file** (`.mtproj`, *Core and conventions* §5.2): raw recording, channel settings, layout, markers. Auto-save to browser storage, plus download/upload. A project or MIDI file can be reopened and analysed again.

## 13. UI and design principles

Per *Core and conventions* §7 (dark studio variant), plus:

- **One glance**: three big readouts first; every other card is one question with one picture.
- **Pictures over tables**: circles, strips, bars and sparklines; numbers in a monospaced font.
- **Uncertainty visible**: faded when unsure, runner-up shown; never a confident wrong answer.
- **Analyzer states**: no clock (tempo estimated), nothing playing yet.
- A visual mockup of the live dashboard exists as a reference (dark theme, three readouts, four question cards, piano roll).

## 14. Technology

Per *Core and conventions* §3–§8. Analyzer specifics: analysis in a Web Worker; piano roll and fast-changing visuals on `<canvas>`, cards in SVG/HTML; dashboard grid with gridstack.js (MIT) or an own implementation; no Verovio or PDF libraries.

## 15. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Timing precision differs per browser (Firefox deliberately makes timers less precise) | Flam, push/pull and jitter figures blurred | Precision floor from `core`'s self-test (*Core and conventions* §4.3); cards show *can't tell* when precision is too low for ms figures |
| Ambiguous material (sparse bassline, modal music) | Wrong key/chord readouts | Confidence and runner-up always visible; hysteresis; per-channel "use for harmony" switch |
| Tempo estimation without clock | Wrong grid, so all timing metrics wrong | Prefer clock; show the estimate's confidence; tap tempo to correct |
| Many cards updating live | Stuttering | Worker for analysis, canvas for fast visuals, \~10 updates/s, only visible cards render |

**Additions to the shared spike** (*Core and conventions* §10): prototype the grid with drag, resize and drag-in from the library bar (gridstack vs own); stream a MIDI file through the worker engine at 10 updates/s.

## 16. Testing and acceptance

**Test material** (*Core and conventions* §5.5, §9). The fixtures are rendered up front by a MIDI engine that knows what it intended, so each file comes with its ground truth: a `<case>.mid` plus a `<case>.expected.json` (tempo, meter, key and mode, chords with numerals, loop length, per-voice swing and timing offsets, flams, off-key notes, each with a tolerance). Human timing (laid-back voices, spread, flams) is added afterwards with known, recorded offsets. The files are copied into `tests/fixtures/`; Miditools never depends on the engine that made them. During the build, Claude Code plays them through the built-in demo sequencer, so the live path is tested without hardware.

- **Fixture files** (MIDI) with known answers: straight and swung drum loops at known swing %, a bassline laid back by a known number of ms, flams at known spacing, progressions in major, minor and a mode, a 2-bar loop with a variation in bar 8, a file without clock where tempo must be estimated.
- Unit tests per metric against those fixtures (tolerances stated per metric); tests for hysteresis (readouts don't flicker on a constant input).
- Every card rendered at its smallest and largest size, with and without data, in each view option. After the build, the structured card-by-card test with real gear (*Core and conventions* §9).
- **Usability test**: two or three musicians who haven't seen the tool, without help: connect gear, tell the key and tempo, find out which voice plays behind the beat, rearrange the dashboard, export the session. Target: under five minutes and no questions.

## 17. Desktop app (later)

See *Core and conventions* §12. Native MIDI timestamps make the millisecond figures (flams, push/pull, jitter) trustworthy on every system; no changes to the Analyzer itself.
