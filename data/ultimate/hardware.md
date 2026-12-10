# Ultimate Devices: Hardware Features Visible to a C64 Program

**Summary:** Ultimate 64 (U64), Ultimate 64 Elite (MK1), Ultimate 64 Elite II and C64 Ultimate (C64U) are C64s implemented in an FPGA. <!-- A:ULT-002 -->
Built into their FPGA design are a CPU turbo, two UltiSIDs (FPGA SID emulations) next to two sockets for optional real SID chips, an REU emulation, a command interface (UCI), a 6551 ACIA emulation, UDP data streams and a runtime palette; the Ultimate Audio sampler is an optional part of the FPGA build that the measured U64 and C64U have. <!-- A:ULT-003 -->
Turbo, REU, UCI, ACIA and the sampler mapping are off by default; a program can use each only after its setting is enabled (the sections below name the settings). <!-- A:ULT-004 -->
A stock C64 has none of them; of this list VICE emulates the REU, a SwiftLink ACIA and extra SIDs at fixed addresses (section "VICE versus an Ultimate"), so a program detects each feature and falls back. <!-- A:ULT-005 -->
Upic is a software technique, not hardware (c64://ultimate/upic).
Ultimate II, II+ and II+L (U2 family) are cartridges: they add an REU emulation, UCI and the ACIA to a C64, and the public U2+ and U2+L FPGA designs also contain FPGA SIDs and the sampler; they have no turbo, no video or audio stream and no palette commands. <!-- A:ULT-006 -->
**Read when:** designing or detecting turbo, SID layout, REU/UCI, Ultimate Audio sampler, streams, host REST, model-dependent code, Ultimate-only game features.

Sources. Firmware and FPGA: public GideonZ/1541ultimate master and release 3.15a (tag `v3.15a`). The top-level FPGA design of the U64 family and the C64U firmware are not public: facts that depend on them (the decode of `$D030`, `$D031`, `$D07A/$D07B`, `$D0BC`, the C64U LED registers and `Keyboard Lighting`, the C64U `Turbo Control` label, the sampler clock) are measurements. "Measured U64" = U64 (3.15a-reported), core 1.50, PAL; "measured C64U" = C64U 1.2.1, core 1.50, PAL. `ea0ec543` is a U64 Elite build of public master that reports 3.15a (c64://ultimate/uci). Dates "since YYYY-MM-DD" are the commit date in the public master; a device can run older firmware, so a program tests for the feature (UCI error `21,UNKNOWN COMMAND`) instead of checking a version.

## Models

| | U64 / U64 Elite (MK1) | U64 Elite II | C64U |
|---|---|---|---|
| Firmware build | `U64 == 1` | `U64 == 2` | `U64 == 2` in the public source; the C64U firmware itself is not public | <!-- A:ULT-007 -->
| Product string | `Ultimate 64` or `Ultimate 64 Elite` | `Ultimate 64-II` | `C64 Ultimate` (measured C64U 1.2.1; not in the public source; U64 strings not measured) | <!-- A:ULT-008 -->
| `CPU Speed` top entry | 48 MHz | 64 MHz | 64 MHz (measured C64U) | <!-- A:ULT-009 A:ULT-009b -->
| `Speaker Enable` / `Speaker Volume (SpkDat)` in store `U64 Specific Settings` | yes | no; `Speaker Enable` is in store `Speaker Mixer` | as Elite II in the public source; not verified | <!-- A:ULT-010 -->
| LED registers for programs | the firmware has `LedStrip Mode` = `Programmatic` (the same code as the Elite II is in the MK1 makefiles); separately, after a program writes `$11` to `$D037`, the bytes read at `$D200-$D203` and `$D300-$D303` stop mirroring the VIC and read `$FF`, measured with `LedStrip Mode` = `Fixed Color` (U64 `ea0ec543`); whether LEDs respond is not verified | `LedStrip Mode` = `Programmatic` makes the firmware map `$D200-$D2FF` to the LED strip (the commit that added it calls it untested); not verified on hardware | `$D200-$D3FF` after a program writes `$11` to `$D037`; the read-back switch was measured with the strip modes `Fixed Color` and `Rainbow`, and `Programmatic` keeps the firmware from animating a group (measured C64U, section "Case light and keyboard LEDs") | <!-- A:ULT-011 -->

`System Mode` (store `U64 Specific Settings`, default `NTSC`; flags from `software/u64/color_timings.cc:6-11,20-27`): <!-- A:ULT-012 -->

| Value | Cycles per line | Lines per frame (derived, not measured except PAL) | Field rate | Colour encoding |
|---|---|---|---|---|
| `PAL` | 63 | 312 | 50 Hz | PAL | <!-- A:ULT-013 -->
| `NTSC` | 65 | 263 | 60 Hz | NTSC | <!-- A:ULT-014 -->
| `PAL-60` | 65 | 263 | 60 Hz | PAL, free-running carrier | <!-- A:ULT-015 -->
| `NTSC-50` | 63 | 312 | 50 Hz | NTSC, free-running carrier | <!-- A:ULT-016 -->
| `PAL-60/L` | 65 | 263 | 60 Hz | PAL, fixed carrier-to-line ratio (281.5 carrier cycles per line; source comment "best timing match to original C64") | <!-- A:ULT-017 -->
| `NTSC-50/L` | 63 | 312 | 50 Hz | NTSC, fixed carrier-to-line ratio (228.5 carrier cycles per line; same comment) | <!-- A:ULT-018 -->

Cycles per line, field rate and encoding are flags in the firmware source; the lines per frame are those of the VIC-II type with that line length (6569: 63 cycles, 312 lines; 6567R8: 65 cycles, 263 lines). Only `PAL` was measured (19,656 cycles per frame; c64://ultimate/bench); the U64-family VIC-II core is not public. <!-- A:ULT-019 -->
A program detects line timing from the raster counter (63 or 65 cycles per line; 312 or 263 lines; c64://graphics/vic/spec), because the colour encoding does not determine it. <!-- A:ULT-020 -->

## Turbo (CPU speed)

Items in store `U64 Specific Settings`. <!-- A:ULT-021 -->
A C64 program cannot write them directly; the host uses `c64_config`, or a program sends UCI LOAD_CONFIG with a `.cfg` file (rule below). <!-- A:ULT-022 -->

| Item | Accepted values | Default |
|---|---|---|
| `Turbo Control` | `Off`, `Manual`, `U64 Turbo Registers` (public source, U64 family) or `C64U Turbo Registers` (measured C64U 1.2.1; not in the public source), `TurboEnable Bit` | `Off` | <!-- A:ULT-023 -->
| `CPU Speed` | U64 / Elite MK1: ` 1` ` 2` ` 3` ` 4` ` 5` ` 6` ` 8` `10` `12` `14` `16` `20` `24` `32` `40` `48`; Elite II / C64U: ` 1` ` 2` ` 3` ` 4` ` 6` ` 8` `10` `12` `14` `16` `20` `24` `32` `40` `48` `64` (one-digit values carry a leading space; the menu shows them with ` MHz`) | ` 1` | <!-- A:ULT-024 -->
| `Badline Timing` | `Disabled`, `Enabled` | `Enabled` | <!-- A:ULT-025 -->
| `SuperCPU Detect (D0BC)` | `Disabled`, `Enabled` | `Disabled` | <!-- A:ULT-026 -->

`Turbo Control` = `Off` disables the other three items in the menu. <!-- A:ULT-027 -->

| Turbo Control | Value the firmware writes to the core (`setCpuSpeed`, `software/u64/u64_config.cc:1696-1708`) | Effect for a program |
|---|---|---|
| `Off` | turbo enable `$00`, speed `$80` (index 0) | 1 MHz; `$D030`/`$D031` read `$FF` | <!-- A:ULT-028 -->
| `Manual` | `$00` | `CPU Speed` applies; `$D031` reads `$FF`; `$D07A`/`$D07B` have no effect (measured on the U64 and the C64 Ultimate 1.2.1) | <!-- A:ULT-029 -->
| `U64 Turbo Registers` (C64U: `C64U Turbo Registers`) | `$01` | `$D031`, `$D07A`, `$D07B` change the speed. After a reset `$D031` reads `$00` and the CPU runs at 1 MHz; `CPU Speed` is only the speed that a write to `$D07B` selects (measured U64 and C64U 1.2.1); for a switch from `Manual` without a reset see the next paragraphs | <!-- A:ULT-030 -->
| `TurboEnable Bit` | `$05` | as the registers mode, plus `$D030` bit 0 (0 = 1 MHz, 1 = selected speed) (measured on the U64 and the C64 Ultimate 1.2.1) | <!-- A:ULT-031 -->

The value columns are source; the effects come from the FPGA, whose top level is not public, so they are measurements. <!-- A:ULT-032 -->
Measured C64U 1.2.1 with `CPU Speed` = 8 MHz: the effect column holds for all four modes. In registers mode a write to `$D07B` makes `$D031` read the `CPU Speed` index (`$05`). In `TurboEnable Bit` mode `$D030` reads `$FE` after a reset; a write of `$0F` to `$D031` also sets `$D030` bit 0 and runs at the top speed; a write of `$00` to `$D030` sets `$D031` to `$00` (1 MHz), and a write of `$01` selects `CPU Speed` (`$D031` reads `$05`). <!-- A:ULT-179 -->
Not verified on any device: in `Manual` mode `$D031` reads `$FF` for the CPU and `CPU Speed` applies after the reset window (the 1 MHz hold after a start, below), and a reset in `Manual` mode does not clear a `$D031` value written earlier in a registers mode (the value reappears when a registers mode is selected without a reset). <!-- A:ULT-033 -->
In 1541ultimate firmware, `SuperCPU Detect (D0BC)` = `Enabled` adds `$02` to the value the firmware writes to the core in every mode except `Off`. <!-- A:ULT-034 -->
The firmware writes `CPU Speed` with bit 7 = 1 when `Badline Timing` is `Enabled` while `$D031` reads bit 7 = 0 in that case (measured, below): the core inverts the bit, so do not take the bit meaning from the source. <!-- A:ULT-035 -->

**Rule for a `.cfg` file (UCI LOAD_CONFIG, file-browser load, sidecar `.cfg`).** Write exactly one `Turbo Control` line and one `CPU Speed` line, each with a value from the table above for the target model. <!-- A:ULT-036 -->
The parser compares an enum value case-insensitively and ignores spaces and tabs before and after it, so `CPU Speed=4` and `CPU Speed= 4` both select ` 4`, while `CPU Speed=4 MHz` is invalid. <!-- A:ULT-037 -->
A value outside the list makes that line invalid: `CPU Speed=64` on a U64 / Elite MK1, `CPU Speed=5` on an Elite II or C64U, and any `Turbo Control` label other than the four of the target model (`U64 Turbo Registers` on a C64U, `C64U Turbo Registers` on a U64). The consequence depends on how the file is loaded: <!-- A:ULT-038 -->

| Loader | Invalid line | Valid lines |
|---|---|---|
| UCI LOAD_CONFIG (`04 50`) | status `89,CONFIG FILE HAD ERRORS`; reply data = log line `Line N: Value '...' is not a valid choice for item ...` (log cut at 511 bytes) | values are stored in RAM but no store is applied to the hardware; they take effect at the next apply of that store (a later successful LOAD_CONFIG, which applies every store with pending changes, or a menu configuration change) | <!-- A:ULT-039 -->
| File browser "Load Settings", sidecar `.cfg` of `run_prg`/`load_prg` | skipped | applied | <!-- A:ULT-040 -->

U64 (3.15a, build ea0ec543): a LOAD_CONFIG file with one invalid line returned `89` and the log line, and REST then showed the valid line's value. <!-- A:ULT-041 -->
A line naming an unknown item or a `[store]` that the device lacks is skipped with a log line and does not cause `89`; an item line before any `[store]` line is an error. <!-- A:ULT-042 -->
REST `PUT /v1/configs/...` matches the value exactly apart from case, so it needs the leading space: `value=%204`. <!-- A:ULT-043 -->
The store name `[C64U Specific Settings]` is accepted as an alias in a `.cfg` (measured C64U 1.2.1, U64 not measured); the public source sets this alias in every U64-family build, MK1 included. <!-- A:ULT-044 -->
REST `GET` and `PUT /v1/configs/<store>` know only `U64 Specific Settings`; `POST /v1/configs` also accepts the alias. <!-- A:ULT-045 -->

Registers in the VIC-II area. They read `$FF` when the mode does not enable them; on a stock C64 and in VICE the VIC-II returns `$FF` for `$D02F-$D03F` and repeats every 64 bytes, so `$D07A` and `$D0BC` read `$FF` as well (VICE `src/viciisc/vicii-mem.c:565,716-736`). <!-- A:ULT-046 -->

| Address | Use |
|---|---|
| `$D031` | read/write. Bits 3-0 = speed index (table below). Bit 7 = 1 removes badline and sprite CPU stalls; 0 = stock stall timing. Write bits 6-4 as 0. Measured on an Ultimate 64 Elite (build ea0ec543, 2026-12-05) in `U64 Turbo Registers` mode at `CPU Speed` index 3: a `$D07B` write loads `$03` with `Badline Timing` `Enabled` and `$83` with `Disabled`; a CIA-timed loop at 1 MHz with bit 7 clear ran at 94.6 % of its blanked-screen speed with the screen on and 90.5 % with 8 double-height sprites added, and at 100.0 % in both cases with bit 7 set. | <!-- A:ULT-047 -->
| `$D030` | bit 0 = turbo enable, only in `TurboEnable Bit` mode (measured on the U64 and the C64 Ultimate 1.2.1) | <!-- A:ULT-048 -->
| `$D07A` / `$D07B` | write-only. A write to `$D07A` selects 1 MHz (`$D031` then reads `$00`), a write to `$D07B` selects `CPU Speed`; reads of `$D07A` return `$FF`. They act only in the registers mode (`U64 Turbo Registers` on U64, `C64U Turbo Registers` on C64U) and `TurboEnable Bit` mode (measured U64 and C64U 1.2.1). | <!-- A:ULT-049 -->
| `$D0BC` | read-only SuperCPU detection byte. With `SuperCPU Detect (D0BC)` enabled it reads `$01` while a speed above 1 MHz is selected and `$FF` while 1 MHz is selected (`Off` mode, or 1 MHz chosen through the registers), in every mode. With detection disabled it reads `$FF` at every speed. U64: it follows the selected speed, not the running one, so in Manual mode it reads `$01` already during the 1 MHz hold after a reset. C64U 1.2.1: the same rule, measured with the same case. | <!-- A:ULT-186 -->

Speed index to MHz (index 15 = top speed of the model; the register does not report the model): <!-- A:ULT-051 -->

| Index | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| U64 / Elite MK1 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12 | 14 | 16 | 20 | 24 | 32 | 40 | 48 |
| Elite II / C64U | 1 | 2 | 3 | 4 | 6 | 8 | 10 | 12 | 14 | 16 | 20 | 24 | 32 | 40 | 48 | 64 |

Code: `lda $d031 / cmp #$ff / beq no_turbo` (Off, Manual or no Ultimate); `lda #$0f / sta $d031` = top speed with stock stalls; `lda #$8f / sta $d031` = top speed without stalls; `lda #0 / sta $d031` = 1 MHz. <!-- A:ULT-052 -->

Timing (measured U64 and C64U, PAL, c64://ultimate/bench; rerun: c64://ultimate/hardware#rerun):
- At the two top entries of each model the CPU gets one cycle per phi2 less than the nominal factor: 39 and 47 cycles per phi2 at 40 and 48 MHz on the U64, 47 and 63 at 48 and 64 MHz on the C64U (2,961 and 3,969 cycles per PAL line at 48 and 64 MHz). Below them the count equals the nominal factor. <!-- A:ULT-053 A:ULT-053b -->
  The VIC-II keeps priority, and CIA timers, raster and SID run in C64 time. <!-- A:ULT-054 A:ULT-054b -->
- Cycles per PAL frame at 48 / 64 MHz: screen blanked 923,875 / 1,238,387; screen on 873,784 / 1,170,907; screen on plus 8 double-height sprites 836,375 / 1,121,520. At 1 MHz: 19,656 / 18,575 / 17,783. Badlines cost 5.4 to 5.5 % of the blanked-screen figure at every speed. 8 double-height sprites cost 4.0 to 4.1 % of it on a blanked screen; with the screen on they cost, on top of the badlines, 4.2 to 4.4 % of the screen-on figure (4.0 to 4.1 % of the blanked-screen figure). With `$D031` bit 7 set the screen-on loss is below 0.2 %. <!-- A:ULT-055 A:ULT-055b -->
  In registers mode a write to `$D07B` loads `$D031` with the `CPU Speed` index and bit 7 from `Badline Timing`: `$05` with `Enabled`, `$85` with `Disabled` at 8 MHz; after a reset `$D031` reads `$00` with either value (measured C64U 1.2.1, 2026-12-03; on 2026-11-20 at 4 MHz `$03` and `$83`, and 4,351 against 4,603 loop passes). The bench writes `$D031` bit 7 itself, so its counts do not depend on the item. <!-- A:ULT-056 -->
- I/O reads are slower than RAM at high speed. In the bench loop the access instructions are half of the 48-cycle unrolled body and the NOPs the other half (five more cycles per pass go to DEX and BNE); a loop with a larger share of I/O accesses was not measured. With `lda $D012` as the access it ran at 42 of 47 cycles per phi2 at 48 MHz and 56.5 of 63 at 64 MHz. `sta $D020` runs at RAM speed. With `lda $DC05` (CIA) as the access it reached 8.8 cycles per phi2 at most (4.1 at 5-6 MHz, 7.6 at 8-12 MHz). <!-- A:ULT-057 A:ULT-057b -->
  `sta abs,x` to I/O does a dummy read: `sta $DC00,x` with X = `$0D` cleared a pending CIA 1 flag, `sta $DBFF,x` (page crossing) did not (measured C64U 1.2.1, U64 `ea0ec543` and VICE 3.10; a stock C64 and the U64E2 not measured). <!-- A:CPU-001 -->
- Accesses to the cartridge port and to real SID chips in the sockets run at 1 MHz; UltiSID writes stay inside the FPGA. Not verified. <!-- A:ULT-058 -->
- Cycle-counted 1 MHz code (raster splits, fastloader transfer loops) runs too fast under turbo. KERNAL `LOAD` from a 1541 (IEC) worked at 16 and 48 MHz (measured on Ultimate 64 Elite, firmware 3.15a, 2026-12-10: a 1 KB file from drive A as a 1541); test each fastloader. <!-- A:ULT-059 -->
- The core keeps 1 MHz for a while after a start, whatever `$D031` or `CPU Speed` hold. Measured U64, 2026-11-20 (C64U figures of that day are not verified): 4.17 s after a REST `machine:reset` (also in `Manual` mode) and 3.9 s after the first instruction of a program loaded by `load_prg` and started with a typed `SYS` (`upload_run_asm`); after the first instruction of a PRG started by `run_prg`, the `$D031` write made at 2.546 s after program start (U64) took effect during the probe that followed it, about 3 ms (U64) and 1 to 25 ms after the write (C64U 31687dbd, 5 starts: 1 to 2 ms or about 24 ms, cause not known; derived from the probe length); that probe ended 2.551 s (U64) and 2.545 to 2.572 s (C64U) after program start, and on the U64 the attempt written about 88 ms earlier still ran at 1 MHz (bench of 2026-11-13, c64://ultimate/bench). <!-- A:ULT-060 A:ULT-060b -->
  Measured on an Ultimate 64 Elite (build ea0ec543, 2026-12-05, `U64 Turbo Registers`, one run of each case): in a PRG started by `run_prg`, a single `$D031` write at program start and a write repeated before every speed probe both took effect when the window ended (first fast probe ended 2.61 s after program start in both), so repeating did not shorten the wait; a single write 5.5 s after program start was in effect at the first probe, and so was the write in a program loaded by DMA and started with a typed `RUN` 6 s after a REST `machine:reset`. The window is not specified by any source and can differ on other firmware: wait until two consecutive timing loops agree before timing-critical code. <!-- A:ULT-061 -->
- Measuring the speed: no register reports MHz. Disable interrupts, time a fixed-cycle loop against `$D012` or a CIA2 timer, accept when two consecutive results agree, else rewrite `$D031` and retry a bounded number of times. The benchmark programs (c64://ultimate/bench) do this. <!-- A:ULT-062 -->
- A program that uses turbo also has a 1 MHz path and prints the setting that enables turbo.

## Multiple SIDs

Recipe, address map, mixer and detection: c64://ultimate/multisid.

- Two UltiSIDs (in the FPGA) and two SID sockets. `UltiSID Range Split` = `1/4 (A7,A8)` gives 8 UltiSID windows (24 voices); each socket adds one SID (10 SIDs, measured on a C64 Ultimate 1.2.1), or two with a dual-SID chip (12, not verified). <!-- A:MSID-001 -->
  Items in store `SID Addressing`: `SID Socket 1 Address`, `SID Socket 2 Address`, `Ext DualSID Range Split`, `UltiSID 1 Address`, `UltiSID 2 Address`, `UltiSID Range Split`, `Paddle Override`, `Auto Address Mirroring` (default `Enabled`). <!-- A:MSID-002 -->
- Addresses: `Unmapped`, `$D400` to `$D7E0` and `$DE00` to `$DFE0` in steps of `$20`. SIDs in `$DE00-$DFFF` collide with the REU and UCI. <!-- A:MSID-003 -->
- Mixer store `Audio Mixer`: `Vol`/`Pan` for UltiSID 1, UltiSID 2, Socket 1, Socket 2; split parts share their UltiSID's pan. The UDP audio stream carries the mixer output. <!-- A:MSID-004 -->
- Run-time setup from the C64: UCI LOAD_CONFIG. Detection: UCI `GET_HWINFO` sub 1 lists the two UltiSIDs and each enabled socket (not split parts); test each mapped window with ENV3 at 1 MHz (see c64://ultimate/multisid). <!-- A:MSID-005 -->

## Detecting an Ultimate and its model

None of these steps was measured on the Ultimate 64 Elite II.

1. UCI: `lda $DF1D / and #$7F / cmp #$49`. Needs `Command Interface` = `Enabled` (default `Disabled`); with it off the C64 sees no Ultimate there. An EasyFlash or C128 std-IO subtype 1 or 2 `.crt` switches UCI on by itself (EasyFlash subtypes other than 1: master since 2026-09-29 only; section I/O area). <!-- A:ULT-063 -->
   With UCI off `$DF1D` is open bus and one read can match by chance: read it many times in a row and confirm with an IDENTIFY with a deadline (c64://ultimate/uci, "Detection"). <!-- A:UCI-238 -->
2. Turbo: `$D031` not `$FF` = turbo registers enabled; `$FF` does not exclude an Ultimate. <!-- A:ULT-064 -->
3. Model: UCI `04 28 00` (GET_HWINFO sub 0) returns the product string of the table in "Models". Compare case-insensitively on `ultimate`, then tell 48 from 64 MHz with the speed probe. <!-- A:ULT-065 -->
4. Host: `GET /v1/info` returns `product`, `firmware_version`, `git_commit_hash`, `fpga_version`, `hostname`, `unique_id`, `ethernet_mac` and `wifi_mac` (each left out when that interface is absent or has not started yet) and, on the U64 family, `core_version` (measured U64 and C64U 1.2.1); `unique_id` and the MAC fields are conditional in the source. `c64://platform/status` reports the active backend. <!-- A:ULT-066 -->
5. Features: send the command and check the target's unknown-command status (`21,UNKNOWN COMMAND` on the DOS, Network and Control targets; c64://ultimate/uci). <!-- A:UCI-007 -->

## I/O area `$DE00-$DFFF`

| Range | Device |
|---|---|
| `$DF00-$DF0A` | REU (c64://ultimate/reu). With the extended registers off, reads of `$DF0B-$DF17` return `$FF`. The extended REU registers `$DF0C-$DF0F` are a build option; every public U2, U2+ and U2+L top level builds the REU without them, and on the measured U64 (core 1.50) reads return `$FF` and writes are ignored. The U64 Elite II and C64U top levels are not public. | <!-- A:ULT-067 -->
| `$DF1B-$DF1F` | UCI (`$DF1C-$DF1F`; `$DF1B` = IEC device number); at `$DE1B-$DE1F` under an EasyFlash `.crt`; c64://ultimate/uci | <!-- A:UCI-001 A:UCI-002 -->
| `$DF20-$DFFF` | Ultimate Audio sampler, when `Map Ultimate Audio $DF20-DFFF` = `Enabled` (default `Disabled`) | <!-- A:SMP-002 -->
| `$DE00`, `$DF00` or `$DF80` | ACIA 6551 (SwiftLink), item `ACIA (6551) Mapping`: `Off`, `DE00/IRQ`, `DE00/NMI`, `DF00/IRQ`, `DF00/NMI`, `DF80/IRQ`, `DF80/NMI` (default `Off`) | <!-- A:ULT-068 -->
| `$DE00-$DFE0` | optional SID placements | <!-- A:MSID-003 -->

A loaded `.crt` decides which Ultimate devices stay on: <!-- A:ULT-069 -->

| CRT class | Switched off | Forced on |
|---|---|---|
| `PROHIBIT_DEXX` | ACIA at `$DE00` | - | <!-- A:ULT-070 -->
| `PROHIBIT_DFXX` | ACIA at `$DF00`, REU, UCI at `$DF1C`, sampler | - | <!-- A:ULT-071 -->
| `PROHIBIT_IO` | all of the above | - | <!-- A:ULT-072 -->
| EasyFlash subtype 1 | ACIA, sampler | UCI at `$DE1C`; REU follows its setting | <!-- A:ULT-073 -->
| EasyFlash other subtypes | ACIA, REU, sampler | UCI at `$DE1C` (master since 2026-09-29; in 3.15a the UCI ends up off) | <!-- A:ULT-074 -->
| C128 std-IO subtype 1 / Final Cartridge III subtype 1 | ACIA, sampler | C128 subtype 1: UCI at `$DF1C` | <!-- A:ULT-075 -->
| C128 std-IO subtype 2 | ACIA at `$DF00`, sampler | UCI at `$DF1C` | <!-- A:ULT-076 -->

An ACIA counts as "at `$DF00`" or "at `$DE00`" only when its mapping is exactly that base; an ACIA at `$DF80` stays on. <!-- A:ULT-077 -->
"Forced on" applies even when `Command Interface` is `Disabled`. A CRT game uses the REU, sampler or ACIA only if its type leaves them on. <!-- A:ULT-078 -->
- The ACIA's Turbo232 register sets the modem baud rate, not the CPU speed. <!-- A:ULT-079 -->
- The ACIA also emulates a network modem: it dials out with `ATDT host:port` and listens for incoming TCP connections on `Listening Port` (default 3000), answering with RING, and CONNECT after `ATA` (U64 3.15a, build ea0ec543). See c64://ultimate/networking. <!-- A:ULT-080 -->
- Real-time clock: UCI DOS `GET_TIME`; there are no memory-mapped RTC registers. <!-- A:ULT-081 -->

## Ultimate Audio sampler (`$DF20-$DFFF`)

A sample player in the FPGA that plays samples straight from Ultimate memory, normally the REU area. <!-- A:SMP-001 -->
The C64 sees its registers only when `Map Ultimate Audio $DF20-DFFF` (store `C64 and Cartridge Settings`) is `Enabled`; the default is `Disabled`. <!-- A:SMP-002 -->
The sampler is an optional part of the FPGA build: the public U2+ and U2+L top levels include it, the U2 top levels only in some build variants, and the U64-family top level is not public. It was present on the measured U64 (`ea0ec543`) and C64U 1.2.1. <!-- A:SMP-003 -->
The FPGA has 8 voices of 32 registers; the C64 window starts at voice 0, so voice n is at `$DF20 + 32*n` for n = 0 to 6 and voice 7 is not reachable. <!-- A:SMP-004 -->

### Sampler voice registers (write) <!-- A:SMP-005 -->

| Offset | Write |
|---|---|
| `+$00` | control: bit 0 enable, bit 1 repeat, bit 2 IRQ at end, bits 5-4 `00` = 8-bit mono, other = 16-bit, bit 6 interleave |
| `+$01` | volume, bits 5-0 |
| `+$02` | pan, bits 3-0: 0 = left, 15 = right |
| `+$04` / `+$05` / `+$06` / `+$07` | start address bits 25-24 (bits 1-0 of `+$04`), 23-16, 15-8, 7-0 |
| `+$09` / `+$0A` / `+$0B` | length bits 23-16, 15-8, 7-0 |
| `+$0E` / `+$0F` | rate divider high, low |
| `+$11..$13` / `+$15..$17` | repeat-A / repeat-B position, high byte first |
| `+$1F` | bit 0 = 1 clears this voice's IRQ; `$FF` clears all voices' IRQs |

- Reads: even offsets return the IRQ status bits of all voices (`$00` when no voice has a pending interrupt) and odd offsets return `$10`. <!-- A:SMP-006 -->
  The voice registers are write-only, so there is no read-back check. <!-- A:SMP-007 -->
- Detecting the sampler: one read of `$10` proves nothing. <!-- A:SMP-008 -->
  With `Map Ultimate Audio $DF20-DFFF` = `Disabled` the area is open bus: the value read is whatever the C64 bus carries, and it is `$10` now and then. <!-- A:SMP-009 -->
  Measured with a 6510 loop on a C64U 1.2.1 (build `31687dbd`), mapping off: `$10` came 27 to 48 times per 65,536 reads of `$DF21` or `$DF23` (about 1 read in 1,400 to 1 in 2,400; the rate differs between runs), never twice in a row; with the mapping on, all 65,536 reads returned `$10`. <!-- A:SMP-010 -->
  A start-up check that waited for one `$10` passed in about one start in two with the mapping off (reporter's program on the same C64U, issue 242; not verified), and the program then played silently. <!-- A:SMP-011 -->
  Require many reads in a row, for example 256 reads of `$DF21` and `$DF23`, all `$10`, and also require the even-offset reads (`$DF20`, `$DF22`) to return the IRQ status (`$00` when idle); in the reporter's runs the 256-read check separated the two cases every time. <!-- A:SMP-012 -->
  Open bus follows the instruction the 6510 runs: REST `machine:readmem` of `$DF20-$DF27` with the mapping off, while the 6510 looped in `jmp $0870`, returned one byte of that instruction (`4c`, `70` or `08`) at offsets 1-3 and 5-7, the same within one read and changing between reads, and a changing value at offsets 0 and 4. <!-- A:SMP-013 -->
  If the VIC fetches `$10` constantly at that moment (for example from a screen filled with `$10`), a run of 256 reads of `$10` is a false positive; the even-offset check does not have that weakness as long as the open-bus value is not `$00`, so both checks are needed. Run the check with the screen contents and VIC fetches that the program will use. <!-- A:SMP-014 -->
- The end-of-sample interrupt (control bit 2) drives the C64 IRQ line while the mapping is enabled; clear it at `+$1F`. Not verified on hardware. <!-- A:SMP-015 -->
- Samples are signed (8-bit data has its centre at 0), 16-bit samples are little-endian; the start address has 26 bits and the length 24 bits. <!-- A:SMP-016 -->
- No register returns the current play position. A program that streams must time its refills from the sample rate or from the end-of-sample interrupt. <!-- A:SMP-017 -->
- Interleave (control bit 6): from the source, the voice steps two samples per output sample. Two voices with start addresses one sample apart and pan 0 and 15 would then play an L,R interleaved buffer. Not verified on hardware. <!-- A:SMP-018 -->
- Do not leave repeat-B equal to the length with repeat off: in the source the length test is skipped at that step, so the voice plays past the length. Not verified on hardware. <!-- A:SMP-019 -->
- Data format, rate choice and a ring buffer for audio longer than the REU: c64://ultimate/streaming.
- The registers have no reset: at FPGA power-up volume is 32, pan 8, rate 0, start 0, length 0. <!-- A:SMP-020 -->
  A C64 reset stops every voice in the FPGA, and the firmware then writes control 0 to all 8 voices (`software/io/audio/sampler.h:35-42`, called from `command_intf.cc:130`). <!-- A:SMP-021 -->
  Firmware master since 2026-09-22 (commit `0ee71eeb5`) also writes volume 0; release 3.15a does not, and C64U firmware is not public. <!-- A:SMP-022 -->
  Pan, rate, addresses and lengths keep their values. Write every register of a voice before setting the enable bit. <!-- A:SMP-023 -->
- The start address is an SDRAM address; the REU begins at `$1000000`, so REU offset X is start address `$1000000 + X`. <!-- A:SMP-024 -->
- Sample period, in ticks of 6.25 MHz: divider + 1 + f x k, and the rate is 6,250,000 / period; f = 1 for 8-bit and 2 for 16-bit data. <!-- A:SMP-025 -->
  `sampler2.vhd` visits each of the 8 voices once every 8 FPGA clocks, counts the divider on the fraction of the visits that makes it advance at 6.25 MHz on every listed clock, and spends one further visit per fetched byte; k is the length of that visit in 6.25 MHz ticks. <!-- A:SMP-026 -->
  6.25 MHz / (divider + 1) is not the playback rate: it leaves out the fetch and is 0.13 % (8-bit, divider 391) to 0.78 % (16-bit, divider 128) too high on the C64U (issue 265). <!-- A:SMP-027 -->

| Target | FPGA clock | k | 8-bit period | 16-bit period | Evidence |
|---|---|---|---|---|---|
| C64U | not public | 1/2 | divider + 1.5 | divider + 2 | measured: NTSC C64U, firmware 1.2.1 and 1.1.0 (issue 265: 130.0000 ticks at divider 128, 16-bit; 392.5001 at divider 391, 8-bit; 8-bit fit divider + 1.5 from divider 100 to 1776 within 0.02 %); PAL C64U 1.2.1: both formulas within 0.02 tick (at most 0.004 %) at dividers 128, 141, 283, 391, 567 and 1000 | <!-- A:SMP-029 -->
| U64 Elite II | 100 MHz (source comment; top level not public) | 1/2 | divider + 1.5 | divider + 2 | not verified | <!-- A:SMP-030 -->
| U64, U64 Elite (MK1) | 66.67 MHz (source comment; top level not public) | 3/4 | divider + 1.75 | divider + 2.5 | measured: U64 `ea0ec543`, PAL: both formulas within 0.02 tick (0.003 %) at dividers 128, 141, 283, 391, 567 and 1000 (21,949 Hz at divider 283, 8-bit) | <!-- A:SMP-031 -->
| U2+ | 62.5 MHz | 4/5 | divider + 1.8 | divider + 2.6 | source; not verified | <!-- A:SMP-032 -->
| U2, U2+L | 50 MHz | 1 | divider + 2 | divider + 3 | measured: U2+L `bc1e47f8` in a C64U, PAL: both formulas within 0.02 tick at dividers 128, 141, 283, 391, 567 and 1000; U2 from the same source, not measured | <!-- A:SMP-033 -->

  On the U64 `ea0ec543` in 8-bit mode, divider 141 gave 43,782 Hz and divider 567 gave 10,989 Hz. <!-- A:SMP-034 -->
- Writing control 0 (enable and repeat clear) stops a voice; with repeat set, clearing only the enable bit lets the voice play on to its length. A stopped voice keeps its last sample as a constant output level (`sampler2.vhd`, states `idle` and `finished` keep `sample_out`); write volume 0 as well to silence it. Not verified on hardware. <!-- A:SMP-035 -->
- Mixer items `Vol Sampler L`, `Vol Sampler R`, `Pan Sampler L`, `Pan Sampler R` (c64://ultimate/multisid). <!-- A:SMP-036 -->
- REST `runners:modplay` loads a MOD into REU offset 0 and plays it through this sampler; it answers 501 when the FPGA has no sampler. <!-- A:SMP-037 -->
  Safe probe: PUT with a `file` path that does not exist answers 501 without a sampler and 404 with one (read in the source, not run on a device); an existing module or a POST body overwrites the REU and starts the player. <!-- A:SMP-037 -->

## Data streams (U64 family; not U2 family)

Read in the public source, which does not build the C64U firmware. On the C64U 1.2.1 only the stream routes and their 400 and 404 answers are measured (REST fixture); the other statements of this section are not verified on the C64U.

UDP streams to a host. <!-- A:STRM-001 -->
Store `Data Streams`: `Stream VIC to` (default `239.0.1.64:11000`), `Stream Audio to` (`239.0.1.65:11001`), `Stream Debug to` (`239.0.1.66:11002`), `Debug Stream Mode` (`6510 Only`, `VIC Only`, `6510 & VIC`, `1541 Only`, `6510 & 1541`, `6510 w/IEC`, `6510 & VIC w/IEC`; default `6510 Only`). <!-- A:STRM-002 -->
U2+ and U2+L builds have a store `Data Streams` with the debug stream only and no REST stream routes. <!-- A:STRM-003 -->
- REST `PUT /v1/streams/{video|audio|debug}:start?ip=<addr[:port]>` and `:stop`. <!-- A:STRM-004 -->
  Without a port: 11000 video, 11001 audio, 11002 debug. <!-- A:STRM-005 -->
  `ip` is an address, a host name or a multicast group; the route help names 232.0.0.0-239.255.255.255, and the streamer sends to any address from 224.0.0.0 to 239.255.255.255 as multicast and to 255.255.255.255 as broadcast. <!-- A:STRM-006 -->
  Errors: 404 for an unknown stream name or a host that cannot be resolved (also a unicast host that does not answer ARP), 500 when the wired Ethernet link is down or has no IP (public source; on the C64U, which also has WiFi, only the 404 for an unknown stream name is measured). <!-- A:STRM-007 -->
  `:stop` on a stopped stream returns 200. <!-- A:STRM-008 -->
- The streams leave through the wired Ethernet port even when WiFi carried the request (public source; not verified on the C64U, which also has WiFi). <!-- A:STRM-009 -->
  Video and debug share hardware: starting video stops debug. <!-- A:STRM-010 -->
- `palette=1` (video only; other streams answer 400) is in public master since PR 871 and not in release 3.15a. <!-- A:STRM-011 -->
  C64U 1.2.1 answers 400 `Function start does not have parameter palette` to video `palette=1` (measured). <!-- A:REST-113 -->
  `palette=0` gets the same answer (measured). <!-- A:REST-138 -->
  U64 `ea0ec543` accepts `palette=1` for video (measured). <!-- A:REST-113b -->
  With it the device also sends 60-byte palette packets: one at the start, one after each palette change (at least 20 ms apart) and one per second; video header with line 239, 384 pixels, 1 line, 4 bpp, encoding 1, bytes 0-1 a palette counter, 16 RGB triples from byte 12. <!-- A:STRM-012 -->
  The setting is device-wide; the most recent `start` sets it. A video parser skips or decodes packets with encoding 1. <!-- A:STRM-013 -->
- Stream figures were measured on the U64 (firmware 3.15a, `ea0ec543`, PAL), 2026-12-10.
- Video header (12 bytes, little-endian): sequence u16, frame u16, line u16 (bit 15 = last packet of the frame), pixels per line u16, lines per packet u8, bits per pixel u8, encoding u16. <!-- A:STRM-014 -->
  Measured U64: 384x272 pixels, 4 bpp, 68 packets of 4 lines (780 bytes), 50.12 frames per second (to within 0.02 percent), encoding 0. <!-- A:STRM-015 -->
- Audio packet: 2-byte sequence, then 192 stereo frames of signed 16-bit samples, 47,982 Hz on PAL (to within 0.02 percent). <!-- A:STRM-016 -->
- After a video or audio start the device sends one 2-byte datagram `00 00` from another source port; a receiver ignores datagrams shorter than a header. <!-- A:STRM-017 -->
- The U2 family builds do not contain the stream routes (`target/u64/nios2/ultimate/Makefile` and `target/u64ii/riscv/ultimate/Makefile` list `route_streams.cc`; the U2 makefiles do not), so they answer 404. <!-- A:STRM-018 -->

## Host REST and network

- `X-Password` header: when `Network Password` (store `Network Settings`) is not empty, every REST request needs it; a wrong or missing header gives 403 `Forbidden.`. <!-- A:ULT-082 -->
- U64 family only: `PUT machine:poweroff` and `machine:input` (U2 family: 501); `machine:debugreg` (read/write the FPGA debug register `$D7FF`) and the `streams` routes (U2 family: route absent, 404). <!-- A:ULT-083 -->
  All products: `machine:reset|reboot|pause|resume|menu_button|menu_screen|readmem|writemem|heap`, `runners:*`, `drives`, `configs`, `files/{path}:info|create_d64|create_d71|create_d81|create_dnp`, `GET /v1/help?command=`, `GET /v1/version` (returns `0.1`), `GET /v1/info`; `machine:measure` answers 501 when the FPGA build has no bus-measure unit (`CAPAB_BUS_MEASURE`); the C64U 1.2.1 and the U64 `ea0ec543` answered 501 (measured). <!-- A:ULT-084 -->
  No REST call turns the machine back on after `machine:poweroff`. <!-- A:REST-074 -->
  On the U64E2 the power switch turns it on again (public source; not verified on the C64U). <!-- A:ULT-184 -->
  `Wake On Wi-Fi` (store `U64 Specific Settings`; `Disabled`, `Enabled`; default `Disabled`; U64-II builds only): when `Enabled`, the control module switches the machine on when a Wake-on-LAN magic packet for the `wifi_mac` address arrives over Wi-Fi; the wired interface does not wake it (U64E2 public source; not verified on the C64U). <!-- A:ULT-185 -->
  A cut and restore of outlet power starts the C64U and the U64E2 only when `Power On After Power Loss` (store `U64 Specific Settings`; `Off`, `On`, `Last State`; default `Off`) is `On`: `Last State` counts a power-off as off (C64U: inferred from the Elite II control-module source, not measured; U64E2: source only, not measured). The U64 Elite (MK1) has no such item. <!-- A:TOOL-069 A:TOOL-903 -->
- `GET machine:readmem`: `length` 1-65536, default 256; length 0 or 65537 gives 400 `Invalid length`; a range past `$FFFF` gives 400 `Memory read exceeds location $FFFF` (measured U64). <!-- A:ULT-085 -->
  The read is a DMA read in the current bank configuration: `$A000` and `$E000` return ROM when ROM is banked in, and a read of `$DD0D` clears the CIA2 interrupt flags as a CPU read does (measured U64). <!-- A:ULT-086 -->
- `PUT machine:writemem?address=<hex>&data=<hex>`: 1-128 bytes; 129 bytes give 400 `Maximum length of 128 bytes exceeded...` and write nothing. <!-- A:ULT-087 -->
  `POST machine:writemem?address=<hex>` with the bytes as body: a start plus length past `$FFFF` gives 400, but a 65,537-byte body at `$0000` returned 200 `0000-FFFF` and dropped the last byte (measured U64). Writes go through the current bank configuration, so `$D020` reaches the VIC while I/O is mapped. <!-- A:ULT-088 -->
- Route names are matched before percent-decoding: `machine%3Areadmem` and `inf%6F` answer 404. Escapes inside a parameter segment are decoded (`files/%2FTemp:info` = path `/Temp`), and `..` is not normalised (`configs/%2E%2E` = category `..`) (measured U64). <!-- A:ULT-089 -->
  C64 Bridge rejects dot segments before sending. <!-- A:ULT-090 -->
- `files/{path}:info` with a wildcard returns one match only; `**` behaves as `*`; no match: 404 `FILE DOESN'T EXIST`; missing root: 404 `PATH DOESN'T EXIST` (measured U64). <!-- A:ULT-091 -->
- `configs` GET and PUT accept `*` and `?` in category and item, case-insensitive; PUT changes the first match; POST `/v1/configs` takes no wildcards (names still case-insensitive). REST changes live in RAM until `PUT configs:save_to_flash`. <!-- A:ULT-092 -->
- A `configs` PUT to a category or item that nothing matches answers 404 (`There is no config category that matches '<name>'`, `Item '<name>' not found in this configuration category [<category>].`) and changes nothing. In a URL, `?` is sent as `%3F`; a bare `?` starts the query. <!-- A:ULT-182 -->
- `runners:run_prg` and `runners:load_prg` with `file=` apply a sidecar `.cfg` of the same name; `run_crt` and the POST upload variants do not (U64 3.15a, build ea0ec543). A PRG upload is stored as `temp<hex>` without extension, and only a `.cfg` named like it without its last character matches. <!-- A:ULT-093 -->
- TCP port 64 is the Ultimate DMA Service (item `Ultimate DMA Service` in `Network Settings`, default `Enabled`, optional `Network Password`): a host, or a C64 program on another Ultimate, can write C64 RAM and the REU while the machine runs. Frame format, limits and the security consequence: c64://ultimate/networking. <!-- A:ULT-094 -->
- UDP port 64 ("Ultimate Ident Service", item `Ultimate Ident Service` in `Network Settings`, default `Enabled`): a datagram is answered with its first 32 bytes followed by `,<host name>,<menu header>`; a datagram starting with `json` gets a JSON reply with `product`, `firmware_version`, `fpga_version`, `core_version` (U64 family), `hostname`, `menu_header` and `your_string`, plus `unique_id` when one is configured ("Default" is replaced by the product id) and `password_protected: true` when a Network Password is set; in this reply `product` is the long product version string (`getProductVersionString`), not the short name of `/v1/info` (`software/network/socket_dma.cc:608,630-695`; measured U64 with unicast datagrams, the two extra fields and the long `product` read in source). <!-- A:ULT-095 -->

## Other features

- Runtime palette: UCI control commands `$51-$54` (U64 family; public master since 2026-09-03, in release 3.15a, not in 3.15; c64://ultimate/uci). <!-- A:UCI-183 -->
  `Palette Definition` selects a `.vpl` file as the fixed palette. <!-- A:ULT-096 -->
- The firmware has no setting for a second VIC, an extra video mode or an extended VIC register (store `U64 Specific Settings`); the U64-family VIC-II core is not public. <!-- A:ULT-097 -->
  Whether `HDMI Scan lines`, `Analog Video Mode` and `Adjust Color Clock` leave C64 timing unchanged is not verified: the firmware applies `Adjust Color Clock` together with `System Mode` to the video PLL. <!-- A:ULT-098 -->
- `Joystick Swapper`, `Mouse Mode`, `DMA Load Mimics ID:`, `Fast Reset` and `Burst Mode Patch` are launch and input settings; a program cannot read them. <!-- A:ULT-099 -->

## Case light and keyboard LEDs (C64U) {#leds}

The single-LED facts in this section were checked manually, with camera stills and video of a C64U 1.2.1 on 2026-11-30; the public source contains neither the keyboard controller, `$D037` nor the `Keyboard Lighting` category. <!-- A:ULT-100 -->
Settings change at once through `c64_config` and are lost at power-off unless saved. Left and right are as seen by the person typing (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-101 -->

| Group | Category | Window | LEDs | Bytes per LED |
|---|---|---|---|---|
| Keyboard | `Keyboard Lighting` | `$D300-$D3D4` | 71 (0-70), one per key and five under the space bar | green, red, blue (camera, C64U 1.2.1, 2026-11-30) | <!-- A:ULT-102 -->
| Case light | `LED Strip Settings` | `$D200-$D2FB` | 84 (0-83), three strips | red, green, blue (camera, C64U 1.2.1, 2026-11-30) | <!-- A:ULT-103 -->

### Writing LEDs

1. Set `LedStrip Mode` of the group to `Programmatic`. Groups in `Programmatic` are not animated (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-104 -->
2. Write `$11` to `$D037`: `$D200-$D3FF` switch from VIC mirrors to the LED controllers; a C64 reset clears it. The read-back switch was measured at `$D200-$D203` and `$D300-$D303` (C64U 1.2.1) with `LedStrip Mode` = `Fixed Color` (case light) and `Rainbow` (keyboard), so it does not need step 1. <!-- A:ULT-105 -->
   Without this write the LED writes have no effect (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-181 -->
   `$D037` reads `$FF` before and after the write; a write of `$00` (also over REST) maps the VIC mirrors back (measured C64U 1.2.1; the reads behave the same on U64 `ea0ec543`). <!-- A:ULT-180 -->
3. LED n uses 3 bytes at window offset 3n (address column below; camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-106 -->
4. Write the intensity to `$xxFE` (`$FF` was the brightest value written; the camera saturates from `$40`, `$00` is dark), then any value to `$xxFF`, which latches and shows the colours. Write it last (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-107 -->

The public LED-strip code of the U64 family has four control registers at the end of the window: `$xxFC` map enable (while 1, data writes fill a LED order map), `$xxFD` start offset (the strip shows the data rotated by it), `$xxFE` intensity (the firmware writes the 0-31 setting shifted left by 2, at most `$7C`) and `$xxFF` start. <!-- A:ULT-108 -->
Its `SID Music` mode leaves a non-zero start offset behind, so a program writes `$00` to `$xxFD` before the latch; on the C64U the steps above worked without it, and whether the C64U controller has the same registers is not verified. <!-- A:ULT-109 -->

Light the `A` key (LED 34) red, from a program and over REST (camera, C64U 1.2.1, 2026-11-30): <!-- A:ULT-110 -->

```asm
    lda #$11
    sta $d037
    lda #$00
    sta $d366      ; green
    sta $d368      ; blue
    lda #$ff
    sta $d367      ; red
    sta $d3fe      ; intensity
    sta $d3ff      ; show
```

`PUT /v1/machine:writemem?address=D037&data=11`, `...?address=D366&data=00ff00`, `...?address=D3FE&data=ff00`.

Measured from the host on C64U 1.2.1 (2026-12-10, writes to RAM): a PUT took about 15 ms; a POST with a body took 195 to 205 ms regardless of size (6, 252 and 1000 bytes). Each request stalls the C64 CPU for the DMA. <!-- A:ULT-111 -->
Two PUT requests (6 bytes plus latch, as for one LED) ran 28 to 30 times per second; a 252-byte frame in 3 requests 12 times per second (same measurement). A 6502 loop at 1 MHz wrote 600 sequences of three colour bytes plus a latch byte to RAM in 14.9 ms (0.76 jiffy) (LED registers not written). <!-- A:ULT-112 -->
The colours stay until overwritten, also after the program ends or the C64 resets (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-113 -->
UCI and the config API have no per-LED control and no LED read-back; after `$D037` = `$11`, `$D200-$D203` and `$D300-$D303` read `$FF` (measured C64U 1.2.1; the other bytes of the window were not read). <!-- A:ULT-114 -->

### Keyboard: LED to key (camera, C64U 1.2.1, 2026-11-30) <!-- A:ULT-115 -->

The wiring runs along the space bar from right to left (0-4), then through the rows from bottom to top, alternating in direction: 5-20 left to right, 21-36 right to left, 37-52 left to right, 53-69 right to left. Each row includes its function key (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-116 -->

| LED | Address | Key |
|---|---|---|
| 0 | `$D300` | space bar, rightmost |
| 1 | `$D303` | space bar |
| 2 | `$D306` | space bar |
| 3 | `$D309` | space bar |
| 4 | `$D30C` | space bar, leftmost |
| 5 | `$D30F` | `C=` |
| 6 | `$D312` | `left SHIFT` |
| 7 | `$D315` | `Z` |
| 8 | `$D318` | `X` |
| 9 | `$D31B` | `C` |
| 10 | `$D31E` | `V` |
| 11 | `$D321` | `B` |
| 12 | `$D324` | `N` |
| 13 | `$D327` | `M` |
| 14 | `$D32A` | `,` |
| 15 | `$D32D` | `.` |
| 16 | `$D330` | `/` |
| 17 | `$D333` | `right SHIFT` |
| 18 | `$D336` | `CRSR down/up` |
| 19 | `$D339` | `CRSR right/left` |
| 20 | `$D33C` | `F7` |
| 21 | `$D33F` | `F5` |
| 22 | `$D342` | `RETURN` |
| 23 | `$D345` | `=` |
| 24 | `$D348` | `;` |
| 25 | `$D34B` | `:` |
| 26 | `$D34E` | `L` |
| 27 | `$D351` | `K` |
| 28 | `$D354` | `J` |
| 29 | `$D357` | `H` |
| 30 | `$D35A` | `G` |
| 31 | `$D35D` | `F` |
| 32 | `$D360` | `D` |
| 33 | `$D363` | `S` |
| 34 | `$D366` | `A` |
| 35 | `$D369` | SHIFT LOCK (no light observed) |
| 36 | `$D36C` | `RUN/STOP` |
| 37 | `$D36F` | `CTRL` |
| 38 | `$D372` | `Q` |
| 39 | `$D375` | `W` |
| 40 | `$D378` | `E` |
| 41 | `$D37B` | `R` |
| 42 | `$D37E` | `T` |
| 43 | `$D381` | `Y` |
| 44 | `$D384` | `U` |
| 45 | `$D387` | `I` |
| 46 | `$D38A` | `O` |
| 47 | `$D38D` | `P` |
| 48 | `$D390` | `@` |
| 49 | `$D393` | `*` |
| 50 | `$D396` | `↑ (up arrow)` |
| 51 | `$D399` | `RESTORE` |
| 52 | `$D39C` | `F3` |
| 53 | `$D39F` | `F1` |
| 54 | `$D3A2` | `INST/DEL` |
| 55 | `$D3A5` | `CLR/HOME` |
| 56 | `$D3A8` | `£` |
| 57 | `$D3AB` | `-` |
| 58 | `$D3AE` | `+` |
| 59 | `$D3B1` | `0` |
| 60 | `$D3B4` | `9` |
| 61 | `$D3B7` | `8` |
| 62 | `$D3BA` | `7` |
| 63 | `$D3BD` | `6` |
| 64 | `$D3C0` | `5` |
| 65 | `$D3C3` | `4` |
| 66 | `$D3C6` | `3` |
| 67 | `$D3C9` | `2` |
| 68 | `$D3CC` | `1` |
| 69 | `$D3CF` | `← (left arrow)` |
| 70 | `$D3D2` | no key: back of the case, above the gap between the key block and the function keys |

### Case light: LED to position (camera, C64U 1.2.1, 2026-11-30) <!-- A:ULT-117 -->

LEDs 0-29 run along the lower front edge and 30-59 along the upper front edge, both left to right (the lower strip also lights the table surface). LEDs 60-83 run left to right inside the case under the keys, from the left edge of the key block to its right end, short of the function keys; their light spreads over several keys. Columns of the two front strips are evenly spaced over the case width; the column given for 60-83 is its order, and that strip ends about four columns short of the right end (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-118 -->

| Column (left to right) | Lower front edge | Upper front edge | Under the keys |
|---|---|---|---|
| 0 | 0 `$D200` | 30 `$D25A` | 60 `$D2B4` |
| 1 | 1 `$D203` | 31 `$D25D` | 61 `$D2B7` |
| 2 | 2 `$D206` | 32 `$D260` | 62 `$D2BA` |
| 3 | 3 `$D209` | 33 `$D263` | 63 `$D2BD` |
| 4 | 4 `$D20C` | 34 `$D266` | 64 `$D2C0` |
| 5 | 5 `$D20F` | 35 `$D269` | 65 `$D2C3` |
| 6 | 6 `$D212` | 36 `$D26C` | 66 `$D2C6` |
| 7 | 7 `$D215` | 37 `$D26F` | 67 `$D2C9` |
| 8 | 8 `$D218` | 38 `$D272` | 68 `$D2CC` |
| 9 | 9 `$D21B` | 39 `$D275` | 69 `$D2CF` |
| 10 | 10 `$D21E` | 40 `$D278` | 70 `$D2D2` |
| 11 | 11 `$D221` | 41 `$D27B` | 71 `$D2D5` |
| 12 | 12 `$D224` | 42 `$D27E` | 72 `$D2D8` |
| 13 | 13 `$D227` | 43 `$D281` | 73 `$D2DB` |
| 14 | 14 `$D22A` | 44 `$D284` | 74 `$D2DE` |
| 15 | 15 `$D22D` | 45 `$D287` | 75 `$D2E1` |
| 16 | 16 `$D230` | 46 `$D28A` | 76 `$D2E4` |
| 17 | 17 `$D233` | 47 `$D28D` | 77 `$D2E7` |
| 18 | 18 `$D236` | 48 `$D290` | 78 `$D2EA` |
| 19 | 19 `$D239` | 49 `$D293` | 79 `$D2ED` |
| 20 | 20 `$D23C` | 50 `$D296` | 80 `$D2F0` |
| 21 | 21 `$D23F` | 51 `$D299` | 81 `$D2F3` |
| 22 | 22 `$D242` | 52 `$D29C` | 82 `$D2F6` |
| 23 | 23 `$D245` | 53 `$D29F` | 83 `$D2F9` |
| 24 | 24 `$D248` | 54 `$D2A2` |  |
| 25 | 25 `$D24B` | 55 `$D2A5` |  |
| 26 | 26 `$D24E` | 56 `$D2A8` |  |
| 27 | 27 `$D251` | 57 `$D2AB` |  |
| 28 | 28 `$D254` | 58 `$D2AE` |  |
| 29 | 29 `$D257` | 59 `$D2B1` |  |

### What the firmware modes show

Items in both categories on the C64U 1.2.1: `LedStrip Mode` (`Off`, `Fixed Color`, `SID Music`, `Rainbow`, `Rainbow Sparkle`, `Sparkle` (case light only), `Default`, `Programmatic`), `LedStrip Pattern` (case: `SingleColor`, `Left to Right`, `Right to Left`, `Serpentine`, `Outward`; keyboard: `Single Color`, `Left to Right`, `Right to Left`, `Outward`, `Circular`), `Strip Intensity` 0-31, `Fixed Color` (25 hues `Red` to `White`), `Color tint`, `LedStrip SID Select`, `LedStrip Auto SID Mode`. <!-- A:ULT-119 -->
The public firmware for the U64 family has one category, `LED Strip Settings`, with the modes `Off`, `Fixed Color`, `SID Music`, `Rainbow` and `Programmatic` and the patterns `SingleColor`, `Left to Right` and `Right to Left`. <!-- A:ULT-120 -->
Observed on the case light by camera on the C64U 1.2.1, 2026-11-30: <!-- A:ULT-121 -->

| Setting | Observation |
|---|---|
| `SID Music` | The envelopes of voices 1, 2 and 3 of the selected UltiSID drive red, green and blue. Waveform, pitch, filter and volume had no visible effect. A physical SID did not drive the lights. |
| `Auto SID Mode` `Enabled` | In `Fixed Color` and `Default`, a sounding voice on the selected UltiSID switches to the `SID Music` display, whether the SID player or another program plays; about 4 s of silence returns to the set mode. `Off` stays off. With the tune on a physical SID nothing changes. |
| `Default` | A static amber, independent of `Fixed Color`. |
| `Sparkle`, `Rainbow Sparkle` | Amber, or a rainbow, with brief bright spots. |
| Patterns | A new colour enters at the left, the right or the centre and takes about 1 s to travel. |

Keyboard hazard (one C64U, firmware 1.2.1): after a session with the keyboard in `Programmatic`, the firmware stopped updating the keyboard LEDs; mode, pattern, colour and intensity changes, a C64 reset and clearing `$D037` had no effect, while direct register writes still worked. Mode changes also had no effect after the machine had been without power for 60 s. What ends this state is not known (camera, C64U 1.2.1, 2026-11-30). <!-- A:ULT-122 -->
Games use `Fixed Color` or `Rainbow` for the keyboard, and set their own colours only if the program keeps control until the user restores the lighting (based on the camera observation on C64U 1.2.1, 2026-11-30). <!-- A:ULT-123 -->

## VICE versus an Ultimate

| Feature | VICE 3.10 |
|---|---|
| Turbo `$D030/$D031` | not emulated (reads `$FF`) | <!-- A:ULT-046 -->
| UCI `$DF1B-$DF1F`, palette commands, HTTP/network | not emulated | <!-- A:ULT-124 -->
| REU | emulated; 1 byte per cycle (measured); a transfer wraps inside a 512 KB block (128 KB for a 1700) whatever the REU size | <!-- A:ULT-125 -->
| SwiftLink ACIA | emulated (resource `Acia1Enable`) | <!-- A:ULT-126 -->
| Extra SIDs | emulated at configured addresses, up to 8 SIDs (`SidStereo`); no UltiSID split, mirroring or sockets | <!-- A:ULT-127 -->
| Ultimate Audio, LEDs | not emulated | <!-- A:ULT-128 -->

Test program logic in VICE; test timing, turbo, REU rates and palette on hardware.

## Rerun the benchmark {#rerun}

The benchmark figures of the turbo timing (ULT-054 to ULT-057, ULT-157 to ULT-164) here, in c64://ultimate/reu and in c64://gamedev/architecture come from `data/ultimate/bench/` (c64://ultimate/bench; `results/summary.md`). The reset windows of 4.17 s and 3.9 s, the 4 MHz `$03`/`$83` values and loop counts, the IEC LOAD result and the jiffy rate come from the measurements of 2026-11-20 and the HIL cases (`scripts/hil/knowledge/`), as each statement says; the U64 per-index speeds (ULT-053) come from the HIL case `turbo-clock`. <!-- A:ULT-129 -->
With c64bridge: `c64_config` `get`/`set` `Turbo Control` (never `save_flash`), `c64_program` `upload_run_asm` with the edited program, wait, one `c64_memory` `read` of `$C000` length 3840, decode, restore the settings. From a shell: `npm run bench:turbo -- --host <ip> --suite full`.

## Pitfalls

1. Turbo is optional: check `$D031` and keep a 1 MHz path.
2. `$D030-$D03F` and `$D07A-$D0BC` are not free RAM. Only speed indexes 0-3 mean the same MHz on every model. <!-- A:ULT-051 -->
3. REST memory access (`c64_memory`) stalls the CPU and disturbs timing-critical code. <!-- A:ULT-183 -->
   A read while a program sends to the IEC printer can hang that program for good: it stops in the KERNAL loop at `$ED55`, which waits without a timeout for the printer's end-of-data (EOI) acknowledgement, a short DATA pulse. REST requests that do not access C64 memory did not cause it. The likely cause is a CPU stop that covers the pulse. Read C64 memory or the screen only after a print job has ended (measured U64; not measured on the C64U or U2). <!-- A:ULT-187 -->
4. Fastloaders under turbo: KERNAL IEC LOAD worked at 16 and 48 MHz (measured on Ultimate 64 Elite, firmware 3.15a, 2026-12-10: a 1 KB file from drive A as a 1541); test each fastloader. <!-- A:ULT-059 -->
5. Code that matches product strings accepts unknown names.

## Not verified

| Claim | What would settle it |
|---|---|
| A C64 Ultimate firmware other than 1.2.1 offers a `Turbo Control` label other than `C64U Turbo Registers` | `GET /v1/configs/U64%20Specific%20Settings/Turbo%20Control` on each C64U firmware | <!-- A:ULT-023 -->
| Elite II and MK1 `Programmatic` LED mapping and byte layout in `$D200-$D2FF` | camera test as in the C64U section on an Elite II and an MK1 | <!-- A:ULT-011 -->
| What ends the keyboard LED hazard (camera, C64U 1.2.1, 2026-11-30) | C64U: on a unit whose keyboard follows `Fixed Color`, reproduce the hazard and try longer power removal | <!-- A:ULT-122 -->
| `$D2xx`/`$D3xx` behaviour of `Rainbow`, `SID Music` and the sparkle modes on the keyboard (not verified) | camera test on a unit whose keyboard follows the firmware modes | <!-- A:ULT-130 -->
| Lines per frame in `NTSC`, `PAL-60`, `NTSC-50` and the `/L` modes | read the highest raster line (`$D012` plus `$D011` bit 7) in each `System Mode` | <!-- A:ULT-019 -->
| Socket SIDs and the cartridge port run at 1 MHz under turbo | time a loop of `sta` to a socket SID window and to `$DE00` at 48/64 MHz | <!-- A:ULT-058 -->
