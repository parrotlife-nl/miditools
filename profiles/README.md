# profiles/

Device data, the music vocabulary and the schemas of Miditools' own files (Profiles proposal §6, Core spec §5.3–§5.4). Tools read all of it only through the profile API in `packages/core` (`src/profiles/`).

| Folder | What | Licence |
| --- | --- | --- |
| `midi-guide/` | Pinned, unchanged copy of [MIDI Guide](https://github.com/pencilresearch/midi) CSVs for the devices Miditools extends; the commit is in `source.json` | CC BY-SA 4.0 (`midi-guide/LICENSE`), Pencil Research and contributors |
| `extensions/<Manufacturer>/<Device>.mtdevice` | What MIDI Guide has no columns for: identity, voices, engine, sequencer, storage, timing, sources, notes | CC BY-SA 4.0 |
| `overrides/<Manufacturer>/<Device>.mtdevice` | Temporary corrections of MIDI Guide rows, each with its upstream pull request; format in `overrides/README.md` (none yet) | CC BY-SA 4.0 |
| `general-midi/` | The built-in default profile, already in resolved form | CC0 1.0 |
| `vocabulary/` | `vocabulary.json`: modes, numerals, chord suffixes, swing presets, voice ids | CC0 1.0 |
| `schemas/` | JSON Schemas: envelope, device extension (`.mtdevice`), resolved device profile, profile index (`index.json`), vocabulary, upstream to-do list | CC0 1.0 |
| `upstream-todo.json` | Devices not in MIDI Guide yet, with where their MIDI chart is | CC0 1.0 |

Manufacturer and device names (folder and file names, `identity.manufacturer` and `identity.model`) match MIDI Guide's exactly, so an extension finds its CSV by path.

**Resolving** runs at build time (`scripts/profiles.ts`, called by the Vite plugin): MIDI Guide + extension + overrides → one JSON per device at `/data/profiles/<version>/<id>.json`, plus `index.json`. `<version>` is the repository version in `package.json` (Profiles proposal §9). A voice or CC type pointing at a MIDI Guide row that isn't there fails the build. Each resolved row carries `origin` (`midi_guide`, `override` or `extension`) and each profile `layers` (`midi_guide`, `extension`: booleans; `overrides`: a count), so tools can show where a row comes from; General MIDI's rows are `extension`. Every resolved profile and `index.json` carry an `attribution` list (work, creator, licence, link, changes), and MIDI Guide's licence text is published next to them as `LICENSE-midi-guide.txt`, as CC BY-SA 4.0 asks of shared adapted data.

**Storage recipes.** An extension's `storage.routes[]` say how the Librarian reaches each item type: `sysex_storage_recipes` on sysex and receive_only routes, `file_storage_recipes` on files routes, each keyed by item type (schema: `sysexStorageRecipe`, `fileStorageRecipe` in `device-extension.schema.json`; template syntax and the functions that use them in `packages/core/README.md`). Write them from the maker's MIDI implementation, cite it in `sources`, and test them in Profiles' SysEx sandbox. A made-up example (not a real device):

```json
{ "type": "sysex", "items": ["program"], "level": "keep",
  "sysex_storage_recipes": { "program": {
    "request": "F0 42 {channel+0x30} 00 01 51 1C {slot:2:lsb} F7",
    "response": "F0 42 {channel+0x30} 00 01 51 4C {slot:2:lsb} {data} F7",
    "length": 47, "messages": 1, "packing": "7bit-msb-first", "pace_ms": 50,
    "write": "F0 42 {channel+0x30} 00 01 51 11 {slot:2:lsb} F7",
    "name": { "offset": 4, "length": 12, "encoding": "ascii" } } } }
```

A Roland-style recipe adds `"checksum": { "type": "roland", "from": 7 }` and a `{checksum}` byte before F7; a files route has e.g. `"file_storage_recipes": { "pattern": { "folder": "BACKUP", "file": "PTN{slot+1:2}.PRM" } }`.

**Facts and sources.** Every extension lists its `sources` with a verification status (`hardware`, `documentation`, `community`, `untested`). A source's `about` lists the dotted paths into the profile it speaks for (`["engine.polyphony", "timing"]`, `["storage.routes.level"]`, a map key as in `["engine.cc_types.VCO 1 wave"]`); the validator refuses a path the profile schema doesn't have. Page references and which part of a section go in `detail`. Data not yet sourced is not guessed: it is a `notes` line starting with `TODO`. A TODO whose fix belongs in MIDI Guide (a wrong row, missing rows, a triggers file to send) starts with `TODO(upstream): `; Profiles' Contribute lists exactly those lines. A notes line starting with `Attribution: ` is reserved for exported files: a bare `.mtdevice` shared alone carries its CC BY-SA credits there, as JSON after the prefix (`ATTRIBUTION_NOTE` in core). The repository's extensions and overrides never carry it, because their credit is derived when they are resolved; the build refuses one that does.

**Not in MIDI Guide yet.** `upstream-todo.json` (schema `upstream-todo.schema.json`) lists devices MIDI Guide has no file for, so someone can write their CSV upstream: `manufacturer` and `model` (spelled as MIDI Guide would), and `chart` with the manual's title as printed, its `edition` and the PDF `pages` (as a PDF viewer counts them, e.g. `"17, 25, 28–29"`; left out when the manual has no chart). Facts only, never manual text. Entries are sorted by manufacturer, then model, and a device that gets a profile leaves the list. The build validates it and publishes it next to `index.json`; Profiles' Contribute lists it beside the `TODO(upstream)` lines (`loadUpstreamTodo` in core).

**Rule:** if MIDI Guide has a column for it, it goes upstream to MIDI Guide (via an override until merged), never into an extension.
