---
name: assembly-program
description: Use for programs in 6502 assembly or C other than games, such as a routine, tool, disk utility, text adventure, demo, intro, network client, cartridge or multi-part disk, and for raster, sprite, IRQ, SID or VIC code.
---

## Intent

Use this skill for programs in assembly or C and for register work, IRQ handlers and hardware-timed code. Games go to `.github/skills/game-development/SKILL.md`.

## Choose the recipe and the build tool

Read the row of the request before writing code; the documents hold tested code.

| Program | Read first |
|---|---|
| Tool, text input or output, text adventure | `c64://assembly/recipes`; for a text adventure also `c64://gamedev/genres-world#4` |
| Program that loads, saves or lists files, disk utility | `c64://drive/spec#files-in-a-program`; to rename, copy or delete files also `#dos-2-6-commands` |
| Demo, intro, raster effect, scroller, music in the background | `c64://gamedev/techniques#1,3,6` |
| Terminal, network client | `c64://ultimate/networking`, then `c64://ultimate/uci`; it runs only on an Ultimate, VICE has no UCI | <!-- A:TCH-034 -->
| Program in C | `c64://gamedev/toolchain#complete-c-program`; `#1` for compiler options, memory regions or another compiler |
| Cartridge, D64 with several files or parts | `c64://gamedev/toolchain#4`; code to load the next part: `c64://drive/spec#load-the-next-part` |

Build: one assembly file goes to `upload_run_asm` (steps below). To save that file as PRG or put it on a disk or cartridge: `c64_disk` `op: "build_image"` with `"path": "tool.prg"` (or `.d64`, `.crt`) and `"files": [{"path": "tool.asm"}]`. <!-- A:TOOL-973b -->
Use `c64_project` for several source files, binary data, another assembler or C: `op: "init"` (`dir`, `name`, `toolchain`: `"64tass"`, or `"oscar64"` for C), `op: "build"`, then `c64_program` `op: "run_prg"` with the returned `prgPath`, `location: "host"` and `symbolsFile`. <!-- A:GDEV-612 -->

## Execution

1. Read more only when the program needs it: `c64://memory/map` or `c64://memory/zero-page-and-workspace` to place code and data, `c64://assembly/6510-spec#cycle-and-opcode-tables` for exact cycles, the `c64://ultimate/*` document of a feature that only an Ultimate has. `c64_rag` with `op: "asm"` finds a single passage.
2. Write the source with labels and one place for all addresses, then call `c64_program` `op: "upload_run_asm"`. It lists every assembly error with its line. For a source that you will change and run again, write it to a file and pass `path` instead of `program`. <!-- A:TOOL-712b -->
   To know an address, the bytes of a label or the cycles of a loop, add `listing: "label,120-140"`: the result has only these lines, and names the files with the PRG, its labels and the whole listing. <!-- A:TOOL-996 -->
   Text that the program writes to screen RAM: `!scr "hello"` in lower case; the other directives are in `c64://assembly/6510-spec#minimal-directives`. <!-- A:CPU-046 --> In a 64tass project: capitals after `.enc "screen"`. <!-- A:TCH-002c -->
   With `verify: true` a program that shows nothing on the screen and does not return ends in an error with `undecided: true`. That is not a sign of a crash: read one of its variables or take a screenshot. <!-- A:TOOL-714c --> Code cannot start under a ROM: begin below `$A000` or at `$C000-$CFFF`, change `$01`, then jump. <!-- A:TOOL-714e -->
3. To run with turbo, REU, Command Interface, more SIDs or a video standard on an Ultimate, pass a `machine` profile to `c64_program` `run_prg`. `upload_run_asm` takes no `machine` profile: write a PRG file with `c64_disk` `build_image` and start that. <!-- A:TOOL-105 -->
4. When the program crashes, hangs or gives a wrong result on VICE: `c64_debug` with `op: "diagnose"`; next steps in `c64://skills/memory-debug`, step 5. <!-- A:TOOL-960 -->

## Validation

On VICE check the program after each change with one call: `c64_program` `op: "run_and_check"` with `path` (source, PRG or project folder) and a `script` of inputs and expectations builds and starts the program on VICE and runs 500 frames without a gap. The first line of the report says what became of the program: its main loop runs to the end, or it hangs, crashed or ended. `Fault` is what is wrong in every program: a crash, a hang, an unmet expectation. The lines below it are measured (late passes, objects that are changed while the beam draws them, uneven motion, notes beside the scale, stray stores) with label and line; decide whether you want them. One image shows the pictures. <!-- A:TOOL-110 -->
A step with `type`, such as `{type: "Bach{RETURN}"}`, gives each key when the program asks for one, so no key is lost while the program works. <!-- A:TOOL-108 -->
For a menu, typed input or files, `cases` plays several scripts in one call, each in a machine that was just switched on and with its own copy of a disk; `disk` starts a case with files, with the disk of an earlier case, or with a full, write protected or missing disk, and `expectFiles` checks the files at the end. Arguments and an example: `c64://help/c64_program#run_and_check`. <!-- A:TOOL-109 -->
A test that can be repeated: `c64_test`, `op: "run_scenario"` for input and checks per frame (`c64://gamedev/workflow#2`) and `op: "unit"` for one routine (`#3`).
Check visible output with `c64_memory` `op: "read_screen"` or `c64_graphics` `op: "capture_frame"`, and code, vectors or registers with `c64_memory` `op: "read"`.

## Safety

- Confirm before invasive recovery actions such as reset or reboot.
- Pause and resume the machine around manual memory patching when the workflow requires it.

## Escalation

- Switch to `.github/skills/basic-program/SKILL.md` when the task is better served by a high-level loader or a simple BASIC program.
