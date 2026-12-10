# Upic: 384x256 16-Colour Graphics by Border Racing

**Summary:** Upic is a software technique by Aleksi Eeben, not a hardware mode and not a register. <!-- A:UPIC-001 -->
With the VIC display disabled (`$D011` bit 4 = 0) the whole screen is border, and the CPU, running at Ultimate turbo speed, stores a colour to `$D020` once per pixel, cycle-exact against the raster beam. <!-- A:UPIC-002 -->
Result: 384x256, 16 colours (from the runtime palette), no colour clash, no hardware sprites, no text. <!-- A:UPIC-003 -->
It needs an Elite II or C64U at 64 MHz, PAL; a U64 / Elite at its top speed of 48 MHz shows a picture that is not verified to be correct. <!-- A:UPIC-004 -->
At 64 MHz game code gets 17.7 % (256 rows) to 27.9 % (224 rows) of the CPU cycles of a frame (measured C64U). <!-- A:UPIC-005 -->
**Read when:** a request mentions Upic, a full-screen 16-colour bitmap without attribute clash on an Ultimate, or a game that scrolls and animates by palette cycling.

Sources: the public implementations below (renderer, file format, layout); turbo and palette rules from c64://ultimate/hardware and c64://ultimate/uci (GideonZ/1541ultimate `8094c166`); VIC-II behaviour from Bauer's VIC-II article (sections 3.9 and 3.10) and Mapping the C64 p.130. "Measured C64U" = C64 Ultimate, firmware 1.2.1, PAL, 2026-11-13 (CPU and REU figures: `data/ultimate/bench/results/c64u-2026-11-13.json`; free-cycle table: Upic test program, not verified); "measured U64" = Ultimate 64 Elite, firmware reported as 3.15a (build not recorded). Credit: Upic by Aleksi Eeben (https://csdb.dk/release/?id=263889). Public implementations: https://github.com/xahmol/mandelbrot-upic (Xander Mol, Christian Gleissner; Oscar64, GPL-3.0) and https://github.com/xahmol/ultimate-uci-oscar64 (library with Upic renderer, GPL-3: read for reference, do not paste its code into other-licensed projects). Cross-references: c64://ultimate/hardware (turbo), c64://ultimate/uci (palette commands), c64://ultimate/reu (REU data), c64://graphics/vic/spec.

How to read the limits in this file: each restriction says where it comes from. **Hardware** is a property of the VIC-II, the 6510 or the Ultimate gateware that any program meets. **Firmware** is a property of Ultimate firmware or its command set. **Renderer** is a choice of the public Upic renderer that another renderer could make differently. **Technique** follows from racing the beam with CPU stores. **Measured** is a number from a named device and firmware. **Not verified** has no recorded evidence yet.

## Requirements

| Need | Detail |
|---|---|
| Machine | Elite II and C64U (64 MHz); Ultimate 64 and Elite (48 MHz) show a picture that is not verified to be correct (see the limits table). Not U2 cartridges, not a stock C64, not VICE (logic and buffers can be tested in VICE; the picture cannot). | <!-- A:UPIC-010 -->
| Video | PAL (the renderer timing assumes 63 cycles per line and 312 lines) | <!-- A:UPIC-011 -->
| Turbo | `Turbo Control` = the registers mode (`U64 Turbo Registers` on U64, from the public source; `C64U Turbo Registers` on C64U, measured) and `CPU Speed` = top entry (`48` or `64`); the program then writes `$D031` = `$8F` (index 15). | <!-- A:UPIC-012 -->
| | Index 15 is 64 MHz on the C64U (measured on C64 Ultimate, firmware 1.2.1, 2026-12-10), so a program that must run at 48 MHz there writes `$8E` (index 14: 47 cycles per PHI2 measured); on U64 index 15 is 48 MHz. | <!-- A:UPIC-013 -->
| | Set them with `c64_config` or with a `.cfg` named like the PRG (same folder, started from the Ultimate file browser; c64://gamedev/toolchain). | <!-- A:UPIC-014 -->
| | Write exactly one `Turbo Control` line: a value the firmware does not list makes UCI LOAD_CONFIG answer `89` and apply nothing (rule in c64://ultimate/hardware). | <!-- A:UCI-194 -->
| UCI | `Command Interface` = Enabled, for palette commands (c64://ultimate/uci) | <!-- A:UPIC-016 -->
| Firmware | palette commands `04 51`-`04 54`: U64 family, public master since 2026-09-03 and in `v3.15a`; present on the measured C64U (1.2.1). `21,UNKNOWN COMMAND` means they are missing. | <!-- A:UCI-183 -->

- Index 15 gives 48 MHz or 64 MHz depending on model; the register cannot tell. Probe (c64://ultimate/hardware). <!-- A:UPIC-018 -->
- After a start the CPU runs at 1 MHz whatever `$D031` holds. <!-- A:UPIC-019 -->
  The duration depends on how the program was started; the measured durations are in c64://ultimate/hardware (forced 1 MHz window). <!-- A:UPIC-020 -->
  Probe until two loop results agree before the first frame. <!-- A:UPIC-021 -->

## Display model

- 384x256 pixels = 192 "byte columns" x 256 rows. <!-- A:UPIC-030 -->
  Column c holds pixel x = 2c in the low nybble and x = 2c+1 in the high nybble, row = offset inside the column (column-major, 256 bytes per column, 49,152 bytes). <!-- A:UPIC-031 -->
  Same as Upic `.upic` files. <!-- A:UPIC-032 -->
- Pixel address: `col_base(x >> 1) + y`; even x = low nybble mask `$0F`, odd x = high nybble mask `$F0`. <!-- A:UPIC-033 -->
- The buffer is ordinary C64 RAM (default `$1000-$CFFF`). <!-- A:UPIC-034 -->
  Common layout: first 8 columns relocated to `$E000` (under KERNAL, needs `$01 = $35`), the rest at `$1800 + (c-8)*256`, generated renderer page-aligned at `$E800` up. <!-- A:UPIC-035 -->
  Resident code and data then fit in `$0800-$17FF` (4 KB) and the RAM above the renderer; large programs use REU overlays. <!-- A:UPIC-036 -->
- A bare 49,152-byte bitmap or v1.3 `.upic` file (256-byte header "Upic1.3" + `$AE`, size fields, text, 48-byte palette at `$D0`, bitmap at `$100`) holds pictures; older converters write a separate `.pal`. <!-- A:UPIC-037 -->
- There is no framebuffer register, blitter or double buffer. <!-- A:UPIC-038 -->
  Pixels are written by CPU stores, REU DMA or UCI DMA loads into the columns. <!-- A:UPIC-039 -->
  A second 48 KB buffer does not fit in RAM. <!-- A:UPIC-040 -->
- Palette: pixel values are VIC colour indices 0-15 written to `$D020`; their RGB comes from the Ultimate palette (UCI `04 51-54`). <!-- A:UPIC-041 -->
  `04 53` set and `04 54` reset of the palette were verified on Ultimate 64 Elite, firmware reported as 3.15a, build ea0ec543, 2026-12-05; the Upic program itself was not run on it. <!-- A:UCI-185 -->
  A palette change recolours the whole display at once with no pixel redraw. <!-- A:UCI-184 -->

## Renderer and CPU budget

- Per picture line: wait for the raster line, resync turbo by writing `$D031` = `$80` then `$8F` (so the CPU resumes at the same sub-slot on every line), then call a generated, page-aligned routine: patch-list loads, a delay loop, then per byte column: load byte, store to `$D020` (low nybble), table lookup `nyb[i] = i >> 4`, store to `$D020` (high nybble). <!-- A:UPIC-050 -->
  End with two NOPs (without them pixel 383 is lost) and `$D020` = 0. <!-- A:UPIC-051 -->
- 64 MHz: 63 CPU cycles per phi2 (VIC takes one of 64 sub-slots), 3,969 per PAL line. <!-- A:UPIC-052 -->
  The VIC-II draws 8 dots per phi2 cycle, so one dot is 7.875 CPU cycles at 64 MHz; the renderer spends 16 cycles on two pixels (a rounding of 15.75) and all 384 pixels are one dot wide. <!-- A:UPIC-053 -->
- 48 MHz: 47 cycles per phi2, 2,961 per line; free CPU time 0.75 of the 64 MHz figure (2,961 against 3,969 cycles per PAL line, screen blanked, measured 2026-11-13). <!-- A:UPIC-054 -->
  The mandelbrot-upic picture is shown at 48 MHz (not verified here; the mandelbrot-upic repository's end-to-end test reports it). <!-- A:UPIC-055 -->
  The number of pixels shown per line at 48 MHz is in Not verified. <!-- A:UPIC-056 -->
- Never use indexed stores to I/O in the renderer (extra dummy read changes timing); a VIC register read costs one extra sub-slot, a write none. <!-- A:UPIC-057 -->
- Free CPU cycles per 64 MHz frame (1,238,387 cycles: 19,657 PHI2 ticks measured against 19,656 nominal); the table is the free time beside a display IRQ that spends one raster line per displayed row (screen off, no status row; test program on a C64U 1.2.1, 50 frames per height, 2026-12-10); at 256 rows the renderer takes 82.3 % of the frame: <!-- A:UPIC-058 -->

| Visible rows | Free cycles / frame |
|---|---|
| 256 | 218,964 | <!-- A:UPIC-059 -->
| 240 | 282,456 | <!-- A:UPIC-060 -->
| 224 | 345,936 | <!-- A:UPIC-061 -->

- Frame rate is the display refresh (50 Hz) as long as per-frame work fits the free time. <!-- A:UPIC-062 -->
  If it overruns, raster lines shift and rows glitch; polled loops that call "show frame" between work chunks show the picture only on some frames (flicker). <!-- A:UPIC-063 -->
  Interrupt-driven display (a raster IRQ that starts before the first displayed row, a hook at the end of the frame) keeps it steady. <!-- A:UPIC-064 -->
- Each row not shown returns one raster line, 3,969 cycles at 64 MHz (the table: 16 rows = 63,480 and 63,492 cycles). <!-- A:UPIC-065 -->
- Per-frame cost of a ring-buffer scroller at 64 MHz (cycle count of the code): one new column 3.8k cycles (scrolling left 4.2k), one new row 51k, diagonal 53k. <!-- A:UPIC-066 -->
- A full-screen clear is 49,152 stores: 196,608 cycles with unrolled `sta abs` (4 cycles) and 245,760 with `sta abs,y` (5 cycles), the whole free time of a 256-row frame. <!-- A:UPIC-067 -->
  Do not clear the screen per frame. <!-- A:UPIC-068 -->

## Limits and where they come from

| Limit | Origin | Basis |
|---|---|---|
| The screen is border while DEN = 0; the border overlays text, bitmap and sprites | Hardware (VIC-II) | Bauer 3.9, 3.10; Mapping the C64 p.130 | <!-- A:UPIC-070 -->
| Hardware sprites are invisible during Upic | Technique, following from the line above | Not verified on hardware | <!-- A:UPIC-071 -->
| Text mode, bitmap and multicolour modes, colour RAM do not show | Hardware (DEN = 0 stops all graphics fetches) | Bauer 3.10 | <!-- A:UPIC-072 -->
| 16 colours | Hardware: `$D020` holds a 4-bit colour; the RGB values come from the Ultimate palette (firmware) | Mapping the C64; UCI `04 51-54` | <!-- A:UPIC-073 -->
| No colour clash | Technique: the colour is chosen per pixel by the CPU | Design of Upic | <!-- A:UPIC-074 -->
| 384x256 size | Renderer: the PAL VIC-II shows up to 403 x 284 pixels per frame, so the hardware allows more | Bauer, table of video systems (403 x 284 on 6569); renderer layout | <!-- A:UPIC-075 -->
| 240 and 224 row variants | Renderer choice that trades rows for CPU time | Table above | <!-- A:UPIC-076 -->
| PAL only | Renderer: it counts 63 cycles and 312 lines; an NTSC renderer would count 64 or 65 cycles and 262 or 263 lines | Not verified for NTSC | <!-- A:UPIC-077 -->
| Top turbo speed needed | Technique: the renderer spends 16 CPU cycles on two pixels, that is a CPU clock of about 8 times the dot clock (7.88 MHz on PAL), which is 64 MHz; at 48 MHz a dot lasts 5.875 CPU cycles | Calculation from the cycle counts above; the 48 MHz result is in Not verified | <!-- A:UPIC-078 -->
| Interrupts, KERNAL or CIA IRQs, DMA stalls inside the picture | Technique: any stall moves the stores against the beam | Design of Upic | <!-- A:UPIC-079 -->
| Host REST access stalls the CPU through DMA | Hardware and firmware: REST `readmem` and `writemem` use the cartridge DMA line | Measured C64U 1.2.1 (2026-12-10): each of 25 REST reads stalled the CPU for 16 to 19 us (once also a gap of 566 us), none without REST (longest gap 8 us); a stall glitches a frame only while rows are displayed | <!-- A:UPIC-080 -->
| Per-line palette changes | Firmware: a UCI palette command takes 0.25 ms or more (U64 at 48 MHz, C64U at 64 MHz; four PAL lines), a PAL line lasts 63 cycles (about 64 microseconds) | Calculation from the measurements in item 6 below | <!-- A:UPIC-081 -->
| A second raster interrupt | Technique: an IRQ inside the picture destroys its timing; one IRQ before the first displayed row is used | Design of Upic | <!-- A:UPIC-082 -->
| Free cycles per frame, scroll and clear costs | Measured and calculated | Tables above | <!-- A:UPIC-083 -->

- Interrupts and stalls inside the picture: CIA timer IRQs must be off; KERNAL/BASIC IRQ handlers must be bypassed (own vectors with ROMs out, `$01 = $35`; NMI to an RTI). <!-- A:UPIC-090 -->
  Host-side REST access (`c64_memory` read, screen capture) stalls the CPU through DMA: avoid it while Upic runs. <!-- A:UPIC-091 -->
- Anything that moves must be drawn into the buffer by software. <!-- A:UPIC-092 -->
- VICE preview of the picture is impossible: VICE has neither the turbo nor the sub-slot timing. <!-- A:UPIC-093 -->

## Game architecture on Upic

1. **Display IRQ plus main loop.** The raster IRQ draws the picture; the main loop runs in the remaining time. A commit hook at the end of the IRQ (after the picture) applies everything the main loop prepared (scroll offsets), so nothing tears. Main loop writes only rows/columns that are currently hidden. <!-- A:UPIC-100 -->
2. **Frame schedule with cycle allowances.** Example budget out of 282,456 free cycles (240 rows): scroll and exposed terrain 60k, objects 30k, one palette update 3k, one UCI state-machine step 2k, simulation 15k, background work up to 40k. Defer any step that does not fit to the next frame; never delay the picture. <!-- A:UPIC-101 -->
3. **Ring-buffer scrolling.** Vertical: each column is exactly 256 bytes, so starting the renderer's row index at `row0` scrolls by wrapping for free; only the newly exposed row (192 stores) is written. <!-- A:UPIC-102 -->
   Horizontal: re-point the renderer's column operands (high bytes only, since columns are page-aligned): one new column is one 256-byte REU fetch. <!-- A:UPIC-103 -->
   Granularity: 2 pixels per step horizontally, 1 row vertically. Keep a margin (for example 8 hidden rows and 2 hidden byte columns) where new content is written. <!-- A:UPIC-104 -->
   Patching generated renderer code is tied to the library version. <!-- A:UPIC-105 -->
4. **Software sprites.** 8x8 tile = 4 byte columns x 8 rows = 32 bytes, stored column-major so a byte column copies straight into a picture column. <!-- A:UPIC-106 -->
   Shapes: data plus mask (a nybble of `$F` = transparent), save-under buffers, a cap on shapes per frame. <!-- A:UPIC-107 -->
   Horizontal positions move in whole byte columns (2 pixels); an odd x needs a second copy of the shape shifted by one nybble. <!-- A:UPIC-108 -->
5. **Palette animation.** Reserve palette slots by role (ink, rotating water shimmer, sky, accent...) and animate by rewriting RGB, no pixel redraw: day/night keyframes, shimmer, flash. Never signal gameplay state by colour alone. <!-- A:UPIC-109 -->
6. **Non-blocking palette writes.** A UCI palette command is fast when the device is otherwise idle: `SET_PALETTE` (`04 52` + 48 bytes, pushed byte by byte) took on an Ultimate 64 Elite (3.15a, build ea0ec543) a mean of 0.5 ms at 48 MHz (at least 0.4 ms) and of 2.7 ms at 1 MHz, none above 5 ms, round trip, <!-- A:UPIC-110 -->
   and, on a C64 Ultimate (firmware 1.2.1, build 31687dbd, 2026-12-10), an idle mean of 0.36 ms at 64 MHz and 2.55 ms at 1 MHz (GET_PALETTE 0.29 and 5.3 ms), longest 5.7 ms. <!-- A:UPIC-111 -->
   While a host sent about 66.7 REST requests per second to the same device, 20 U64 exchanges at each speed stayed below 12 ms (build ea0ec543). <!-- A:UPIC-112 -->
   No exchange took 12 to 58 ms in 20 exchanges at each speed, idle or under that REST load (U64 build ea0ec543). <!-- A:UPIC-113 -->
   A program that checks the status once per frame sees whole frames, not these times. <!-- A:UPIC-114 -->
   Issue the command as a non-blocking step anyway, because the time varies with network load. <!-- A:UPIC-115 -->
   Use a small state machine: queue one command, advance it once per frame (2k cycles per step in the budget above), at most one command in flight, timeout in frames, prefer one-slot updates. <!-- A:UPIC-116 -->
   Never wait on UCI inside the displayed part of a frame; use absolute addressing for UCI registers. <!-- A:UPIC-117 -->
7. **REU-fed data.** Map chunks, tiles, pictures, overlays and level data live in the REU and are fetched into hidden columns in the free time (c64://ultimate/reu). <!-- A:UPIC-118 -->
   One 256-byte fetch per frame ran 500 frames without glitches (C64 Ultimate 1.2.1, 64 MHz; c64://ultimate/reu). <!-- A:REU-131 -->
   A 49,152-byte fetch stalls the CPU for 11.4 ms at 64 MHz (4.3 B/us) and 13.7 ms at 48 MHz (3.6 B/us), over half a 20 ms frame, and 49.6 ms at 1 MHz (0.99 B/us): only under a fade or in the free part of the frame. <!-- A:UPIC-119 -->
8. **Overlays.** With the resident layout above, put code in REU overlays copied through a bounce buffer into a RAM window (including RAM under I/O run with `$01 = $34`); verify checksums on load; overlays call resident services rather than each other. <!-- A:UPIC-120 -->
9. **Audio.** Compose the SID register image in the main loop, copy it in the frame IRQ hook (very short). Digis and CIA-driven music are not compatible with the display IRQ. Several SIDs: `c64://ultimate/multisid` (one register image per window). <!-- A:UPIC-121 -->
10. **Load.** A launcher PRG checks requirements, loads data into the REU through UCI (c64://ultimate/uci) using a manifest with checksums, then starts the main PRG. <!-- A:UPIC-122 -->

## Detection and fallback

- Run all checks on the normal text screen BEFORE setting DEN = 0 and print a plain message naming the setting to change: Command Interface off (`$DF1D & $7F != $49`), turbo registers missing (`$D031 = $FF`: `Turbo Control` is `Off` or `Manual`), speed not 64 MHz (the 48 MHz pixel count is in Not verified), palette commands missing (GET_PALETTE `04 51` answers `21,UNKNOWN COMMAND` on a U2-family cartridge or firmware without them), REU too small (size probe in c64://ultimate/reu). <!-- A:UPIC-130 -->
- Speed probe and model: c64://ultimate/hardware. The speed probe, not the product string, decides 48 versus 64 MHz. <!-- A:UPIC-131 -->
- No graphical fallback exists in the libraries: without turbo the renderer produces garbage. Offer a normal VIC mode path or refuse to start. <!-- A:UPIC-132 -->
- Exit: undo every change the program made: stop the raster IRQ, set DEN = 1 in `$D011`, write `$D031` = 0, restore `$01`, the vectors and `$D020`, and send `04 54` to reset the palette. <!-- A:UPIC-133 -->

## Pitfalls

1. Upic is a technique: do not generate code expecting a mode register or a second VIC. <!-- A:UPIC-140 -->
2. Wait out the 1 MHz window; a PRG started without its turbo `.cfg` never reaches speed (probe gives up). <!-- A:UPIC-141 -->
3. No indexed addressing on I/O, no interrupts or DMA stalls mid-frame, no REST memory reads. <!-- A:UPIC-142 -->
4. UCI discipline: write literal control values, bound all loops, do not send the unlock sequence (c64://ultimate/uci, Detection) if UCI already answers. <!-- A:UPIC-143 -->
5. Compiler pitfalls with Oscar64 seen in these projects: reordered constant I/O stores (use inline asm for DMA), dropped reads of `$DC0D` (do it in asm), globals shared with the IRQ must be volatile, a data region below `$0801` moves the PRG load address. <!-- A:UPIC-144 -->
6. `.upic` file saving needs a real UCI directory; after reset the current directory can be virtual and creation fails. <!-- A:UPIC-145 -->
7. 240 rows instead of 256 give 29 % more free time (282,456 against 218,964 cycles). <!-- A:UPIC-146 -->

## Not verified

| Claim | What would settle it |
|---|---|
| The 48 MHz pixel count on an Ultimate 64 Elite: 288 of 384 pixels per line, and some pixels 2 dots wide or off by one dot | U64 request U-5 (picture shown on firmware 3.15a, 2026-11-20). The four captured frames did not confirm a fixed dropped pixel per group of four: colour changes fell on all four x mod 4 phases (1480, 1454, 1680 and 2000 changes per phase), and runs of length 1 are common (1846). The count cannot be read from the picture content (not verified). | <!-- A:UPIC-150 -->
| NTSC operation | not supported by the public implementations; would need an NTSC renderer (not verified) | <!-- A:UPIC-151 -->
