; REU size probe for the machine profile test (roadmap T4). BASIC stub, then code at $080D.
; Result: result_banks (16-bit, 64 KB banks of the REU, 0 when no REU answers) at $C100, done flag at $C102.
; Method: stash $AA at REU address 0; for n = 2, 4 ... 128 stash $55 at bank n and fetch address 0.
; The REU wraps at its size, so the first n whose bank aliases address 0 returns $55 and is the size in banks.
; No wrap up to bank 128 means 256 banks (16 MB). Subset of syntax that the built-in assembler and 64tass accept.
* = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00   ; 10 SYS 2061
start    sei
         lda #0
         sta $c100
         sta $c101
         sta $c102
         lda #$aa
         sta buf
         lda #0
         sta bank
         jsr stash
         lda #0
         sta buf
         jsr fetch
         lda buf
         cmp #$aa
         bne done         ; no REU answers: result 0
         lda #2
         sta n
loop     lda #$55
         sta buf
         lda n
         sta bank
         jsr stash
         lda #0
         sta bank
         lda #0
         sta buf
         jsr fetch
         lda buf
         cmp #$55
         beq found
         lda n
         cmp #128
         beq max
         asl n
         jmp loop
found    lda n
         sta $c100
         jmp done
max      lda #0
         sta $c100
         lda #1
         sta $c101
done     lda #1
         sta $c102
halt     jmp halt
stash    lda #$90
         jmp dma
fetch    lda #$91
dma      pha
         lda #<buf
         sta $df02
         lda #>buf
         sta $df03
         lda #0
         sta $df04
         sta $df05
         lda bank
         sta $df06
         lda #1
         sta $df07
         lda #0
         sta $df08
         sta $df0a
         pla
         sta $df01
         rts
buf      .byte 0
bank     .byte 0
n        .byte 0
