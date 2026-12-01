; expect: none
*=$C000
setup:  sei
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #$01
        sta $d01a
        cli
        rts
; @irq
irq:    pha
        txa
        pha
        tya
        pha
        asl $d019
        inc $fb
        pla
        tay
        pla
        tax
        pla
        rti
; @timed
frame:  ldx #4
tloop:  dex
        bne tloop
        lda #$35
        sta $01
        sta $d020
        lda #$37
        sta $01
        jsr $ffd2
        rts
