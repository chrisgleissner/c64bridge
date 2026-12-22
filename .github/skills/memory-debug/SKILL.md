---
name: memory-debug
description: Use when the user wants to read, search, compare, patch, disassemble or save C64 memory, read the screen, or wait for on-screen text.
---

## Intent

Use this skill for RAM inspection, screen reads, polling for output, and carefully scoped memory writes.

## Inputs

- Address range or text pattern to inspect.
- Whether the operation is read-only or mutating.
- Any expectation about program state before or after the change.

## Execution

1. For direct memory inspection, use `c64_memory` with `op: "read"`.
   A read shows what the CPU sees: `$A000-$BFFF` and `$E000-$FFFF` return ROM while it is banked in. On VICE pass `bank: "ram"` for the RAM below it, or `bank: "io"` for the chip registers; the Ultimate has no `bank`. <!-- A:TOOL-760b -->
   Pass `format: "dump"` for a 16-bytes-per-line listing with addresses and a PETSCII column; the default `"hex"` returns one hex string. <!-- A:TOOL-037 -->
2. For screen output, use `c64_memory` with `op: "read_screen"`. To see the BASIC program in memory as text, use `op: "list_basic"`.
3. To wait for on-screen text, use `c64_memory` with `op: "wait_for_text"`. To wait for a memory value, a screen change or a VICE checkpoint, use `op: "wait_until"` instead of reading in a loop. `timeoutMs` is required; a timeout is a normal result with `met: false`. <!-- A:TOOL-103 -->
   Example: `{"op":"wait_until","condition":{"type":"masked","address":"$D012","mask":128,"value":128},"timeoutMs":10000,"includeIo":true}` (`includeIo` is needed on Ultimate hardware for `$D000-$DFFF`). Condition types: `equals`, `not_equals`, `masked`, `range`, `threshold`, `changed`, `screen_text`, `screen_changed`, `checkpoint` (VICE only). A call that runs longer than the inline window can continue as a background task; see `system-control`. <!-- A:TOOL-103 -->
4. For writes, use `c64_memory` with `op: "write"` only after confirming the target range and side effects.
5. When a program crashed, hangs or shows a black screen on VICE, use `c64_debug` with `op: "diagnose"` before reading memory by hand. Pass `codeRange: {"start": ..., "end": ...}` (addresses or loaded labels) to detect a PC in data, and `frameCounter` for a 16-bit counter the program increments.
   Verdicts: `jam` (JAM opcode, halted until reset), `pc_outside_code` (every sample outside `codeRange`, or, without `codeRange`, outside every project segment and not in banked-in BASIC or KERNAL ROM; without `codeRange` and without a started `c64_project` program this verdict is never given; the note names the caller. With `codeRange`, a healthy program that is in ROM or an interrupt handler at every frame boundary gets it too; a changing `frameCounter` adds a note that the program still runs), `stack_low` (SP below `$10`), `stuck_pc` (the PC was the same in every sample; the note shows the instruction. VICE takes samples at frame boundaries, so an intentional wait loop can look the same: pass `frameCounter`, and a counter that changes gives `running`), `running` (none of these). The operation leaves a running CPU running and a paused CPU paused; a paused CPU gets one sample and cannot report `stuck_pc`. On VICE 3.10 the report adds `history`, the last `history` executed instructions (default 16, 0 turns it off) with address, symbol, instruction, registers and cycle count; VICE 3.9 has no CPU history, and a note says so. <!-- A:TOOL-101 A:TOOL-102 -->
   The Ultimate REST API has no CPU register read (the only register endpoint is the U64 debug register), so on a C64U/U64 or U2 `diagnose` pauses the machine, reads memory, decodes the program's `crash_record` block (label `crash_record`, or pass `crashRecord`) and resumes. Verdict `recorded_crash` names the reason (BRK, NMI, watchdog) and the PC; `no_record` means the block is missing or holds reason 0, or that neither `crashRecord` nor a `crash_record` label was given (then no memory is read). The same checks on the stack and the PC can give `jam`, `pc_outside_code` or `stack_low` on hardware; `stuck_pc` and `running` do not occur there. The record must not overlap `$D000-$DFFF` (a validation error). Read `c64://gamedev/crash-record` for the block layout and a fixture to include in the game. <!-- A:TOOL-101 -->
6. To measure raster time, make the routine write a marker colour to `$D020` at entry and the idle colour at exit, then use `c64_debug` with `op: "profile_border"`, `markers: [{"name": "music", "color": 2}]` and `idleColor` (VICE with a running CPU, or the video stream on `c64u`). `lines` is the longest contiguous run of picture rows in the marker colour (`splitFrames` counts frames with further runs) and `approxCycles` multiplies it by 63 (PAL) or 65 (NTSC) without subtracting bad lines. `overrun: true` means the colour reached the first or last visible row, so the real duration can be longer than reported. Time spent outside the visible picture is not measured. <!-- A:TOOL-100 -->

Artifact memory snapshots are limited to 256 ranges and 2 MiB aggregate raw data. <!-- A:TOOL-104 -->
Write addresses as `$0400` or `0x0400`; a bare `0400` or `C000` is rejected as ambiguous. <!-- A:TOOL-678 -->
Host exports follow the [host path restrictions](../../../doc/hardening-behavior.md).

## Validation

1. Re-read the same memory range after every write.
2. Summarize the before and after state when patching memory.

## Safety

- Warn before writes in I/O or ROM-adjacent regions.
- Use pause and resume workflows when live execution makes writes risky.
