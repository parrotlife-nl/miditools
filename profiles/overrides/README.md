# profiles/overrides/

Temporary corrections of MIDI Guide data (Profiles proposal §4, §6), one file per device at
`<Manufacturer>/<Device>.mtdevice`, named exactly like the MIDI Guide CSV or the extension it corrects. Licence:
CC BY-SA 4.0, like the data it corrects.

An override exists only while its correction waits upstream: it names the MIDI Guide pull request that carries it, and
is deleted once that pull request is merged and `midi-guide/` is updated to a commit that has it. A correction without
an upstream pull request has no place here.

```json
{
  "app": "miditools",
  "kind": "device-override",
  "schemaVersion": 1,
  "upstream": "https://github.com/pencilresearch/midi/pull/<number>",
  "identity": { "id": "<profile id>", "manufacturer": "<as in MIDI Guide>", "model": "<as in MIDI Guide>" },
  "controls": [{ "section": "<section>", "parameter_name": "<name>", "cc_msb": 0 }],
  "triggers": [{ "section": "<section>", "sound_name": "<name>", "note_number_default_value": 36 }],
  "sources": [{ "about": ["controls"], "source": "<where the correction comes from>", "status": "hardware" }]
}
```

- Schema: `schemas/device-extension.schema.json` (kind `device-override`); `upstream` is required.
- `identity.id` must be the id of the profile it corrects (the extension's, else the one derived from the MIDI Guide
  model name).
- `controls` and `triggers` rows replace the base row with the same section and name, or are added. Other sections
  (`engine`, `voices`, ...) correct the extension the same way: an override is the last layer.
- The resolved profile lists every applied override's pull request in `base.overrides`.
- The build fails for an override whose device has neither a MIDI Guide file nor an extension.

No override is needed yet: none of the pinned MIDI Guide rows has a correction waiting upstream.
