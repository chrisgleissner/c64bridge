# C64 KERNAL API — Callable Routines (ROM $E000–$FFFF)

Addresses are those of KERNAL 901227-03 (stock C64); differences of 901227-02 are noted in the rows where they occur. Other KERNAL images (901227-01, JiffyDOS, replacement images that Ultimate devices can load) may differ.

> Purpose: Minimal, deduplicated interface spec for **callable** KERNAL API routines.  
> Format: Markdown table (one row per routine). Addresses shown in **hex** and **decimal** for BASIC friendliness.  
> Conventions: A=Accumulator, X,Y=Index registers, C=Carry; “—” means not applicable. **Bold** Name = callable/public API.

## Use of Low Memory ($0000–$03FF)

The KERNAL relies on the [low memory region](../memory/low-memory-map.md) for all I/O and interrupt control. It shares this space with BASIC.

| Range | Purpose | Key Variables / Vectors |
|:------|:---------|:------------------------|
| `$0000–$0001` | 6510 I/O registers controlling memory banking and cassette motor | D6510, R6510 |
| `$0090` | I/O **status byte** updated by KERNAL routines | STATUS |
| `$00A0–$00A2` | Jiffy clock (**TIME**) for RDTIM/SETTIM | TI, TI$ |
| `$00B7–$00BC` | File name length, logical file, secondary address, device number, file name pointer | FNLEN, LA, SA, FA, FNADR |
| `$00C6` | Keyboard buffer count | NDX |
| `$00F3–$00F6` | Vectors to color RAM and keyboard decode tables | USER, KEYTAB |
| `$0314–$0333` | **Interrupt and I/O vectors** (modifiable by user) | CINV, CBINV, IRQ, BRK, NMI, etc. |
| `$033C–$03FB` | **Cassette buffer** (192 bytes, reusable for ML code if no tape is used) | TBUFFER |
| `$03FC–$03FF` | Unused bytes (safe for temporary data) | — |

IOINIT sets `$0000` to `$2F` and `$0001` to `$E7`, and the tape routines change bits of `$0001` for the cassette motor and write line. The KERNAL writes device status to `$0090` and maintains IRQ/NMI linkage through `$0314–$0319`. Avoid overwriting these unless intercepting system vectors.

## Callable Routines

Each row is one entry of the jump table at `$FF81-$FFF3`; the row IDs mark the entry (name, address) and the register contract.

| Address | Decimal | Name | Function | Args | Input | Output | Notes |
|:--------|:--------|:-----|:---------|:-----|:------|:-------|:------|
| `$FF81` | 65409 | **CINT** | Init screen editor; clear/home; cursor state | — | Call after IOINIT/RAMTAS/RESTOR | — | Sets screen/keyboard defaults | <!-- A:KRN-002 A:KRN-010 -->
| `$FF84` | 65412 | **IOINIT** | Init CIAs; SID volume off; set IRQ @ 60 Hz | — | Power‑up or RESTORE flow | — | Sets CIA1 Timer A, bus lines | <!-- A:KRN-002 A:KRN-010 -->
| `$FF87` | 65415 | **RAMTAS** | RAM test; set MEMBOT/MEMTOP; zp/pages clear | — | Power‑up | MEMBOT=`$0281/2`, MEMTOP=`$0283/4` | Sets screen base via `$0288` | <!-- A:KRN-002 A:KRN-010 -->
| `$FF8A` | 65418 | **RESTOR** | Restore default RAM vectors | — | — | Vectors at `$0314–$0333` reset | Uses ROM table at `$FD30` | <!-- A:KRN-002 A:KRN-010 -->
| `$FF8D` | 65421 | **VECTOR** | Read/Write RAM vector table | C=1 read; C=0 write; X/Y=table addr | SEI recommended | Vectors copied to/from (X,Y) | Affects IRQ/NMI; use SEI/CLI | <!-- A:KRN-002 A:KRN-010 -->
| `$FF90` | 65424 | **SETMSG** | Enable/disable control & error messages | A: bit7=control messages, bit6=KERNAL error messages | — | — | Stores A in `$9D`; returns A=`$90`. Does not suppress the cassette prompts PRESS PLAY and PRESS RECORD | <!-- A:KRN-002 A:KRN-011 -->
| `$FF93` | 65427 | **SECOND** | Send secondary addr after LISTEN (serial) | A=sec addr | Device is LISTENing | — | For serial LISTEN path | <!-- A:KRN-002 A:KRN-012 -->
| `$FF96` | 65430 | **TKSA** | Send secondary addr after TALK (serial) | A=sec addr | Device is TALKing | — | For serial TALK path | <!-- A:KRN-002 A:KRN-012 -->
| `$FF99` | 65433 | **MEMTOP** | Get/Set top of BASIC RAM pointer | C=1 get; C=0 set; (get→X/Y; set: X/Y=in) | — | On get: X=lo,Y=hi | Pointer at `$0283/4` | <!-- A:KRN-002 A:KRN-010 -->
| `$FF9C` | 65436 | **MEMBOT** | Get/Set bottom of BASIC RAM pointer | C=1 get; C=0 set; (get→X/Y; set: X/Y=in) | — | On get: X=lo,Y=hi | Pointer at `$0281/2` | <!-- A:KRN-002 A:KRN-010 -->
| `$FF9F` | 65439 | **SCNKEY** | Scan keyboard; buffer PETSCII | — | IRQ normally handles; call if IRQ off | — | Keycode→`$CB`; buffer at `$0277` | <!-- A:KRN-002 A:KRN-016 -->
| `$FFA2` | 65442 | **SETTMO** | Timeout flag | A | — | — | Stores A in `$0285`. This KERNAL never reads `$0285`, so the call has no effect on the serial bus | <!-- A:KRN-002 A:KRN-011 -->
| `$FFA5` | 65445 | **ACPTR** | Read byte from current TALKer (serial) | — | Device TALK/TKSA set | A=byte | Use READST for status | <!-- A:KRN-002 A:KRN-012 -->
| `$FFA8` | 65448 | **CIOUT** | Send byte to current LISTENer (serial) | A=byte | Device LISTEN/SECOND set | — | Buffers until next/UNLSN | <!-- A:KRN-002 A:KRN-012 -->
| `$FFAB` | 65451 | **UNTLK** | Send UNTALK on serial bus | — | — | — | Ends TALK state | <!-- A:KRN-002 A:KRN-012 -->
| `$FFAE` | 65454 | **UNLSN** | Send UNLISTEN on serial bus | — | — | — | Ends LISTEN state | <!-- A:KRN-002 A:KRN-012 -->
| `$FFB1` | 65457 | **LISTEN** | Send LISTEN+dev | A=device# | — | — | — | <!-- A:KRN-002 A:KRN-012 -->
| `$FFB4` | 65460 | **TALK** | Send TALK+dev | A=device# | — | — | — | <!-- A:KRN-002 A:KRN-012 -->
| `$FFB7` | 65463 | **READST** | Read I/O status | — | — | A=status | Returns `$90` without clearing it. For device 2 (RS-232) returns `$0297` and clears it | <!-- A:KRN-002 A:KRN-011 -->
| `$FFBA` | 65466 | **SETLFS** | Set logical file#, device#, secondary | A=file#, X=device#, Y=secondary or `$FF` | — | — | Required before OPEN/LOAD/SAVE | <!-- A:KRN-002 A:KRN-011 -->
| `$FFBD` | 65469 | **SETNAM** | Set filename pointer & length | A=len, X=lo, Y=hi | — | — | Points to PETSCII name | <!-- A:KRN-002 A:KRN-011 -->
| `$FFC0` | 65472 | **OPEN** | Open channel to device | — | After SETLFS/SETNAM | C=1, A=error code on a KERNAL error (5 = no such device); C=0 also when the drive refuses the file: read its error channel (`c64://drive/spec`) | Entry uses vector `$031A` | <!-- A:KRN-002 A:KRN-013 A:KRN-032 -->
| `$FFC3` | 65475 | **CLOSE** | Close logical file | A=file# | File was OPENed | — | Frees resources; sends UNLSN | <!-- A:KRN-002 A:KRN-013 -->
| `$FFC6` | 65478 | **CHKIN** | Select input channel (logical file) | X=file# | After OPEN | — | For CHRIN/GETIN | <!-- A:KRN-002 A:KRN-013 -->
| `$FFC9` | 65481 | **CHKOUT** | Select output channel (logical file) | X=file# | After OPEN | — | For CHROUT | <!-- A:KRN-002 A:KRN-013 -->
| `$FFCC` | 65484 | **CLRCHN** | Restore default I/O devices | — | — | — | Keyboard/screen; sends UNTALK/UNLSN if needed | <!-- A:KRN-002 A:KRN-013 -->
| `$FFCF` | 65487 | **CHRIN** | Read byte from current input device | — | After CHKIN (or default keyboard) | A=byte | Keyboard path echoes & line-buffers | <!-- A:KRN-002 A:KRN-013 -->
| `$FFD2` | 65490 | **CHROUT** | Write byte to current output device | A=byte | After CHKOUT (or default screen) | — | Screen path handles control codes | <!-- A:KRN-002 A:KRN-013 -->
| `$FFD5` | 65493 | **LOAD** | Load/Verify to RAM | A=0 load, A=1 verify; X/Y=start (used only when the secondary address is 0) | SETLFS/SETNAM done | X/Y=address after the last byte loaded; C=1, A=error code on error (4 = file not found, 5 = no such device) | Any secondary address other than 0 loads to the file header address | <!-- A:KRN-002 A:KRN-014 A:KRN-033 -->
| `$FFD8` | 65496 | **SAVE** | Save RAM to device | A=zero-page address of the 2-byte start pointer; X/Y=address after the last byte to save | SETLFS/SETNAM done; start address stored at the zero-page pointer | C=1, A=error code on a KERNAL error (5 = no such device); C=0 also when the drive refuses the file: `READST` is then not 0, and the error channel has the reason | Writes to cassette or to the device file; does not replace an existing disk file (`c64://drive/spec`) | <!-- A:KRN-002 A:KRN-014 A:KRN-032 -->
| `$FFDB` | 65499 | **SETTIM** | Set software clock | A=lo, X=mid, Y=hi | — | Clock `$00A0–$00A2` set | SEI ... CLI: interrupts are enabled on return | <!-- A:KRN-002 A:KRN-015 -->
| `$FFDE` | 65502 | **RDTIM** | Read software clock | — | — | A=lo, X=mid, Y=hi | From `$00A0–$00A2`; SEI ... CLI: interrupts are enabled on return | <!-- A:KRN-002 A:KRN-015 -->
| `$FFE1` | 65505 | **STOP** | Test STOP key | — | UDTIM updates key state | Z=1 if STOP pressed | Also clears I/O channels on stop | <!-- A:KRN-002 A:KRN-015 -->
| `$FFE4` | 65508 | **GETIN** | Get next char from the current input device | — | Device selected; keyboard uses buffer | A=byte | Keyboard: next key from the queue, A=0 if none. Via vector `$032A` | <!-- A:KRN-002 A:KRN-013 -->
| `$FFE7` | 65511 | **CLALL** | Close all files | — | — | — | Resets open-file index; restores I/O | <!-- A:KRN-002 A:KRN-013 -->
| `$FFEA` | 65514 | **UDTIM** | Jiffy clock tick; STOP key scan | — | Called once per IRQ (about 60 per second) | `$00A0–$00A2`++ | Part of the standard IRQ at `$EA31` | <!-- A:KRN-002 A:KRN-015 -->
| `$FFED` | 65517 | **SCREEN** | Return screen size | — | — | X=cols(40), Y=rows(25) | For cross‑platform compatibility | <!-- A:KRN-002 A:KRN-016 -->
| `$FFF0` | 65520 | **PLOT** | Read/Set cursor | C=1 read; C=0 set from X=row, Y=column | — | On read: X=row, Y=column | Uses PNTR `$00D3`/TBLX `$00D6` | <!-- A:KRN-002 A:KRN-016 -->
| `$FFF3` | 65523 | **IOBASE** | Return I/O base address | — | — | X=lo, Y=hi | Present value `$DC00` (CIA1) | <!-- A:KRN-002 A:KRN-016 -->
