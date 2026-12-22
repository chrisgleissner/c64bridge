---
name: software-launch
description: Use when the user wants to run existing C64 software (a PRG, CRT cartridge or disk image) rather than a newly written program.
---

## Intent

Use this skill for existing PRG, CRT, or disk-image based software rather than newly authored programs.

## Inputs

- Media type: PRG, CRT, or disk image.
- File path or image path.
- Target backend and any drive-slot requirement.

## Execution

1. Confirm connectivity before launch when the environment looks uncertain.
2. For loose files, use `c64_program` with `op: "run_prg"` or `op: "run_crt"`. `load_prg` loads a PRG without running it on C64U, U2 and VICE (on VICE the path is a host-local file). Both `run_prg` and `load_prg` stop the program that is running; on VICE they send a CPU reset (reset type 0, not a power cycle) first: the KERNAL reinitializes the vectors, BASIC pointers and screen, but RAM is not cleared. Warn the user before using them on a session that matters. <!-- A:TOOL-096 -->
   On VICE `run_crt` takes a host-local CRT file and power-cycles the machine; the cartridge stays attached until the next program start, disk mount or reset. <!-- A:TOOL-031 -->
   On a U2 plugged into a C64U/U64, set the host's Cartridge Preference to External (with Auto the runners fail, see below); set it with `c64_config` on the host's C64U backend, because c64bridge does not change it. <!-- A:TOOL-008 -->
   With Auto, a U2+L in the C64U's cartridge port and the C64U 1.2.1 host: `run_prg` and `load_prg` answered 500 "Internal Error" and nothing ran (measured); `run_crt` and a U64 host were not tried. <!-- A:TOOL-009 -->
3. For disk images, use `.github/skills/drive-manager/SKILL.md` to mount the image first, then launch the correct program. On VICE the mount has already loaded the first program: type `RUN` with `c64_input` `op: "write_text"`.
4. Use `c64_disk` with `op: "find_and_run"` when the user needs discovery inside an image.

## Validation

1. Use `c64_memory` with `op: "read_screen"` after launch when visible output is expected.
2. Summarize the loaded media, backend, and observed first-run state.

## Safety

- Confirm target drive slot before mutating disk state.
- Warn before power or reset actions that would interrupt the launch flow.
