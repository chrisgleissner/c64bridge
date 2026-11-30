---
name: game-development
description: Use when the user wants to design or build a Commodore 64 game, targeting a modern C64U/Ultimate device (default) or a stock C64; read first for any game request.
---

## Intent

Use this skill to write, port or extend a C64 game. Knowledge lives in MCP resources; this skill only sequences the work. Read the resources by reading plan, not all at once.

## Inputs

- Target: `modern` (C64U / Ultimate 64 family, default) or `authentic` (stock PAL/NTSC C64). Ask only when the request is ambiguous; otherwise state the chosen target in the first reply.
- Genre or game idea. Ask only if missing and it changes the reading plan.
- Backend: `vice` for logic and debugging, `c64u` for turbo, UCI, REU, Upic and real timing.

## Execution

1. Read `c64://gamedev/index`. Follow its target decision and its reading plan row for the game type; read only the listed resources (architecture, techniques, toolchain, `c64://ultimate/*`, VIC, SID, CIA, memory map).
2. Choose the toolchain from `c64://gamedev/toolchain`. For small programs use the built-in assembler through `c64_program` with `op: "upload_run_asm"`; for larger projects build a PRG externally.
3. Fix the memory map and frame budget from `c64://gamedev/architecture` before writing code. Keep all addresses in one place.
4. Build a minimal playable loop first (display, one controllable sprite or character, input, frame timing), then add features one at a time.
5. Iterate on VICE: `c64_select_backend` with `op: "select"` and `backend: "vice"`. Load with `c64_program` using `op: "load_prg"` or `op: "run_prg"` (or `upload_run_asm` for small code). Read `c64://vice/binary-monitor-spec` before using `c64_debug`; set breakpoints with `op: "create_checkpoint"` and wait with `op: "wait_for_state"`.
   When the game crashes, hangs or goes black, execute `c64_debug` with `op: "diagnose"`, passing `codeRange` and `frameCounter` as labels. To fill the frame budget, write a marker colour to `$D020` around each routine and execute `c64_debug` with `op: "profile_border"` (`markers`, `idleColor`). The verdicts and limits are in `.github/skills/memory-debug/SKILL.md` (`c64://skills/memory-debug`). For crashes on hardware, include the crash-record fixture of `c64://gamedev/crash-record` in the game.
   Host-built C or assembly PRG: build on the host with a label file (details in `c64://gamedev/toolchain`), then `c64_program` `op: "run_prg"` with `path`, `location: "host"` and `symbolsFile`; break with `c64_debug` and read with `c64_memory` using label names as addresses.
6. Drive the game with `c64_input` (`op: "joystick"` or `op: "key"`) and verify with `c64_memory` (`op: "read"`, `op: "read_screen"`, `op: "wait_for_text"`) and `c64_graphics` with `op: "capture_frame"` and `format: "png"`.
   Joystick input needs `action`: `"tap"` (press, then release after `durationMs`, default 80 ms), `"press"` (hold until a `"release"` call) or `"release"`.
   Check sound on `c64u` with `c64_sound` `op: "capture_samples"` while the effect plays: `count` is in stereo sample pairs, at most 65536 (about 1.37 s). The u2 profile and VICE have no audio stream; there, check the program's sound state with `c64_memory` reads.
   `upload_run_asm` writes one PRG from the lowest to the highest `* =` origin and fills the gaps with zeros, so keep code and data close together. Put sprite data in the VIC bank in use, outside `$1000-$1FFF` in banks 0 and 2, where the VIC sees the character ROM (`c64://gamedev/architecture`); `$2000` after code at `$0810` is a common choice.
7. Test with `c64_test` (VICE; `run_scenario` and `replay` also on the C64U/U64): give the game the test hook (`c64://gamedev/test-hook`): call `th_tick` in the frame interrupt, `th_poll` once per frame, and read input from `th_joy`. Build a label file, then execute `c64_test` with `op: "run_scenario"`, `program: { prgPath, symbolsFile }`, `frameClock: { label: "frame_tick" }` (a label the program executes once per frame; `{ rasterLine: 251 }` when there is none, which needs a PRG with SYS or a snapshot), `maxFrames` (required, at most 200000) and `timeline` (or `timelinePath`, a JSON file of the same array).
   A program that talks to a host over UCI sockets (`data/ultimate/testserver.md`) gets a test peer with `server: { kind: "leaderboard", port, bind? }` (`port` is required; `bind` is loopback unless it names an IPv4 address of this host); the result lists the requests the program sent.
   Step: `{ frame, input?, assert?, capture? }`. Frame 0 is the first frame-clock stop. At frame N the inputs of N are applied first, then the assertions see the state that frames 0 to N-1 produced. `input`: `joy1`/`joy2` (array of `up`, `down`, `left`, `right`, `fire`, held until a later step; `[]` releases) and `key` (text for the keyboard queue, `\r` for RETURN).
   `assert` entries (exactly one kind each): `{ memory: { at, type: "u8" | "u16" | "bcd", bytes?, equals?, min?, max? } }` (`at` is `$HHHH` or a label; `bcd` reads `bytes` 1-4, most significant first), `{ screenText: { text, present } }`, `{ sprite: { index, x?, y?, enabled? } }` (`x` includes bit 8 from `$D010`), `{ frameHash: "<8-64 hex>" }` (prefix of the SHA-256 of the VICE picture at the stop). `windowFrames` applies only with `mode: "tolerance"`. `capture: { name }` saves a PNG.
   The result is `{ passed, mode, framesRun, failed: [{ frame, kind, step, expected, observed }], captures }`; `verbose: true` adds every step. Runs are deterministic on VICE: input is applied while the machine is stopped at the frame clock. A `snapshot` starts from a VICE snapshot instead of loading the PRG. The run refuses an open debug session (pause or checkpoints) and replaces the labels of an earlier program.
   `op: "record"` (VICE): `program`, `frameClock`, `frames` and `outputPath` (an existing file is refused unless `overwrite: true`; the file is written atomically); it samples `th_joy` (or the CIA port registers without the hook) at every frame-clock stop and writes a timeline file with the input changes and, at the last frame, assertions on `th_frame` and the picture hash. Optional `timeline` holds input-only steps applied while recording (scripted input). `op: "replay"` takes `program`, `frameClock`, `timelinePath` and `maxFrames` and returns the `run_scenario` result; a replay that does not reach the recorded final state fails.
   On the C64U/U64 the result names `mode`: `exact` when the label file has `th_frame`, `th_mode`, `th_tape` and `th_halt` (the tape written to RAM drives the input; the CPU halts in `th_tick` at each assertion frame, so assertions see the same state as on VICE), `tolerance` otherwise (REST input; give assertions `windowFrames`; read `notes` for where frame 0 starts). `frameClock` is ignored on hardware. `frameHash`, `capture` and `key` need VICE; `replay` skips `frameHash` assertions and says so in `notes`.
8. Sound: build music and sound effects as one `sidwave` game build, from one score file with top-level `effects`, using `c64_sound` with `op: "compile"`, `output: "game"`, `origin`, `outputDir` and `assembler`. The steps are in the walkthrough "game developer (music, effects, cycle budget, assembler include)" of `.github/skills/sid-music/SKILL.md` (`c64://skills/sid-music`).
   Entry table: `origin+0` init, `+3` play, `+6` stop, `+9` sfx. Start an effect with `sidwave_sfx`: A = effect index, Y = voice 1 to 3, or `$FF` to select a voice automatically. Carry clear means the effect started; carry set means it was rejected. `sidwave_sfx` clobbers A, X, Y and the flags. Call it from the main program, or from the interrupt that calls play (after play), never from an interrupt that can run inside play.
   Put the worst-case cycle figures of the build result into the frame budget of step 3, per play call and per `sfx` call. `cycles.worst` (play call), `cycles.withEffects.worst` (play call while effects run) and `cycles.withEffects.sfxWorst` (one `sfx` call) are the highest measured values, not guaranteed bounds; `cycles.estimatedWorst` is the estimated upper bound of a play call. Multiply the play-call figure by `contract.playCallsPerFrame` (`contract.songs[].playCallsPerFrame` for several songs).
   Preset effects (`shot`, `explosion`, `pickup`, `jump`, `hit`, `power_up`, `menu_blip`, `game_over`) are score fragments in `data/sound/sfx/`. `c64_sound` with `op: "audition_sfx"` (`sfxPreset`, or a score with `effects`, plus `effect` and `voice`) plays one effect once on the active backend, reports `triggered` from the player's own result and returns the game build's measured `gameBuildCyclesPerSfxCall`.
9. Modern target only: before using turbo, the Command Interface, the REU, extra SIDs or a video standard, set them with a machine profile: `c64_config` with `op: "apply_profile"` and `machine: { turbo: 48, reu: { sizeMb: 16 }, commandInterface: true, sids: [{ address: "$D420" }], videoStandard: "PAL" }` (turbo is MHz, 1 = off). It returns `snapshotPath`, `applied` and `unsupported` (entries the backend cannot honour, with the reason); restore with `c64_config` `op: "restore"` and that path. `machine` on `c64_test` `run_scenario` applies the profile for the run and restores it afterwards, also on error. On `c64_program` `run_prg` the profile is applied, the program started and the profile kept while it runs; the result has `machine.restoreHandle` (the snapshot path): call `c64_config` `op: "restore"` with it when done. The profile is restored by `run_prg` itself only when the start fails. `c64_config` `op: "write_cfg"` with `machine` and `prgPath` writes the sidecar `.cfg`. On VICE the profile maps to resources (REU, REUsize, SID resources, video standard); turbo, Command Interface and the REU image are listed as unsupported. To set single items by hand use `op: "get"` and `op: "set"` (exact items and values are in `c64://ultimate/hardware`, `c64://ultimate/uci`, `c64://ultimate/reu`). Switch with `c64_select_backend` to `c64u`, run, and capture a frame. `Turbo Control` value for registers is `C64U Turbo Registers` on the C64 Ultimate and `U64 Turbo Registers` on the Ultimate 64 (read the allowed values first). A sidecar `.cfg` next to the PRG is applied by file-browser Run and REST `run_prg` (not `run_crt`); through UCI LOAD_CONFIG one rejected value makes the whole file unapplied; settings are RAM only (`c64://gamedev/toolchain`, `c64://ultimate/uci`). The game must detect each feature and print a clear fallback message when it is missing.
10. Authentic target: use none of the Ultimate features, count cycles at 1 MHz, and finish on VICE `x64sc` timing before any hardware run.
11. Use `c64_rag` with `op: "docs"` (curated game, Ultimate and hardware docs) or `op: "asm"` for a targeted lookup instead of reading a whole resource again.

## Validation

1. The game starts from reset on the chosen backend and a captured frame shows the expected screen.
2. Input changes game state, checked through a `c64_test` scenario on VICE, `c64_memory` reads or a second frame capture.
3. Modern features are verified on `c64u`; VICE does not model turbo timing, UCI or REU DMA cost.
4. Report assembler or build diagnostics directly if they fail.

## Safety

- Do not change Ultimate configuration (turbo, REU, Command Interface) beyond what the game needs, and say which items were changed.
- Confirm before reset, reboot or power operations that interrupt other work on the device.
- Respect the host file path roots described in `AGENTS.md` for PRG and snapshot paths.

## Escalation

- Switch to `.github/skills/assembly-program/SKILL.md` for isolated routines that are not part of a game.
- Switch to `.github/skills/software-launch/SKILL.md` to run existing games rather than develop one.
- Switch to `.github/skills/sid-music/SKILL.md` or `.github/skills/graphics-demo/SKILL.md` for stand-alone music or graphics work.
- For a game's music and sound effects, follow the game developer walkthrough of `.github/skills/sid-music/SKILL.md` (`c64://skills/sid-music`).
