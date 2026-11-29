# c64bridge showcase video: script

Scene-by-scene script for both cuts. Pipeline, layouts, colours and checks are defined in [DESIGN.md](DESIGN.md);
layout names (`bleed`, `split`, `wire`, `card`, `scope`, `stack`, `bleed-v`) refer to its section 7.3.
All times are frames at 50 fps unless marked as seconds.

Conventions:

- "From trace" means the text or number is read from the recorded trace or `facts.json` at build time. Values
  printed here in braces, such as `{facts.tools}`, are placeholders. Values printed as examples were measured on
  2026-11-28 with c64bridge 1.5.1 and must not be typed into the timeline.
- Every tool call below is written as the `arguments` object of a `tools/call` request. Tool and operation names
  were checked against `tools/list` of c64bridge 1.5.1. Paths are relative to the repository root, which is the
  server's working directory. `W` stands for `video/.cache/work/<shot>`.
- Caption wording is fixed. The engineer may move caption times by up to 10 frames to satisfy the caption checks.
  A wording change needs a matching change in `claims.yaml`.

## 1. Cuts

| | Full video | Short |
| --- | --- | --- |
| Frame | 1920 x 1080 | 1080 x 1920 |
| Length | 3:42 (11 100 frames) | 0:48 (2400 frames) |
| Scene order | S01 S02 S03 S04 S05 S06 S07 S08 S09 S10 S11 | S01 S03 S04 S06 S05 S07 S09 S11 |

| Scene | Topic | Full: start, frames | Short: start, frames |
| --- | --- | --- | --- |
| S01 | Hook: Pulse Guard boss fight | 0:00, 400 | 0:00.0, 225 |
| S02 | Title card (Bridge Card) | 0:08, 300 | not used |
| S03 | Install | 0:14, 1200 | 0:04.5, 325 |
| S04 | Hello World: run and read back | 0:38, 1000 | 0:11.0, 350 |
| S05 | The agent fixes its bug | 0:58, 900 | 0:26.0, 275 |
| S06 | Under the hood | 1:16, 1800 | 0:18.0, 400 |
| S07 | Pulse Guard | 1:52, 1400 | 0:31.5, 325 |
| S08 | Debugging | 2:20, 1300 | not used |
| S09 | SID music | 2:46, 1700 | 0:38.0, 275 |
| S10 | Hardware and limits | 3:20, 500 | not used |
| S11 | Get started | 3:30, 600 | 0:43.5, 225 |

The Short puts "under the hood" before the bug fix: the wire view is the most unusual picture and belongs in the
first 20 seconds.

**Provenance footer** (every scene, `--muted`, full: bottom left; Short: y 1520):
`Scripted tool calls. Traffic and C64 output recorded from c64bridge {facts.version} and VICE {facts.vice}.`
In S06 append ` Pacing retimed, paths shortened.`

## 2. Capture shots

One server, one VICE (Open ROMs, no warp, sound recorded to `W/sound.wav`) and one binary monitor tap per shot.
"Step N frames at A" means the frame-step loop of DESIGN.md section 5.1 with a checkpoint at address A.
"Text step N" means: read the interrupt vector with `{"op":"read","address":"$0314","length":2}` (`c64_memory`; the
two bytes are low byte, high byte), create a checkpoint at that address, step N stops (about 60 per second on PAL,
played back at 60 per second), then delete the checkpoint and call `continue_execution`. Text steps are only run
between calls: a checkpoint that stops the CPU during `upload_run_basic` makes that call fail.

### Shot `lists` (session start, counts, versions)

Protocol requests, not tool calls: `initialize`, `notifications/initialized`, `tools/list`, `resources/list`,
`prompts/list`, `resources/read` with `{"uri":"c64://platform/status"}`. Then:

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_vice` | `{"op":"version"}` |
| 2 | `c64_system` | `{"op":"reset","waitForReady":true,"readyTimeoutMs":15000}` |

Mark `boot`, text step 300 (the READY prompt with blinking cursor, used as the idle C64 picture in S03).
Every other shot also starts with the four protocol requests; only this shot's are shown.

### Shot `hello`

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_system` | `{"op":"reset","waitForReady":true,"readyTimeoutMs":15000}` |
| 2 | `c64_program` | `{"op":"upload_run_basic","program":"10 PRINT \"HELLO FROM YOUR AGENT\"\n20 PRINT \"I CAN SEE THIS SCREEN\"","verify":true}` |
| 3 | `c64_memory` | `{"op":"read_screen"}` |
| 4 | `c64_graphics` | `{"op":"capture_frame","count":1,"includePixels":true}` |

Marks: `before` after call 1 (text step 150), `after` after call 2 (text step 250). Call 4 is the capture that S06
dissects; its pixels are stored as `W/dissect.png`. Expected: call 2 succeeds, call 3 contains both lines.
`CHR$` must not be used (not implemented in the Open ROMs BASIC).

### Shot `bugfix`

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_system` | `{"op":"reset","waitForReady":true,"readyTimeoutMs":15000}` |
| 2 | `c64_program` | `{"op":"upload_run_basic","program":"10 PRINT \"CHECKING\"\n20 PRONT \"ALL SYSTEMS GO\"","verify":true,"autoFix":false}` |
| 3 | `c64_program` | `{"op":"upload_run_basic","program":"10 PRINT \"CHECKING\"\n20 PRINT \"ALL SYSTEMS GO\"","verify":true,"autoFix":false}` |
| 4 | `c64_memory` | `{"op":"read_screen"}` |

Marks: `error` after call 2 (text step 200), `fixed` after call 3 (text step 200). Expected: call 2 returns
`isError: true` with a text containing `?SYNTAX ERROR IN 20` (measured wording: "Detected BASIC runtime errors after
execution (?SYNTAX ERROR IN 20)."); call 3 succeeds; call 4 contains `ALL SYSTEMS GO`. This is the only expected
error response in the whole capture.

### Shot `card` (Bridge Card, DESIGN.md section 9)

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_program` | `{"op":"upload_run_asm","program":"<contents of video/productions/bridge_card/bridge_card.asm>","verify":false}` |
| 2 | `c64_memory` | `{"op":"read_screen"}` |
| 3 | `c64_memory` | `{"op":"read","address":"$0314","length":2}` |
| 4 | `c64_debug` | `{"op":"create_checkpoint","address":"<address from call 3>","label":"frame interrupt"}` |
| 5 | `c64_graphics` | `{"op":"capture_frame","count":1,"format":"png"}` (after the first stop; palette calibration together with the raw capture of the same stopped frame) |

Then step 900 frames at that address. Mark `card`. Expected: call 2 contains `MCP SERVER FOR VICE`.

### Shot `game` (Pulse Guard, 4300 frames, about 3 minutes to record)

Inputs from the `productions` stage: `W/pulse_guard.prg`, `W/pulse_guard.vs`, `pulse_guard.labels.json`.

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_input` | `{"op":"joystick","port":2,"controls":["up","down","left","right","fire"],"action":"release"}` |
| 2 | `c64_debug` | `{"op":"create_checkpoint","address":"$<labels.irq as four hex digits>","label":"frame interrupt"}` |
| 3 | `c64_program` | `{"op":"run_prg","path":"video/.cache/work/game/pulse_guard.prg","symbolsFile":"video/.cache/work/game/pulse_guard.vs"}` |

Then 4300 times, one `c64_batch` each (`{"commands":[...],"stopOnError":true}`):

| Order | Tool | Arguments |
| --- | --- | --- |
| a | `c64_debug` | `{"op":"wait_for_state","timeoutMs":3000,"pollMs":10}` |
| b | `c64_memory` | `{"op":"read","address":"vars","length":<labels.vars_end - labels.vars>}` |
| c | `c64_graphics` | `{"op":"capture_frame","count":1,"includePixels":true}` |
| d | `c64_input` | `{"op":"joystick","port":2,"controls":[...],"action":"release"}` and/or `"press"`, only when the held set changes |
| e | `c64_debug` | `{"op":"continue_execution"}` |

The pilot is `pilot()` and `gameReader()` from `examples/sidwave-showcase/lib/pilot.mjs`, fed from the bytes of
call b (adapt `gameReader` to take a byte array). Timing as in `examples/sidwave-showcase/record.mjs`: hold the
title for 340 frames, then tap fire; never use the careless mode. Record state transitions in `shot.json`. Required
transitions: `title`, `play`, `warn`, `boss`, `bossDies`. If call 1 does not keep the title screen (the game started
at once in the probe when the joystick lines were left alone), find the cause before continuing; the title must be
on screen for at least 300 frames. If a checkpoint that exists before `run_prg` makes call 3 fail, create it
directly after call 3 instead and accept that the first frames are not captured; then align the sound with the first
captured frame through the state transition `play` (start-sound onset) instead of the first note.

Clips cut from this shot (frame numbers relative to transitions, as `record.mjs` does):

| Clip | Range |
| --- | --- |
| `boss-fight` | `boss` + 100 to `boss` + 500 |
| `title` | 190 to 340 |
| `first-wave` | `play` + 100 to `play` + 600 |
| `boss-arrives` | `warn` - 50 to `boss` + 500 |
| `boss-dies` | `bossDies` - 50 to `bossDies` + 150 |

### Shot `debug` (Pulse Guard under the debugger)

| # | Tool | Arguments | Expected |
| --- | --- | --- | --- |
| 1 | `c64_input` | `{"op":"joystick","port":2,"controls":["up","down","left","right","fire"],"action":"release"}` | |
| 2 | `c64_program` | `{"op":"run_prg","path":"video/.cache/work/debug/pulse_guard.prg","symbolsFile":"video/.cache/work/debug/pulse_guard.vs"}` | loaded and executed |
| 3 | `c64_input` | `{"op":"joystick","port":2,"controls":["fire"],"action":"tap","durationMs":200}` | game starts (wait 3 s of wall time before call 4 so the start sound has ended) |
| 4 | `c64_memory` | `{"op":"read","address":"shot_y","length":2}` | bytes before firing |
| 5 | `c64_debug` | `{"op":"create_checkpoint","address":"sfx","label":"sound effect requested"}` | checkpoint id |
| 6 | `c64_input` | `{"op":"joystick","port":2,"controls":["fire"],"action":"press"}` | |
| 7 | `c64_debug` | `{"op":"wait_for_state","expectedPC":"sfx","timeoutMs":5000,"pollMs":10}` | `matched: true`, `pc` = address of `sfx`, registers |
| 8 | `c64_memory` | `{"op":"disassemble","address":"sfx","instructionCount":6}` | disassembly with labels |
| 9 | `c64_memory` | `{"op":"read","address":"shot_y","length":2}` | bytes after firing |
| 10 | `c64_graphics` | `{"op":"capture_frame","count":1,"includePixels":true}` | the stopped picture |
| 11 | `c64_debug` | `{"op":"delete_checkpoint","id":<id from call 5>}` | |
| 12 | `c64_input` | `{"op":"joystick","port":2,"controls":["fire"],"action":"release"}` | |
| 13 | `c64_debug` | `{"op":"continue_execution"}` | |

`sfx` is the routine every sound effect request passes through (`examples/sidwave-showcase/pulse_guard.asm`, label
`sfx`); register A holds the effect number, and `sidwave_fx_shot` in `pulse_guard.labels.json` is the number of the
shot effect. If the stop in call 7 shows another effect in A, repeat calls 13 and 7 (at most five times) until A
equals `sidwave_fx_shot`; fail the shot otherwise. The picture for this scene: stills at marks `running` (after
call 3), `stopped` (call 10) and 150 frames stepped at the interrupt address after call 13 (mark `resumed`).
Check what `shot_y` holds for an inactive and an active shot before writing the S08 annotation; if calls 4 and 9
do not differ in a way that is explained by the source, drop the memory comparison from S08 and keep the
checkpoint evidence.

### Shot `midi`

| # | Tool | Arguments | Expected (measured) |
| --- | --- | --- | --- |
| 1 | `c64_sound` | `{"op":"inspect","inputPath":"examples/sidwave-showcase/convert/harbour_lights.mid"}` | format MIDI |
| 2 | `c64_sound` | `{"op":"play","inputPath":"examples/sidwave-showcase/convert/harbour_lights.mid","outputDir":"video/.cache/work/midi"}` | summary "Playing 'Harbour Lights' (Standard MIDI File, converted; 3 voices, PAL, 36.9 s loop) on vice. 1 kind of conversion loss, see losses."; `losses[0].message` "Drum voice: 1 hits dropped (...); drum velocity is not imported." |

Wait 18 s of wall time (sound recording), mark `playing` with one capture. Then, in the `audio-render` stage:

| # | Tool | Arguments |
| --- | --- | --- |
| 3 | `c64_sound` | `{"op":"render","inputPath":"<score.outputPath from call 2>","action":"stems","outputDir":"video/.cache/work/midi/stems","durationSeconds":18,"model":"8580"}` |

Call 3 was not probed. Learn its result shape in milestone 0. Fallback: one oscilloscope drawn from `sound.wav`.

### Shot `preset`

| # | Tool | Arguments | Expected (measured) |
| --- | --- | --- | --- |
| 1 | `c64_sound` | `{"op":"play_preset","preset":"chiptune_drive"}` | `title` "Neon Run", `results[0].success` true |

Wait 15 s of wall time, mark `playing`.

### Audio renders (stage `audio-render`)

| # | Tool | Arguments |
| --- | --- | --- |
| 1 | `c64_sound` | `{"op":"render","inputPath":"data/sound/examples/chiptune_drive.yaml","outputPath":"video/.cache/work/bed/neon_run.wav","model":"8580","overwrite":true}` |

## 3. Scenes

Each scene lists the full cut first, then the differences of the Short. "Lane" is the agent or wire panel.

### S01 Hook

- Purpose: movement and a surprising statement in the first second. No logo, no fade-in.
- Full, 400 frames, layout `bleed`. Picture: clip `boss-fight` of shot `game` from its first frame (the Iron Moth
  boss on screen, shots flying). Sound: the game's own sound of the same frames, starting at full level.
- Short, 225 frames, layout `bleed-v`. Picture: the first 225 frames of the same clip.

| Caption | Full | Short |
| --- | --- | --- |
| An AI coding agent wrote this C64 game. | 0-190 | 0-120 |
| This is how an agent gets a C64. | 200-400 | 125-225 |

### S02 Title card (full only)

- 300 frames, layout `bleed`. Picture: shot `card`, frames 0-300 (the C64 renders "C64BRIDGE" with the colour
  wash and the scroller). Sound: bed "Neon Run" starts at its beginning.
- Overlay heading (frames 30-300, top): `c64bridge {facts.version}`.

| Caption | Full |
| --- | --- |
| c64bridge connects coding agents to a C64. | 10-140 |
| This title screen is a real C64 program. | 150-300 |

- Lane is not shown. A one-line packet tag at the lower right (frames 160-300), from the trace of shot `card`
  call 1: `c64_program upload_run_asm · {latencyMs} ms`.

### S03 Install

- Full, 1200 frames, layout `split`. C64 pane: shot `lists`, mark `boot` (READY prompt, cursor blinking). Bed.
- Lane, agent panel (a terminal-style panel that shows commands only; never draw invented command output):

| Frames (full) | Content |
| --- | --- |
| 0-150 | Heading "Install". Chips: `Node.js 24+`, `an MCP client`, `VICE`. |
| 150-450 | Typed: `{facts.install.claudeCode.vice}` (today: `claude mcp add c64bridge --scope user -e C64_MODE=vice -- npx -y c64bridge@latest`), label "Claude Code". |
| 450-650 | Two smaller rows appear below: "Codex CLI" `{facts.install.codex.vice}` and "GitHub Copilot CLI" `{facts.install.copilot.vice}`. Chip row: `Cursor · VS Code · Visual Studio · Claude Desktop: stdio server, command npx`. |
| 650-900 | Wire panel: the recorded `initialize` request travels to the bridge station; the recorded response returns. Highlight `serverInfo.name` and `serverInfo.version` in the response JSON. |
| 900-1200 | The recorded `tools/list` response: its tool names pop in as chips in response order (17 today). Counter line: `{facts.tools} tools · {facts.resources} resources · {facts.prompts} prompts`. |

| Caption | Full | Short |
| --- | --- | --- |
| You need Node.js 24, an MCP client and VICE. | 10-150 | not used |
| One command registers the server with your agent. | 160-440 | 0-150 |
| Setup for Codex, Copilot, Cursor and VS Code is in the README. | 455-645 | not used |
| The client starts it with npx. Nothing to clone or build. | 660-890 | not used |
| {facts.tools} tools appear in your agent. | 910-1200 | 155-325 |

- Short, 325 frames, layout `stack`: frames 0-150 the Claude Code command typed in the lane (two lines); 155-325
  the `tools/list` response arrives and the tool chips fill the lane, counter line below. C64 pane as in the full cut.

### S04 Hello World

- Full, 1000 frames, layout `split`. Bed. C64 pane: shot `hello`, mark `before` until the response of call 2 is
  shown, then mark `after`.

| Frames (full) | Content |
| --- | --- |
| 0-200 | Agent panel, label "example prompt": `Use C64 Bridge on VICE. Run a short BASIC program that prints HELLO FROM YOUR AGENT, and read the text screen back to confirm it.` |
| 200-330 | Wire panel: request of call 2 (`c64_program`, `upload_run_basic`), expanded; the `program` string is shown with its line break. |
| 330-520 | The packet travels to the C64 pane; the pane switches to `after`: the two lines are on the C64 screen. Response of call 2 returns, text from trace. |
| 520-700 | Request of call 3 (`c64_memory`, `read_screen`) and its response. |
| 700-1000 | In the response text, the two program lines are highlighted and connected by a line to the same two rows in the C64 pane. Chip: `call 2: {latencyMs} ms · call 3: {latencyMs} ms`. |

| Caption | Full | Short |
| --- | --- | --- |
| Ask in plain words. | 0-190 | 0-62 |
| The agent sends BASIC. The bridge runs it in VICE. | 210-510 | 65-215 |
| Then it reads the screen back, as text. | 530-690 | 220-350 |
| The agent can check its own result. | 710-1000 | not used |

- Short, 350 frames, layout `stack`: 0-62 prompt (shortened to `Run a BASIC program that prints HELLO FROM YOUR
  AGENT, and read the screen back.`, same label; it stays visible above the packet until frame 120); 65-215 request
  of call 2, pane switches at 170; 220-350 response
  of call 3 with the two lines highlighted.

### S05 The agent fixes its bug

- Full, 900 frames, layout `split`. Bed. C64 pane: shot `bugfix`, mark `error` from frame 230, mark `fixed` from
  frame 700; before frame 230 the `before` picture of shot `hello`.

| Frames (full) | Content |
| --- | --- |
| 0-150 | Agent panel, "example prompt": `Run my program on VICE and check that it prints ALL SYSTEMS GO.` Below it the program as sent in call 2 (line 20 reads `PRONT`). |
| 150-230 | Request of call 2 travels. |
| 230-420 | C64 pane shows `?SYNTAX ERROR IN 20`. The response of call 2 returns in `--err`, text from trace, `isError: true` highlighted. |
| 420-640 | Agent panel: line 20 is highlighted, `PRONT` is replaced by `PRINT` (wipe). Label "scripted fix". |
| 640-780 | Request of call 3; C64 pane switches to `fixed`; response in `--ok`. |
| 780-900 | Request and response of call 4; `ALL SYSTEMS GO` highlighted in the response text and in the pane. |

| Caption | Full | Short |
| --- | --- | --- |
| A typo in line 20. BASIC reports an error. | 160-410 | 0-130 |
| The error comes back as data, with its line number. | 430-630 | not used |
| Fix, run again, read the screen: confirmed. | 650-900 | 135-275 |

- Short, 275 frames, layout `stack`: 0-130 pane `error`, lane shows the error response; 135-200 lane shows line 20
  changing; 200-275 pane `fixed`, lane shows the response of call 4.

### S06 Under the hood

- Full, 1800 frames, layout `wire`. Bed at -6 dB relative to the other bed scenes. Station headings left to right:
  `AGENT ↔ c64bridge · JSON-RPC over stdio`, `c64bridge ↔ VICE · binary monitor over TCP`, `VICE`.
- All content is call 2 of shot `hello` (frames 0-1400) and call 4 of shot `hello` (frames 1400-1800).

| Frames (full) | Content |
| --- | --- |
| 0-200 | JSON-RPC column: the request of call 2, pretty-printed, with a size label `{bytes} bytes`. C64 pane: mark `before`. |
| 200-1100 | Binary monitor column: one row per recorded monitor request of that call, in order, each with command name (from the frame's command byte), request id and the first 16 bytes in hex. A thin separator with `TCP connection {i} of {n}` wherever the connection number changes. All rows share the time equally (23 rows today, about 39 frames each); earlier rows scroll up. Three rows pause for 60 extra frames with an annotation, taken from the frame body: the `memory set` that writes the program (annotation: start address and length, and the bytes of line 10 with the BASIC token for PRINT marked); the `keyboard feed` (annotation: its text, `RUN` and RETURN); the first `memory get` after the keyboard feed (annotation: address range). Verify each annotation against the bytes; if a frame does not contain what the annotation says, change the annotation, not the data. The C64 pane switches to mark `after` when the `keyboard feed` row appears. |
| 1100-1400 | The response of call 2 travels back through the JSON-RPC column. Facts panel under the C64 pane counts up: `1 tool call`, `{bmRequests} monitor commands`, `{connections} TCP connections`, `{latencyMs} ms`. |
| 1400-1800 | Request of call 4 (`capture_frame`). Monitor column: its recorded frames (the `display get` request and the response with its size label `{bytes} bytes`). The C64 pane is cleared and the picture `dissect.png` is drawn row by row, top to bottom, over 200 frames. |

| Caption | Full | Short |
| --- | --- | --- |
| Under the hood: follow one tool call. | 10-190 | 0-110 |
| The bridge speaks VICE's binary monitor protocol over TCP. | 210-480 | not used |
| It writes the program into memory and types RUN. | 500-800 | 115-260 |
| Then it reads the screen to verify the result. | 820-1090 | not used |
| 1 tool call became {bmRequests} monitor commands. | 1110-1390 | 265-400 |
| Every C64 picture in this video was fetched like this. | 1410-1800 | not used |

- Short, 400 frames, layout `stack` with the lane split in two halves (left JSON-RPC, right binary monitor,
  410 px each): 0-110 the request of call 2 (first four lines); 115-280 the monitor rows at 7 frames each, the
  `memory set` and `keyboard feed` rows highlighted without annotation text, pane switches at the keyboard feed
  row; 280-400 the response and the counter line `1 tool call → {bmRequests} monitor commands`.

### S07 Pulse Guard

- Full, 1400 frames, layout `bleed`. Sound: the game's own sound, cut with the picture (6-frame cross-fades at
  clip joins). Clips of shot `game`: `title` (0-150), `first-wave` (150-650), `boss-arrives` (650-1200),
  `boss-dies` (1200-1400).
- Overlay HUD, full cut only, top left gutter, frames 200-1200: the pilot's last `c64_memory read`, decoded with
  the labels: `state {state} · wave {wave} · shield {shield} · score {score}` updated every frame from the trace,
  heading `c64_memory read vars`.
- `gallery`: this scene is the slot for further productions in later releases (DESIGN.md section 12).

| Caption | Full | Short |
| --- | --- | --- |
| Pulse Guard: code, graphics and music written by an AI coding agent. | 10-250 | not used |
| Five songs and nine sound effects, all in one SIDWave text file. | 270-560 | not used |
| Here the bridge runs it in VICE and steers it through the joystick. | 670-950 | not used |
| A script reads the game's RAM every frame to decide the next move. | 970-1190 | not used |
| Download the PRG and play it yourself. Joystick in port 2. | 1210-1400 | not used |
| Code, graphics and music: written by an agent. | not used | 0-150 |
| The bridge runs it and steers the joystick. | not used | 160-325 |

- Short, 325 frames, layout `bleed-v`: `title` 0-75, `first-wave` 75-200, `boss-dies` 200-325.

### S08 Debugging (full only)

- 1300 frames, layout `split`. Sound: the game sound of shot `debug` (it stops while the CPU is stopped, which is
  the point). C64 pane: mark `running` (0-430), `stopped` (430-1100), `resumed` (1100-1300).

| Frames | Content |
| --- | --- |
| 0-200 | Agent panel, "example prompt" (from the README): `Run my PRG in VICE with its symbol file. Break at the player update routine, then resume and check whether pressing fire spawns a projectile.` Small note under it: `here: break where a sound effect is requested`. |
| 200-330 | Request of call 5 (`create_checkpoint`, address `sfx`) and its response (checkpoint id and resolved address highlighted: the label came from the symbol file). |
| 330-430 | Request of call 6 (`joystick`, fire, press). |
| 430-760 | Response of call 7 (`wait_for_state`): `matched`, `pc`, and the register list; A is highlighted with the annotation `A = {value} = sidwave_fx_shot`. The C64 pane freezes on the stopped picture with a `CPU STOPPED AT sfx` tag. |
| 760-1100 | Response of call 8 (`disassemble`): six instructions with labels, in the wire panel. If the memory comparison is kept (shot `debug`): the two `shot_y` reads side by side, `before` and `after`. |
| 1100-1300 | Request of call 13 (`continue_execution`); the game runs on. |

| Caption | Full |
| --- | --- |
| Does pressing fire really trigger a shot? | 10-190 |
| Set a breakpoint by label, then press fire through the bridge. | 210-420 |
| The CPU stops. Register A holds the number of the shot effect. | 440-750 |
| Read the code and the RAM at that moment. | 770-1090 |
| Resume. The game carries on. | 1110-1300 |

### S09 SID music

- Full, 1700 frames, layout `scope`. Three parts.

| Frames (full) | Content | Sound |
| --- | --- | --- |
| 0-800 | Agent panel, "example prompt" (from the README): `In VICE: play my MIDI file harbour_lights.mid on the C64's SID and tell me what was lost in the conversion.` Wire panel from frame 150: request of call 2 of shot `midi` (`c64_sound`, `play`), then from frame 300 its response: `summary` in full, then the `losses` entry highlighted in `--err`. Scopes: the three voice stems of call 3, each a 40 ms window around the current time, labelled `voice 1` to `voice 3`. | VICE recording of shot `midi`, from the first note |
| 800-1500 | Wire panel: request and response of shot `preset` call 1 (`play_preset`, `chiptune_drive`); highlight `title` "Neon Run". Scopes: one trace from the recording. Chip: `{examples} example scores ship with the package` (count of presets in the `play_preset` schema enum from `tools/list`). | VICE recording of shot `preset` |
| 1500-1700 | Text panel replaces the wire panel: `Stated limit: rebuilding a score from a SID file is experimental and approximate.` | the same recording, fading from frame 1620 |

| Caption | Full | Short |
| --- | --- | --- |
| Play a MIDI file on the SID chip. | 10-290 | 0-105 |
| It lists what the conversion lost: one drum hit. | 310-790 | 110-275 |
| SIDWave is a text format for SID music. Example scores are included. | 810-1490 | not used |
| Rebuilding scores from SID files is experimental. | 1510-1700 | not used |

"one drum hit" must be checked against `losses[0]` of the trace (`count` 1, code `notes.drums`); if the
recorded loss differs, the caption changes to `It lists what the conversion lost.`

- Short, 275 frames, layout `stack` with the scopes in the C64 pane zone (three lanes, 1056 x 232 each) and the
  real C64 picture x1 as an inset at the pane's top right: 0-105 prompt (shortened to `Play my MIDI file on the
  C64's SID and tell me what was lost.`); 110-275 the `summary` and the highlighted loss. Sound: the first 5.5 s of
  the shot `midi` recording from the first note.

### S10 Hardware and limits (full only)

- 500 frames, layout `card`, bed. No C64 pane, no hardware picture. Three lines appear at frames 0, 160 and 320:

1. `The same tools drive real hardware: C64 Ultimate, Ultimate 64 and U2 cartridges.`
2. `Everything in this video ran on the VICE emulator.`
3. `Hardware playback was checked by reading memory. Nobody listened to it.`

| Caption | Full |
| --- | --- |
| Not shown here: Ultimate hardware. The README lists what was tested. | 10-490 |

### S11 Get started

- Full, 600 frames, layout `bleed`. Picture: shot `card`, frames 300-900. Bed, fading out over the last 75 frames.
- Overlay panel (lower third, frames 40-600): line 1 `{facts.install.claudeCode.vice}` in mono; line 2
  `github.com/chrisgleissner/c64bridge`; line 3 `c64bridge {facts.version} · GPL-2.0 · npm: c64bridge`.

| Caption | Full | Short |
| --- | --- | --- |
| Give your coding agent a C64 it can test on. | 10-300 | 0-225 |
| Open source. The install command is in the description. | 310-600 | not used |

- Short, 225 frames, layout `bleed-v`: shot `card` frames 300-525; overlay panel in the lane zone with
  `npx -y c64bridge@latest` (large) and `github.com/chrisgleissner/c64bridge`. The last frame holds the card, so
  the loop back to the boss fight is a hard cut.

## 4. Claims and evidence (`claims.yaml` starts from this table)

| Claim on screen | Evidence |
| --- | --- |
| An AI coding agent wrote this C64 game / code, graphics and music written by an AI coding agent | README: "An AI coding agent (Claude Sonnet) wrote the code, graphics and music" |
| Five songs and nine sound effects, all in one SIDWave text file | README: "five songs and nine sound effects, all in one" |
| Joystick in port 2; download the PRG | README: "Download the PRG" and "joystick in port 2" |
| You need Node.js 24, an MCP client and VICE | README: "You need Node.js 24 or later with npm, an MCP client, and either VICE" |
| The client starts it with npx. Nothing to clone or build. | README: "The client launches `npx -y c64bridge@latest`, which fetches the npm package" |
| Setup for Codex, Copilot, Cursor and VS Code is in the README | README client tables contain each name |
| {facts.tools} tools, resources, prompts | list responses in the trace; cross-check README "exposes **N tools**, **N resources**, and **N prompts**" |
| The bridge speaks VICE's binary monitor protocol over TCP | trace: `bm` lines exist for the call; README: "Binary Monitor endpoint" |
| It writes the program into memory and types RUN | trace: the call contains a `memory set` frame and a `keyboard feed` frame whose body contains `RUN` |
| Then it reads the screen to verify the result | trace: a `memory get` frame after the `keyboard feed` frame |
| 1 tool call became {bmRequests} monitor commands | trace count |
| Every C64 picture in this video was fetched like this | build invariant: every frame PNG has a `capture_frame` response `seq` in its shot's trace |
| Register A holds the number of the shot effect | trace: register A in the `wait_for_state` response equals `sidwave_fx_shot` in the labels |
| It lists what the conversion lost: one drum hit | trace: `losses[0]` of the `play` response |
| Example scores are included | `play_preset` enum in `tools/list`; README: "example scores" |
| SID reconstruction experimental | README: "SID file reconstruction is experimental" |
| Same tools drive real hardware: C64 Ultimate, Ultimate 64 and U2 cartridges | README: "Upload programs, mount disks and change settings on a C64 Ultimate, Ultimate 64 or U2 cartridge" |
| Hardware playback checked by reading memory. Nobody listened. | README: "by reading its memory. Nobody listened." |
| Open source, GPL-2.0 | `package.json` licence field; README licence badge |

Statements that must not appear: that an LLM chose the calls shown; that the game was built through the MCP tools;
any description of how hardware sounds; "any format" or "lossless" for conversions; a comparison with other tools.

## 5. Thumbnail (1280 x 720, `--still thumbnail`)

- Left 60 %: one frame of clip `boss-fight` (the frame with the most non-black pixels in the clip), crop
  (136, 51, 320, 200) x3 = 960 x 600, at (40, 60).
- Right: three stacked words in Space Grotesk 700, 110 px, `--text`: `AI AGENT`, `MEETS`, `C64`, the last in C64
  yellow. Below them one real request line from the trace in JetBrains Mono 26 px, `--rpc`:
  `{"op":"upload_run_basic", ...}` (the first 34 characters of the `arguments` of shot `hello` call 2).
- No version number, no faces, no logos. The same picture, exported as JPEG at most 150 KB, is
  `doc/img/video-poster.jpg`.

## 6. YouTube metadata

The pipeline writes these as `youtube-full.md` and `youtube-short.md` with the placeholders resolved. Nothing here
names an account or channel.

### Full video

Title: `An AI agent wrote this C64 game. This MCP server lets it test it.`

Alternatives: `Give your coding agent a Commodore 64: c64bridge in 4 minutes` ·
`c64bridge: Claude Code and Codex drive a C64 (VICE) over MCP`

Description:

```text
c64bridge is an open-source MCP server that connects coding agents such as Claude Code and Codex to a
Commodore 64: the VICE emulator or Ultimate hardware. The agent can run programs, read the screen and RAM,
set breakpoints, send joystick input and make SID music, and use the results to fix its own work.

Everything in this video was generated by a script: every C64 picture and sound comes from VICE, and every
packet shown is recorded traffic from c64bridge {version}. The tool calls are scripted, not chosen live by a model.

INSTALL (VICE; needs Node.js 24+ and VICE)
Claude Code:   claude mcp add c64bridge --scope user -e C64_MODE=vice -- npx -y c64bridge@latest
Codex CLI:     codex mcp add c64bridge --env C64_MODE=vice -- npx -y c64bridge@latest
Copilot CLI:   copilot mcp add c64bridge --env C64_MODE=vice -- npx -y c64bridge@latest
Real hardware (C64 Ultimate / Ultimate 64): use C64_MODE=c64u. Cursor, VS Code, Visual Studio and
Claude Desktop: see the README.

Then ask your agent:
"Use C64 Bridge on VICE. Run a short BASIC program that clears the screen, prints HELLO VICE, and reads the
text screen back to confirm it."

LINKS
Source and docs: https://github.com/chrisgleissner/c64bridge
npm: https://www.npmjs.com/package/c64bridge
Pulse Guard (PRG, source, soundtrack): https://github.com/chrisgleissner/c64bridge/tree/main/examples/sidwave-showcase
SIDWave prompt cookbook: https://github.com/chrisgleissner/c64bridge/blob/main/doc/sidwave-cookbook.md
How this video is generated: https://github.com/chrisgleissner/c64bridge/tree/main/video

CHAPTERS
0:00 An AI agent wrote this C64 game
0:14 Install
0:38 Hello World: run and read back
0:58 The agent fixes its bug
1:16 Under the hood: JSON-RPC to VICE's binary monitor
1:52 Pulse Guard
2:20 Debugging with breakpoints
2:46 SID music with SIDWave
3:20 Hardware and limits
3:30 Get started

NOTES
Shown on the VICE emulator with the MEGA65 Open ROMs (LGPL-3.0). Hardware is supported but not shown.
SID file reconstruction is experimental. Music and game are original works from the repository (GPL-2.0).
Fonts: Space Grotesk and JetBrains Mono (SIL OFL 1.1).

#c64 #commodore64 #mcp
```

The install lines come from `facts.install` (the README table); the text above shows today's values. The chapter
times come from the compiled timeline.

Tags: `c64bridge, Commodore 64, C64, MCP, Model Context Protocol, MCP server, Claude Code, Codex, GitHub Copilot,
AI coding agent, VICE emulator, Ultimate 64, C64 Ultimate, SID, SIDWave, chiptune, 6502 assembly, retro computing,
game development, demoscene`

Category: Science & Technology. Captions: upload `c64bridge-showcase-{version}.srt` (English).

### Short

Title: `An AI agent wrote this C64 game. Here is how. #shorts`

Alternatives: `Your coding agent can run a Commodore 64 now #shorts` · `1 tool call, 23 monitor commands, one C64 #shorts`
(use the last only with the number from the current trace).

Description:

```text
c64bridge is an open-source MCP server that lets coding agents run, see, debug and play a Commodore 64
(VICE emulator or Ultimate hardware). All C64 pictures, sound and packets here are recorded from real runs;
the tool calls are scripted.

Install for Claude Code + VICE:
claude mcp add c64bridge --scope user -e C64_MODE=vice -- npx -y c64bridge@latest

Source, docs and the full video: https://github.com/chrisgleissner/c64bridge

#c64 #mcp #commodore64 #aiagents #retrocomputing
```

Related video: set the full video as the Short's related video when uploading (manual step).
