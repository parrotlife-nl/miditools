# @miditools/core

The runtime every tool shares (Core spec §3). Import only from `@miditools/core`.

## MIDI, scheduling and simulated ports

All times are milliseconds on the `performance.now()` timeline (Core spec §4.2).

### Ports (`src/midi/`)

One interface for hardware and simulated ports (Core spec §4.1). Nothing outside `src/midi/` touches Web MIDI.

```ts
const hub = new MidiHub();               // { sysex: true } only for tools that need SysEx
await hub.request();                     // hub.status: 'unsupported' | 'idle' | 'requesting' | 'denied' | 'ready'
hub.add(new DemoSequencer());            // simulated ports join the same list
hub.onStateChange((port) => render());   // plugged, unplugged, added, removed
const off = hub.input(id)?.addListener(({ data, timeStamp }) => record(timeStamp, data));
hub.output(id)?.send([0x90, 60, 100], performance.now() + 50);
```

`timeStamp` is always on the `performance.now()` timeline. Web MIDI's own event stamps can be off by a constant
(about 20 ms early in Chromium on Windows); the input corrects that per port from the smallest delay between a stamp
and its handler (`midi/stamps.ts`), so tools never see raw event stamps. The offset applies from the first message; times
from one input never step back while it settles.

Use several inputs and outputs at once; a voice is a port plus a channel. Recognise devices by `port.name`.

**SysEx request and answer** (`exchangeSysex(ports, request, { accept, count, timeoutMs, paceMs, clock, signal })`): exchanges on one output run one at a time, because replies carry no request id; `signal` cancels one while it is queued or waiting. It sends
`request` on `ports.output` and resolves with the `count` SysEx messages on `ports.input` that `accept(data, index)`
takes (default 1, timeout 2000 ms from sending or the last part). Too slow: `SysexTimeoutError` with `received`.
`paceMs` is the least time between two requests on the same output, kept across calls. Storage recipes read through it.
Raw mode (`exchangeSysex(ports, request, { until: { quietMs, maxMs }, paceMs, clock, signal })`, for the SysEx sandbox)
resolves with every SysEx message that arrives once the request is sent, no matching, as `{ t, data }[]` with `t` in ms
after sending; other messages are ignored. It ends `quietMs` after the last message (or after sending, if none came)
or at `maxMs` after sending, whichever is first; an empty list is an answer, not an error. It takes its turn in the
output's queue like any exchange, and `signal` aborts it the same way. `quietMs` must be > 0 and `maxMs` >= `quietMs`.
Both modes listen from just before `send()`: a reply that arrives while `send()` is still running (a device answering
at once, a send that takes time) is collected like any other, and in raw mode the line is quiet from its arrival.

**Bytes** (`src/midi/bytes.ts`): `parseBytes('F0 7E 7F 06 01 F7')`, `formatBytes(bytes)`. `splitSysex(bytes)` splits a
typed or pasted byte stream into `{ messages, stray }`: whole F0 … F7 messages, and every other byte in stream order.
Realtime bytes (F8–FF) inside a message are stray and the message goes on; a message cut short by another F0 (which
starts the next), by any other status byte, or by the end of the stream is stray, that status byte too.

### Scheduler (`src/scheduler/`)

One scheduler for all tools. Events within the look-ahead (200 ms) go to the port with their timestamp; a worker
tick refills it, so output keeps time in a hidden tab.

```ts
const s = new Scheduler();
s.send(output, [0x90, 36, 100], t);                          // one message
s.at(t, (t, late) => synth.click(audioTimeOf(t), true));     // a callback ahead of t (audio)
s.pattern({ start, intervalMs: 500, count: 16, events: (i, t) => [{ t, output, data: [0x99, 37, 100] }] });
const clock = s.midiClock([outA, outB], { bpm: 120 });       // 24 ppq
clock.start(t); clock.setTempo(126, t2); clock.stop(t3);      // also continue(), songPosition(), run()
s.onSent((e) => reference.push(e.t));                        // scheduled times, for measurements
s.stats.late;                                                // events handed over after their time
s.stop();                                                    // nothing from now on; s.stop(t) ends at t (also from an at() callback)
```

When nothing is scheduled the worker is paused, not ended, so sparse one-off events reuse it; `s.stop()` ends it.

`stop(t)` drops everything scheduled at or after `t`. What was already handed to a port (up to the 200 ms
look-ahead) can only be recalled where the port can clear its queue: `clear()` returns false where it cannot
(Chrome has no `MIDIOutput.clear()`), and those messages still go out. Ending notes that sound at `t` and a
running MIDI clock is the caller's job: send note-offs or All Notes Off, and MIDI Stop, at `t`.

`Metronome` runs on a scheduler; the caller makes the sound. `start({ segments, tempo, meterMap, countInBars? })`
takes the take's timeline and a tempo map and a meter map in ticks (both required, each with an entry at tick 0; a
fixed tempo is `[{ at: 0, bpm }]`). It clicks on every beat of the piece's meter in force, accent on beat 1 of the
piece's own bar (bar lines as `barSeries`/`buildBars` lay them out; compound meters count dotted quarters, 6/8 = 2
beats), played through the segments: a `Segment { at, from, to, rate }` plays piece time `from` up to `to`
(exclusive, ms at 100 %) from clock time `at` at `rate` (tempo % ÷ 100). A plain run from bar 1 is
`[{ at: origin, from: 0, to: Infinity, rate: 1 }]`. The list is read live: grow the last `to` or push a segment while
running, as long as it starts after what was already handed to the scheduler. A segment that starts where the last
one ended (wait mode) continues the beats, so a beat on the held chord sounds once, when the next segment starts; one
that jumps (a loop pass) starts them again at its `from`. The count-in (0, 1 or 2 bars) comes once, before
`segments[0].at`, at the tempo and meter of the bar containing `segments[0].from` scaled by its rate, and always
clicks; beats after it click while `enabled`, read as each click is handed over. A click more than `maxLateMs` late is
skipped. The timeline helpers are exported too (`timeline/segments.ts`): `clockOf`, `segmentAt`, `pieceAt`,
`PieceEvent`, `Stream`, `listStream`, `beatsFrom` and `SegmentFeed`, a scheduler source that plays any piece-time
stream (a backing track, say) through the same segments.

**Audio time** (`src/sound/audioclock.ts`): `new AudioClock(ctx).toAudio(t)` gives the AudioContext time (s) at
which a sound is heard at `performance.now()` time `t` (ms). It maps through `getOutputTimestamp()`, so output
latency is included, re-reads it on every call (the audio clock drifts) and smooths each reading by a tenth; a jump
of more than 20 ms (resume, device change) is taken at once. Without the timestamp (Safari), or with the context
not running, it maps from `currentTime`. Tests pass a fake context and a `now` function.

**Page clock and `?simspeed=N`** (`src/scheduler/accelerated.ts`): `pageClock(location.search)` is
`performanceClock`, or an `AcceleratedClock` at speed N for end-to-end tests of simulated ports (`simSpeed(search)`
reads N: 1 when absent, 0 or not a number; a negative N throws). `new AcceleratedClock(speed, base?)` runs `speed`×
its base clock (default `performanceClock`; tests pass a `VirtualClock`). `createScheduler(clock)` makes the page's
scheduler on a clock: the default one on `performanceClock`, otherwise ticking on the clock itself, with look-ahead
and refill scaled by an accelerated clock's speed so they stay 200 ms and 25 ms of real time.

### Simulated ports (`src/simulated/`)

Same interface as hardware, deterministic with a `seed`. Delays and jitter take a `Distribution`: a number,
`{ kind: 'normal', mean, sd }`, `uniform`, `lognormal` (`{ mu, sigma }`), `list` or `mixture` (for heavy tails).

- `DemoSequencer`: a sequencer input (Start, clock, a 4-bar pattern).
- `createClockSource({ bpm, tempoErrorPpm, jitter, driftPpmPerMinute, drop, extra, autoStartMs })`: clock with Start/Stop; with `autoStartMs` it starts by itself that long after the first listener arrives.
  `drop` and `extra` take `{ probability?, pulses? }`; an extra pulse goes halfway after pulse k. `dropped` and
  `extras` list the pulse numbers; `idealTimes` the true pulse times.
- `createLoopback({ delay, loss, byteMs, queueLimitBytes })`: `{ output, input, sent, lost, overflowed }`; what is
  sent comes back, respecting send timestamps. `byteMs: DIN_BYTE_MS` (0.32) makes it a DIN cable: messages queue on
  the wire, and with `queueLimitBytes` a message sent while more bytes wait is lost (`overflowed`, apart from `lost`).
- `simulatedDeviceFor(profile, { sound: [{ slot, data }] }, options)`: a SysEx device for a profile, items keyed by
  item type and answered through the profile's SysEx storage recipes (a type without one throws `StorageRecipeError`);
  `options` are `createSysexDevice`'s without `identity` and `storage`, `writable` required.
  It answers the Identity Request with `profileIdentityReply(profile, deviceId)`: the `identity_reply` pattern with
  `xx` as 00 (as `deviceId` in byte 2) and `..` as nothing, so `findByIdentity` recognises it; without a pattern a
  Universal Identity Reply from `sysex_manufacturer_id` (family, model, version 00); without either no reply.
- `createSysexDevice({ writable, rules, replyDelay, gapMs, deviceId, channel, storage, drop, badChecksum })`: answers
  requests from a table (hex text, `??` wildcards); Identity Reply by default. `storage: [{ type, recipe, items: [{
  slot, bank?, data }] }]` makes it answer a storage recipe's dump requests with packed, checksummed dumps
  (`buildStorageDump`) of the unpacked `data`. Without `deviceId` it answers on `SIMULATED_DEVICE_ID` (0x10).
  - `writable` (required): true stores a received write (`readStorageWrite`: it matches the recipe's `write` on the
    device's id and channel, has {data} and a right checksum) for the slot and bank read from the message where the
    template has {slot} and {bank} (slot 0 and no bank where it has none); later dump requests for that slot answer
    the stored data. A write without {data} (a store command), or with data no dump of the recipe can hold, changes
    nothing. False ignores writes. `memory(type, slot, bank?)` gives a slot's current unpacked data (a copy), or
    undefined.
  - `drop(request, index)`: true sends no reply to that request; `index` counts every request received, from 0.
    A dropped write is still stored.
  - `badChecksum(request, index)`: true sends a storage reply with each message's checksum byte one higher
    ((right + 1) & 7F, `storageChecksumIndex`). Replies from `rules` and the Identity Reply are sent unchanged.
    With `badChecksum` set, a storage recipe whose response has no checksum throws `StorageRecipeError` when the
    device is created.
  - Each storage entry keeps its own slots: two item types can use the same slot number.
- `createFollower({ offset, pulsesPerNote, startResponseMs, tempoLagBeats })`: follows clock sent to its output,
  plays notes on its input. `startResponseMs`: first note no earlier than that after Start. `tempoLagBeats`: notes
  inside a beat keep the old tempo for that many beats after a tempo change. `setPulsesPerNote(n)` changes the grid between runs.
- `createFreeRunner({ bpm, tempoErrorPpm, jitter, startAt, channel, note })`: a device on its own clock, a note every
  beat from `start(t)` (or `startAt` once someone listens); no clock input. Two drift apart by their ppm difference.
- `createPlayer({ crosstalk, seed })`: `play(events, origin)` delivers each `{ t, data }` with timeStamp exactly
  `origin + t`; a new `play` replaces a running one. `stop()` drops what is queued and sends note-offs now for held
  notes. `crosstalk: [{ from, to, minVelocity, afterMs, level, channel? }]`: a note-on on `from` at `minVelocity` or
  more adds a hit on `to` `afterMs` later at round(velocity × `level`) (none if that rounds to 0), on the source's
  channel unless `channel` is given, with a note-off `CROSSTALK_GATE_MS` (10) later whatever the source's gate.
- `createTapper({ audioDelayMs, offset, note, channel, velocity, seed })`: `{ input, click, stop }`; pass `click` to the
  `Metronome` as its `ClickFn`; a click at `t` gives a tap at `t + audioDelayMs + offset`, note-off `TAP_GATE_MS` (20) later.
  Default channel 10, note 37, velocity 100. `stop()`, like the player's, drops the taps still queued and sends a
  note-off now for a tap still sounding.
- `createReceiver()`: `{ output, received, clear }`; `received` keeps every message sent, `{ t, data }`, with `t` the
  timestamp the tool gave `send` (or the send time without one). A future-timestamped message appears once the clock
  reaches it; `output.clear()` drops it before then.

Every simulated port also takes `sysex` (default false: SysEx throws an `InvalidAccessError`, like Web MIDI without
the permission; `hub.add(port)` sets it to the hub's `sysex`) and, for inputs, `timestampGridMs` (floors delivered
timestamps, e.g. 1 for the coarse stamps some browsers give).

### Tests in virtual time

Pass one `VirtualClock` to the scheduler (`clock`, `ticks: clock.ticks()`) and to every simulated port (`clock`),
then `clock.advanceTo(t)`: minutes of MIDI run instantly and the same way every time. Measure with core's statistics
(`clockJitter`, `latencySpread`, `tempoAccuracy`, …). See `tests/clock-loopback.test.ts`.

## Lossless MIDI files (`src/files/smf/`)

For tools that open a Standard MIDI File and save it again (Toolbox §14): what a tool doesn't change comes back as
it was. `importMidiFile` and `writeSmf` (`files/midifile.ts`, `files/midiwrite.ts`) stay the lossy recording
import and simple export.

```ts
const { file, skipped } = readMidiFile(bytes);   // throws only when there is no MIDI header at all
// file.format: 0 | 1 | 2; file.division: { ppq } or SMPTE { fps, ticksPerFrame }, as found
// file.tracks[i]: { events: { tick, ev }[], end }   ev in midi-file's shapes, without deltaTime
// file.chunks: { id, data, afterTrack }[]           e.g. Yamaha XF blocks; afterTrack 0 = right after the header
const out = writeMidiFile(file);                 // Uint8Array
```

- Kept: every event (unknown meta, SysEx including divided and escape `F7` packets, sequencer-specific), track
  order, the order of events at equal ticks, each track's end tick, note-offs written as note-on velocity 0
  (`byte9`), running status (`running`, midi-file's flags), and unknown chunks at their place among the tracks.
- Read → write → read gives the same model; for a file written the standard way the bytes are identical too.
  Not kept: running status across meta or SysEx (written with a status byte), longer-than-needed lengths, extra
  header bytes, a RIFF wrapper (written as a plain `.mid`).
- Damaged files are read as far as they go; `skipped` lists in plain words what was left out or repaired (a track
  cut short, a broken event, a missing end marker, garbage between chunks).
- Events without `running` get their own status byte, so events a tool creates never depend on what precedes them.

## midicsv (`src/files/midicsv.ts`)

Event logs as midicsv-style CSV (Core spec §4.7), the record format of midicsv and csvmidi, to and from the same
model as the MIDI file reader.

```ts
const csv = writeMidiCsv(file);          // "0, 0, Header, 1, 2, 480\n1, 0, Start_track\n…"
const model = readMidiCsv(csv);          // throws MidiCsvError naming the line on anything it can't read
```

- Every event survives the round trip except the running-status flag (written back as full status bytes) and
  chunks other than the tracks; `readMidiCsv` gives `chunks: []`.
- Strings are ASCII: `""` for a quote, `\\` for a backslash, `\ooo` octal for every other byte outside 32–126.
- Note-off written as note-on velocity 0 stays `Note_on_c …, 0`; pitch bend is 0–16383 (8192 centre); SMPTE offset
  and time signature fields are the raw bytes, as midicsv writes them.
- Blank lines and lines starting with `#` or `;` are skipped.

## Setups (`src/setup/`)

The shared setup model (Core spec §4.3): named combinations of ports and devices with what was measured on them.
One record in the `setups` namespace holds every setup and the current one, so every tool sees the same list.

```ts
const s = newSetup('Studio');                          // browser and OS filled in; not saved yet
s.ports = { input: { id, name }, output: { id, name } };
s.devices = [{ alias: 'Bass', profile: 'tb3', port: s.ports.output, channel: 2 }];
await saveSetup(s, { makeCurrent: true });

const { setups, current } = await listSetups();        // oldest first
const here = await currentSetup();                     // null when none is chosen
await updateSetup(here.id, (x) => { x.roundTripMs = 1.9; });   // measurements: under a lock, across tabs
onSetupChange(() => refresh());                        // this tab and others
```

- Who writes what: Timing the precision `floor` and `roundTripMs`, Practice `audioLatencyMs`; every live tool reads
  them and `devices`. `ports` is keyed by role (`input`, `output`, and any a tool adds, as Timing's `inputB`).
- Device `channel` is 1–16 as the device shows it; `alias` is unique within a setup; `polyphony` overrides the
  profile.
- Saving checks the record first (`profiles/schemas/setups.schema.json` plus unique ids and aliases), so a mistake
  throws `SetupError` and stores nothing. Another schema version or a damaged record is refused with `SetupError`.
- All reads return copies.

## Device profiles and vocabulary (`src/profiles/`)

Every tool reads device data only through these functions (Core spec §3, §5.3); the data lives in `profiles/`
(see `profiles/README.md`). Field names in profiles are the JSON's own (MIDI Guide columns, snake_case).

```ts
const profiles = profileLoader();                 // fetches /data/profiles/<PROFILES_VERSION>/, validates, caches
const index = await profiles.index();             // id, maker, model, device_type, what is known, TODO count, verification
searchProfiles(index, 'roland tr8', { device_type: 'drum_machine', verification: 'hardware', known: ['notes'] });
findByIdentity(loadedProfiles, reply);            // first profile whose identity_reply matches, or null
matchIdentity(reply, 'F0 7E xx 06 02 41 .. F7');  // xx: any byte, ..: any run of bytes (none included)
const tr8s = await profiles.profile('tr8s');      // 'gm' needs no fetch
const p = profileOrDefault(assignment?.profile);  // General MIDI when a device has none

ccName(p, 74);              // device name, else the General MIDI name (fallback = false: device only)
ccType(p, 20);              // { type: 'offset', centre: 64 } | 'choice' with positions | 'switch' | 'level'
programName(p, 38);         // 0-based Program Change value → name (General MIDI's 128)
voiceNote(p, 'kick');       // 36; null for a melodic voice
voiceForNote(p, 42);        // 'hihat_closed' (primary voices win over _alt)
closestVoice(tr8s, 'snare_electric'); // 'snare': the nearest voice the device has (the vocabulary's fallback list, one hop)
noteName(p, 60);            // voice name, else the MIDI Guide note row (GM drum map)
drumVoices(p);              // [id, voice] with notes, in note order
noteRange(p); polyphony(p); // engine facts; polyphony null when unknown (the setup's override wins)
p.voices; p.engine; p.sequencer; p.storage; p.timing; p.controls; p.triggers; p.sources; profileTodos(p);
```

Voices are keyed by vocabulary ids (`kick`, `hihat_closed`, `bass`, `synth`; `kick_alt` for an alternate sound),
each with `name`, `note` (null when melodic), MIDI Guide `channel` where given, and its `controls` (name, `cc` or `nrpn`).

Each of `p.sources` has `about`, the dotted paths into the profile it speaks for (`["engine.polyphony", "timing"]`),
an optional `detail` (page references, which part of a section), `source` and `status`. `validateExtension` and
`validateProfile` refuse a path that names no place in `device-profile.schema.json`; `sourcePathProblems(path)` gives
the reasons for one path. A segment under a map (`voices`, `engine.cc_types`, the storage recipes) is a key, checked
against the map's key rule (`engine.cc_types.VCO 1 wave`); a path goes on through an array into its items
(`storage.routes.level`).

**Browse** (`searchProfiles(index or entries, query, filters)`): every word of the query must appear in maker plus
model, case and punctuation ignored (`tr8s` finds TR-8S); filters `manufacturer` (exact), `device_type` (one or a
list), `verification` (at least one fact at that status) and `known` (all listed). Index order is kept. An index
entry's `verification` lists the statuses its facts carry, strongest first: those of its `sources`, plus `community`
for MIDI Guide rows; absent when no fact states one.

**Identity** (`matchIdentity`, `findByIdentity`): matches an Identity Reply against `identity.identity_reply`. The
index carries no patterns, so `findByIdentity` takes loaded profiles.

**Storage recipes** (`src/profiles/storage.ts`): how a device gives up and takes back one item type, in the
profile's `storage.routes[]`: `sysex_storage_recipes` (sysex and receive_only routes) and `file_storage_recipes`
(files routes), each keyed by item type. Profiles' SysEx sandbox and the Librarian use these functions and write no
recipe logic of their own; "storage recipe" always, never just "recipe" (Toolbox has `.mtrecipe`).

```ts
const recipe = profile.storage.routes[0].sysex_storage_recipes.program;
fillStorageRequest(recipe, { slot: 300, channel: 1 });      // F0 42 30 00 01 51 1C 2C 02 F7
const item = await readStorageItem({ input, output }, recipe, 300, { channel: 1 }); // paced; SysexTimeoutError
item.messages; item.data; item.name; item.problems;          // unpacked data; wrong lengths and checksums listed
matchStorageResponse(recipe, msg, { slot: 300, channel: 1 }); checkStorageLength(recipe, msgs);
verifyStorageChecksum(recipe, msg); storageChecksum('roland', bytes); storageChecksumIndex(recipe, msg); // -1: none
checkStorageItem(recipe, msgs, { slot: 300, channel: 1 });    // one verdict for a received item (below)
matchStorageWrite(recipe, msg, { deviceId: 0x10 });          // is this message the recipe's write?
storageWriteHead(recipe);                                     // fixed start of the write; null = any byte
readStorageWrite(recipe, msg, { deviceId: 0x10 });           // { slot?, bank?, data, checksum }; null also for a placeholder read twice with two values
pack7bit(data, '7bit-msb-first'); unpack7bit(packed);         // also '7bit-msb-first-reversed', 'none'
decodeStorageItem(recipe, msgs); decodeStorageName(recipe, data);
buildStorageDump(recipe, params, data);                      // what the device sends (tests, the simulated device)
fillStorageWrite(recipe, params, data);                      // the store message; writing itself is the tools' (Librarian §11)
storageFilePath(fileRecipe, { slot, bank, name }); matchStorageFile(fileRecipe, 'ROLAND/BACKUP/PTN_1_05.PRM');
```

SysEx templates are hex bytes and placeholders: `{device}`, `{channel}` (0-based nibble, from `channel` 1–16),
`{bank}`, `{slot}` (0-based), `{message}` (responses: index within the item); each takes `+offset` (decimal or
`0x` hex) and `:width` in 7-bit bytes, most significant first or `:lsb` (`{slot:2:lsb}`). `{data}` is the packed
item data (exactly once in a response, where it is the run of any length; at most once in a write), `{checksum}` one
byte over `checksum.from` up to itself (`roland`, `sum7`, `xor7`); `xx` any byte in responses. A placeholder
without a value matches any byte; a value that doesn't fit throws `StorageRecipeError`. File patterns are text with
`{slot}`, `{bank}` (`+offset`, `:width` zero-padded digits), `{name}` and `*`, matched without regard to case.
`checkStorageItem` is the verdict every tool shows: per message `match` (as `matchStorageResponse`, with
`message: i`), else `mismatchAt` (first byte that doesn't fit; the message length when it ends early: the bytes
after `{data}` are read from the end) and `expected` (two hex digits, or "any byte" for a missing byte), and
`checksum` when the recipe has one; `length` (sizes against `length`), `count` (against `messages`, default 1, else
null) and `name` (when every message matches and the recipe has a name location, else null).
`validateExtension` and `validateProfile` also run `storageRecipeProblems` (route type, items, templates,
checksum placement, per-message lengths). The byte pattern code of `identity_reply` is shared: `matchBytePattern`.

**Resolving** (`resolveProfile({ controlsCsv, triggersCsv, pin, extension, overrides })`) merges MIDI Guide rows, an
extension and overrides into one profile and throws `ProfileError` with every broken reference listed. A CSV needs `pin`
(the type demands it; `undefined` is refused at run time too): the MIDI Guide copy it came from, which the profile
credits, or `null` when the rows are the user's own (no MIDI Guide base, layer or credit). An extension or overrides
need `attribution` (the type demands it; refused at run time too), because only the caller knows whose they are: the
profile's `attribution` is the MIDI Guide credit from `pin` (`midiGuideAttribution`), then the caller's list
(`scripts/profiles.ts` passes `[EXTENSIONS_ATTRIBUTION]` for the repository's own data). It runs at
build time for `profiles/` (`scripts/profiles.ts`; an override in `profiles/overrides/` whose device has no MIDI Guide file or extension fails the build) and in the browser for user-made profiles.
Every control and trigger row carries `origin` (`RowOrigin`): `midi_guide` (the pinned CSV, unchanged), `override` (an
override's row, replacing the row with the same section and name or adding one) or `extension` (Miditools' own rows
or the user's own CSV rows: General MIDI, or a CSV resolved with `pin: null`; extension files carry no rows). `layers` says what the profile was built from: `{ midi_guide, extension,
overrides }`, two booleans and the number of overrides applied (General MIDI: `{ false, true, 0 }`). `validateExtension`,
`validateProfile`, `validateProfileIndex` and `validateVocabulary` check the envelope first and refuse another `schemaVersion` with a clear
message, then the JSON Schema in `profiles/schemas/`. `parseMidiGuideControls` / `writeMidiGuideControls` (and the
`Triggers` pair) read and write MIDI Guide CSV unchanged, for imports and upstream contributions.
**Refusals** (`ProfileError`): `e.problems` lists every reason as `{ path, message }`, and `e.message` is the
first line with each problem's message on its own indented line below. `path` is the JSON path of the place the
problem is about, in dotted keys and `[i]` indices (`engine.polyphony`, `sources[2].about`,
`voices.snare.controls[0]`, `storage.routes[0].sysex_storage_recipes.sound.response`); a map key goes after its dot
as it is, spaces and dots included (`engine.cc_types.VCO 1 wave`). `null` means the whole file: a problem with the
root object, another kind or `schemaVersion` (thrown with no list, so the one problem is the message itself), or inputs
that disagree with each other while resolving (CSV rows for another device, an override for another id). A missing
key sits at the object that lacks it (`(root): missing layers` has path null).
`locatedSchemaProblems(value, file)` gives schema problems with their paths; `schemaProblems` only their messages.
**Tools' own files**: `validateFile(value, file, kinds, what)` checks the envelope, then the schema `file` in
`profiles/schemas/`, and throws `ProfileError`. `mtlib.schema.json` (kind `device-backup`) is the manifest.json of a
Librarian `.mtlib` backup; no unknown keys at the top level, in `device`, items, `failed`, `originals`, `files` or
`failedFiles`. A card or drive backup (route `files`, `items` empty) lists the picked folder's files in `files`
(`path` '/'-separated from the folder's root, with no leading or trailing '/', no empty, '.' or '..' segment and no
backslash; `file` under `raw/files/`), unreadable ones in `failedFiles`, ones left out because their names can't be written safely in `skippedFiles`
(`{ path, reason: 'unsafe-name' | 'case-clash' }`; `path` 1–1024 characters with no control characters and otherwise
free, so it is only ever shown, never extracted or written), and the folder's name in `folder`. Checked by
the reader, not the schema: route `files` has a `files` list and empty `items`, and no other route has `folder`,
`files`, `failedFiles` or `skippedFiles` (one backup is a slot backup or a folder backup, never both); no two items with one (type, bank, slot); no two items with one `file`; no two `files` whose
paths differ only in case (FAT cards); each `files[].file` is `raw/files/` + its `path`; every listed file is in the
ZIP; each original's and card file's sha256 and size match its bytes; `created` parses as a date (the validator does
not check `format`, so the schema says only string); another kind or `schemaVersion` gets its own message.
**Taking a profile apart** (`src/profiles/export.ts`): `profileRows(p)` gives its rows without `origin`; `controlsCsvOf(p)` /
`triggersCsvOf(p)` write them as MIDI Guide CSV (null without rows); `extensionFromProfile(p)` rebuilds the extension
(voices by note row and control reference), which resolves with those CSVs and the profile's pin back to the same profile;
`attributionText(p.attribution)` is the CC BY-SA credit as text; `todoLines(p)` lists every TODO line with where it sits
(notes, storage routes and recipes, timing hints), where `profileTodos(p)` and the index's `todo` count only top-level notes.
`VELOCITY_RESPONSE` gives each `engine.velocity_response` value a label and one plain sentence, so every tool words it the same.

**Vocabulary** (`vocabulary()`, bundled): `vocabularyMode('dorian')` (intervals, MusicXML name; `harmonic_minor`
exports as `minor`), `modePitchClasses`, `parseNumeral('vii7b5')`, `parseChordSymbol('Am7')`, `swingPreset(58)`,
`gmNoteOfVoice('kick')`, `voiceOfGmNote(42)`, `isVocabularyVoice(id)`.

## Storage (`src/storage/`)

One IndexedDB database for the whole site, `miditools` (`STORAGE_DB`), with one namespace per tool (Core spec §4.7):
`StorageNamespace` is `'score' | 'analyzer' | 'practice' | 'timing' | 'librarian' | 'toolbox' | 'profiles' | 'shelf'`.

```ts
await storePut('timing', 'setups', json);   // string values (JSON text)
await storeGet('timing', 'setups');         // string | undefined
await storePutBlob('librarian', 'f:1', blob); // a Blob, stored as it is (no base64, no ArrayBuffer copy)
await storeGetBlob('librarian', 'f:1');       // Blob | undefined
await storeDelete('timing', 'run:42');      // absent keys are fine
await storeKeys('timing');                  // this namespace's keys, sorted
```

- All records share one object store under the array key `[namespace, key]`: a new tool needs no database upgrade,
  and a namespace is one key range (listing, deleting, measuring its space).
- Every call rejects when storage is unavailable (some private windows); callers decide whether to show a notice.
- A key holds one kind: `storeGet` on a Blob record and `storeGetBlob` on a string record throw, naming ns/key.
- Every write that puts Blobs (`storePutBlob`, `storeWrite` with Blobs) first, once per page, awaits
  `navigator.storage.persist()` (result ignored, never throws), then reads `navigator.storage.estimate()`: when
  quota minus usage is below the Blobs' total bytes it throws `StorageFullError` and opens no transaction. Without
  `estimate` the pre-check is skipped. A commit failing with `QuotaExceededError` while putting Blobs also throws
  `StorageFullError`. `StorageFullError { needed, free }`: `needed` the Blobs' bytes, `free` quota minus usage
  from a fresh estimate, `NaN` when the browser gives none; the message says it in MB. Nothing is written either way.
  String-only writes never call persist or estimate, and their failures reject unchanged.
- Each caller puts a `schemaVersion` in its records and refuses another version with a notice. Nothing is migrated,
  and databases from before the shared one are not read.
- `download(data, name, type)` and `safeName(title)` save a file from the browser.

Space, deleting and export reminders (the storage view in `@miditools/ui` is built on these):

```ts
await namespaceUsage();          // [{ ns, records, bytes }] for every namespace in STORAGE_NAMESPACES; UTF-8 bytes of strings, size of Blobs
await clearNamespace('timing');  // one key-range delete; other namespaces stay
await storageEstimate();         // { usage, quota, persisted } for the whole site, or null where the browser won't say
await requestPersistence();      // ask the browser not to clear the site's data; true when granted, never rejects
await noteExport('timing');      // call on every export or download of the tool's data
await exportReminder('timing');  // { due, lastExport, changedSince }; { after: days } defaults to 7
```

- `due`: the namespace has records changed since the last export (or never exported) and that export is older than
  `after` days or never happened. `storePut`, `storeDelete` and `storeWrite` mark the namespace changed in the same transaction;
  `noteExport` records the time and clears the mark, so no clock comparison is involved.
- The mark and the export time live under keys `['_meta', ns, …]`, outside every namespace's range: they never show
  up in `storeKeys`, records or bytes. `clearNamespace` removes them with the records.
- `storeWrite(ns, { put?, delete? })`: puts and deletes in one transaction, so all land or none does (another tab or
  an interruption never sees half). A key both put and deleted, or a value that is neither a string nor a Blob, is refused before
  anything is written; empty ops write nothing, not even the changed mark.
- Tests run against the repository's `tests/fake-indexeddb.ts` (`installFakeIndexedDB()`), a small in-memory IndexedDB.
  Its transactions are all or nothing; set `quota` (units: characters of strings plus bytes of Blobs) to make a
  commit fail with a `QuotaExceededError` DOMException and write nothing. Blob values are kept as the same object.

## Shared shelf (`src/shelf/`)

MIDI files any tool can put on and any tool can open (Core spec §4.7), with name, source tool, date, size, track
count and, for Librarian files, device and slot.

```ts
const entry = await shelfPut({ name: 'Groove 3', source: 'toolbox', data: smfBytes });   // ShelfEntry
await shelfPut({ name: 'A01', source: 'librarian', data, device: { profile: 'tr8s', alias: 'Studio TR' }, slot: 'A01' });
await shelfList();                 // ShelfEntry[], newest first, without file bytes
await shelfOpen(entry.id);         // { entry, data: Uint8Array } | null
await shelfRename(entry.id, 'Groove 4');
await shelfRemove(entry.id);       // absent ids are fine
const off = onShelfChange((c) => refresh());   // { type: 'put' | 'rename' | 'remove', id }, this tab and others
```

- `shelfPut` refuses data that is not a Standard MIDI File (MThd header) and bad metadata with a `ShelfError` whose
  message can be shown as is; `slot` goes only with `device`. `source` is a `ShelfSource`: analyzer, score,
  practice, toolbox, librarian.
- Storage in namespace `shelf`: `index` holds every entry (schema `profiles/schemas/shelf.schema.json`, kind
  `shelf-index`) so listing is one small read; `file:<id>` holds `{ schemaVersion, id, data }` with the bytes base64.
  A record of another `schemaVersion` is refused with a `ShelfError` and left untouched.
- Changes reach other tabs over `BroadcastChannel('miditools-shelf')`. Index writes take turns: in one tab through a
  queue, across tabs through the Web Lock `miditools-shelf-index`. Listing removes file records the index doesn't
  list (an interrupted put or remove), under the same lock.
- The ready-made panel and button are in `@miditools/ui` (`mountShelf`, `putOnShelfButton`).

## ZIP and folders

- `zipFiles(files)` → a ZIP `Blob`; `unzipFiles(zip)` → `{ name, bytes }[]`. `unzipFiles` refuses names that could land outside a folder (`..`, a leading `/`, a drive letter, backslashes) and more than `MAX_ZIP_ENTRIES` (1000) files or `MAX_ZIP_BYTES` (256 MiB) unpacked. JSZip is loaded on first use. Repeated names are numbered by `uniqueNames(names, taken?)`: " (2)" before the extension, compared without case.
- `canWriteFolders()`: true in Chrome and Edge (File System Access). `writeToFolder(files)` (each file's `data` is a `Uint8Array`, a string or a `Blob`; a Blob is streamed into the file with `pipeTo`, never read whole, so a large take costs no memory) writes into a folder the user picks and never overwrites a file already there; it returns `{ folder, written, renamed }`, or null when the user cancels.
- Call `writeToFolder`, `readFolder` and `readFolderTree` from a user gesture (a click or key handler, before any other `await`); browsers refuse the picker otherwise.
- `readFolder(match?)` → the folder's own files (not subfolders), sorted by name; it uses a `webkitdirectory` input where File System Access is missing. Elsewhere, write several files as a ZIP with `download`.
- `readFolderTree()` → a `FolderTree` `{ name, files, failed }`: `name` is the picked folder's own name; `files` is every readable file under it, subfolders included, as `{ path, file }[]` sorted by path, by code point (`byCodePoint`, so the order is the same in every locale); `path` is "/"-separated and relative to the picked folder (`ROLAND/TR-8S/BACKUP/PTN01.PRM`, without the folder's own name). `failed` is `{ path, error }[]`, sorted the same way: a file whose read throws, or a subfolder whose listing throws (its path ends in "/"), with the error's name (`NotReadableError`; `Error` when it has none); the rest is still read. Only a picked folder that can't be listed at all rejects. Null when the user cancels; a `webkitdirectory` input where File System Access is missing, which skips unreadable files unseen, so `failed` is empty there, and which names the folder only through its files' paths, so an empty folder picked there rejects with an `EmptyFolderError`.
- `readDroppedTree(dataTransfer)` → the same `FolderTree` for a folder dragged onto the page, read through `webkitGetAsEntry()` (all of `readEntries`' batches, at most 100 each). Null unless exactly one item was dropped and it is a folder. Call it in the drop handler before any other `await`: the browser empties `items` once the handler yields.
- Each takes an optional `FolderPicker` last (the browser's by default). `FolderHandle` and `FileEntry` are the parts of File System Access's directory and file handles used: `values()`, `getFileHandle(name, { create })`, `getDirectoryHandle(name, { create })`, `getFile()`, `createWritable()` (a `WritableStream` with `write` and `close`, like the browser's).
- Tests: `simulatedFolder([{ path, data }])` → a `FolderPicker` opening an in-memory folder tree (named `SIMULATED_FOLDER_NAME`); every call opens the same tree, so files `writeToFolder` writes are read back by `readFolder` and `readFolderTree`. `simulatedFolder(files, { unreadable: { 'ROLAND/x.bin': 'NotReadableError', 'LOCKED/': 'NotAllowedError' } })` makes that file's `getFile()` throw a `DOMException` with that name (a listed path needn't be in `files`), and a path ending in "/" makes that subfolder's listing throw. `simulatedDrop(files, { unreadable })` → a `DataTransfer` holding one dropped folder (named `SIMULATED_FOLDER_NAME`) for `readDroppedTree`; its `readEntries` hands out at most 100 entries per call, as browsers do.

### Large archives (`src/files/bigzip.ts`)

For archives too large to hold in memory, such as a 2 GB card backup. `zipFiles` and `unzipFiles` stay the choice for small files.

- `hashBlob(blob, { signal?, onBytes? })` → `Digest` `{ sha256, crc32, size }` (`sha256` in lowercase hex), from one streamed read. `onBytes(n)` gets each chunk's byte count; sum them for progress across files. When `signal` aborts, the read is cancelled and the promise rejects with the signal's reason (`AbortError`). Up to `NATIVE_HASH_MAX` (64 MiB) the chunks are kept and hashed with WebCrypto; a larger blob is hashed in JavaScript as it streams, since WebCrypto can't hash in parts (about 60 MB/s measured here, against hundreds for WebCrypto).
- `crc32Blob(blob, { signal?, onBytes? })` → the CRC-32 as an unsigned number, from one streamed read; `signal` and `onBytes` work as in `hashBlob`. Use it when only the CRC is needed (a ZIP entry's CRC, a save check): it skips the SHA-256.
- `zipBlob(entries, { maxEntries, maxBytes })` → a ZIP `Blob`, synchronously and without reading anything. Each `ZipEntryIn` is `{ path, data, digest, modified? }`: `data` is a `Blob`, `File` or `Uint8Array`, `digest` comes from `hashBlob(data)`, and `modified` (ms) defaults to the File's `lastModified`, else 1980-01-01. Entries are stored, not compressed, with UTF-8 names, local DOS dates and the real CRC-32 and sizes in the local headers. The Blob references each File, so nothing is read until it is saved or downloaded.
- `zipBlob` throws a `ZipPathError` `{ problems: { path, why }[], clashes: string[][] }` naming every unsafe path (see `unsafeZipName`, plus a path ending in "/") and every group of paths differing only in case, all at once. It throws an `Error` for a digest whose size isn't the data's, more than `maxEntries` entries or `maxBytes` bytes, and anything ZIP64 would need.
- `caseClashes(paths)` → the groups of paths equal but for case (FAT, Windows and macOS compare names that way), in input order, so a tool can name them before hashing.
- `openZip(zip, { maxEntries, maxBytes })` → a `ZipReader`. It reads only `zip.slice(…)`: the end record, the central directory and the local headers. `entries` are `ZipEntryOut` `{ path, size, method: 'stored' | 'deflated', crc32 }` in central directory order, folders left out.
  - `stream(e)` → the bytes; it errors when their CRC-32 or count differs from the central directory, or when the bytes streamed from this reader pass `maxBytes`.
  - `blob(e)`: a stored entry is a slice of the archive, not read, so its CRC-32 is not checked; hash it (the Librarian compares SHA-256 with its manifest) or use `stream`. A deflated entry is inflated with `DecompressionStream('deflate-raw')` and checked.
  - `text(e)`: UTF-8, checked like `stream`.
- `openZip` refuses ZIP64, encrypted entries, methods other than stored (0) and deflated (8), unsafe names, more than `maxEntries` entries (folder entries included, checked before the file list is read) or declared unpacked bytes over `maxBytes`, a file list larger than its entry count allows (46 + 3 × 65,535 bytes each, also before reading it; the list itself is read in parts of at most 4 MiB), an entry whose local header is missing, and a cut-short archive. `zipBlob` refuses a name over 65,535 UTF-8 bytes, the most a ZIP name's length field holds.
- No ZIP64: each entry and the whole archive stay under 4 GiB, with at most 65,534 entries. 0xFFFF and 0xFFFFFFFF mark ZIP64 values, so they are never written.
- Errors read "This ZIP file can't be made: …" or "This ZIP file can't be opened: …", like `unzipFiles`.

