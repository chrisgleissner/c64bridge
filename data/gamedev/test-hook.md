# Test hook, version 1

The test hook lets a test runner drive a game's input frame by frame and read its frame counter. <!-- A:GDEV-579 -->
It is a small include in the portable assembler subset (labels, `.byte`, `.word`; no segments), so the built-in assembler and 64tass both accept it. The include below is the reference implementation; copy it into the game, or include it, and export its labels in the label file. <!-- A:GDEV-580 -->
`c64_project` `init` writes it as `src/testhook.asm` with the toolchains `builtin` and `64tass`. <!-- A:GDEV-580b -->

## Contract

| Label | Size | Meaning |
|---|---|---|
| `th_frame` | 2 bytes, little-endian | Frame counter. The game increments it once per displayed frame, in its frame interrupt (`jsr th_tick`). | <!-- A:GDEV-581 -->
| `th_mode` | 1 byte | 0 = live input, 1 = replay from tape. The host writes it. | <!-- A:GDEV-582 -->
| `th_tape` | 2 bytes | Address of the input tape in RAM. The host writes it; `th_poll` advances it as it reads the tape. | <!-- A:GDEV-583 -->
| `th_halt` | 2 bytes, little-endian | Halt frame. `th_tick` spins (before it increments `th_frame`) while `th_frame` equals `th_halt`; `$FFFF` means never halt, and it is the initial value. The host writes it. | <!-- A:GDEV-584 -->
| `th_joy` | 2 bytes | Joystick state for port 2 and port 1, active low, in the bit layout of `$DC00` and `$DC01` (bit 0 up, 1 down, 2 left, 3 right, 4 fire). Game logic reads these bytes and never reads the CIA directly. | <!-- A:GDEV-585 -->
| `th_poll` | code | Called once per frame before the game logic. In live mode it copies `$DC00` and `$DC01` to `th_joy`. In replay mode it copies the current tape entry. | <!-- A:GDEV-586 -->

The tape is a list of 3-byte runs: frame count (1 to 255), port 2 byte, port 1 byte. <!-- A:GDEV-587 -->
A run with frame count 0 ends the tape. After the end, `th_joy` holds `$FF $FF` (no input) and `th_mode` returns to 0. <!-- A:GDEV-588 -->
To start a replay, the host writes `th_tape` first and then sets `th_mode` to 1. <!-- A:GDEV-589 -->
`th_poll` keeps the frames left of the current run in an internal byte (`th_run`). A replay stopped before the tape ended (the host sets `th_mode` back to 0) leaves a non-zero count there, and the next replay first repeats the old run's input for those frames. Reload the program, or write 0 to `th_run`, before starting another replay. <!-- A:GDEV-590 -->

Not run on hardware: the halt, the acknowledge and the raster-wrap wait below were executed only on the 6502 model of the sidsource tests with a modelled raster counter. No run exists on a U64 or C64U.
While `th_tick` spins, the CPU stands at the start of the frame tick of frame `th_frame`, with no input read and no game logic run since frame `th_frame` - 1. A host reads memory there without pausing the machine and releases it by writing the next halt frame (or `$FFFF`) to `th_halt`. <!-- A:GDEV-591 -->
This is the same point as a frame-clock stop on VICE, so both backends see the state that frames 0 to N-1 produced at frame N. Frame `$FFFF` cannot be halted at. <!-- A:GDEV-592 -->

The VIC keeps running while the CPU spins, and its raster interrupt latches in `$D019` at every frame of the halt. <!-- A:GDEV-593 -->
When released, `th_tick` therefore waits until the raster is back on the line where it halted and acknowledges the raster interrupt (bit 0 of `$D019`) that latched during the halt and the wait, unless that bit was already set when the halt began. <!-- A:GDEV-594 -->
The wait counts raster wraps, not CPU cycles: each pass reads `$D012` and counts a value lower than the previous one as a wrap, which happens twice per frame on PAL and NTSC, and `th_tick` gives up after 6 wraps, about three frames, at any CPU speed (modelled at 1 to 48 MHz in the test, not run on hardware; the 64 MHz setting of the C64 Ultimate gives the same two wraps per frame by the same argument and is not modelled). When the bound ends first, `th_tick` goes on without the acknowledge; the raster interrupt that latched during the halt then fires again as soon as the handler returns, and `th_frame` counts one frame too many. The wait does not end if `$D012` never changes. The include uses no zero page: the two bytes of `th_wait` hold the previous `$D012` and the wraps left. <!-- A:GDEV-702 -->
The game goes on at the same raster position as without the halt and gets no extra frame tick. The halt and the wait count as stopped time for every raster handler: in a game with several chained raster interrupts, the other handlers also skip the frames that pass during the halt and the wait, and the chain goes on with the handler that comes next after `th_tick`. <!-- A:GDEV-595 -->

Limits: the acknowledge happens up to about one raster line after the line where `th_tick` halted (at 1 MHz at most 80 cycles after that line starts, in a cycle model without bad lines, counting the wait for the line number to wrap in the low byte of `$D012` and taken branches that cross a page, so it depends on where the include is placed; a bad line adds up to 43), so a chained handler whose next target line is that line or the line after it can lose that interrupt; keep the next target at least two lines away from the line where `th_tick` runs. <!-- A:GDEV-596 -->
A frame interrupt from a CIA timer is not covered: its timer keeps running during the halt and fires once more after it, so the main loop misses one pass at each halt. Use a raster interrupt for the frame tick of a game that runs exact scenarios on hardware. <!-- A:GDEV-597 -->

A runner detects the hook by the labels `th_frame`, `th_mode`, `th_tape` and `th_halt` in the label file. <!-- A:GDEV-598 -->

## In a cartridge

The hook writes to its first lines, `th_frame` to `th_read`, so they must be in RAM. In ROM they keep their start values: `th_frame` stays 0 and `th_joy` shows no input. <!-- A:GDEV-812 -->
For a program in ROM replace the lines of the include before `th_tick` with these, set `th_ram` to 21 free bytes of RAM, and call `th_init` before the frame interrupt starts: <!-- A:GDEV-812b -->

```asm
th_ram   = $c000          ; 21 bytes of RAM
th_frame = th_ram
th_mode  = th_ram+2
th_tape  = th_ram+3
th_halt  = th_ram+5
th_joy   = th_ram+7
th_run   = th_ram+9
th_line  = th_ram+12
th_wait  = th_ram+15
th_read  = th_ram+17
th_init  ldx #20          ; copies the start values to RAM
th_copy  lda th_rom,x
         sta th_ram,x
         dex
         bpl th_copy
         rts
th_rom   .byte 0,0,0,0,0,$ff,$ff,$ff,$ff,0,0,0,0,0,0,0,0
         .byte $bd,$ff,$ff,$60 ; th_read: lda $ffff,x and rts
```

## Use with c64_test

- On VICE, `c64_test` `run_scenario` stops the machine at the frame clock and sets the joystick lines directly, so the hook stays in live mode. Name a frame clock label inside the frame interrupt, for example the instruction that calls `th_tick`. <!-- A:GDEV-599 --> With `counter: "th_frame"` in `frameClock` it stops only at frames with a step, which is faster for a long run. <!-- A:TOOL-594e -->
- On the C64U/U64, `run_scenario` and `replay` use exact mode when the label file has `th_frame`, `th_mode`, `th_tape` and `th_halt`. <!-- A:GDEV-600 -->
  The runner resets the machine, loads the PRG without starting it, writes the tape to RAM, sets `th_tape`, `th_frame` = 0, `th_halt` = the first assertion frame and `th_mode` = 1, and starts the program. <!-- A:GDEV-601 -->
  The tape goes at `program.tapeAddress` (`$0400` to `$CFFF`) when it is given. <!-- A:GDEV-602 -->
  Otherwise it goes at the first page boundary at or above the end of the PRG, plus one page (`((end + $FF) & $FF00) + $100`, where `end` is the address after the last PRG byte), or, with `program.project`, the same rule applied to the address after the highest end of the project's segments. <!-- A:GDEV-603 -->
  Without `program.project` this default assumes that the program uses no RAM after the end of the PRG: a program whose variables, buffers or music player work area lie there overwrites the tape, so pass `tapeAddress` (for example a free area such as `$C000`). With `program.project` the same holds for RAM after the highest segment end: declare every area the program writes at run time (a second screen, a character set, buffers) as a segment, or pass `tapeAddress`. <!-- A:GDEV-604 -->
  The tape must end below `$D000` and overlap neither the PRG (and, with `program.project`, the address range from the load address to the highest segment end), nor the hook labels (`th_frame`, `th_mode`, `th_tape`, `th_halt`, `th_joy`, `th_run`, `th_line`, `th_wait`), otherwise the run is refused before the machine is touched. <!-- A:GDEV-605 -->
  The N-th call of `th_poll` (counting from 0) delivers the input of frame N. <!-- A:GDEV-606 -->
  Only frames with assertions halt: at each, the runner waits until `th_frame` reads N, waits two more PAL frames (about 40 ms: `th_frame` reads N from the frame tick of frame N-1 on, and the logic of frame N-1 may still run until `th_tick` halts at the next tick), reads memory, then writes the next assertion frame to `th_halt`. Assertions therefore see the state that frames 0 to N-1 produced, as on VICE, and no REST pause is used. <!-- A:GDEV-607 -->
  `th_halt` is set to `$FFFF` when the run ends, also after an error. If `th_frame` is already past a halt frame, the run stops with a `frameClock` failure that names both frames (a `th_tick` that does not honour `th_halt`). <!-- A:GDEV-608 -->
  Without the hook labels the runner uses tolerance mode: REST joystick input, frames counted from the wall clock (PAL), `windowFrames` per assertion; frame 0 starts at the first change of `th_frame` when that label exists, otherwise at the start command, which the result `notes` say. <!-- A:GDEV-609 -->
  `frameHash`, captures and `key` input need VICE; `replay` skips `frameHash` assertions on hardware and reports the number in `notes`. <!-- A:GDEV-610 -->
- Test only the bits you need: the joystick device that the runner attaches leaves bits 5-7 of `$DC00` at 1 on VICE 3.11 and reads them as 0 on VICE 3.10. Use `and #$10` for fire, not a compare of the whole byte. <!-- A:GDEV-611 -->

## Matrix keys from joystick port 1

A game that reads `$DC01` itself does not see `key` input or `c64_input` `key` on VICE, because both fill the keyboard buffer of the KERNAL. `joy1` pulls the same `$DC01` lines low as the keys below, in every selected column at the same time. <!-- A:GDEV-810 -->

| `$DC00` | up (bit 0) | down (bit 1) | left (bit 2) | right (bit 3) | fire (bit 4) |
|---|---|---|---|---|---|
| `$FE` | DEL | RETURN | CRSR right | F7 | F1 |
| `$FD` | 3 | W | A | 4 | Z |
| `$FB` | 5 | R | D | 6 | C |
| `$F7` | 7 | Y | G | 8 | B |
| `$EF` | 9 | I | J | 0 | M |
| `$DF` | + | P | L | - | . |
| `$BF` | pound | * | ; | HOME | SHIFT |
| `$7F` | 1 | arrow left | CTRL | 2 | SPACE |

So `joy1: ["fire"]` is SPACE for a game that selects column `$7F` and tests bit 4. A game that scans several columns sees one key in each of them. The keys of bits 5 to 7 cannot be pressed with `joy1`: on VICE 3.11 these bits stay 1. On VICE 3.10 they read 0 once `joy1` has been used in a run, also after the release. <!-- A:GDEV-809 -->

## Frame loop

The example keeps the KERNAL on and ends the interrupt with `jmp $ea81`, which restores the registers and returns but does not read `$DC0D`. <!-- A:GDEV-012 -->
Its set-up therefore turns the CIA 1 interrupts off: the KERNAL enables the CIA 1 timer A interrupt at reset, `$0314` is entered for every interrupt source, and a CIA 1 flag that is not acknowledged requests the interrupt again at once, so `th_tick` would run many times per frame. <!-- A:GDEV-701 -->

```
setup      sei
           lda #$7f         ; CIA 1 interrupt sources off
           sta $dc0d
           lda $dc0d        ; clear a pending CIA 1 flag
           lda #<irq        ; KERNAL IRQ vector
           sta $0314
           lda #>irq
           sta $0315
           lda #$1b         ; raster line bit 8 = 0
           sta $d011
           lda #250
           sta $d012
           lda #$01         ; raster interrupt on
           sta $d01a
           cli

irq        lda #$01
           sta $d019        ; acknowledge the raster interrupt
frame_tick jsr th_tick      ; frame clock label for run_scenario
           lda #1
           sta frame_flag
           jmp $ea81        ; KERNAL: restore Y, X, A and return

main       lda frame_flag
           beq main
           lda #0
           sta frame_flag
           jsr th_poll      ; input for this frame
           lda th_joy       ; port 2
           and #$10         ; fire held?
           ...
```

## Include (testhook.asm)

```asm
; c64bridge test hook, version 1 (c64://gamedev/test-hook). Portable subset.
; Call th_tick once per frame (frame interrupt), th_poll once per frame before the logic, read th_joy.
; Tape: 3-byte runs (frames 1-255, port 2 byte, port 1 byte); 0 ends it. th_halt: see th_tick.
th_frame .word 0          ; frames displayed, little-endian
th_mode  .byte 0          ; 0 = live input, 1 = replay from tape (host writes)
th_tape  .word 0          ; address of the next tape run (host writes)
th_halt  .word $ffff      ; th_tick spins while th_frame == th_halt; $ffff = never (host writes)
th_joy   .byte $ff,$ff    ; port 2, port 1; active low as $DC00, $DC01
th_run   .byte 0,0,0      ; current run: frames left, port 2, port 1
th_line  .byte 0,0,0      ; at the halt: raster line (low byte, $D011) and $D019
th_wait  .byte 0,0        ; raster wait after the halt: previous $D012, raster wraps left
th_read  .byte $bd,$ff,$ff,$60 ; lda tape,x and rts; th_play writes the tape address
th_tick  lda th_frame     ; halt here while th_frame == th_halt, so the host sees frame th_frame
         cmp th_halt
         bne th_go
         lda th_frame+1
         cmp th_halt+1
         bne th_go
         and th_frame     ; both bytes $ff: never halt
         cmp #$ff
         beq th_go
         lda $d019        ; note the VIC interrupt latches and where the frame stops
         sta th_line+2
th_note  lda $d012
         sta th_line
         lda $d011
         sta th_line+1
         lda $d012        ; the same line again: both reads were in one line
         cmp th_line
         bne th_note
th_spin  lda th_frame     ; spin until the host writes another th_halt
         cmp th_halt
         bne th_rel
         lda th_frame+1
         cmp th_halt+1
         beq th_spin
th_rel   lda $d012        ; released: wait for the raster line of the halt, at most six raster wraps
         sta th_wait      ; th_wait: previous $D012; th_wait+1: wraps left (two per frame at any CPU speed)
         lda #6
         sta th_wait+1
th_sync  lda $d012
         cmp th_wait
         sta th_wait
         bcs th_look      ; not lower than before: no wrap
         dec th_wait+1
         beq th_go        ; about three frames gone, line not seen: go on without the acknowledge
th_look  cmp th_line      ; the line of the halt (bit 8 in $D011 bit 7)
         bne th_sync
         lda $d011
         eor th_line+1
         bmi th_sync
         lda $d012        ; the same line again: both reads were in one line
         cmp th_line
         bne th_sync
         lda #$01         ; acknowledge the raster interrupt that latched while halted,
         bit th_line+2    ; unless it was pending before the halt
         bne th_go
         sta $d019
th_go    inc th_frame
         bne th_tickx
         inc th_frame+1
th_tickx rts
th_poll  lda th_mode
         bne th_play
         lda $dc00
         sta th_joy
         lda $dc01
         sta th_joy+1
         rts
th_play  lda th_run
         bne th_hold
         lda th_tape      ; put the tape address into th_read
         sta th_read+1
         lda th_tape+1
         sta th_read+2
         ldx #0
th_next  jsr th_read
         sta th_run,x
         inx
         cpx #3
         bne th_next
         lda th_run
         beq th_end
         lda th_run+1
         sta th_joy
         lda th_run+2
         sta th_joy+1
         clc              ; th_tape += 3
         lda th_tape
         adc #3
         sta th_tape
         bcc th_hold
         inc th_tape+1
th_hold  dec th_run
         rts
th_end   lda #$ff         ; tape end: no input, back to live mode
         sta th_joy
         sta th_joy+1
         dec th_mode
         rts
```

The include starts with data, so place it where execution never falls through, for example after the main loop's `jmp`, as Starfall does; at the start of a segment the data would run as code.
