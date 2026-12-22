---
name: assembly-program
description: Use when the user wants a custom 6502/6510 assembly routine assembled, run and verified on the C64 (raster, sprites, IRQs, SID or VIC code written in assembly).
---

## Intent

Use this skill for custom assembly routines, register work, IRQ handlers, and hardware-timed code.

## Inputs

- Hardware focus: VIC-II, SID, CIA, or mixed.
- Memory layout constraints, zero-page usage, and interrupt ownership.
- Validation target: screen state, memory state, or register state.

## Execution

1. Clarify which hardware blocks and memory ranges the routine may touch.
2. Consult `c64://assembly/6510-spec`, `c64://memory/map`, and any hardware-specific resource that applies. For Ultimate-only features (Ultimate Command Interface, REU, turbo, sampler) also read `c64://ultimate/hardware` and the matching `c64://ultimate/*` resource first; `c64_program` `run_prg` takes a `machine` profile (turbo, REU, Command Interface, SIDs, video standard) that sets them for the run on an Ultimate backend. <!-- A:TOOL-105 -->
3. Use `c64_rag` with `op: "asm"` when targeted timing tables or code examples are needed.
4. Generate assembly source with explicit labels and memory usage.
5. Execute with `c64_program` using `op: "upload_run_asm"`. `upload_run_asm` takes no `machine` profile: to run with one, assemble to a PRG file and start it with `run_prg` and `machine`.
   With `verify: true` a program that shows nothing on the screen and does not return ends in an error with `undecided: true`. That is not a sign of a crash: read one of its variables or take a screenshot. <!-- A:TOOL-714c --> Code cannot start under a ROM: begin below `$A000` or at `$C000-$CFFF`, change `$01`, then jump. <!-- A:TOOL-714e -->

## Validation

1. Use `c64_memory` with `op: "read"` for installed code, vectors, or register checks.
2. Use `c64_memory` with `op: "read_screen"` when the routine produces visible output.
3. Report assembler diagnostics directly if compilation fails.

## Safety

- Confirm before invasive recovery actions such as reset or reboot.
- Pause and resume the machine around manual memory patching when the workflow requires it.

## Escalation

- Switch to `.github/skills/basic-program/SKILL.md` when the task is better served by a high-level loader or a simple BASIC program.
