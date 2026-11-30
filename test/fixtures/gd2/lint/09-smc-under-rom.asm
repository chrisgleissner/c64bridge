; expect: smc-under-rom
*=$A000
start:  lda #1
        sta target+1
target: lda #0
        rts
