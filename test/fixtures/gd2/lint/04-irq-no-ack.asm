; expect: irq-no-ack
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
irq:    pha
        inc $d020
        pla
        rti
