---
name: assembly-program
description: Use for programs in 6502 assembly or C other than games, such as a routine, tool, disk utility, text adventure, demo, intro, network client, cartridge or multi-part disk, and for raster, sprite, IRQ, SID or VIC code.
---

## Intent

Use this skill for programs in assembly or C and for register work, IRQ handlers and hardware-timed code. Games go to `.github/skills/game-development/SKILL.md`.

## Inputs

- Hardware focus: VIC-II, SID, CIA, or mixed.
- Memory layout constraints, zero-page usage, and interrupt ownership.
- Validation target: screen state, memory state, or register state.

## Choose the recipe and the build tool

Read the row of the request before writing code; the documents hold tested code.

| Program | Read first |
|---|---|
| Tool, text input or output, text adventure | `c64://assembly/recipes`; for a text adventure also `c64://gamedev/genres-world`, section 4 |
| Program that loads, saves or lists files, disk utility | `c64://drive/spec` |
| Demo, intro, raster effect, scroller, music in the background | `c64://gamedev/techniques`, sections 1, 3 and 6 |
| Terminal, network client | `c64://ultimate/networking`, then `c64://ultimate/uci`; it runs only on an Ultimate, VICE has no UCI | <!-- A:TCH-034 -->
| Program in C | `c64://gamedev/toolchain`, section 1 |
| Cartridge, D64 with several files or parts | `c64://gamedev/toolchain`, section 4; code to load the next part: `c64://drive/spec` |

Build: one assembly file goes to `upload_run_asm` (steps below). Use `c64_project` for several source files, binary data, C, or a PRG file to hand over or to package as D64 or CRT: `op: "init"` (`dir`, `name`, `toolchain`: `"64tass"`, or `"oscar64"` for C), `op: "build"`, then `c64_program` `op: "run_prg"` with the returned `prgPath`, `location: "host"` and `symbolsFile`. <!-- A:GDEV-612 -->

## Execution

1. Clarify which hardware blocks and memory ranges the routine may touch.
2. Consult `c64://assembly/6510-spec`, `c64://memory/map`, and any hardware-specific resource that applies. For Ultimate-only features (Ultimate Command Interface, REU, turbo, sampler) also read `c64://ultimate/hardware` and the matching `c64://ultimate/*` resource first; `c64_program` `run_prg` takes a `machine` profile (turbo, REU, Command Interface, SIDs, video standard) that sets them for the run on an Ultimate backend. <!-- A:TOOL-105 -->
3. Use `c64_rag` with `op: "asm"` when targeted timing tables or code examples are needed.
4. Generate assembly source with explicit labels and memory usage.
5. Execute with `c64_program` using `op: "upload_run_asm"`. For a source that you will change and run again, write it to a file and pass `path` instead of `program`. <!-- A:TOOL-712b --> `upload_run_asm` takes no `machine` profile: to run with one, assemble to a PRG file and start it with `run_prg` and `machine`.
   With `verify: true` a program that shows nothing on the screen and does not return ends in an error with `undecided: true`. That is not a sign of a crash: read one of its variables or take a screenshot. <!-- A:TOOL-714c --> Code cannot start under a ROM: begin below `$A000` or at `$C000-$CFFF`, change `$01`, then jump. <!-- A:TOOL-714e -->

6. When the program crashes, hangs or gives a wrong result on VICE: `c64_debug` with `op: "diagnose"`; next steps in `c64://skills/memory-debug`, step 5. <!-- A:TOOL-960 -->

## Validation

1. Use `c64_memory` with `op: "read"` for installed code, vectors, or register checks.
2. Use `c64_memory` with `op: "read_screen"` when the routine produces visible output.
3. Report assembler diagnostics directly if compilation fails.

## Safety

- Confirm before invasive recovery actions such as reset or reboot.
- Pause and resume the machine around manual memory patching when the workflow requires it.

## Escalation

- Switch to `.github/skills/basic-program/SKILL.md` when the task is better served by a high-level loader or a simple BASIC program.
