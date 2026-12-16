# Miditools — DESIGN.md

How every Miditools page looks: character, tokens, the app shell and the visual components. What the shell contains, the patterns, keys and words are in [`docs/ui-conventions.md`](docs/ui-conventions.md). Review on screenshots, not code.

## Character

- **The work surface is the hero:** Score's paper, Analyzer's cards, Practice's falling notes, Timing's report, Librarian's and Profiles' tables, Toolbox's roll. Everything else is a thin dark frame around it, the same in every tool.
- References: MuseScore and Dorico for the score view; a hardware sequencer or DAW transport bar for record and play; a well-made instrument editor for tables. A tool, not a website.
- Never: gradients, glass, glow, card grids as decoration, emoji icons, hero banners, marketing copy, the default look of a component library.

## Tokens

Defined once, in `packages/ui/src/tokens.css`, with these values. No colour, font, spacing or radius is defined anywhere else.

| Token | Value | Use |
| --- | --- | --- |
| `--font-ui` | `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | All UI text |
| `--font-num` | `ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace` | Numbers in readouts and tables (BPM, bar:beat, counts), `kbd` |
| `--frame-0` | `#17181a` | Page background |
| `--frame-1` | `#1f2124` | Bars, panels, notice, state card |
| `--frame-2` | `#2a2d31` | Inputs, buttons, hover |
| `--line` | `#383c42` | Borders, separators, pressed background |
| `--text` | `#e6e7e9` | Primary text |
| `--text-dim` | `#9aa0a8` | Secondary text |
| `--paper` | `#ffffff` | Paper (score, notation) |
| `--ink` | `#000000` | Ink on paper |
| `--accent` | `#e5484d` | **Only** record (armed, running), writing to a device, deleting for good, and anything needing attention; never colour alone |
| `--data` | `#4ea1ff` | The one data colour: charts, meters, readouts, notes in rolls, the dot of a connected MIDI chip |
| `--focus` | `#7aa7ff` | Keyboard focus ring, drop outline |
| `--s1` … `--s6` | 4 / 8 / 12 / 16 / 24 / 32px | Spacing; nothing else |
| `--r` | 3px | Control radius; paper and panels have none |
| `--fs-label` | 12px | Labels, status bar, tables |
| `--fs-body` | 13px | Body text |
| `--fs-title` | 15px | Panel and card headings, tool name |
| `--fs-big` | 22px | Position readout, verdict word |
| `--fs-readout` | 44px | One large readout per card or report (BPM, a verdict figure) |
| `--paper-shadow` | `0 2px 12px rgba(0,0,0,0.45)` | Under the paper only; the one shadow |
| `--appbar-h` | 40px | App bar |
| `--toolbar-h` | 44px | One tool-bar row |
| `--notice-h` | 32px | Notice bar |
| `--status-h` | 28px | Status bar |
| `--control-h` | 28px | Buttons, inputs, selects |
| `--control-h-sm` | 22px | Small buttons in tables and lists |
| `--panel-left` | 240px | Left panel |
| `--panel-right` | 280px | Right panel |
| `--panel-right-wide` | 320px | Right panel with charts (Timing's report, Practice's take) |

**Grades** (Practice's per-note grades; shared so any tool shows them the same way). Each grade also has its own mark, so it never rests on colour alone.

| Grade | On the frame | On paper (at least 4.5:1 on `--paper`) |
| --- | --- | --- |
| on | `--grade-on`: `var(--data)` | `--grade-on-paper`: `color-mix(in srgb, var(--data), var(--ink) 45%)` |
| close | `--grade-close`: `color-mix(in srgb, var(--data), var(--text) 40%)` | `--grade-close-paper`: `color-mix(in srgb, var(--grade-close), var(--ink) 40%)` |
| off | `--grade-off`: `color-mix(in srgb, var(--data), var(--text) 70%)` | `--grade-off-paper`: `color-mix(in srgb, var(--grade-off), var(--ink) 45%)` |
| missed | `--grade-missed`: `var(--accent)` | `--grade-missed-paper`: `color-mix(in srgb, var(--accent), var(--ink) 20%)` |
| extra | `--grade-extra`: `var(--text-dim)` | `--grade-extra-paper`: `color-mix(in srgb, var(--text-dim), var(--ink) 50%)` |

Rules:

- Weights 400 and 600 only. Nothing smaller than 12px, canvas text included: canvases read the tokens at runtime.
- Spacing and type use the scales; layout widths and heights use the bar, control and panel tokens. The fixed sizes in the component table below are the only other sizes.
- Paper stays black on white in every tool, identical to the PDF.
- Contrast at least 4.5:1 for text.

## App shell

Every tool page is one grid of seven regions, the same in all seven tools. What goes in each region: [`docs/ui-conventions.md`](docs/ui-conventions.md) §2.

```
┌ app bar (--appbar-h) ─────────────────────────────────────────────────────────────────────────────┐
│ Miditools / Score ▾   MIDI to editable notation          [view nav]   ● Demo sequencer ▾   ?    │
├ tool bar (--toolbar-h, one row at ≥1280px) ─────────────────────────────────────────────────────┤
│ ● ▶ ■ ⇄ │ 1:1 │ Clock 120.0  BPM [120] Tap  4/4 │ Metronome  Count-in │ …tool… ├ Undo Redo │ Open… Export ⚙ │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ notice bar (--notice-h; only when there is a notice; one line; dismissible)                      │
├ left panel (--panel-left) ┬ main area ─────────────────────────────────┬ right panel (--panel-right) ┤
│ ‹ Voices                  │                                            │ Selection                 › │
│ what you work from:       │  the work surface: paper, cards, falling   │ what you work on:           │
│ sources, lists, nav       │  notes, report, table                      │ inspector, options, results │
│                           │  empty → start card                        │                             │
├ status bar (--status-h) ──┴────────────────────────────────────────────┴─────────────────────────────┤
│ Input: Demo sequencer · 3 bars · 4 staves   Recorded 5 s. Transcribed 3 bars.    Space play  R record  ? keys │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- App bar, tool bar and status bar: `--frame-1`, separated from the rest by 1px `--line`. Main area: `--frame-0`; paper sits centred on it with `--paper-shadow`.
- Regions a tool doesn't need are left out, never left empty. A page with nothing for the tool bar leaves it out.
- At 1280px and wider, the frame above and below the main area is at most the app bar, one tool-bar row, the notice bar and the status bar: 148px with their four 1px borders. A tool adds no bars of its own. At a 1280 × 680 window that leaves the main area 532px with a notice and 565px without.
- Only the main area and the panels scroll.
- A collapsed panel is a strip `--status-h` wide with its title written vertically.
- Below 1100px the three columns become tabs above the main area and the tagline is hidden; below 1000px the status bar's key hints are hidden.
- No modal dialogs for everyday actions: options open in the right panel or a popover.

The shell on three tools, at a 1280 × 680 window and at 1024 × 768: [Score](docs/ui-conventions/shell-score-1280x680.png), [Practice](docs/ui-conventions/shell-practice-1280x680.png), [Librarian](docs/ui-conventions/shell-librarian-1280x680.png), [Score at 1024 × 768](docs/ui-conventions/shell-score-1024x768.png). Their work surfaces are today's screens; only the frame is the design.

**Score in the shell.** Score's main area has four states: **Connect** (the start card), **Recording** (the live piano roll), **Review** (the paper), and **Export**, which is the Export menu, whose PDF options open in the right panel.

## Components

All in `packages/ui`, built from the tokens above. Behaviour and wording: [`docs/ui-conventions.md`](docs/ui-conventions.md) §3.

| Component | Class | Look |
| --- | --- | --- |
| Button | `.btn` | `--control-h` high, `--frame-2`, 1px `--line` border, `--r` |
| Primary button | `.btn.primary` | Border `--text`, weight 600. One per view. |
| Write button | `.btn.write` | Border `--accent`, filled `--accent` on hover: writes to a device or deletes for good |
| Small button | `.btn.small` | `--control-h-sm` high, in tables and lists |
| Pressed state | `[aria-pressed="true"]` | `--line` background, `--text` border |
| Icon button | `.tbtn` | 36 × 32px, transport only; Record armed or running is filled `--accent` |
| Segmented control | `.seg` | `role="group"`, buttons with `aria-pressed`, shared borders |
| Chip | `.chip` | 20px high, `--frame-2`, `--r`; a removable chip has a `×` button |
| Badge | `.badge` | A state word in `--font-num` or `--fs-label`, 1px border; `.badge.warn` has an `--accent` border |
| Verdict | `.verdict` | The verdict word at `--fs-big`, weight 600, its statistic under it; only *loose* in `--accent`, with the word |
| State card | `.mt-state` | Centred in the main area, both ways (from the top, scrolling, when taller than the area), max width 560px, `--frame-1`, solid 1px `--line` border in every state (a problem shows in the words, never in the border), `--r`; heading `--fs-title`, at most two buttons |
| Notice bar | `.mt-notice` | One line, `--notice-h` high, under the tool bar, `--frame-1`, 3px left border: `--accent` for a problem, `--data` for information; `Dismiss` is a `.btn.small` |
| Popover | | `--frame-1`, 1px `--line` border, `--r`, max width 360px; one open at a time |
| Shortcut overlay | | A non-modal dialog named `Keys` under the app bar on the right: popover look, max width 640px, two columns (`Everywhere`, the tool's name) that stack in a narrow window; counts as the one open popover |
| Keys | `kbd` | `--font-num`, 1px `--line` border, `--r`, padding 0 `--s1` |
| Focus ring | `:focus-visible` | `outline: 2px solid var(--focus); outline-offset: 1px`; inside scroll areas offset `-2px` |
| Drop target | | Dashed 2px `--focus` outline round the main area while a file is dragged over the page |

- Every control has a visible focus ring and is reachable by keyboard.
- Loading shows a line of text in the area that loads, after 300 ms; never a spinner alone.
