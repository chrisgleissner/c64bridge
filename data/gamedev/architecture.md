# C64 Game Architecture: Frame Loop, Budgets, Memory Maps

**Summary:** A C64 game is a frame-synchronous state machine: a raster IRQ chain does the timing-critical display and sound work, the main loop does one frame of logic per frame and hands results over through a flag. Decide the memory map and the frame budget before writing code. Templates below cover a stock 64 KB game, a small single-screen game and an Ultimate game streaming from REU, and a disk-based RPG.
**Read when:** starting any game, before choosing addresses, VIC bank, loader or IRQ layout. Techniques (code) are in `c64://gamedev/techniques`.

Sources: Bauer's VIC-II article (Bauer), Mapping the Commodore 64 and the c64ref ROM disassembly (mist64/c64ref), VICE 3.10 source, and the turbo benchmark in `data/ultimate/bench/results/summary.md` (measured U64 3.15a-reported, and C64U 1.2.1; "bench" below). Targets: MODERN = C64 Ultimate and the Ultimate 64 family (turbo, REU, UCI and the other U64-specific features need those devices; a U2 family cartridge has none of the U64-specific features, and whether a given cartridge has a REU is not verified, see `c64://gamedev/index`), AUTHENTIC = stock C64 (see `c64://gamedev/index`). <!-- A:GDEV-501 -->

## 1. Frame structure
```
raster IRQ chain (per frame)           main loop (per frame)
  top    : scroll regs, $D018, music     wait frame flag
  mux N  : sprite re-use rows            read input
  status : charset/colour split          update state machine, objects, collisions
  bottom : sprite sort handoff, SFX      sort sprites (into back buffer), build next screen/colour data
                                         set "ready" flag; IRQ commits at next frame start
```
- Double buffer everything the IRQ reads: sorted sprite table, scroll values, screen pointer. The IRQ copies/uses the committed set only.
- Frame sync: a game without raster IRQs may poll `$D012` for one line per frame; once a raster IRQ chain or multiplexer exists, sync on a flag the IRQ sets.
- Missed frame: when the logic overruns, the IRQ keeps the previous committed set (the game slows down, the picture does not tear); the IRQ chain never waits for the main loop.
- Run music from the IRQ at a fixed line, so jitter from logic never changes tempo.

Frame loop that plays identically at 1 MHz and at turbo. It assembles with 64tass; the built-in assembler needs named labels instead of `+` and `-`. The IRQ at line 250 does `inc frame` (an 8-bit counter) and acknowledges `$D019`. <!-- A:GDEV-502 -->
The loop reads `frame` once into `now`, because the IRQ can increment `frame` between two reads and the frame in between would then be lost. <!-- A:GDEV-503 -->
```
loop:   lda frame           ; read the IRQ-written counter once
        sta now
        sec
        sbc seen            ; frames elapsed, wraps correctly
        beq loop            ; nothing new: idle (turbo only shortens this wait)
        cmp #4
        bcc +
        lda #4              ; never more than 4 catch-up steps
+       sta steps
        lda now
        sta seen
-       jsr update          ; one fixed-size game step per elapsed frame
        dec steps
        bne -
        jsr render          ; once per loop: fill the back buffer, then set the ready flag
        jmp loop
```
Game speed then depends on frames, not on CPU speed. Turbo only raises how much `update` and `render` may do per frame (budgets in section 3). The loop drops frames beyond 4 (the game slows down instead of catching up for good). <!-- A:GDEV-504 -->

## 2. State machine
- One byte `state`, jump table of `init/update/exit` per state: BOOT, TITLE (attract), MENU, PLAY, PAUSE, GAMEOVER, HISCORE.
- State change = set `next_state`; apply at frame start (never mid-frame): run `exit`, reset VIC/IRQ list for the new state, run `init`.
- Each state owns its screen layout and IRQ list; shared modules: input, sound, sprites, RNG, score/BCD.
- Keep entities in structure-of-arrays tables (`x_lo,x_hi,y,type,frame,state`), at most 256 entries each, so access is `lda tab,x`.
- Fixed-point positions (8.8) with velocities; screen position = high byte; do collisions on high bytes.

## 3. Frame budget
| | PAL (6569) | NTSC (6567R8) |
|---|---|---|
| CPU clock (nominal) | 985,248 Hz | 1,022,727 Hz | <!-- A:GDEV-505 -->
| Cycles per line x lines | 63 x 312 | 65 x 263 | <!-- A:GDEV-506 -->
| Cycles per frame | 19,656 | 17,095 | <!-- A:GDEV-507 -->
| Frame rate | 50.125 Hz | 59.826 Hz | <!-- A:GDEV-508 -->
| Visible text rows | 25 badlines in lines `$30`-`$F7` | same | <!-- A:GDEV-049 -->
- Older NTSC 6567R56A: 64 x 262 = 16,768 cycles (rare). PAL-N machines (65 x 312) are not covered here. Detect machine type at runtime (see techniques). <!-- A:GDEV-510 -->
- A bad line stops the CPU for 40-43 cycles (Bauer 3.5). <!-- A:GDEV-017 -->
- Measured on a PAL U64 (3.15a-reported) and C64U 1.2.1 at 1 MHz: 25 bad lines cost 1,081 cycles per frame. That is 43.2 per bad line, above the 43-cycle maximum of one bad line: the figure is a whole-frame throughput difference of a timed loop, and the bench does not separate the extra 6 cycles per frame, so do not use 43.2 as a per-line cost. Eight double-height sprites (42 lines each) cost a further 802 cycles on a blanked screen and 792 with the screen on (bench). <!-- A:GDEV-512 -->
- With Y scroll 3 (the default) all 25 bad lines lie in lines 51-243, so the 112 PAL lines outside the 200 display lines (312 - 200) have none; other Y scroll values move them (Y scroll 0 puts one on line 48). Sprite DMA still stalls the CPU outside the display lines. <!-- A:GDEV-513 -->
- Free CPU cycles per frame at 1 MHz with a text screen and eight double-height sprites: PAL 17,783 (19,656 - 1,081 - 792, bench; not verified); NTSC 15,219 (not verified; the value 15,212 derived from 17,095 - 1,081 - 802 differs by 7 cycles). Budget for NTSC and let PAL idle, or scale movement by frame count. <!-- A:GDEV-514 A:GDEV-789 -->
- Measure each routine: set `$D020` to a colour on entry and restore it on exit; the height of the coloured border band is its cost in raster lines (63 cycles per PAL line, 65 per NTSC line). Capture the frame in VICE with `c64_graphics` `capture_frame`.

### MODERN budget
- A UCI command costs about 1.1 ms of waiting plus the copy loop, and a network READ on an empty socket blocks about 40 ms on the C64 Ultimate 1.2.1 and on the Ultimate 64 3.15a (measured; master answers at once since 2026-12-03 by source, not yet measured): never read the network inside the frame loop (`c64://ultimate/networking`). <!-- A:UCI-142 A:UCI-142b A:UCI-143 -->
- Turbo raises the CPU clock. Measured on a PAL Ultimate 64 Elite (firmware 3.15a) at all 16 speed settings: a frame lasts 19,656 CIA timer ticks (63 x 312), within the few ticks of delay of the polling loop that times it, so the VIC-II raster and the CIA timers keep C64 timing; the SID oscillator keeps its 1 MHz rate at 48 MHz. The C64U's frame length at turbo was not measured. Settings and registers: `c64://ultimate/hardware`. <!-- A:GDEV-515 -->
- CPU cycles per PAL frame, RAM-only loop (`Turbo Control` = `U64 Turbo Registers` on the Ultimate 64, `C64U Turbo Registers` on the C64 Ultimate; the program writes `$D031`; bench, measured). The 1 MHz row is the same on both devices. <!-- A:GDEV-516 -->

| Setting | Screen blanked | Screen on | On + 8 dbl-height sprites | On + sprites, `$D031` bit 7 set |
|---|---|---|---|---|
| 1 MHz | 19,656 | 18,575 | 17,783 | 19,656 |
| U64 12 MHz | 235,883 | 222,906 | 213,429 | 235,883 |
| U64 48 MHz | 923,875 | 873,784 | 836,375 | 922,207 |
| C64U 14 MHz | 275,197 | 260,057 | 249,001 | 275,197 | <!-- A:GDEV-705 -->
| C64U 64 MHz | 1,238,387 | 1,170,907 | 1,121,520 | 1,236,708 | <!-- A:GDEV-705 -->

- In these measurements bad lines cost 5.4 to 5.5 % of the blanked-screen figure at every setting and eight double-height sprites with the screen on a further 4.0 to 4.1 % of the blanked-screen figure, on top of the bad lines (4.2 to 4.4 % of the screen-on figure); `$D031` bit 7 set removes both (at most 0.2 % remains, measured at 1 MHz, 12 or 14 MHz and the top setting only). <!-- A:GDEV-517 -->
- The 48 MHz setting (Ultimate 64) and the 64 MHz setting (C64 Ultimate) deliver 47 and 63 CPU cycles per PHI2 cycle with the screen blanked. <!-- A:GDEV-518 A:GDEV-705 -->
- I/O access speed and REU DMA rates at turbo: `c64://ultimate/hardware`, `c64://ultimate/reu`; Upic frame budgets: `c64://ultimate/upic`.
- Design rule: game speed follows the frame count, never the instruction count, so the game plays the same at 1 MHz and at turbo. Turbo is headroom for effects, larger worlds and software rendering; it is a requirement only for a Upic design.
- UCI calls block until the firmware answers; run them as a state machine, one step per frame (`c64://ultimate/uci`).
- Detect turbo and REU at start, then enable turbo: `c64://gamedev/techniques` section 10. Several SIDs: `c64://ultimate/multisid`.

## 4. VIC bank and `$01` choices
| VIC bank | `$DD00` bits 0-1 | Range | Notes |
|---|---|---|---|
| 0 | `%11` | `$0000-$3FFF` | default; VIC sees the character ROM at `$1000-$1FFF` | <!-- A:GDEV-519 -->
| 1 | `%10` | `$4000-$7FFF` | no ROM image | <!-- A:GDEV-520 -->
| 2 | `%01` | `$8000-$BFFF` | VIC sees the character ROM at `$9000-$9FFF` | <!-- A:GDEV-521 -->
| 3 | `%00` | `$C000-$FFFF` | no ROM image; leaves `$0800-$BFFF` contiguous for code | <!-- A:GDEV-522 -->
- Keep other `$DD00` bits unchanged (read-modify-write). `$DD02` bits 0-1 must stay outputs. <!-- A:GDEV-523 -->
- Inside the bank: `$D018` high nibble = screen (x `$400`), bits 1-3 = charset (x `$800`). Sprite pointers at `screen+$3F8`, value x 64 = offset in the bank. <!-- A:GDEV-524 -->
- `$01` (bits 0-2 LORAM, HIRAM, CHAREN; cartridge lines inactive): `$37` BASIC+KERNAL+I/O (default), `$36` BASIC off, `$35` I/O only (RAM at `$A000-$BFFF` and `$E000-$FFFF`; templates A and C use it while the game runs; the SIDWave player switches to `$36` during its calls, `c64://gamedev/techniques` section 6), `$34` all RAM (I/O hidden; toggle to `$35` for hardware access; IRQ handler must set `$35` itself), `$31`, `$32` and `$33` expose char ROM at `$D000` for copying. <!-- A:GDEV-525 A:GDEV-710 -->
- `$01` low three bits (`$A000` / `$D000` / `$E000`, cartridge lines inactive): `%000` RAM/RAM/RAM; `%001` RAM/CHAR/RAM; `%010` RAM/CHAR/KERNAL; `%011` BASIC/CHAR/KERNAL; `%100` RAM/RAM/RAM; `%101` RAM/IO/RAM; `%110` RAM/IO/KERNAL; `%111` BASIC/IO/KERNAL. <!-- A:GDEV-526 -->
- With KERNAL off the vectors at `$FFFA/$FFFE` are RAM: set NMI (point to an `rti`, or a handler) and IRQ yourself; the `$0314` vector is no longer used. Keep CIA IRQs off (`$DC0D=$7F`, `$DD0D=$7F`, then read both). <!-- A:GDEV-527 -->
- RAM under I/O (`$D000-$DFFF`) is visible to the VIC in bank 3 (sprite shapes, second charset): write it once at boot with `$01=$34`. Colour RAM `$D800` is separate, 4-bit, CPU-visible only with I/O on. <!-- A:GDEV-528 -->
- Safe zero page (Mapping the Commodore 64; the KERNAL-03 code reachable from the jump table and the vectors was searched for every zero-page access):

| Situation | Free bytes | Why |
|---|---|---|
| BASIC still in use (program returns to BASIC, or BASIC code runs) | `$02`, `$FB-$FE`; `$F7-$FA` if RS-232 (device 2) is never opened | Mapping: `$02` unused, `$FB-$FE` "guaranteed that BASIC will not alter"; `$F7-$FA` are the RS-232 buffer pointers, used only by its OPEN, CLOSE and NMI code | <!-- A:GDEV-529 -->
| Machine code only, BASIC no longer used, KERNAL on (IRQ, I/O calls) | `$02-$8F`, `$FF`, plus the bytes above | `$02-$8F` and `$FF` belong to BASIC; the KERNAL-03 code that is reachable from its jump table and vectors writes none of them except the RAM clear at reset (`$FD53`) and reads `$18` twice through a `BIT` that skips a `CLC` (`$F68C`, `$F5A8`). Other KERNAL revisions were not checked. `$90-$FA` stay KERNAL workspace (I/O, jiffy clock `$A0-$A2`, keyboard and screen editor `$C5-$F6`). Save and restore `$02-$8F` to return to BASIC (it also holds `CHRGET` code at `$73-$8A`) | <!-- A:GDEV-530 -->
| KERNAL ROM off (`$01` = `$35`/`$34`), own IRQ and NMI | `$02-$FF` | `$00/$01` are the CPU port. Save `$90-$FF` first if KERNAL routines are called again later | <!-- A:GDEV-531 -->

## 5. Memory-map templates
### A. Stock 64 KB game (AUTHENTIC; also valid MODERN), VIC bank 3, KERNAL off after boot <!-- A:GDEV-532 -->
| Range | Use |
|---|---|
| `$0002-$008F` | zero page: hot variables, pointers, multiplexer order table (keep `$00/$01`; `$90-$FF` is free for the game once the KERNAL is off) |
| `$0100-$01FF` | stack |
| `$0200-$03FF` | small tables, IRQ trampolines, inter-program selector bytes (keep `$0314/5` untouched if KERNAL stays on) |
| `$0400-$07FF` | spare / loader scratch |
| `$0801` | BASIC stub `SYS` to start; code from `$0810` |
| `$0900-$8FFF` | code, tables, page-aligned hot data (34,560 bytes) | <!-- A:GDEV-533 -->
| `$9000-$9FFF` | level data window / decompression buffer |
| `$A000-$BFFF` | music + player, or more code/data (needs BASIC off: LORAM = 0 or HIRAM = 0, `$01` = `$36` or `$35` when the code writes SID or VIC registers; `$34` hides I/O) |
| `$C000-$C3FF` / `$C400-$C7FF` | screen 0 (pointers `$C3F8`) / screen 1 |
| `$C800-$CFFF` | game charset |
| `$D000-$DFFF` | RAM under I/O: sprite shapes (up to 64) and/or second charset |
| `$E000-$FFFF` | bitmap, or up to 127 sprite shapes, or tile data; vectors at `$FFFA-$FFFF` (inside shape 127) | <!-- A:GDEV-534 -->
Check: sprite shape addresses must be multiples of 64 and pointer value (addr-bank)/64 <= 255. <!-- A:GDEV-535 -->

### B. Small single-screen game (AUTHENTIC, easiest), VIC bank 0, KERNAL on
`$0801` stub; code at `$0810`-`$0FFF`; music at `$1000` (use a tune whose PSID header load address is `$1000`; the VIC sees character ROM at `$1000-$1FFF`, so no graphics there); screen `$0400`; sprite shapes at `$2000-$27FF`; charset `$2800` or `$3800`; extra code/data from `$4000`. <!-- A:GDEV-536 -->
Hook the KERNAL IRQ vector `$0314` and end with `jmp $EA31` (clock, cursor and keyboard scan, then a read of `$DC0D`) or `jmp $EA81` (restore registers and `RTI` only). <!-- A:GDEV-537 -->
For a raster interrupt turn the CIA 1 interrupts off first (`lda #$7f / sta $dc0d / lda $dc0d`): the KERNAL enables the CIA 1 timer A interrupt at reset, `$0314` is entered for every interrupt source, and after `jmp $EA81` an unacknowledged CIA 1 flag requests the interrupt again at once (techniques section 1). <!-- A:GDEV-701 -->

### C. MODERN game with REU streaming
| Area | Placement |
|---|---|
| Resident code, IRQ chain, REU/overlay manager, hot tables | main RAM `$0801-$BFFF` (keep small) |
| VIC data (screen, charset, sprites) | VIC bank 3 as in A, refilled from REU between frames |
| Overlay window | fixed RAM window (for example `$D000-$DFFF`) filled by REU fetch; overlay never calls overlay. With `$01` = `$35` a transfer into `$D000-$DFFF` goes to the I/O chips: set `$01` = `$34` for the transfer and back to `$35` afterwards, with interrupts off or an IRQ that does the same (`c64://ultimate/reu`) | <!-- A:REU-081 A:REU-082 -->
| Levels, maps, tilesets, sprite sets, text, SID register streams, samples | REU, one frozen layout file with every offset |
| Config checks at start | UCI present, REU enabled and size sufficient (`c64://ultimate/reu`); show a message and halt otherwise |
- Sampled audio longer than the free REU: ring of 64 KB slices refilled by LOAD_REU (`c64://ultimate/streaming`).
- One header file/module (`reu_layout`) defines all REU offsets and sizes. First block carries magic, version, per-block CRC; check at boot, abort loudly on mismatch (stale or empty REU looks like valid data).
- Keep each DMA inside one 512 KB-aligned REU block: VICE (all REU sizes above 128 KB) increments only the low 19 address bits during a transfer and wraps to the block start; the Ultimate REU does the same without the extended registers (`c64://ultimate/reu`). <!-- A:REU-090 -->
- A length register of 0 transfers 65,536 bytes (VICE `reu.c:1534`; `c64://ultimate/reu` for the Ultimate); guard against it. <!-- A:REU-034 -->
- One 256-byte fetch costs at least 256 PHI2 cycles at 1 MHz (one per byte), plus a fixed overhead per transfer and the register setup (`c64://ultimate/reu`). <!-- A:GDEV-540 A:REU-070 -->
- An IRQ that touches REU registers must save and restore them if the main loop also uses REU. Register map, loading paths (UCI load, stash stub) and pitfalls: `c64://ultimate/reu`.
- REST `machine:writemem` writes C64 memory (at most the 64 KB address space), so larger data reaches the REU through a UCI file load in the game or the REU preload (`REU Preload` = `Enabled`, `REU Preload Image`, `REU Preload Offset`; `RAM Expansion Unit` = `Enabled`). <!-- A:REU-005 A:REU-012 -->
- The preload runs once per firmware start, not on a C64 reset (`1541ultimate@8094c1661:software/io/c64/reu_preloader.cc:57-80`). <!-- A:REU-118 A:REU-120 -->

### D. Disk-based RPG / adventure (AUTHENTIC)
Resident engine `$0900-$4FFF`; text and data banks loaded on demand from disk into a fixed window (for example `$5000-$9FFF`), with a fastloader (toolchain section 4) or the KERNAL `LOAD` (slower, needs no extra code); the save game is one small file; a RAM table maps each bank to its file name. On MODERN with an enabled REU, REU fetches replace the disk loads (`c64://ultimate/reu`). <!-- A:GDEV-543 -->

## 6. Architecture checklist
1. Target stated; features detected with a fallback message (MODERN) or absent (AUTHENTIC).
2. Memory map in one include file, build asserts on overlaps; VIC bank, `$01` play state, vectors and NMI decided.
3. IRQ list: lines, order, who acknowledges `$D019`, music line, no entry closer than the worst-case handler time; double-buffered hand-over to the main loop.
4. State machine with init/update/exit; hi-score and settings persistence designed up front (disk file or UCI file write; on a USB drive keep each UCI `WRITE_DATA` to 508 data bytes or fewer, see `c64://ultimate/uci`; not measured on the U64E2). <!-- A:UCI-118 -->
5. Frame budget measured on NTSC timing (authentic) or independent of CPU speed (modern); PAL and NTSC both tested (VICE: set the machine model).
6. Loader/packer plan (single PRG, multipart, cartridge, REU preload), golden checksum per build; logic tested in VICE, then a hardware gate with a captured frame per milestone.
