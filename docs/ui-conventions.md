# Miditools — UI conventions

Dec 14, 2026 · Build baseline

*How every Miditools tool looks, reads and behaves, so the seven tools feel like one product. This spec extends* Miditools — Core and conventions *(§7 Design) and* `DESIGN.md`*; where they disagree, §10 lists the conflict and the Core spec wins until the PM settles it. The appendix holds the inventory of what each tool does today and the screenshots it is based on (`docs/ui-conventions/`).*

Two users decide every rule here:

- **First visit, hobby musician:** has a keyboard or drum machine, has never heard of SysEx, clock or loopback, reads no docs, and must get a first useful result in under a minute.
- **Returning producer:** owns several devices, comes back often, wants keys, dense information on demand and no hand-holding once set up.

Where they conflict: simple by default, power one step away (one click, one key or one popover), and never a feature only a power user can find.

## 1. Principles

1. **One shell.** Every tool has the same app bar, tool bar, panels and status bar in the same places (§2). A user who knows one tool knows where things are in all seven.
2. **A result before a setup.** The empty main area of every tool offers a zero-setup start: a demo device or a file. MIDI permission, ports and settings come after the first result, never before it.
3. **Say it once, the same way.** One label per action across the site ("Use MIDI devices", "Open…", "Export", "Put on shelf"), one name per concept (§7), one place per control.
4. **Simple by default, power one step away.** A tool bar shows what the task needs right now; everything else is in one popover or panel, reachable by keyboard, and listed in the shortcut overlay.
5. **The keyboard works everywhere.** The same keys do the same thing in every tool (§5); every control is reachable by Tab, has a visible focus ring, and shows its key in its tooltip.
6. **States are designed, not left blank.** Empty, waiting, error and "nothing coming in" each have a message that says what is happening and what to do next, in one of three places by severity (§3.7).
7. **Musician words, short sentences.** No jargon without a one-line explanation; British spelling; sentence case; numbers with units.
8. **Share before copying.** A pattern used by two tools lives in `packages/ui`; a tool's copy of a shared pattern is a defect to remove (§9).

## 2. App shell

### 2.1 Layout

Every tool page is one grid of five regions. Score is the reference for structure; the other tools fill the same regions.

```
┌ app bar (40px) ──────────────────────────────────────────────────────────────────────────────────┐
│ Miditools / Score ▾   MIDI to editable notation          [view nav]   ● Demo sequencer ▾   ?    │
├ tool bar (44px, one row at ≥1280px) ────────────────────────────────────────────────────────────┤
│ ● ▶ ■ ⇄ │ 1:1 │ Clock 120.0  BPM [120] Tap  4/4 │ Metronome  Count-in │ …tool… ├ Undo Redo │ Open… Export ⚙ │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ notice bar (only when there is a notice; one line; dismissible)                                  │
├ left panel (240px) ─┬ main area ───────────────────────────────────────┬ right panel (280px) ─────┤
│ ‹ Voices            │                                                  │ Selection             › │
│ sources, lists,     │  the tool's work surface: score, dashboard,      │ inspector, options,       │
│ navigation          │  falling notes, report, table                    │ results                   │
│                     │  empty → start card (§3.8)                       │                           │
├ status bar (28px) ──┴──────────────────────────────────────────────────┴───────────────────────────┤
│ Input: Demo sequencer · 3 bars · 4 staves   Recorded 5 s. Transcribed 3 bars.    Space play  R record  ? keys │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Regions a tool doesn't need are left out, never left empty: Librarian has no left or right panel; Profiles has no right panel; Timing and Profiles have no transport.
- Nothing scrolls but the main area and the panels. The app bar, tool bar and status bar stay put.
- Page `<title>`: `<Tool> · Miditools`; for a sub-page `<Page> · <Tool> · Miditools` (Librarian's "Library", a Profiles device).

### 2.2 App bar

Left to right:

| Part | Rule | Exact text |
| --- | --- | --- |
| Product link | Link to `/`, `--text-dim`, `--fs-label` | `Miditools` |
| Separator | `/` in `--text-dim` | |
| Tool switcher | The tool name as a menu button (`<button aria-haspopup="menu">`), `--fs-title`, weight 600, with a ▾. It is the page's `<h1>`. | `Score ▾` |
| Tagline | Core §2's one-liner, `--text-dim`; hidden below 1100px | `MIDI to editable notation` |
| Spacer | | |
| View nav | Only for tools with several pages: links with `aria-current="page"` (Librarian and Profiles are the reference) | `Devices` `Library`; `All devices` `My devices`; Practice `Practise` `Progress`; Timing has none (its tests are the left panel) |
| MIDI chip | §3.2. Live tools only (Score, Analyzer, Practice, Timing, Librarian; Profiles on device pages; Toolbox, whose chip reads `No MIDI device` until a port is picked) | `● Demo sequencer` |
| Help | `?` icon button, `aria-label="Keys and help"`, opens the shortcut overlay (§5.3) | `?` |

**Tool switcher menu** (shared component, §9): opens on click, Enter, Space or ↓; ↑/↓ move, Enter opens, Esc closes. One row per tool, in Core §2 order: name (bold) and one-liner (dim); the current tool is marked `aria-current` and not a link. Last row: `All tools` → `/`. Switching opens the tool in the same tab; a tool with unsaved work (a take not yet kept, a running test, a restore in progress) asks first with the browser's `beforeunload` prompt, except during a restore, where the links are disabled as Librarian does now.

### 2.3 Tool bar

- One row at 1280px and wider. Below that it may wrap to two rows; below 1100px the panels become tabs (§2.5).
- **Fixed group order**, groups split by a 1px `--line` separator, left to right:
  1. Transport (§3.4)
  2. Position and clock: position readout, clock pill, BPM, Tap, meter (§3.3)
  3. Practice aids: Metronome, Count-in (§3.3)
  4. Tool-specific controls (at most 5)
  5. Spacer
  6. Undo, Redo (editing tools only)
  7. `Open…`, `Export` (§3.5), then `⚙` tool settings popover
- **At most 12 visible controls**, counting a segmented control as one. Whatever doesn't fit goes into the `⚙` popover (`aria-label="<Tool> settings"`), which lists every setting with its label and key. MIDI ports are not in the tool bar: they are in the MIDI chip's popover (§3.2), except Timing, whose ports are what is being tested (§8.4).

### 2.4 Side panels

| Side | Role | Examples |
| --- | --- | --- |
| Left | What you work **from**: sources, lists, navigation | Score voices, Toolbox files and recipes, Timing tests, Profiles filters and sections |
| Right | What you work **on**: inspector, options, results | Score selection and settings, Toolbox operations and history, Timing report, Practice take, Analyzer card library |

- Widths: left `--panel-left` (240px), right `--panel-right` (280px); a results panel with charts may use `--panel-right-wide` (320px: Timing report, Practice take).
- Each panel has a header row: title (`--fs-title`) and a collapse button at its outer edge (`‹` on the left panel, `›` on the right; `aria-expanded`; `aria-label="Hide <title>"` / `"Show <title>"`). Collapsed, the panel becomes a 28px strip with the vertical title, which expands it on click. Analyzer's `Cards ›` button is the reference.
- Keys: `[` toggles the left panel, `]` the right panel (§5).
- Collapsed state is kept per tool in `localStorage` (`miditools.<tool>.panels`).
- A panel's content can switch (Score's inspector shows Selection, Shelf or About): the header title says which, and `Esc` returns to the default view.

### 2.5 Narrow windows

Below 1100px the three columns become tabs above the main area, named after the panel titles (`Voices | Score | Selection`); Toolbox's `Files | Editor | Operations` is the reference. Below 1000px the tagline and the key hints in the status bar are hidden.

### 2.6 Status bar

28px, `--frame-1`, `--fs-label`. Left to right:

1. **Context** (`--font-num` for numbers): what is connected or open. `Input: Demo sequencer`, `26 notes · 2 tracks`, `13 of 13 devices`. Score is the reference.
2. **Message** (`role="status"`, `aria-live="polite"`): the last thing that happened, in past tense (`Recorded 5 s. Transcribed 3 bars.`, `Exported the run.`). Errors use `--accent` text with the word `Error:` first; never colour alone.
3. Spacer.
4. **Facts**: precision floor (`Floor 0.005 ms`), `Profile data 0.2.0`, `Works without Web MIDI` (Toolbox).
5. **Key hints**: the 2–4 keys of the current state as `<kbd>` (`Space play  R record  M marker`), then `? keys`. Analyzer and Toolbox are the reference.

The `Miditools` link is in the app bar, not here.

## 3. Patterns

Each pattern: the rule, the reference tool, exact wording, do and don't.

### 3.1 Start page

**Rule.** `/` is a tool picker for someone who doesn't know the names yet.

- Heading `Miditools`, line `Tools for MIDI gear that run in your browser. Nothing is uploaded.`
- Tools in three groups, each with a heading and the tools in Core §2 order within it:
  - `Play and learn`: Score, Analyzer, Practice
  - `Look after your gear`: Timing, Librarian, Profiles
  - `Fix files`: Toolbox
- Each row: name (link), Core §2 one-liner, a **"what you need"** tag, and a status label.
  - What you need: `Try it without a device` (Score, Analyzer, Practice, Timing, Librarian: each has a demo) or `Works with files only` (Toolbox) or `No device needed` (Profiles).
  - Status label: `Ready`, `Preview` (works, still changing) or `Coming later` (no page yet; no link). Nothing else (no `Backup only`: a limit goes in the one-liner).
- Footer: `Web MIDI needs Chrome, Edge or Firefox. Open source, MIT licence.`
- Same app bar as the tools, without a tool switcher (the page is the list) and without a MIDI chip.

**Do:** `Score · MIDI to editable notation · Try it without a device · Ready`.
**Don't:** a one-liner that differs from Core §2 (today Librarian’s row says `Back up devices and SD cards, restore sounds to supported devices`, and Profiles’ row and app bar drop `; the shared device data`); marketing words ("powerful", "easy").

### 3.2 MIDI connection

**Rule.** One shared component: the **MIDI chip** in the app bar and its **MIDI popover**. Timing's and Librarian's wording is the reference.

MIDI chip (button, `aria-haspopup="dialog"`):

| State | Chip text | Dot |
| --- | --- | --- |
| Not asked yet, demo in use | `● Demo sequencer` (the demo's short name) | `--data` |
| Not asked yet, nothing in use | `No MIDI device` | none |
| Asking | `Asking for MIDI…` | none |
| Connected | `● <input name>` or `● 2 inputs` | `--data` |
| Refused | `MIDI refused` | `--accent` |
| No Web MIDI (Safari) | `No Web MIDI here` | none |
| Unplugged | `<name> unplugged` | `--accent` |

The dot never carries meaning alone: the text says it.

MIDI popover, top to bottom:

1. **Inputs** (and **Outputs**, for tools that send): labelled selects, or checkboxes for tools that take several inputs (Analyzer). Options in two groups: `MIDI devices` and `Simulated (no hardware)` (Timing's optgroups). An unplugged port stays in the list as `<name> (unplugged)`. First option `Choose…`.
2. **Permission** (shown until access is granted): heading `Connect your devices`, then:
   - `The browser asks once before this page may use MIDI devices.`
   - SysEx tools (Librarian, Profiles) add one line saying why, as Librarian's does: `<Tool> reads what is stored in your devices with SysEx, the messages devices use for their memory.`
   - `Firefox asks you to add a site-permission add-on for MIDI` + (SysEx tools) `, and asks again for SysEx` + `.`
   - Button: **`Use MIDI devices`** (`Asking…` while open).
3. **Setup** (live tools): setup name, precision floor, and Practice's calibration (`Not calibrated` badge, `Calibrate`).

Rules:

- **Choosing a simulated port never asks for MIDI permission.** Opening the popover or the input list doesn't either; only `Use MIDI devices` does. Once permission was granted before, the page asks silently on load (`requestIfGranted`), as every tool does now.
- Refused: heading `MIDI access was refused`, line `Allow MIDI devices for this site: click the icon left of the address bar, then press Use MIDI devices again. In Firefox, the add-on asks first.`, button `Ask again`.
- No Web MIDI: heading `Web MIDI is not available in this browser`, line `Safari and iPhone/iPad have no Web MIDI. Open this page in Chrome, Edge or Firefox to use your devices.`, then one tool-specific line saying what still works (`The demo sequencer and MIDI files work here.`).
- No devices: `No MIDI devices found. Plug one in: the list updates by itself. Or try the demo.`
- Unplugged mid-take: notice bar (§3.7), `<name> was unplugged. Plug it back in or pick another input.`

**Do:** `Use MIDI devices` everywhere. **Don't:** `Allow MIDI access` (Score), opening an input list that asks for permission (Analyzer), a pair of input/output selects in the tool bar (Score, Practice).

### 3.3 Clock, tempo and practice aids

**Clock pill** (Score's is the reference): a non-interactive readout in the tool bar's group 2, `--font-num`.

| State | Text |
| --- | --- |
| No clock | `No clock` |
| Clock coming in | `Clock 120.0` (title: `MIDI clock from <port>`) |
| Several ports with clock | `Clock 120.0 · <port>`, plus Analyzer's `Clock source` select inside the MIDI popover |
| Lost | `Clock lost` (accent border; notice bar explains, §3.7) |
| Tool sends clock (Practice, Timing) | `Sending clock` |
| Tempo from notes | `No clock · tempo estimated` |

**Tempo controls**, in this order, only in tools that play or record against a tempo:

- `BPM` number input (`aria-label="Tempo (BPM)"`, 20–300, `--font-num`), disabled with title `Set by MIDI clock` while clock comes in.
- `Tap` button (title `Tap tempo`).
- Meter select (`4/4` …).
- `Metronome` toggle button (`aria-pressed`, key `K`).
- `Count-in` select: `None`, `1 bar`, `2 bars` (Practice is the reference; Core §4.6).

Practice plays at a share of the file’s tempo: its control is `Speed` (`aria-label="Speed (% of the file’s tempo)"`, 25–120%, step 5) and shows the result next to it: `80% · 100 BPM`. Keys `+` / `-`.

**Don't:** a Count-in checkbox (Score); the word "Tempo" for a percentage (Practice).

### 3.4 Transport

**Rule.** Icon buttons, leftmost in the tool bar, in the order Record, Play, Stop, Loop; each 36 × 32 px, with `aria-label` and a title naming its key. Score and Analyzer are the reference (`ICON.rec`, `ICON.play`, `ICON.stop`, `ICON.loop` from `packages/ui`).

| Button | aria-label | Title |
| --- | --- | --- |
| Record | `Record` | `Record (R)` |
| Play | `Play` (stays `Play`; `aria-pressed="true"` while playing) | `Play / stop (Space)` |
| Stop | `Stop` | `Stop (Esc)` (Esc stops when no popover is open and nothing is selected, §5.1) |
| Loop | `Loop` | `Loop (L)` |

- Record armed or running: `--accent` fill. Playing: Play shows the pressed state.
- A tool shows only the buttons it supports (Practice has no Record; Toolbox has Play, Stop and Loop, plus `⏮` `To start (Home)`).
- Position readout right after the transport: `bar:beat` (`1:1`), `--fs-big`, `--font-num`, `aria-label="Position (bar:beat)"`.
- Timing runs a test, not a transport: its big `Start` / `Stop` button stays in the test panel, with key Space (§5).

**Don't:** a text `Play` button (Practice); a transport inside the editor area (Toolbox).

### 3.5 Files: open, drop, shelf, export, undo

**Open.** One button `Open…` (title `Open… (Ctrl+O)`) in tool bar group 7. It opens a popover (Analyzer's `Open…` is the reference):

- `From this computer…` (the file picker; accepts every format the tool reads)
- `From the shelf`: the shared shelf list, filtered to what the tool opens
- `Reopen last <take|file>` when there is one
- tool extras: Practice `Exercise packs…`

**Drop.** Every tool that opens files accepts a drop anywhere on the page. While dragging, the main area gets a dashed `--focus` outline and the line `Drop to open <file types>`. A file the tool can't open: status bar `Error: <Tool> opens .mid and .midi files.` Librarian's folder drop (SD cards) keeps its own drop zone on the Devices page; elsewhere on its pages a drop gets its current message.

**Shelf.** The shelf is reached from `Open…` → `From the shelf`, and filled from `Export` → `Put on shelf`. A tool may also show it as a panel (Toolbox's left panel, where files are the work) but not as an extra tool-bar button. Labels stay as `packages/ui` has them (`Put on shelf`, `Open`, `Rename`, `Remove`).

**Export.** One `Export` menu button (`aria-haspopup="menu"`) at the end of group 7; Analyzer and Timing are the reference. Items:

- Named `<What> as <format>` or `<What> (.<ext>)`, sentence case: `Score as PDF…`, `Take as MIDI file`, `Run (.mtrun)`, `Samples (CSV)`.
- An item that needs options ends with `…` and opens them in the right panel (Score's PDF page size); the options panel has the confirm button (`Save PDF`) and `Esc` / `Back` returns.
- `Put <what> on shelf` items last, after a separator.
- A disabled item says why in its title: `Nothing recorded yet: record, or open a file.`
- Import of the tool's own files (`Import .mtrun…`) sits in `Open…`, not in Export.

**Undo.** Tools that edit (Score, Toolbox; Profiles' My devices editor once it has history) show `Undo` and `Redo` buttons (titles `Undo (Ctrl+Z)`, `Redo (Ctrl+Shift+Z)`) in group 6; keys in §5. A short status message confirms: `Undone: <step>` / `Redone: <step>`.

**Delete** is never undoable: it confirms inline with `Delete for good` and `Keep` (the shared storage view’s words).

### 3.6 Demo and simulated devices

**Rule.** Simulated ports are named `<Name> (simulated)` everywhere, listed under the `Simulated (no hardware)` group of every port list, and offered by name in the tool's start card (§3.8). In running text and buttons the word is **demo**: `Try the demo sequencer`.

| Tool | Port names | Start-card button |
| --- | --- | --- |
| Score, Analyzer | `Demo sequencer (simulated)` | `Try the demo sequencer` |
| Practice | `Demo player (simulated)` (input), `Demo receiver (simulated)` (output) | `Try a demo exercise` |
| Timing | `Loopback (simulated)`, `Clock master (simulated)`, `Follower (simulated)`, `Coarse loopback, 1 ms (simulated)`, `Drift pair A (simulated)`, `Drift pair B (simulated)`, `Drift pair A+B merged (simulated)`, `Drift pair clock in (simulated)` | `Try the demo loopback` |
| Librarian | `Demo synth (simulated)`, `Demo FM (simulated)` | `Open the demo synth` |
| Toolbox | `Silent device (simulated)` | (none: files are the start) |
| Profiles | `<Model>, silent (simulated)`, e.g. `TB-3, silent (simulated)` | (none) |

- The chip and the status bar use the short name without the suffix (`● Demo sequencer`).
- A device answering as a simulation says so once where it shows its identity (`simulated in this page`, as Librarian does).

**Don't:** `Simulated loopback` (prefix), `Miditools Demo synth (simulated)` (product name in a device name), `Player (simulated)` (no "demo"), `(no sound)`.

### 3.7 States: empty, waiting, notice, error

Three places, by how much the state blocks the work:

| Severity | Place | Component | Example |
| --- | --- | --- | --- |
| Blocks the work (nothing to show yet, can't continue) | Centred in the main area | **State card** | No file open; no Web MIDI; nothing recorded |
| Work continues but something is wrong | **Notice bar** under the tool bar: one line, `--frame-1`, 3px `--accent` left border for problems or `--data` for information, a close button (`Dismiss`) | Notice | Clock lost; device unplugged; nothing coming in; storage nearly full |
| It happened and needs nothing | Status bar message | | `Exported the run.` |

State card (shared component; Timing's `states.ts` structure is the reference): heading (`--fs-title`, says what is true: `No MIDI devices found`), one to three short lines (what it means, what to do), at most two buttons (primary first). Solid 1px `--line` border, `--r` radius, max width 560px. One card at a time.

Notice: starts with the state in bold (`Clock lost.`), then one sentence. One notice at a time; a newer one replaces it; it clears itself when the state ends (`Clock back.` goes to the status bar).

Per-card or per-panel "listening" texts (Analyzer's `Listening… the key needs a few bars of pitched notes.`) are the reference for "nothing yet" inside a component: `Listening…` while input runs and the analysis needs more, `Nothing playing yet.` before any input.

Loading: a line in the area that is loading (`Loading the engraver…`, `Loading the device list…`), never a spinner alone; after 300 ms only.

Core §7's shared designed states and their exact wording:

| State | Place | Heading / text |
| --- | --- | --- |
| No MIDI device | State card in live tools before a first result; else popover | `No MIDI devices found` / `Plug one in: the list updates by itself. Or try the demo.` |
| Permission denied | MIDI popover; notice if a take was waiting for it | §3.2 |
| Web MIDI not available | MIDI popover; state card in tools that need it (Timing real ports, Librarian backups) | §3.2 |
| Device unplugged | Notice | `<name> was unplugged.` + what happened to the take (Practice: `The take was stopped and not judged.`) |
| Clock lost | Notice | `Clock lost.` `No MIDI clock from <port> for half a second.` + what the tool does meanwhile: Score `Still recording at the last tempo.`; Analyzer `Tempo is estimated from the notes until it comes back.` |
| Nothing coming in | Notice | `Nothing coming in.` `Check the cable, that the device sends MIDI out, and its MIDI channel.` |
| Storage nearly full | Notice | `Storage nearly full.` `Export what you want to keep, then delete it in <Tool> settings.` |

**Don't:** a red paragraph of browser error text (today Analyzer shows `MIDI access refused.` with the raw `SecurityError` text after the user only ticked the demo); dashed state boxes (Librarian, Profiles); two notices at once.

### 3.8 Onboarding: the start card

**Rule.** Every tool's empty main area shows a **start card**: Score's setup sheet is the reference. No banners, tours or overlays.

- Heading: what you get, in one sentence: `Record MIDI, get sheet music.`
- At most three numbered steps, each one sentence, each naming the control by its label.
- Buttons: primary = the zero-setup start (the table below); secondary = the tool's way in from a file, or for Librarian `Use MIDI devices`; Timing has none. Score, Analyzer and Practice add a third, plain-text link `Use your own device` that opens the MIDI popover.
- Tools that open files add one line under the buttons: `You can also drop a .mid file anywhere on this page.` (Score adds `or a Score project`).
- The card disappears as soon as there is something to show, and comes back from `?` → `Getting started`.

Start cards, exact headings:

| Tool | Heading | Primary | Secondary |
| --- | --- | --- | --- |
| Score | `Record MIDI, get sheet music.` | `Try the demo sequencer` | `Open a MIDI file…` |
| Analyzer | `Play something, see what it is.` | `Try the demo sequencer` | `Open a MIDI file…` |
| Practice | `Open a part to practise.` | `Try a demo exercise` (opens the first pack exercise with the demo player) | `Open a MIDI file…`, `Exercise packs…` |
| Timing | `How tight is your setup?` (self-test page; each test page keeps its question) | `Try the demo loopback` (selects it and focuses Start) | — |
| Librarian | `Back up what is stored in your devices.` (above the Devices table, while it has no real device) | `Open the demo synth` | `Use MIDI devices` |
| Toolbox | `Open a MIDI file to inspect it.` | `Open files…` | — |
| Profiles | (none: the list is the start; its empty search state is the reference for "no results") | | |

### 3.9 Tool-bar density

Rule in §2.3: one row, ≤ 12 visible controls, fixed group order, the rest in `⚙`. Today Score has 19 controls (counting the position and clock readouts) on two rows, Analyzer 17 (Settings wraps to a second row), Practice up to 20 on two rows, Timing 9 (wraps at 1280px), Toolbox 7. §8 lists each tool's cut.

### 3.10 Visual components

All of these live in `packages/ui` (§9) and use the tokens in §6.

| Component | Class | Rule | Reference |
| --- | --- | --- | --- |
| Button | `.btn` | 28px high, `--frame-2`, 1px `--line` border, `--r` | all |
| Primary button | `.btn.primary` | Border `--text`, weight 600. One per view. | Timing, Toolbox |
| Write button | `.btn.write` | Border `--accent`, filled `--accent` on hover: writes to a device or deletes for good | Librarian |
| Small button | `.btn.small` | 22px high, in tables and lists | Toolbox |
| Pressed state | `[aria-pressed="true"]` | `--line` background, `--text` border. No `.on` class. | Score, Analyzer (`.on` style, `aria-pressed` semantics) |
| Icon button | `.tbtn` | 36 × 32px, transport only | Score |
| Segmented control | `.seg` | A `role="group"` with `aria-label`, buttons with `aria-pressed`, shared borders | Analyzer |
| Chip | `.chip` | A fact or a selected item: 20px, `--frame-2`, `--r`; removable chips have a `×` button with `aria-label="Remove <name>"` | Analyzer inputs, Profiles "Known" |
| Badge | `.badge` | A state word in `--font-num` or `--fs-label`, 1px border; `.badge.warn` has an `--accent` border | Practice, Timing |
| Verdict | `.verdict` | The verdict word at `--fs-big`, weight 600, its statistic under it; only *loose* gets `--accent`, with the word | Timing |
| State card, notice | `.mt-state`, `.mt-notice` | §3.7 | Timing |
| Focus ring | `:focus-visible` | `outline: 2px solid var(--focus); outline-offset: 1px`, defined once in `tokens.css`; inside scroll areas offset `-2px` | all |
| Keys | `kbd` | `--font-num`, 1px `--line` border, `--r`, padding 0 `--s1` | Toolbox status bar |

Popovers (Open, Export, ⚙, MIDI, tool switcher): one open at a time, close on Esc and outside click, return focus to their button, max width 360px.

## 4. Accessibility

Core §7 applies; in addition:

- Every control that has a key says it in its title (`Record (R)`) and in `aria-keyshortcuts`.
- Tab order follows the shell: app bar, tool bar, notice, left panel, main, right panel, status bar. A skip link `Skip to <main area name>` is the first focusable element.
- No text under 12px (`--fs-label`), canvas text included: canvases read the token at runtime.
- Charts and canvases have a table alternative or an `aria-label` that states the reading (Practice's overview bars are the reference: `Bar 1: 70`).
- After an action that replaces the main area (a run finishes, a file opens), focus goes to the result's heading (Librarian is the reference).

## 5. Keyboard

### 5.1 Shared shortcut map

Reserved site-wide. A tool that has the function uses this key; a tool that doesn't leaves the key unused. No tool reassigns these.

| Key | Action | Tools that have it |
| --- | --- | --- |
| Space | Play / stop; in Timing start / stop the run | Score, Analyzer, Practice, Timing, Toolbox |
| R | Record (start; again to stop) | Score, Analyzer |
| Esc | Close the open popover or panel view; else clear the selection; else stop | all |
| M | Drop a marker | Analyzer, Score (when markers land) |
| L | Loop on / off | Score, Practice, Toolbox |
| K | Metronome on / off | Score, Analyzer (when it gets one), Practice |
| Home | Back to the start | Toolbox; new in Score, Analyzer, Practice |
| Ctrl/Cmd+Z | Undo | Score, Toolbox |
| Ctrl/Cmd+Shift+Z, Ctrl+Y | Redo | Score, Toolbox |
| Ctrl/Cmd+O | Open… popover | all that open files |
| ? (Shift+/) | Shortcut overlay | all |
| [ / ] | Hide / show left / right panel | all with panels |
| ← → ↑ ↓ | Move the selection or change the selected value | Score, Toolbox roll, Analyzer cards, Practice overview |
| Delete, Backspace | Delete the selection (Score: turn into a rest) | Score, Toolbox |

### 5.2 Tool keys

Free for each tool, as long as they don’t clash with §5.1. Today’s keys fit, except where marked; keys marked *new* don’t exist yet and are §8 items.

| Tool | Keys |
| --- | --- |
| Score | ←/→ select note, ↑/↓ semitone, Ctrl+↑/↓ octave, Alt+↑/↓ staff, 1–6 duration, `.` dot, T tie, J respell, N enter note, A accent, S staccato, W trill, G ghost, V voice. **M metronome becomes K** (§10, C2). |
| Analyzer | Arrows move a focused card, Shift+arrows resize it; ↑/↓ on the roll handle resize the roll |
| Practice | Enter restart the take, + / - speed, W wait, V notation / falling notes; ←/→, Shift+←/→ on the overview strip select bars |
| Toolbox | B before / after (A/B); `/` focuses the operation filter (*new*); shared roll keys (Ctrl+A/C/X/V/D, Alt+←/→ fine nudge, Ctrl+←/→ length, Alt+↑/↓ velocity) |
| Timing | (none beyond Space) |
| Librarian | Ctrl+A in a bank selects all its slots (*new*) |
| Profiles | `/` focuses Search, Esc clears it (*new*) |

### 5.3 Where keys are shown

- **Tooltip** of every control with a key: `<Label> (<key>)`.
- **Status bar**: the 2–4 keys that matter in the current state, then `? keys` (§2.6).
- **Shortcut overlay** (shared component): opened with `?` or the app bar's `?`. A dialog with two columns, `Everywhere` (the §5.1 keys this tool has) and `<Tool>` (§5.2), each key as `<kbd>` with its action; closes with Esc; last line `Getting started` reopens the start card. Score's keyboard block moves out of the inspector into this overlay.

### 5.4 Key handling rules

- Single-key shortcuts are ignored while focus is in a text input, number input, textarea or contenteditable. Esc is the one exception: in a search or filter field it clears the field, and a second Esc leaves it.
- On a focused button, checkbox, select or summary, Space and Enter keep their native meaning (press, tick, open), except on the transport buttons, where Space is play / stop. Practice and Timing already do this.
- Shortcuts never fire with Ctrl, Alt or Meta held unless the map says so.

## 6. Design tokens

Token values live in `packages/ui/src/tokens.css`, written down in `DESIGN.md` (Core §7). The existing tokens stay as they are; this spec adds the ones marked *new*, which `DESIGN.md` must take over (§10, C1).

| Token | Value | Use |
| --- | --- | --- |
| `--font-ui` | `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | All UI text |
| `--font-num` | `ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace` | Numbers, positions, `kbd` |
| `--frame-0` | `#17181a` | Page background |
| `--frame-1` | `#1f2124` | Bars, panels |
| `--frame-2` | `#2a2d31` | Inputs, buttons, hover |
| `--line` | `#383c42` | Borders, separators, pressed background |
| `--text` | `#e6e7e9` | Primary text |
| `--text-dim` | `#9aa0a8` | Secondary text |
| `--paper` / `--ink` | `#ffffff` / `#000000` | Score paper |
| `--accent` | `#e5484d` | Record, write to device, attention |
| `--data` | `#4ea1ff` | The one data colour |
| `--focus` | `#7aa7ff` | Focus ring |
| `--s1` … `--s6` | 4 / 8 / 12 / 16 / 24 / 32px | Spacing |
| `--r` | 3px | Control radius |
| `--fs-label` / `--fs-body` / `--fs-title` / `--fs-big` / `--fs-readout` | 12 / 13 / 15 / 22 / 44px | Type scale; nothing smaller than 12 |
| `--paper-shadow` | `0 2px 12px rgba(0,0,0,0.45)` | Under the paper only |
| `--appbar-h` *new* | 40px | App bar |
| `--toolbar-h` *new* | 44px | Tool bar row |
| `--status-h` *new* | 28px | Status bar |
| `--control-h` *new* | 28px | Buttons, inputs, selects |
| `--control-h-sm` *new* | 22px | Small buttons in tables |
| `--panel-left` *new* | 240px | Left panel |
| `--panel-right` *new* | 280px | Right panel |
| `--panel-right-wide` *new* | 320px | Results panel with charts |
| `--grade-on`, `--grade-close`, `--grade-off`, `--grade-missed`, `--grade-extra` *new* | Practice's current `color-mix` values, moved from `apps/practice` | Practice grades; shared so Analyzer and Score can show grades the same way |

Rules: no hex colours outside `tokens.css` (Score's inline editor and Analyzer's PNG fallbacks today); no px sizes for spacing or type outside the scales (layout widths use the panel tokens); weights 400 and 600 only.

## 7. Words

### 7.1 Spelling and case

- **British spelling** (en-GB, -ise): colour, behaviour, licence (noun), practise (verb) / practice (noun), analyse, recognise, organise, centre, catalogue, programme only for a broadcast (a device’s stored sound is a *program*).
- Fixed exceptions: the tool name **Analyzer** (Core §2), and the musicians' terms **quantize** and **humanize**, spelled as every DAW spells them.
- **Sentence case** for every label, heading, button and menu item: `Put on shelf`, `Clock stability`, `Notes and timing` (not `Notes + timing`), `Speed trainer`.
- Ellipsis `…` (one character) when the control asks for more before it acts: `Open…`, `Restore…`, `Delete…`.
- Curly quotes and apostrophes in UI text: `can’t`, `“My setup”`.
- Colon, not a dash, between a heading and its explanation: `No MIDI device connected yet: press Use MIDI devices…`.

### 7.2 Tone

- Say what is true, then what to do: `Nothing came back. Check the cable from the device’s MIDI out.`
- Second person, present tense, no "please", no exclamation marks, no "oops", no blame.
- One idea per sentence; at most three sentences per message.
- Name controls by their exact label, in plain text, not in quotes: `press Use MIDI devices`.
- Numbers: units always, a space before units (`120 BPM`, `0.8 ms`, `64 MiB`), no space before `%`; `--font-num` for numbers in readouts and tables.
- Every statistic has a one-line explanation in dim text (Core §7); Timing's report and Practice's take panel are the reference.

### 7.3 Glossary

| Term | Means | Use | Don't use |
| --- | --- | --- | --- |
| **device** | A piece of MIDI gear | everywhere | instrument (in labels), unit, hardware |
| **port** | One MIDI input or output of the computer | MIDI popover, Timing | interface (unless the interface itself is meant) |
| **voice** | One source of notes: port + channel (Core §4.1); also a drum voice (kick, snare) | Score, Analyzer, Practice per-voice tables | track (for a live source), instrument |
| **track** | A track inside a MIDI file | Toolbox, Practice's part bar, file summaries | voice (for a file track) |
| **part** | What one player plays and learns | Practice (`the part you play`), Score staff names | track, voice (in Practice's learning sense) |
| **take** | One recording, or one attempt in Practice | Score, Analyzer, Practice | session, recording (as a noun in labels) |
| **pass** | One time through a loop within a take | Practice | round, lap |
| **run** | One Timing test from Start to its report | Timing | take, session |
| **setup** | A named combination of ports, cables and interface (Core §4.3) | Timing, Practice, MIDI popover | rig, configuration |
| **profile** | What Miditools knows about one device (Profiles) | everywhere | definition, preset |
| **demo** | A simulated device built into the page; ports carry `(simulated)` | buttons and text | fake, virtual, test device |
| **shelf** | The shared list of MIDI files passed between tools | everywhere | clipboard, inbox |
| **library** | The Librarian's backups | Librarian only | shelf |
| **backup** | A saved copy of what is stored in a device (noun); **back up** (verb) | Librarian | dump (except raw `.syx`), archive |
| **slot** | One numbered place in a device's memory (`A01`) | Librarian, Profiles | location, memory |
| **program** | A sound stored in a slot; a profile may name its own word (`Kit`, `Pattern`) | Librarian | patch (in labels) |
| **marker** | A point in a take dropped with M | Analyzer, Score | bookmark, cue |
| **layout** | Arrangement of Analyzer's cards | Analyzer | dashboard (for the saved thing), view |
| **verdict** | *tight / acceptable / loose / can’t tell / short* (Core §4.4) | Analyzer, Practice, Timing | rating, grade |
| **grade** | Practice's per-note *on / close / off / missed / extra* | Practice | verdict |
| **precision floor** | The finest timing a setup can measure (Core §4.3) | status bar, Timing, MIDI popover | resolution (in labels) |
| **recipe** | A saved chain of Toolbox operations | Toolbox | macro, script |

## 8. Per-tool changes

Effort: **S** under a day, **M** one to three days, **L** more. Priority: **P1** first-visit success or a cross-tool inconsistency users hit at once; **P2** speed and consistency for returning users; **P3** polish. Shared components come from Core first (§9); a tool item that depends on one names it.

### 8.0 Core (`packages/ui`)

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | App shell: app bar with tool switcher, status bar, panel headers with collapse, `[`/`]` keys (`mountAppShell`) | M | P1 |
| 2 | MIDI chip and popover (§3.2) over `MidiHub`, with `Use MIDI devices`, optgroups, refused / no-Web-MIDI / no-devices states; never asks when a simulated port is picked | M | P1 |
| 3 | Base CSS in `tokens.css`: focus ring, `.btn` family, `.seg`, `.chip`, `.badge`, `.verdict`, `kbd`, new tokens (§6) | S | P1 |
| 4 | State card and notice bar (`stateCard`, `showNotice`) | S | P1 |
| 5 | Shortcut overlay and a key registry each tool fills (`registerKeys`), which also feeds titles, `aria-keyshortcuts` and the status-bar hints | M | P2 |
| 6 | Open popover (file, shelf, reopen) and Export menu (`openMenu`, `exportMenu`), page-wide drop target (`acceptDrop`) | M | P2 |
| 7 | Rename the simulated ports that live in `packages/core/src/simulated` to §3.6 names: `Player (simulated)` → `Demo player (simulated)`, `Receiver (simulated)` → `Demo receiver (simulated)` (the other tools' simulated ports live in their own folders and are their own §8 items) | S | P1 |
| 8 | Start page: groups, what-you-need tags, Core §2 one-liners in full (Librarian’s and Profiles’ rows differ today), app bar (§3.1) | S | P1 |
| 9 | Canvas text reads `--fs-label` in `pianoroll.ts` and `roll/editable.ts` (11px today; Toolbox’s roll text comes from here) | S | P3 |
| 10 | Storage label for the Librarian (`storage.ts`): `Your Librarian backups`, not `Your Librarian patches and banks`; the export reminder uses it | S | P3 |

### 8.1 Score

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | App bar (Core 1): visible `Score ▾` switcher; `Miditools` link leaves the status bar | S | P1 |
| 2 | `Allow MIDI access` → `Use MIDI devices`; input and output selects move to the MIDI popover (Core 2); tool bar drops to ≤ 12 controls | S | P1 |
| 3 | Metronome key `M` → `K`; `M` reserved for markers | S | P1 |
| 4 | Count-in checkbox → `Count-in` select (`None`, `1 bar`, `2 bars`) | S | P2 |
| 5 | Export side panel → `Export` menu; PDF options open in the right panel from `Score as PDF…`; `New`, `Shelf` buttons go (New into `⚙`, shelf into `Open…`) | M | P2 |
| 6 | Keyboard block moves from the inspector into the shortcut overlay (Core 5); status bar gets key hints | S | P2 |
| 7 | `L` toggles loop (the Loop button exists, the key doesn’t); `Home` back to the start | S | P2 |
| 8 | Panel collapse (the unused `.no-side` CSS goes; Core 1 does it) | S | P3 |
| 9 | Voice panel: 10px reorder buttons and the inline editor's hex colours and Times font follow the tokens | S | P3 |

### 8.2 Analyzer

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | Ticking `Demo sequencer (simulated)` or opening Inputs never asks for MIDI permission; only `Use MIDI devices` does (Core 2). Today a refused prompt fills the notice bar with browser error text while the demo runs. | S | P1 |
| 2 | App bar with `Analyzer ▾` and tagline | S | P1 |
| 3 | Start card (`Play something, see what it is.`) replaces the one-line `Nothing playing yet.` notice | S | P1 |
| 4 | Drop a `.mid` or `.mtproj` anywhere to open it | S | P2 |
| 5 | Every on-screen `session` becomes `take` (§10, C4): the Window segment `Session` → `Take` (title `Analyse the whole take`), export items `Take as project (.mtproj)`, `Take as MIDI file`, `Put take on shelf`, the Record title `Record: listen live and keep the take (R)`, the autosave message, and the groove card’s text. Code names may keep `session`. | S | P2 |
| 6 | Tool bar to one row: `Settings` → `⚙`; `Floor` moves to the status bar; inputs into the MIDI popover, the chips stay in the chip's text (`● 2 inputs`) | S | P2 |
| 7 | `K` metronome when Analyzer gets one; `Home` back to start in file playback | S | P3 |
| 8 | 11px text (`.circle .lbl`, the roll’s canvas labels in `ui/roll.ts`) to `--fs-label` | S | P3 |

### 8.3 Practice

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | Tool bar from up to 20 controls on two rows to 12 on one, in §2.3’s group order: transport `Play` `Stop` `Loop` (icons, `.tbtn`) · `Speed` · `Metronome` `Count-in` · `Mode` (segmented `Notes and timing` / `Timing only`) `Wait` view (segmented `Falling notes` / `Notation`) · spacer · `Open…` `Export` `⚙`. Into `⚙`: `Strictness`, `Grid`, `Speed trainer`, `Clock`. Into the MIDI popover: Input, Output, `Use MIDI devices`, calibration. Into `Open…`: `Open file…`, `Open pack…` (as `Exercise packs…`), shelf. `Progress` becomes the app bar view nav `Practise | Progress`. | M | P1 |
| 2 | App bar (Practice has the brand link already: it becomes the shared one) | S | P1 |
| 3 | Start card with `Try a demo exercise` (opens the first exercise of the first pack with the demo player selected) | S | P1 |
| 4 | `Player (simulated)` → `Demo player (simulated)`; `Receiver (simulated)` → `Demo receiver (simulated)` | S | P1 |
| 5 | `Tempo … %` → `Speed 80% · 100 BPM` (§3.3) | S | P2 |
| 6 | Take panel export buttons `MIDI` `CSV` `JSON` → Export menu items `Take as MIDI file`, `Take as CSV`, `Take as JSON`, `Put take on shelf` | S | P2 |
| 7 | Status bar (Practice has none): context `Input: Demo player`, messages from `#notice` that aren't problems, key hints `Space play  Enter restart  L loop  W wait` | S | P2 |
| 8 | `L` and `K` per §5.1 (L loop exists; metronome gets K); `Home` back to start | S | P2 |
| 9 | `Notes + timing` → `Notes and timing` | S | P3 |
| 10 | `.seg` radio chips use the shared `.seg`; `.btn.small-btn` (defined twice) → `.btn.small`; pressed state per §3.10; 10–11px text to 12px | S | P3 |

### 8.4 Timing

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | App bar: `Miditools / Timing ▾`; Setup group moves into the MIDI popover's Setup section, keeping `New` | S | P1 |
| 2 | Simulated port names per §3.6 (with Core 7); device hint `choose “Simulated loopback”` → a `Try the demo loopback` button that selects it in both pickers and focuses Start | S | P1 |
| 3 | Its Input / Output (/ Input B) pickers stay in the tool bar, since the ports are what each test measures: the one exception to §2.3 | — | — |
| 4 | Export menu keeps its items; `Import .mtrun…` moves to an `Open…` popover with `Open a run (.mtrun)…`; drop of `.mtrun` anywhere imports | S | P2 |
| 5 | Own run list and storage view → shared `mountStorageView` for the storage part; `.sr-only` → shared class | M | P2 |
| 6 | Report panel width `--panel-right-wide`; test list `--panel-left`; panel collapse | S | P3 |
| 7 | Only `Loose` is coloured today: keep, and add the `.verdict` component | S | P3 |

### 8.5 Librarian

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | App bar: brand `Librarian` becomes `Miditools / Librarian ▾`, tagline per Core §2 (`Back up and restore what is stored in devices`), view nav `Devices` `Library` stays | S | P1 |
| 2 | Start card above the Devices table while only demo devices are listed, primary `Open the demo synth` | S | P1 |
| 3 | Demo names `Demo synth (simulated)`, `Demo FM (simulated)` | S | P1 |
| 4 | MIDI chip and popover replace the inline `Connect your devices` box (its text moves into the popover, §3.2) | S | P2 |
| 5 | State boxes: dashed `.midi-state` → shared solid state card; `.drop-zone` radius 4px → `--r`; `.sr` → shared class | S | P2 |
| 6 | Status bar: context `2 devices · 3 backups`, key hint `? keys`; Ctrl+A per bank | S | P3 |
| 7 | `Keep it` → `Keep` in delete confirmations | S | P3 |

### 8.6 Toolbox

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | App bar with `Toolbox ▾` and tagline; file name moves to the status bar context (`drum-groove.mid · 26 notes · 2 tracks`) | S | P1 |
| 2 | Transport (`⏮` Play Stop Loop, A/B segment, position) moves from the editor row into the tool bar's first groups; the editor row keeps the `Piano roll` / `Event list` tabs | M | P2 |
| 3 | `Put on shelf` moves into the Export menu; Export becomes a menu (`File as MIDI (.mid)`, `All results as ZIP`, `Recipe (.mtrecipe)`, `Put on shelf`) | S | P2 |
| 4 | `Play to` select moves from the top bar to the MIDI popover, and the chip shows from the start (§2.2); `Simulated device (no sound)` → `Silent device (simulated)` | S | P2 |
| 5 | Operations panel (45 buttons in six groups) gets a filter field at the top (`Find an operation`, key `/`) | S | P2 |
| 6 | `Humanize timing`, `Quantize` stay (§7.1 exceptions) | — | — |
| 7 | `.btn.small` from shared CSS (the roll’s canvas text is Core §8.0 #9) | S | P3 |

### 8.7 Profiles

| # | Change | Effort | Priority |
| --- | --- | --- | --- |
| 1 | Device page opens with a **verification summary** under the title: the device’s overall status chip (`Checked on hardware` / `From documentation` / `Community data, not checked` / `Untested`), one line per section with its source, and a link `How this is checked`. `Test on the device` and `SysEx sandbox` move below the data sections, before `Contribute`. Today a first visitor sees the test panel and the sandbox first and the sources last. | S | P1 |
| 2 | App bar with `Profiles ▾` | S | P1 |
| 3 | The list's `Verification` column shows one status chip per device, with a legend line above the table: `Checked on hardware: someone played it on the device. From documentation: taken from the maker’s manual. Community data: from MIDI Guide, not checked yet.` | S | P1 |
| 4 | Sources table: the `About` column names sections as the page does (`Voices`, `Engine: polyphony`), not data paths (`engine.polyphony`); a source's file path goes into its title | S | P2 |
| 5 | Simulated device names per §3.6 | S | P2 |
| 6 | `/` focuses Search; Esc clears it | S | P2 |
| 7 | `.btn.primary` follows the shared style (today `--text-dim` border); `.status.weak` dashed chip → `.chip` with text | S | P3 |

## 9. Shared components

Everything in §2 and §3 that more than one tool shows is one component in `packages/ui`, built by Core before the tools switch (CLAUDE.md, "Moving code into a package"). Each tool's owner first lists in the Core issue what its own version does.

| Component | Replaces |
| --- | --- |
| `mountAppShell` (app bar, tool switcher, status bar, panel headers) | Seven hand-built headers and footers |
| `midiChip` / MIDI popover | Score's input select states, Analyzer's Inputs list, Practice's notices, Timing's and Librarian's connect boxes, Profiles' `test-panel` states |
| `stateCard`, `showNotice` | Timing `states.ts`, Librarian `state()`, Practice `#view-state` and `#notice`, Analyzer `#notice`, Score setup sheet states |
| `registerKeys`, shortcut overlay | Each tool's `onKey` help text and Score's `keysHelp` |
| `openMenu`, `exportMenu`, `acceptDrop` | Score's export panel and drop handler, Analyzer's popovers, Timing's `<details class="menu">`, Practice's and Toolbox's drop handlers |
| Base CSS | Seven copies of `:focus-visible`, `.btn`, `.sep`, `.spacer`, two `.seg`s, two screen-reader classes |

## 10. Conflicts with the Core spec and DESIGN.md

For the PM to settle; until then, Core and conventions wins.

| # | Where | Conflict | This spec proposes |
| --- | --- | --- | --- |
| C1 | Core §7: "Token values live in DESIGN.md only" | §6 lists token values and adds new ones | `DESIGN.md` takes the *new* tokens and §3.10's component rules; this spec then links there instead of repeating values |
| C2 | Core §7 shared keys "M marker"; Score uses M for the metronome; DESIGN.md's list has no metronome key | Same key, two meanings | M = marker everywhere, K = metronome, added to Core §7's shared keys with Esc, Home, Ctrl+O, ?, [ and ] |
| C3 | DESIGN.md Layout: "Export (right inspector switches to export settings)" | §3.5: Export is a menu; only items that need options use the right panel | Amend DESIGN.md's Export state to "Export menu; options in the right inspector" |
| C4 | DESIGN.md: musician words "Not: … session"; Core §5.2 calls `.mtproj` a "Session or score project"; Analyzer's UI says Session | One word, three uses | UI says **take**; Core §5.2's file table may keep "session" as a data-format word |
| C5 | DESIGN.md Layout draws the transport bar with "title" at the right end and no app bar | §2 adds an app bar above the tool bar | Amend DESIGN.md's layout drawing to §2.1 |
| C6 | Overview proposal §2 status column ("Detailed proposal ready") | The start page says all seven are Ready | Overview drops its status column; status lives on the start page |
| C7 | DESIGN.md Layout: channel panel 260px, inspector 240px | §2.4: left 240px, right 280px (320px for results) | DESIGN.md takes the panel tokens |
| C8 | DESIGN.md Behaviour: every state has its message "in the score area" | §3.7 puts states that don’t block the work (clock lost, unplugged, nothing coming in) in a notice bar | DESIGN.md takes §3.7’s three places |
| C9 | DESIGN.md Behaviour: "Esc stop" | §5.1: Esc closes a popover first, then clears the selection, then stops | DESIGN.md takes §5.1’s order (Score already clears the selection when idle) |
| C10 | Core §4.7: one IndexedDB database for storage | §2.4 keeps panel state in `localStorage`, as Score keeps its metronome setting | Core §4.7 says UI preferences (panels, toggles) live in `localStorage` under `miditools.<tool>.*`, outside the storage view |

## 11. Open questions

Labelled `needs-the-boss`; only product decisions that the specs can't settle.

1. `needs-the-boss` **Analyzer or Analyser?** §7.1 picks British spelling, and every Analyzer screen already says "analyse"; only the tool's name, URL and folder use -yze (Core §2). Rename the tool to *Analyser* (`/analyser`), or keep *Analyzer* as the one exception? This spec assumes the exception.
2. `needs-the-boss` **Practice's "Timing" mode and the Timing tool.** Practice has a mode called *Timing* (play against the grid), next to a tool called *Timing* (measure your setup). This spec renames the mode to *Timing only* for now; would you rather call it *Groove* or *Grid*, which names what you practise?
3. `needs-the-boss` **Start page "Start here".** Should the start page point a first visitor to one tool (for example a line `New here? Start with Score: play something and get sheet music.`), or keep the seven tools equal, grouped as in §3.1? This spec keeps them equal.

## Appendix A. Inventory: what each tool does today

Read from the code on `main` (Dec 14, 2026) and checked on the live site. ✓ = matches this spec; everything else is a delta in §8.

| Pattern | Score | Analyzer | Practice | Timing | Librarian | Toolbox | Profiles |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Tool name on screen | None (only `<title>`) | None | `Miditools` link + h1 `Practice` | `Miditools` link + h1 `Timing` | Brand link `Librarian` | h1 `Toolbox` | Brand link `Profiles` |
| Tagline | Only in setup sheet | None | None | None | `Back up what is stored in your devices` | None | `What Miditools knows about each device` |
| Way to other tools | Footer `Miditools` | Footer `Miditools` | Header `Miditools` | Header and footer `Miditools` | Footer `Miditools` | Footer `Miditools` | Footer `Miditools` |
| View nav | — | — | — | — | `Devices` `Library` (right) | — | `All devices` `My devices` (right) |
| Permission wording | `Allow MIDI access` (setup sheet), input select states | Opening `Inputs` asks | `Use MIDI devices` ✓ | `Use MIDI devices` ✓ | `Use MIDI devices` ✓ | `Find MIDI ports…` in `Play to` | `Use MIDI devices` ✓ |
| Port pickers | `MIDI input`, `Playback output` selects in tool bar | `Inputs` checkbox dropdown | `Input`, `Output` selects + `Clock` | `Input` (`Input A`, `Input B`), `Output` with optgroups ✓ | None: paired by name | `Play to` in top bar | `Output`, `Input for replies`, `Channel` with optgroups ✓ |
| Firefox add-on text | Setup sheet step 1 | In refused notice | In denied notice | Not shown | Connect box ✓ | None | Connect box ✓ |
| No Web MIDI | Setup sheet text + `Open a MIDI file…` | Notice bar | Notice bar | Badge `No Web MIDI here` + state box | State box | Status `Works without Web MIDI` | State box |
| Demo names | `Demo sequencer (simulated)` ✓ | `Demo sequencer (simulated)` ✓ | `Player (simulated)`, `Receiver (simulated)` | `Simulated loopback` and 7 more (prefix) | `Miditools Demo synth (simulated)`, `Miditools Demo FM (simulated)` | `Simulated device (no sound)` | `Simulated <model> (no sound)` |
| Demo discovery | Setup sheet button `Try the demo sequencer` ✓ | Notice button `Try the demo sequencer` | Default input; mentioned in notice | Device hint text | Listed in Devices table | — | Output list |
| Clock indicator | Pill `No clock` / `Clock 120.0` / `Clock lost` ✓ | Pill `Clock · Demo`, `Clock lost (X)`, source select | None (Clock send checkbox) | None (precision badge) | — | — | — |
| Tempo controls | BPM, Tap, meter, `Metronome` button, `Count-in` checkbox | Only `Tempo set on the device (BPM)` in Tempo card | `Tempo` %, `Metronome` checkbox, `Count-in` select ✓ | BPM fields in test settings | — | — | — |
| Transport | Icons Rec Play Stop Loop, far left ✓ | Icons Rec Play Stop, far left ✓ | Text button `Play`/`Stop` | `Start` / `Stop` big button in panel ✓ | `Back up everything`, `Stop` | `⏮` Play Loop A/B in editor row | — |
| Open | `Open…` ✓ | `Open…` popover with shelf ✓ | `Open file…`, `Open pack…` | `Import .mtrun…` in Export menu | `Import .mtlib…` in Library | `Open files…` | — |
| Drag and drop | Whole page ✓ | None | Whole page ✓ | None | Folder drop zone only | Whole page ✓ | — |
| Shelf | `Shelf` button → right panel | In `Open…` ✓; `Put session on shelf` in Export ✓ | `Shelf` button → main panel; per-take `Put on shelf` | — | Producer per Core, no UI found | Left panel + `Put on shelf` button | — |
| Export | Button → right panel with PDF, MIDI, MusicXML, Project | Popover menu, 9 items ✓ | Per-take buttons `MIDI` `CSV` `JSON` | `<details>` menu, 5 items ✓ | Per-row `Export .mtlib`, `Download as ZIP` | `Export` primary button (`.mid`) | `My devices.zip`, CSV, `.mtdevice` |
| Undo / redo | Buttons + Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y ✓ | — | — | — | — | Buttons + same keys ✓ | — |
| Empty main area | Centred numbered sheet ✓ | One-line notice | Centred card `Open a part to practise` | Test page with question | Connect box + Devices table | Centred card `Open a MIDI file to inspect it` ✓ | List |
| State box style | Sheet | Notice text | Card + notice bar | Solid box ✓ | Dashed box | Card | Dashed box |
| Shortcuts | Space R M(metronome) Esc, editing keys; full list in inspector | Space R M Esc; footer hint ✓ | Space Enter +/- L W V; not shown | Space; shown next to Start and in footer ✓ | None | Space Home B L Ctrl+Z; footer hint ✓ | None |
| Tool-bar controls | 19, two rows | 17, wraps | up to 20, two rows | 9, wraps | 3 (nav) | 7 | 2 (nav) |
| Left panel | Voices 260px | — | — | Tests 220px | — | Files, Recipes, Shelf 220px | Filters / Sections 220px |
| Right panel | Selection / Export / Shelf / About 260px | Card library 248px, collapsible ✓ | Take 320px after a take | Report 340px | — | Operations, History 280px | — |
| Status bar | Input, bars, message, `Miditools`, `About & licences` | Message, keys, `Miditools` | None | `Miditools`, message, ports, keys | `Miditools`, message, `Profile data` | Counts, message, `Works without Web MIDI`, keys, `Miditools` | `Miditools`, count, `Profile data` |
| Pressed state | `.btn.on` | `.btn.on`, `.seg[aria-pressed]` ✓ | `[aria-pressed]` with `--frame-0` | — | — | `.on`, `aria-pressed` | `aria-current` nav |
| Text under 12px | 10px reorder buttons | 11px | 10–11px | — | — | 11px canvas | — |
| Spelling | British (`licences`), one US title (`Quantization`) | British copy (`Analyse`), US name | British (`practise`) ✓ | British (`Analysing…`) ✓ | British (`Recognised`) ✓ | `Humanize`, `Quantize` (exceptions ✓) | ✓ |
| Words to change | — | `Session` | `Notes + timing`, `Tempo` for % | — | `Keep it`, `patches and banks` | — | — |

## Appendix B. Screenshots

Taken on Dec 14, 2026 from `https://miditools.parrotlife.nl` in headless Chromium at 1280 × 800, using only simulated devices and committed fixtures; headless Chromium refuses MIDI permission, which is what a first visitor who says no sees.

| Tool | Step | File |
| --- | --- | --- |
| Start page | Cold start | [00-start-page.png](ui-conventions/00-start-page.png) |
| Score | Cold start: setup sheet | [score-1-cold-start.png](ui-conventions/score-1-cold-start.png) |
| Score | Recording the demo sequencer | [score-2-recording.png](ui-conventions/score-2-recording.png) |
| Score | Notation after Stop | [score-3-notation.png](ui-conventions/score-3-notation.png) |
| Score | Export panel | [score-4-export.png](ui-conventions/score-4-export.png) |
| Analyzer | Cold start | [analyzer-1-cold-start.png](ui-conventions/analyzer-1-cold-start.png) |
| Analyzer | Demo playing: tempo, key, chord; refused-permission notice | [analyzer-2-playing.png](ui-conventions/analyzer-2-playing.png) |
| Analyzer | Groove layout | [analyzer-3-layout-groove.png](ui-conventions/analyzer-3-layout-groove.png) |
| Analyzer | Settings popover | [analyzer-4-settings.png](ui-conventions/analyzer-4-settings.png) |
| Practice | Cold start | [practice-1-cold-start.png](ui-conventions/practice-1-cold-start.png) |
| Practice | Part open (`scale-late.mid`) | [practice-2-part-open.png](ui-conventions/practice-2-part-open.png) |
| Practice | Take result | [practice-3-take-result.png](ui-conventions/practice-3-take-result.png) |
| Timing | Cold start: self-test page | [timing-1-cold-start.png](ui-conventions/timing-1-cold-start.png) |
| Timing | Self-test running with the simulated loopback | [timing-2-running.png](ui-conventions/timing-2-running.png) |
| Timing | Report | [timing-3-report.png](ui-conventions/timing-3-report.png) |
| Timing | Export menu | [timing-4-export-menu.png](ui-conventions/timing-4-export-menu.png) |
| Librarian | Cold start: Devices | [librarian-1-cold-start.png](ui-conventions/librarian-1-cold-start.png) |
| Librarian | Demo synth device page | [librarian-2-device.png](ui-conventions/librarian-2-device.png) |
| Librarian | Backed up | [librarian-3-backed-up.png](ui-conventions/librarian-3-backed-up.png) |
| Librarian | Library with two backups | [librarian-4-library.png](ui-conventions/librarian-4-library.png) |
| Librarian | Compare | [librarian-5-compare.png](ui-conventions/librarian-5-compare.png) |
| Toolbox | Cold start | [toolbox-1-cold-start.png](ui-conventions/toolbox-1-cold-start.png) |
| Toolbox | File open: summary and problems | [toolbox-2-file-open.png](ui-conventions/toolbox-2-file-open.png) |
| Toolbox | After `Fix` | [toolbox-3-fixed.png](ui-conventions/toolbox-3-fixed.png) |
| Toolbox | Transpose options | [toolbox-4-operation.png](ui-conventions/toolbox-4-operation.png) |
| Profiles | Device list | [profiles-1-browse.png](ui-conventions/profiles-1-browse.png) |
| Profiles | Roland TR-8S: test panel first | [profiles-2-device.png](ui-conventions/profiles-2-device.png) |
| Profiles | Sources section | [profiles-3-sources.png](ui-conventions/profiles-3-sources.png) |
