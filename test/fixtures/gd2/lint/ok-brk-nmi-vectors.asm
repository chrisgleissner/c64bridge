; expect: none
; The raster handler acknowledges $D019. The BRK handler ($0316) and the NMI handler ($0318) have no
; raster interrupt to acknowledge, and the BRK handler's address loaded just before the NMI vector
; store is not taken for the NMI handler.
*=$C000
setup:  sei
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #<brkh
        sta $0316
        lda #>brkh
        sta $0317
        lda #<nmih
        sta $0318
        lda #>nmih
        sta $0319
        lda #$01
        sta $d01a
        cli
        rts
irq:    asl $d019
        jmp $ea81
brkh:   inc $d020
        jmp brkh
nmih:   inc $d021
        jmp $febc
