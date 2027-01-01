# MOS 6567/6569 VIC-II Quick Reference

Source: <https://www.zimmers.net/cbmpics/cbm/c64/vic-ii.txt> (Christian Bauer, text revision 1996-08-28), checked against VICE 3.10 (cycle tables of `src/viciisc`), the ROM images shipped with VICE and Mapping the C64. The facts describe stock C64 hardware as emulated by VICE; the Ultimate cores are not verified unless a line says so.

## System Overview

- The 6510 CPU is NMOS and runs at 985,248 Hz (PAL) or about 1,022,727 Hz (NTSC; VICE and Mapping the C64 use 1,022,730). <!-- A:VIC-001 -->
- The C64 contains a VIC-II (6567 NTSC, 6569 PAL; 8562 and 8565 are the later equivalents), a SID, two CIA 6526 and 64 KB DRAM. <!-- A:VIC-002 -->
- The 1 KB colour RAM is 4 bits wide. The ROMs are 8 KB BASIC, 8 KB KERNAL and a 4 KB character ROM. <!-- A:VIC-003 -->
- The VIC-II provides a 40x25 text matrix, 320x200 or 160x200 bitmap graphics, eight 24x21 sprites, 16 fixed colours, DRAM refresh and bus arbitration, light-pen input and IRQ generation. <!-- A:VIC-004 -->

## Key 6510 Signals <!-- A:VIC-005 -->

- `phi2`: Two-phase system clock; the VIC accesses the bus in phase 1 (phi2 low), the CPU in phase 2 (phi2 high).
- `R/W`: Bus direction (1 read, 0 write).
- `IRQ`, `NMI`: Interrupt inputs (the VIC connects to IRQ).
- `RDY`: Halts the CPU on reads when low (driven by the VIC signal BA).
- `AEC`: Tri-states the CPU address bus when low (driven by the VIC).
- `P0..P5`: On-chip port (DDR $0000, data $0001) controlling LORAM, HIRAM, CHAREN and the cassette lines.

## Key VIC-II Signals <!-- A:VIC-006 -->

- `A0..A13`: 14-bit multiplexed video address bus (the CIA2 bank bits extend it to 64 KB).
- `D0..D11`: 12-bit data bus; the lower 8 bits share the CPU bus, the upper 4 bits come from the colour RAM.
- `IRQ`: Output to the 6510 IRQ pin.
- `BA`: Bus Available; goes low three cycles before the VIC uses phase-2 slots.
- `AEC`: Mirrors the CPU AEC; low means the VIC drives the bus.
- `LP`: Light-pen input (shared with a keyboard matrix line).
- `phi_in` / `phi0`: Pixel clock input (8.18 MHz NTSC, 7.88 MHz PAL) and the 1 MHz system clock output derived from it (eight pixels per cycle).

## Memory Maps

### CPU View (6510) <!-- A:VIC-007 -->

| Range | Content | Notes |
| --- | --- | --- |
| $0000 | I/O port DDR | |
| $0001 | I/O port data | Controls ROM/I/O mapping. |
| $0002-$9FFF | RAM | |
| $A000-$BFFF | BASIC ROM or RAM | Selected by LORAM and HIRAM. A write always reaches the RAM under a ROM. |
| $C000-$CFFF | RAM | |
| $D000-$D3FF | VIC registers (repeated every $40) | Visible when I/O is mapped (CHAREN=1 and LORAM or HIRAM = 1, no cartridge override). |
| $D400-$D7FF | SID | |
| $D800-$DBFF | Colour RAM (4-bit; the upper nybble reads as unpredictable values) | |
| $DC00-$DCFF | CIA1 | |
| $DD00-$DDFF | CIA2 | |
| $DE00-$DFFF | Expansion I/O (open bus) | On some stock C64s a read returns the last byte the VIC fetched; not reproducible on all machines. |
| $E000-$FFFF | KERNAL ROM or RAM | Selected by HIRAM and the cartridge lines. |

- On a stock C64 a write to $0000/$0001 also stores the byte the VIC read in the preceding phase 1 into the RAM under these addresses (VIC-AUG section 4); this is not verified on the Ultimate cores. <!-- A:VIC-008 -->

### VIC View <!-- A:VIC-009 -->

| Bank | CPU Range | VIC Range | Contents |
| --- | --- | --- | --- |
| 0 | $0000-$3FFF | $0000-$3FFF | RAM; char ROM at $1000-$1FFF. |
| 1 | $4000-$7FFF | $0000-$3FFF | RAM. |
| 2 | $8000-$BFFF | $0000-$3FFF | RAM; char ROM at $1000-$1FFF. |
| 3 | $C000-$FFFF | $0000-$3FFF | RAM. |

- CIA2 port A bits 0-1 (inverted) choose the active 16 KB bank: %11 is bank 0 (the KERNAL writes $07 to $DD00 at reset), %00 is bank 3. <!-- A:VIC-010 -->
- The colour RAM is addressed by the low 10 bits of the VIC address and supplies bits 8-11 of every video matrix access (c-access) in every bank; g-, p- and s-accesses use only the 8 data bits. <!-- A:VIC-011 -->

## Character ROM

- The character ROM is 4 KB. The CPU sees it at $D000-$DFFF when CHAREN (bit 2 of $01) is 0 and LORAM or HIRAM is 1; the VIC sees it at $1000-$1FFF of banks 0 and 2. <!-- A:VIC-012 -->
- It holds two 2 KB sets of 256 glyphs of 8 bytes. Set 1 (uppercase/graphics) is the first 2 KB (CPU $D000-$D7FF), set 2 (lowercase/uppercase) the second 2 KB ($D800-$DFFF). <!-- A:VIC-013 -->
- Screen codes index glyphs; PETSCII codes are the logical character codes used by BASIC and the KERNAL. The KERNAL puts the default screen memory at $0400-$07E7 and stores screen codes there. <!-- A:VIC-014 -->

### Screen/PETSCII Code Mapping and Character Bitmaps

The file `data/graphics/character-set.csv` has 256 rows, one per screen code of set 1, in screen code order. <!-- A:VIC-015 -->
Its columns are `screen_code` and `screen_code_dec`, `petscii_code` and `petscii_code_dec` (the code that produces the screen code, with reverse video on for screen codes 128-255), `char`, `unicode` and `name` (the closest Unicode character, empty for screen codes $60-$7F and $E0-$FF), `keyboard` and `control_code` (key combinations that produce the PETSCII code; `control_code` is not a CTRL combination: it holds the plain key or an alternative combination, for example `@`, `a`, `c= + ,`; both columns match the KERNAL key decode tables), and `byte1` to `byte8` (the 8x8 glyph bitmap from the character ROM, top row first). <!-- A:VIC-016 -->

### Switching character sets

- Via control codes: `CHR$(142)` selects set 1 (uppercase/graphics), `CHR$(14)` selects set 2 (lowercase/uppercase). The KERNAL does this by changing bit 1 of $D018. <!-- A:VIC-017 -->
- Via register: $D018 (53272) holds the screen base in bits 4-7 (VM10-VM13, steps of 1 KB) and the character base in bits 1-3 (CB11-CB13, steps of 2 KB); bit 0 is unused and reads 1. <!-- A:VIC-018 -->
- The KERNAL writes $14 to $D018 at reset (screen $0400, character base $1000 = ROM set 1), which reads back as 21 ($15); `CHR$(14)` changes it to 23 ($17), which selects ROM set 2 at $1800. <!-- A:VIC-019 -->
- Keyboard: SHIFT + Commodore toggles the sets unless the KERNAL disables the toggle (`CHR$(8)` disables it, `CHR$(9)` enables it). <!-- A:VIC-020 -->

### Rendering rules

- Each glyph is 8 rows of 1 byte, the most significant bit is the leftmost pixel. A 1 bit shows the foreground colour (colour RAM $D800-$DBE7 for the 1000 screen cells), a 0 bit shows the background. <!-- A:VIC-021 -->
- In the ROM sets, glyphs 128-255 are the reverse images (all bits inverted) of glyphs 0-127, with one exception in each set: glyph 128 (reverse `@`) has $99 as its sixth byte where the inverse of glyph 0 would have $9D. <!-- A:VIC-022 -->
- Multicolour character mode pairs bits into 4 wide pixels: `00` = background ($D021), `01` = $D022, `10` = $D023, `11` = the character colour of the cell (colours 0-7). A cell uses multicolour pixels only when bit 3 of its colour RAM nybble is set, so hires and multicolour cells can be mixed. <!-- A:VIC-023 -->
- Multicolour mode is enabled with $D016 bit 4 (MCM); $D011 bit 4 is DEN (display enable). <!-- A:VIC-024 -->

### Custom character sets in RAM

- A RAM character set must start on a 2 KB boundary in the same 16 KB VIC bank as the screen memory. <!-- A:VIC-025 -->
- The VIC cannot see RAM at $1000-$1FFF of bank 0 and bank 2 (CPU $1000-$1FFF and $9000-$9FFF), because the character ROM appears there for the VIC. <!-- A:VIC-026 -->
- To read the character ROM with the CPU, clear CHAREN (bit 2 of $01) while LORAM or HIRAM stays set; this maps the ROM at $D000-$DFFF and removes the I/O area, so disable interrupts (`SEI`) first. With LORAM, HIRAM and CHAREN all 0 the CPU sees RAM at $D000. <!-- A:VIC-027 -->

## Bus Arbitration

- Every cycle has a phase 1 access (g-, p-, s-, refresh or idle access); the c-accesses and the first and third s-access of a sprite (DMA0 and DMA2) use phase 2. <!-- A:VIC-028 -->
- On a bad line the character pointer (c-) accesses cost 40 extra phase-2 cycles; each sprite with DMA on costs 2 phase-2 cycles per line. <!-- A:VIC-029 -->
- BA goes low three cycles before the VIC takes over phase 2; AEC follows three cycles later, so the CPU can finish up to three write cycles. <!-- A:VIC-030 -->
- The CPU stops only on read cycles; write cycles continue until RDY low is seen on the next read. <!-- A:VIC-031 -->

## Register Map ($D000-$D02E, repeated every $40)

| # | Addr | Bits | Purpose |
| --- | --- | --- | --- |
| 0 | $d000 | M0X[7:0] | Sprite 0 X (LSB). |
| 1 | $d001 | M0Y[7:0] | Sprite 0 Y. |
| 2 | $d002 | M1X[7:0] | Sprite 1 X (LSB). |
| 3 | $d003 | M1Y[7:0] | Sprite 1 Y. |
| 4 | $d004 | M2X[7:0] | Sprite 2 X (LSB). |
| 5 | $d005 | M2Y[7:0] | Sprite 2 Y. |
| 6 | $d006 | M3X[7:0] | Sprite 3 X (LSB). |
| 7 | $d007 | M3Y[7:0] | Sprite 3 Y. |
| 8 | $d008 | M4X[7:0] | Sprite 4 X (LSB). |
| 9 | $d009 | M4Y[7:0] | Sprite 4 Y. |
| 10 | $d00a | M5X[7:0] | Sprite 5 X (LSB). |
| 11 | $d00b | M5Y[7:0] | Sprite 5 Y. |
| 12 | $d00c | M6X[7:0] | Sprite 6 X (LSB). |
| 13 | $d00d | M6Y[7:0] | Sprite 6 Y. |
| 14 | $d00e | M7X[7:0] | Sprite 7 X (LSB). |
| 15 | $d00f | M7Y[7:0] | Sprite 7 Y. |
| 16 | $d010 | M7X8..M0X8 | Sprite X MSBs. |
| 17 | $d011 | RST8 ECM BMM DEN RSEL YSCROLL[2:0] | Control 1: raster MSB, mode flags, display enable, 25/24 rows, vertical scroll. |
| 18 | $d012 | RASTER[7:0] | Raster counter (read) / raster compare value (write). |
| 19 | $d013 | LPX[7:0] | Light-pen X (bits 8-1). |
| 20 | $d014 | LPY[7:0] | Light-pen Y (bits 7-0). |
| 21 | $d015 | M7E..M0E | Sprite enable bits. |
| 22 | $d016 | -- RES MCM CSEL XSCROLL[2:0] | Control 2: multicolour, 40/38 columns, horizontal scroll (RES has no function on 6567/6569). |
| 23 | $d017 | M7YE..M0YE | Sprite Y expansion. |
| 24 | $d018 | VM13..VM10 CB13..CB11 - | Video matrix and character/bitmap base pointers. |
| 25 | $d019 | IRQ --- ILP IMMC IMBC IRST | Interrupt latch (write 1 to clear a latch bit, bit 7 is set while the IRQ line is low). |
| 26 | $d01a | ---- ELP EMMC EMBC ERST | Interrupt enable mask. |
| 27 | $d01b | M7DP..M0DP | Sprite priority (0 in front of foreground graphics, 1 behind). |
| 28 | $d01c | M7MC..M0MC | Sprite multicolour enable. |
| 29 | $d01d | M7XE..M0XE | Sprite X expansion. |
| 30 | $d01e | M7M..M0M | Sprite-sprite collision flags (cleared by a read). |
| 31 | $d01f | M7D..M0D | Sprite-data collision flags (cleared by a read). |
| 32 | $d020 | ---- EC[3:0] | Border colour. |
| 33 | $d021 | ---- B0C[3:0] | Background colour 0. |
| 34 | $d022 | ---- B1C[3:0] | Background colour 1. |
| 35 | $d023 | ---- B2C[3:0] | Background colour 2. |
| 36 | $d024 | ---- B3C[3:0] | Background colour 3. |
| 37 | $d025 | ---- MM0[3:0] | Sprite multicolour 0. |
| 38 | $d026 | ---- MM1[3:0] | Sprite multicolour 1. |
| 39 | $d027 | ---- M0C[3:0] | Sprite 0 colour. |
| 40 | $d028 | ---- M1C[3:0] | Sprite 1 colour. |
| 41 | $d029 | ---- M2C[3:0] | Sprite 2 colour. |
| 42 | $d02a | ---- M3C[3:0] | Sprite 3 colour. |
| 43 | $d02b | ---- M4C[3:0] | Sprite 4 colour. |
| 44 | $d02c | ---- M5C[3:0] | Sprite 5 colour. |
| 45 | $d02d | ---- M6C[3:0] | Sprite 6 colour. |
| 46 | $d02e | ---- M7C[3:0] | Sprite 7 colour. |

The table above lists bit names as in VIC-AUG section 3.2; `-` marks an unused bit. <!-- A:VIC-032 -->

- Unused bits read as 1: $d016 bits 7-6, $d018 bit 0, $d019 bits 6-4, $d01a bits 7-4, and bits 7-4 of $d020-$d02e. <!-- A:VIC-033 -->
- $d01e and $d01f cannot be written; a read returns the latched bits and clears them. <!-- A:VIC-034 -->
- The registers repeat every $40 bytes in $d000-$d3ff. <!-- A:VIC-035 -->
- The unused addresses $d02f-$d03f read $ff and ignore writes. <!-- A:VIC-036 -->
- Bit 7 of $d011 (RST8) is bit 8 of the raster counter and of the raster compare value. <!-- A:VIC-037 -->

The KERNAL sets $d011=$9b, $d016=$08, $d018=$14, $d020=$0e, $d021=$06 when the screen editor is initialised. <!-- A:VIC-038 -->

## Palette

| Code | Colour | RGB in C64 Bridge |
| --- | --- | --- |
| 0 | Black | `#000000` |
| 1 | White | `#FFFFFF` |
| 2 | Red | `#813338` |
| 3 | Cyan | `#75CEC8` |
| 4 | Pink (also called Purple) | `#8E3C97` |
| 5 | Green | `#56AC4D` |
| 6 | Blue | `#2E2C9B` |
| 7 | Yellow | `#EDF171` |
| 8 | Orange | `#8E5029` |
| 9 | Brown | `#553800` |
| 10 | Light red | `#C46C71` |
| 11 | Dark gray | `#4A4A4A` |
| 12 | Medium gray | `#7B7B7B` |
| 13 | Light green | `#A9FF9F` |
| 14 | Light blue | `#706DEB` |
| 15 | Light gray | `#B2B2B2` |

The colour names above are those of VIC-AUG section 3.3; the RGB values depend on chip revision and on the display or emulator palette. <!-- A:VIC-039 -->

The RGB column holds the colours that the C64 Bridge image converters (`render_bitmap`, `convert_*`, `import`) expect and that `capture_frame` PNG files use: draw with exactly these values to choose the colour index. <!-- A:TOOL-944 -->
A picture whose colours all belong to one of the palettes `vice-default` (the list below), `pepto-pal`, `colodore`, `godot`, `vice`, `pixcen`, `ptoing`, `community-colors`, `lemon64`, `ultimate64` or `rgb` (pure `#FF0000` red and so on) is translated by colour index, and the result names it in `sourcePalette`. <!-- A:TOOL-945 -->
In any other picture the sprite, character and tile converters take for each pixel the nearest of the 16 colours, which can be another index than intended; `warnings` then lists the source colours and the index each became. <!-- A:TOOL-946 -->

`render_bitmap` matches a picture against the colours of the screen that shows it (`palette`): `vice`, the default of x64sc 3.10, or `ultimate64`, the default of the Ultimate 64 firmware. A picture whose pixels are all values of the RGB column keeps its colour indexes. <!-- A:TOOL-999c -->

### VICE default palette

x64sc 3.10 and 3.11 with their default settings (PAL, no palette file) shows these colours, index 0 to 15: `#000000` `#FFFFFF` `#AF3C58` `#7EF3D6` `#AA40F5` `#62D532` `#2C3DEC` `#FFFF46` `#B7631E` `#775300` `#EE7B95` `#626262` `#949494` `#B7FF86` `#7385FF` `#CDCDCD`; an NTSC screen has other values. <!-- A:VICE-028 -->

## Display Geometry

- The screen is rendered line by line; 8 pixels are generated per CPU cycle. <!-- A:VIC-040 -->
- The display window is fixed in the middle of the visible area; the border covers the surroundings. <!-- A:VIC-041 -->
- `RSEL` (bit 3 of $d011): 24 rows (192 pixels, raster lines $37-$f6) or 25 rows (200 pixels, raster lines $33-$fa). <!-- A:VIC-042 -->
- `CSEL` (bit 3 of $d016): 38 columns (304 pixels, X $1f-$14e) or 40 columns (320 pixels, X $18-$157). <!-- A:VIC-043 -->
- `XSCROLL[2:0]` and `YSCROLL[2:0]` scroll the graphics inside the display window by 0-7 pixels; the window itself does not move. <!-- A:VIC-044 -->

| Chip (video) | Lines | Cycles per line | Cycles per frame | Frame rate | Visible lines | Visible pixels per line | X of cycle 1 | Visible X range |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 6569 (PAL) | 312 | 63 | 19656 | 50.12 Hz at 985248 Hz | 284 | 403 | $194 | $1e0-$17c | <!-- A:VIC-045 -->
| 6567R56A (NTSC, old) | 262 | 64 | 16768 | 60.99 Hz at 1022727 Hz | 234 | 411 | $19c | $1e8-$184 | <!-- A:VIC-046 -->
| 6567R8 (NTSC) | 263 | 65 | 17095 | 59.83 Hz at 1022727 Hz | 235 | 418 | $19c | $1e9-$18c | <!-- A:VIC-047 -->

### Cycles per raster line

Cycles per raster line: PAL 6569 has 63, NTSC 6567R56A has 64 and NTSC 6567R8 has 65. <!-- A:VIC-045 A:VIC-046 A:VIC-047 -->

Cycles per frame is lines times cycles per line; the frame rate is the CPU clock divided by cycles per frame. The X coordinate of cycle 1 is the reference point of a raster line (the raster IRQ), so the first visible X coordinate is numerically larger than the last. <!-- A:VIC-048 -->

## Bad Lines and Counters

- Bad line condition: at the falling edge of phi0, raster is $30 to $f7 inclusive, the low three bits of raster equal `YSCROLL`, and `DEN` was set during at least one cycle of raster line $30. <!-- A:VIC-049 -->
- On a bad line the VIC pulls BA low from cycle 12, keeps AEC low from cycle 15 and performs 40 c-accesses in cycles 15-54 (phase 2); this is the same on 6569, 6567R56A and 6567R8. <!-- A:VIC-050 -->
- The CPU is stopped for 40 to 43 cycles per bad line (40 c-accesses plus up to three cycles in which BA is low but writes still proceed). <!-- A:VIC-051 -->
- Internal counters: `VC` (10-bit), `VCBASE` (10-bit), `RC` (3-bit) and `VMLI` (6-bit index into the 40x12 buffer). <!-- A:VIC-052 -->
- In cycle 14 of each line `VC` is loaded from `VCBASE` and `VMLI` is cleared; if a bad line condition exists, `RC` is also cleared. <!-- A:VIC-053 -->
- Each g-access in display state increments `VC` and `VMLI`. <!-- A:VIC-054 -->
- In cycle 58: if `RC` is 7, the sequencer goes idle (when there is no bad line condition) and `VCBASE` is loaded from `VC`; if the sequencer is in display state afterwards, `RC` is incremented. <!-- A:VIC-055 -->
- VIC-AUG places the updates of cycles 14 and 58 in phase 1; the VICE cycle table lists them on the phase 2 entry of the same cycle. The cycle numbers agree. <!-- A:VIC-056 -->
- Idle state fetches from $3fff ($39ff when ECM=1) with the video matrix data treated as 0. <!-- A:VIC-057 -->

## Memory Access Types per Raster Line

- `c`: video matrix and colour RAM (12 bits). <!-- A:VIC-058 -->
- `g`: character or bitmap data (8 bits), or the idle access at $3fff/$39ff. <!-- A:VIC-059 -->
- `p`: sprite pointer, one per sprite in every line, also for sprites that are off. <!-- A:VIC-060 -->
- `s`: sprite data, three bytes per sprite with DMA on, directly after its `p` access. <!-- A:VIC-061 -->
- `r`: DRAM refresh, five accesses per line. <!-- A:VIC-062 -->
- `i`: idle access to $3fff. <!-- A:VIC-063 -->
- The order is hard-wired for each chip: a bad line adds 40 consecutive `c` accesses and sprites with DMA add `s` accesses right after their `p` access. <!-- A:VIC-064 -->

## Graphics Modes (ECM/BMM/MCM)

Graphics mode is selected by the following bits in $d011 and $d016:

- `ECM` (bit 6 of $d011): Extended Colour Mode. <!-- A:VIC-065 -->
- `BMM` (bit 5 of $d011): Bit Map Mode. <!-- A:VIC-066 -->
- `MCM` (bit 4 of $d016): Multi Colour Mode. <!-- A:VIC-067 -->

| Mode | Bits (ECM/BMM/MCM) | Memory interpretation | Pixel output |
| --- | --- | --- | --- |
| Standard text | 0/0/0 | `c`: char code + colour nybble; `g`: CB bits + RC | 8x8 pixels; bit 1 uses `c[11:8]`, bit 0 uses B0C ($d021). | <!-- A:VIC-068 -->
| Multicolour text | 0/0/1 | `c[11]` selects multi flag | Flag 0: standard text with colours 0-7; flag 1: 4x8 pixels, 00->B0C, 01->B1C, 10->B2C, 11->`c[10:8]`. | <!-- A:VIC-069 -->
| Standard bitmap | 0/1/0 | `c`: foreground/background nybbles; `g`: bitmap byte | 8x8 pixels; bit 0 -> `c[3:0]`, bit 1 -> `c[7:4]`. | <!-- A:VIC-070 -->
| Multicolour bitmap | 0/1/1 | `c`: colours for 01/10/11 | 4x8 pixels; 00->B0C, 01->`c[7:4]`, 10->`c[3:0]`, 11->`c[11:8]`. | <!-- A:VIC-071 -->
| ECM text | 1/0/0 | The two upper bits of the char code select B0C..B3C; the character set is reduced to 64 | Foreground uses `c[11:8]`; background chosen by `c[7:6]`. | <!-- A:VIC-072 -->
| Invalid text | 1/0/1 | Addressing as ECM, multicolour-style pixel pairs | All pixels black; the sequencer still generates data, so sprite collisions occur. | <!-- A:VIC-073 -->
| Invalid bitmap 1 | 1/1/0 | Bitmap with address bits 9 and 10 forced low | All pixels black; the pattern repeats in sections; collisions still occur. | <!-- A:VIC-074 -->
| Invalid bitmap 2 | 1/1/1 | Multicolour bitmap with address bits 9 and 10 forced low | All pixels black; collisions possible; 4x8 pixel grouping. | <!-- A:VIC-075 -->
| Idle state | any (while the sequencer is idle) | `g` access at $3fff/$39ff, video matrix data treated as 0 | Background or black, depending on the mode. | <!-- A:VIC-076 -->

## Sprites

- A sprite has 63 bytes (21 rows of 3 bytes). The pointer table is the last 8 bytes of the video matrix (video matrix base + $3f8; $07f8-$07ff for the default screen at $0400); the pointer value times 64 is the sprite data address inside the VIC bank. <!-- A:VIC-077 -->
- Each sprite has counters `MC` (6-bit) and `MCBASE` and a Y expansion flip-flop. <!-- A:VIC-078 -->
- DMA enable: in the DMA check cycles the VIC tests `MxE` and `Y == RASTER[7:0]`; if both are true and DMA is off, DMA is switched on, `MCBASE` is cleared and, when `MxYE` is set, the Y expansion flip-flop is cleared. The check cycles are 55 and 56 on the 6569 and 56 and 57 on the 6567R56A and 6567R8. <!-- A:VIC-079 -->
- Display start: in the display check cycle `MC` is loaded from `MCBASE`, and the sprite is displayed from this line if DMA is on and Y matches. This is cycle 58 on the 6569 and 6567R56A and cycle 59 on the 6567R8 (VICE cycle table). <!-- A:VIC-080 -->
- Sprite fetches: after the `p` access, three `s` accesses read the data bytes into a 24-bit shift register; `MC` increments after each. <!-- A:VIC-081 -->
- Display: the shift register outputs bits once the beam X equals the sprite X; multicolour sprites combine two bits; X expansion halves the shift rate; Y expansion shows each line twice. <!-- A:VIC-082 -->
- Vertical reuse: change Y after the display has finished to show the same sprite again later. <!-- A:VIC-083 -->
- Horizontal reuse in the same line is not possible: after 24 pixels the shift register is empty. <!-- A:VIC-084 -->
- Priority: sprite 0 has the highest priority and sprite 7 the lowest. With `MxDP=0` a sprite is in front of the foreground graphics, with `MxDP=1` behind it; the order is background, then foreground and sprites in the order given by `MxDP`, then border. <!-- A:VIC-085 -->
- Collisions: $d01e (sprite-sprite) and $d01f (sprite-graphics) latch bits until they are read; the interrupt is raised only for the first collision, while the register was zero. <!-- A:VIC-086 -->

## Border Logic

- Two flip-flops: the main border flip-flop (controls the border colour) and the vertical border flip-flop (gates the sequencer output). <!-- A:VIC-087 -->
- Comparators per axis use RSEL/CSEL values: horizontal $1f/$14f (38 columns) or $18/$158 (40 columns); vertical $37/$f7 (24 rows) or $33/$fb (25 rows). <!-- A:VIC-088 -->
- Rules: reaching the right value sets the main border; the left value clears it when the vertical flip-flop is reset; the vertical flip-flop is set at the bottom value and cleared at the top value (only with DEN=1). <!-- A:VIC-089 -->

## Display Enable (DEN)

- Clearing bit 4 of $d011 suppresses bad lines and keeps the vertical border set (the screen shows the border colour). <!-- A:VIC-090 -->
- Setting DEN in the middle of line $30 (with YSCROLL=0) makes it a late bad line and causes DMA delay. <!-- A:VIC-091 -->

## Light-Pen

- A negative edge on `LP` latches the beam position into $d013 (X bits 8-1, two-pixel resolution) and $d014 (Y bits 7-0). <!-- A:VIC-092 -->
- Only the first edge per frame is recognised; the trigger is released in the vertical blanking interval. <!-- A:VIC-093 -->
- `LP` shares a line with the keyboard matrix and joystick port 1 fire (CIA1 port B bit 4), so software can trigger it. <!-- A:VIC-094 -->

## Interrupts

| Bit | Latch ($d019) | Enable ($d01a) | Trigger |
| --- | --- | --- | --- |
| 0 | IRST | ERST | Raster compare hits the programmed line (checked in cycle 0; cycle 1 for line 0). | <!-- A:VIC-095 -->
| 1 | IMBC | EMBC | A sprite pixel overlaps a foreground graphics pixel. | <!-- A:VIC-096 -->
| 2 | IMMC | EMMC | Two or more sprites output non-transparent pixels at the same time. | <!-- A:VIC-097 -->
| 3 | ILP | ELP | Negative edge on the light-pen input. | <!-- A:VIC-098 -->

- Writing 1 to a latch bit clears it; bit 7 of $d019 is set while the VIC holds the IRQ line low. <!-- A:VIC-099 -->
- The VIC holds IRQ low while at least one latch bit has its enable bit set (level-sensitive); the handler must clear the latch before returning. <!-- A:VIC-100 -->

## DRAM Refresh

- Five refresh reads per raster line use an 8-bit REF counter that is reset to $ff in line 0 and decremented after each refresh access. <!-- A:VIC-101 -->
- Refresh addresses are $3fff, $3ffe, $3ffd, $3ffc and $3ffb in line 0, continuing downward and wrapping every 256 refreshes. <!-- A:VIC-102 -->

## Notable Effects

- Hyperscreen: switch RSEL or CSEL so the border comparisons never match (for the lower border: with RSEL=1, clear RSEL while the raster is at lines 248-250, set it again after line 251) to disable the border and expose idle graphics or sprites. <!-- A:VIC-103 -->
- FLD (Flexible Line Distance): change YSCROLL to delay bad lines; this controls line spacing and scrolls down without moving memory. <!-- A:VIC-104 -->
- FLI (Flexible Line Interpretation): force a bad line in every raster line (write YSCROLL after cycle 14) to reload colour data per line; the video matrix base must be switched per line, and the first three c-accesses read $ff, which causes stripes on the left. <!-- A:VIC-105 -->
- Cover for these stripes in hires FLI, where the three columns show light grey: a hires sprite (`$D027`) in front of a multicolour sprite (`$D025`, `$D026`, `$D028`) at X = 24, with own pixels on every line. PAL leaves 63 - 40 - 7 = 16 cycles per line: 12 for `$D018` and `$D011` with a load each, 10 with one load where the screen RAM number has bit 1 set (`LDA #`, `STA $D018`, `SAX $D011` with X = `$3F`), so most lines can also change one sprite colour. The pointers come from the screen RAM of the line before; eight screen RAMs and 21 sprite rows give 168 lines of pixels without a pointer write. `c64_graphics render_bitmap` with `format: "afli"` and a `.prg` in `outputPath` builds this. <!-- A:VIC-161 -->
- Linecrunch: clear the bad line condition before cycle 14 so `RC` stays 7 and `VCBASE` advances by 40; this collapses a text line into one raster line. <!-- A:VIC-106 -->
- Doubled lines: assert a bad line condition in cycles 54-57 of the last line of a text line so `RC` wraps to 0 and the same line is shown twice. <!-- A:VIC-107 -->
- DMA delay: create a bad line condition while the sequencer is idle (cycles 15-53); the first three c-accesses see $ff or the low nybble of the CPU's opcode as colour, and `VC` is misaligned so the display shifts horizontally. <!-- A:VIC-108 -->
- Sprite stretching: toggle `MxYE` around cycle 16 to repeat or skip line increments; changing `MCBASE` this way allows arbitrary vertical scaling or double rendering. <!-- A:VIC-109 -->
