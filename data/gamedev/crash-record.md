# Crash record, version 1

Contract for a game that wants `c64_debug` op `diagnose` to explain a crash on hardware (Ultimate 64, C64 Ultimate, U2 family). The hardware REST API cannot read the CPU registers, so the game records its own crash in a 16-byte block. `diagnose` pauses the machine, reads memory, decodes the block and resumes the machine. On VICE, `diagnose` reads the registers directly and does not need the block.

## Block

The game exports the label `crash_record`. The block must be in RAM below `$D000` or above `$DFFF` that a reset does not clear (for example `$CFF0`; the KERNAL clears `$0002-$0101` and `$0200-$03FF`).

| Offset | Content |
|---|---|
| 0, 1 | Magic `$C6 $52`. Written last, so that a half-written block is not decoded. |
| 2 | Reason: 0 none, 1 BRK, 2 NMI, 3 watchdog |
| 3, 4, 5 | A, X, Y at the interrupt |
| 6 | SP before the interrupt |
| 7 | P (processor status) |
| 8, 9 | PC, low and high byte. BRK: the address of the BRK opcode. NMI and watchdog: the interrupted address. |
| 10 | `$01` |
| 11, 12 | `th_frame`, low and high byte (frame counter) |
| 13-15 | Reserved, 0 |

## Handlers

- BRK: the KERNAL IRQ routine pushes A, X and Y and jumps through `$0316`. The stack from the top is Y, X, A, P, PC low, PC high. The pushed PC is the BRK address plus 2.
- NMI: the KERNAL jumps through `$0318` with A, X and Y live. The stack from the top is P, PC low, PC high.
- Watchdog: the frame interrupt compares the label `cr_heartbeat` with its value at the previous frame. The main loop increments it. After 100 frames without a change the interrupt stores the interrupted PC with reason 3.
- After recording, each handler halts (`sei`, then a jump to itself), so the block and the machine state stay as they were.

The block is not cleared at start, so that it survives a reset and is read after one. Write 16 zero bytes to `crash_record` before a new run, or an old record is reported.

## Use

1. Assemble the program and run it, for example with `c64_program` op `upload_run_asm`. This loads the labels, so `crash_record` is known. Otherwise pass `crashRecord` with its address.
2. After a crash, execute `c64_debug` with `op: "diagnose"`. Optional: `codeRange`, `stackDepth`, `crashRecord`.
3. Verdicts: `recorded_crash` (the block holds a crash; `crashRecord.reason` says which), `no_record` (magic missing or reason 0; the notes say which), `jam`, `pc_outside_code` or `stack_low` (the recorded PC and SP give these).

The report lists registers from the block, the symbolised PC, the stack as return addresses, `$01` from the block and the vectors. Hardware has no instruction history. The I/O area `$D000-$DFFF` is not read, because a read of a CIA or VIC register can acknowledge an interrupt.

## Fixture

The listing below implements the contract. It assembles with the built-in assembler and 64tass to the same bytes. `demo_mode` selects the demonstration: write 1 to execute a BRK, or 3 to stop incrementing `cr_heartbeat`.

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
