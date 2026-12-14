# Miditools

| | |
|---|---|
| **Status** | Live: all seven tools |
| **Live** | https://miditools.parrotlife.nl |
| **Hosting** | Cloudflare Worker `miditools`: static assets from `dist/` (`wrangler.jsonc`) |
| **Deploy** | Automatic on push to `main` (GitHub Actions: checks, build, then `wrangler deploy`) |
| **Hub** | https://parrotlife.nl |

Browser tools for MIDI musicians. Everything runs in your browser: nothing is
uploaded, and your work is kept in the browser until you export it.

Every tool that talks to MIDI devices also has a simulated device, so you can
try it without hardware.

## The tools

### [Score](https://miditools.parrotlife.nl/score/): MIDI to editable notation

Play into it, or open a MIDI or MusicXML file, and get sheet music you can edit.

- Records with a count-in and metronome, or following your device's MIDI clock.
- Transcribes on a grid you choose, with key, meter, swing and drum notation.
- Lets you edit notes, ties, articulations, voices and chord symbols, with undo.
- Plays back with built-in sounds or to a MIDI output.
- Exports PDF, MIDI (as notated or as played) and MusicXML.
- Without hardware, choose **Demo sequencer (simulated)** as the input.

### [Analyzer](https://miditools.parrotlife.nl/analyzer/): live analysis dashboard

Shows what you are playing as you play it, or while a MIDI file runs.

- Cards for the chord now, chord progression, key, tempo, timing, groove,
  repeats, notes, velocity and MIDI activity, plus a written description.
- Cards can be added, moved and resized on the dashboard.
- Exports the session as MIDI, the analysis bar by bar, markers and images.

### [Practice](https://miditools.parrotlife.nl/practice/): learn parts, tighten timing

Plays a part, listens to your keyboard or pads, and scores each take on notes
and timing.

- Falling notes or notation view.
- Loop chosen bars, raise the speed step by step, or use Wait mode, which stops
  at each chord until you play it.
- Built-in packs for drums and keys (grooves, fills, scales, arpeggios,
  basslines and melodies), or your own MIDI files.
- Latency calibration, and a progress history you can export.

### [Timing](https://miditools.parrotlife.nl/timing/): clock, latency and drift tests

Measures how steady a device's MIDI clock is, how well it follows clock, the
round-trip latency of a MIDI connection, and drift between devices.

- Each report explains its numbers, and runs can be saved and compared.
- Exports runs, and their samples as CSV.
- Simulated devices (clock, loopback, follower, drift pair) under
  **Simulated (no hardware)**.

### [Librarian](https://miditools.parrotlife.nl/librarian/): back up what is stored in devices

Backs up the sounds, programs and patterns in your instruments, and keeps them
in a library you can compare and export.

- Backs up over SysEx, and restores to devices whose profile says how to write
  sounds back. Before writing, it shows what will change and takes a safety
  backup; after writing, it reads each slot back to check it.
- Backs up SD cards and drive folders (up to about 4 GB), byte for byte. It
  doesn't write to cards: to put files back, download the backup as a ZIP and
  copy the files by hand.
- Sends `.syx` files to devices that only receive sounds.
- Without hardware, use **Miditools Demo synth (simulated)** or
  **Miditools Demo FM (simulated)**.

### [Toolbox](https://miditools.parrotlife.nl/toolbox/): inspect, fix and batch-edit MIDI files

- Shows what is in a MIDI file and lists its problems, such as stuck or
  duplicate notes.
- Edits such as transpose, quantize, humanize, convert type 0 and 1, merge
  files and split drums per voice.
- Fits a file to a device: maps notes and checks what the device can play.
- Saves a series of edits as a recipe and runs it on many files at once.

### [Profiles](https://miditools.parrotlife.nl/profiles/): what Miditools knows about each device

Notes, controllers, storage and timing per device, each with its source. The
other tools use these profiles.

- Built on [MIDI Guide](https://midi.guide) data, General MIDI, and our own
  additions from the manuals.
- Test a device's profile on the device itself, and try SysEx in a sandbox.
- Add your own devices, and export corrections to send to MIDI Guide.

## Browsers

Web MIDI works in Chrome, Edge and Opera. Firefox asks you to install a site
permission add-on first, and asks again for SysEx. Safari has no Web MIDI: there
the tools open files, and the simulated devices still work.

## Development

Requires Node.js 22 or newer.

```sh
npm install
npm run dev                    # http://localhost:5173: start page; each tool at /<tool>/
npm test                       # unit tests (vitest)
npm run build                  # type check and production build to dist/
npm run test:e2e -- --port <n> # Playwright on a port of your choice
npm run verify -- --port <n>   # everything CI checks, stopping at the first failure
```

Other checks: `npm run check:licenses` (dependency licences), `npm run
check:dist` (Cloudflare asset limits), `npm run check:worktrees` (extra git
worktrees stay out of every tool's file search).

### Layout

| Folder | What is in it |
|---|---|
| `apps/<tool>` | One folder per tool: `index.html`, `src/` and `tests/` |
| `packages/core` | Shared runtime: Web MIDI and simulated devices, MIDI files, timeline, music theory, sound, storage, profiles |
| `packages/notation` | Score model, transcription, engraving with Verovio, MusicXML, MIDI export |
| `packages/ui` | Design tokens and shared interface parts |
| `profiles/` | Device data: General MIDI, MIDI Guide, our extensions, schemas ([profiles/README.md](profiles/README.md)) |
| `site/` | The start page and the 404 page |
| `e2e/` | Playwright tests |
| `tests/` | Repository-wide tests and shared fixtures |
| `scripts/` | Build, check and CI scripts |
| `docs/` | The overview, the Core spec and one proposal per tool |

A tool imports a package by its name only (`@miditools/core`, never a file
inside it); `tests/architecture.test.ts` enforces this. Tools never import each
other. How the tools share code, files and storage is in
[docs/Miditools — Core and conventions.md](docs/Miditools%20—%20Core%20and%20conventions.md);
the interface design is in [DESIGN.md](DESIGN.md).

## Deployment

The site is static, served by Cloudflare Workers static assets (`wrangler.jsonc`,
Worker `miditools`, custom domain miditools.parrotlife.nl). GitHub Actions checks
every push and pull request; each pull request gets a preview URL. Pushes to
`main` deploy when the repository has two secrets:

- `CLOUDFLARE_API_TOKEN`: an API token with the *Edit Cloudflare Workers* template
- `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account id

Without them the deploy step is skipped. Never deploy by hand.

## Licence

MIT, see [LICENSE](LICENSE). Verovio (LGPL-3.0) is shipped unmodified as a
separate, replaceable file; MIDI Guide data is used under its own licence. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
