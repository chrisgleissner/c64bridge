# Ultimate Devices: Hardware Features Visible to a C64 Program

**Summary:** Ultimate 64 (U64), Ultimate 64 Elite (MK1), Ultimate 64 Elite II and C64 Ultimate (C64U) add a CPU turbo, several SIDs, an REU, a command interface (UCI), an Ultimate Audio sampler, UDP streams and a runtime palette. VICE and a stock C64 have none of them, so a program detects each feature and falls back. Upic is a software technique, not hardware (c64://ultimate/upic). Ultimate II, II+ and II+L (U2 family) have the REU, UCI and ACIA but no turbo, UltiSID or palette commands.
**Read when:** designing or detecting turbo, SID layout, REU/UCI, Ultimate Audio sampler, streams, host REST, model-dependent code, Ultimate-only game features.

Sources. Firmware and FPGA: GideonZ/1541ultimate master 700c7f2fa (2026-11-13), cited as `software/<path>:<line>` or `fpga/<path>`. The top-level FPGA design of the U64 family is not in that repository, so the decode of `$D030`, `$D031`, `$D07A/$D07B`, `$D0BC` and of the C64U LED registers comes from measurements. "Measured U64" = Ultimate 64 Elite, firmware 3.15a, core 1.50, PAL (2026-11-20 unless dated 2026-11-13). "Measured C64U" = C64 Ultimate, firmware 1.2.1, PAL, 2026-11-13. Dates "since YYYY-MM-DD" are the commit date in the public master; a device can run older firmware, so a program tests for the feature (UCI error `21,UNKNOWN COMMAND`) instead of checking a version.

## Models

| | U64 / U64 Elite (MK1) | U64 Elite II | C64U |
|---|---|---|---|
| Firmware build | `U64 == 1` | `U64 == 2` | `U64 == 2` in the public source; measured C64U answers product `C64 Ultimate` |
| Product string (`getProductString`, `software/system/product.cc:12-18`) | `Ultimate 64` or `Ultimate 64 Elite` | `Ultimate 64-II` | `C64 Ultimate` (measured C64U; not in public source) |
| `CPU Speed` top entry | 48 MHz | 64 MHz | 64 MHz (measured C64U) |
| `Speaker Enable` / `Speaker Volume (SpkDat)` items | yes | no | no (`software/u64/u64_config.cc:381-384`) |
| LED registers for programs | none | `LedStrip Mode` = `Programmatic` maps `$D200-$D2FF` to the LED strip (`software/u64/led_strip.cc:420-423`) | `$D200-$D3FF` after `$D037` = `$11` (measured C64U, section "Case light and keyboard LEDs") |

`System Mode` (store `U64 Specific Settings`, default `NTSC`, `software/u64/u64_config.cc:278,351`; timing from `software/u64/color_timings.cc:6-29`):

| Value | Cycles per line | Field rate | Colour encoding |
|---|---|---|---|
| `PAL` | 63 | 50 Hz | PAL |
| `NTSC` | 65 | 60 Hz | NTSC |
| `PAL-60` | 65 | 60 Hz | PAL, free-running carrier |
| `NTSC-50` | 63 | 50 Hz | NTSC, free-running carrier |
| `PAL-60/L` | 65 | 60 Hz | PAL, carrier locked to the CPU clock |
| `NTSC-50/L` | 63 | 50 Hz | NTSC, carrier locked to the CPU clock |

A program detects line timing from the raster counter (63 or 65 cycles per line; 312 or 263 lines; c64://graphics/vic/spec), because the colour encoding does not determine it.

## Turbo (CPU speed)

Items in store `U64 Specific Settings` (`software/u64/u64_config.cc:390-397`). A C64 program cannot change them; the host uses `c64_config`, or a program sends UCI LOAD_CONFIG (rule below).

| Item | Accepted values | Default |
|---|---|---|
| `Turbo Control` | `Off`, `Manual`, `U64 Turbo Registers` (U64 / Elite MK1) or `C64U Turbo Registers` (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20), `TurboEnable Bit` | `Off` |
| `CPU Speed` | U64 / Elite MK1: ` 1` ` 2` ` 3` ` 4` ` 5` ` 6` ` 8` `10` `12` `14` `16` `20` `24` `32` `40` `48`; Elite II / C64U: ` 1` ` 2` ` 3` ` 4` ` 6` ` 8` `10` `12` `14` `16` `20` `24` `32` `40` `48` `64` (one-digit values carry a leading space; the menu shows them with ` MHz`) | ` 1` |
| `Badline Timing` | `Disabled`, `Enabled` | `Enabled` |
| `SuperCPU Detect (D0BC)` | `Disabled`, `Enabled` | `Disabled` |

`Turbo Control` = `Off` disables the other three items (`software/u64/u64_config.cc:1681-1695`).

| Turbo Control | Value the firmware writes to the core (`setCpuSpeed`, `software/u64/u64_config.cc:1696-1708`) | Effect for a program |
|---|---|---|
| `Off` | turbo enable `$00`, speed `$80` (index 0) | 1 MHz; `$D030`/`$D031` read `$FF` |
| `Manual` | `$00` | `CPU Speed` applies; `$D031` reads `$FF`; `$D07A`/`$D07B` have no effect (measured U64) |
| `U64 Turbo Registers` (C64U: `C64U Turbo Registers`) | `$01` | `$D031`, `$D07A`, `$D07B` change the speed. After a reset `$D031` reads `$00` and the CPU runs at 1 MHz; `CPU Speed` is only the speed that a write to `$D07B` selects (measured U64 3.15a) (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20). Switching from `Manual` without a reset keeps the last `$D031` value |
| `TurboEnable Bit` | `$05` | as the registers mode, plus `$D030` bit 0 (0 = 1 MHz, 1 = selected speed) |

In `Manual` mode `$D031` reads `$FF` for the CPU and `CPU Speed` applies from 4.17 s after the reset; a reset in `Manual` mode does not clear a `$D031` value written earlier in a registers mode (the value reappears when a registers mode is selected without a reset) (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20).

`SuperCPU Detect (D0BC)` = `Enabled` adds `$02` to the turbo enable value in every mode except `Off`.

**Rule for a `.cfg` file (UCI LOAD_CONFIG, file-browser load, sidecar `.cfg`).** Write exactly one `Turbo Control` line and one `CPU Speed` line, each with a value from the table above for the target model. The parser compares an enum value case-insensitively and ignores spaces before and after it (`software/userinterface/configio.cc:343-350,415-431`), so `CPU Speed=4` and `CPU Speed= 4` both select ` 4`, while `CPU Speed=4 MHz` is invalid. A value outside the list makes that line invalid: `CPU Speed=64` on a U64 / Elite MK1, `CPU Speed=5` on an Elite II or C64U, and any `Turbo Control` label other than the four of the target model (`U64 Turbo Registers` on a C64U, `C64U Turbo Registers` on a U64). The consequence depends on how the file is loaded:

| Loader | Invalid line | Valid lines |
|---|---|---|
| UCI LOAD_CONFIG (`04 50`) | status `89,CONFIG FILE HAD ERRORS`; reply data = log line `Line N: Value '...' is not a valid choice for item ...` | values are stored in RAM but no store is applied to the hardware (`software/io/command_interface/control_target.cc:577-608`); they take effect at the next apply of that store (a later successful LOAD_CONFIG or a menu configuration change) |
| File browser "Load Settings", sidecar `.cfg` of `run_prg`/`load_prg` | skipped | applied (`software/userinterface/configio.cc:445-467`) |

Measured U64: a LOAD_CONFIG file with one invalid line returned `89` and the log line, and REST then showed the valid line's value. A line naming an unknown item or a `[store]` that the device lacks is skipped with a log line and does not cause `89` (`configio.cc:280-297,381-389`). REST `PUT /v1/configs/...` matches the value exactly apart from case (`software/api/route_configs.cc:79-89`), so it needs the leading space: `value=%204`. The store name `[C64U Specific Settings]` is accepted as an alias in a `.cfg`; REST knows only `U64 Specific Settings` (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20).

Registers in the VIC-II area (read `$FF` when the mode does not enable them, on a stock C64 and in VICE):

| Address | Use |
|---|---|
| `$D031` | read/write. Bits 3-0 = speed index (table below). Bit 7 = 1 removes badline and sprite CPU stalls; 0 = stock stall timing. Measured U64: `Badline Timing` `Enabled` reads `$03` at index 3, `Disabled` reads `$83`; a 1 MHz loop with bit 7 set ran 1151 iterations against 1088 with bit 7 clear. Write bits 6-4 as 0. |
| `$D030` | bit 0 = turbo enable, only in `TurboEnable Bit` mode |
| `$D07A` / `$D07B` | write-only. A write to `$D07A` selects 1 MHz (`$D031` then reads `$00`), a write to `$D07B` selects `CPU Speed`; reads of `$D07A` return `$FF`. They act only in the registers mode (`U64 Turbo Registers` on U64, `C64U Turbo Registers` on C64U) and `TurboEnable Bit` mode (measured U64) (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20). |
| `$D0BC` | read-only SuperCPU detection byte, present when `SuperCPU Detect (D0BC)` = `Enabled` |

Speed index to MHz (index 15 = top speed of the model; the register does not report the model):

| Index | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| U64 / Elite MK1 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12 | 14 | 16 | 20 | 24 | 32 | 40 | 48 |
| Elite II / C64U | 1 | 2 | 3 | 4 | 6 | 8 | 10 | 12 | 14 | 16 | 20 | 24 | 32 | 40 | 48 | 64 |

Code: `lda $d031 / cmp #$ff / beq no_turbo` (Off, Manual or no Ultimate); `lda #$0f / sta $d031` = top speed with stock stalls; `lda #$8f / sta $d031` = top speed without stalls; `lda #0 / sta $d031` = 1 MHz.

Timing (measured U64 and C64U 2026-11-13, PAL; rerun: c64://ultimate/hardware#rerun):
- The CPU gets one sub-slot per phi2 less than the nominal factor at the two top entries: 47 cycles per phi2 at 48 MHz (2,961 per line), 63 at 64 MHz (3,969 per line). Up to 32 MHz the count equals the nominal factor. The VIC-II keeps priority, and CIA timers, raster and SID run in C64 time.
- Cycles per PAL frame at 48 / 64 MHz: screen blanked 923,875 / 1,238,387; screen on 873,784 / 1,170,907; screen on plus 8 double-height sprites 836,375 / 1,121,520. At 1 MHz: 19,656 / 18,575 / 17,783. Badlines cost 5.5 % at every speed and 8 sprites a further 4.1 %. With `$D031` bit 7 set the screen-on loss is below 0.2 %. In registers mode `Badline Timing` sets the starting value of `$D031` bit 7 (`Enabled` `$03`, `Disabled` `$83`; 4,351 against 4,603 loop passes at 4 MHz on the C64 Ultimate, 2026-11-20). The bench writes `$D031` bit 7 itself, so its counts do not depend on the item.
- I/O reads are slower than RAM at high speed: a `lda $D012` loop ran at 42 of 47 cycles per phi2 at 48 MHz and 56.5 of 63 at 64 MHz. `sta $D020` runs at RAM speed. A CIA read loop reached 8.8 cycles per phi2 at most (7.5 at 8-12 MHz). `sta abs,x` to I/O adds a dummy read.
- Accesses to the cartridge port and to real SID chips in the sockets run at 1 MHz; UltiSID writes stay inside the FPGA.
- IEC bit-banging and cycle-counted 1 MHz raster code fail under turbo. KERNAL `LOAD` from a 1541 (IEC) worked at 16 and 48 MHz (measured U64).
- The core keeps 1 MHz for a while after a start, whatever `$D031` or `CPU Speed` hold (U64 3.15a; same on both) (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20): 4.17 s after a REST `machine:reset` (also in `Manual` mode), 2.6 s after the first instruction of a PRG started by `run_prg`, 3.9 s after the first instruction of a program loaded by `load_prg` and started with a typed `SYS` (`upload_run_asm`). One `$D031` write is enough; repeated writes do not shorten the wait. A program started later than 4.2 s after the last reset or start sees the speed at once. Wait until two consecutive timing loops agree before timing-critical code.
- Measuring the speed: no register reports MHz. Disable interrupts, time a fixed-cycle loop against `$D012` or a CIA2 timer, accept when two consecutive results agree, else rewrite `$D031` and retry a bounded number of times. The benchmark programs (c64://ultimate/bench) do this.
- A program that uses turbo also has a 1 MHz path and prints the setting that enables turbo.

## Multiple SIDs

Recipe, address map, mixer and detection: c64://ultimate/multisid.

- Two UltiSIDs (in the FPGA) and two SID sockets. `UltiSID Range Split` = `1/4 (A7,A8)` gives 8 UltiSID windows (24 voices); each socket adds one SID (10 SIDs), or two with a dual-SID chip (12). Items in store `SID Addressing`: `SID Socket 1 Address`, `SID Socket 2 Address`, `UltiSID 1 Address`, `UltiSID 2 Address`, `UltiSID Range Split`, `Ext DualSID Range Split`, `Auto Address Mirroring` (default `Enabled`) (`software/u64/u64_config.cc:416-426`).
- Addresses: `Unmapped`, `$D400` to `$D7E0` and `$DE00` to `$DFE0` in steps of `$20`. SIDs in `$DE00-$DFFF` collide with the REU and UCI.
- Mixer store `Audio Mixer`: `Vol`/`Pan` for UltiSID 1, UltiSID 2, Socket 1, Socket 2; split parts share their UltiSID's pan. The UDP audio stream carries the mixer output.
- Run-time setup from the C64: UCI LOAD_CONFIG. Detection: UCI `GET_HWINFO` sub 1 lists the two UltiSIDs and each enabled socket (not split parts); test each mapped window with ENV3 at 1 MHz (see c64://ultimate/multisid).

## Detecting an Ultimate and its model

1. UCI: `lda $DF1D / and #$7F / cmp #$49`. Needs `Command Interface` = `Enabled` (default `Disabled`); with it off the C64 sees no Ultimate. An EasyFlash or C128 std-IO subtype 1/2 `.crt` switches UCI on by itself (section I/O area).
2. Turbo: `$D031` not `$FF` = turbo registers enabled; `$FF` does not exclude an Ultimate.
3. Model: UCI `04 28 00` (GET_HWINFO sub 0) returns the product string of the table in "Models". Compare case-insensitively on `ultimate`, then tell 48 from 64 MHz with the speed probe.
4. Host: `GET /v1/info` returns `product`, `firmware_version`, `git_commit_hash`, `fpga_version`, `hostname`, `unique_id`, `ethernet_mac`, `wifi_mac` (if fitted) and, on the U64 family, `core_version` (measured U64). `c64://platform/status` reports the active backend.
5. Features: send the command; `21,UNKNOWN COMMAND` means the firmware lacks it.

## I/O area `$DE00-$DFFF`

| Range | Device |
|---|---|
| `$DF00-$DF0A` | REU (c64://ultimate/reu). Reads of `$DF0B-$DF17` return `$FF` (`fpga/cart_slot/vhdl_source/reu.vhd:429-487`). No Ultimate product has the extended REU registers `$DF0C-$DF0F`: every public top level and the U64, U64 Elite II and C64 Ultimate images build the REU without them; measured on U64 core 1.50, reads return `$FF` and writes are ignored. |
| `$DF1B-$DF1F` | UCI (`$DF1C-$DF1F`; `$DF1B` = IEC device number); at `$DE1B-$DE1F` under an EasyFlash `.crt`; c64://ultimate/uci |
| `$DF20-$DFFF` | Ultimate Audio sampler, when `Map Ultimate Audio $DF20-DFFF` = `Enabled` (default `Disabled`) |
| `$DE00`, `$DF00` or `$DF80` | ACIA 6551 (SwiftLink), item `ACIA (6551) Mapping`: `Off`, `DE00/IRQ`, `DE00/NMI`, `DF00/IRQ`, `DF00/NMI`, `DF80/IRQ`, `DF80/NMI` (default `Off`, `software/io/acia/modem.cc:46,69`) |
| `$DE00-$DFE0` | optional SID placements |

A loaded `.crt` decides which Ultimate devices stay on (`software/io/c64/c64.h:243-258`, `c64_crt.cc:468-648`, `c64.cc:1358-1430`):

| CRT class | Switched off | Forced on |
|---|---|---|
| `PROHIBIT_DEXX` | ACIA at `$DE00` | - |
| `PROHIBIT_DFXX` | ACIA at `$DF00`, REU, UCI at `$DF1C`, sampler | - |
| `PROHIBIT_IO` | all of the above | - |
| EasyFlash subtype 1 | ACIA, sampler | UCI at `$DE1C`; REU follows its setting |
| EasyFlash other subtypes | ACIA, REU, sampler | UCI at `$DE1C` |
| C128 std-IO subtype 1 / Final Cartridge III subtype 1 | ACIA, sampler | C128 subtype 1: UCI at `$DF1C` |
| C128 std-IO subtype 2 | ACIA at `$DF00`/`$DF80`, sampler | UCI at `$DF1C` |

"Forced on" applies even when `Command Interface` is `Disabled`. A CRT game uses the REU, sampler or ACIA only if its type leaves them on.
- The ACIA's Turbo232 register sets the modem baud rate, not the CPU speed.
- The ACIA also emulates a network modem: it dials out with `ATDT host:port` and listens for incoming TCP connections on `Listening Port` (default 3000), answering with RING and CONNECT (`software/io/acia/modem.cc:60-95`; measured on Ultimate 64 Elite 3.15a, 2026-11-30). See c64://ultimate/networking.
- Real-time clock: UCI DOS `GET_TIME`; there are no memory-mapped RTC registers.

## Ultimate Audio sampler (`$DF20-$DFFF`)

A sample player that reads from Ultimate memory (normally the REU area). Enable `Map Ultimate Audio $DF20-DFFF` (store `C64 and Cartridge Settings`, default `Disabled`, `software/io/c64/c64.cc:96`). The FPGA has 8 voices of 32 registers; the C64 window starts at voice 0, so voice n is at `$DF20 + 32*n` for n = 0 to 6 and voice 7 is not reachable (`fpga/cart_slot/vhdl_source/slot_server_v4.vhd:953-958`, `fpga/ip/busses/vhdl_source/slot_to_io_bridge.vhd:61-65`). Register map from `fpga/io/sampler/vhdl_source/sampler_regs.vhd` and `sampler_pkg.vhd`:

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

- Reads: even offsets return the IRQ status bits of all voices (`$00` when no voice has a pending interrupt) and odd offsets return `$10`, as `fpga/io/sampler/vhdl_source/sampler_regs.vhd` shows. The voice registers are write-only, so there is no read-back check.
- Detecting the sampler: one read of `$10` proves nothing. With `Map Ultimate Audio $DF20-DFFF` = `Disabled` the area is open bus: the value read is whatever the C64 bus carries, and it is `$10` now and then. Measured by RunStopRestored on a C64 Ultimate, firmware 1.2.1, mapping off: 65,536 reads of `$DF21` returned `$10` 34, 43 and 37 times in three runs, 65,536 reads of `$DF23` 58, 37 and 36 times (about 1 read in 1,500), never twice in a row. With the mapping on, all reads returned `$10`. A start-up check that waits for one `$10` therefore passes about every second time with the mapping off, and the program then plays silently. Require many reads in a row, for example 256 reads of `$DF21` and `$DF23`, all `$10`, and also require the even-offset reads (`$DF20`, `$DF22`) to return the IRQ status (`$00` when idle). That separated the two cases every time in the reporter's runs. Open bus can be constant: REST `machine:readmem` of `$DF20-$DF27` with the mapping off returned `8d 8d 8d 8d 00 8d 8d 8d` and `85 85 85 85 00 85 85 85`. If the VIC fetches `$10` constantly at that moment (for example from a screen filled with `$10`), a run of 256 reads of `$10` is a false positive. The even-offset check does not have that weakness as long as the open-bus value is not `$00`, which is why both checks are needed. Run the check with the screen contents and VIC fetches that the program will use.
- The end-of-sample interrupt (control bit 2) drives the C64 IRQ line (`slot_to_io_bridge.vhd:35,51`); clear it at `+$1F`. Not verified on hardware.
- Samples are signed (8-bit data has its centre at 0), 16-bit samples are little-endian; the start address has 26 bits and the length 24 bits (`sampler2.vhd:175-225`, `sampler_pkg.vhd`).
- No register returns the current play position. A program that streams must time its refills from the sample rate or from the end-of-sample interrupt.
- Interleave (control bit 6): from the source, the voice steps two samples per output sample. Two voices with start addresses one sample apart and pan 0 and 15 would then play an L,R interleaved buffer. Not verified on hardware.
- Do not leave repeat-B equal to the length with repeat off: in the source the length test is skipped at that step (`sampler2.vhd:145-152`). Not verified on hardware.
- Data format, rate choice and a ring buffer for audio longer than the REU: c64://ultimate/streaming.
- The FPGA registers have no reset input: at power-up volume is 32, pan 8, rate 0, start 0, length 0. On every C64 reset the firmware writes control 0 and volume 0 to all 8 voices (`software/io/audio/sampler.h:35-42`, called from `command_intf.cc:130`); pan, rate, addresses and lengths keep their values. Write every register of a voice before setting the enable bit.
- The start address is an SDRAM address; the REU begins at `$1000000`, so REU offset X is start address `$1000000 + X` (`reu.vhd:19`).
- Sample rate = 6.25 MHz / (rate + 1): `sampler2.vhd` normalises its clock to 50 MHz and serves the 8 voices in turn. Measured U64: 21,949 Hz at rate 283, 43,517 Hz at 141, 10,909 Hz at 567, all within 1.2 % below the formula.
- Clearing the enable bit stops the voice but keeps its last sample as a constant output level (`sampler2.vhd`, state `idle` and `finished` keep `sample_out`); write volume 0 as well to silence it.
- Mixer items `Vol Sampler L`, `Vol Sampler R`, `Pan Sampler L`, `Pan Sampler R` (c64://ultimate/multisid).
- REST `runners:modplay` loads a MOD into REU offset 0 and plays it through this sampler; it answers 501 when the FPGA has no sampler (`software/api/route_runners.cc:230-266`).

## Data streams (U64 family and C64U; not U2 family)

UDP streams to a host. Store `Data Streams`: `Stream VIC to` (default `239.0.1.64:11000`), `Stream Audio to` (`239.0.1.65:11001`), `Stream Debug to` (`239.0.1.66:11002`), `Debug Stream Mode` (`6510 Only`, `VIC Only`, `6510 & VIC`, `1541 Only`, `6510 & 1541`, `6510 w/IEC`, `6510 & VIC w/IEC`).
- REST `PUT /v1/streams/{video|audio|debug}:start?ip=<addr[:port]>` and `:stop` (`software/api/route_streams.cc:20-115`). Without a port: 11000 video, 11001 audio, 11002 debug. `ip` is an address, a host name or a multicast group 232.0.0.0-239.255.255.255. Errors: 404 for an unknown stream name or an unresolvable host, 500 when the wired Ethernet link is down or has no IP. `:stop` on a stopped stream returns 200.
- The streams leave through the wired Ethernet port even when WiFi carried the request. Video and debug share hardware: starting video stops debug.
- `palette=1` (video only; otherwise 400; in public master since PR 871 (2026-10-23), not in C64 Ultimate firmware 1.2.1, which answers 400 `Function start does not have parameter palette` to `palette=0` and `palette=1`, measured by RunStopRestored; `api/route_streams.cc`): the device also sends 60-byte palette packets, twice per second: video header with line 239, 384 pixels, 1 line, 4 bpp, encoding 1, 16 RGB triples from byte 12, bytes 0-1 a counter. The setting is device-wide; the most recent `start` sets it. A video parser skips or decodes packets with encoding 1.
- Video header (12 bytes, little-endian): sequence u16, frame u16, line u16 (bit 15 = last packet of the frame), pixels per line u16, lines per packet u8, bits per pixel u8, encoding u16. Measured U64: 384x272 pixels, 4 bpp, 68 packets of 4 lines (780 bytes), 50 frames per second, encoding 0.
- Audio packet: 2-byte sequence, then 192 stereo frames of signed 16-bit samples, 47,982.89 Hz on PAL (measured U64).
- After each video or audio start the device sends one 2-byte datagram `00 00` from another source port (measured U64); a receiver ignores datagrams shorter than a header.
- The U2 family builds do not contain these routes (`target/u64*/.../Makefile` list `route_streams.cc`; the U2 makefiles do not), so they answer 404.

## Host REST and network

- `X-Password` header: when `Network Password` (store `Network Settings`) is not empty, every REST request needs it; a wrong or missing header gives 403 `Forbidden.`.
- U64 family only: `PUT machine:poweroff` and `machine:input` (U2 family: 501, `software/api/route_machine.cc:186-216`, `route_input.cc:718-747`); `machine:debugreg` (read/write the FPGA debug register `$D7FF`) and the `streams` routes (U2 family: route absent, 404). All products: `machine:reset|reboot|pause|resume|menu_button|menu_screen|readmem|writemem|measure|heap`, `runners:*`, `drives`, `configs`, `files/{path}:info|create_d64|create_d71|create_d81|create_dnp`, `GET /v1/help?command=`, `GET /v1/version` (returns `0.1`), `GET /v1/info`.
- `GET machine:readmem`: `length` 1-65536, default 256; length 0 or 65537 gives 400 `Invalid length`; a range past `$FFFF` gives 400 `Memory read exceeds location $FFFF` (measured U64). The read is a DMA read in the current bank configuration: `$A000` and `$E000` return ROM when ROM is banked in, and a read of `$DD0D` clears the CIA2 interrupt flags as a CPU read does (measured U64).
- `PUT machine:writemem?address=<hex>&data=<hex>`: 1-128 bytes; 129 bytes give 400 `Maximum length of 128 bytes exceeded...` and write nothing. `POST machine:writemem?address=<hex>` with the bytes as body: a start plus length past `$FFFF` gives 400, but a 65,537-byte body at `$0000` returned 200 `0000-FFFF` and dropped the last byte (measured U64). Writes go through the current bank configuration, so `$D020` reaches the VIC while I/O is mapped.
- Route names are matched before percent-decoding: `machine%3Areadmem` and `inf%6F` answer 404. Escapes inside a parameter segment are decoded (`files/%2FTemp:info` = path `/Temp`), and `..` is not normalised (`configs/%2E%2E` = category `..`) (measured U64). The bridge rejects dot segments before sending.
- `files/{path}:info` with a wildcard returns the first match only; `**` behaves as `*`; no match: 404 `FILE DOESN'T EXIST`; missing root: 404 `PATH DOESN'T EXIST` (measured U64).
- `configs` GET and PUT accept `*` and `?` in category and item, case-insensitive; PUT changes the first match; POST `/v1/configs` matches names exactly. REST changes live in RAM until `PUT configs:save_to_flash`.
- `runners:run_prg` and `runners:load_prg` with `file=` apply a sidecar `.cfg` of the same name; `run_crt` and the POST upload variants do not (measured U64).
- TCP port 64 is the Ultimate DMA Service (item `Ultimate DMA Service` in `Network Settings`, default `Enabled`, optional `Network Password`): a host, or a C64 program on another Ultimate, can write C64 RAM and the REU while the machine runs (`software/network/network_config.cc:22`, `socket_dma.cc:28-57`). Frame format, limits and the security consequence: c64://ultimate/networking.
- UDP port 64 ("Ultimate Ident Service", item `Ultimate Ident Service` in `Network Settings`): a datagram is answered with product, firmware and host name; a datagram starting with `json` gets a JSON reply (`software/network/socket_dma.cc:650`; measured U64 with unicast datagrams).

## Other features

- Runtime palette: UCI control commands `$51-$54` (U64 family; public master since 2026-09-03; c64://ultimate/uci). `Palette Definition` selects a `.vpl` file as the fixed palette.
- HDMI scan lines, `Analog Video Mode` and `Adjust Color Clock` change the video output only, not C64 timing. There is no second VIC, no extra video mode and no extended VIC register.
- `Joystick Swapper`, `Mouse Mode`, `DMA Load Mimics ID:`, `Fast Reset` and `Burst Mode Patch` are launch and input settings; a program cannot read them.

## Case light and keyboard LEDs (C64U) {#leds}

All statements in this section are measured on a C64 Ultimate (firmware 1.2.1; camera stills and video, single LEDs on 2026-11-30); the public source does not contain the keyboard controller, `$D037` or the `Keyboard Lighting` category. Settings change at once through `c64_config` and are lost at power-off unless saved. Left and right are as seen by the person typing.

| Group | Category | Window | LEDs | Bytes per LED |
|---|---|---|---|---|
| Keyboard | `Keyboard Lighting` | `$D300-$D3D4` | 71 (0-70), one per key and five under the space bar | green, red, blue |
| Case light | `LED Strip Settings` | `$D200-$D2FB` | 84 (0-83), three strips | red, green, blue |

### Writing LEDs

1. Set `LedStrip Mode` of the group to `Programmatic`. Groups in `Programmatic` are not animated.
2. Write `$11` to `$D037`: `$D200-$D3FF` switch from VIC mirrors to the LED controllers. Without this write the LED writes have no effect; a C64 reset clears it.
3. LED n uses 3 bytes at window offset 3n (address column below).
4. Write the intensity to `$xxFE` (`$FF` was the brightest value written; the camera saturates from `$40`, `$00` is dark), then any value to `$xxFF`, which latches and shows the colours. Write it last.

Light the `A` key (LED 34) red, from a program and over REST:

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

A PUT took 17 ms; a POST with a body took 195 ms regardless of size. Each request stalls the C64 CPU for the DMA. Moving one LED (6 bytes plus latch, 2 requests) reached 30 updates per second; a full frame (213 or 252 bytes, 3 requests) 13 per second. A 6502 loop wrote 600 colour-plus-latch sequences in at most 4 jiffies. The colours stay until overwritten, also after the program ends or the C64 resets. UCI and the config API have no per-LED control and no LED read-back; reading `$D200-$D3FF` after `$D037` = `$11` returns `$FF` (2026-11-20).

### Keyboard: LED to key

The wiring runs along the space bar from right to left (0-4), then through the rows from bottom to top, alternating in direction: 5-20 left to right, 21-36 right to left, 37-52 left to right, 53-69 right to left. Each row includes its function key.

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

### Case light: LED to position

LEDs 0-29 run along the lower front edge and 30-59 along the upper front edge, both left to right (the lower strip also lights the table surface). LEDs 60-83 run left to right inside the case under the keys, from the left edge of the key block to its right end, short of the function keys; their light spreads over several keys. Columns of the two front strips are evenly spaced over the case width; the column given for 60-83 is its order, and that strip ends about four columns short of the right end.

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

Items in both categories: `LedStrip Mode` (`Off`, `Fixed Color`, `SID Music`, `Rainbow`, `Rainbow Sparkle`, `Sparkle` (case light only), `Default`, `Programmatic`), `LedStrip Pattern` (case: `SingleColor`, `Left to Right`, `Right to Left`, `Serpentine`, `Outward`; keyboard: `Single Color`, `Left to Right`, `Right to Left`, `Outward`, `Circular`), `Strip Intensity` 0-31, `Fixed Color` (25 hues `Red` to `White`), `Color tint`, `LedStrip SID Select`, `LedStrip Auto SID Mode`. Observed on the case light:

| Setting | Observation |
|---|---|
| `SID Music` | The envelopes of voices 1, 2 and 3 of the selected UltiSID drive red, green and blue. Waveform, pitch, filter and volume had no visible effect. A physical SID does not drive the lights. |
| `Auto SID Mode` `Enabled` | In `Fixed Color` and `Default`, a sounding voice on the selected UltiSID switches to the `SID Music` display, whether the SID player or another program plays; about 4 s of silence returns to the set mode. `Off` stays off. With the tune on a physical SID nothing changes. |
| `Default` | A static amber, independent of `Fixed Color`. |
| `Sparkle`, `Rainbow Sparkle` | Amber, or a rainbow, with brief bright spots. |
| Patterns | A new colour enters at the left, the right or the centre and takes about 1 s to travel. |

Keyboard hazard: after a session with the keyboard in `Programmatic`, the firmware stopped updating the keyboard LEDs; mode, pattern, colour and intensity changes, a C64 reset and clearing `$D037` had no effect, while direct register writes still worked. On the unit measured on 2026-11-30, mode changes also had no effect after a REST power-off and 60 s without power. Games use `Fixed Color` or `Rainbow` for the keyboard, and set their own colours only if the program keeps control until the user restores the lighting.

## VICE versus an Ultimate

| Feature | VICE |
|---|---|
| Turbo `$D030/$D031` | not emulated (reads `$FF`) |
| UCI `$DF1B-$DF1F`, palette commands, HTTP/network | not emulated |
| REU | emulated; 1 byte per cycle (VICE 3.10, measured); a transfer wraps inside a 512 KB block |
| UltiSID split and mirroring, Ultimate Audio, LEDs | not emulated |

Test program logic in VICE; test timing, turbo, REU rates and palette on hardware.

## Rerun the benchmark {#rerun}

Every "measured" figure here, in c64://ultimate/reu and in c64://gamedev/architecture comes from `data/ultimate/bench/` (c64://ultimate/bench; `results/summary.md`).
With c64bridge: `c64_config` `get`/`set` `Turbo Control` (never `save_flash`), `c64_program` `upload_run_asm` with the edited program, wait, one `c64_memory` `read` of `$C000` length 3840, decode, restore the settings. From a shell: `npm run bench:turbo -- --host <ip> --suite full`.

## Pitfalls

1. Turbo is optional: check `$D031` and keep a 1 MHz path.
2. `$D030-$D03F` and `$D07A-$D0BC` are not free RAM. Only speed indexes 0-3 mean the same MHz on every model.
3. REST memory access (`c64_memory`) stalls the CPU and disturbs timing-critical code.
4. Fastloaders under turbo: KERNAL IEC LOAD works at 16 and 48 MHz (measured U64); test each fastloader.
5. Code that matches product strings accepts unknown names.

## Not verified

| Claim | What would settle it |
|---|---|
| A C64 Ultimate firmware other than 1.2.1 offers a `Turbo Control` label other than `C64U Turbo Registers` (measured on C64 Ultimate, firmware 1.2.1, 2026-11-20) | `GET /v1/configs/U64%20Specific%20Settings/Turbo%20Control` on each C64U firmware |
| Elite II `Programmatic` LED byte layout in `$D200-$D2FF` | camera test as in the C64U section on an Elite II |
| What ends the keyboard LED hazard | C64U: on a unit whose keyboard follows `Fixed Color`, reproduce the hazard and try longer power removal |
| `$D2xx`/`$D3xx` behaviour of `Rainbow`, `SID Music` and the sparkle modes on the keyboard | camera test on a unit whose keyboard follows the firmware modes |
