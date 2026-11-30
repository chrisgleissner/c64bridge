; expect: sei-no-cli
*=$C000
        sei
        lda #0
        sta $d020
        rts
