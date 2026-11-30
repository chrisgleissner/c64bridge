; expect: irq-no-save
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
irq:    lda #$02
        sta $d020
        lda #$ff
        sta $d019
        rti
