# Showcase video specification

## Summary

`video/` generates the c64bridge showcase video in two cuts from scripted calls to the real server and the VICE
emulator: a full video (1920 x 1080, 50 fps, about 9 minutes) and a YouTube Short (1080 x 1920, 50 fps, 59.8 s). One
command, `npm --prefix video run build`, records the shots, renders every frame in headless Chrome, mixes the audio,
encodes both MP4 files and writes captions, YouTube text, a thumbnail, a traces archive and a manifest to
`video/out/`. A run of 24 acceptance checks decides whether the build passes.

This document describes the system as it is implemented. It covers:

- what the two cuts are for and the rules every frame, sound and sentence must keep (sections 1 and 2);
- requirements, the build command, flags and the stage cache (section 3);
- the pipeline stages and where their code lives (section 4);
- how the shots are recorded, what the traces contain and how facts are derived from them (section 5);
- how scenes are written in `timeline.yaml` and how the two cuts are structured (section 6);
- the visual design: renderer contract, colours, typography, layouts and motion (section 7);
- the audio: sources, beds and the mix rules (section 8);
- wording and claims: `claims.yaml` and the checks that enforce it (section 9);
- privacy (section 10);
- the acceptance checks, the unit tests and the manual review (section 11);
- outputs and publishing (section 12);
- step-by-step instructions for changing a scene, a caption, a component or a recording (section 13);
- known gaps (section 14).

Two other documents belong to it. [SCRIPT.md](SCRIPT.md) lists the tool calls of every shot and is read by the build
(section 5.5). [web/components/README.md](web/components/README.md) is the reference for renderer components, beat
fields and layouts.

## 1. Purpose and the two cuts

The video shows a newcomer to MCP what c64bridge lets an AI coding agent do with a C64, how a request travels from the
agent through c64bridge to VICE or Ultimate hardware, and how to install it. Everything on screen is replayed from
recorded data, so the video can be regenerated from one command and picks up new tool names, counts and the version
on every build.

| | Full video | Short |
| --- | --- | --- |
| Frame | 1920 x 1080, 50 fps | 1080 x 1920, 50 fps |
| Length | 27 082 frames (541.6 s) with the current timeline; check 1 accepts 420-570 s | 2990 frames (59.8 s), fixed |
| Audience | Viewers who want to understand the tool and see the detail | Viewers who decide within seconds |
| Structure | Title, hook, overview, six chapters with chapter cards and a section indicator, end screen | Title, hook and five short scenes, end card |
| Technical layer | Yes: recorded requests, monitor frames and source paths in fixed, subdued places | No |

The full cut has two layers. The primary layer is plain language with one focus at a time and must be enough to follow
the story. The secondary layer shows real technical detail (JSON-RPC messages, binary monitor bytes, source file
paths, tool operations, SIDSource keys) in stable places, subdued, and is not needed to follow the story. The Short has
only the primary layer.

## 2. Rules the video keeps

1. **Provenance.** Every C64 pixel comes from `c64_graphics capture_frame` responses of the real server talking to a
   VICE that the tooling started. Every C64 sound comes from VICE's own sound recording during such a session, or from
   `c64_sound render` called through the server. Every JSON-RPC message and binary monitor frame shown is taken from
   the recorded trace of the same run. No example packets are typed by hand.
2. **Disclosed staging.** The calls are issued by a script, not chosen live by a language model. Prompts on screen are
   labelled "example prompt". The end card says "Scripted demo in VICE", and both YouTube descriptions say that the
   requests are scripted examples run on VICE. Every example prompt describes what is visible with it.
3. **Claims.** Every factual statement on screen has an entry in `claims.yaml` with evidence that the build checks
   (section 9). Limits that the README states must not be contradicted. The video shows no hardware footage and makes
   no statement about how hardware sounds; the recordings are from VICE.
4. **Credit.** Every sentence that says an AI agent wrote, made, fixed or composed something also names c64bridge
   (check 18). The video does not state or imply that the agent used c64bridge to write Pulse Guard: c64bridge is
   credited only with what the recordings show, namely loading, running, steering and debugging the game.
5. **Material and licences.** Only material from this repository (GPL-2.0-only) is used. VICE runs with the MEGA65
   Open ROMs (LGPL-3.0-or-later), the same pinned set as `Dockerfile.sidsource-render`, never with Commodore ROMs.
   "Commodore 64" and "C64" appear only as nominative text: no Commodore logo and no font derived from the C64
   character ROM. The fonts are Space Grotesk and JetBrains Mono (SIL Open Font License 1.1, in `web/fonts/` with
   their licence texts).
6. **Privacy.** No YouTube account name or channel handle in any file, and no host path or user name in any output
   (section 10).
7. **Process hygiene.** Xvfb, VICE, Chrome and the server are started and stopped only through the handles of the
   processes the tooling started. No process is found or ended by name pattern. The tooling uses monitor ports
   6530-6539 and X displays :130-:139.
8. **Tone and audience.** The audience is a newcomer to MCP who wants to use AI to make C64 programs and music. The
   video persuades by showing things being done and their results. Captions say what happens or what the viewer can
   do. No hype words, no exclamation marks, no comparisons with other products, no production notes (how a picture was
   made, test caveats) on screen (check 22).
9. **Reading time.** Every text meant to be read stays unchanged and at rest long enough to read (check 15,
   section 9.3).
10. **One tune at a time.** Two pieces of music are never audible together, and every change of music is made on a
    beat (section 8, check 24).

## 3. Requirements and how to regenerate

### 3.1 Requirements

- Linux with Node.js 24 or later.
- VICE (`x64sc`, tested with 3.10), Xvfb, ffmpeg and ffprobe (tested with 8.0), `tar`, and VICE's `c1541` (shot `tour`).
- Google Chrome or Chromium; `CHROME_BIN` selects another binary. Not needed up to stage `audio-render`.
- The pinned MEGA65 Open ROMs (`basic.rom`, `kernal.rom`, `chargen.rom`) in the directory named by
  `C64BRIDGE_VICE_ROM_DIR`. The SHA-256 values are in [Dockerfile.sidsource-render](../Dockerfile.sidsource-render); stage
  `preflight` and check 13 compare them.
- Two free TCP ports in 6530-6539 and free X displays in :130-:139.
- A built server: the recordings use `dist/mcp-server.js` unless `--server npx` is given.

### 3.2 Build

From the repository root:

```bash
npm ci && npm run build
npm --prefix video ci
export C64BRIDGE_VICE_ROM_DIR=/path/to/open-roms
npm --prefix video run build
```

A full-quality build from an empty cache takes 30 to 60 minutes on a desktop computer; frame rendering and encoding
take most of it. A second run with every stage cached takes about a minute.

### 3.3 Flags

Pass flags after `--`, for example `npm --prefix video run build -- --draft --cut short`.

| Flag | Effect |
| --- | --- |
| `--cut full\|short` | Build one cut. Without it, both are built and `video/out/` is emptied first. |
| `--scene S04[,S06]` | Render these scenes only and stop after stage `frames`. The segment paths are printed. |
| `--from <stage>` | Do not run earlier stages; use their cached results. |
| `--to <stage>` | Stop after this stage. |
| `--no-cache` | Run every stage again, also when its key is unchanged. |
| `--draft` | Render every second frame and encode with `-crf 28` (each rendered frame is repeated, so a draft keeps 50 fps and the exact length). Skips the acceptance checks. |
| `--check` | Run the acceptance checks in a draft build too. A full-quality build always runs them. |
| `--upload-master` | Also write both cuts scaled by 2 with nearest-neighbour scaling (3840 x 2160 and 2160 x 3840) as `*-upload.mp4`. |
| `--server npx` | Record against `npx -y --prefix <cache>/npx c64bridge@<version>` instead of `dist/`. `<version>` is that of `package.json`. The prefix is needed because npx would otherwise resolve the repository's own package. |

### 3.4 Cache

Each stage writes below `video/.cache/<stage>/<key>/`; `VIDEO_CACHE` selects another directory. A key is a SHA-256
over the stage's code files and inputs. The recording keys include the server version, the git commit and the hash of
`dist/` (or the npm version with `--server npx`), the VICE version and the ROM hashes, so a new commit records every
shot again. Frame segments are keyed per scene and cut by the renderer code (`video/web`, `render.mjs`,
`lib/cdp.mjs`, `lib/serve.mjs`, `lib/redact.mjs`), the compiled scene, its shots, `facts.json`, the palette, the audio
envelope and the Chrome major version. A change to a caption or beat renders only its scene again; a change to
`README.md` changes `facts.json` and renders every scene again. Stage `package` always runs.

Shots write their working files to `video/.cache/work/<shot>/`, also when `VIDEO_CACHE` points elsewhere, because tool
arguments must name files below the repository (the server's allowed host paths).

To record on one machine and render on another, copy the cache directory and run
`npm --prefix video run build -- --from derive --check` on the second machine. The traces carry the recording
machine's paths, and the renderer redacts them with those paths (section 10).

### 3.5 Working on the renderer alone

```bash
node video/render.mjs --stills 10,50,90 --check [--scene S07] [--guides]   # PNG stills at those percentages
node video/render.mjs --frames 0,777 --cut full                            # stills of single video frames
node video/render.mjs --still thumbnail                                    # a still registered by a component
node video/render.mjs --check                                              # all segments, audit of every 5th frame
node video/export-architecture.mjs [--out <directory>]                     # the architecture diagram export
```

Without `--data`, `render.mjs` writes provisional data from `timeline.yaml` and the recorded shots in
`video/.cache/shots.json` to `video/.cache/render/data`. `--stand-ins game=hello` replaces a shot that is not recorded
with a marked still of another one. Single shots are recorded with `node video/shots/run.mjs [--jobs N] <shot>...`.

## 4. Pipeline stages and code

### 4.1 Stages

| Stage | Work | Main code |
| --- | --- | --- |
| `preflight` | Tool versions, ROM hashes, free monitor ports; runs every BASIC program of SCRIPT.md on the Open ROMs (section 5.5) | `build.mjs` |
| `productions` | Builds Pulse Guard with `buildGame` from `examples/pulse-guard/build.mjs`, writes its VICE label file, checks that the Bridge Card assembles to under 1 KiB | `build.mjs`, `shots/game.mjs` |
| `capture` | Records the shots `card` (first, it writes the palette), then `lists`, `hello`, `bugfix`, `game`, `debug`, `midi`, `preset`, `sidsource` and `tour`, up to 3 at a time | `shots/*.mjs`, `shots/run.mjs`, `lib/` capture harness |
| `audio-render` | Renders the music beds and the MIDI voice stems through the server, without VICE | `shots/audio-render.mjs` |
| `derive` | `facts.json`, `palette.json`, the compiled `timeline.<cut>.json`, captions (`captions.<cut>.srt`), the trace lines each scene draws; evaluates `claims.yaml` and fails on unsupported claims | `lib/derive.mjs`, `lib/facts.mjs`, `lib/timeline.mjs`, `lib/claims.mjs`, `lib/srt.mjs` |
| `mix` | One audio track per cut at -14 LUFS, and `envelope.<cut>.json` (the level per video frame, which the renderer reads) | `lib/mix.mjs`, `lib/tunes.mjs`, `lib/loudness.mjs` |
| `frames` | One lossless segment per scene and cut, with a page audit of every fifth frame | `render.mjs`, `web/`, `lib/cdp.mjs`, `lib/serve.mjs` |
| `encode` | The two MP4 files (and the upload masters) | `lib/encode.mjs` |
| `package` | YouTube text, thumbnail and poster, QA stills and contact sheets, traces archive, architecture export, manifest, acceptance checks | `lib/package.mjs`, `lib/checks.mjs`, `lib/reading.mjs`, `lib/transitions.mjs`, `export-architecture.mjs` |

Stage `mix` runs before `frames` because the renderer draws the beam's glow from the mixed audio level.

### 4.2 Directory layout

```
video/
  SPEC.md, SCRIPT.md, README.md
  package.json, package-lock.json   private package "c64bridge-video"; only dependency: yaml
  timeline.yaml                     scenes, beats, captions and audio of both cuts
  claims.yaml                       on-screen statement -> evidence
  build.mjs                         stage runner, cache, flags, acceptance check registration
  render.mjs                        renders the page to segments or stills through Chrome
  export-architecture.mjs           the architecture diagram as a self-contained page, SVG and PNG
  lib/                              capture harness, trace, facts, timeline compiler, mix, encode, checks, package
  shots/                            one capture script per shot; shots/data/ holds the two SIDSource scores
  productions/bridge_card/          the Bridge Card source (6502 assembly)
  web/                              the video page: index.html, app.js, style.css, components/, layouts/, lib/, icons/, fonts/
  test/                             node:test unit tests
  .cache/, out/, node_modules/      generated, ignored by .gitignore
```

The npm package does not contain `video/`: it is not in the `files` list of the root `package.json`, and check 14
fails if `npm pack --dry-run` lists any path below `video/`. `video/package.json` has its own lock file. The capture
harness uses no MCP SDK; the root `node_modules` is needed only for the server, the assembler (`6502-toolkit`) and
`buildGame`.

### 4.3 Code map

| Concern | Files |
| --- | --- |
| MCP client and server environment | `lib/mcp-client.mjs` |
| Binary monitor tap and frame parser | `lib/bm-tap.mjs`, `lib/bm-frames.mjs`, `lib/bm-names.mjs` |
| VICE and Xvfb sessions | `lib/vice-session.mjs` (reuses `examples/pulse-guard/lib/vice.mjs`) |
| Frame-step and text-step loops, PNG frames | `lib/step.mjs`, `lib/png.mjs` |
| Trace file | `lib/trace.mjs` (writer), `web/lib/trace.js` (reader shared with the page) |
| Facts | `lib/facts.mjs` |
| Timeline compiler | `lib/timeline.mjs` |
| Claims | `lib/claims.mjs`, `lib/derive.mjs` (`claimFailures`) |
| Reading time | `lib/reading.mjs` |
| Mix and transition check | `lib/mix.mjs`, `lib/tunes.mjs`, `lib/loudness.mjs`, `lib/transitions.mjs` |
| Chrome over CDP, local HTTP server | `lib/cdp.mjs`, `lib/serve.mjs` |
| Path redaction | `lib/redact.mjs` |
| Acceptance checks | `lib/checks.mjs`, `lib/architecture-check.mjs`, `lib/tour-check.mjs`, `lib/formats-check.mjs` |
| YouTube text, poster, contact sheets, traces archive | `lib/package.mjs` |
| Page entry, transitions, focus | `web/app.js`, `web/lib/slots.js` |
| Layouts | `web/layouts/index.js` |
| Components | `web/components/*.js`, registered in `web/components/index.js` |
| Architecture diagram | `web/lib/architecture.js`, `web/lib/architecture-model.js`, `web/components/architecture.js` |
| Icons | `web/lib/icons.js`, `web/icons/index.js` |

## 5. Capture

### 5.1 Harness

- **Server.** `lib/mcp-client.mjs` spawns `node dist/mcp-server.js` (working directory: the repository root) and
  speaks newline-delimited JSON-RPC over stdio. It sends `initialize`, `notifications/initialized`, `tools/list`,
  `resources/list` and `prompts/list`, then the shot's requests one at a time. Requests are sequential, so every
  monitor byte between a request and its response belongs to that request.
- **Server environment.** Only `C64_MODE=vice`, `VICE_HOST=127.0.0.1`, `VICE_PORT=<P>`,
  `C64BRIDGE_STATE_DIR=video/.cache/state/<shot>`, `C64BRIDGE_CONFIG=<state dir>/c64bridge.json` (containing
  `{"vice":{}}`, so that the user's `~/.c64bridge.json` cannot select real hardware), `LOG_LEVEL=info`,
  `C64BRIDGE_ALLOW_HIDDEN_PATHS=1` (the shots use paths below `video/.cache`), `HOME` and `PATH`.
- **Monitor tap.** `lib/bm-tap.mjs` is a TCP proxy. It listens on port P (given to the server as `VICE_PORT`),
  forwards to VICE on P+1, accepts one client at a time and logs every chunk with direction and connection number.
  The server attaches to an already listening monitor, so it never starts its own VICE. Frames are parsed for display:
  request `02 02`, length (u32 LE), request id (u32 LE), command (u8), body; response `02 02`, length (u32 LE),
  response type (u8), error (u8), request id (u32 LE), body. `lib/bm-names.mjs` copies `BM_COMMAND_NAME` from
  `src/vice/viceClient.ts`, and a test fails when the two differ.
- **VICE.** `lib/vice-session.mjs` starts Xvfb and `x64sc -default -pal` with the three Open ROMs,
  `-sidenginemodel 257`, sound recorded to `<shot directory>/sound.wav` (44.1 kHz, `-sounddev wav`) and the binary
  monitor on 127.0.0.1:P+1; no warp, `SDL_AUDIODRIVER=dummy`. The harness ends VICE with the monitor quit command.
- **Frame step.** `lib/step.mjs` runs one `c64_batch` per emulated frame: `c64_debug wait_for_state`
  (`timeoutMs: 3000, pollMs: 10`), optionally `c64_memory read` (the pilot's state), `c64_graphics capture_frame`
  (`includePixels: true`), joystick calls only when the held set changes, `c64_debug continue_execution`. Pixel data
  is cropped and written as indexed PNG at once and replaced in the trace by an elision record. On VICE a joystick
  `press` replaces all lines of the port and `release` also detaches the joyport device, so the loop sends one `press`
  with the full held set and `release` only when the set becomes empty. A lost debug session fails the shot.
- **Text step.** For static text screens: a checkpoint at the interrupt handler from `$0314`, N stops captured, then
  the checkpoint is removed and the machine runs on. Only between calls.
- **Sound alignment.** Stepped shots create the checkpoint before `run_prg`, so the first stop is the first frame
  interrupt. The offset of frame 0 in `sound.wav` is found with `soundStart` in `lib/step.mjs` (the first sound with
  80 % of the following 0.25 s above the threshold; VICE records clicks while the Open ROMs boot). Check 6 fails when
  the `game` recording after that offset differs from `frames / 50.1246` by 0.1 s or more. `midi`, `preset` and `sidsource` align
  to the first note with 50 ms windows (`shots/midi.mjs`). `debug` records the position of each mark in
  `soundSeconds`.
- **Palette.** The trace carries palette indices. Shot `card` captures one stopped frame of the Bridge Card (whose
  bottom row shows all 16 colours) both as indices and as PNG, and maps index to RGB (`palette.json`). Until then,
  frames use VICE's own palette, saved as `video/.cache/palette.provisional.json`.

### 5.2 Trace format

`trace.jsonl`, one JSON object per line:

```json
{"seq":41,"t":5123.4,"ch":"mcp","dir":"c2s","kind":"request","id":7,"call":2,"method":"tools/call","bytes":143,"raw":"{\"jsonrpc\":\"2.0\",\"id\":7,...}"}
{"seq":42,"t":5124.9,"ch":"bm","conn":12,"dir":"c2s","mcpId":7,"frames":[{"cmd":204,"name":"reset","reqId":3,"len":1}],"hex":"0202010000000300000000cc00"}
{"seq":97,"t":8010.2,"ch":"mcp","dir":"s2c","kind":"response","id":7,"call":2,"latencyMs":2887,"isError":false,"bytes":212,"raw":"..."}
{"seq":98,"t":8011.0,"ch":"mark","name":"after","frame":0}
```

- `t` is milliseconds since the start of the shot (monotonic clock). `raw` is the exact line; `hex` the exact bytes.
- `call` is the number of the SCRIPT.md table row. Harness calls carry no `call`. Timeline references use `call`.
- Responses to `tools/list`, `resources/list` and `prompts/list` carry `names`, because their `raw` is elided.
- Elision: a `raw` longer than 8 KiB or a `hex` longer than 4 KiB is replaced by
  `{"elided":{"bytes":n,"sha256":"...","head":"<first characters>"}}`. The head stops before the first pixel `data`
  string, so pixel data never stays in the trace.
- `ch: "mark"` lines tie calls to captured frames. `ch: "proc"` lines record the VICE argument list and the server
  version.

Beside the trace, a shot directory holds `frames/NNNNNN.png`, `sound.wav` and `shot.json` (frame count, marks, ranges,
state transitions, `audioOffsetSeconds` and shot-specific fields such as `presets`, `soundSeconds`, `shotY`, `files`,
`scorePath`). Shots also write data that the trace elides: `tools.json` (lists), `vars.json` (game), `formats.json`,
the scores and the voice stems (sidsource).

### 5.3 Facts

`lib/facts.mjs` builds `facts.json`, everything on screen that changes with a release:

- `version` (from the `initialize` result), `vice` (from `c64_vice version`), `license`;
- `tools`, `resources`, `prompts` and their name lists, from the recorded list responses, and `toolOps` (each tool's
  description and `op` enum, from `tools.json`);
- `install`: the Claude Code, Codex CLI and Copilot CLI commands of the VICE column of the README client table;
  derive fails if the table is missing;
- `resourceBreakdown`: the recorded `resources/list` includes the 13 `c64://skills/...` resources and
  `c64://platform/status`, which the README count leaves out. Derive fails unless the recorded list without those
  equals the README count, and likewise for tools and prompts;
- `pulseGuard` sizes and songs from `pulse_guard.build.json` and the score;
- `underTheHood` numbers for S05 (monitor requests, connections, bytes, latency), `formats` and `sidsource` (validate,
  compile size, losses, round trip), and `evidence.*`, the computed facts that `claims.yaml` cites for statements about
  recorded traffic (for example `evidence.gameSteeredByJoystick`).

Derive also fails when the shots were not all recorded from the same server version.

### 5.4 Shots

| Shot | Content | Used by |
| --- | --- | --- |
| `lists` | Session start, tool lists, VICE version, READY prompt | S03, toolbox operations, facts |
| `hello` | A two-line BASIC program uploaded, run, read back and captured | S02, S04, S05, S11, the C1 preview |
| `bugfix` | A program with a typo, the error, the corrected program | S06, C3 |
| `card` | The Bridge Card program, palette derivation, 900 frames | palette, C4 preview |
| `game` | Pulse Guard played by the pilot for 4300 frames | S01, S07, S08, S10, S11, thumbnail |
| `debug` | Pulse Guard stopped at `sfx` after fire, read and resumed | S08, S10 |
| `midi` | A MIDI file converted and played on the SID | Short S09 |
| `preset` | `play_preset chiptune_drive` | S02 |
| `sidsource` | SIDSource scores validated, compiled, played, edited and converted to GoatTracker and back | S09a-c, C6 |
| `tour` | Bitmap, sprite, disk directory, memory dump and a knowledge query | S10, C4 |
| `audio-render` | Beds and MIDI voice stems (no VICE) | mix, Short S09 |

The exact calls are in [SCRIPT.md](SCRIPT.md). Check 6 holds the expected frame count of every shot (`SHOT_FRAMES` in
`lib/checks.mjs`) and the required game states.

### 5.5 SCRIPT.md as a build input

Stage `preflight` parses the `c64_program` `upload_run_basic` rows of SCRIPT.md (`scriptPrograms` in `build.mjs`)
and runs each program on the Open ROMs before anything is recorded. SCRIPT.md is part of the preflight cache key.
`test/pipeline.test.mjs` checks that three programs are found and one of them has the typo. A change to a program in
a shot script therefore needs the same change in SCRIPT.md.

### 5.6 Bridge Card

`productions/bridge_card/bridge_card.asm` is a small original C64 program made for the video (GPL-2.0-only). It is
sent with `c64_program upload_run_asm`. Specification: ACME syntax, BASIC stub at `$0801`, PAL, under 1 KiB
assembled, no music. Rows 6-10 spell `C64BRIDGE` in block letters of reversed spaces whose colour RAM cycles through
a 16-step ramp each frame. The static line `MCP SERVER FOR VICE AND ULTIMATE HARDWARE` is split over rows 13 and 15
(as one line it has 41 characters). Row 18 is a smooth scroller (1 pixel per frame through `$D016`, 38-column mode);
the main loop switches `$D016` at raster lines 190 and 206, inside the blank rows around the scroller, so that no
other row moves. Row 24 holds sixteen reversed spaces in colours 0-15, used for the palette. One raster interrupt
per frame at line 251, label `irq`. All state is a function of a frame counter.

## 6. Scenes and timeline

### 6.1 `timeline.yaml`

`timeline.yaml` is the single source of truth for both cuts: scene order, lengths, layouts, beats, captions and audio.
`lib/timeline.mjs` compiles it per cut into `timeline.<cut>.json`.

```yaml
fps: 50
cuts:
  full:  { width: 1920, height: 1080 }
  short: { width: 1080, height: 1920 }
scenes:
  - id: S04
    title: Ask in plain words          # section title; for a card, the chapter title
    chapter: 3                         # 0-6, full cut
    full:  { frames: 1250, layout: split }
    pace: 1.3                          # full cut only: stretches the scene and every time in it
    short: { frames: 560, layout: stack }
    shots: [hello]                     # recorded shots this scene reads
    beats:
      - at: { full: 40 }
        do: prompt                     # component name (web/components/)
        text: "..."
      - at: { full: 360 }
        do: program
        ref: { shot: hello, call: 2 }  # a recorded message, by SCRIPT.md call number
    captions:
      - { full: [20, 200], short: [0, 140], text: "Start with a request in plain words." }
    audio:
      - { at: { full: 0 }, bed: basic }
      - { at: { short: 0 }, bed: neon_run }
```

Rules:

- A scene without a `full` or `short` key is absent from that cut. A beat or caption without a key for a cut is absent
  from that cut.
- Times are scene-local frames as written, before `pace`. In the full cut the compiler multiplies the scene length
  (rounded to an even number of frames) and every time in it by `pace` (at least 1). The Short is never paced.
- `ref` selects recorded data by shot and call number (or method), with `part: request | response`. `clip` selects
  recorded frames by mark, range or transition (for example `from: "boss+100"`). Text from the trace is never retyped
  in the timeline.
- `{facts.*}` placeholders resolve from `facts.json`; an unknown path is an error.
- A scene with `static: true` may hold a still picture longer than 8 s (check 3).
- Captions (enforced by `compileCut` in `lib/timeline.mjs`): each lasts at least 60 frames, shows at most 17
  characters per second, wraps to at most two lines at 46 characters (full) or 32 (Short), doesn't overlap the
  previous caption, and ends within the scene.
- A cut may list its scenes in its own order with an `order` key under `cuts.<cut>`; the current timeline doesn't
  use it.
- Beat fields, components and their slots are listed in [web/components/README.md](web/components/README.md). Audio
  entries are described at the top of [lib/mix.mjs](lib/mix.mjs) and in section 8.

### 6.2 Chapters

A chapter starts with a scene that has `card: true` and layout `chapter`; its `title` is the name shown by the card,
the section indicator, the overview and the YouTube chapters. Check 16 requires exactly six cards for chapters 1-6,
identical title lists, a sting on every card and bed changes only at cards.

| # | Title | Card scene | Content scenes |
| --- | --- | --- | --- |
| 0 | Intro (YouTube chapter only) | none | S00 title, S01 hook, S01b overview |
| 1 | How it works | C1 | S02 architecture diagram |
| 2 | Set it up | C2 | S03 install and first connection |
| 3 | First program | C3 | S04 ask, S05 follow the request, S06 fix a mistake |
| 4 | Toolbox | C4 | S10 toolbox map and tour of all tools |
| 5 | A whole game | C5 | S07 Pulse Guard, S08 finding bugs |
| 6 | Music | C6 | S09a compose, S09b play and edit, S09c convert |
| - | Get started (YouTube chapter only) | none | S11 end screen |

### 6.3 Full cut

Lengths after `pace`, with the current timeline:

| Scene | Title | Layout | Frames | Starts at |
| --- | --- | --- | --- | --- |
| S00 | Title screen | `title` | 360 | 0:00 |
| S01 | A game played through c64bridge (hook) | `bleed` | 780 | 0:07 |
| S01b | Overview of the chapters and the four targets | `card` | 856 | 0:23 |
| C1, S02 | How it works | `chapter`, `flow` | 312, 2610 | 0:40 |
| C2, S03 | Set it up | `chapter`, `setup` | 312, 1300 | 1:38 |
| C3, S04 | Ask in plain words | `chapter`, `split` | 312, 1626 | 2:10 |
| S05 | Follow that request | `wire` | 1576 | 2:49 |
| S06 | It fixes mistakes | `split` | 1040 | 3:20 |
| C4, S10 | Toolbox | `chapter`, `map` | 312, 7126 | 3:41 |
| C5, S07 | A whole game, Pulse Guard | `chapter`, `bleed` | 312, 912 | 6:10 |
| S08 | Finding bugs | `split` | 1438 | 6:34 |
| C6, S09a | Compose | `chapter`, `score` | 312, 1876 | 7:03 |
| S09b | Play and edit | `scope` | 1040 | 7:47 |
| S09c | Convert | `convert` | 1950 | 8:08 |
| S11 | Get started | `bleed` | 720 | 8:47 |

What each scene shows:

- **S00** The product name and "Make C64 programs and music with AI." Check 4 requires the name in frame 0.
- **S01** The Pulse Guard boss fight with its game sound; at the second caption the camera pulls back to show an agent
  window with an example prompt, joined to the C64 by the beam labelled c64bridge.
- **S01b** The six chapters as a list, then the four targets (VICE emulator, C64 Ultimate, Ultimate 64, C64 + Ultimate
  II+ / II+L); the list flies into the section indicator.
- **S02** The animated architecture diagram (section 7.6): a request travels from you through the agent to c64bridge,
  the camera zooms into the six layers of c64bridge, the request leaves to VICE, and screen, memory and sound come
  back.
- **S03** The reduced diagram, the three things needed, the Claude Code install command from the README, other
  clients, the recorded `initialize` response and the tool count.
- **S04** An example prompt, the recorded BASIC program, the C64 running it and the screen read back as text. The
  right column shows the rail, the primary panel and the recorded JSON-RPC messages.
- **S05** The same request in the wire view: JSON-RPC message, the recorded monitor rows with three annotated pauses
  (program written to `$0801`, keys `RUN`, screen read at `$0400`), the count of monitor commands. During the
  caption about Ultimate hardware the VICE station shows illustrative REST method and path lines, labelled as
  illustrative, because only VICE is recorded.
- **S06** The error with its line number, the corrected line, ALL SYSTEMS GO.
- **S10** The toolbox map: an overview of all tools in five zones (Run, Look inside, Sound, Disks and devices,
  Knowledge), then a camera move into each zone with an info card per tool (plain line, operations from the recorded
  `tools/list`, badge), and back out. Check 19 requires the station names and operations to equal the recorded list.
- **S07** Pulse Guard clips with the game's sound and a gutter that shows values read from game RAM.
- **S08** An example prompt over the running game (shot `game`), the stop at the routine `sfx` after fire is pressed
  (shot `debug`), the stopped picture, and the game resuming. The technical layer shows the recorded registers,
  disassembly and the two reads of `shot_y`. The `drive` bed plays under the whole scene, so the stop is not silent.
- **S09a** The recorded SIDSource score with its parts (instruments, patterns, sections and timeline) outlined in turn,
  then the recorded validate and compile results.
- **S09b** The SID playing the compiled score with two voice scopes (from stems rendered from the same scores; the
  sound heard is the VICE recording), the one-word change from triangle to sawtooth, and the second play.
- **S09c** The conversion map built from the recorded `formats` response (check 20): solid lines for formats read
  exactly, dashed for approximate imports, "experimental" for SID reconstruction, "needs driver" where a driver file is
  required; then the round trip to GoatTracker and back, playing again.
- **S11** The end screen over Pulse Guard at 20 %: "Get started", the landing page URL as the first and largest link,
  the install command, a first prompt, the four targets, the licence and source lines, and the line "Scripted demo
  in VICE."

### 6.4 Short

| Scene | Layout | Frames | Starts at |
| --- | --- | --- | --- |
| S00 Title | `title-v` | 200 | 0:00.0 |
| S01 Hook | `stack` | 270 | 0:04.0 |
| S03 Set it up | `card-v` | 360 | 0:09.4 |
| S04 Ask in plain words | `stack` | 560 | 0:16.6 |
| S06 It fixes mistakes | `stack` | 510 | 0:27.8 |
| S07 Pulse Guard | `stack` | 260 | 0:38.0 |
| S09 Making music (MIDI on the SID) | `scope-v` | 510 | 0:43.2 |
| S11 Get started | `stack-end` | 320 | 0:53.4 |

The Short has no chapter cards, indicator, technical layer or map. Its text appears complete, without typing. Its
music scene opens with 1.5 s of the converted score's text, which closes into three voice scopes. Its end card leads
with the landing page URL and names the four targets.

## 7. Visual design

### 7.1 Renderer contract

- `web/index.html?cut=full|short` loads `timeline.<cut>.json`, `facts.json`, `palette.json` and
  `envelope.<cut>.json` from a local HTTP server (`lib/serve.mjs`, 127.0.0.1, random port), and exposes
  `window.__ready`, `window.__renderFrame(n)` and `window.__audit(n)`. `?guides=1` draws the layout's zones and slots.
- The page is a pure function of the frame number: no `Date`, timers, CSS transitions or animations, or
  `Math.random`. Every movement is computed from the scene-local frame with the easing functions in
  `web/lib/ease.js`. Frame n rendered alone equals frame n rendered in sequence, byte for byte (check 5).
- C64 frames are indexed PNG files, drawn to a canvas with `imageSmoothingEnabled = false` at integer scale while at
  rest; continuous scaling is allowed only during a camera move. The emulated frame for video time t in a clip is
  `round(t * 50.1246)`: PAL runs at 50.1246 Hz and the video at 50 fps, so one emulated frame is dropped about every
  8 s and the sound stays in step.
- Chrome runs headless (`--headless=new --force-device-scale-factor=1 --disable-gpu --force-color-profile=srgb
  --font-render-hinting=none --disable-lcd-text` among others). Per frame, `Runtime.evaluate` of
  `__renderFrame(n)`, then `Page.captureScreenshot`. When a frame's page state equals the previous one, the previous
  screenshot is reused (a `canvas` needs a `data-key` for this). PNG frames are piped to ffmpeg and stored per scene
  and cut as lossless H.264 (`-qp 0`, yuv444p, BT.709). Scenes render in parallel in `min(4, floor(cores / 2))`
  Chrome processes.
- Elements are marked for the audit: `data-fit` (no overflow, check 9), `data-critical` (inside the layout's zones and,
  in the `flow` and `setup` layouts, not overlapping another critical text, check 10), `data-moving` (exempt while in transit),
  `data-secondary` (technical layer, exempt from the reading time but not from `data-fit`).

### 7.2 Colour

Colour separates meaning; it does not decorate. Recorded C64 pictures keep the recorded VICE palette (`--c64-0` to
`--c64-15`, set from `palette.json`). Every other element uses the tokens in `web/style.css`:

| Colour | Token | Means |
| --- | --- | --- |
| White and neutral greys | `--text`, `--muted`, `--line`, and every `--ui-*` index not named below | Structure, text, decoration without meaning: panels, tiles, layers, the beam, indicator, chapter cards, icons, tool groups |
| Warm yellow | `--agent` = `--rpc` = `--ui-7` | You, your AI agent and the request it sends: agent node and window, JSON-RPC panels, the request pulse, the chosen tool |
| Light blue | `--ui-14` | c64bridge itself |
| Teal | `--bm` = `--ui-3` | The C64 side: devices, links to them and the results they return (VICE, the Ultimates, binary monitor, REST and stream lanes, result tokens) |
| Green | `--ok` = `--ui-13` | Success only |
| Red | `--err` = `--ui-10`, `--ui-2` | Error only |

The `--ui-*` indices keep the meaning of the C64 colour numbers (7 yellow, 3 cyan, 14 light blue), so code that names
a colour by number stays readable. Chapters and tool groups have no hue of their own; they are told apart by position,
headings and spacing. Surfaces (`--bg`, `--panel`, `--panel-2`) are dark blue-greys. In both cuts, panels, chips,
tiles, cards and captions use one tinted glass surface with a hairline border, a soft shadow and 12-18 px radii; a lane
colour appears as a hairline, glow or accent bar, never as a heavy frame. Caption text has a contrast of at least 7:1
against its plate (check 11).

### 7.3 Typography

- **Space Grotesk** 700 for titles and captions, 500 for body text.
- **JetBrains Mono** 400 and 700 for commands, code, JSON, hex and tool names.
- No other fonts. C64 lettering appears only inside recorded C64 frames, where it is the Open ROMs character set.
- Type scale (px): 96 / 64 / 44 / 32 / 26 / 22 / 18; space grid 8 px. Captions are 54 px (full) and 64 px (Short) and
  shrink to at least 44 and 48 px until they fit in two lines. Technical text in split scenes is 18 px mono with a
  20 px line pitch, at most 13 lines. Secondary diagram text is at least 16 px at its rendered size.

### 7.4 Layouts

Defined in `web/layouts/index.js`. Rectangles are (x, y, w, h) in video pixels; C64 crops are in the recorded
384 x 272 frame.

Full cut (title-safe area (48, 48, 1824, 984); the section indicator in (48, 16, 1824, 40); captions at
(48, 938, 1824, 100) in every layout):

| Layout | Used by | Regions |
| --- | --- | --- |
| `title` | S00 | One panel over the safe area |
| `bleed` | S01, S07, S11 | C64 at scale 4 at (192, -4); panel (240, 64, 1440, 856); gutter (1736, 150, 136, 620) for values read from the game |
| `card` | S01b | One panel (240, 100, 1440, 820) |
| `chapter` | C1-C6 | The card over the safe area: number, title, why line, beam, and a running C64 preview on the right |
| `flow` | S02 | The architecture diagram over the whole frame |
| `setup` | S03 | Reduced diagram (48, 96, 1824, 320), panel (360, 430, 1200, 300), technical layer (360, 744, 1200, 170) |
| `split` | S04, S06, S08 | Whole C64 picture with border at scale 3, (48, 100), 1152 x 816; right column: rail (1232, 100, 640, 96), panel (1232, 212, 640, 384), technical layer (1232, 612, 640, 304). The rail and the panel are present from frame 40 on (check 17). |
| `wire` | S05 | Columns in signal order: JSON-RPC (48, 184, 520, 396) with the technical layer below, binary monitor (608, 184, 456, 736), C64 at scale 2 at (1104, 176) with a facts panel below |
| `map` | S10 | Map (48, 64, 1824, 860); the active zone fits in (48, 96, 1132, 800) with 40 px margin; the info card at (1220, 96, 652, 800) |
| `score` | S09a | SIDSource panel (48, 100, 1152, 816); music column (1232, 100, 640, 496) and technical layer |
| `scope` | S09b | C64 at scale 2 at (272, 100); scopes (48, 580, 1152, 336); music column |
| `convert` | S09c | Conversion map; player at scale 2 at (496, 452); music column |

Short (YouTube draws its own interface at the top, down the right edge of the lower half, and at the bottom):

| Zone | Rectangle | Content |
| --- | --- | --- |
| Section title | (60, 140, 960, 90) | The scene's short title |
| C64 pane | (12, 250, 1056, 696) | Crop (16, 19, 352, 232) at scale 3 |
| Caption | (60, 966, 820, 180) | Two lines at most |
| Panel | (60, 1180, 820, 400); end card (60, 1170, 960, 470) | One panel at a time |
| Right reserve | x 900-1080 in the lower half | Nothing that must be read |
| Bottom reserve | below the panel | Background only |

Layouts `stack`, `stack-end`, `card-v`, `scope-v` and `title-v` use these zones. Content is placed left of centre so
that the area under the Shorts buttons stays free (check 10).

### 7.5 Motion and focus

- Full cut: panels enter over 15 frames (24 px slide from the right and a fade), leave over 10 frames before a
  replacement, and highlighted lines fade in over 8 frames. Scenes in a chapter crossfade over 10 frames; a chapter
  card crossfades in over 12 frames and out over 15. The Short crossfades between scenes over 8 frames, and its text
  appears with a 6-frame wipe.
- Step order: caption first, primary content about 25 frames later, the technical layer 25 frames after that, then a
  pulse on the beam. A typing animation, a pulse, a camera move and a moving C64 picture never run at the same time.
- Camera moves take 50 frames with in-out easing, except the toolbox zoom-out, which takes 30 (`TOUR.zoomOut`).
- No crossfade leads into a scene that opens on the architecture diagram, and chapter card C1 has no crossfade out
  (`web/app.js`).
- Focus: the latest `c64`, `scope` or panel beat has the focus. What does not have it is drawn at 35 % (a C64 pane at 60 %) and a picture
  or oscilloscope stands still (`web/lib/slots.js`); a beat can set its own `dim` (S08 plays the running clip at 60 %).
  `focus: false` opts a beat out; `undimmed: true` keeps a component at full strength.
- Payoff: a beat with `payoff: true` keeps the C64 picture and that panel at 100 %, dims the rest, flashes the beam in
  `--ok` for 12 frames and pulses an outline around the picture for 20 frames.
- The beam is the signature visual: a horizontal line between the agent and the C64 that carries request pulses. It
  appears in the hook, the overview, the architecture diagram, the rail, the cards and the end screen. Its brightness
  follows the mixed audio envelope (`0.55 + 0.45 * envelope`).
- The section indicator (full cut, every scene of chapters 1-6 except the cards) shows the six chapter titles, the
  current one in `--text` with a line that fills over the chapter's length.

### 7.6 Architecture diagram

`architectureFrame(t, options)` in `web/lib/architecture.js` returns the diagram as SVG; its data is in
`web/lib/architecture-model.js`. The model has: you; your AI agent (Claude Code, Codex, Copilot, Cursor, VS Code and
its language model); MCP over JSON-RPC on stdio, with optional HTTP on localhost; c64bridge with six layers (MCP layer,
safety checks, the tools grid of all tool names in the five groups, work on your computer, backend switch, device
clients); the transports (binary monitor over TCP to VICE, REST over HTTP to the Ultimates, UDP streams from the C64
Ultimate and Ultimate 64 only); and the four targets, where the Ultimate II+ family supports a subset of the operations.
Every node, edge and layer has a `source` (file and pattern) that check 23 verifies against the repository, and the
tool names must equal the recorded `tools/list`. The reduced form (outer nodes only) is used by the rail, S03, the
hook and the end screen.

`export-architecture.mjs` writes `out/architecture/`: `architecture.html` (self-contained, inline SVG, CSS, script and
fonts, no external requests, shows the last frame under `prefers-reduced-motion`), `architecture.svg` and
`architecture-poster.png` (1920 x 1080). The landing page in `site/architecture/` is built from this export.

### 7.7 Icons

`web/lib/icons.js` holds one icon set: line icons on a 24-unit grid with a 1.75-unit stroke and one soft fill for the
key shape, one icon per tool of the recorded `tools/list` and per device.

### 7.8 Thumbnail and poster

`web/components/thumbnail.js` registers the still `thumbnail` (1280 x 720): the frame of the boss-fight clip with the
most non-black pixels, cropped to the playfield between the score and shield lines, and the words "AI AGENT",
"MEETS", "C64" (the last in `--agent`). No version number, faces or logos. Stage `package` writes it as
`c64bridge-video-thumbnail.png` and as `video-poster.jpg`, a JPEG of at most 150 KB.

## 8. Audio

### 8.1 Sources

| Source | Produced by | Used in |
| --- | --- | --- |
| Beds `drive` (chiptune_drive, "Neon Run"), `calm` (ambient_filter), `basic` (arp_ballad), `tour` (funk_bass); `neon_run` is the Short's name for `drive` | `c64_sound render` through the server (8580 model), stage `audio-render` | Chapters of the full cut; the Short |
| `sting` (the second bar of title_fanfare) | the same | Every chapter card and the title |
| Pulse Guard game sound | VICE recording of shot `game` | S01, S07 (both cuts) |
| SIDSource scores v1, v2 and the round trip | VICE recording of shot `sidsource` | S09b, S09c |
| "Harbour Lights" MIDI on the SID | VICE recording of shot `midi` | Short S09 |
| Voice stems | `c64_sound render` with `action: "stems"` | Oscilloscopes only, not heard |

All scores are in `data/sound/examples/`, `examples/pulse-guard/` or `video/shots/data/`. There is no voice-over;
captions carry the story for muted viewing, and the timeline has no narration stage.

### 8.2 Mix rules

The mix (`lib/mix.mjs`) turns each cut's audio entries into a list of cues that never overlap:

- One tune at a time. While a recorded song, SID playback or game sound plays, every bed is silent.
- Every change of tune is made the same way: the outgoing tune ends on one of its beats with a fade of at most
  0.25 s, less than 0.4 s of silence follows, and the incoming tune starts with a 5 ms attack. A bed or sting starts
  on a bar line of its own.
- A recorded sound belongs to its picture: it starts exactly where its picture starts, so the tune before it ends, or
  a bed shifts its phase, to meet the cut.
- A bed runs on one clock across the scenes that use it; `restart: true` starts it again from its first downbeat.
  Beds are rendered long enough that no cut reaches the end of a file; the mixer never loops a bed.
- Every cue is levelled to -18 LUFS before the final gain. The final pass targets -14 LUFS integrated with a true peak
  of -3.5 dBTP, because the AAC encode raises peaks. The last 1.5 s fade out.

Audio entries in `timeline.yaml` (described at the top of `lib/mix.mjs`):

| Entry | Meaning |
| --- | --- |
| `{ bed: drive, gainDb?, restart? }` | A music bed; it carries on across scenes until another tune follows |
| `{ bed: sting }` | A one-bar sting in front of the entry that starts with it |
| `{ source: game, shot, mark?, gainDb? }` | The sound of the C64 frames: each `c64` beat of that shot starts the sound of its clip |
| `{ source: recording, shot, from?, fromMark? }` | A recording from its first note, `from` seconds later, or a named mark |
| `insert: true` | A bed that is not the chapter's (check 16 ignores it) |

A list entry starts at its scene frame `at` (a number or `{ full, short }`); the first entry of each cut must start at
frame 0.

## 9. Wording and claims

### 9.1 `claims.yaml`

Every factual statement on screen has an entry:

```yaml
x-evidence:
  - &connects { file: README.md, pattern: "connects coding agents such as Claude Code and Codex to ..." }
claims:
  - { id: s01-1, text: "This C64 game is being played through c64bridge.", evidence: [{ fact: evidence.gameLoadedAndRun }, { fact: evidence.gameSteeredByJoystick }] }
  - { id: s01b-1, text: "Six chapters, from setup to your first song.", kind: structure }
```

- `text` is the caption or on-screen text exactly as written in `timeline.yaml`.
- `{ file, pattern }`: a regular expression that must match a repository file, with runs of white space treated as
  one space. Most evidence points at `README.md`, some at `AGENTS.md` or `package.json`.
- `{ fact, equals? }`: a value of `facts.json` that must be present and true, or equal to `equals`. Statements about
  recorded traffic use `facts.evidence.*`.
- `kind: structure` (no evidence) is allowed only for the S01b captions and the chapter titles.
- Every caption that contains a digit or a `{facts.` placeholder must have a claim with the same text.

Stage `derive` and check 8 fail when a claim's evidence no longer matches, so a README change that removes a supported
sentence breaks the build until the caption or the claim is changed.

### 9.2 Checks on wording

| Check | Rule |
| --- | --- |
| 8, claims | Every claim's evidence holds; every caption with a digit or placeholder has a claim |
| 18, AI credit | In captions, card texts, the thumbnail text, Short texts and both YouTube descriptions, every sentence matching `/\b(AI\|agent)\b[^.]*\b(wrote\|written\|made\|fixed\|composed)\b\|\bby AI\b/i` contains "c64bridge" |
| 21, landing page | The first URL in both descriptions and on both end cards is `https://chrisgleissner.github.io/c64bridge` |
| 22, tone | Captions, card and panel texts, the thumbnail and the descriptions contain none of: powerful, amazing, seamless, easy, simply, just, best, revolutionary, incredible, effortless (whole words, case-insensitive), and no "!" |

Statements that must not appear anywhere: that a language model chose the calls shown; that Pulse Guard was built with
c64bridge; any description of how hardware sounds; "any format" or "lossless" for conversions; a comparison with other
tools. Counts in loss reports agree with their noun ("1 hit dropped"; `countWording` in `web/components/story.js`,
tested by `test/wording.test.mjs`); the recorded response itself is unchanged.

### 9.3 Reading time

`lib/reading.mjs` (check 15) works on the compiled timelines:

- Full cut: every caption, panel text, chapter-card line, diagram state and map state stays unchanged and at rest for
  at least `2 s + words / 2`, never less than 3 s.
- Short: at least `1.5 s + words / 2.5`, never less than 2.5 s.
- An overview of all tools rests at least 6 s, and 3 s when seen again between zones.
- Program listings count as having no words, so the minimum applies. Beats with `secondary: true` and texts marked
  `data-secondary` are exempt.

Full-cut captions start at frame 20 of a scene. After `pace`, each is held at least as long as check 15 requires.

## 10. Privacy

- No YouTube account name, channel handle or `youtube.com/@` / `youtube.com/channel` URL in any file. The repository
  URL `github.com/chrisgleissner/c64bridge` and the landing page are allowed, because the README publishes them.
- Recorded responses contain absolute host paths. Before a trace is displayed or archived, the repository root is
  replaced with `<repo>` and the home directory with `~`, in `raw` and in the UTF-8 bytes of `hex`, including elided
  heads (`lib/redact.mjs`, applied by `lib/serve.mjs` when the page loads a trace and by `tracesArchive` in
  `lib/package.mjs`). This is the only change made to recorded data. Rendering uses the recording machine's paths from
  the capture cache.
- Check 12 searches every file in `out/` (except `report.json`), the redacted traces including decoded monitor bytes,
  and all text the page rendered, for `/home/`, `/Users/`, `youtube.com/@`, `youtube.com/channel`, the home
  directory, and the user name as a whole word. The user name is not searched for the CI accounts `root` and
  `runner`; home directories always are.
- The server runs with a configuration file and state directory of its own below `video/.cache/state/<shot>`, never
  the user's `~/.c64bridge`.
- `out/qa/report.json` replaces the repository root and home directory before it is written.

## 11. Quality checks and tests

### 11.1 Acceptance checks

Stage `package` runs the checks of `acceptanceChecks` in `build.mjs` (in a draft build only with `--check`), writes
`out/qa/report.json` and fails when a check fails. Checks 16-23 are assembled by `round2Checks` in `lib/checks.mjs`
and `round2BuildChecks` in `build.mjs`.

| # | Check | Rule |
| --- | --- | --- |
| 1 | Resolution, frame rate and duration | Exact resolution, 50 fps, the compiled length ± 1 frame; full cut 420-570 s, Short 2990 frames |
| 2 | Loudness and silences | -14 ± 0.5 LUFS integrated, true peak at most -1.0 dBTP, no interval over 0.5 s below -50 dBFS except silences the mix declares |
| 3 | Black and frozen intervals | No black interval over 0.2 s (`blackdetect pic_th=0.995`); no frozen picture over 8 s outside scenes marked `static: true` |
| 4 | First frame | Frame 0 is not black and shows the product name of the title screen |
| 5 | Determinism | Frames 0, 777 and the last, rendered in a fresh Chrome in reverse order, have the PNG hash of the sequential render |
| 6 | Shots | Frame counts as expected, game states reached, sound alignment, no error response except `bugfix` call 2 |
| 7 | Trace integrity | Every `ref` resolves, every drawn packet has a trace `seq`, every `tools/call` has a response |
| 8 | Claims | Section 9.1 |
| 9 | Text fit | No `data-fit` element overflows |
| 10 | Safe areas | Every `data-critical` element lies in its layout's zones; no overlap of critical diagram text in `flow` and `setup` |
| 11 | Caption contrast | At least 7:1 |
| 12 | Privacy | Section 10 |
| 13 | ROMs | The ROM hashes equal the pinned values, and every shot's VICE command line names the three ROMs |
| 14 | npm package | `npm pack --dry-run` lists no path below `video/` |
| 15 | Reading time | Section 9.3 |
| 16 | Chapters | Section 6.2 |
| 17 | Right column | In `split` scenes, rail and panel hold a beat at every frame from 40 (times `pace`) on |
| 18 | AI credit | Section 9.2 |
| 19 | Tool coverage | Toolbox stations equal the recorded tool names, and each station's operations equal the recorded `op` enum |
| 20 | Formats | The conversion view equals the recorded `formats` output |
| 21 | Landing page | Section 9.2 |
| 22 | Tone | Section 9.2 |
| 23 | Architecture | Every element of the diagram model has a source that matches; tool names equal the recorded list |
| 24 | Audio transitions | One tune at a time, every change on a beat (within 5 ms), recorded sound within 80 ms of its picture, no click, no level jump over 6 LU. Writes a 4 s excerpt and a spectrogram of every boundary and `transitions.txt` to `out/qa/audio/` |

### 11.2 Unit tests

`npm --prefix video test` runs `node --test test/*.test.mjs`. It needs neither VICE nor Chrome; one test of the
architecture export is skipped unless shots `hello` and `preset` are recorded. Every acceptance check has a test that
gives it a broken input and expects it to fail. Other tests cover the trace and monitor frame parsers, the
`bm-names` copy, redaction, the timeline compiler, the mix plan, reading time, claims, facts, the cache, flag parsing,
encoding arguments, PNG, SRT and WAV handling, the HTTP server, the tour plan and the SCRIPT.md parser.

### 11.3 Manual review

The checks do not replace looking at the result. Stage `package` writes stills at 10, 50 and 90 % of every scene, with
and without guides, to `out/qa/<cut>/<scene>-<pct>[-guides].png`, and one contact sheet per cut
(`out/qa/<cut>-sheet.png`). Open every still and check: C64 pixels are sharp squares; nothing overlaps; no text is
cut; each caption matches what is visible; recorded messages are the call the caption talks about; the Short's right
and bottom reserves contain nothing that must be read. Watch each cut once muted and once with sound, and listen to
the excerpts in `out/qa/audio/`.

## 12. Outputs and publishing

### 12.1 `video/out/`

| File | Content |
| --- | --- |
| `c64bridge-showcase-<version>.mp4`, `c64bridge-short-<version>.mp4` | The two cuts: H.264 (`-preset slow`, CRF 16 full and 17 Short, `-g 100`, yuv420p, BT.709 tags, `+faststart`), AAC 320 kbit/s, 48 kHz stereo |
| `c64bridge-showcase-<version>-upload.mp4`, `c64bridge-short-<version>-upload.mp4` | With `--upload-master`: both cuts scaled by 2 with nearest-neighbour scaling, for a better YouTube encode of pixel art |
| `c64bridge-showcase-<version>.srt`, `c64bridge-short-<version>.srt` | Captions |
| `youtube-full.md`, `youtube-short.md` | Title, alternatives, description (landing page first, install commands from the README, chapters from the compiled timeline), tags and settings, for the manual upload |
| `c64bridge-video-thumbnail.png` | Thumbnail, 1280 x 720 |
| `video-poster.jpg` | The same picture as a JPEG of at most 150 KB |
| `c64bridge-video-traces-<version>.tar.gz` | The recorded traces with host paths replaced; no frames |
| `architecture/` | The architecture diagram export (section 7.6) |
| `c64bridge-video-manifest.json` | Version, tool versions, ROM hashes, input hashes, shot keys, loudness, stage timings, output sizes and hashes |
| `qa/` | Stills, contact sheets, `audio/` excerpts and spectrograms, `report.json` |

YouTube chapters are Intro, the six card titles and Get started, taken from the `chapter` fields in the timeline
(`lib/package.mjs`). The 10 s filter in that file applies only to a timeline without `chapter` fields, so the code
does not enforce YouTube's 10 s minimum between chapters; every current gap is longer.

### 12.2 Publishing

Publishing is manual. No CI workflow builds the video.

| Destination | What | Convention |
| --- | --- | --- |
| YouTube | Both cuts, captions, thumbnail; title, description and tags from `youtube-*.md` | Uploaded by the maintainer. Use the `-upload.mp4` masters if built. Set the full video as the Short's related video. The full video is at https://www.youtube.com/watch?v=jA33ZkNf-ho. |
| GitHub release of the version | `c64bridge-showcase-<version>.mp4`, `c64bridge-short-<version>.mp4`, both `.srt` files, `c64bridge-video-thumbnail.png`, `youtube-full.md`, `youtube-short.md`, `c64bridge-video-traces-<version>.tar.gz`, `c64bridge-video-manifest.json` | Attached by hand under exactly these names. Upload masters, frames, WAV files and segments are never published. |
| Repository README | `doc/img/video-poster.jpg` linked to the YouTube video | Copy `out/video-poster.jpg`. The poster contains no version number, so it changes only when the thumbnail design changes. |
| Landing page | `site/assets/video-poster.webp` and the video ID in `site/config.js` (`C64BRIDGE_YOUTUBE_VIDEO_ID`) | The site embeds the YouTube video; the architecture diagram in `site/architecture/` comes from `out/architecture/`. |

When a new upload replaces the video, update the video ID in `site/config.js` and the link in the README.

What changes on every build and what stays fixed until someone edits `video/`:

| Regenerated | Fixed |
| --- | --- |
| The version on screen and in the descriptions; tool, resource and prompt counts and names; tool operations; install commands (from the README); every recorded message, monitor frame, latency and count; all C64 frames and sound; the conversion formats; VICE version | Scene order and lengths, captions, layouts, fonts, colours, the Bridge Card program, the choice of music, the scores in `shots/data/` |

Outputs are reproducible in content, not bit for bit across machines: Chrome's text rasterisation and x264 builds
differ, and latencies are real measurements.

## 13. How to extend

Before any change, have a working build with a filled cache, so that later runs only redo what changed. For layout
work, use `--draft --cut full --scene <id>` or `render.mjs --stills`.

### 13.1 Change a caption

1. Edit the caption text or times in `timeline.yaml`. Times are scene frames before `pace`, given per cut.
2. If the caption states a fact, contains a digit or a `{facts.` placeholder, add or update the entry in
   `claims.yaml` with the same `text` and evidence that matches a repository file or a fact. Reuse an anchor from
   `x-evidence` where one fits.
3. Check the wording rules: no banned tone words or "!", name c64bridge in any sentence that credits an AI agent, keep
   to plain language.
4. Check the reading time: the caption needs `2 s + words / 2` (full) or `1.5 s + words / 2.5` (Short) at rest.
   Also check the caption rules in section 6.1 (length, characters per second, line wrap); the timeline compiler
   rejects a caption that breaks them.
5. Run `npm --prefix video test`, then `node video/render.mjs --stills 10,50,90 --check --scene <id>` and look at
   the stills. A following full build re-renders only that scene.

### 13.2 Change or add a scene

1. Add or edit the scene in `timeline.yaml`: `id`, `title`, `chapter`, per-cut `frames` and `layout`, `pace`, `shots`,
   `beats`, `captions` and `audio`. The first audio entry of each cut starts at frame 0.
2. For a new chapter, add a card scene first (`card: true`, layout `chapter`, a `chapter-card` beat with a why line of
   at most six words and a sting). Check 16 currently requires exactly six chapters; changing that number means
   changing `checkChapters` and its test.
3. Pick a layout from `web/layouts/index.js`, or add one there with its slots and zones. In a `split` scene, keep a
   rail and a panel beat visible from frame 40.
4. Refer to recorded data with `ref` and `clip` only. If the scene needs data that no shot records, add a shot first
   (section 13.4).
5. Give every caption and on-screen fact a claim. If the scene holds a still picture for more than 8 s, mark it
   `static: true`.
6. If the full cut's length leaves 420-570 s, change the range in `checkTimelineDuration` and its test. The Short's
   2990 frames are fixed in `EXPECTED` in `lib/checks.mjs`.
7. Run the tests, then `node video/render.mjs --stills 10,50,90 --check --scene <id>`, and then a full build.
   (`npm --prefix video run build -- --scene <id>` stops after stage `frames`, so it makes no stills and runs no
   acceptance checks.)

### 13.3 Add a component

1. Create `web/components/<name>.js` exporting `{ name, slot, render(ctx, beat, t) }` and register it in
   `web/components/index.js`. `t` is the number of frames since `beat.at`. `render` returns an element, an array, nothing,
   or `{ nodes, after }`.
2. Keep it a pure function of its arguments: no clock, timer, random number, CSS animation or state between frames.
   Use `web/lib/ease.js` for motion, `web/lib/dom.js` to build elements, `ctx.message(ref)` and `ctx.shot(name)` for
   recorded data.
3. Use the colour tokens of section 7.2 and the type scale of section 7.3. Mark texts `data-fit`, and `data-critical`
   where they must stay in the zones; give a `canvas` a `data-key`.
4. If the component shows text that must be read, add a case to `textsOf` in `lib/reading.mjs`, or mark the beat
   `secondary: true` if it is technical detail. If it shows panel text, check whether `PANEL_COMPONENTS` in
   `web/lib/slots.js` must include it, so that checks 15, 17 and 22 see it.
5. Document its slot and fields in `web/components/README.md`, and add a test under `test/` if it contains logic.

### 13.4 Add or change a recording

1. Write `shots/<name>.mjs` exporting `{ name, run(shot) }`. Use `shot.call(n, tool, args)` for numbered calls,
   `shot.tool(...)` for harness calls, `shot.mark(name)`, `shot.textStep(n)` and `shot.step({...})` for frames. Check
   every result and throw on anything unexpected.
2. Add the shot to `CAPTURE_SHOTS` and its inputs to `SHOT_INPUTS` in `build.mjs`, its frame count to `SHOT_FRAMES` in
   `lib/checks.mjs`, and, if `shots/run.mjs` does not find it by name, to `SHOT_FILES` there.
3. Add its call table to SCRIPT.md. A new `upload_run_basic` program must be added as a table row, and the count in
   `test/pipeline.test.mjs` updated.
4. Record it alone with `node video/shots/run.mjs <name>` and inspect `trace.jsonl`, `frames/` and `shot.json`.
5. If the recording produces data that the trace elides, store it beside the trace and read it in `lib/facts.mjs`.

### 13.5 Re-render after a release

1. `npm ci && npm run build` at the new commit, then `npm --prefix video run build`. The new commit and version make
   every recording run again.
2. If derive fails on a claim or on the README counts, the README changed: update the caption and claim, or the
   evidence pattern.
3. Review `out/qa/`, then publish as in section 12.2.

## 14. Known gaps

- No CI workflow renders the video, and release assets are attached by hand.
- The recordings come from VICE only. The video shows no Ultimate hardware; S05 labels its REST lines as illustrative.
- YouTube's Shorts interface zones change over time; compare the reserves in section 7.4 with a current phone
  screenshot before an upload.
