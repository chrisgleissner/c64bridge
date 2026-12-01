; expect: irq-no-restore
*=$C000
setup:  sei
        lda #<irq
        sta $fffe
        lda #>irq
        sta $ffff
        lda #$01
        sta $d01a
        cli
        rts
irq:    pha
        lda #$02
        sta $d020
        lda #$ff
        sta $d019
        rti
