; Fixture for convert_led (data/ultimate/converters.md): shows a converted two-frame keyboard LED table on a
; C64 Ultimate, one frame per half second. C64U only. NOT VERIFIED ON HARDWARE: the register path comes from
; data/ultimate/hardware.md ($D037 = $11 maps the LED windows; per window LED n is at 3n, intensity at +$FE,
; +$FD = start offset (write 0), a write to +$FF latches). Set `LedStrip Mode` of the `Keyboard Lighting` category to `Programmatic` first.
         * = $0801
         .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00   ; 10 SYS2061
start    sei
         lda #$11
         sta $d037                ; LED windows replace the VIC mirrors in $D200-$D3FF
         lda #<led_data
         sta $fb
         lda #>led_data
         sta $fc
         lda #0
         sta $fd                  ; frame number
frame    ldy #0
copy     lda ($fb),y
         sta led_window,y
         iny
         cpy #led_frame_bytes
         bne copy
         lda #led_intensity
         sta led_window+$fe
         lda #0
         sta led_window+$fd       ; start offset 0, always written before the latch
         sta led_window+$ff       ; latch: the colours become visible
         ldx #25                  ; wait 25 frames (raster line $F8 seen 25 times)
wait     lda $d012
         cmp #$f8
         bne wait
wait2    lda $d012
         cmp #$f8
         beq wait2
         dex
         bne wait
         clc                      ; next frame, wrapping after the last
         lda $fb
         adc #led_frame_bytes
         sta $fb
         bcc same
         inc $fc
same     inc $fd
         lda $fd
         cmp #led_frames
         bne frame
         lda #<led_data
         sta $fb
         lda #>led_data
         sta $fc
         lda #0
         sta $fd
         jmp frame
; led: 2 frame(s) of 71 keyboard LEDs from convert_led, byte order GRB
; Register path from data/ultimate/hardware.md; not verified on hardware by this converter.
; Write $11 to $D037 first. Per frame copy the frame bytes to the window, write the intensity to window+$FE,
; write 0 to the start-offset register window+$FD, then any value to window+$FF (latch). The firmware always writes $FD before $FF.
; Intensity is a 0-31 configuration value shifted left by 2 (at most $7C); $30 is 12.
led_window = $d300
led_leds = 71
led_frames = 2
led_frame_bytes = 213
led_intensity = $30
led_data:
    .byte $ff,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$ff,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
    .byte $00,$00,$00,$00,$00,$00,$00,$00,$00,$00
