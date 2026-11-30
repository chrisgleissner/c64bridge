; Fixture for convert_sample (data/ultimate/converters.md): copies a converted 8-bit PCM sample into the REU
; and plays it on sampler voice 0 in a loop. Needs an Ultimate with `Map Ultimate Audio $DF20-DFFF` = Enabled and
; an REU (`RAM Expansion Unit` = Enabled). Hardware only: VICE has neither. The register values and the PCM bytes
; below are the output of convert_sample for a 64-frame sine at 22007 Hz (the include text is verbatim).
         * = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00   ; 10 SYS2061
start    sei
         lda #<snd_pcm            ; REC: C64 address, REU address, length
         sta $df02
         lda #>snd_pcm
         sta $df03
         lda #snd_start_lo
         sta $df04
         lda #snd_start_mid
         sta $df05
         lda #snd_start_hi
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
         ; Sampler voice 0 at $DF20. Write every register, then control last.
         lda #$30
         sta $df21                ; volume
         lda #8
         sta $df22                ; pan, centre
         lda #snd_start_top
         sta $df24
         lda #snd_start_hi
         sta $df25
         lda #snd_start_mid
         sta $df26
         lda #snd_start_lo
         sta $df27
         lda #snd_length_hi
         sta $df29
         lda #snd_length_mid
         sta $df2a
         lda #snd_length_lo
         sta $df2b
         lda #snd_divider_hi
         sta $df2e
         lda #snd_divider_lo
         sta $df2f
         lda #snd_control|$02     ; enable, repeat
         sta $df20
loop     jmp loop
; snd: 64 frame(s), 8-bit mono signed PCM, 22007 Hz, from convert_sample
; Ultimate Audio sampler register values for one voice (data/ultimate/converters.md). The PCM bytes are in snd.pcm.
snd_divider_hi = $01
snd_divider_lo = $1b
snd_length_hi = $00
snd_length_mid = $00
snd_length_lo = $40
snd_start_top = $01
snd_start_hi = $00
snd_start_mid = $00
snd_start_lo = $00
snd_control = $01
snd_bytes = 64
snd_pcm:
    .byte $00,$1d,$38,$50,$63,$6f,$75,$73,$6b,$5b,$46,$2d,$11,$f3,$d7,$bd
    .byte $a7,$97,$8d,$8b,$90,$9b,$ad,$c4,$df,$fc,$19,$35,$4d,$60,$6e,$75
    .byte $74,$6c,$5e,$49,$30,$14,$f7,$db,$c0,$aa,$99,$8e,$8b,$8f,$99,$ab
    .byte $c1,$dc,$f8,$15,$31,$4a,$5e,$6d,$74,$74,$6e,$60,$4c,$34,$18,$fb
