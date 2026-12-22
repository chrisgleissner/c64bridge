# Low Memory Pages 0–3 (Zero Page, Stack, System Work Areas)

> Scope: **$0000–$03FF (0–1023)**: Zero page (BASIC + KERNAL vars), page-1 stack, page-2 system buffers/tables, page-3 vectors + **cassette (tape) buffer**.  

> Style: Same compact table schema used in your KERNAL/BASIC specs. **Hex + decimal** addresses. **Bold** = key/callable vectors.  

> Hints: Zero page gives **1‑byte addressing** → faster code; keep ML temporaries in $FB–$FE. If **tape is unused**, the **cassette buffer $033C–$03FB (828–1019)** is ideal for **small ML helpers** or even **sprite data** (e.g., sprite blocks 13 @ $0340–$037F, 14 @ $0380–$03BF). Keyboard buffering enables **“dynamic keyboard”** input injection. Adjust **LORAM/HIRAM/CHAREN** via $0001 for ROM/RAM banking. <!-- A:MEM-018 -->
> Related memory maps: `memory-map.md`, `../basic/rom-routines.md`, `../kernal/rom-routines.md`, `../io/io-spec.md`.

## Legend

A=Accumulator, X,Y=index, C=Carry; “—” = not applicable. Pointers are little‑endian unless noted.

## Zero Page <!-- A:MEM-011 -->

| Address | Decimal | Name | Function | Args | Input | Output | Notes |
|:--|:--|:--|:--|:--|:--|:--|:--|
| `$0000` | 0 | **D6510** | 6510 on‑chip I/O **Data Direction** | bitmask | — | — | Bits 0–5 valid (1 = output). 0 after reset; the KERNAL then writes `$2F` (Mapping gives `$EF`, which differs only in the unused bits 6–7). Configure port at $0001. |
| `$0001` | 1 | **R6510** | 6510 on‑chip **I/O Port** (banking + cassette) | bitmask | — | — | Bit0=LORAM,1=HIRAM,2=CHAREN (banking, see `memory-map.md`); 3=cassette write line; 4=cassette switch sense (0 = key pressed); 5=cassette motor (0 = on). |
| `$0002` | 2 | — | Unused | — | — | — | Free (zero page). |
| `$0003–$0004` | 3–4 | **ADRAY1** | Vector: FP→signed **int** | — | FAC1 | A,Y or $64/65 | Points to `$B1AA`. |
| `$0005–$0006` | 5–6 | **ADRAY2** | Vector: **int→FP** | — | A,Y or $64/65 | FAC1 | Points to `$B391`. |
| `$0007` | 7 | CHARAC | Scanner work byte | — | — | — | Search char for tokeniser. |
| `$0008` | 8 | ENDCHR | Scanner work byte | — | — | — | Often 0 or 34 ("). |
| `$0009` | 9 | TRMPOS | Cursor col before TAB/SPC | — | — | — | 0–79 logical col. |
| `$000A` | 10 | VERCK | LOAD(0)/VERIFY(1) flag → KERNAL | — | — | — | Also copied to $0093. |
| `$000B` | 11 | COUNT | Input buffer index/array subscripts | — | — | — | Tokeniser & DIM/array helper. |
| `$000C` | 12 | DIMFLG | Array build/reference flags | — | — | — | Array state. |
| `$000D` | 13 | VALTYP | Type flag | — | — | — | 0=numeric, $FF=string. |
| `$000E` | 14 | INTFLG | Numeric kind flag | — | — | — | $80=int, 0=float. |
| `$000F` | 15 | GARBFL | LIST/GC/tokenize flag | — | — | — | GC tried; LIST in quotes. |
| `$0010` | 16 | SUBFLG | “(” seen → array/FN | — | — | — | PTRGET helper. |
| `$0011` | 17 | INPFLG | GET/READ/INPUT kind | — | — | — | 0=INPUT, $40=GET, $98=READ. |
| `$0012` | 18 | TANSGN | Sign/compare mask | — | — | — | Also holds compare result flags. |
| `$0013` | 19 | CHANNL | Current I/O **channel** (CMD LFN) | — | device state | — | 0=screen/keyboard; ≠0 alters prompts/tabs. |
| `$0014–$0015` | 20–21 | LINNUM | Target/line number | — | — | — | Also PEEK/POKE/WAIT/SYS address temp. |
| `$0016` | 22 | TEMPPT | Temp string stack ptr | — | — | — | 3 slots @ $19–$21; FORMULA TOO COMPLEX if full. |
| `$0017–$0018` | 23–24 | LASTPT | Temp string stack last | — | — | — | =TEMPPT−3. |
| `$0019–$0021` | 25–33 | TEMPST | Temp string descriptors | — | — | — | length/addr triples. |
| `$0022–$0025` | 34–37 | INDEX | Misc temp/save | — | — | — | Scratch. |
| `$0026–$002A` | 38–42 | RESHO | FP mult/div work | — | — | — | Also array-size calc. |
| `$002B–$002C` | 43–44 | **TXTTAB** | Ptr: start of BASIC text | — | — | — | Usually $0801; changing relocates program base. |
| `$002D–$002E` | 45–46 | **VARTAB** | Ptr: start of variables | — | — | — | 7‑byte descriptors; type via high bit(s). |
| `$002F–$0030` | 47–48 | **ARYTAB** | Ptr: start of arrays | — | — | — | Array header + dims + data. |
| `$0031–$0032` | 49–50 | **STREND** | Ptr: end of arrays (=start free RAM) | — | — | — | Moves up as vars grow. |
| `$0033–$0034` | 51–52 | **FRETOP** | Ptr: bottom of string text | — | — | — | CLR sets to MEMSIZ; strings grow downward. |
| `$0035–$0036` | 53–54 | FRESPC | Temp string ptr | — | — | — | Recent string. |
| `$0037–$0038` | 55–56 | **MEMSIZ** | Ptr: BASIC top (limit) | — | — | — | User‑lowerable to reserve safe area. |
| `$0039–$003A` | 57–58 | **CURLIN** | Current BASIC line # | — | — | — | $FF in $3A = immediate mode. |
| `$003B–$003C` | 59–60 | OLDLIN | Previous line # | — | — | — | For CONT. |
| `$003D–$003E` | 61–62 | OLDTXT | Ptr: current stmt text | — | — | — | Saved/restored by STOP/CONT. |
| `$003F–$0040` | 63–64 | DATLIN | DATA line # | — | — | — | Error context. |
| `$0041–$0042` | 65–66 | **DATPTR** | Ptr: current DATA item | — | — | — | RESTORE sets it to TXTTAB-1. |
| `$0043–$0044` | 67–68 | INPPTR | Ptr: GET/READ/INPUT source | — | — | — | DATA or $0200 buffer. |
| `$0045–$0046` | 69–70 | VARNAM | Current var name (2 bytes) | — | — | — | High‑bit type tagging. |
| `$0047–$0048` | 71–72 | VARPNT | Ptr: current var value | — | — | — | Points past name bytes. |
| `$0049–$004A` | 73–74 | FORPNT | Temp FOR var ptr | — | — | — | Pushed to stack. |
| `$004B–$004C` | 75–76 | OPPTR | Operator table offset | — | — | — | Also text save. |
| `$004D` | 77 | OPMASK | Compare mask | — | — | — | 1 = `>`, 2 = `=`, 4 = `<` (BASIC ROM `$ADB4`). | <!-- A:MEM-120 -->
| `$004E–$004F` | 78–79 | DEFPNT | Ptr: current FN descriptor | — | — | — | DEF/FN. |
| `$0050–$0052` | 80–82 | DSCPNT | Temp string desc ptr/len | — | — | — | — |
| `$0053` | 83 | FOUR6 | GC format constant | — | — | — | 3 vs 7‑byte desc. |
| `$0054–$0056` | 84–86 | JMPER | `JMP` + addr for FN | — | — | — | Table @ $A052. |
| `$0057–$0060` | 87–96 | — | BASIC numeric work area | — | — | — | — |
| `$0061–$0066` | 97–102 | **FAC1** | FP accumulator #1 | — | — | FAC1 | Exp @ $61; mant $62–$65; sign $66. |
| `$0067–$0068` | 103–104 | SGNFLG/BITS | Series count/overflow | — | — | — | FP helper. |
| `$0069–$006E` | 105–110 | **FAC2** | FP accumulator #2 | — | — | FAC2 | Exp/mant/sign. |
| `$006F–$0070` | 111–112 | ARISGN/FACOV | Sign compare/rounding | — | — | — | — |
| `$0071–$0072` | 113–114 | FBUFPT | Series eval ptr | — | — | — | Multi‑use scratch. |
| `$0073–$008A` | 115–138 | **CHRGET** | Get/peek next BASIC char | — | TXTPTR | A=char; flags | Copied from ROM @ $E3A2 for speed. Entry **CHRGOT**=$0079. |
| `$008B–$008F` | 139–143 | RNDX | RND seed (5‑byte FP) | — | — | — | Init from ROM seed. |
| `$0090` | 144 | STATUS | **KERNAL ST** (I/O status) | — | device | — | Bits vary (EOF=bit6). |
| `$0091` | 145 | STKEY | STOP/row readback | — | keyboard | — | $7F when STOP pressed. |
| `$0092` | 146 | SVXT | Tape timing const | — | — | — | Adjustable. |
| `$0093` | 147 | VERCK | LOAD/VERIFY flag | — | — | — | Mirrors $000A usage. |
| `$0094–$0097` | 148–151 | C3PO/BSOUR/SYNO/XSAV | Serial/tape temporaries | — | — | — | Buffered char, etc. |
| `$0098` | 152 | LDTND | Open files count / table end | — | OPEN/CLOSE | — | Drives LAT/FAT/SAT mgmt. |
| `$0099` | 153 | DFLTN | Default input device | — | — | — | 0=keyboard; set by CHKIN. |
| `$009A` | 154 | DFLTO | Default output (CMD) | — | — | — | 3=screen; set by CHKOUT. |
| `$009B–$00A2` | 155–162 | Tape/serial state + **TIME** | Tape parity/state bytes, jiffy clock | — | IRQ | TIME ticks | TI/TI$ use RDTIM/SETTIM. |
| `$00A3–$00AD` | 163–173 | Temp + **SAL** | Load start (work) | — | — | — | Screen routines reuse. |
| `$00AE–$00AF` | 174–175 | **EAL** | Load end | — | — | — | Also SAVE limit. |
| `$00B0–$00B3` | 176–179 | CMP0/**TAPE1** | Tape timing / **tape buffer start ptr** | — | — | — | TAPE1→$033C. |
| `$00B4–$00B7` | 180–183 | BITTS/NXTBIT/RODATA/FNLEN | RS‑232/tape/fname len | — | — | — | Tape names up to 187 bytes. |
| `$00B8–$00BC` | 184–188 | **LA/SA/FA/FNADR** | LFN/SA/device/fname ptr | — | — | — | Device numbers: 0 keyboard, 1 cassette, 2 RS-232, 3 screen, 4 and up serial bus (printers 4-7 by convention; disk drives usually 8-11; the Ultimate printer emulation accepts bus ID 4 or 5 in the 1541ultimate source; not verified on a C64U). | <!-- A:PRN-108 -->
| `$00BD–$00C2` | 189–194 | ROPRTY/FSBLK/MYCH/**STAL** | RS‑232/tape start | — | — | — | STAL used by LOAD/SAVE. |
| `$00C5` | 197 | LSTX | Last key matrix code | — | — | — | 64 if none. |
| `$00C6` | 198 | NDX | Keyboard buffer count | — | — | — | Set to 0 to flush. |
| `$00C7` | 199 | RVS | Reverse‑video flag | — | — | — | CHR$(18)/CHR$(146) toggle; clears on CR. |
| `$00C8–$00CA` | 200–202 | INDX/LXSP | Input line end / start X,Y | — | — | — | Logical lines. |
| `$00CB` | 203 | SFDX | Current key matrix code | — | keyboard | — | Used with KEYTAB tables. |
| `$00CC` | 204 | **BLNSW** | Cursor switch | — | — | — | 0 = the cursor blinks, other = off. | <!-- A:MEM-129 -->
| `$00CD–$00CE` | 205–206 | BLNCT/GDBLN | Blink countdown / character under the cursor | — | — | — | — | <!-- A:MEM-129 -->
| `$00CF` | 207 | BLNON | Blink phase | — | — | — | 1 = the character under the cursor is shown reversed. | <!-- A:MEM-129 -->
| `$00D0` | 208 | CRSW | CHRIN source | — | — | — | 0 = keyboard; other = the entered screen line is being read. | <!-- A:MEM-011 -->
| `$00D1–$00D2` | 209–210 | PNT | Ptr: current screen line | — | — | — | USER ($F3) follows color RAM. |
| `$00D3` | 211 | **PNTR** | Cursor column | — | — | — | 0–79 in the logical line. Set column and row with PLOT (`$FFF0`). | <!-- A:MEM-130 -->
| `$00D4` | 212 | CITSW | Quote mode | — | — | — | 0 = off; else control characters print as symbols. | <!-- A:MEM-130 -->
| `$00D5` | 213 | LNMX | Last column of the logical line | — | — | — | 39 or 79. | <!-- A:MEM-011 -->
| `$00D6` | 214 | **TBLX** | Cursor row | — | — | — | 0–24. | <!-- A:MEM-130 -->
| `$00D7` | 215 | — | Character being printed | — | — | — | Scratch of the screen editor. | <!-- A:MEM-130 -->
| `$00D8` | 216 | INSRT | Pending inserts (INST) | — | — | — | — | <!-- A:MEM-011 -->
| `$00D9–$00F2` | 217–242 | LDTB1 | **Screen line link table** | — | — | — | 26 bytes: 25 line entries at `$D9-$F1` plus a 26th entry at `$F2` that no screen line uses; the high bit marks the first line of a logical line. |
| `$00F3–$00F6` | 243–246 | **USER/KEYTAB** | Color RAM ptr / keyboard table vector | — | — | — | KEYTAB→tables at $EB81/$EBC2/$EC03/$EC78. |
| `$00F7–$00FA` | 247–250 | **RIBUF/ROBUF** | RS‑232 input/output buffer ptrs | — | — | — | 256‑byte rings at top of RAM. |
| `$00FB–$00FE` | 251–254 | **FREKZP** | **Free zero‑page bytes** | — | — | — | Safe for ML use. |
| `$00FF` | 255 | BASZPT | FP→ASCII temp | — | — | — | — |

### Page 1 — Stack / Tape Log <!-- A:MEM-013 -->

| Address | Decimal | Name | Function | Args | Input | Output | Notes |
|:--|:--|:--|:--|:--|:--|:--|:--|
| `$0100–$01FF` | 256–511 | **STACK** | 6510 **hardware stack** | pushes/pulls | JSR/IRQ | return addr/reg saves | BASIC also uses as work area; keep ≥62 bytes free; FOR frame = 18 bytes. |
| `$0100–$010A` | 256–266 | — | FP→string and scan work | — | — | — | — |
| `$0100–$013D` | 256–317 | **BAD** | Tape input error log | — | tape pass 1 | — | 62 bytes: KERNAL ROM `$FAEF` stores two bytes per error at `$0100,X` with `X` = 0, 2, 4, ... while `X` is at most `$3D`, so the last byte is `$013D`. MAP64 gives `$0100-$013E` and also calls it 62 bytes. | <!-- A:MEM-121 -->

### Page 2 — Input Buffer, File Tables, Keyboard Queue <!-- A:MEM-014 -->

| Address | Decimal | Name | Function | Args | Input | Output | Notes |
|:--|:--|:--|:--|:--|:--|:--|:--|
| `$0200–$0258` | 512–600 | **INBUF** | Keyboard/direct‑mode & GET/INPUT/READ buffer | — | KERNAL CHRIN | — | 89 bytes; last ~8 free on C64. |
| `$0259–$0262` | 601–610 | **LAT** | Table: active **logical file #s** | — | OPEN/CLOSE | — | 10 entries. |
| `$0263–$026C` | 611–620 | **FAT** | Table: device # per LFN | — | — | — | 10 entries. |
| `$026D–$0276` | 621–630 | **SAT** | Table: secondary address per LFN | — | — | — | 10 entries. |
| `$0277–$0280` | 631–640 | **KEYD** | **Keyboard buffer (FIFO)** | — | IRQ keyboard | dequeued chars | Max length set by $0289 (649). Supports “dynamic keyboard”. |
| `$0281–$0284` | 641–644 | **MEMSTR/MEMSIZ** | OS bottom/top of memory pointers | — | RAMTAS | — | Set by RAM test; RS‑232 OPEN lowers the top by 512 for buffers. |
| `$0285` | 645 | TIMOUT | Timeout flag for IEEE cards | — | — | — | — |
| `$0286` | 646 | **COLOR** | Current text colour | — | — | — | 0–15; the colour of the next printed characters. | <!-- A:MEM-130 -->
| `$0287` | 647 | GDCOL | Colour under the cursor | — | — | — | — |
| `$0288–$0289` | 648–649 | HIBASE/XMAX | Screen page base / max KEYD size | — | — | — | Screen base page used with $ECF0 low‑byte table. |
| `$028A` | 650 | **RPTFLG** | Key repeat | — | — | — | 0 = cursor, INST/DEL and space keys, `$80` = all keys, `$40` = none. | <!-- A:MEM-131 -->
| `$028B–$028C` | 651–652 | KOUNT/DELAY | Key repeat speed / delay counters | — | — | — | — |
| `$028D` | 653 | **SHFLAG** | Keys held now | — | — | — | Bit 0 = SHIFT, bit 1 = C=, bit 2 = CTRL. | <!-- A:MEM-131 -->
| `$028E–$0290` | 654–656 | — | Previous SHFLAG / vector to the keyboard decoding (default `$EB48`) | — | — | — | — | <!-- A:MEM-131 -->
| `$0291` | 657 | **MODE** | Character set switch by SHIFT and C= | — | — | — | 0 = allowed, `$80` = locked. | <!-- A:MEM-131 -->
| `$0292` | 658 | AUTODN | Scroll at the last line | — | — | — | 0 = on. |
| `$0293–$02A1` | 659–673 | M51CTR/ENABL | RS‑232, tape and CIA 2 NMI state | — | — | — | — |
| `$02A2–$02A5` | 674–677 | — | Tape and screen editor scratch | — | — | — | — |
| `$02A6` | 678 | — | Video standard | — | — | — | 1 = PAL, 0 = NTSC, set at reset. | <!-- A:MEM-015 -->
| `$02A7–$02FF` | 679–767 | — | Unused | — | — | — | 89 bytes free. |

### Page 3 — KERNAL/BASIC Vectors & **Cassette Buffer** <!-- A:MEM-016 -->

| Address | Decimal | Name | Function | Args | Input | Output | Notes |
|:--|:--|:--|:--|:--|:--|:--|:--|
| `$0300–$030B` | 768–779 | **BASIC RAM vectors** | Pointers to BASIC core routines (editable) | — | — | — | Copied from ROM @ $E447; used for wedges/overrides. |
| `$030C–$030F` | 780–783 | SAREG/SXREG/SYREG/SPREG | A, X, Y, P loaded before and saved after `SYS` | — | — | — | — |
| `$0310–$0312` | 784–786 | USRPOK/USRADD | `JMP` opcode + address called by `USR` | — | — | — | Default address `$B248` (ILLEGAL QUANTITY). |
| `$0314–$0333` | 788–819 | **KERNAL RAM vectors** | IRQ, BRK, NMI and the KERNAL file and I/O routines | — | — | — | One address each: table below. |
| `$0334–$033B` | 820–827 | — | Unused | — | — | — | 8 bytes free. |
| `$033C–$03FB` | 828–1019 | **TBUFFER** | **Cassette buffer** (192 bytes) | — | tape I/O | — | Reusable if **no tape**: ML stash or VIC‑II data (sprites **13** @ $0340–$037F, **14** @ $0380–$03BF). Header/data block formats; id byte at $033C. |
| `$03FC–$03FF` | 1020–1023 | — | Unused | — | — | — | 4 free bytes. |

### KERNAL RAM vectors: address of each hook (IRQ, NMI, CHROUT, STOP, LOAD) <!-- A:MEM-132 -->

The low byte is at the address shown, the high byte follows. The defaults are the same in 901227-02 and -03; `RESTOR` (`$FF8A`) writes them back.

| Address | Name | Used by | Default |
|:--|:--|:--|:--|
| `$0314` | CINV | IRQ | `$EA31` |
| `$0316` | CBINV | BRK | `$FE66` |
| `$0318` | NMINV | NMI (RESTORE key) | `$FE47` |
| `$031A` | IOPEN | OPEN `$FFC0` | `$F34A` |
| `$031C` | ICLOSE | CLOSE `$FFC3` | `$F291` |
| `$031E` | ICHKIN | CHKIN `$FFC6` | `$F20E` |
| `$0320` | ICKOUT | CHKOUT `$FFC9` | `$F250` |
| `$0322` | ICLRCH | CLRCHN `$FFCC` | `$F333` |
| `$0324` | IBASIN | CHRIN `$FFCF` | `$F157` |
| `$0326` | IBSOUT | CHROUT `$FFD2` | `$F1CA` |
| `$0328` | ISTOP | STOP `$FFE1` | `$F6ED` |
| `$032A` | IGETIN | GETIN `$FFE4` | `$F13E` |
| `$032C` | ICLALL | CLALL `$FFE7` | `$F32F` |
| `$032E` | USRCMD | unused | `$FE66` |
| `$0330` | ILOAD | LOAD `$FFD5` | `$F4A5` |
| `$0332` | ISAVE | SAVE `$FFD8` | `$F5ED` |

### Disable RUN/STOP and RUN/STOP+RESTORE <!-- A:KRN-035 -->

Point the STOP vector at a routine that reports "not pressed". BASIC and the KERNAL NMI routine both ask through it.

```asm
        lda #<nostop
        sta $0328
        lda #>nostop
        sta $0329
        rts
nostop: lda #$ff            ; Z = 0: not pressed
        rts
```

RESTORE alone still causes an NMI: see `c64://io/cia/spec`. <!-- A:GDEV-670 -->

### Key repeat, SHIFT and CONTROL, cursor

These work while the KERNAL IRQ runs.

- Make all keys repeat: `lda #$80 / sta $028a` (BASIC `POKE 650,128`). <!-- A:MEM-131 -->
- Detect SHIFT, C= or CONTROL held without another key: `lda $028d`, then `and #1`, `and #2` or `and #4`. <!-- A:MEM-131 -->
- Keep SHIFT and C= from changing the character set: `lda #$80 / sta $0291`. <!-- A:MEM-131 -->
- Turn the cursor on while your program waits for a key with GETIN: `lda #0 / sta $cc`. Turn it off with `lda #1 / sta $cc` while `$CF` is 0; in the other phase a reversed character stays on the screen. <!-- A:MEM-129 -->

---

## Practical Tips (LLM prompts → actions)

- **Reserve safe RAM** above BASIC: lower `MEMSIZ` ($37/$38) then `CLR` to keep ML/sprite/charset. RS‑232 OPEN auto‑lowers top by 512 for 2×256‑byte buffers. <!-- A:MEM-030 -->
- **Dynamic keyboard**: preload KEYD ($0277–$0280), set NDX ($00C6), characters are consumed in order; handy for quoted INPUT. <!-- A:MEM-032 -->
- **ROM banking** via $0001: temporarily map out BASIC/KERNAL/CHAR for patching or ROM reads; remember to **disable IRQs** before switching out KERNAL. <!-- A:MEM-031 -->
- **Cassette buffer reuse**: if device 1 not active, use $033C–$03FB for short ML stubs or graphics data; keep header semantics in mind; **do not** run tape I/O concurrently. <!-- A:MEM-017 -->
