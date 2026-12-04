; sprite_mover.asm
; Moves sprite 0 right by one pixel per video frame (X 24 to 239, then back to 24), forever. One PRG: BASIC stub at $0801 (10 SYS 2061), code at $080D.
; Sprite 0 uses block 13 ($0340-$037F in the cassette buffer, VIC bank 0), filled with a solid 24x21 block.
        *= $0801
        .byte $0B, $08, $0A, $00, $9E, $32, $30, $36, $31, $00, $00, $00   ; 10 SYS 2061

        *= $080D
        LDX #$3F
        LDA #$FF
FILL    STA $0340,X        ; 64 bytes of sprite data (block 13)
        DEX
        BPL FILL
        LDA #$0D
        STA $07F8          ; sprite 0 pointer: block 13 = $0340
        LDA #$01
        STA $D027          ; sprite 0 colour: white
        STA $D015          ; enable sprite 0
        LDA #$80
        STA $D001          ; sprite 0 Y
        LDA #$18
        STA $D000          ; sprite 0 X
LOOP    LDA $D012          ; wait for raster line $F8 ...
        CMP #$F8
        BNE LOOP
WAITEND LDA $D012          ; ... and until it has passed, so the sprite moves once per frame
        CMP #$F8
        BEQ WAITEND
        INC $D000          ; move right
        LDA $D000
        CMP #$F0
        BNE LOOP
        LDA #$18
        STA $D000
        JMP LOOP
