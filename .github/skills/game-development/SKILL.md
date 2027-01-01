---
name: game-development
description: Use when the user wants to design or build a Commodore 64 game, targeting a modern C64U/Ultimate device (default) or a stock C64; read first for any game request.
---

## Intent

Use this skill to write, port or extend a C64 game. It names the steps; the facts are in the resources it links. A `#` in a resource URI reads one section, so read a section when you reach its step.

## Inputs

- Target: `modern` (C64U / Ultimate 64 family, default) or `authentic` (stock PAL/NTSC C64). Ask only when the request is ambiguous; otherwise state the chosen target in the first reply.
- Genre or game idea. Ask only if missing and it changes the reading plan.
- Backend: `vice` for logic and debugging, `c64u` for turbo, UCI, REU, Upic and real timing.

## Execution

1. Read `c64://gamedev/index#target-decision,reading-plan`, choose the target and read the genre section, the first document of the row of the game type; read the others when you write the part they cover. Copy the budget line of the genre section (its worst frame) into the frame budget and replace its allocations with measured figures.
2. Small game in one file: `c64_program` with `op: "upload_run_asm"`. Otherwise create a project with `c64_project` `op: "init"` (`dir`, `name`, `toolchain` `"64tass"` for assembly, `"oscar64"` for C, `"ca65"` only with existing ca65 or cc65 code, `"builtin"` when no external assembler is installed), declare segments (`name`, `start`, `end`, `kind`, `budget`), `vicBank` and `port01Plan` in `c64project.json`, and execute `op: "build"` (`dir`, `listing`): it returns diagnostics with file and line, `prgPath`, `labelsPath` and a `memoryMap` whose `findings` must be empty before you run the PRG with `c64_program` `op: "run_prg"` (the labels of the project are registered then; `symbolsFile` names another label file). `op: "status"` returns the ledger and the detected tools. <!-- A:GDEV-612 -->
3. Fix the memory map and the frame budget (`c64://gamedev/architecture#3` budget, `#5` memory maps) before writing code. Keep all addresses in one place.
   Where code and sprite data go in a single file: `#one-source-file`.
4. Build a minimal playable loop first (display, one controllable sprite or character, input, frame timing), then add features one at a time.
5. Iterate on VICE: `c64_select_backend` with `op: "select"` and `backend: "vice"`. Load with `c64_program` using `op: "load_prg"` or `op: "run_prg"` (or `upload_run_asm` for small code). Set breakpoints with `c64_debug` `op: "create_checkpoint"` and wait with `op: "wait_for_state"`. <!-- A:GDEV-613 -->
   When the game crashes, hangs or goes black, call `c64_debug` with `op: "diagnose"` first; `c64://skills/memory-debug`, step 5, names the operation for each symptom.
   After each change check the game with one call: `c64_program` `op: "run_and_check"` with `path` (source, PRG or project folder) and a `script` of inputs and expectations builds and starts the program on VICE and runs 500 frames without a gap. The first line of the report says what became of the program: its main loop runs to the end, or it hangs, crashed or ended. `Fault` is what is wrong in every program: a crash, a hang, an unmet expectation. The lines below it are measured (late passes, objects that are changed while the beam draws them, uneven motion, notes beside the scale, stray stores) with label and line; decide whether you want them. One image shows the pictures. <!-- A:TOOL-110 -->
   A player that reacts replaces the script in a game: `pilot` holds rules such as `{if: "beex < flowerx-2", joy2: "right"}` that are evaluated in every frame, and the first one that holds moves the joystick. A rule with `shot`, `set` or `end` takes a picture, writes memory or ends the run when its condition becomes true; `watch` reports variables with their range, and `bothStandards: true` checks PAL and NTSC. Syntax and a complete example: `c64://help/c64_program#run_and_check`. <!-- A:TOOL-107 -->
6. To drive the game step by step use `c64_input` (`op: "joystick"` or `op: "key"`) and verify with `c64_memory` (`op: "read"`, `op: "read_screen"`, `op: "wait_for_text"`) and `c64_graphics` with `op: "capture_frame"` and `format: "png"`.
   Arguments of the joystick, and how to check sound: `#input-and-sound`.
7. Read the section for the step when you reach it:

| Step | Read |
|---|---|
| Crash on hardware, cycle counts, missed frames | `c64://gamedev/workflow#1` |
| Repeatable test with input and assertions (`c64_test`) | `c64://gamedev/workflow#2` and `c64://gamedev/test-hook` |
| Test one routine, random playtest, lint | `c64://gamedev/workflow#3` |
| Music and sound effects | `c64://gamedev/workflow#4` |
| Turbo, REU, Command Interface, more SIDs, video standard (modern) | `c64://gamedev/workflow#5` |
| Compiler, cruncher, loader or converter; PRG, D64, CRT | `c64://gamedev/tools`; `c64://gamedev/toolchain` |
| Network play, high scores | `c64://ultimate/networking` |
| Sampled audio, pictures or animation from USB or SD | `c64://ultimate/streaming` |

8. Finish on the target: `#finish-on-the-target`.
9. For a single question use `c64_rag` with `op: "docs"` or `op: "asm"` instead of reading a document again.

## Validation

1. The game starts from reset on the chosen backend and a captured frame shows the expected screen.
2. Input changes game state, checked through a `c64_test` scenario on VICE, `c64_memory` reads or a second frame capture.
3. Modern features are verified on `c64u`; VICE does not model turbo timing, UCI or REU DMA cost.
4. Report assembler or build diagnostics directly if they fail.

## Safety

- Do not change Ultimate configuration (turbo, REU, Command Interface) beyond what the game needs, and say which items were changed.
- Confirm before reset, reboot or power operations that interrupt other work on the device.
- Port 64 writes and modem settings change another device's state: name the target device and get confirmation first. After tests restore `ACIA (6551) Mapping`, `Loop Delay` and `Set Socket Opt TCP_NODELAY`, and recommend `Network Password` for any networked game.
- Respect the host file path roots described in `AGENTS.md` for PRG and snapshot paths.

## Escalation

- Switch to `.github/skills/assembly-program/SKILL.md` for isolated routines that are not part of a game.
- Switch to `.github/skills/software-launch/SKILL.md` to run existing games rather than develop one.
- Switch to `.github/skills/sid-music/SKILL.md` or `.github/skills/graphics-demo/SKILL.md` for stand-alone music or graphics work.
- For a game's music and sound effects, follow the game developer walkthrough of `.github/skills/sid-music/SKILL.md` (`c64://skills/sid-music`).

## Input and sound

Joystick input needs `port` (1 or 2), `controls` (a list of directions and fire) and `action`: `"tap"` (press, then release after `durationMs`, default 80 ms), `"press"` (hold until a `"release"` call) or `"release"`. On VICE use port 2 and test bits 0 to 4 only (`c64://gamedev/test-hook`). <!-- A:GDEV-619 -->
On VICE a tap lasts whole frames of C64 time at any speed, and the result gives them as `frames`. <!-- A:GDEV-619b -->
Without a window VICE runs in warp mode, so the game plays on for many frames between two calls; test timed play with `c64_test` (`c64://gamedev/workflow#2`).
Check sound on `c64u` with `c64_sound` `op: "capture_samples"` while the effect plays: `count` is in stereo sample pairs, at most 65536 (about 1.37 s). The u2 profile and VICE have no audio stream; there, check the program's sound state with `c64_memory` reads. <!-- A:GDEV-620 -->

## One source file

`upload_run_asm` writes one PRG from the lowest to the highest `* =` origin and fills the gaps with zeros, so keep code and data close together. Put sprite data in the VIC bank in use, outside `$1000-$1FFF` in banks 0 and 2, where the VIC sees the character ROM (`c64://gamedev/architecture`); `$2000` after code at `$0810` is a common choice. <!-- A:GDEV-621 -->

## Animated art

Draw it, do not write converters or frame bytes: `c64_graphics {op:"convert_sprites", outputDir:"art", name:"hero", pixels:"a:\n....11\n..11..11\n\nb = a:\n2: .11..11\n\nanim walk: a b @8"}` gives `hero.inc` with the frames, `hero_step` and its tables. In the program, once per video frame: `ldx #hero_anim_walk`, `jsr hero_step`, `sta $07f8`. Animated water or fire is `convert_tiles` with an `anim` line and `jsr <name>_animate` once per frame; the notation is in `c64://skills/graphics-demo`.

## Finish on the target

- Modern target: the game must detect each Ultimate feature and print a clear message when it is missing. Switch with `c64_select_backend` to `c64u`, run, and capture a frame. Parts that a document marks as not verified on hardware need a test on `c64u` before they ship.
- Authentic target: use none of the Ultimate features, count cycles at 1 MHz, and finish on VICE `x64sc` timing before any hardware run.
