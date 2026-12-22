---
name: basic-program
description: Use when the user wants a custom Commodore BASIC v2 program written, uploaded and run, including output checks and BASIC listing or debugging.
---

## Intent

Use this skill when the user needs a custom BASIC program rather than a one-call demo.

## Inputs

- Desired behavior, inputs, and expected output.
- Target backend or backend preference.
- Whether current machine state must be preserved.

## Execution

1. If the request is only a hello-world, greeting, or smoke test, delegate to `.github/skills/hello-world/SKILL.md` instead of generating bespoke BASIC.
2. Clarify missing requirements before generating code when the request is not already specific enough to execute.
3. For a question of syntax read one section of `c64://basic/spec`: `#3` variables, `#6` commands and functions, `#11` games.
   For a program that you will change and run again, write the source to a text file and pass `path` instead of `program`; each run then costs one short call. <!-- A:TOOL-712b -->
   A program that reads or writes files, lists the directory or sends drive commands: copy the tested code of `c64://drive/spec#files-in-a-program`; the drive commands are in `c64://drive/spec#dos-2-6-commands`.
4. Generate uppercase, line-numbered BASIC with every keyword written in full. `upload_run_basic` tokenizes on the host: it expands only `?` (as `PRINT`), not SHIFT abbreviations such as `gO`, and it does not enforce the 80-character limit of the screen editor. <!-- A:BAS-063 --> Keep each line, `DATA` lines too, at or below 250 bytes after tokenizing; a longer one is rejected because the ROM hangs on it. <!-- A:BAS-063b --> Without `verify: true`, `upload_run_basic` types RUN and observes nothing. With `verify: true` it polls the screen for the end of the program or a BASIC error (`C64BRIDGE_POLL_MAX_MS`, default 2000 ms), repairs a missing closing quote or parenthesis on a failing line and runs the program again once, reporting the rewritten lines; pass `autoFix: false` for programs with side effects. <!-- A:TOOL-032 --> `running: true` means no error and no end within that time. An error with `undecided: true` means that the evidence did not show whether the program ran; look at the screen before you change the program. <!-- A:TOOL-714c --> For a program with `SYS` or `USR`, `verified: false` with `undecided: true` means that only `READY.` was left on a cleared screen: check that the machine code ends with `RTS`. <!-- A:TOOL-714i --> A string cannot show letters in both cases as typed (`c64://basic/pitfalls`). <!-- A:BAS-077 -->
5. When running visible VICE BASIC manually, do not immediately follow the run with `read_screen` or `wait_for_text` unless the user explicitly asks for machine verification after the visible output has rendered.
6. Use `c64_rag` with `op: "basic"` only when targeted BASIC examples are needed.
7. To hand the program over as a file or on a disk: `c64_disk` `op: "build_image"` with `"path": "menu.prg"` or `"menu.d64"` and `"files": [{"path": "menu.bas"}]`; it tokenizes the source. <!-- A:TOOL-973b -->
8. When the program crashes, hangs or gives a wrong result on VICE: `c64_debug` with `op: "diagnose"`; next steps in `c64://skills/memory-debug`, step 5. <!-- A:TOOL-960 -->

## Validation

1. For normal non-visual runs, pass `verify: true` or call `c64_memory` with `op: "read_screen"` after execution.
   On Ultimate hardware, a program printing to device 4 can hang if the screen or memory is read meanwhile: omit `verify` and read the screen once after it ends. <!-- A:ULT-187 -->
2. For visible VICE runs, prefer user-visible confirmation first and only do monitor-based reads after the screen has clearly rendered or when the user asks for explicit verification.
3. Use `c64_memory` with `op: "read"` around the BASIC program area only when tokenization or memory placement needs verification.
4. Summarize expected versus observed output.

## Safety

- Confirm before reset, reboot, or other disruptive recovery actions.
- Preserve existing machine state when the user requests it.

## Escalation

- Switch to `.github/skills/assembly-program/SKILL.md` when performance, raster timing, or direct register control becomes the primary need.

## VICE window

For VICE-backed local runs, assume the user sees a real visible emulator window unless `VICE_VISIBLE=false`, `visible: false` in the `vice` profile, `FORCE_XVFB=1` or the lack of a graphical session forces headless operation. A headless VICE has no window at all, except with `FORCE_XVFB=1`, which gives it one on Xvfb. Precedence: `FORCE_XVFB=1` wins over everything else (also over `DISABLE_XVFB=1`); `DISABLE_XVFB=1` keeps the window on the current display for `visible: false` and for a missing graphical session; `VICE_VISIBLE` in the environment overrides `visible` in the profile (`VICE_VISIBLE=true` makes a profile `visible: false` visible); `VICE_HEADLESS=1` bypasses this choice. <!-- A:TOOL-998 -->
