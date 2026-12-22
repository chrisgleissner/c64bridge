# C64 Memory Map (Quick Reference)

All addresses are shown as `hex` / `dec`. Group related entries to minimise token usage while keeping lookup simple.

## Memory Map Reference Routing

Use this quick map to select the narrowest reference before coding or patching memory.

| Need | MCP resource | File |
| --- | --- | --- |
| Whole 64 KB layout, RAM/ROM/I/O banks, VIC/SID/CIA ranges | `c64://memory/map` | `data/memory/memory-map.md` |
| Zero page, stack, page-2 buffers, page-3 vectors, cassette buffer | `c64://memory/zero-page-and-workspace` | `data/memory/low-memory-map.md` |
| BASIC ROM routines, parser/evaluator helpers, variables, strings, token dispatch | `c64://basic/rom-routines` | `data/basic/rom-routines.md` |
| KERNAL ROM routines, jump table, vectors, serial/tape/screen services | `c64://kernal/rom-routines` | `data/kernal/rom-routines.md` |
| Hardware register map for VIC-II, SID, CIA, colour RAM, expansion I/O | `c64://io/spec` | `data/io/io-spec.md` |
| CIA timer, keyboard, serial, TOD, IRQ/NMI register details | `c64://io/cia/spec` | `data/io/cia-spec.md` |

## Zero Page ($0000-$00FF) <!-- A:MEM-011 A:MEM-012 -->

| Label | Address | Purpose |
| --- | --- | --- |
| D6510 | $0000 / 0 | 6510 data direction register. |
| R6510 | $0001 / 1 | 6510 on-chip I/O bits (LORAM, HIRAM, CHAREN, cassette). |
| TEMP | $0002 / 2 | Free. |
| ADRAY1 | $0003-$0004 / 3-4 | FAC → integer jump vector ($B1AA). |
| ADRAY2 | $0005-$0006 / 5-6 | Integer → FAC jump vector ($B391). |
| CHARAC | $0007 / 7 | Search char / temp integer. |
| ENDCHR | $0008 / 8 | Quote scan flag (string end). |
| TRMPOS | $0009 / 9 | TAB column. |
| VERCK | $000A / 10 | Load (0) / verify (1). |
| COUNT | $000B / 11 | Input buffer pointer / subscript count. |
| DIMFLG | $000C / 12 | Default array dimension flag. |
| VALTYP | $000D / 13 | Data type: $00 numeric, $FF string. |
| INTFLG | $000E / 14 | $00 float, $80 integer. |
| GARBFL | $000F / 15 | DATA scan / list quote / GC flags. |
| SUBFLG | $0010 / 16 | Subscript ref / user function call flag. |
| INPFLG | $0011 / 17 | INPUT/GET/READ selector. |
| TANSGN | $0012 / 18 | TAN sign / compare result. |
| CHANNL | $0013 / 19 | Current input file number. |
| LINNUM | $0014-$0015 / 20-21 | Temporary integer value. |
| TEMPPT | $0016 / 22 | Temp string stack pointer. |
| LASTPT | $0017-$0018 / 23-24 | Last temp string address. |
| TEMPST | $0019-$0021 / 25-33 | Temp string stack. |
| INDEX | $0022-$0025 / 34-37 | Utility pointers. |
| RESHO | $0026-$002A / 38-42 | FP multiply/divide product. |
| TXTTAB | $002B-$002C / 43-44 | BASIC text start ($0801). |
| VARTAB | $002D-$002E / 45-46 | BASIC variables start. |
| ARYTAB | $002F-$0030 / 47-48 | BASIC arrays start. |
| STREND | $0031-$0032 / 49-50 | BASIC arrays end + 1. |
| FRETOP | $0033-$0034 / 51-52 | String heap bottom. |
| FRESPC | $0035-$0036 / 53-54 | Utility string pointer. |
| MEMSIZ | $0037-$0038 / 55-56 | BASIC memory top ($A000). |
| CURLIN | $0039-$003A / 57-58 | Current BASIC line. |
| OLDLIN | $003B-$003C / 59-60 | Previous BASIC line. |
| OLDTXT | $003D-$003E / 61-62 | CONT statement pointer. |
| DATLIN | $003F-$0040 / 63-64 | Current DATA line. |
| DATPTR | $0041-$0042 / 65-66 | Current DATA item address. |
| INPPTR | $0043-$0044 / 67-68 | INPUT pointer temp. |
| VARNAM | $0045-$0046 / 69-70 | Variable name lookup. |
| VARPNT | $0047-$0048 / 71-72 | Pointer to variable value/descriptor. |
| FORPNT | $0049-$004A / 73-74 | FOR/NEXT index pointer. |
| OPPTR | $004B-$004C / 75-76 | Operator table offset; also TXTPTR save for READ/INPUT/GET. |
| OPMASK | $004D / 77 | FRMEVL mask. |
| DEFPNT | $004E-$004F / 78-79 | Pointer to the current FN descriptor. |
| DSCPNT | $0050-$0052 / 80-82 | Temporary string descriptor pointer and length. |
| FOUR6 | $0053 / 83 | Garbage-collection step constant. |
| JMPER | $0054-$0056 / 84-86 | `JMP` plus address used for function calls. |
| - | $0057-$0060 / 87-96 | BASIC numeric work area. |
| FAC1 | $0061-$0066 / 97-102 | FP accumulator 1: exponent, mantissa, sign. |
| SGNFLG / BITS | $0067-$0068 / 103-104 | Series count and overflow bits. |
| FAC2 | $0069-$006E / 105-110 | FP accumulator 2: exponent, mantissa, sign. |
| ARISGN | $006F / 111 | Arithmetic result sign. |
| FACOV | $0070 / 112 | Rounding byte. |
| FBUFPT | $0071-$0072 / 113-114 | CRUNCH/ASCII pointers. |
| CHRGET | $0073-$008A / 115-138 | BASIC text fetch routine. |
| CHRGOT | $0079 / 121 | Re-read current char entry. |
| TXTPTR | $007A-$007B / 122-123 | BASIC text pointer. |
| RNDX | $008B-$008F / 139-143 | RND seed. |
| STATUS | $0090 / 144 | Kernal I/O status (ST). |
| STKEY | $0091 / 145 | STOP key flag ($7F). |
| SVXT | $0092 / 146 | Tape timing constant. |
| VERCK | $0093 / 147 | Load/verify flag. |
| C3PO / BSOUR | $0094-$0095 / 148-149 | Serial bus buffers. |
| SYNO | $0096 / 150 | Cassette sync number. |
| XSAV | $0097 / 151 | Register save (CHRIN/RS232). |
| LDTND | $0098 / 152 | Open files count / index. |
| DFLTN/O | $0099-$009A / 153-154 | Default input/output devices. |
| PRTY / DPSW | $009B-$009C / 155-156 | Tape parity & state. |
| MSGFLG | $009D / 157 | Error message mode. |
| PTR1 / PTR2 | $009E-$009F / 158-159 | Tape error log indices. |
| TIME | $00A0-$00A2 / 160-162 | Jiffy clock, incremented by the IRQ routine (UDTIM). |
| TSFCNT / TBTCNT / CNTDN | $00A3-$00A5 / 163-165 | Tape counters. |
| BUFPNT | $00A6 / 166 | Tape buffer pointer. |
| INBIT-ROPRTY | $00A7-$00BD / 167-189 | RS232/tape temporaries. |
| FSBLK | $00BE / 190 | Tape block count. |
| MYCH | $00BF / 191 | Serial word buffer. |
| CAS1 | $00C0 / 192 | Tape motor switch. |
| STAL | $00C1-$00C2 / 193-194 | Load/save start address. EAL, the load end address, is $00AE-$00AF / 174-175. |
| MEMUSS | $00C3-$00C4 / 195-196 | Tape type 3/general pointer. |
| LSTX | $00C5 / 197 | Last key matrix value. |
| Keyboard/editor | $00C6-$00F2 / 198-242 | Buffer, cursor, quote, insert, link table. |
| USER | $00F3-$00F4 / 243-244 | Colour RAM pointer. |
| KEYTAB | $00F5-$00F6 / 245-246 | Keyboard decode vector ($EB81). |
| RIBUF / ROBUF | $00F7-$00FA / 247-250 | RS232 buffer pointers. |
| FREKZP | $00FB-$00FE / 251-254 | Free ZP workspace. |
| BASZPT | $00FF / 255 | BASIC temp / FP→ASCII area. |

## Page $0100-$03FF Highlights

- $0100-$01FF: CPU stack; BASIC also uses the low part as work area. <!-- A:MEM-013 -->
- $0200-$0258: Screen input buffer (INBUF, 89 bytes). <!-- A:MEM-014 -->
- $0259-$0276: Kernal file tables (LAT/FAT/SAT, 10 entries each). <!-- A:MEM-014 -->
- $0277-$0280: Keyboard FIFO; its size is in $0289. <!-- A:MEM-014 -->
- $0281-$0284: OS memory bounds (bottom, top). <!-- A:MEM-014 -->
- $0285-$029E: Keyboard repeat, shift flags, RS232 state. <!-- A:MEM-014 -->
- $029F-$02A5: IRQ, RS232 and CIA temporaries. <!-- A:MEM-014 -->
- $02A6: PAL/NTSC flag; the KERNAL reads it at reset to load CIA1 timer A with the PAL or the NTSC 60 Hz value (0 = NTSC). <!-- A:MEM-015 -->
- $02A7-$02FF: Unused (sprite block 11 at $02C0-$02FF is a common use). <!-- A:MEM-014 -->
- $0300-$030B: BASIC vectors. <!-- A:MEM-016 -->
- $030C-$030F: Saved A, X, Y, P of SYS; $0310-$0312: `JMP` and address of the `USR` function (default `$B248`, ILLEGAL QUANTITY). <!-- A:MEM-016 -->
- $0314-$0333: Kernal vectors (IRQ, BRK, NMI, OPEN, CLOSE, CHKIN, CKOUT, CLRCH, BASIN, BSOUT, STOP, GETIN, CLALL, user, LOAD, SAVE). <!-- A:MEM-016 -->
- $0334-$033B: Unused. <!-- A:MEM-017 -->
- $033C-$03FB: Tape buffer (192 bytes). <!-- A:MEM-017 -->
- $0340-$03FF: Sprite blocks 13-15 when the VIC bank is 0 (they overlap the tape buffer). <!-- A:MEM-018 -->
- $0400-$07E7: Default screen RAM; $07F8-$07FF default sprite pointers. <!-- A:MEM-019 -->

## Main RAM / ROM Banks

| Range | Decimal | Notes |
| --- | --- | --- |
| $0800-$9FFF | 2048-40959 | Default BASIC program RAM (text starts at $0801). |
| $8000-$9FFF | 32768-40959 | Cartridge ROM (ROML) when a cartridge is mapped (see below), else RAM. |
| $A000-$BFFF | 40960-49151 | BASIC ROM, cartridge ROM (ROMH) or RAM. |
| $C000-$CFFF | 49152-53247 | RAM. |
| $D000-$DFFF | 53248-57343 | I/O, colour RAM, character ROM or RAM. |
| $E000-$FFFF | 57344-65535 | KERNAL ROM or RAM (cartridge ROMH in Ultimax mode). |
<!-- A:MEM-029 -->

## CPU Port ($0000/$0001) and Banking

- `$0000` is the data direction register of the 6510 port (bit = 1: output, 0: input). It is 0 after power-on and reset; the KERNAL reset routine writes `$2F` to it (bits 0-3 and 5 output, bit 4 input) after writing `$E7` to `$0001`. <!-- A:MEM-001 -->
- `$0001` bits: 0 LORAM, 1 HIRAM, 2 CHAREN (see table), 3 cassette write line (output), 4 cassette switch sense (input, reads 0 while a cassette key is pressed), 5 cassette motor control (output, 0 = motor on, 1 = motor off), 6-7 not connected. <!-- A:MEM-002 -->
  MAP64 describes bit 5 the other way round (1 = motor on); the KERNAL routine at `$FCCA` that turns the motor off sets bit 5.
- Bits 6 and 7 have no pin. When they are written as outputs and then switched to inputs, VICE 3.10 lets the value fall back to 0 after 350,000 to 420,000 cycles; the behaviour of real chips and of the Ultimate is not verified. <!-- A:MEM-003 -->
- With no cartridge and KERNAL initialisation done, `$0001` reads `$37` (VICE 3.10). <!-- A:MEM-001 -->
- The banking logic uses `(~DDR | DATA) & 7` of the port: a bit that is an input counts as 1 (pull-up), so after reset the KERNAL, BASIC and I/O are visible. <!-- A:MEM-006 -->

Visible memory by `$0001` bits 2-0 (CHAREN, HIRAM, LORAM) with no cartridge (EXROM and GAME high): <!-- A:MEM-004 -->

| Bits 2-0 | `$A000-$BFFF` | `$D000-$DFFF` | `$E000-$FFFF` |
| --- | --- | --- | --- |
| `%000` | RAM | RAM | RAM |
| `%001` | RAM | Char ROM | RAM |
| `%010` | RAM | Char ROM | KERNAL |
| `%011` | BASIC | Char ROM | KERNAL |
| `%100` | RAM | RAM | RAM |
| `%101` | RAM | I/O | RAM |
| `%110` | RAM | I/O | KERNAL |
| `%111` | BASIC | I/O | KERNAL |

- `$0000-$9FFF` and `$C000-$CFFF` are RAM in every mode without a cartridge. <!-- A:MEM-008 -->
- A write to an address where ROM is visible (BASIC, KERNAL, character ROM) stores into the RAM at that address; I/O addresses are the exception. Reads return the ROM until it is banked out. <!-- A:MEM-007 -->

### Switching BASIC and KERNAL ROM off

To disable BASIC and KERNAL ROM, write `$0001` bits 2-0 as `%101` (RAM at `$A000-$BFFF` and `$E000-$FFFF`, I/O visible) or `%100` (RAM everywhere, I/O hidden). `%110` maps only BASIC out. These bits are outputs once the KERNAL has initialised `$0000`. <!-- A:MEM-004 A:MEM-001 -->

With the KERNAL ROM off, the vectors at `$FFFA-$FFFF` are RAM and must be set by the program before an interrupt occurs. <!-- A:GDEV-527 -->

Cartridge lines (VICE 3.10 model; not verified on Ultimate hardware): <!-- A:MEM-005 -->

| Cartridge | Lines | `$8000-$9FFF` | `$A000-$BFFF` | Rest |
| --- | --- | --- | --- | --- |
| 8K | EXROM low, GAME high | ROML if LORAM=1 and HIRAM=1, else RAM | as in the table above | as in the table above |
| 16K | EXROM and GAME low | ROML if LORAM=1 and HIRAM=1, else RAM | ROMH if HIRAM=1, else RAM | as in the table above, except `%001`: RAM at `$D000` |
| Ultimax | GAME low, EXROM high | ROML at any `$0001` | open (nothing mapped) | RAM only at `$0000-$0FFF`; `$1000-$7FFF` and `$C000-$CFFF` open; I/O at `$D000-$DFFF`; ROMH at `$E000-$FFFF` |

## VIC Bank and Character ROM Image

- The VIC-II reads RAM in a 16 KB bank selected by CIA2 `$DD00` bits 1-0, which are inverted: `%11` = bank 0 (`$0000-$3FFF`), `%10` = bank 1 (`$4000-$7FFF`), `%01` = bank 2 (`$8000-$BFFF`), `%00` = bank 3 (`$C000-$FFFF`). Bits 0-1 of `$DD02` must be outputs (the KERNAL sets them); keep the other bits of `$DD00` (serial bus lines) unchanged. <!-- A:MEM-009 -->
- Outside Ultimax cartridge mode, the VIC sees the character ROM instead of RAM at VIC addresses `$1000-$1FFF` in banks 0 and 2 (CPU addresses `$1000-$1FFF` and `$9000-$9FFF`), whatever `$0001` is. In banks 1 and 3 it reads RAM there. <!-- A:MEM-010 -->
- Outside Ultimax cartridge mode, VIC accesses never see BASIC, KERNAL or I/O; they read the RAM at the CPU address of the bank. <!-- A:MEM-010 -->
- In Ultimax cartridge mode (VICE 3.10 emulation, not tested on hardware) the VIC reads cartridge ROMH at VIC addresses `$3000-$3FFF` of the selected bank (ROMH offset `$1000-$1FFF`) and RAM below that; the character ROM is not visible. <!-- A:MEM-122 -->

## Vectors

- Hardware vectors at the top of the KERNAL ROM (901227-02 and -03): NMI `$FFFA/B` = `$FE43`, RESET `$FFFC/D` = `$FCE2`, IRQ/BRK `$FFFE/F` = `$FF48`. <!-- A:MEM-022 -->
- The KERNAL IRQ, BRK and NMI routines jump through the RAM vectors `$0314/$0315` (default `$EA31`), `$0316/$0317` (default `$FE66`) and `$0318/$0319` (default `$FE47`). The other RAM vectors are listed in `c64://memory/zero-page-and-workspace`. <!-- A:MEM-023 -->

## VIC-II ($D000-$D02E) <!-- A:MEM-024 -->

| Address | Meaning |
| --- | --- |
| $D000-$D00F | Sprite 0-7 X/Y (with $D010 MSBs). |
| $D011 | Control: 25-row, bitmap, Y scroll, raster bit 8. |
| $D012 | Raster compare. |
| $D013-$D014 | Light-pen latch X/Y. |
| $D015 | Sprite enable bits. |
| $D016 | Control: 40-column, X scroll, multicolour bit. |
| $D017 | Sprite Y expand. |
| $D018 | Matrix/charset base select. |
| $D019 | IRQ flags (raster, s-sprite, s-bg, light pen). |
| $D01A | IRQ mask. |
| $D01B | Sprite/background priority. |
| $D01C | Sprite multicolour enable. |
| $D01D | Sprite X expand. |
| $D01E-$D01F | Sprite collision flags. |
| $D020-$D024 | Border + background colours 0-3. |
| $D025-$D026 | Sprite shared multicolours. |
| $D027-$D02E | Sprite colours 0-7. |

## SID ($D400-$D41C) <!-- A:MEM-025 -->

- Voices 1-3: freq ($D400/$01, $D407/$08, $D40E/$0F), pulse width ($D402-$D403 etc.), control ($D404,$D40B,$D412), ADSR ($D405-$D406 etc.).
- Filter: cutoff ($D415-$D416), resonance/mix ($D417), mode+volume ($D418).
- Read-backs (read-only): paddles ($D419-$D41A), OSC3 ($D41B, upper 8 bits of the voice 3 waveform output), ENV3 ($D41C, voice 3 envelope level). <!-- A:SID-023 -->
- On a stock C64 the 32-byte SID register block repeats through $D400-$D7FF; the Ultimate maps further SIDs into this range when configured (and at `$DE00-$DFE0`, which the multi-SID page advises against; see `c64://ultimate/multisid`). <!-- A:MSID-001 A:MSID-003 -->

## CIA #1 ($DC00-$DC0F) <!-- A:MEM-026 -->

| Address | Role |
| --- | --- |
| $DC00 | Port A: keyboard column select, joystick port 2, paddle select. |
| $DC01 | Port B: keyboard rows, joystick port 1, timer outputs. |
| $DC02-$DC03 | DDR for ports. |
| $DC04-$DC07 | Timers A/B low/high. |
| $DC08-$DC0B | Time-of-day clock (tenths, sec, min, hour). |
| $DC0C | Serial buffer. |
| $DC0D | IRQ control (FLAG1, serial, TOD alarm, timers). |
| $DC0E-$DC0F | Timer control (frequency, one-shot, toggle, start). |

## CIA #2 ($DD00-$DD0F) <!-- A:MEM-027 -->

| Address | Role |
| --- | --- |
| $DD00 | Port A: serial bus lines, VIC bank select, user port. |
| $DD01 | Port B: user/RS-232 control lines. |
| $DD02-$DD03 | DDR for ports. |
| $DD04-$DD07 | Timers A/B. |
| $DD08-$DD0B | Time-of-day clock. |
| $DD0C | Serial buffer. |
| $DD0D | NMI control (FLAG2, serial, TOD alarm, timers). |
| $DD0E-$DD0F | Timer control (same layout as CIA1). |

## Miscellaneous

- $DE00-$DEFF (I/O 1) and $DF00-$DFFF (I/O 2): expansion port I/O, used by cartridges and, on Ultimate devices, by Ultimate features such as UCI. <!-- A:MEM-028 -->
- Sprite pointers: `$07F8-$07FF` (with the screen at `$0400`); value × 64 plus the VIC bank base gives the sprite data address. <!-- A:MEM-020 -->
- To map sprite 0 to `$02C0` in bank 0: `POKE 1024+1016,11` (pointer 11 ⇒ `$02C0`). <!-- A:MEM-020 -->
- Colour RAM: `$D800-$DBFF`, lower nybble only. <!-- A:MEM-021 -->
