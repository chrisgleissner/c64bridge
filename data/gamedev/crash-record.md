# Crash record, version 1

Contract for a game that wants `c64_debug` op `diagnose` to explain a crash on hardware (Ultimate 64, C64 Ultimate, U2 family). The Ultimate REST API has no call that reads the CPU registers, so the game records its own crash in a 16-byte block. <!-- A:GDEV-551 -->
On the c64u and u2 backends `diagnose` pauses the machine, reads the memory outside `$D000-$DFFF`, decodes the block and resumes the machine. <!-- A:GDEV-552 -->
On VICE, `diagnose` reads the registers directly and does not need the block. <!-- A:GDEV-553 -->

## Block

The game exports the label `crash_record`. The block must be in RAM below `$D000` or above `$DFFF`, and all 16 bytes on one side of that range; `diagnose` rejects an address that touches `$D000-$DFFF` or that leaves fewer than 16 bytes below `$10000`, but it does not check the bank. It reads the block over REST `machine:readmem`, a DMA read of the current bank configuration, which returns ROM where ROM is banked in (`c64://ultimate/hardware`). Place the block in `$0002-$9FFF` or `$C000-$CFFF`. `$A000-$BFFF` works only with BASIC banked out, and `$E000-$FFFF` only with the KERNAL banked out; the fixture keeps the KERNAL in, so a block there is read as ROM, the magic is missing and `diagnose` returns `no_record`. <!-- A:GDEV-554 -->
Place it where a reset does not clear it, for example `$CFF0` (not inside a character set or screen of the game: template A of `c64://gamedev/architecture` keeps its charset at `$C800-$CFFF`, so reserve a block such as `$9FF0` at the end of its level data window): the KERNAL RAM test at reset clears `$0002-$0101` and `$0200-$03FF` and restores the bytes it tests above them. <!-- A:GDEV-555 -->
The reset (`$FCE2`) then calls CINT (`$FF5B`), which clears the screen through `$E518` and `$E544`: the 1,000 bytes of the default screen `$0400-$07E7` become spaces (`$20`) and colour RAM is filled. So a block in `$0400-$07E7` (the screen of template B in `c64://gamedev/architecture`) is lost at reset, as are blocks in `$0002-$0101` and `$0200-$03FF`. <!-- A:GDEV-709 -->
Whether `machine:reset` clears RAM on an Ultimate is not verified. The Ultimate 64 firmware overwrites all 64 KB when it starts and for the menu item Clear Memory, and the code path of a C64 reset does not call that function (source). <!-- A:GDEV-556 -->

| Offset | Content |
|---|---|
| 0, 1 | Magic `$C6 $52`. Written last, so that a half-written block is not decoded. | <!-- A:GDEV-557 -->
| 2 | Reason: 0 none, 1 BRK, 2 NMI, 3 watchdog | <!-- A:GDEV-558 -->
| 3, 4, 5 | A, X, Y at the interrupt | <!-- A:GDEV-559 -->
| 6 | SP before the interrupt | <!-- A:GDEV-560 -->
| 7 | P (processor status) | <!-- A:GDEV-561 -->
| 8, 9 | PC, low and high byte. BRK: the address of the BRK opcode. NMI and watchdog: the interrupted address. | <!-- A:GDEV-562 -->
| 10 | `$01` | <!-- A:GDEV-563 -->
| 11, 12 | `th_frame`, low and high byte (whatever frame counter the game keeps; the fixture counts its timer interrupts) | <!-- A:GDEV-564 -->
| 13-15 | Reserved, 0 | <!-- A:GDEV-565 -->

## Handlers

- Prerequisite: the three handlers below and the fixture assume the KERNAL ROM is banked in (`$01` = `$36` or `$37`): BRK and the frame interrupt enter through `$0314`/`$0316` and NMI through `$0318`. With HIRAM = 0 (`$01` = `$35` or `$34`, as in template A of `c64://gamedev/architecture`) the CPU enters BRK and IRQ through the RAM vector `$FFFE` and NMI through `$FFFA`, and those three vectors are never read, so the fixture would record nothing and `diagnose` returns `no_record`. A KERNAL-off game installs its own `$FFFE` and `$FFFA` handlers. The fixture does not cover them. On those vectors the stack holds only P, PC low, PC high (A, X and Y are live, nothing is pushed for them), a BRK is told from an IRQ by bit 4 of the pushed P, and the pushed PC of a BRK is its address plus 2. The block layout stays the same. <!-- A:GDEV-707 -->
- BRK: the KERNAL IRQ routine pushes A, X and Y and jumps through `$0316` when the break flag is set in the pushed P (KERNAL-03 and KERNAL-02 at `$FF48`). The stack from the top is Y, X, A, P, PC low, PC high. The pushed PC is the BRK address plus 2. <!-- A:GDEV-566 -->
- NMI: the KERNAL jumps through `$0318` with A, X and Y live. The stack from the top is P, PC low, PC high. <!-- A:GDEV-567 -->
- Watchdog: the timer interrupt (the KERNAL CIA 1 interrupt; it counts ticks, not displayed frames) compares the label `cr_heartbeat` with its value at the previous frame. The main loop increments it. After 100 timer interrupts without a change the interrupt stores the interrupted PC with reason 3. <!-- A:GDEV-568 -->
- After recording, each handler halts (`sei`, then a jump to itself), so the block and the machine state stay as they were. `sei` does not mask an NMI: an NMI that arrives afterwards (for example the RESTORE key) runs the NMI handler again and overwrites the record with reason 2. <!-- A:GDEV-569 -->

The block is not cleared at start, so that it can be read after a reset. Write 16 zero bytes to `crash_record` before a new run, or an old record is reported. <!-- A:GDEV-570 -->

## Use

1. Assemble the program and run it, for example with `c64_program` op `upload_run_asm`. This loads the labels, so `crash_record` is known. Otherwise pass `crashRecord` with its address (a label or an address). <!-- A:GDEV-571 -->
2. After a crash, execute `c64_debug` with `op: "diagnose"`. Optional: `codeRange` (`start`, `end`), `stackDepth` (2 to 64, default 16), `crashRecord`. <!-- A:GDEV-572 -->
3. Verdicts on hardware: `recorded_crash` (the block holds a crash; `crashRecord.reason` says which), `no_record` (magic missing or reason 0; the notes say which; also returned when no `crashRecord` address is known), `jam`, `pc_outside_code` or `stack_low` (the recorded PC and SP give these). <!-- A:GDEV-573 -->
`stuck_pc` and `running` are VICE verdicts. <!-- A:GDEV-574 -->

The report lists registers from the block, the symbolised PC, the stack as return addresses, `$01` from the block and the vectors. Hardware has no instruction history. <!-- A:GDEV-575 -->
The I/O area `$D000-$DFFF` is not read, because a read of a CIA or VIC register can acknowledge an interrupt. <!-- A:GDEV-576 -->

## Fixture

The listing below implements the contract. It assembles with the built-in assembler and 64tass to the same bytes. `demo_mode` selects the demonstration: write 1 to execute a BRK, or 3 to stop incrementing `cr_heartbeat`. <!-- A:GDEV-577 -->
The listing uses the labels `crash_record` = `$CFF0`, `th_frame` = `$CFE0`, `cr_heartbeat` = `$CFE2` and `demo_mode` = `$CFE5`, and starts at `$C000`. <!-- A:GDEV-578 -->

```
; Crash record fixture, version 1 (roadmap section 3.1, c64://gamedev/crash-record).
; Fills the 16-byte block crash_record from a BRK, an NMI or a stalled main loop (watchdog), then halts.
; Subset of syntax that the built-in assembler and 64tass both accept.
;
; crash_record layout: $C6 $52, reason (1 BRK, 2 NMI, 3 watchdog), A, X, Y, SP, P, PC lo, PC hi,
; $01, th_frame lo, th_frame hi, three reserved bytes.
; BRK: PC is the address of the BRK opcode. NMI and watchdog: PC is the interrupted address.
; SP is the stack pointer before the interrupt.
; The block is not cleared at start, so that it survives a reset. Clear it before a new run.
;
; demo_mode (set by the host after the start): 0 run, 1 execute BRK, 3 stop incrementing cr_heartbeat.

* = $C000

crash_record = $CFF0
th_frame     = $CFE0
cr_heartbeat = $CFE2
cr_last      = $CFE3
cr_stall     = $CFE4
demo_mode    = $CFE5

start:
        sei
        lda #0
        sta th_frame
        sta th_frame+1
        sta cr_heartbeat
        sta cr_last
        sta cr_stall
        sta demo_mode
        lda #<frame_irq
        sta $0314
        lda #>frame_irq
        sta $0315
        lda #<brk_handler
        sta $0316
        lda #>brk_handler
        sta $0317
        lda #<nmi_handler
        sta $0318
        lda #>nmi_handler
        sta $0319
        cli
main:
        lda demo_mode
        cmp #3
        beq main
        inc cr_heartbeat
        cmp #1
        bne main
crash_brk:
        brk
        nop
        jmp main

; Entered through the KERNAL BRK path: stack from the top is Y, X, A, P, PC lo, PC hi.
brk_handler:
        tsx
        lda $0103,x
        sta crash_record+3
        lda $0102,x
        sta crash_record+4
        lda $0101,x
        sta crash_record+5
        lda $0104,x
        sta crash_record+7
        sec
        lda $0105,x
        sbc #2
        sta crash_record+8
        lda $0106,x
        sbc #0
        sta crash_record+9
        txa
        clc
        adc #6
        sta crash_record+6
        lda #1
        jmp finish

; Entered through the KERNAL NMI path: A, X, Y are live, stack from the top is P, PC lo, PC hi.
nmi_handler:
        sta crash_record+3
        stx crash_record+4
        sty crash_record+5
        tsx
        lda $0101,x
        sta crash_record+7
        lda $0102,x
        sta crash_record+8
        lda $0103,x
        sta crash_record+9
        txa
        clc
        adc #3
        sta crash_record+6
        lda #2
        jmp finish

; Frame interrupt (CIA 1 timer). Stack from the top is Y, X, A, P, PC lo, PC hi.
frame_irq:
        inc th_frame
        bne frame_ok
        inc th_frame+1
frame_ok:
        lda cr_heartbeat
        cmp cr_last
        sta cr_last
        bne alive
        inc cr_stall
        lda cr_stall
        cmp #100
        bcc done
        tsx
        lda $0103,x
        sta crash_record+3
        lda $0102,x
        sta crash_record+4
        lda $0101,x
        sta crash_record+5
        lda $0104,x
        sta crash_record+7
        lda $0105,x
        sta crash_record+8
        lda $0106,x
        sta crash_record+9
        txa
        clc
        adc #6
        sta crash_record+6
        lda #3
        jmp finish
alive:  lda #0
        sta cr_stall
done:   jmp $ea31

; A = reason. Writes the common fields and halts.
finish:
        sei
        sta crash_record+2
        lda $01
        sta crash_record+10
        lda th_frame
        sta crash_record+11
        lda th_frame+1
        sta crash_record+12
        lda #0
        sta crash_record+13
        sta crash_record+14
        sta crash_record+15
        lda #$c6
        sta crash_record
        lda #$52
        sta crash_record+1
halt:   jmp halt
```
