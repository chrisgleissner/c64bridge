; expect: none
; The NMI vector is set just before the IRQ vector. The handler stored at $FFFE is irq (the most
; recent LDA before each store), so nmih, which does not touch $D019, is not taken for an IRQ handler.
*=$C000
setup:  sei
        lda #$35
        sta $01
        lda #<nmih
        sta $fffa
        lda #>nmih
        sta $fffb
        lda #<irq
        sta $fffe
        lda #>irq
        sta $ffff
        lda #$01
        sta $d01a
        cli
        rts
irq:    pha
        asl $d019
        pla
        rti
nmih:   pha
        inc $d020
        pla
        rti
