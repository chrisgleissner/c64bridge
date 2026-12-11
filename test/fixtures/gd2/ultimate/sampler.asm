; Fixture for convert_sample (data/ultimate/converters.md): copies a converted 8-bit stereo PCM buffer into the REU
; and plays it on two sampler voices in a loop (repeat A = 0, repeat B = length). Needs an Ultimate with `Map Ultimate Audio $DF20-DFFF` = Enabled and
; an REU (`RAM Expansion Unit` = Enabled). Hardware only: VICE has neither. One voice fetches one sample per period and
; skips the other channel's byte when interleave is set, so a stereo buffer needs two voices with the same divider,
; length and control byte: voice A (left, pan 0) starts at the base, voice B (right, pan 15) one sample later.
; The register values and the PCM bytes below are the output of convert_sample for a 64-frame stereo sine/cosine at
; about 22 kHz (the include text is verbatim).
         * = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00   ; 10 SYS2061
start    sei
         lda #<snd_pcm            ; REC: C64 address, REU address, length
         sta $df02
         lda #>snd_pcm
         sta $df03
         lda #snd_a_start_lo
         sta $df04
         lda #snd_a_start_mid
         sta $df05
         lda #snd_a_start_hi
         sta $df06
         lda #snd_length_lo
         sta $df07
         lda #snd_length_mid
         sta $df08
         lda #0
         sta $df09                ; no bank-register side effects
         sta $df0a
         lda #$90                 ; execute, C64 to REU, no autoload
         sta $df01
         ; Voice A at $DF20 and voice B at $DF40. Write every register of both, then both control bytes.
         lda #$30
         sta $df21                ; volumes
         sta $df41
         lda #snd_pan_l
         sta $df22
         lda #snd_pan_r
         sta $df42
         lda #snd_a_start_top
         sta $df24
         lda #snd_b_start_top
         sta $df44
         lda #snd_a_start_hi
         sta $df25
         lda #snd_b_start_hi
         sta $df45
         lda #snd_a_start_mid
         sta $df26
         lda #snd_b_start_mid
         sta $df46
         lda #snd_a_start_lo
         sta $df27
         lda #snd_b_start_lo
         sta $df47
         lda #snd_length_hi
         sta $df29
         sta $df49
         lda #snd_length_mid
         sta $df2a
         sta $df4a
         lda #snd_length_lo
         sta $df2b
         sta $df4b
         lda #snd_divider_hi
         sta $df2e
         sta $df4e
         lda #snd_divider_lo
         sta $df2f
         sta $df4f
         lda #0                   ; repeat A = 0 (+$11 to +$13)
         sta $df31
         sta $df32
         sta $df33
         sta $df51
         sta $df52
         sta $df53
         lda #snd_length_hi       ; repeat B = length (+$15 to +$17): the voice loops here
         sta $df35
         sta $df55
         lda #snd_length_mid
         sta $df36
         sta $df56
         lda #snd_length_lo
         sta $df37
         sta $df57
         lda #snd_control|$02     ; enable, interleave, repeat
         sta $df20
         sta $df40                ; right after voice A, so both start together
loop     jmp loop
; snd: 64 frame(s), 8-bit stereo signed PCM, expected 22026.4 Hz on the U64, from convert_sample
; Ultimate Audio sampler register values (data/ultimate/converters.md). The PCM bytes are in snd.pcm.
; Stereo: two voices with the same divider, length and control (interleave set). Voice A starts at _a_start with pan _pan_l,
; voice B one sample later at _b_start with pan _pan_r. Write both register sets, then both control bytes back to back.
snd_divider_hi = $01
snd_divider_lo = $1a
snd_length_hi = $00
snd_length_mid = $00
snd_length_lo = $80
snd_a_start_top = $01
snd_a_start_hi = $00
snd_a_start_mid = $00
snd_a_start_lo = $00
snd_b_start_top = $01
snd_b_start_hi = $00
snd_b_start_mid = $00
snd_b_start_lo = $01
snd_pan_l = $00
snd_pan_r = $0f
snd_control = $41
snd_bytes = 128
snd_pcm:
    .byte $00,$75,$1d,$72,$38,$67,$50,$56,$63,$3f,$6f,$25,$75,$08,$73,$eb
    .byte $6b,$cf,$5b,$b6,$46,$a2,$2d,$94,$11,$8c,$f3,$8c,$d7,$92,$bd,$a0
    .byte $a7,$b3,$97,$cc,$8d,$e7,$8b,$04,$90,$21,$9b,$3c,$ad,$53,$c4,$65
    .byte $df,$71,$fc,$75,$19,$72,$35,$69,$4d,$58,$60,$43,$6e,$29,$75,$0c
    .byte $74,$ef,$6c,$d3,$5e,$b9,$49,$a4,$30,$95,$14,$8d,$f7,$8b,$db,$91
    .byte $c0,$9e,$aa,$b1,$99,$c8,$8e,$e4,$8b,$01,$8f,$1d,$99,$39,$ab,$50
    .byte $c1,$63,$dc,$6f,$f8,$75,$15,$73,$31,$6a,$4a,$5b,$5e,$46,$6d,$2c
    .byte $74,$10,$74,$f3,$6e,$d6,$60,$bd,$4c,$a7,$34,$97,$18,$8d,$fb,$8b
