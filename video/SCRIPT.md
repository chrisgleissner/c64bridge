# Capture script

The tool calls that each recorded shot sends to the server. The shot scripts in [shots/](shots/) implement these
tables; scene content, captions and timing are in [timeline.yaml](timeline.yaml), and the rest of the system is
described in [SPEC.md](SPEC.md).

This file is also an input of the build. Stage `preflight` reads every `c64_program` `upload_run_basic` row of the
tables below (`scriptPrograms` in [build.mjs](build.mjs)) and runs that program once on the Open ROMs: the program with
the typo must report `?SYNTAX ERROR IN 20`, the others must run and show their `PRINT` lines on the screen.
`test/pipeline.test.mjs` expects exactly three such rows, one of them with `PRONT`. Keep the row format
(`| \`c64_program\` | \`{"op":"upload_run_basic",...}\` |`) when you edit a program, and change the shot script in the
same commit.

Conventions:

- Arguments are the `arguments` object of a `tools/call` request. Paths are relative to the repository root, which is
  the server's working directory. `W` stands for `video/.cache/work/<shot>`.
- `#` is the call number. The trace stores it as `call` on the request and its response, and timeline references
  (`ref: { shot, call }`) use it. Calls without a number are harness calls (waits, text steps, frame steps); the trace
  records them without `call`.
- Every shot starts with the protocol requests `initialize`, `notifications/initialized`, `tools/list`,
  `resources/list` and `prompts/list` (sent by `lib/mcp-client.mjs`). Every shot except `lists`, `hello` and `bugfix`
  first waits for `READY.` with an unnumbered `c64_memory wait_for_text`.
- "Text step N": read the interrupt vector at `$0314`, create a checkpoint there, capture N stops (about 60 per second
  on PAL), then delete the checkpoint and continue (`textStep` in `lib/step.mjs`). Text steps run only between calls:
  a checkpoint that stops the CPU during `upload_run_basic` makes that call fail.
- "Step N frames": the frame-step loop of `lib/step.mjs`, one `c64_batch` per emulated frame (SPEC.md section 5.1).
- The Open ROMs BASIC does not implement `CHR$`. A program shown in the video may use only statements that the
  preflight probe has run.

## Shot `lists` (session start, counts, versions)

Protocol request `resources/read` with `{"uri":"c64://platform/status"}`, and a second `tools/list` whose tool
names, descriptions and `op` enums are written to `tools.json` beside the trace (the trace elides the long response).

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_vice` | `{"op":"version"}` |
| 2 | `c64_system` | `{"op":"reset","waitForReady":true,"readyTimeoutMs":15000}` |

Mark `boot`, then text step 300 (the READY prompt with the blinking cursor).

## Shot `hello`

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_system` | `{"op":"reset","waitForReady":true,"readyTimeoutMs":15000}` |
| 2 | `c64_program` | `{"op":"upload_run_basic","program":"10 PRINT \"HELLO FROM YOUR AGENT\"\n20 PRINT \"I CAN SEE THIS SCREEN\"","verify":true}` |
| 3 | `c64_memory` | `{"op":"read_screen"}` |
| 4 | `c64_graphics` | `{"op":"capture_frame","count":1,"includePixels":true}` |

Marks: `before` after call 1 (text step 150), `after` after call 2 (text step 250). Call 3 must contain both lines.
The pixels of call 4 are stored as `W/dissect.png`.

## Shot `bugfix`

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_system` | `{"op":"reset","waitForReady":true,"readyTimeoutMs":15000}` |
| 2 | `c64_program` | `{"op":"upload_run_basic","program":"10 PRINT \"CHECKING\"\n20 PRONT \"ALL SYSTEMS GO\"","verify":true,"autoFix":false}` |
| 3 | `c64_program` | `{"op":"upload_run_basic","program":"10 PRINT \"CHECKING\"\n20 PRINT \"ALL SYSTEMS GO\"","verify":true,"autoFix":false}` |
| 4 | `c64_memory` | `{"op":"read_screen"}` |

Marks: `error` after call 2 (text step 200), `fixed` after call 3 (text step 200). Call 2 must return
`isError: true` with a text that contains `?SYNTAX ERROR IN 20`. This is the only error response that check 6
accepts in the whole capture. Call 4 must contain `ALL SYSTEMS GO`.

## Shot `card` (Bridge Card, SPEC.md section 5.6)

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_program` | `{"op":"upload_run_asm","program":"<contents of video/productions/bridge_card/bridge_card.asm>","verify":false}` |
| 2 | `c64_memory` | `{"op":"read_screen"}` |
| 3 | `c64_memory` | `{"op":"read","address":"$0314","length":2}` |
| 4 | `c64_debug` | `{"op":"create_checkpoint","address":"<address from call 3>","label":"frame interrupt"}` |
| 5 | `c64_graphics` | `{"op":"capture_frame","count":1,"format":"png"}` |

Call 2 must contain `MCP SERVER FOR VICE`. After the first stop, call 5 and an unnumbered `capture_frame` with
`includePixels: true` capture the same stopped frame; comparing the two gives `palette.json`. Then mark `card` and
step 900 frames. The first 200 frames must differ pairwise in the scroller row. The video no longer shows the
Bridge Card as a scene; it is recorded for the palette and for the preview picture of chapter card C4.

## Shot `game` (Pulse Guard, 4300 frames)

Inputs from stage `productions`: `W/pulse_guard.prg`, `W/pulse_guard.vs` (VICE labels), `pulse_guard.labels.json`.

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_input` | `{"op":"joystick","port":2,"controls":["up","down","left","right","fire"],"action":"release"}` |
| 2 | `c64_debug` | `{"op":"create_checkpoint","address":"$<labels.irq as four hex digits>","label":"frame interrupt"}` |
| 3 | `c64_program` | `{"op":"run_prg","path":"video/.cache/work/game/pulse_guard.prg","symbolsFile":"video/.cache/work/game/pulse_guard.vs"}` |

Then step 4300 frames. Each frame is one `c64_batch` (`stopOnError: true`) of:

| Order | Tool | Arguments |
| --- | --- | --- |
| a | `c64_debug` | `{"op":"wait_for_state","timeoutMs":3000,"pollMs":10}` |
| b | `c64_memory` | `{"op":"read","address":"vars","length":<labels.vars_end - labels.vars>}` |
| c | `c64_graphics` | `{"op":"capture_frame","count":1,"includePixels":true}` |
| d | `c64_input` | `{"op":"joystick","port":2,"controls":[...],"action":"press"}` with the full held set when it changes, `"release"` only when it becomes empty |
| e | `c64_debug` | `{"op":"continue_execution"}` |

The pilot is `pilot()` and `gameReader()` from `examples/sidwave-showcase/lib/pilot.mjs`, fed with the bytes of
read b. The title stays on screen for at least 300 frames, then fire is tapped. The shot fails unless it reaches the
states `title`, `play`, `warn`, `boss` and `bossDies`. The decoded variables of every frame are written to
`vars.json`, because the batch responses are elided from the trace together with the pixels.

Clips, as frame ranges from the first frame of each state (`clipRanges` in `shots/game.mjs`):

| Clip | Range |
| --- | --- |
| `boss-fight` | `boss` + 100 to `boss` + 500 |
| `title` | 190 to 340 |
| `first-wave` | `play` + 100 to `play` + 600 |
| `boss-arrives` | `warn` - 50 to `boss` + 500 |
| `boss-dies` | `bossDies` - 50 to `bossDies` + 150 |

## Shot `debug` (Pulse Guard under the debugger)

| # | Tool | Arguments | Expected |
| --- | --- | --- | --- |
| 1 | `c64_input` | `{"op":"joystick","port":2,"controls":["up","down","left","right","fire"],"action":"release"}` | |
| 2 | `c64_program` | `{"op":"run_prg","path":"video/.cache/work/debug/pulse_guard.prg","symbolsFile":"video/.cache/work/debug/pulse_guard.vs"}` | loaded and executed |
| 3 | `c64_input` | `{"op":"joystick","port":2,"controls":["fire"],"action":"tap","durationMs":200}` | the game starts; 9 s of play follow, then mark `running` |
| 4 | `c64_memory` | `{"op":"read","address":"shot_y","length":2}` | no active shot |
| 5 | `c64_debug` | `{"op":"create_checkpoint","address":"sfx","label":"sound effect requested"}` | checkpoint id |
| 6 | `c64_input` | `{"op":"joystick","port":2,"controls":["fire"],"action":"press"}` | |
| 7 | `c64_debug` | `{"op":"wait_for_state","expectedPC":"sfx","timeoutMs":5000,"pollMs":10}` | `matched: true`, register A = `sidwave_fx_shot` |
| 8 | `c64_memory` | `{"op":"disassemble","address":"sfx","instructionCount":6}` | disassembly with labels |
| 9 | `c64_memory` | `{"op":"read","address":"shot_y","length":2}` | one new shot at `py` - 14 |
| 10 | `c64_graphics` | `{"op":"capture_frame","count":1,"includePixels":true}` | the stopped picture, mark `stopped` |
| 11 | `c64_debug` | `{"op":"delete_checkpoint","id":<id from call 5>}` | |
| 12 | `c64_input` | `{"op":"joystick","port":2,"controls":["fire"],"action":"release"}` | |
| 13 | `c64_debug` | `{"op":"continue_execution"}` | |

`sfx` is the routine that every sound effect request passes through (label `sfx` in
`examples/sidwave-showcase/pulse_guard.asm`). If call 7 stops with another effect in A, the shot repeats calls 13 and 7,
at most five times; only the last calls 7 and 13 keep their call number in the trace. After call 13, mark `resumed`
and step 200 frames at the interrupt address. `shot.json` records `soundSeconds` (the position of each mark in
`sound.wav`) and `shotY`.

## Shot `midi`

| # | Tool | Arguments | Expected |
| --- | --- | --- | --- |
| 1 | `c64_sound` | `{"op":"inspect","inputPath":"examples/sidwave-showcase/convert/harbour_lights.mid"}` | format MIDI |
| 2 | `c64_sound` | `{"op":"play","inputPath":"examples/sidwave-showcase/convert/harbour_lights.mid","outputDir":"video/.cache/work/midi"}` | summary "Playing 'Harbour Lights' (Standard MIDI File, converted; 3 voices, PAL, 36.9 s loop) on vice. 1 kind of conversion loss, see losses."; one loss starting "Drum voice: 1 hits dropped" |

Then 18 s of recording and one capture (mark `playing`). The sound is aligned to the first note.

## Shot `preset`

| # | Tool | Arguments | Expected |
| --- | --- | --- | --- |
| 1 | `c64_sound` | `{"op":"play_preset","preset":"chiptune_drive"}` | `title` "Neon Run", `results[0].success` true |

Then 20 s of recording (mark `playing`). The `play_preset` enum from `tools/list` is stored in `shot.json` as
`presets`. The architecture diagram uses this recording for its sound token.

## Shot `sidwave` (the music chapter)

Scores: `video/shots/data/bridge_tune.yaml` (v1, lead waveform triangle) and `bridge_tune_v2.yaml` (identical except
the lead waveform `saw`).

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_sound` | `{"op":"formats"}` (stored as `formats.json` beside the trace) |
| 2, 5 | `c64_sound` | `{"op":"validate","inputPath":"<v1, v2>"}` (must be valid) |
| 3, 6 | `c64_sound` | `{"op":"lint","inputPath":"<v1, v2>"}` (no actionable findings) |
| 4, 7 | `c64_sound` | `{"op":"compile","inputPath":"<v1, v2>","output":"prg","outputPath":"W/<name>.prg","overwrite":true}` |
| 8 | `c64_sound` | `{"op":"play","inputPath":"video/shots/data/bridge_tune.yaml","outputDir":"video/.cache/work/sidwave"}` (mark `v1`) |
| 9 | `c64_sound` | `{"op":"play","inputPath":"video/shots/data/bridge_tune_v2.yaml","outputDir":"video/.cache/work/sidwave"}` (mark `v2`) |
| 10 | `c64_sound` | `{"op":"convert","inputPath":"video/shots/data/bridge_tune.yaml","to":"goattracker","outputPath":"W/bridge_tune.sng","overwrite":true}` |
| 11 | `c64_sound` | `{"op":"convert","inputPath":"W/bridge_tune.sng","to":"sidwave","outputPath":"W/bridge_tune_roundtrip.yaml","overwrite":true}` |
| 12 | `c64_sound` | `{"op":"play","inputPath":"W/bridge_tune_roundtrip.yaml","outputDir":"video/.cache/work/sidwave"}` (mark `roundtrip`) |
| 13 on | `c64_memory` | `{"op":"write","address":...,"bytes":...}`: five writes per play ($00CC, $0286, $D020, $D800, $0400) |
| last two | `c64_sound` | `{"op":"render","inputPath":"<v1, v2>","action":"stems","outputDir":"video/.cache/work/sidwave/stems-<v1, v2>","durationSeconds":18,"model":"8580","overwrite":true}` |

The compiled player draws nothing, so while each song plays the shot writes a text screen (title, voices, lead
waveform) into screen and colour RAM with the recorded `c64_memory write` calls, then captures it. The recording must
contain three songs; `soundSeconds` gives the start of each, and `v2lead` is the first note of the lead voice in v2.
The stems are drawn as oscilloscopes; the sound heard is the VICE recording.

## Shot `tour` (pictures for the toolbox chapter)

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_graphics` | `{"op":"render_bitmap","imagePath":"W/logo.png","format":"multicolor","borderColor":0,"backgroundColor":0}`, then `capture_frame` (mark `bitmap`) |
| 2 | `c64_graphics` | `{"op":"render_sprite","sprite":[<63 bytes of the Pulse Guard ship>],"index":0,"x":180,"y":140,"color":14,"multicolour":true}`, then `capture_frame` (mark `sprite`) |
| 4 | `c64_disk` | `{"op":"mount","drive":"drive8","image":"W/tour.d64"}`, then `c64_input` `write_text` `LOAD"$",8{RETURN}` and `LIST{RETURN}`, then `capture_frame` (mark `directory`) |
| 3 | `c64_memory` | `{"op":"read","address":"$0400","length":256,"format":"dump"}` |
| 5 | `c64_rag` | `{"op":"basic","q":"set the border colour"}` |

`W/logo.png` is a copy of `doc/img/logo.png`; `render_petscii_text` needs `CHR$`, which the Open ROMs do not
implement. The disk image is made with VICE's `c1541`, because `c64_disk create_image` is not available on VICE.
Before each capture the shot reads the screen and fails if it shows a BASIC error.

## Stage `audio-render` (no VICE)

| # | Tool | Arguments |
| --- | --- | --- |
| 1-5 | `c64_sound` | `{"op":"render","inputPath":"data/sound/examples/<score>.yaml","outputPath":"video/.cache/work/bed/<score>.wav","durationSeconds":<s>,"model":"8580","overwrite":true}` for the beds `drive` (chiptune_drive, 70 s), `calm` (ambient_filter, 70 s), `basic` (arp_ballad, 70 s), `tour` (funk_bass, 140 s) and `sting` (title_fanfare, 6 s) |
| 6 | `c64_sound` | `{"op":"render","inputPath":"<score written by midi call 2>","action":"stems","outputDir":"video/.cache/work/midi/stems","durationSeconds":18,"model":"8580","overwrite":true}` |

The server runs with `VICE_BINARY` set to a missing file, so it cannot start an emulator of its own. Every rendered
file must be audible; call 6 must return a mix and three voice stems of 18 s.
