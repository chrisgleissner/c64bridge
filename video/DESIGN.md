# c64bridge showcase video: design

Technical design for a programmatically generated showcase video in two cuts: a 16:9 full video and a 9:16 Short.
The scene-by-scene content is in [SCRIPT.md](SCRIPT.md). This file tells the implementer how to build the pipeline.
Nothing here is implemented yet.

## 1. Brainstorm and chosen concept

| Concept | Idea | Verdict |
| --- | --- | --- |
| A. Screencast | A recorded terminal and editor session with a C64 window next to it. | Rejected. It needs a live LLM session, so it cannot be regenerated deterministically, it is unreadable in 9:16, and it looks like every other MCP demo. |
| B. The C64 presents itself | The whole video is one C64 demo running in VICE; all text is rendered by the C64. | Rejected as the main form. 40 columns cannot show an install command or JSON legibly on a phone, and the "under the hood" view has no place. Kept as an ingredient: the title and end cards are a real C64 program (section 9). |
| **C. Signal path** | Every shot shows the same three stations: what the agent asks, what travels over the wire, what the C64 does. The wire is drawn from recorded traffic. Gameplay and music are the reward shots. | **Chosen.** |

Why C: it is the only concept in which the "how the calls work" requirement is the visual identity instead of one
chapter. The three stations stack vertically for 9:16 and sit side by side for 16:9, so both cuts are native
layouts of the same scenes. Everything on screen is replayed from recorded data, so the video regenerates from one
command and updates itself when tool names, counts or the version change.

## 2. Hard rules (the engineer must not relax these)

1. **Provenance.** Every C64 pixel comes from `c64_graphics capture_frame` responses of the real server talking to
   real VICE. Every C64 sound comes from VICE's own sound recording during such a session, or from
   `c64_sound render` called through the server. Every JSON-RPC line and every binary monitor frame drawn in the
   video is taken from the recorded trace of the same run. No hand-written example packets.
2. **Disclosed staging.** The calls are issued by a script, not chosen live by an LLM. The video says so in a
   persistent footer (SCRIPT.md, "Provenance footer"). Prompts on screen are labelled "example prompt". Packet
   pacing is retimed for reading; real latencies are shown as numbers from the trace.
3. **Claims.** Every factual statement on screen has an entry in `video/claims.yaml` that points to evidence: a
   regular expression that must match `README.md` (or another named repo file), or a value from the trace. The build
   fails when the evidence no longer matches. Limits that the README states (SID reconstruction experimental;
   hardware playback checked by reading memory, nobody listened) must not be contradicted. The video shows no
   hardware footage and makes no statement about how hardware sounds.
4. **Pulse Guard wording.** The README supports "an AI coding agent (Claude Sonnet) wrote the code, graphics and
   music, and later review passes fixed defects" and "the soundtrack is one SIDWave score". It does not state that
   the agent drove the c64bridge MCP tools while writing the game. Do not write "built with the MCP server". Write
   what this video itself does: c64bridge loads, plays, captures and debugs the game.
5. **Material.** Only material from this repository (GPL-2.0-only, original) plus the new production in section 9.
   VICE runs with the MEGA65 Open ROMs (LGPL-3.0-or-later, the same pinned set as `Dockerfile.sidwave-render`), never
   with Commodore ROMs, so the boot text, BASIC and character set on screen are open-licence. "Commodore 64" and
   "C64" appear only as nominative text. No Commodore logo, no ROM-derived overlay font (section 7.2).
6. **Privacy.** No YouTube account name or channel handle in any file. The repository URL
   `github.com/chrisgleissner/c64bridge` is allowed because the README publishes it. Recorded traces contain
   absolute host paths; they are normalised before display and before publication (section 6.3), and a check greps
   all outputs for the home directory and user name.
7. **Process hygiene.** Start and stop Xvfb, VICE, Chrome and the server only through the handles of the processes
   the tooling started. Never find or end a process by name pattern. Use monitor ports 6530-6539 and X displays
   :130-:139 (6520-6529 and :120-:129 belong to other tooling on the build machine); take the first free one and
   verify with the `listensOn` check from `examples/sidwave-showcase/lib/vice.mjs`.

## 3. Feasibility results (measured 2026-11-28, c64bridge 1.5.1 from npm, VICE 3.10, this build machine)

These short probes decided the design. Re-measure them in milestone 0 and record the numbers in the manifest.

| Question | Result |
| --- | --- |
| Frame-exact capture through MCP | Works. `c64_debug create_checkpoint` at the game's IRQ entry, then per frame `wait_for_state` (`pollMs: 10`, the minimum), `c64_graphics capture_frame` (`includePixels: true`), `continue_execution`: 100 of 100 frames, 25 ms per frame. The same three calls inside `c64_batch` (at most 64 commands per batch): 21 ms per frame. A 90 s game session records in about 3 minutes including pilot reads. |
| Frame geometry | A VICE frame is 504 x 312, one palette index per byte (157 248 bytes, about 210 KB base64). The visible PAL picture is the rectangle x=104, y=16, 384 x 272; the 320 x 200 text window starts at (136, 51). |
| Free-running capture | 66 ms per `capture_frame`, and a moving picture can be caught half drawn. Use it only for static text screens. |
| VICE sound recording under the server | Works. `VICE_ARGS="-sound -soundrate 44100 -sounddev wav -soundarg <file>"` overrides the server's `-sounddev dummy`; the file is 44.1 kHz mono 16 bit and is complete after `c64_system poweroff`. |
| Tapping binary monitor traffic | Works. The server attaches to an already listening monitor endpoint (`tryPingExisting` in `src/device.ts`), so a transparent TCP proxy between the server (`VICE_PORT`) and a VICE started by the tooling records every byte. The server opens many short connections (33 in a six-call session), one at a time. One `upload_run_basic` with `verify: true` produced 23 monitor requests over 6 connections (vice info, memory get, memory set, reset, keyboard feed, exit). |
| Open ROMs | Reset with `waitForReady`, `upload_run_basic`, BASIC error detection (`?SYNTAX ERROR IN 20`), `run_prg` of Pulse Guard and its character set all work. `CHR$()` answers `?NOT IMPLEMENTED ERROR`; BASIC shown in the video must use only statements proven by the preflight (section 5, stage 0). |
| Pulse Guard start | With the joyport device attached the game left the title screen at once. The capture must release the joystick lines before `run_prg` (SCRIPT.md, shot `game`). |
| `render_petscii_art` | A prompt such as "a rocket" only prints the words as text. Not used in the video. |
| Repository state | `node_modules` and `dist` in the checkout were stale (no `sidwave` package). Run `npm ci && npm run build` before anything else. |

## 4. Rendering approach

| Option | Assessment |
| --- | --- |
| **HTML/CSS/canvas page, frames captured from headless Chrome over CDP** | **Recommended.** Real text layout and web fonts for captions and JSON, canvas for pixel-exact C64 frames and oscilloscopes, both aspect ratios from one code base with two layout sets. No dependency beyond Chrome: Node 24 has a WebSocket client, so the CDP client is about 80 lines. Deterministic because the page is a pure function of the frame number. |
| Remotion | Rejected. The same Chrome-based technique plus React, a bundler and several hundred transitive packages. Its licence is not an open-source licence: free for individuals and for organisations of up to three people, a paid company licence otherwise. That is a poor fit for tooling inside a GPL-2.0 repository that others should be able to run and fork without checking a licence tier. |
| Motion Canvas (MIT) | Rejected. Licence is fine, but it brings Vite and an editor workflow; rendering is browser-interactive rather than a headless command. |
| ffmpeg filter graphs only | Rejected as the compositor. Animated JSON packets, text fitting and two layouts are unmaintainable as `drawtext`/`overlay` chains. ffmpeg stays for what it is good at: encoding, audio mixing, loudness, montage sheets. |

### 4.1 Renderer contract

- `video/web/index.html?cut=full|short` loads `timeline.json` (compiled from `timeline.yaml`) and the derived data,
  and exposes `window.__ready` (a promise: fonts loaded, data parsed) and `window.__renderFrame(n)`, which draws
  video frame `n` of the cut and resolves when every asset that frame needs is decoded and painted.
- The page is a pure function of `n`: no `Date`, no timers, no CSS transitions or animations, no `Math.random`
  (use a seeded generator keyed by scene id). Every movement is computed from the scene-local frame with easing
  functions in `web/lib/ease.js`. Random access must work: frame 1200 rendered first equals frame 1200 rendered in
  sequence, byte for byte.
- C64 frames are served as indexed PNG files (one per emulated frame, cropped, a few KB each) by a local static HTTP
  server on 127.0.0.1 with a random port. The page draws them to a canvas with `imageSmoothingEnabled = false` at
  integer scale only. Emulated frame for video time `t` in a clip: `round(t * 50.1246)` (PAL is 50.1246 Hz, the
  video is 50 fps, so one emulated frame is dropped about every 8 s and the sound stays in step unstretched).
- Capture: start Chrome with `--headless=new --remote-debugging-port=0 --user-data-dir=<tmp> --hide-scrollbars
  --force-device-scale-factor=1 --disable-gpu --force-color-profile=srgb --font-render-hinting=none
  --disable-lcd-text`, read the port from `DevToolsActivePort`, set the viewport with
  `Emulation.setDeviceMetricsOverride`, then per frame `Runtime.evaluate` (`awaitPromise: true`) of
  `__renderFrame(n)` followed by `Page.captureScreenshot` (`format: "png"`, `optimizeForSpeed: true`). Do not use
  `Emulation.setVirtualTimePolicy`: the page does not depend on time, and paused virtual time can stall
  `requestAnimationFrame`. Chrome path: `CHROME_BIN`, else `google-chrome`, else `chromium`.
- PNG frames are piped to ffmpeg (`-f image2pipe -framerate 50`) and stored per scene and cut as a lossless
  intermediate (`libx264 -qp 0 -preset ultrafast -pix_fmt yuv444p`). Scenes render in parallel in separate Chrome
  processes: `min(4, floor(cores / 2))` workers.
- `--check` mode additionally evaluates `window.__audit(n)` on every 5th frame (section 11, checks 9-11).

### 4.2 Output formats

| Output | Format |
| --- | --- |
| Full video | 1920 x 1080, 50 fps, H.264 (`-preset slow -crf 16 -pix_fmt yuv420p -g 100`, BT.709 tags, `+faststart`), AAC 256 kbit/s 48 kHz stereo. Length 3:42 (11 100 frames). |
| Short | 1080 x 1920, 50 fps, same codec settings with `-crf 17`. Length 48 s (2400 frames). 48 s leaves room for all four required topics at one idea per 5-8 s and stays well below the length where Shorts retention drops; the 3-minute limit is not a target. |
| Upload masters (optional, `--upload-master`) | The same pictures scaled by exactly 2 with `flags=neighbor` (3840 x 2160 and 2160 x 3840). YouTube gives uploads above 1080p a better codec and bitrate, which pixel art needs. Not attached to releases (size). |
| Sidecars | `*.srt` captions per cut, `youtube-full.md` and `youtube-short.md` (title, description, tags, chapters, generated from SCRIPT data and the trace), `thumbnail.png` (1280 x 720), `manifest.json`. |

## 5. Pipeline

One command from the repository root: `npm --prefix video run build`. It runs every stage, uses the cache, and
writes `video/out/`. Flags: `--cut full|short` (default both), `--scene S06` (render one scene), `--from <stage>`,
`--no-cache`, `--draft` (every second frame, `-crf 28`; for layout work), `--check`, `--upload-master`,
`--server npx` (record against `npx -y c64bridge@<version>` instead of the local build).

| # | Stage | Input | Output (below `video/.cache/<stage>/<key>/`) | Local time (estimate) |
| --- | --- | --- | --- | --- |
| 0 | `preflight` | tools on PATH, ROM files, built server | Tool versions, ROM SHA-256, free ports. Runs the BASIC capability probe: each BASIC line used by SCRIPT.md is run once with `upload_run_basic` (`verify: true`) on the Open ROMs and must give its expected result. | 20 s |
| 1 | `productions` | `examples/sidwave-showcase`, `video/productions` | `pulse_guard.prg`, `pulse_guard.labels.json` (via `buildGame` from `examples/sidwave-showcase/build.mjs`), `pulse_guard.vs` (VICE label file written from the labels: `al C:08d0 .irq`), the bridge card source checked for size. | 10 s |
| 2 | `capture` | `shots/*.mjs`, stage 1 | Per shot: `trace.jsonl`, `frames/000000.png...`, `sound.wav`, `shot.json` (frame count, state transitions, audio offset). One server, one VICE, one tap per shot; up to 3 shots in parallel. | 6 min (the `game` shot dominates) |
| 3 | `audio-render` | scores | WAV files from `c64_sound render` through the server (no VICE needed), with their own `trace.jsonl`. | 1 min |
| 4 | `derive` | stages 2, 3, README | `timeline.json`, `facts.json` (version, counts, tool names, install commands parsed from the README table, Pulse Guard sizes from `pulse_guard.build.json`), per-scene packet lists, oscilloscope sample windows, `captions.<cut>.srt`. Evaluates `claims.yaml`. | 5 s |
| 5 | `frames` | stage 4, `web/` | One lossless segment per scene and cut. Cache key per scene: scene definition, its data, `web/` hash, Chrome major version. | 5-8 min for both cuts (13 500 frames; assumes 10-15 frames/s per worker, 4 workers; measure in milestone 0) |
| 6 | `mix` | stages 2, 3, 4 | `audio.<cut>.wav`, loudness report. | 15 s |
| 7 | `encode` | stages 5, 6 | `out/c64bridge-showcase-<version>.mp4`, `out/c64bridge-short-<version>.mp4`, optional upload masters. | 1-2 min |
| 8 | `package` | all | Thumbnail, sidecars, QA sheets (`out/qa/`), `c64bridge-video-traces-<version>.tar.gz` (redacted traces, no frames), `manifest.json`. Runs the acceptance checks. | 30 s |

Cold run: about 15 minutes locally (estimate). With a warm cache, a caption edit re-renders one scene (under a
minute).

Cache key of a stage: SHA-256 over the stage's code files, its declared inputs (file hashes), the server version and
git commit, the VICE version string, the ROM hashes, and for stage 5 the Chrome major version. `video/.cache/` and
`video/out/` are ignored by git.

### 5.1 Capture harness (`video/lib/`)

- `mcp-client.mjs`: a minimal stdio JSON-RPC client (newline-delimited JSON). It spawns the server
  (`node dist/mcp-server.js` with `cwd` = repository root), sends `initialize`, `notifications/initialized`,
  `tools/list`, `resources/list`, `prompts/list`, then the shot's `tools/call` requests one at a time. It logs each
  line exactly as written to or read from the pipe. Requests are sequential, so every binary monitor byte between a
  request and its response belongs to that request.
- `bm-tap.mjs`: TCP proxy. Listens on port P (given to the server as `VICE_PORT`), forwards to VICE on P+1, accepts
  one client at a time, logs every chunk with direction and connection number, and parses frames for display:
  request = `02 02`, length (u32 LE), request id (u32 LE), command (u8), body; response = `02 02`, length (u32 LE),
  response type (u8), error (u8), request id (u32 LE), body. Command names: copy `BM_COMMAND_NAME` from
  `src/vice/viceClient.ts` into `video/lib/bm-names.mjs` and add a test that fails when the two differ.
- `vice-session.mjs`: starts Xvfb and `x64sc` the way `examples/sidwave-showcase/lib/vice.mjs` does (reuse
  `startXvfb`, `listensOn`, the handle-based `stop`; refactor that file to export them rather than copying). VICE
  arguments: `-default -pal -basic <rom>/basic.rom -kernal <rom>/kernal.rom -chargen <rom>/chargen.rom
  -sidenginemodel 257 -sound -soundrate 44100 -sounddev wav -soundarg <shot>/sound.wav
  -binarymonitor -binarymonitoraddress ip4://127.0.0.1:<P+1>`, no warp, `SDL_AUDIODRIVER=dummy`,
  `PULSE_SERVER=none`. ROM directory: `C64BRIDGE_VICE_ROM_DIR` (same variable and files as
  `scripts/render-sidwave-examples.mjs`); stage 0 verifies the three SHA-256 values from `Dockerfile.sidwave-render`.
- Server environment: `C64_MODE=vice`, `VICE_HOST=127.0.0.1`, `VICE_PORT=<P>`,
  `C64BRIDGE_STATE_DIR=video/.cache/state/<shot>` (hermetic; never the user's `~/.c64bridge`), `LOG_LEVEL=info`,
  `HOME` and `PATH` passed through, nothing else. Host paths in tool arguments are relative to the repository root
  and outputs go below `video/.cache/work/<shot>/`, which is inside the working directory and therefore allowed.
- `step.mjs`: the frame-step loop for shots with motion. One `c64_batch` per emulated frame, in this order:
  `c64_debug wait_for_state {timeoutMs: 3000, pollMs: 10}`, optional `c64_memory read` (pilot state),
  `c64_graphics capture_frame {count: 1, includePixels: true}`, optional `c64_input joystick` calls (only when the
  held controls change), `c64_debug continue_execution`. The pilot decides from the state read in the previous
  frame. Pixel payloads are cropped and written as indexed PNG at once and replaced in the trace by an elision
  record (section 6.2); a 90 s session would otherwise store about 900 MB of base64.
- Sound alignment for stepped shots follows `examples/sidwave-showcase/record.mjs`: the checkpoint is created
  before `run_prg`, so the first stop is the first frame interrupt and the first note starts with frame 0; the
  offset is found with `onset()` from `lib/audio.mjs`. Check: `|recorded seconds - offset - frames / 50.1246|` below
  0.1 s, else the shot fails.
- Palette: the trace carries palette indices. `palette.json` (16 RGB triples) is derived once in the `card` shot
  from a stopped frame that shows all 16 colours (the bridge card has a 16-colour strip for this): capture the same
  stopped frame with `includePixels: true` and with `format: "png"` and map index to RGB by comparing pixels. The
  build fails when fewer than 16 indices are mapped or a later frame contains an unmapped index.

## 6. Data formats

### 6.1 `video/timeline.yaml` (single source of truth for both cuts)

```yaml
fps: 50
cuts:
  full:  { width: 1920, height: 1080 }
  short: { width: 1080, height: 1920 }
footer: "Scripted tool calls. Traffic and C64 output recorded from c64bridge {facts.version} and VICE {facts.vice}."
scenes:
  - id: S04
    title: Hello World            # chapter title of the full cut
    full:  { frames: 1000, layout: split }
    short: { frames: 350,  layout: stack }
    shots: [hello]                # capture shots this scene reads
    beats:                        # scene-local, in frames, per cut
      - at: { full: 0, short: 0 }
        do: prompt                # component name in web/components/
        text: "Use C64 Bridge on VICE. Run a short BASIC program that prints HELLO FROM YOUR AGENT ..."
      - at: { full: 200, short: 90 }
        do: packet
        ref: { shot: hello, call: 1, part: request }     # 1-based index of the tools/call in the shot
      - at: { full: 330, short: 150 }
        do: c64
        clip: { shot: hello, mark: after-call-1 }
    captions:
      - { full: [0, 190], short: [0, 85], text: "Ask in plain words." }
    audio: { bed: neon_run }
```

Rules: a scene missing a `full` or `short` key is absent from that cut. `ref` and `clip` select recorded data by
shot and call index or by a named mark that the shot script sets; text taken from the trace is never retyped in the
timeline. `{facts.*}` placeholders resolve from `facts.json`. Scene order per cut may differ through an optional
`order` number per cut (the Short puts S06 before S05). The compiler rejects overlapping captions, captions shorter
than 60 frames, more than 17 characters per second, more than two lines of 32 characters (Short) or 46 (full), and a
cut whose total differs from the stated length.

### 6.2 Trace (`trace.jsonl`, one JSON object per line)

```json
{"seq":41,"t":5123.4,"ch":"mcp","dir":"c2s","kind":"request","id":7,"method":"tools/call","bytes":143,"raw":"{\"jsonrpc\":\"2.0\",\"id\":7,...}"}
{"seq":42,"t":5124.9,"ch":"bm","conn":12,"dir":"c2s","mcpId":7,"frames":[{"cmd":204,"name":"reset","reqId":3,"len":1}],"hex":"0202010000000300000000cc00"}
{"seq":43,"t":5129.0,"ch":"bm","conn":12,"dir":"s2c","mcpId":7,"frames":[{"type":204,"error":0,"reqId":3,"len":0}],"hex":"..."}
{"seq":97,"t":8010.2,"ch":"mcp","dir":"s2c","kind":"response","id":7,"latencyMs":2887,"isError":false,"bytes":212,"raw":"..."}
{"seq":98,"t":8011.0,"ch":"mark","name":"after-call-1","frame":0}
```

- `t`: milliseconds since the start of the shot (monotonic clock). `raw` is the exact line; `hex` the exact bytes.
- Elision: a `raw` longer than 8 KiB or a `hex` longer than 4 KiB is replaced by
  `{"elided":{"bytes":n,"sha256":"...","head":"<first 256 characters>"}}`. Pixel data never stays in the trace.
- `ch: "mark"` lines are written by the shot script (`mark("after-call-1")`) and tie calls to captured frames.
- `ch: "proc"` lines record the VICE argument list and the server version from `initialize`.

### 6.3 Path normalisation

Responses contain absolute paths (seen: `"outputPath":"/home/<user>/dev/.../artifacts/sidwave/..."`). Before a trace
is used for display or packed for publication, replace the repository root with `<repo>` and the home directory with
`~` in `raw`, and the UTF-8 form of the same strings in `hex`. This is the only alteration made to recorded data;
the footer of the "under the hood" scene says "paths shortened". Check 12 in section 11 greps for leftovers.

### 6.4 `facts.json` (what makes the video update itself)

`version` (from the `initialize` result), `vice` (from `c64_vice version`), `tools`, `resources`, `prompts` (counts
and names from the three list calls), `install` (the Claude Code, Codex CLI and Copilot CLI commands of the VICE
column of the README table; the derive stage fails when the table is not found), `pulseGuard` (`prgBytes`, songs,
effects from `pulse_guard.build.json` and the score), per-call numbers for the "under the hood" scene (monitor
requests, connections, bytes, latency).

## 7. Visual design system

### 7.1 Palette

The 16 colours of the C64 as VICE renders them are the only accents, so overlays and C64 picture belong together.
Take the RGB values from the derived `palette.json` at build time (`--c64-0` to `--c64-15` CSS variables) rather
than hard-coding a table.

| Token | Value | Use |
| --- | --- | --- |
| `--bg` | `#0b0b12` | Page background. |
| `--panel` | `#151522` | Lane and packet backgrounds; 2 px border in the lane colour, no rounded corners, no shadows. |
| `--text` | `#f2f2f5` | Captions and headings. |
| `--muted` | `#9a9aae` | Labels, footer. |
| `--agent` | C64 yellow (index 7) | Agent station: prompts, typed commands. |
| `--rpc` | C64 cyan (3) | JSON-RPC requests. |
| `--ok` | C64 light green (13) | JSON-RPC results. |
| `--err` | C64 light red (10) | Error results. |
| `--bm` | C64 light blue (14) | Binary monitor frames. |

Each station keeps its colour in every scene: a viewer who saw one packet colour once can read every later scene.

### 7.2 Typography

Two families, both SIL Open Font License 1.1, vendored as Latin-subset WOFF2 with their `OFL.txt` in
`video/web/fonts/` (together under 300 KB; record source URL and version in `fonts/README.md`):

- **Space Grotesk** (weights 500, 700): captions, headings, chips.
- **JetBrains Mono** (weights 400, 700): commands, JSON, hex.

No font derived from the C64 character ROM (for example "C64 Pro"), because those glyphs come from Commodore's ROM.
C64 lettering appears only inside real C64 frames, where it is the Open ROMs character set.

Sizes (px): captions 64 (Short) and 54 (full), weight 700, on a `--bg` plate at 85 % opacity with 16 px padding;
headings 40; code 30 (Short) and 26 (full), never below 24; footer 20 (full) and 22 (Short).

### 7.3 Layouts

C64 frames are scaled by whole numbers only. Crop rectangles are in the 504 x 312 VICE frame.

16:9, 1920 x 1080 (title-safe margin 48 px):

| Layout | Regions (x, y, w, h) |
| --- | --- |
| `bleed` | C64: crop (104, 16, 384, 272) x4 = 1536 x 1088 at (192, -4). Side gutters 192 px in `--bg`. Caption plate centred at y 880-1000. |
| `split` | C64: crop (104, 16, 384, 272) x3 = 1152 x 816 at (48, 72). Lane column at (1248, 72, 624, 816): agent panel on top (h 300), wire panel below (h 500). Caption plate at (48, 916, 1824, 100). Footer at y 1040. |
| `wire` | Three columns, left to right in signal order: JSON-RPC (48, 120, 520, 800), binary monitor (608, 120, 456, 800), C64: crop (104, 16, 384, 272) x2 = 768 x 544 at (1104, 120) with a facts panel below it (1104, 684, 768, 236). Station headings at y 64. Caption at y 936. |
| `scope` | As `split`, but the C64 region (48, 72, 1152, 816) holds three oscilloscope lanes (1152 x 256 each, 24 px gaps), one per SID voice, drawn as 2 px lines in C64 colours from real sample windows. The real C64 picture stays visible as an inset: crop (104, 16, 384, 272) x1 at the region's top right. |
| `card` | Full-width heading and text, optional C64 x2 pane on the right. |

9:16, 1080 x 1920. Shorts draws its own interface over the video: title and channel row at the bottom, action
buttons down the right edge of the lower half, search and camera icons at the top. Zones:

| Zone | Rectangle | Content |
| --- | --- | --- |
| Top reserve | y 0-240 | Background only, plus the wordmark "c64bridge" (40 px) at (60, 150). |
| C64 pane | (12, 250, 1056, 696) | Crop (120, 35, 352, 232) x3. Full width is safe here because the action buttons sit lower. |
| Caption | (60, 966, 820, 170) | Two lines. |
| Lane | (60, 1156, 820, 344) | Agent or wire panel, one at a time; packets enter from the top edge of the lane, results leave towards the C64 pane. |
| Right reserve | x 900-1080 for y above 950 | Nothing that must be read. |
| Bottom reserve | y 1500-1920 | Background and footer line only (footer at y 1520, may be covered). |

`stack` = the zones above. `bleed-v` (hook and game): C64 pane at (12, 420, 1056, 696), behind it the same frame
x8, centred and dimmed to 22 % brightness as background, caption plates at y 250-400 and y 1140-1320.

A `?guides=1` query parameter draws all zone rectangles for QA.

### 7.4 Motion

- Packets are rectangles that carry their first line of text; they travel along the signal path in 12 frames
  (ease-out) and then expand into the full pretty-printed JSON (2-space indent, keys in `--muted`, at most 9 lines,
  the rest summarised as "... +14 lines").
- Cuts are hard. No cross-fades between scenes, no fade from black at frame 0, no logo sting before the hook.
- Text appears by a 6-frame wipe; commands appear typed at 3 characters per frame.
- The C64 pane has a 2 px `--muted` border and never moves within a scene.
- Counters (for example "23 monitor commands") count up over 20 frames and end exactly on the trace value.

## 8. Audio plan

| Source | How it is produced | Used in |
| --- | --- | --- |
| Bed "Neon Run" (`data/sound/examples/chiptune_drive.yaml`, 136.7 BPM, original, in this repository) | `c64_sound render {inputPath, outputPath, model: "8580"}` through the server | S02-S06, S10, S11 of the full cut; the matching scenes of the Short |
| Pulse Guard game sound (title "Deep Field", "Pulse Guard", "Iron Moth", effects) | VICE sound recording of the `game` and `debug` shots | S01, S07, S08 |
| "Harbour Lights" (`examples/sidwave-showcase/convert/harbour_lights.mid`, original) on the SID | VICE sound recording of the `midi` shot | S09 |
| Voice stems of "Harbour Lights" (for the oscilloscope only, not heard) | `c64_sound render {action: "stems"}` | S09 |

- No sound effects for packets in version 1. (Possible later: blips rendered from a small SIDWave score.)
- Mixing is explicit, not side-chained: each scene names one foreground source. The bed is silent while game or
  MIDI sound plays. Transitions between sources are 6-frame (120 ms) linear cross-fades at the scene cut. The bed
  runs on one continuous clock across the scenes that use it, so it resumes where it would have been.
- Levels: normalise each source to -16 LUFS with `normaliseFilter` from `examples/sidwave-showcase/lib/audio.mjs`,
  then two-pass `loudnorm` on the mix to **-14 LUFS integrated, true peak at most -1.0 dBTP** (YouTube's reference
  level). Last 1.5 s fade out. Mono sources are duplicated to stereo.
- **Voice-over: none in version 1.** Reasons: the product's own sound is the selling point and a voice would sit on
  top of it; captions already carry the whole story for muted viewing; a text-to-speech stage would add a model
  download, a Python or ONNX runtime and several minutes to every CI run; and voice licences need case-by-case
  checking (Kokoro-82M weights are Apache-2.0; the current Piper code is GPL-3.0 and each Piper voice has its own
  dataset licence, some non-commercial). The timeline keeps an optional `narration` field per caption so a
  voice stage can be added later without restructuring; verify the licences again at that point.

## 9. New original production: "Bridge Card"

A small C64 program made for this video so that the title and end cards are real C64 output. Source:
`video/productions/bridge_card/bridge_card.asm`, written by the implementer, GPL-2.0-only like the repository.
It is sent to VICE with `c64_program upload_run_asm` (SCRIPT.md, shot `card`), which also shows the assembler path.

Specification:

- ACME syntax, BASIC stub at `$0801` (`SYS 2061`), PAL, under 1 KiB assembled, no data files, no music (the bed
  plays over it).
- Black border and background. Rows 6-10: the word `C64BRIDGE` in block letters, each letter 3 cells wide and
  5 cells high from reversed spaces (screen code `$A0`), one cell gap, 35 columns, centred. The colour RAM of
  these five rows cycles each frame through a 16-step ramp, offset by row and column, so a colour wash runs through
  the letters. No raster-timed code: nothing that can jitter.
- Row 14, static, centred: `MCP SERVER FOR VICE AND ULTIMATE HARDWARE`.
- Row 18: a smooth scroller (1 pixel per frame through `$D016`, 38-column mode) with the text
  `GIVE YOUR CODING AGENT A C64 IT CAN TEST ON ... NPX -Y C64BRIDGE@LATEST ... GITHUB.COM/CHRISGLEISSNER/C64BRIDGE ...`.
- Row 24: sixteen reversed spaces in colours 0-15, centred (decoration, and the palette calibration strip of
  section 5.1).
- One raster interrupt per frame at line 251 with the label `irq` (same vector handling as
  `examples/sidwave-showcase/pulse_guard.asm`, which runs on the Open ROMs). All state is a function of a frame
  counter, so the capture is repeatable.
- Acceptance: `upload_run_asm` returns success, `c64_memory read_screen` contains `MCP SERVER FOR VICE`, 200 stepped
  frames differ pairwise in the scroller row, and the palette derivation finds 16 colours.

BASIC snippets used by the video are listed in SCRIPT.md (shots `hello`, `bugfix`); they are three lines or fewer.

## 10. Directory layout and repository policy

```
video/
  DESIGN.md, SCRIPT.md
  package.json            # private, name "c64bridge-video", only dependency: yaml; script "build"
  timeline.yaml           # scenes, beats, captions for both cuts
  claims.yaml             # on-screen claim -> evidence
  build.mjs               # stage runner, cache, flags
  lib/                    # mcp-client, bm-tap, vice-session, step, cdp, png, cache, redact, bm-names
  shots/                  # one capture script per shot: card, hello, bugfix, game, debug, midi, preset, lists
  productions/bridge_card/bridge_card.asm
  web/                    # index.html, styles, components, layouts, fonts/
  test/                   # node:test unit tests (trace parser, timeline compiler, redaction, bm-names)
  .cache/  out/           # ignored
```

- The npm package is unaffected: `video/` is not in the `files` list of the root `package.json`. Add `/^video\//`
  to `FORBIDDEN_PATTERNS` in `scripts/check-package-budget.mjs` so that this stays true.
- `video/package.json` has its own lock file. The capture harness uses no MCP SDK; the root `node_modules` is needed
  only for the server and for `buildGame`.
- Add `video/.cache/`, `video/out/` and `video/node_modules/` to `.gitignore`.

| Kept in git | Published as release assets | Never stored |
| --- | --- | --- |
| Everything under `video/` except caches (target: under 600 KB including fonts). `doc/img/video-poster.jpg` (1280 x 720, at most 150 KB, contains no version number, so it changes only when the design changes). | `c64bridge-showcase-<version>.mp4`, `c64bridge-short-<version>.mp4`, `c64bridge-video-thumbnail.png`, both `.srt` files, `youtube-full.md`, `youtube-short.md`, `c64bridge-video-traces-<version>.tar.gz`, `c64bridge-video-manifest.json`. Expected total 60-100 MB. | Frame PNGs, WAV files, lossless segments, upload masters. |

README: add the poster under "Project showcases" linking to the release MP4 (the pattern already used for
`doc/img/pulse-guard.gif`). After the maintainer uploads to YouTube, the link target may change to the video URL
(a video ID, not a channel name). Uploading to YouTube is a manual step by the maintainer; the pipeline prepares
title, description, tags, chapters, captions and thumbnail as files.

## 11. Acceptance checks

All checks run in stage 8 (`--check` forces them in a draft build too) and write `out/qa/report.json`. A failing
check fails the build.

1. Both MP4s exist; `ffprobe` reports the exact resolution, 50 fps, and durations of 222.00 s and 48.00 s (± 1 frame).
2. Loudness (`ebur128`): integrated -14 ± 0.5 LUFS, true peak at most -1.0 dBTP, no interval of more than 0.5 s
   below -50 dBFS.
3. `blackdetect` finds no black interval longer than 0.2 s; `freezedetect` finds no freeze longer than 3 s outside
   scenes marked `static: true`.
4. Frame 0 of each cut is not black and already shows the first caption (the audit reports the caption visible at n = 0).
5. Determinism: frames 0, 777 and the last frame of each cut, rendered in a fresh Chrome in reverse order, have the
   same PNG hash as in the sequential render.
6. Every stepped shot: frame count as requested, sound alignment residue below 0.1 s, all expected state
   transitions reached (`game`: title, play, warn, boss, bossDies), no `isError` response except the one the script
   expects in `bugfix`.
7. Trace integrity: every `ref` in the timeline resolves; every packet component drawn has a trace `seq`; the
   number of `tools/call` requests equals the number of responses.
8. `claims.yaml`: every claim's evidence matches; every caption that contains a digit is listed in `claims.yaml`.
9. Text fit (`__audit`): no element marked `data-fit` has `scrollWidth > clientWidth` or `scrollHeight > clientHeight`.
10. Safe areas (`__audit`): every element marked `data-critical` lies inside the title-safe rectangle (full) or the
    caption, lane or pane zones (Short).
11. Contrast: caption text against its plate at least 7:1.
12. Privacy: no occurrence of the home directory, the user name, `/home/`, `/Users/`, `youtube.com/@` or
    `youtube.com/channel` in `out/`, in the traces archive, or in any text the page renders (the audit returns
    the rendered text per frame).
13. ROMs: the three ROM hashes equal the pinned values; the `proc` line of every shot contains the three ROM arguments.
14. `npm pack --dry-run` in the repository root lists no path below `video/`.

Visual QA by the engineer (required, not automatable): stage 8 writes `out/qa/<cut>/<scene>-<pct>.png` at 10, 50
and 90 % of every scene, with and without guides, and one contact sheet per cut (`ffmpeg ... tile=6xN`). Open
every still (not only the sheets) and check: C64 pixels are sharp squares with no blur or seams; nothing overlaps;
no text is cut; each caption matches what is visible at that moment; JSON shown is the call the caption talks
about; the Short's lower-right and bottom zones contain nothing that must be read. Also watch each cut once muted
at normal speed for pacing and once with sound for cuts in the music. Record the review in the pull request
description with the still names that were checked.

## 12. CI and release integration

**Decision: regenerate on every release, in a job that cannot block the release.** A cold run is estimated at 20-25
minutes on a 4-core `ubuntu-latest` runner (stage 2 is real-time emulation, stage 5 is CPU-bound). That is longer
than `render_examples` but acceptable for a job that runs in parallel and gates nothing. If milestone 0 measures
more than 40 minutes on the runner, fall back to: record and render on release only when `video/**`, `src/**`,
`examples/sidwave-showcase/**` or the README changed since the previous tag, otherwise re-attach the previous
release's assets.

New reusable workflow `.github/workflows/render-video.yaml` (`workflow_call` with `ref`, plus `workflow_dispatch`),
modelled on `render-sidwave-examples.yaml`:

1. Checkout, Node 24, `npm ci && npm run build`, `npm --prefix video ci`, `npm --prefix video test`.
2. Stages 0-3 inside the existing `c64bridge-sidwave-render` image (it has VICE, Xvfb, ffmpeg and the pinned Open
   ROMs with `C64BRIDGE_VICE_ROM_DIR` set): `docker create` with the workspace mounted, `VIDEO_CACHE=/tmp/video-cache`,
   command `node video/build.mjs --from preflight --to audio-render`, then `docker cp` the cache out, as the SIDWave
   job does.
3. Stages 4-8 on the runner itself, which has Google Chrome; install ffmpeg with `apt-get` if missing:
   `node video/build.mjs --from derive --check`.
4. Upload `video/out/` as artifact `showcase-video`.

`release.yaml`: add job `render_video` (`needs: release`, same `if` as `render_examples`, `continue-on-error: true`).
In `release_notes`, download the artifact when it exists and attach the files with the existing asset upload script
(extend its content-type map with `video/mp4`, `application/x-subrip`, `text/markdown`, `application/gzip`). Do not
add `render_video` to the `needs` of `publish_npm`, `verify_published` or `publish_registry`.

| Regenerated on every release | Fixed until someone edits `video/` |
| --- | --- |
| Version shown in footer and end card; tool, resource and prompt counts and the tool name chips; install commands (from the README); every JSON-RPC and binary monitor packet, latency and counter; all C64 frames and sound (so behaviour changes show up); Pulse Guard sizes; VICE version; YouTube description text. | Scene order, durations, captions, layouts, fonts, the Bridge Card program, the choice of bed music, the poster in `doc/img/`. |
| New productions: add an entry to the `gallery` list of scene S07 in `timeline.yaml` with a shot script; the scene divides its time among the entries. | |

Outputs are reproducible in content, not bit for bit across machines: Chrome's text rasterisation and x264 builds
differ, and latency numbers are real measurements. The manifest records tool versions and input hashes.

## 13. Milestones for the implementer

0. Spikes, with numbers written to `video/.cache/spike.json`: frame-step 200 frames through `c64_batch` behind the
   tap; render 300 frames of a dummy page through CDP and report frames per second; one `c64_sound render` with
   `action: "stems"` to learn its output files. Stop and report if stepping is slower than 80 ms per frame or the
   renderer slower than 4 frames per second per worker.
1. Capture harness, shots `lists`, `hello`, `bugfix`; trace format and tests; redaction.
2. Renderer skeleton, layouts with guides, scenes S03-S06 in both cuts in draft quality. First visual QA.
3. Bridge Card production; shots `card`, `game`, `debug`, `midi`, `preset`; remaining scenes.
4. Audio mix, encode, sidecars, thumbnail, acceptance checks, QA sheets.
5. CI workflow, release wiring, README poster, package-budget pattern.

## 14. Open risks

- Renderer throughput is an estimate; it decides the CI time.
- Open ROMs BASIC is incomplete; any change to the BASIC snippets must pass the preflight probe.
- `c64_sound render` with `action: "stems"` was not probed; if stems are unavailable for the converted score, draw
  one oscilloscope from the VICE recording and drop the per-voice view.
- Checkpoint-stepped capture relies on the debug session staying attached for thousands of batches; a lost session
  must fail the shot, not produce duplicate frames (the server warns when the CPU is stopped; treat any warning in
  a capture response as an error).
- The hook's claim about Pulse Guard is limited to what the README states (section 2, rule 4).
- YouTube's Shorts interface zones change; the reserves in section 7.3 are conservative but should be compared with
  a current phone screenshot before the first upload.
