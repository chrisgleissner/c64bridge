# Round 2: director's script and implementation spec

Covers REVIEW.md "Round 2" U8-U15. Base: 39813f17. Old build to restore from: 4a9bfca3
(`git show 4a9bfca3:video/<path>`). This file is the director's intent: implement it as written and make no design
decisions of your own. Where it is silent, keep the 39813f17 behaviour. Record every unavoidable deviation, with the
reason, in DEVIATIONS.md; the director accepts or rejects it at review. U1, U4, U6 and U7 stay in force. In the full
cut, U2 and U3 apply to the primary layer only (U10).

## 0. P1 decided

The user does not know for sure that the agent used c64bridge to write Pulse Guard (REVIEW.md "P1 answered"). No text
in the video, thumbnail or descriptions states or implies it, and none says that an AI agent wrote the game without
naming c64bridge (U11). c64bridge is credited only with what the recordings show: running, steering and debugging
the game. README line 151 stays unchanged.

## 1. Concept

Quality bar: the viewer finishes entertained, understands what c64bridge does, has seen every tool, and can install
it and type a first prompt. Every chapter has one question, one demonstration and one payoff moment.

Signature visual: **the beam**. A horizontal raster stripe (8 px bars in C64 palette order, from the title screen)
is the bridge between "your AI agent" and "the C64", and the spine of the animated architecture diagram
(section 4a), the centrepiece of chapter 1 and of the landing page. It carries the story:
- title: the stripes of the title screen contract into one beam under the name;
- hook: the camera pulls back from the game and the beam appears between an agent window and the C64;
- How it works: the beam is the path of the request; each real request is a light pulse on it;
- split scenes: a small beam rail above the right column shows which hop is active;
- toolbox: the beam is the main line of a metro-style map, with the tools as stations;
- music: the beam passes through the SIDWave hub of the conversion map;
- chapter cards and end screen: the beam sweeps across in the chapter colour.
The beam glows with the music: its brightness follows the mixed audio envelope (section 6). Light pulses come from
recorded trace events, not invented timing.

Tone (U17): the video sells by showing. Breadth comes from demonstrations and their recorded results, one after
another, never from a list read at the viewer. Captions state what happens or what the viewer can do, in plain words.
No hype or self-praise ("powerful", "amazing", "seamless", "easy", "simply", "just", "best", "revolutionary",
"incredible", "effortless", exclamation marks), no comparisons with other products, no counting of features
except the one fact "{facts.tools} tools", which the toolbox then demonstrates. The toolbox explains each tool
by what it does, with a real picture or a result, at the same calm pace as the rest.

Story arc: hook (a C64 game played through c64bridge) -> how (the bridge) -> set up -> first program (ask, follow it, fix it) -> the
whole toolbox -> a real game -> music -> get started. Payoffs: the reply pulse returns (Ch 1); the tool counter
reaches {facts.tools} (Ch 2); ALL SYSTEMS GO with a beam flash (Ch 3); the zoomed-out map lights up on a downbeat
(Ch 4); the shot fires and the game resumes (Ch 5); the scope changes from triangle to sawtooth and the song survives
a round trip through GoatTracker (Ch 6); the landing page and first prompt (end).

## 2. Chapters

The same titles appear on the cards, the indicator, the overview and the YouTube chapters. Scene fields:
`chapter: <0..6>`, and `card: true` for a card. A card's why line has at most 6 words (U1 at 260 frames).

| # | Title | Card why line (evidence) | Accent | Bed |
|---|---|---|---|---|
| 0 | Intro | (no card) | `--c64-7` | `drive` |
| 1 | How it works | "The bridge between AI and C64." (*connects) | `--c64-14` | `calm` |
| 2 | Set it up | "One command, nothing to build." (*register, *npx) | `--c64-7` | `drive` |
| 3 | First program | "Ask, run, check, fix." (*debugs) | `--c64-13` | `basic` |
| 4 | Toolbox | "{facts.tools} tools, one by one." (fact tools) | `--c64-3` | `tour` |
| 5 | A whole game | "Run it, play it, debug it." (gameSteeredByJoystick, breakpointByLabel) | `--c64-10` | game sound |
| 6 | Music | "Write songs as text. Convert them." (*music, formats facts) | `--c64-4` | recordings |
| - | Get started | YouTube chapter only (S11) | `--c64-7` | `drive` |

## 3. Art direction

- Type: Space Grotesk 700 for titles and captions, 500 for body text; JetBrains Mono for code, JSON, hex and tool
  names. No other fonts.
- Colour: only `--c64-*`, `--bg`, `--panel`, `--text`, `--muted`. The chapter accent colours the card beam, the active
  indicator item, the primary panel border and highlighted lines. Lane colours stay: agent `--agent`, JSON-RPC `--rpc`,
  monitor `--bm`, success `--ok`, error `--err`.
- C64 pictures: integer scale only while at rest. They may be scaled continuously only while a camera move is running.
- Motion vocabulary. Everything is a function of `t` with `ease.js` out-cubic, or in-out-cubic for camera moves.
  Nothing else moves.
  - Panel enter: 15 frames, slide 24 px from the right plus fade. Exit: 10-frame fade. Replace: exit, then enter.
  - Highlight: line background fades in over 8 frames, accent at 25 %.
  - Pulse: a 40 px bright segment travels the beam in 20 frames per hop.
  - Camera: 50-frame in-out moves (zoom or pan), never shorter.
  - Scene change within a chapter: 10-frame crossfade. Chapter boundary: the card (section 4).
- Order of every step: caption first, primary content 25 frames later, secondary content 25 frames after that, then a
  pulse. A typing animation, a pulse, a camera move and a moving C64 picture never run at the same time; the caption
  timing below already leaves room for this.
- Beat sync: card starts, map light-ups and the overview items are placed on beats of the bed that plays
  (`ctx.beat(frame)` returns the nearest beat frame, from the bed tempo and its start; section 6).

## 4. Chapter cards, indicator, overview, end screen

Chapter card (layout `chapter`, 260 frames, full screen `--bg`). Large number "04" (Space Grotesk 700, 220 px,
accent) at x 160, y 300; title (96 px, `--text`) to its right; why line (44 px, `--muted`) below the title; beam
across the full width at y 760. Frames 0-12: crossfade in. 0-30: beam sweeps in from the left. 5-25: number slides
40 px. 15-35: title wipes in. From 40: why line fades in, fully visible 45-245. 245-260: crossfade out. During the hold
only the beam moves (it scrolls 1 px per frame and glows with the envelope), so the freeze check does not trigger.

Section indicator (full cut; every scene except S00, S01, the cards and S11). Overlay rect(48, 16, 1824, 40). The six
chapter titles in 20 px Space Grotesk 500, evenly spaced. Current title in `--text` with a 3 px mini beam underneath
that fills from left to right over the chapter's duration. Past titles `--muted`, future titles `--muted` at 40 %.
It replaces the per-scene `section` title in full layouts. Only the underline moves. Mark it `data-critical` and
`data-secondary`.

Overview (S01b, layout `card`). The six chapters as a vertical list of rows (number, title, accent dot), entering one
per beat from frame 40. Then the indicator grows out of the list: over frames 300-350 the rows shrink and fly to their
indicator positions (camera move rules apply).

End screen (S11, `bleed` over Pulse Guard at 35 %). Beam sweep at frame 0, then from top to bottom: "Get started"
(72 px), `chrisgleissner.github.io/c64bridge` (56 px, `--agent`, the first and largest link, U15), the Claude Code
install command (mono 30 px), "Then ask: Print a greeting on the C64 and check it." (34 px), the four target names with their icons in one row
("VICE · C64 Ultimate · Ultimate 64 · Ultimate II+ / II+L", 30 px, U16), a muted line "Free, open
source. Scripted demo in VICE. Rebuilding scores from SID files is experimental." The Short's end card leads with
the same URL.

## 4a. The architecture diagram (U18 centrepiece) and the layer for tinkerers (U19)

One animated diagram is the signature visual of the video and of the landing page. It is a pure function
`architectureFrame(t, { width, height, step, zoom, reducedMotion })` in `web/lib/architecture.js`. It returns an SVG
string. Its data lives in `web/lib/architecture-model.js`: nodes, edges and internal layers, each with a `source`
({ file, pattern }) that check 23 verifies the same way as claims. Nothing on the diagram may lack a source.

Model, verified against the source on 2026-11-28 (keep exactly this, re-verify each pattern):

| Element | Label (primary / secondary) | Source |
|---|---|---|
| User | "You" / - | - (structure) |
| AI agent | "Your AI agent" / "Claude Code, Codex, Copilot, Cursor, VS Code · its language model" | README client table |
| Edge user -> agent | "plain words" | - (structure) |
| Edge agent <-> c64bridge | "MCP" / "JSON-RPC over stdio · optional HTTP on localhost (--http)" | src/mcp-server.ts `--http`; AGENTS.md "Prefer stdio" |
| c64bridge | "c64bridge" / "MCP server on your computer, started by npx" | README `npx -y c64bridge@latest` |
| Layer 1 | "MCP layer" / "{tools} tools · resources · prompts · skills · tasks" | src/mcp/, AGENTS.md "Skills and Tasks" |
| Layer 2 | "Safety checks" / "access mode C64BRIDGE_ACCESS · allowed host paths" | src/tools/access.ts, src/hostPaths.ts |
| Layer 3 | "Tools" / the 17 tool names in a 6 x 3 grid | src/tools/registry/ |
| Layer 4 | "On your computer" / "SIDWave compile, convert, render · assembler · C64 knowledge search" | src/sidwaveHost.ts, src/rag/ |
| Layer 5 | "Backend switch" / "vice · c64u · u2" | src/platform.ts, c64_select_backend |
| Layer 6 | "Device clients" / "binary monitor client · REST client · stream receiver" | src/vice/, src/c64Client.ts |
| Edge -> VICE | "binary monitor" / "TCP 127.0.0.1:6502 · c64bridge can start VICE" | README "default Binary Monitor address" |
| Edge -> Ultimate | "REST API" / "HTTP · X-Password header" | AGENTS.md X-Password |
| Edge <- Ultimate | "video and audio streams" / "UDP · C64 Ultimate and Ultimate 64 only" | src/c64Client.ts `createSocket("udp4")`, AGENTS.md U2 note |
| Targets | "VICE emulator", "C64 Ultimate", "Ultimate 64", "C64 + Ultimate II+ / II+L" (sub: "a subset of the operations") | &hw, AGENTS.md U2 note |

Geometry (1920 x 1080 frame, all on the beam): User x 140, Agent x 470, c64bridge box centred at x 960 (440 x 380),
three transport lanes leaving it on the right (TCP `--bm`, HTTP `--c64-13`, UDP `--c64-4`, the UDP lane points back
to c64bridge), and the four target tiles stacked at x 1640. Pictures: the VICE tile shows a real VICE frame; the
hardware tiles use the U16 pixel-art icons.

Animation steps (S02; frames relative to the scene). The plain step label sits in a chip on the pulse (26 px);
the caption carries the sentence.
1. 20: nodes draw in from left to right along the beam (stroke reveal, 15 frames each).
2. Request: a pulse with the chip "your request" runs You -> Agent -> c64bridge.
3. 50-frame camera zoom to scale 2.2 on the c64bridge box. The six layers fade in from top to bottom. The pulse passes
   through them; each layer lights while the pulse is inside it ("checked", "tool c64_program", "backend vice").
4. 50-frame zoom out. The pulse leaves along the TCP lane to VICE; the VICE tile shows the hello program running.
5. Results return as three tokens, one per beat: a screen thumbnail (hello `after`), a hex strip (memory), a small
   waveform (sound). Each carries a chip ("screen", "memory", "sound") and travels back to the agent.
6. The four targets light one per beat while the targets caption is read; the HTTP and UDP lanes light with them.
Reduced form (rail, hook pull-back, end screen): the same function with `zoom: 0` and only the outer nodes.

Export for the landing page: `node video/export-architecture.mjs` writes `video/out/architecture/`:
`architecture.html` (self-contained: inline SVG, CSS and a small script that drives `architectureFrame` with
requestAnimationFrame at 50 fps, loops after the last step with a 2 s hold, shows the last frame when
`prefers-reduced-motion` is set; no external requests, fonts embedded as WOFF2 data URLs, under 400 KB),
`architecture.svg` (the final frame, static) and `architecture-poster.png` (1920 x 1080). Light and dark: the export
uses the video palette on `--bg`. The landing-page agent takes the files from there; do not edit the page.

Layer for tinkerers (U19). The primary layer stays plain. The secondary layer shows the real inner workings, always
taken from the recordings and never typed by hand. It sits in fixed places and is quiet enough to skip, and worth
pausing on:
- S05: one binary monitor frame per pause as annotated hex (STX, API version, length, request id, command, body),
  taken from the recorded bytes, with field names in mono 18 px, and the latency in ms.
- S04/S06: the JSON-RPC request and response, as recorded (tech panel).
- S02 zoom: the source file of each layer as a muted mono label (`src/tools/access.ts`, ...).
- S08: registers, disassembly and the RAM compare (restored components).
- S10: every operation of every tool (operation chips).
- S09a-c: the real SIDWave keys and the recorded loss reports.
- End screen: "Open source, GPL-2.0. Read the code, change it." (*licence) with `github.com/chrisgleissner/c64bridge`
  below the landing page URL.

## 5. Layouts (full cut)

- `split` (new geometry): pane x 48, y 80, scale 3, crop [16, 19, 352, 232], 1056 x 696. Right column x 1136, width
  736: `rail` rect(1136, 80, 736, 112); `panel` (primary) rect(1136, 208, 736, 400); `tech` rect(1136, 624, 736, 272).
  Caption at FULL_CAPTION.
- `rail`: three restored `station`s in a row (agent, c64bridge, VICE) joined by a mini beam, at 50 %. The active hop is
  at 100 % in its lane colour, and pulses run on it. It is present in S03, S04, S06 and S08.
- `tech`: `--panel` background, 1 px muted border, an 18 px uppercase muted header ("JSON-RPC REQUEST", "MONITOR
  COMMANDS", "CPU REGISTERS", "SIDWAVE"), body mono 20 px at 70 %, highlighted lines at 100 % in the accent. It changes
  only by fading, never types, never takes the focus (`focus: false`) and shows at most 12 lines. Mark it
  `data-secondary`.
- In a `split` scene the right column is never empty after frame 40: the rail and the primary panel are always there.
- `flow` (S02), `wire` (S05, old geometry moved down 56 px for the indicator), `map` (S10), `score` (S09a), `scope`,
  `bleed`, `card`, `chapter`, `title`. Every full layout keeps the caption at FULL_CAPTION.

## 6. Sound

- Beds, rendered in the `audio-render` stage with the same `render` call as now (model 8580, 70 s each), and added to
  `beds` in build.mjs: `drive` = chiptune_drive.yaml (the existing neon_run; keep the file), `calm` =
  ambient_filter.yaml, `basic` = arp_ballad.yaml, `tour` = funk_bass.yaml, `sting` = title_fanfare.yaml rendered for
  2.0 s and not looped. All are in `data/sound/examples`.
- A bed starts at offset 0 in the first scene where it plays and runs on its own clock until its chapter ends (new mix
  field `restart: true`). The downbeat therefore falls on the scene start, and `ctx.beat` can be computed from the
  tempo in the score header.
- Every card plays `sting` at frame 0 at -3 dB. The outgoing bed fades out over card frames 0-20. The incoming bed
  starts at the first scene after the card, fading in over 15 frames. Add `fadeIn` and `fadeOut` (frames) to mix
  entries in lib/mix.mjs, with a unit test.
- Under game sound the bed is absent. Under S05 `calm` plays at -6 dB. In S08 `whileStopped` plays `calm` at -14 dB.
- Envelope: build.mjs mixes the audio before rendering and writes `envelope.<cut>.json` (RMS per video frame,
  normalised to 0..1). The renderer exposes it as `ctx.envelope(frame)`. The beam glow is `0.55 + 0.45 * envelope`.
- Targets are unchanged: -14 LUFS integrated, true peak at most -1 dBFS, and no silence longer than 1 s.

## 7. Script, scene by scene (50 fps)

Caption timing (mechanical): captions run in the listed order from frame 20. Each is held for
`ceil(50 * requiredSeconds) + 10` frames. Any remaining frames are spread evenly over the gaps. Every caption, card and
panel text has a claims.yaml entry. Reuse the existing id when the text is unchanged; new ids are `<scene>-<n>`. In the
captions below, `{tools}` means `{facts.tools}` and `{bm}` means `{facts.underTheHood.bmRequests}`.

**S00 Title** (300, `title`, ch 0). As now: "c64bridge" and "Make C64 programs and music with AI." The stripes contract
into the beam over frames 200-260. Audio: `sting`, then `drive`.

**S01 Hook** (600, `bleed`, ch 0). Boss fight clip with game sound.
1. "This C64 game is being played through c64bridge." (gameLoadedAndRun, gameSteeredByJoystick)
2. "Here is how, and how to try it." (*connects)
At the second caption the camera pulls back over 50 frames. The C64 picture settles at scale 2 on the right. On the
left an agent window fades in with the S04 example prompt (static, labelled "example prompt"). The beam joins them,
labelled "c64bridge", and one pulse runs from left to right.

**S01b Overview** (500, `card`, ch 0). 1. "Six chapters, from setup to your first song." (structure claim, see check 8).
2. "Works with VICE, C64 Ultimate, Ultimate 64 and Ultimate II+." (U16; *hw). Under the list, the four target tiles
from S02 (icons and names) enter one per beat and stay until the indicator move.

**C1 card** (260). **S02 How it works** (1700, `flow`, ch 1). The architecture diagram, steps 1-6 of section 4a.
1. "You ask your AI agent in plain words." (structure)
2. "The agent calls a c64bridge tool." (*connects)
3. "c64bridge checks the call and picks the device." (access.ts, platform.ts evidence) - during the zoom.
4. "It works with an emulator or real hardware." (*connects, &rest, &bm)
5. "VICE, C64 Ultimate, Ultimate 64, or a C64 with Ultimate II+." (*hw). Each name lights its tile as it is read.
6. "Screen, memory and sound come back to the agent." (readsScreenAfterRun, framesFromCapture)
Payoff: the three result tokens arrive at the agent on consecutive beats.
New evidence: `&rest` = AGENTS.md, pattern "`networkPassword` is sent as the `X-Password` header on every REST request";
`&bm` = README, pattern "C64 Bridge reuses a running Binary Monitor"; `&hw` = README, patterns "on a C64 Ultimate,
Ultimate 64 or U2 cartridge" and "U2 / U2\+ / U2\+L". On screen, "Ultimate II+" stands for the U2 family (U2+, U2+L).

**C2 card**. **S03 Set it up** (1000, `split`, ch 2). Pane: `lists` boot loop. Primary: `chips` (three items), then
`command`. Tech: `packet` of the `initialize` response (view `result.serverInfo`, name and version highlighted), then
the counter line "{tools} tools · {facts.resources} resources · {facts.prompts} prompts". Rail: agent-c64bridge hop.
1. "To try it, you need three things." (s03-needs)
2. "One command adds c64bridge to Claude Code." (s03-register)
3. "Codex, Copilot, Cursor and VS Code work too." (s03-clients)
4. "Your agent now has {tools} C64 tools." (fact tools). Payoff: the counter counts up to {tools}, landing on a beat.

**C3 card**. **S04 Ask in plain words** (1250, `split`, ch 3). Hello shot. Primary: `prompt` "Print a greeting on the C64 and
check it." -> `program` (call 2) -> `quote` of the read-back screen (call 3, both lines) with `connector` to the
pane. Tech: `packet` call 2 request (view `arguments`, at most 8 lines, `op` and the program highlighted), then the call 3
response text with both lines highlighted. Rail: request pulse after the program appears, reply pulse after the
C64 shows the output. Pane: `before` loop, then `after` on the reply.
1. "Start with a request in plain words."  2. "Your agent writes a short BASIC program."  3. "c64bridge runs it in VICE."
4. "Then it reads the screen back, as text."  5. "So the agent can check its own result." (helloReadBack)

**S05 Follow that request** (1050, `wire`, ch 3). Restore the old S06 beats without `footer-suffix`, the dissect image
and its caption. Keep the `station` heads; `bm-rows` with its three pauses (program $0801, keys RUN, screen $0400);
`facts-panel` (1 tool call, monitor commands, ms). Every monitor row sends one pulse along the beam between the
stations, at the row's recorded time, scaled like the rows.
1. "What happened in between? Let's follow that request." (s06-follow)
It opens on the zoomed-in diagram state of S02 step 3 and crossfades to the wire view (continuity).
2. "It writes the program into memory and types RUN." (s06-writes)
3. "1 tool call became {bm} monitor commands." (s06-count)
4. "On Ultimate hardware, c64bridge sends web requests instead." (&rest). During this caption the VICE station
   crossfades to "Ultimate hardware · REST". Station text only; no hardware picture.

**S06 It fixes mistakes** (800, `split`, ch 3). Bugfix shot. Primary: `quote` of the error (call 2) -> `program` with
`fix` (call 3) -> `quote` "ALL SYSTEMS GO" (call 4). Tech: call 2 response with `isError` and the error line
highlighted, then call 3 arguments with line 20 highlighted.
1. "What if the program has a typo?"  2. "The error comes back, with its line number." (bugReportsLine)
3. "It fixes line 20, runs it again: ALL SYSTEMS GO." (bugFixConfirmed). Payoff: beam flash in `--ok` on the reply.

**C4 card**. **S10 Toolbox** (4350, `map`, ch 4). See section 8 for the design. Order: overview (300), five zones
(each: zoom in 50, stations at 200 each, zoom out 30), outro (250).
Intro caption: "c64bridge has {tools} tools. Let's zoom in." Outro caption: "All {tools} tools, ready for your agent."
Station captions, at most 5 words, with evidence from each tool's description in `src/tools/registry/*.ts`:

| Zone (accent) | Tool | Caption | Picture |
|---|---|---|---|
| Run (`--c64-7`) | c64_program | "Run BASIC, assembly, any program." | hello `after` frame |
| | c64_input | "Type keys, move the joystick." | game frame |
| | c64_system | "Pause, reset or reboot." | hello `before` (READY.) |
| | c64_select_backend | "Switch VICE and real hardware." | icon: two targets, switch |
| | c64_batch | "Many steps in one go." | icon: stacked calls |
| Look inside (`--c64-14`) | c64_memory | "Read and change memory." | tour: memory dump of $0400 |
| | c64_debug | "Stop the CPU, look inside." | debug `stopped` frame |
| | c64_graphics | "Draw PETSCII, sprites, bitmaps." | tour: PETSCII and sprite frames |
| | c64_extract | "Copy sprites and fonts out." | icon: charset grid |
| Sound (`--c64-4`) | c64_sound | "Play, compose, convert SID music." | scope still |
| Disks and devices (`--c64-13`) | c64_disk | "Create and mount disk images." | tour: directory listing frame |
| | c64_drive | "Control the floppy drives." | icon: 1541 |
| | c64_printer | "Print text and pictures." | icon: printer |
| | c64_stream | "Stream video and sound." | icon: stream |
| | c64_config | "Change and save device settings." | icon: switches |
| | c64_vice | "Save and restore VICE snapshots." | icon: snapshot |
| Knowledge (`--c64-10`) | c64_rag | "Look up C64 knowledge." | tour: query result text |

**C5 card**. **S07 Pulse Guard** (800, `bleed`, ch 5). Game clip and game sound. Tech: the restored `hud` in the right
gutter (score, wave, shield from `vars.json`, mono 20 px, 60 %), labelled "game RAM, read every frame".
1. "c64bridge runs this whole game in VICE." (gameLoadedAndRun)
2. "Here c64bridge runs it and moves the joystick." (gameSteeredByJoystick)  3. "Download it and play it yourself." (*prg)

**S08 Finding bugs** (1150, `split`, `static: true`, ch 5). Restore the old S08 beats `pane-tag`, `registers`, `listing`
and `compare-reads` as tech. Primary: `prompt` "Check that pressing fire really fires a shot.", then a `quote` of the
stop (call 7).
1. "Does pressing fire really fire a shot? Let's check." (s08-question)
2. "The agent sets a stop point by name, then presses fire." (s08-breakpoint)
3. "The game freezes right there. The agent looks inside." (s08-register)
4. "The shot exists. Resume, and the game carries on." (shotSpawned, gameResumed). Payoff: the resumed game.

**C6 card**. **S09a Compose** (1250, `score`, ch 6). New shot `sidwave` (WP3). Layout `score`: a SIDWave panel on the
left (x 48, y 80, 1056 x 800, mono 22 px, 30 lines visible), primary explanation column on the right (x 1136). The
camera scrolls the panel to each part as its caption appears. The part is outlined in the accent and labelled with a
tag (INSTRUMENT, PATTERN, SECTION, TIMELINE). Small notes in the right column name the real keys (`waveform`, `adsr`,
`filtertable`, `wavetable`, `slide_to`, `groove`, `@instrument`, `layers`, `timeline`); the notes are secondary.
1. "Now music. Your agent writes songs as text: SIDWave." (*music)
2. "Instruments shape each sound: wave, envelope, filter."  3. "Patterns hold the notes of each voice."
4. "Sections and the timeline arrange the song."  5. "c64bridge checks the score and compiles it."
   (the recorded `validate` and `compile` results are shown: no errors, PRG size in bytes).

**S09b Play and edit** (800, `scope`, ch 6). Pane: VICE playing the PRG, plus the three voice scopes from the recorded
sound. Tech: a diff of the one changed line (`waveform: "triangle"` -> `waveform: "saw"`).
1. "Then the C64's SID chip plays it."  2. "Want a brighter lead? Change one word."
3. "Play again: the lead is now a sawtooth wave." Payoff: the lead scope changes visibly from triangle to sawtooth.

**S09c Convert** (1300, `map`, ch 6). The conversion view (section 9), then the round trip: the score goes out to
GoatTracker (`.sng`), comes back to SIDWave and plays again. The recorded losses of each step are shown in tech.
1. "SIDWave sits in the middle of many formats."  2. "MIDI, trackers and more convert in and out."
3. "Dashed lines: the import is approximate."  4. "Rebuilding a score from a SID file is experimental." (*reconstruction)
5. "Here: out to GoatTracker and back. It still plays." (sidwave facts). Audio: the recordings (play, replay, round trip).

**S11 Get started** (600, ch -). End screen (section 4). 1. "Give your coding agent a C64 it can test on."

Total: 300+600+500 + 6x260 + 1700+1000+1250+1050+800+4350+800+1150+1250+800+1300+600 = 19010 frames = 6:20.

## 8. Toolbox map and camera (S10, WP2)

- The map is 3648 x 1640 (twice the screen), drawn at camera scale 0.5 for the overview. The beam runs horizontally
  through the middle, from "Your AI agent" on the left end to a C64 picture on the right end. The five zones hang
  above and below the beam as rounded plates in their accent, each with its name (40 px). Each tool is a station tile
  of 320 x 260: the picture (a C64 frame at scale 1 crop [16, 19, 352, 232], or an icon of 16 x 16 C64 pixels at
  scale 10 drawn in the zone accent), and the tool name in mono 26 px below it.
- Overview (300): camera at 0.5. Tiles appear zone by zone, one zone per beat. Caption intro.
- Zone (per zone): a 50-frame zoom to scale 1.25, centred on the zone. For each station: a 25-frame pan, then the
  station gets a 4 px accent outline. An info card slides in at the right (rect(1280, 120, 592, 760)): tool name
  (mono 40 px), the station caption as the plain line (the caption itself stays at FULL_CAPTION; the card repeats
  nothing), then a secondary grid of all its operations as chips (mono 18 px, 60 %). The operations are taken from the
  recorded `tools/list` (lists shot) and never typed by hand. A badge ("VICE only", "Ultimate only", "VICE and
  Ultimate") appears only when the tool's description in tools/list says so. A visited station stays lit at 70 %.
  Zone out: a 30-frame zoom back to 0.5.
- Outro (250): all tiles light to 100 % on one downbeat. Pulses run along every branch once. Caption outro.

## 9. SIDWave conversion view (S09c, WP3)

SIDWave is a hub in the centre (a text-file icon with "SIDWave" in 48 px), sitting on the beam. Formats that can be
read are on the left; formats that can be written are on the right. A format that can do both appears on both sides.
All format data comes from the recorded `c64_sound` `formats` call (snapshot of 2026-11-28 for orientation):
- read `yes`: midi, musicxml, goattracker, furnace, mod, sidwizard. These are solid lines.
- read `approximate`: sid, abc, cheesecutter, jch, sf2, siddump, vice-dump. These are dashed lines labelled
  "approximate"; sid, siddump and vice-dump also get "experimental" (their `approximateNote` says so).
- write: sid, midi, musicxml, goattracker, furnace, wav, prg, events, basic, sidwizard, vice-dump, plus cheesecutter
  and sf2 marked "needs driver" (`writeNeeds`). Every write except sid and prg gets a small "lossy" dot.
Motion: the left formats fly in to the hub, one per beat, then the right formats fly out, one per beat. In tech, the
recorded `losses` text of midi, goattracker and sid appears in turn (at most 3 lines each). Then the round-trip lane is
highlighted: SIDWave -> goattracker -> SIDWave, with the PRG playing in a small pane (scale 2) at the bottom right.

## 10. Text outside the video (U11, U15)

- Thumbnail (web/components/thumbnail.js), youtube-full.md and youtube-short.md: every sentence saying that an AI
  agent wrote, made, fixed or composed something names c64bridge. Drop the alternative title "An AI agent wrote this C64 game" and any other line saying an agent wrote the game.
- Both descriptions say in their first paragraph that c64bridge works with VICE, the C64 Ultimate, the Ultimate 64
  and a real C64 with an Ultimate II+ or II+L cartridge (U16).
- Both descriptions start with `https://chrisgleissner.github.io/c64bridge` as their first link (U15). Do not work on
  that page itself.
- `chapters()` in lib/package.mjs uses the `chapter` fields: 0:00 Intro, the six card starts and Get started (S11).

## 11. The Short (<= 60 s, 2990 frames)

Same structure and scenes as at 39813f17. No cards, indicator, tech panels or map. Changes: the U11 wording (S01 "This C64 game is being played through c64bridge."), the end card leads with
the landing page URL (U15) and shows the four target names and icons (U16), and the beam replaces the plain border of the end card. Restored components must not
change any other frame of the Short; compare against the 39813f17 stills at five fixed frames per scene.

## 12. Build checks

- Check 1: EXPECTED full frames = 19010. Add a timeline check that the full cut is 270-390 s (U9 as amended by U13 and
  U14). The Short stays at 2990.
- Check 8: allow `kind: structure` (no evidence) only for the overview caption and the chapter titles.
- Check 15: texts marked `data-secondary` (tech, rail, indicator, operation chips, map labels) are exempt from the
  reading time but not from `data-fit`.
- New check 16, chapters: each of chapters 1-6 starts with a card scene; the indicator items, card titles, overview rows
  and `chapters()` titles are identical; every card has a `sting`; every bed change lies inside a card.
- New check 17, right column: in `split` scenes, `rail` and `panel` hold a beat at every frame from 40 on.
- New check 18, credit (U11): in captions, card texts, the thumbnail text and youtube-*.md, every sentence matching
  `/\b(AI|agent)\b[^.]*\b(wrote|written|made|fixed|composed)\b|\bby AI\b/i` contains "c64bridge".
- New check 19, tool coverage (WP2): the station names equal the set of tool names in the recorded tools/list, and each
  station's operation chips equal that tool's recorded operations.
- New check 20, formats (WP3): the conversion view data equals the recorded `formats` output (ids, read, write,
  approximate, writeNeeds).
- New check 21, landing page (U15): the first URL in both descriptions and on both end cards is the landing page.
- New check 22, tone (U17): captions, card and panel texts, the thumbnail and youtube-*.md contain none of the words
  listed under Tone in section 1 (whole words, case-insensitive) and no "!".
- New check 23, architecture (U18): every node, edge and layer in web/lib/architecture-model.js has a `source` whose
  pattern matches its file (or `structure`), and the 17 tool names in layer 3 equal the recorded tools/list.
- Every new check gets a broken-input test in `test/` that shows it failing.

## 13. Work packages, executors and order

Executors: **luna** = codex gpt-6-luna. It gets an exact file, change, names, behaviour and test command, and
makes no decisions. **sol** = codex gpt-6-sol: bounded implementation from this spec, with tests. **Sonnet**:
visual layout and integration work that needs judgement. The director (Opus) reviews only at R1 and R2. Every
package runs `npm test --prefix video` (or the named test files) before handing back. No two packages edit the same
file, except where a block is marked.

| ID | Executor | Content | Files (exclusive) | Depends on |
|---|---|---|---|---|
| L1 | luna | Section 10: thumbnail and YouTube wording (U11), landing page URL first (U15), dropping the "agent wrote this game" alternative title | web/components/thumbnail.js, the YouTube text templates in lib/package.mjs (template strings only) | - |
| L2 | luna | Restore verbatim from 4a9bfca3: packet.js, bm-rows.js, labels.js (only `station`, `facts-panel`, `counter`, `blank`), signal.js; the functions `registers`, `listing` and `compare-reads` into debug.js; `hud`, `result-fields` and `note` into story.js; the helpers they import into web/lib/{bm,json,ease}.js; register them in components/index.js; restore their old tests. No layout or slot changes. | those files, and their tests | - |
| S1 | sol | Sound (section 6): beds, `restart`, `fadeIn`/`fadeOut`, sting on cards, envelope.<cut>.json, `ctx.envelope`, `ctx.beat`, with tests | lib/mix.mjs, shots/audio-render.mjs, build.mjs (beds, mix-before-render), render.mjs and web/app.js (ctx additions only), test/mix*.test.mjs | - |
| S2 | sol | Checks 1, 8, 15, 16, 17, 18, 21, 22; stubs lib/tour-check.mjs and lib/formats-check.mjs registered as checks 19 and 20 (both return [] until filled); `chapters()` from the `chapter` fields; broken-input tests | lib/checks.mjs, lib/reading.mjs, lib/package.mjs (outside the L1 template strings), lib/timeline.mjs (new fields `chapter`, `card`, `restart`), test/checks*, test/reading*, test/timeline* | - |
| N1 | Sonnet | Frame and story: art direction, beam, chapter-card, overview, indicator, flow, end screen, layouts (`split`, `flow`, `wire`, `chapter`, `score` and `map` shells, `title`, `card`), adapting the L2 components to the new slots and `data-secondary`, timeline and claims for every scene except S10 and S09a-c (placeholders of exact length), the Short (section 11) | web/style.css, web/layouts/, web/components/{c64,agent,story,debug,index,beam,chapter,flow,overview,indicator}.js, web/lib/slots.js, timeline.yaml, claims.yaml (outside the S02, S10 and S09 blocks) | L2, S1, S2 |
| N2 | Sonnet | Architecture diagram (section 4a): model, `architectureFrame`, the `architecture` component, S02 block in timeline.yaml and claims.yaml, the reduced form used by rail, hook and end screen, export script, check 23 and its test | web/lib/architecture.js, web/lib/architecture-model.js, web/components/architecture.js, export-architecture.mjs, lib/architecture-check.mjs, test/architecture*.test.mjs, timeline.yaml and claims.yaml (block S02) | L2 |
| R1 | director | Review of N1 and N2: stills of each card, S01 pull-back, S02 every step, the export file in a browser, S04, S05, the indicator, audio | - | N1, N2 |
| L3 | luna | Facts: `toolOps` = for each tool in the lists trace `tools/list` response, its name, its description and `inputSchema.properties.op.enum` (or [] when absent); test against the recorded trace | lib/facts.mjs (block `// toolOps`), test/facts-tools.test.mjs | - |
| W2a | sol | Recording `tour` (section 13 calls below), a check that its frames are not blank | shots/tour.mjs, shots/run.mjs (registration line) | - |
| W2b | Sonnet | Tour component, map and camera (section 8); S10 timeline and claims; check 19 implementation and test | web/components/tour.js, web/icons/, timeline.yaml and claims.yaml (block S10), lib/tour-check.mjs, test/tour-check.test.mjs | R1, L3, W2a |
| W3a | sol | Score files, recording `sidwave` (calls below), facts `formats` and `sidwave` (validate, compile size, losses, round-trip result); check 20 and its test | shots/data/bridge_tune*.yaml, shots/sidwave.mjs, shots/run.mjs (registration line after W2a), lib/facts.mjs (block `// sidwave`), lib/formats-check.mjs, test/formats-check.test.mjs | L3 (same file, applied after it) |
| W3b | Sonnet | Music component: score panel with part tags, diff, conversion view (section 9); S09a-c timeline and claims | web/components/music.js, timeline.yaml and claims.yaml (block S09) | R1, W3a |
| I1 | Sonnet | Integration: full build, QA sheet, durations, every check green, DEVIATIONS.md, REVIEW.md status lines | any, fixes only | W2b, W3b |
| R2 | director | Final review, accept or reject scene by scene | - | I1 |

Order: L1, L2, S1, S2, L3 and W2a can run in parallel. Then N1 and N2 in parallel (N1 uses N2's reduced form
through `architectureFrame`; until N2 lands, N1 draws the plain beam), and W3a after L3. Then R1. Then W2b and W3b in
parallel, then I1, then R2. Only W2a and W3a make new recordings. S1 reruns the `audio-render` stage.

Recording `tour` (W2a, VICE). Call 1: `c64_graphics render_petscii_text` "C64BRIDGE", then `capture_frame`. Call 2:
`render_sprite` (a sprite from the Pulse Guard build), then `capture_frame`. Call 3: `c64_memory read` $0400-$04FF
with `format: "dump"`. Call 4: `c64_disk create_image` and `mount`, then `c64_input write_text` `LOAD"$",8` with
RETURN, `LIST` with RETURN, then `capture_frame`. Call 5: `c64_rag basic` with "set the border colour".

Recording `sidwave` (W3a, VICE). Score `shots/data/bridge_tune.yaml`: SIDWave 1.3, at most 60 lines, PAL, one 8580
SID, tempo 140. Instruments: `lead` (waveform triangle, adsr, vibrato), `bass` (saw, `filtertable` low-pass), `kick`
and `snare` (wavetable with noise and `slide_to`). Two voices of patterns with `groove` strings using `@instrument`.
Sections `intro` (2 bars) and `theme` (4 bars) with a filter sweep, and `timeline: [intro, theme, theme]`. Copy
syntax only from `data/sound/examples/chiptune_drive.yaml`. `bridge_tune_v2.yaml` is identical except the lead
waveform is `saw`. Calls: `formats`; `validate` and `lint` (the shot fails on errors); `compile` (prg); `play` v1
with capture and sound; `play` v2; `convert` to `.sng`; `convert` of the `.sng` back to SIDWave; `play` of the result.

## 14. Done when

`node video/build.mjs` passes every check. The QA sheet shows each card, a filled right column in every `split` scene,
each toolbox zone, and the conversion view. DEVIATIONS.md is updated. Each Round 2 item in REVIEW.md has a "Status:"
line. The director then reviews the full cut against sections 1-9, and accepts or rejects it scene by scene.
