; Star field row shift, generated: rows 3-8 and 11-24 move down one row into the back buffer.
; The copy is split in two parts that run in consecutive frames (_1 at phase 6, _2 at phase 7),
; so that no frame exceeds the NTSC frame time. The back buffer is not visible while it is written.
; The barrier rows 9-10 and the HUD rows 0-2 are never touched.
shift_a2b_1:
 ldx #39
sab1a:
 lda $0518,x
 sta $3140,x
 lda $04f0,x
 sta $3118,x
 lda $04c8,x
 sta $30f0,x
 lda $04a0,x
 sta $30c8,x
 lda $0478,x
 sta $30a0,x
 lda $0798,x
 sta $33c0,x
 lda $0770,x
 sta $3398,x
 lda $0748,x
 sta $3370,x
 lda $0720,x
 sta $3348,x
 dex
 bpl sab1a
 rts
shift_a2b_2:
 ldx #39
sab1:
 lda $06f8,x
 sta $3320,x
 lda $06d0,x
 sta $32f8,x
 lda $06a8,x
 sta $32d0,x
 lda $0680,x
 sta $32a8,x
 lda $0658,x
 sta $3280,x
 lda $0630,x
 sta $3258,x
 lda $0608,x
 sta $3230,x
 lda $05e0,x
 sta $3208,x
 lda $05b8,x
 sta $31e0,x
 dex
 bmi sab2
 jmp sab1
sab2:
 lda #$78
 sta $f9
 lda #$30
 sta $fa
 jsr new_row
 lda #$b8
 sta $f9
 lda #$31
 sta $fa
 jmp new_row

shift_b2a_1:
 ldx #39
sba1a:
 lda $3118,x
 sta $0540,x
 lda $30f0,x
 sta $0518,x
 lda $30c8,x
 sta $04f0,x
 lda $30a0,x
 sta $04c8,x
 lda $3078,x
 sta $04a0,x
 lda $3398,x
 sta $07c0,x
 lda $3370,x
 sta $0798,x
 lda $3348,x
 sta $0770,x
 lda $3320,x
 sta $0748,x
 dex
 bpl sba1a
 rts
shift_b2a_2:
 ldx #39
sba1:
 lda $32f8,x
 sta $0720,x
 lda $32d0,x
 sta $06f8,x
 lda $32a8,x
 sta $06d0,x
 lda $3280,x
 sta $06a8,x
 lda $3258,x
 sta $0680,x
 lda $3230,x
 sta $0658,x
 lda $3208,x
 sta $0630,x
 lda $31e0,x
 sta $0608,x
 lda $31b8,x
 sta $05e0,x
 dex
 bmi sba2
 jmp sba1
sba2:
 lda #$78
 sta $f9
 lda #$4
 sta $fa
 jsr new_row
 lda #$b8
 sta $f9
 lda #$5
 sta $fa
 jmp new_row
