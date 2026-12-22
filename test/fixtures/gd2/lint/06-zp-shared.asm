; expect: zp-shared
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
main:   inc $fb
        jmp main
irq:    inc $fb
        asl $d019
        jmp $ea81
