# REU (RAM Expansion Unit) on Ultimate Devices

**Summary:** Ultimate devices emulate a REU with the register set of the Commodore 1700, 1764 and 1750 (128 KB to 16 MB) in SDRAM, with the registers at `$DF00-$DF0A`. <!-- A:REU-001 -->
DMA stalls the CPU. <!-- A:REU-002 -->
REU contents survive C64 resets (a marker survived a REST `machine:reset` and a new `run_prg`, measured on a C64 Ultimate 1.2.1, 2026-12-10). <!-- A:REU-003 -->
The REU is disabled by default. <!-- A:REU-004 -->
No REST endpoint writes REU data under the caller's control: data gets in through boot-time preload, UCI LOAD_REU from game code (DOS `21`, or Control `04 08` for the configured preload image), or a stash stub. <!-- A:REU-005 -->
Games use it for level data, charset/sprite/bitmap streaming and sample storage.
**Read when:** storing or streaming game data via the REU, writing DMA routines, or deciding how to load an REU image.

Sources: REU gateware `fpga/cart_slot/vhdl_source/reu.vhd` and `reu_pkg.vhd`, and firmware, of GideonZ/1541ultimate `8094c166` (2026-12-03; the REU files are the same as in `700c7f2fa` and in tag `v3.15a`); VICE 3.10 `src/c64/cart/reu.c`. The U64-family top level that instantiates `reu.vhd` is not public. "Measured" = benchmark of 2026-11-13 on an Ultimate 64 Elite (firmware reported as 3.15a, build not recorded) and a C64 Ultimate firmware 1.2.1 (c64://ultimate/bench; raw data `data/ultimate/bench/results/*.json`), or "measured U64" = Ultimate 64 Elite, firmware reported as 3.15a (build not recorded), 2026-11-20. The Ultimate 64 Elite II was not measured. Related: c64://ultimate/uci (LOAD_REU commands), c64://ultimate/hardware (turbo, `$DE00-$DFFF` map), c64://memory/map, c64://io/spec.

## Configuration

Category "C64 and Cartridge Settings" (`software/io/c64/c64.cc:137-138,167-171`; set with `c64_config` before the program starts):

| Item | Values | Default |
|---|---|---|
| `RAM Expansion Unit` | Disabled, Enabled, GeoRAM Mode (mutually exclusive with REU) | Disabled | <!-- A:REU-010 -->
| `REU Size` | 128 KB, 256 KB, 512 KB, 1 MB, 2 MB, 4 MB, 8 MB, 16 MB | 2 MB | <!-- A:REU-011 -->
| `REU Preload` | Disabled, Enabled | Disabled | <!-- A:REU-012 -->
| `REU Preload Image` | path, max 31 characters | `/Usb0/preload.reu` | <!-- A:REU-013 -->
| `REU Preload Offset` | 0 KB, 128 KB, 256 KB, 512 KB, 1 MB, 2 MB, 4 MB, 8 MB, 16 MB | 0 KB | <!-- A:REU-014 -->

- A cartridge definition that prohibits the REU switches it off when a `.crt` is loaded; which types do so is listed in c64://ultimate/hardware (I/O area). <!-- A:REU-020 -->
- A cartridge that requires `CART_MAXREU` forces the size to 16 MB whatever `REU Size` says; `runners:modplay` uses such a cartridge. <!-- A:REU-021 -->
- REU addresses wrap at the configured size: an address value written with bits above `REU Size` is masked (`reu.vhd:127-140`), so it aliases to the start (the size detection below relies on this). A transfer that starts inside the REU and runs across its end does not wrap at the configured size: without the extended registers it wraps inside the current 512 KB block (see the 512 KB wrap rule). <!-- A:REU-022 -->
  A program measures the size at startup and, if the REU is missing or too small, prints a message naming `RAM Expansion Unit` and `REU Size` instead of starting. <!-- A:REU-023 -->
- REU contents survive a C64 reset, `machine:reset` and `run_prg`: the firmware has no code that clears the SDRAM area on those paths; a marker at `$123450` survived a REST `machine:reset` and a new `run_prg` (measured on a C64 Ultimate 1.2.1, 2026-12-10, and U64 `ea0ec543`, 2026-12-04; `reboot` not tested). <!-- A:REU-024 -->
  They are lost at power-off (SDRAM). <!-- A:REU-025 -->

## Registers (`$DF00-$DF0A`)

| Addr | Name | Meaning |
|---|---|---|
| `$DF00` | Status (R) | b7 IRQ pending, b6 END OF BLOCK, b5 FAULT (verify mismatch), b4 = 1 when `REU Size` >= 256 KB (not a size probe), b3-0 version `0`. **Reading clears b6, b5 and the IRQ**: read once, keep a copy. | <!-- A:REU-030 -->
| `$DF01` | Command | b7 EXECUTE, b5 AUTOLOAD, b4 FF00 (1 = run at once, 0 = wait for a write to `$FF00`), b6 and b3-2 are stored and read back but unused, b1-0 type: 00 stash (C64 to REU), 01 fetch (REU to C64), 10 swap, 11 verify | <!-- A:REU-031 -->
| `$DF02/03` | C64 address lo/hi | reads return the advancing address | <!-- A:REU-032 -->
| `$DF04/05/06` | REU address lo/mid/bank | bank = 64 KB units; without the extended registers `$DF06` reads bits 7-3 as 1 (`reu.vhd:461-465`) | <!-- A:REU-033 -->
| `$DF07/08` | Length lo/hi | 0 = 65536 bytes; reads return remaining count | <!-- A:REU-034 -->
| `$DF09` | IRQ mask | b7 enable, b6 on END OF BLOCK, b5 on FAULT; bits 4-0 read 1 | <!-- A:REU-035 -->
| `$DF0A` | Address control | b7 fix C64 address, b6 fix REU address (not cleared by transfers); bits 5-0 read 1 | <!-- A:REU-036 -->

Command bytes: `$90` stash, `$91` fetch, `$92` swap, `$93` verify (execute, immediate, no autoload); `$B0-$B3` same with autoload; `$80-$83` wait for `$FF00` write. <!-- A:REU-040 -->
- Without autoload, after a transfer both base addresses point past the last byte and length reads 1: consecutive blocks can continue without rewriting REU address, but length and C64 address must be set again as needed. <!-- A:REU-041 -->
  With autoload the base values are restored (repeat the same transfer with only `$DF01`). <!-- A:REU-042 -->
- Swap: both memories read, then both written. <!-- A:REU-043 -->
  Verify stops at the first mismatch: FAULT is set and END OF BLOCK is not. <!-- A:REU-044 -->
  On a mismatch the Ultimate REU leaves the C64 and REU address registers at the mismatching byte, leaves the length at the bytes not yet verified including the mismatching one, and does not apply autoload (`reu.vhd:171-178,349-354`; measured on a C64 Ultimate 1.2.1, 2026-12-10: a mismatch at byte 3 of 8 left status `$30`, C64 address `$C103`, REU address `$0103` (bank register `$F8`) and length 5, with and without autoload). <!-- A:REU-045 -->
  A real REU and VICE 3.10 point one byte past the mismatching byte and apply autoload; a program must not depend on either behaviour (experiment below the table of differences). <!-- A:REU-046 -->
  Clear FAULT first by reading `$DF00`. <!-- A:REU-047 -->
- C64 address wraps at `$FFFF`. <!-- A:REU-048 -->
  `$DF0A = $80` (fix C64 address): a fetch writes every REU byte to one location, at DMA speed (too fast to play samples). <!-- A:REU-049 -->
  `$40` (fix REU address): a fetch fills memory with one byte. <!-- A:REU-050 -->
- The extended registers `$DF0C-$DF0F` (size mask, start delay, rate divider, and length bits 23-16 for a DMA transfer above 64 KB) exist only in a gateware build with the option `g_extended` set (`reu.vhd:253-266,469-471`). <!-- A:REU-051 -->
  The public top levels of the U2, U2+ and U2+L images set the option to false (`g_extended_reu => false`), and the top-level default is false. <!-- A:REU-052 -->
  The U64, U64 Elite II and C64 Ultimate top levels are not public. <!-- A:REU-053 -->
  On the Ultimate 64 Elite build `ea0ec543` (core 1.50) and the C64 Ultimate 1.2.1 the registers read `$FF` before and after a write of `$55` (measured 2026-12-10 on the C64 Ultimate, 2026-12-04 on the U64); no Ultimate image is known to have them. <!-- A:REU-054 -->
- While the REU is idle it drives reads of `$DF00-$DF17`; `$DF0B` and `$DF0F-$DF17` read `$FF`. `$DF0C-$DF0E` read `$FF` in a build without `g_extended` (every public U2-family top level) and return the size mask, start delay and rate divider in a build with it (`reu.vhd:427-473,483-486`). <!-- A:REU-055 -->
  Writes change only `$DF01-$DF0A` (`reu.vhd:208-266,429-487`). <!-- A:REU-056 -->
  `$DF18-$DF1F` belong to UCI. <!-- A:REU-057 -->
  Use only `$DF00-$DF0A`. <!-- A:REU-058 -->

## Timing, stall, size, wrap

- The CPU is halted for the whole transfer: the REU holds the DMA line from the start of a transfer until its last byte, so no wait loop is needed and the status is valid on the next instruction. <!-- A:REU-060 -->
  An interrupt request raised during a transfer is handled after it: a CIA timer interrupt due 200 cycles into a 32 KB stash ran once, after the transfer (measured on a C64 Ultimate 1.2.1, 2026-12-10, and U64 `ea0ec543`, 2026-12-04: 34,760 and 34,473 cycles after the start). <!-- A:REU-061 -->
  Opening the Ultimate menu pauses a running transfer between bytes (`inhibit`, `reu.vhd:34,322,374`). <!-- A:REU-062 -->
- Measured 2026-11-13 on Ultimate 64 Elite (fw reported as 3.15a) and C64U fw 1.2.1, PAL, 16 MB REU; rerun: c64://ultimate/hardware#rerun or c64://ultimate/bench. <!-- A:REU-063 -->
  The rate per PHI2 tick depends on the CPU turbo setting. At 1 MHz it is 1 byte per tick (0.985 bytes per microsecond on PAL). U64 screen-blanked fetches at 1, 2 and 3 MHz move about 1.00, 2.00 and 2.98 bytes per PHI2 tick, and C64U screen-blanked fetches at 1, 2 and 3 MHz move about 1.00, 2.00 and 2.97 bytes per PHI2 tick (bench JSON). <!-- A:REU-064 -->
  Bytes per microsecond, stash / fetch, screen blanked: 1 MHz 0.99 / 0.99, 2 MHz 1.97 / 1.97, 3 MHz 2.95 / 2.93 (U64) and 2.96 / 2.93 (C64U). <!-- A:REU-065 -->
  Top speed: U64 48 MHz 5.1 / 3.6, C64U 64 MHz 7.8 / 4.3. <!-- A:REU-066 -->
  Not monotonic: U64 4 MHz fetch 2.0 and 6 MHz stash 3.0; C64U 10 MHz stash 4.9 against 7.7 at 8 MHz. <!-- A:REU-067 -->
  Floors from 6 MHz up: U64 3.0 / 2.6, C64U 4.9 / 2.9. <!-- A:REU-068 -->
- With the screen on and badlines the measured rate is 2 to 9 % lower depending on speed and device (5 % at 1 MHz); with `$D031` bit 7 set the difference is under 1 % (measured at 1 MHz, 12 or 14 MHz and top speed). <!-- A:REU-069 -->
  Each transfer has a fixed overhead of 3 to 15 PHI2 ticks (1-byte transfers: 15 at 1 MHz, 3 at top speed). <!-- A:REU-070 -->
- At 64 MHz an unrolled `sta abs` fill (4 cycles per byte at 63 CPU cycles per microsecond) stores 15.75 bytes per microsecond, twice the REU stash rate of 7.8: fill memory with the CPU at top speed. <!-- A:REU-071 -->
- **512 KB wrap:** without the extended registers the REU address bits 23-19 stay at the value written to `$DF06` for the whole transfer while bits 18-0 count (`reu.vhd:137-140`), so a transfer that crosses a 512 KB boundary (`$080000` multiple) wraps inside that block (with `REU Size` 2 MB an 8-byte stash at `$07FFFC` put bytes 5-8 at `$000000` and left `$080000` unchanged, measured on a C64 Ultimate 1.2.1, 2026-12-10). <!-- A:REU-072 -->
  VICE 3.10 does the same (experiment below). <!-- A:REU-073 -->
  Rule: split every DMA so `(addr & $07FFFF) + len <= $080000`; length 0 means 64 KB. <!-- A:REU-074 -->
  Extended builds count all 24 bits and mask them to the configured size. <!-- A:REU-075 -->
- **Size detection** (no UCI command reports it): fetch the byte at REU offset 0, stash back `a^$A5`, fetch again (no REU if it does not hold; restore it). <!-- A:REU-076 -->
  Then for s = 64 KB, 128 KB, ... 8 MB: save bytes at 0 and s, write `a^$A5` at 0 and `a^$5A` at s; if offset 0 now holds the second value the REU aliases at s, so size = s. <!-- A:REU-077 -->
  Restore the bytes. No wrap up to 8 MB means 16 MB. <!-- A:REU-078 -->
  This finds the configured size on an Ultimate; VICE with 256 KB reports 512 KB (see the table of differences). <!-- A:REU-079 -->
  Also verify a magic header and block checksums after loading: a missing or stale REU returns valid-looking stale data without error. <!-- A:REU-080 -->
- **`$FF00` trigger** (b4 = 0): set the command, change `$01` (e.g. to `$34` for RAM under I/O), then store to `$FF00`. <!-- A:REU-081 -->
  With `$01` = `$34` the trigger fetched 256 bytes into RAM under I/O (measured on Ultimate 64 Elite, firmware reported as 3.15a, 2026-12-05). <!-- A:REU-082 -->
  A CPU copy of `$D000-$D0FF`, taken with `$01` = `$34`, matched the stashed bytes (measured on Ultimate 64 Elite, build `ea0ec543`, 2026-12-05); the last byte was `$00` because the test had cleared that source byte before the stash. <!-- A:REU-083 -->
  The VIC registers `$D000-$D02E` kept their values except the raster, light pen and collision registers, which the VIC updates itself (same measurement). <!-- A:REU-084 -->
  A bounce buffer in normal RAM, copied with the CPU, does not depend on the trigger. <!-- A:REU-085 -->
  DMA writes to colour RAM (`$D800`) need I/O mapped in. <!-- A:REU-086 -->
- Turbo: the REU gateware of 2026-08-28 (`g_no_dma_delay`, "no initial delay on U64/U64E2, because of Turbo Mode", commit 59594060b) stops the CPU in the cycle of the `$DF01` write; the earlier gateware inserted one cycle in which the CPU ran on at turbo speed. <!-- A:REU-087 -->
  Rule for every core: disable interrupts from the first register write to the trigger, follow `sta $DF01` with `nop nop`, and put no instruction there that depends on the transfer. <!-- A:REU-088 -->
  Core 1.50 contains this change (measured on Ultimate 64 Elite, build `ea0ec543`, 2026-12-05): with `U64 Turbo Registers` and CPU Speed 48, a 1-byte fetch followed directly by `lda $C000 / sta $C001` left `$C001` different from `$C000` in 0 of 3000 runs (3 runs of 1000). <!-- A:REU-089 -->

## Differences between the Ultimate REU, real REUs and VICE

| Behaviour | Ultimate (`reu.vhd`, source) | VICE 3.10 | Real 1700 / 1764 / 1750 |
|---|---|---|---|
| Address bits above the configured size | an address value above the configured size is masked, so it aliases at the configured size; a transfer running across the end wraps inside its 512 KB block, not at the size, for sizes of 1 MB and above (`reu.vhd:127-140`) | 256 KB: addresses 256 KB to 512 KB are not backed (writes dropped, reads return the floating bus), wrap at 512 KB; 128 KB wraps at 128 KB; larger sizes as the Ultimate (`reu.c:363-430`) | 1764 has 256 KB of DRAM and wraps at 512 KB (VICE source comments) | <!-- A:REU-090 -->
| Status b4 | 1 for 256 KB and larger | 1 for 256 KB and larger, 0 for 128 KB (emulator experiment) | 1764/1750 1, 1700 0 (VICE source comment) | <!-- A:REU-091 -->
| Address registers after a verify mismatch | at the mismatching byte | one past the mismatching byte (emulator experiment) | as VICE (VICE source: "weird behaviour of the 17xx") | <!-- A:REU-092 -->
| Autoload after a verify mismatch | not applied | applied (emulator experiment) | as VICE (assumed) | <!-- A:REU-093 -->
| `$DF06` bits 7-3 | read 1 | read 1 | 1 | <!-- A:REU-094 -->
| DMA cost per byte | 1 PHI2 cycle at 1-3 MHz, see Timing for turbo | stash, fetch and verify 1 cycle, swap 2, plus cycles stolen while the VIC holds BA (`reu.c:816-850,1243-1465`) | 1 cycle (stash/fetch) | <!-- A:REU-095 -->
| Image file for preload | any size up to `REU Size` minus the offset | must have exactly the configured size (`util.c:373`) | not applicable | <!-- A:REU-096 -->

VICE experiments (x64sc 3.10, 2026-12-03, `test/knowledge/reuVice.test.mjs`): with 512 KB, verifying 8 bytes whose fourth byte differs left the C64 address at `$C004`, the REU address at `$0104` and the length at 4 with status `$30` (FAULT plus the size bit); with autoload (`$B3`) the registers were restored to `$C000`, `$0100` and 8. <!-- A:REU-097 -->
With 128 KB the status after a stash was `$40`, with 256 KB `$50`. <!-- A:REU-098 -->
With 256 KB a stash to bank 4 did not change the REU image, and a stash across `$07FFFC` with 1 MB wrote 4 bytes at `$07FFFC-$07FFFF` and 4 bytes at `$000000-$000003`. <!-- A:REU-099 -->

## Recipes (assemble with ca65 and 64tass; the first one ran in VICE 3.10 x64sc with `-reu -reusize 128`)

Load a level from the REU into `$4000` (8192 bytes at REU offset `$010000`): write every register first, `$DF01` last.
```
load_level:
        php
        sei
        lda #$00
        sta $DF02         ; C64 address lo
        lda #$40
        sta $DF03         ; C64 address hi: $4000
        lda #$00
        sta $DF04         ; REU address lo
        sta $DF05         ; REU address mid
        sta $DF07         ; length lo
        sta $DF09         ; no REU interrupt
        sta $DF0A         ; both addresses count up
        lda #$01
        sta $DF06         ; REU bank (64 KB units): offset $010000
        lda #$20
        sta $DF08         ; length hi: $2000 bytes
        lda #$91          ; fetch, execute now, no autoload
        sta $DF01         ; MUST be the last register write
        nop
        nop
        plp
        rts
```
For several levels keep one table row per level (REU lo/mid/bank, length lo/hi, indexed by level number) and load `$DF04-$DF08` with `lda tab,x`. <!-- A:REU-100 -->
The shipped data must not cross a 512 KB boundary and must be at most 64 KB per call (length 0 = 64 KB). <!-- A:REU-101 -->
Stash is `$90`, swap `$92`, verify `$93`. <!-- A:REU-102 -->

Detect an enabled REU (carry set = present; REU byte 0 is restored). A disabled REU does not answer, so this is also the "enabled" check. For the size see "Size detection".
```
reu_present:
        lda #$91
        jsr one           ; tmp = REU[0]
        lda tmp
        sta orig
        eor #$a5
        sta tmp
        lda #$90
        jsr one           ; REU[0] = orig xor $a5
        lda orig
        sta tmp           ; a missing REU leaves tmp = orig, which cannot pass the test
        lda #$91
        jsr one           ; tmp = REU[0] again
        lda tmp
        eor #$a5
        cmp orig          ; equal = the byte came back from REU memory
        php
        lda orig
        sta tmp
        lda #$90
        jsr one           ; restore REU[0]
        plp
        beq yes
        clc
        rts
yes:    sec
        rts
one:    php               ; 1-byte DMA between zero-page byte tmp and REU offset 0
        sei
        ldx #tmp          ; tmp, orig: two free zero-page bytes
        stx $DF02
        ldx #0
        stx $DF03
        stx $DF04
        stx $DF05
        stx $DF06
        stx $DF08
        stx $DF09
        stx $DF0A
        inx
        stx $DF07
        sta $DF01         ; A = command
        nop
        nop
        plp
        rts
```
- In C compilers (Oscar64 reordered stores to constant I/O addresses once) write the register sequence as one inline-assembly block, and re-read the first byte of a fetched buffer through a volatile pointer. <!-- A:REU-103 -->

## Getting data into the REU

| Path | Works from host? | Notes |
|---|---|---|
| UCI DOS LOAD_REU (`01 21`, open file first) | by a running program | recommended for shipped games; file to REU without the C64; one command moves up to 16 MB minus the start; see c64://ultimate/uci. In firmware master since the merge of 2026-11-10 (commit `4ba445001`, PR 1069; not in 3.15a or in the bench build `ea0ec543`) the load runs in 64 KB slices; whether the C64 keeps running during LOAD_REU, on master or on 3.15a and C64 Ultimate 1.2.1, is not verified on hardware | <!-- A:REU-110 -->
| Menu: file browser, `.reu` file, load into REU | no (menu) | whole file to offset 0 | <!-- A:REU-111 -->
| `REU Preload` (config) | partly | **boot only** (see below) | <!-- A:REU-112 -->
| Stash stub + `machine:writemem` | yes | slow but scriptable | <!-- A:REU-113 -->
| TCP port 64, frame `FF07` (a host, or a C64 program on another Ultimate) | yes, over the network | 24-bit REU offset, wraps at 16 MB; a frame carries at most 65,532 data bytes (16-bit length minus the 3-byte offset), so larger transfers need several frames; a C64 sender's rate is set by its copy loop (UDP writes to a host, not to port 64: 21.6 KiB/s at 40 cycles per byte, 56 KiB/s at 14, Ultimate 64 Elite build `ea0ec543`); the receive rate into the REU was not measured; see c64://ultimate/networking | <!-- A:REU-114 -->
| `runners:modplay` (PUT file / POST body) | yes | loads a MOD into REU offset 0 and plays it; overwrites the REU; needs the sampler | <!-- A:REU-115 -->
| UCI control LOAD_REU `04 08 <3+ filler bytes>` | by a running program | loads the file named in `REU Preload Image` at `REU Preload Offset` (needs `RAM Expansion Unit` Enabled; `REU Preload` can be Disabled): the run-time way to repeat the preload; reply 4-byte LE count + text; `04 09` saves the REU back to that file (old file kept as `.bu`); see c64://ultimate/uci | <!-- A:UCI-168 -->

- There is no REST endpoint that writes arbitrary REU data. <!-- A:REU-116 -->
  `machine:writemem`/`readmem` cover only C64 `$0000-$FFFF` (DMA on the cartridge bus, CPU stalls briefly). <!-- A:REU-117 -->
- **Preload runs once at firmware boot** (`software/io/c64/reu_preloader.cc:14-80`). <!-- A:REU-118 -->
  It is armed only if `REU Preload` is `Enabled` when the firmware starts; it waits for the volume of `REU Preload Image` to appear, then 25 ticks of the 200 Hz RTOS clock (125 ms), loads `min(file size, REU Size - offset)` bytes and ends its task. <!-- A:REU-119 -->
  `machine:reset`, C64 reboot and `run_prg` do not reload it; setting it by REST after boot does not arm it; a power cycle or menu reboot does. <!-- A:REU-120 -->
  To repeat it without reboot use UCI Control `04 08`. <!-- A:REU-121 -->
  The image need not equal the REU size (VICE `-reuimage` does require exactly that size). <!-- A:REU-122 -->
- **Stash stub pattern:** a small resident PRG with a mailbox (REU address, C64 address, length, command, trigger byte written last). <!-- A:REU-123 -->
  The host writes a 16 KB chunk to C64 RAM with `machine:writemem`, fills the mailbox, trigger last; the stub stashes it and clears the trigger; the host polls the trigger, then verifies by fetching back. <!-- A:REU-124 -->
  Hash chunks to skip unchanged ones (the REU survives resets). <!-- A:REU-125 -->
- `.reu` files are raw REU dumps without header. <!-- A:REU-126 -->
  The menu action "Save REU Memory" writes `REU Size` bytes (`software/io/c64/c64_subsys.cc:354-380`). <!-- A:REU-127 -->
  DOS LOAD_REU/SAVE_REU address a 16 MB REU. <!-- A:UCI-127 -->
- Image layout: header (magic, version, block table of id/flags/24-bit offset/length), per-block checksums checked at boot. This is a convention of the game tooling, not of the firmware. <!-- A:REU-128 -->

## Patterns for games

- **Level/map streaming:** keep tile maps in the REU page-aligned; once per frame, after the raster IRQ passed the visible area, fetch one 256-byte column or row into an off-screen buffer. <!-- A:REU-130 -->
  C64 Ultimate 1.2.1 at 64 MHz: one 256-byte fetch per frame at raster line 248 for 500 frames: every fetch complete, all 256 bytes right, every frame 19,656 cycles. <!-- A:REU-131 -->
- **Charset/sprite swap into a VIC bank** between frames: fetch the new 2 KB charset or sprite blocks into the inactive part of the VIC bank, then flip `$D018`/`$DD00` in the next IRQ. <!-- A:REU-132 -->
  Fetching 2,048 bytes takes 2.07 ms at 1 MHz (0.99 B/us), 0.57 ms at 48 MHz and 0.48 ms at 64 MHz (measured fetch rates above). <!-- A:REU-133 -->
- **Bitmap/screen swap:** 8000 + 1000 + 1000 bytes take 10.1 ms at 1 MHz (half a PAL frame), 2.8 ms at 48 MHz, 2.3 ms at 64 MHz: start after the bottom IRQ, flip in the next top IRQ, or hide it under a fade. <!-- A:REU-134 -->
  Colour RAM needs I/O mapped in. <!-- A:REU-135 -->
- **Digi samples (design pattern):** 4-bit samples in the REU, a 256-byte ring in RAM, a CIA timer IRQ that writes one sample to `$D418` per tick (8000 Hz = CIA timer value 122 on PAL, 985,248 Hz / 8000 - 1), and a 64-byte fetch each time 64 samples were consumed. <!-- A:REU-136 -->
  Let the IRQ own the REU or wrap access in `sei`. <!-- A:REU-137 -->
  `$D418` bits 4-7 are filter/voice-3 bits: write the whole value. <!-- A:REU-138 -->
  Alternative: the Ultimate Audio sampler (`$DF20-$DFFF`, `Map Ultimate Audio $DF20-DFFF`) plays from REU without the CPU; register map and REU addressing in c64://ultimate/hardware (Ultimate Audio sampler); ring buffer for long audio in c64://ultimate/streaming. <!-- A:REU-139 -->
- A raster IRQ and the main loop must not both program the REU: one owner, or `sei`/`cli` around main-loop use. Overlays: architecture section 5C. <!-- A:REU-140 -->

## Pitfalls (most often violated)

1. REU is disabled by default; a stale or absent REU returns valid-looking data: check presence, magic, checksum at boot. <!-- A:REU-150 -->
2. `$DF01` is the last register write; no compiler reordering; clear `$DF0A` fix bits after use. <!-- A:REU-151 -->
3. Split DMAs at 512 KB boundaries; length 0 means 64 KB; autoload restores base values (use no-autoload for consecutive blocks). <!-- A:REU-152 -->
4. Reading `$DF00` clears flags and IRQ; `$FF00` mode leaves a pending command until `$FF00` is written. <!-- A:REU-153 -->
5. VICE charges DMA at 1 cycle per byte for stash, fetch and verify (2 for swap) plus stolen cycles, and an image must equal the configured size; test streaming budgets on hardware. <!-- A:REU-154 -->
6. `RAM Expansion Unit` = `GeoRAM Mode` replaces the REU: a 256-byte window at `$DE00-$DEFF`. <!-- A:REU-155 -->
   Writes to even addresses in `$DF80-$DFFE` select the 256-byte page inside a 16 KB block (bits 5-0); writes to odd addresses `$DF81-$DFFF` select the 16 KB block (bits 7-6 of the even register extend the block number past 4 MB); both are masked to `REU Size` (`fpga/cart_slot/vhdl_source/all_carts_v5.vhd:644-653`). <!-- A:REU-156 -->
