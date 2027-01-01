---
name: memory-debug
description: Use when the user wants to read, search, compare, patch, disassemble or save C64 memory, read the screen, wait for on-screen text, or find out why a program crashes, hangs or misbehaves.
---

## Intent

Use this skill for RAM inspection, screen reads, polling for output, debugging a running program, and carefully scoped memory writes.

## Inputs

- Address range or text pattern to inspect.
- Whether the operation is read-only or mutating.
- Any expectation about program state before or after the change.

## Execution

1. For direct memory inspection, use `c64_memory` with `op: "read"`.
   A read shows what the CPU sees: `$A000-$BFFF` and `$E000-$FFFF` return ROM while it is banked in. On VICE pass `bank: "ram"` for the RAM below it, or `bank: "io"` for the chip registers; the Ultimate has no `bank`. <!-- A:TOOL-760b -->
   Pass `format: "dump"` for a 16-bytes-per-line listing with addresses and a PETSCII column; the default `"hex"` returns one hex string. <!-- A:TOOL-037 -->
2. For screen output, use `c64_memory` with `op: "read_screen"`. To see the BASIC program in memory as text, use `op: "list_basic"`.
3. To wait for on-screen text, use `c64_memory` with `op: "wait_for_text"`. To wait for a memory value, a screen change or a VICE checkpoint, use `op: "wait_until"` instead of reading in a loop (`#conditions-of-wait-until`). `timeoutMs` is required; a timeout is a normal result with `met: false`. <!-- A:TOOL-103 -->
4. For writes, use `c64_memory` with `op: "write"` only after confirming the target range and side effects.
   To find where a running program keeps a value (lives, score, position), use `op: "find_variable"`: `test: "start"` (or the value it has now), then after each change in the program `lower`, `higher`, `changed`, `equal` or the exact value, until few `candidates` are left. Each round compares with the round before. A label from step 5 is quicker when you have the source. <!-- A:TOOL-969 -->
5. When a program crashes, hangs or shows the wrong thing on VICE, use `c64_debug` before reading memory by hand. Load the program with `upload_run_asm` or a `symbolsFile`, so that results name labels. Start with `op: "diagnose"`; it reads the last 8192 executed instructions (VICE 3.10) in one short stop and lists `faults`, each with the instruction that causes it. <!-- A:TOOL-960 -->

   | Symptom | First call | Next call |
   | --- | --- | --- |
   | Crash, hang, black screen, BASIC error | `diagnose` | `try_run` with the corrected instruction in `set` |
   | The program ended, returned to READY or gave a wrong result | `try_run` with `address` of its entry | `trace` with `entry` |
   | A fault now and then, or without a crash, in a program that you can start again | `c64_program` `run_and_check` with a `script` that leads to it | `trace` with the address that the report names |
   | Something overwrites a variable, or its value is wrong | `trace` with `address`: finds which instruction stores to it | `create_checkpoint` with `operations: {"store": true}`, `condition` and `waitMs` |
   | A routine gives a wrong result | `try_run` with `address` and `regs: "A=5 X=$10"` | the same call with a patch in `set` |
   | Something happens only in one case | `create_checkpoint` with `condition: "A == 0 && @lives < 3"` and `waitMs` | `step`, `step_return` |
   | A raster effect on the wrong line, or one that flickers | `trace` with `address: "irq1,irq2"` and `access: "execute"` | `trace` with `address: "$D020,$D021"` |
   | Too slow, flicker, missed frames | `profile_frame` | `profile_frame` with `frameClock` for statistics |

   `diagnose` sees one or two frames of a game; `run_and_check` looks for the same patterns in the whole run, in up to 7 parts of 16384 instructions that leave out the waiting for the next frame. <!-- A:TOOL-111 -->
   What the results mean: `#results-of-the-debugger`; on an Ultimate, where `diagnose` reads the `crash_record` of the program: `#crash-on-an-ultimate`.
6. To measure raster time on VICE use `profile_frame`; with a marker colour, also on a C64U: `#raster-time-with-the-border-colour`.

## Validation

1. Re-read the same memory range after every write.
2. Summarize the before and after state when patching memory.

## Safety

- Warn before writes in I/O or ROM-adjacent regions.
- Use pause and resume workflows when live execution makes writes risky.

## Conditions of wait_until

Example: `{"op":"wait_until","condition":{"type":"masked","address":"$D012","mask":128,"value":128},"timeoutMs":10000,"includeIo":true}` (`includeIo` is needed on Ultimate hardware for `$D000-$DFFF`). Condition types: `equals`, `not_equals`, `masked`, `range`, `threshold`, `changed`, `screen_text`, `screen_changed`, `checkpoint` (VICE only); a `threshold` has `comparison` (`gt`, `gte`, `lt`, `lte`), `value` and `width` (1, 2 or 4 bytes, default 1). <!-- A:TOOL-561b --> A call that runs longer than the inline window can continue as a background task; see `system-control`. <!-- A:TOOL-103 -->

## Results of the debugger

`trace` groups the accesses of the running program by instruction, with values, caller and raster line. The program is stopped at each hit, so it runs slower in real time, but its own timing does not change. `entry` starts a routine or the program first. <!-- A:TOOL-961 -->
For several addresses, for execute hits and for the registers `$D000-$D02E`, `trace` lists in `perFrame` each hit of a frame in raster order: `1x line 50 cycle 38-42: irq` came once per frame, between cycles 38 and 42 (counted from 0) over all frames, so it has 4 cycles of jitter. <!-- A:TOOL-961b -->
`try_run` calls a routine (or, without `address`, lets the program run on for `frames`), reports in `writes` what each instruction stored (count, address range, values), registers, cycles and faults, and puts back the whole machine: memory, CPU, VIC, SID, CIA timers, raster position, drive 8 and the mounted disk image; `state` names a disk that keeps what the trial wrote. A trial of the program's entry starts as after RUN, with the program loaded again. A trial ends early when the program returns, crashes or reaches its idle loop; disk access needs `frames: 1500`. `keep: true` keeps the changes, also those of `set`. <!-- A:TOOL-962d -->
Conditions know `A X Y SP PC FL RL CY`, labels and `@address` for a byte in memory; `&&` binds weaker than comparisons, as in C, and numbers without `$` are decimal. <!-- A:TOOL-963 -->
`faults` are patterns found in the recorded instructions: read `seen` for how much was checked, and check the named instruction before you change it. `running` means that no pattern matched, not that the program is right; compare with the screen. <!-- A:TOOL-964 -->
Verdicts on VICE: `jam`, `pc_outside_code` (with `codeRange` or a built project), `stack_low`, `fault_found`, `ended` (the program jumps to itself), `stopped_at_checkpoint`, `not_running` (BASIC waits for a key) and `running`. Checkpoints stay after a program start; the result of the start lists them in `activeCheckpoints`. <!-- A:TOOL-965 -->
A program that loads or saves on VICE is not disturbed by `read_screen`, `wait_for_text`, `wait_until`, `op: "read"` in any range, `diagnose` or `list_drives`. <!-- A:TOOL-975 -->

## Crash on an Ultimate

The Ultimate REST API has no CPU register read (the only register endpoint is the U64 debug register), so on a C64U/U64 or U2 `diagnose` pauses the machine, reads memory, decodes the program's `crash_record` block (label `crash_record`, or pass `crashRecord`) and resumes. Verdict `recorded_crash` names the reason (BRK, NMI, watchdog) and the PC; `no_record` means the block is missing or holds reason 0, or that neither `crashRecord` nor a `crash_record` label was given (then no memory is read). The same checks on the stack and the PC can give `jam`, `pc_outside_code` or `stack_low` on hardware; The other verdicts do not occur there. The record must not overlap `$D000-$DFFF` (a validation error). Read `c64://gamedev/crash-record` for the block layout and a fixture to include in the game. <!-- A:TOOL-101 -->

## Raster time with the border colour

To measure raster time, make the routine write a marker colour to `$D020` at entry and the idle colour at exit, then use `c64_debug` with `op: "profile_border"`, `markers: [{"name": "music", "color": 2}]` and `idleColor` (VICE with a running CPU, or the video stream on `c64u`). `lines` is the longest contiguous run of picture rows in the marker colour (`splitFrames` counts frames with further runs) and `approxCycles` multiplies it by 63 (PAL) or 65 (NTSC) without subtracting bad lines. `overrun: true` means the colour reached the first or last visible row, so the real duration can be longer than reported. Time spent outside the visible picture is not measured. <!-- A:TOOL-100 -->

## Limits

Artifact memory snapshots are limited to 256 ranges and 2 MiB aggregate raw data. <!-- A:TOOL-104 -->
Write addresses as `$0400` or `0x0400`; a bare `0400` or `C000` is rejected as ambiguous. <!-- A:TOOL-678 -->
Host files must lie in the working directory, `~/.c64bridge` or the temp directory; `C64BRIDGE_ALLOWED_DIRS` adds directories. <!-- A:TOOL-014 -->
