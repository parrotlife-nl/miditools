# Miditools — DESIGN.md

The rules every piece of UI follows. Source: proposal §5.9. Review on screenshots, not code.

## Character

- The score is the hero: a white sheet in the middle, everything else a thin dark frame around it.
- References: MuseScore / Dorico score view; a hardware sequencer transport bar.
- Never: gradients, glass, glow, card grids, emoji icons, hero banners, marketing copy, default component-library look.

## Tokens (defined once in `packages/ui/src/tokens.css`)

| Token | Value | Use |
| --- | --- | --- |
| `--font-ui` | `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | All UI text |
| `--font-num` | `ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace` | BPM, bar, position, counts |
| `--frame-0` | `#17181a` | App background (frame) |
| `--frame-1` | `#1f2124` | Bars, panels |
| `--frame-2` | `#2a2d31` | Inputs, hover |
| `--line` | `#383c42` | Dividers, borders |
| `--text` | `#e6e7e9` | Primary text on frame |
| `--text-dim` | `#9aa0a8` | Secondary text |
| `--paper` | `#ffffff` | Score paper |
| `--ink` | `#000000` | Score ink |
| `--accent` | `#e5484d` | **Only** record, "active" (record button, armed, playing cursor, selected note), writing to a device, and anything needing attention (Core and conventions §7); never colour alone |
| `--data` | `#4ea1ff` | The one data colour: charts, meters, readouts, piano-roll notes in tools |
| `--focus` | `#7aa7ff` | Keyboard focus ring (accessibility, not decoration) |

- Spacing scale: 4, 8, 12, 16, 24, 32 px (`--s1` … `--s6`). Nothing else.
- Radius: 3 px (controls) and 0 (paper, panels). Shadow: one, under the paper only.
- Font sizes: 12 (labels), 13 (body), 15 (section titles), 22 (big numbers in the transport), 44 (`--fs-readout`: one large readout per card or report, such as BPM or a verdict figure). Weights 400 and 600.
- Score stays black on white in every theme, identical to the PDF.

## Layout

```
┌ transport bar (always visible): ● rec ▶ play ■ stop | clock status | BPM | meter | bar:beat | title ┐
├ channel panel (left, 260px) ┬ score (paper, centred, scrolls) ───────────────┬ inspector (right, 240px) ┤
│ voices: name, drum, visible │                                               │ selection / staff / bar  │
│ order, drum map             │                                               │ settings                 │
└ status line: device, messages, shortcuts hint ────────────────────────────────────────────────────────┘
```

Screens are states of this one layout: **Connect** (score area shows the setup sheet), **Recording** (score area shows the live piano roll), **Review** (score), **Export** (right inspector switches to export settings). No modal dialogs for everyday actions.

## Behaviour

- Shortcuts: Space play/stop, R record, Esc stop, ←/→ previous/next note, ↑/↓ semitone, Ctrl+↑/↓ octave, 1–6 duration (1 = 16th … 5 = half, 6 = whole), `.` dot, T tie, J respell, Delete rest, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, A accent, S staccato, G ghost.
- Musician words: bar, beat, voice, staff, count-in, take. Not: item, session, track-as-file.
- Every state has a designed message in the score area: no Web MIDI (Safari), permission denied, no devices, device unplugged, clock lost, nothing recorded.
- Visible focus ring on every control; contrast ≥ 4.5:1 for text; everything reachable by keyboard.
