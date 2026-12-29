; STARFALL: reference game for c64bridge (c64://gamedev/exemplar).
; Single-screen shooter, PAL and NTSC. Own code, no library: built with the built-in assembler.
;
; Raster plan, three interrupts per frame, all chained through the KERNAL vector $0314:
;   irq_a line  30: load sprite zone 1 (hardware sprites 0-7) from the shown shadow tables s1_*
;   irq_b line 121: load sprite zone 2 (the same hardware sprites) from s2_*, then music (sidsource_play)
;   irq_c line 251: frame clock (th_tick), star glyphs, screen flip, watchdog, frame flag
; Each interrupt first acknowledges the raster interrupt, clears the decimal flag (the score code
; runs with SED) and programs the next one, so an interrupt that runs late delays the next one
; instead of losing it.
; The main loop runs after irq_c: build_zones sorts the 16 logical objects into the two zones of the
; hidden half of the shadow tables and makes it the shown half (double buffering: irq_a and irq_b
; never read a half-written table), then input and game logic run for the next frame. Zone 1 holds objects with
; Y up to 108, zone 2 Y 136 and above. An object with Y 109..135 is in the dead band: it is not
; shown but stays active (it moves and collides); the barrier on screen rows 9-10 covers the band.
; All sprite shapes have their image in the first 12 lines, so a zone 1 sprite is finished at line
; 120 and the registers can be reused. A zone holds at most 8 sprites; build_zones fills it from
; object 15 down, so the enemies come first.
;
; Memory: BASIC line and jump $0801, sprite shapes $0840-$097F, code $0980, music after the code
; at $1900 (its variables end at $2B0A), screen A $0400, screen B $3000, charset $3800 (RAM copy of
; the ROM set plus star glyphs 64-71 at $3A00), crash record $CFF0. VIC bank 0.
; Zero page: $F5-$FA in the main program only; the music player saves and restores $FB-$FE.

ZONE1_MAX = 108
ZONE2_MIN = 136
LINE_A    = 30
LINE_B    = 121
LINE_C    = 251
SCR_A     = $0400
SCR_B     = $3000
CHARSET   = $3800
STARS     = CHARSET+$200 ; glyphs 64-71
D018_A    = $1e          ; screen $0400, charset $3800
D018_B    = $ce          ; screen $3000, charset $3800
SPR_BASE  = $0840/64     ; sprite block of the first shape
SPR_PLAYER = SPR_BASE
SPR_ENEMY  = SPR_BASE+1  ; and SPR_BASE+2, the second animation frame
SPR_BULLET = SPR_BASE+3
SPR_BOMB   = SPR_BASE+4
PLAYER_Y  = 216
NENEMY    = 6

 .segment stub
; BASIC stub: 10 SYS 2061, then a jump to the code after the sprite shapes
 .byte $0b,$08,$0a,$00,$9e,$32,$30,$36,$31,$00,$00,$00
        jmp start

 .segment sprites
; Shapes 24 x 12 pixels in a 64-byte block each (the lower 9 lines stay empty).
; SPR_PLAYER: player ship
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00111100,%00000000
 .byte %00000000,%00111100,%00000000
 .byte %00000001,%01111110,%10000000
 .byte %00000011,%11111111,%11000000
 .byte %00000111,%11111111,%11100000
 .byte %00001111,%11111111,%11110000
 .byte %00011111,%11111111,%11111000
 .byte %00011110,%01111110,%01111000
 .byte %00011000,%00111100,%00011000
 .byte %00010000,%00011000,%00001000
 .fill 28, 0
; SPR_ENEMY: enemy, legs in
 .byte %00000000,%00000000,%00000000
 .byte %00000000,%01111110,%00000000
 .byte %00000001,%11111111,%10000000
 .byte %00000111,%11111111,%11100000
 .byte %00001111,%01111110,%11110000
 .byte %00011111,%11111111,%11111000
 .byte %00111111,%11111111,%11111100
 .byte %00111111,%11111111,%11111100
 .byte %00011111,%11111111,%11111000
 .byte %00001110,%01100110,%01110000
 .byte %00000100,%01000010,%00100000
 .byte %00000000,%00000000,%00000000
 .fill 28, 0
; SPR_ENEMY+1: enemy, legs out
 .byte %00000000,%00000000,%00000000
 .byte %00000000,%01111110,%00000000
 .byte %00000001,%11111111,%10000000
 .byte %00000111,%11111111,%11100000
 .byte %00001111,%01111110,%11110000
 .byte %00011111,%11111111,%11111000
 .byte %00111111,%11111111,%11111100
 .byte %00111111,%11111111,%11111100
 .byte %00011111,%11111111,%11111000
 .byte %00000111,%10011001,%11100000
 .byte %00001000,%10000001,%00010000
 .byte %00000000,%00000000,%00000000
 .fill 28, 0
; SPR_BULLET: bullet
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .fill 40, 0
; SPR_BOMB: bomb
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00111100,%00000000
 .byte %00000000,%01111110,%00000000
 .byte %00000000,%01111110,%00000000
 .byte %00000000,%01111110,%00000000
 .byte %00000000,%00111100,%00000000
 .byte %00000000,%00011000,%00000000
 .byte %00000000,%00011000,%00000000
 .fill 40, 0

 .segment code
start:
        sei
        lda #$7f
        sta $dc0d
        sta $dd0d
        lda $dc0d
        lda $dd0d
        lda #$ff         ; joystick port 2 reads without keyboard columns pulled low
        sta $dc00
        lda #0
        sta $d01a
        ; the crash record is not cleared: c64_debug diagnose reads a record from before a reset
        sta cr_heartbeat
        sta cr_last
        sta cr_stall
        ; the test-hook variables keep their assembled values: in exact mode the host writes th_mode,
        ; th_tape, th_frame and th_halt after loading the program and before starting it
        sta frame_flag
        sta state
        sta ph
        sta front
        sta shown
        sta latched
        sta race_count
        lda #$ff
        sta fire_prev
        lda #1
        sta zones_ready
        lda #$5a
        sta rng
        lda #0
        sta hi0
        sta hi1
        sta hi2
        ; RAM copy of the character ROM, screen codes 0-63
        lda $01
        and #$fb
        sta $01
        ldx #0
cc1:    lda $d000,x
        sta CHARSET,x
        lda $d100,x
        sta CHARSET+$100,x
        dex
        bne cc1
        lda $01
        ora #$04
        sta $01
        ; star glyph area empty, then glyph rows for phase 0
        lda #0
        ldx #0
cc2:    sta STARS,x
        dex
        bne cc2
        lda #7
        sta prev_row
        jsr star_glyphs
        ; video
        lda #0
        sta $d020
        sta $d021
        lda #D018_A
        sta $d018
        lda #$1b
        sta $d011
        lda #0
        sta $d015
        sta $d01c
        sta $d017
        sta $d01d
        sta $d010
        ; screens: blank, then stars in the two fields of screen A, copied to B
        lda #32
        ldx #0
cs1:    sta SCR_A,x
        sta SCR_A+$100,x
        sta SCR_A+$200,x
        sta SCR_A+$2e8,x
        dex
        bne cs1
        lda #<(SCR_A+3*40)
        sta $f9
        lda #>(SCR_A+3*40)
        sta $fa
        ldx #6
sf1:    jsr new_row
        jsr next_row
        dex
        bne sf1
        lda #<(SCR_A+11*40)
        sta $f9
        lda #>(SCR_A+11*40)
        sta $fa
        ldx #14
sf2:    jsr new_row
        jsr next_row
        dex
        bne sf2
        ldx #0
cs2:    lda SCR_A,x
        sta SCR_B,x
        lda SCR_A+$100,x
        sta SCR_B+$100,x
        lda SCR_A+$200,x
        sta SCR_B+$200,x
        lda SCR_A+$2e8,x
        sta SCR_B+$2e8,x
        dex
        bne cs2
        jsr color_init
        ; static HUD labels, title text
        jsr hud_labels
        jsr title_text
        jsr hud_numbers
        ; sprites: all objects inactive
        jsr clear_objects
        ; music
        lda #0
        ldx #$ff
        jsr sidsource_init
        ; vectors and first interrupt
        lda #<irq_a
        sta $0314
        lda #>irq_a
        sta $0315
        lda #<brk_handler
        sta $0316
        lda #>brk_handler
        sta $0317
        lda #<nmi_handler    ; RESTORE also causes an NMI: it stops the game with crash reason 2
        sta $0318
        lda #>nmi_handler
        sta $0319
        lda #LINE_A
        sta $d012
        lda $d011
        and #$7f
        sta $d011
        lda #1
        sta $d01a
        lda #$ff
        sta $d019
        cli

main:
        lda frame_flag
        beq main
main_work:
        lda #0
        sta frame_flag
        inc cr_heartbeat
        ; The sprite tables come first, from the state that the previous frame's logic left, so they
        ; are ready long before irq_a at line 30 also on NTSC, however long the game logic takes.
        ; The cost is one frame between input and the sprites that show it.
        jsr build_zones
zones_done:
        sei              ; show the tables just built
        lda back
        sta shown
        lda #1
        sta zones_ready
        cli
        jsr th_poll
        jsr game_update
logic_done:
        ; star field: the back buffer gets the shifted rows in phases 6 and 7, irq_c shows it at phase 0
        lda ph
        cmp #6
        bcc main_done
        bne ms2
        lda front
        bne mb1
        jsr shift_a2b_1
        jmp main_done
mb1:    jsr shift_b2a_1
        jmp main_done
ms2:    lda front
        bne mb2
        jsr shift_a2b_2
        jmp main_done
mb2:    jsr shift_b2a_2
main_done:
        jmp main

; ---------------------------------------------------------------- interrupts
irq_a:
        lda #1
        sta $d019
        cld
        lda #<irq_b
        sta $0314
        lda #>irq_b
        sta $0315
        lda #LINE_B
        sta $d012
        ; race counter: the main loop has not shown new tables since the last irq_a
        lda zones_ready
        bne ia_ok
        inc race_count
ia_ok:  lda #0
        sta zones_ready
        ldx shown
        stx latched      ; irq_b uses the same half, so both zones come from one frame
        lda s1_x+0,x
        sta $d000
        lda s1_y+0,x
        sta $d001
        lda s1_ptr+0,x
        sta $07f8
        sta $33f8
        lda s1_col+0,x
        sta $d027
        lda s1_x+1,x
        sta $d002
        lda s1_y+1,x
        sta $d003
        lda s1_ptr+1,x
        sta $07f9
        sta $33f9
        lda s1_col+1,x
        sta $d028
        lda s1_x+2,x
        sta $d004
        lda s1_y+2,x
        sta $d005
        lda s1_ptr+2,x
        sta $07fa
        sta $33fa
        lda s1_col+2,x
        sta $d029
        lda s1_x+3,x
        sta $d006
        lda s1_y+3,x
        sta $d007
        lda s1_ptr+3,x
        sta $07fb
        sta $33fb
        lda s1_col+3,x
        sta $d02a
        lda s1_x+4,x
        sta $d008
        lda s1_y+4,x
        sta $d009
        lda s1_ptr+4,x
        sta $07fc
        sta $33fc
        lda s1_col+4,x
        sta $d02b
        lda s1_x+5,x
        sta $d00a
        lda s1_y+5,x
        sta $d00b
        lda s1_ptr+5,x
        sta $07fd
        sta $33fd
        lda s1_col+5,x
        sta $d02c
        lda s1_x+6,x
        sta $d00c
        lda s1_y+6,x
        sta $d00d
        lda s1_ptr+6,x
        sta $07fe
        sta $33fe
        lda s1_col+6,x
        sta $d02d
        lda s1_x+7,x
        sta $d00e
        lda s1_y+7,x
        sta $d00f
        lda s1_ptr+7,x
        sta $07ff
        sta $33ff
        lda s1_col+7,x
        sta $d02e
        lda s1_msb,x
        sta $d010
        lda s1_en,x
        sta $d015
irq_a_end:
        jmp $ea81

irq_b:
        lda #1
        sta $d019
        cld
        lda #<irq_c
        sta $0314
        lda #>irq_c
        sta $0315
        lda #LINE_C
        sta $d012
        ldx latched
        lda s2_x+0,x
        sta $d000
        lda s2_y+0,x
        sta $d001
        lda s2_ptr+0,x
        sta $07f8
        sta $33f8
        lda s2_col+0,x
        sta $d027
        lda s2_x+1,x
        sta $d002
        lda s2_y+1,x
        sta $d003
        lda s2_ptr+1,x
        sta $07f9
        sta $33f9
        lda s2_col+1,x
        sta $d028
        lda s2_x+2,x
        sta $d004
        lda s2_y+2,x
        sta $d005
        lda s2_ptr+2,x
        sta $07fa
        sta $33fa
        lda s2_col+2,x
        sta $d029
        lda s2_x+3,x
        sta $d006
        lda s2_y+3,x
        sta $d007
        lda s2_ptr+3,x
        sta $07fb
        sta $33fb
        lda s2_col+3,x
        sta $d02a
        lda s2_x+4,x
        sta $d008
        lda s2_y+4,x
        sta $d009
        lda s2_ptr+4,x
        sta $07fc
        sta $33fc
        lda s2_col+4,x
        sta $d02b
        lda s2_x+5,x
        sta $d00a
        lda s2_y+5,x
        sta $d00b
        lda s2_ptr+5,x
        sta $07fd
        sta $33fd
        lda s2_col+5,x
        sta $d02c
        lda s2_x+6,x
        sta $d00c
        lda s2_y+6,x
        sta $d00d
        lda s2_ptr+6,x
        sta $07fe
        sta $33fe
        lda s2_col+6,x
        sta $d02d
        lda s2_x+7,x
        sta $d00e
        lda s2_y+7,x
        sta $d00f
        lda s2_ptr+7,x
        sta $07ff
        sta $33ff
        lda s2_col+7,x
        sta $d02e
        lda s2_msb,x
        sta $d010
        lda s2_en,x
        sta $d015
irq_b_music:
        ; the music runs here, after the zone 2 registers, so that irq_c stays short (NTSC headroom)
        jsr sidsource_play
irq_b_end:
        jmp $ea81

irq_c:
        lda #1
        sta $d019
        cld
        lda #<irq_a
        sta $0314
        lda #>irq_a
        sta $0315
        lda #LINE_A
        sta $d012
frame_tick:
        jsr th_tick
        ; star glyphs: the dot moves down one pixel row per frame; every 8th frame the screens flip
        lda ph
        sta prev_row
        clc
        adc #1
        and #7
        sta ph
        jsr star_glyphs
        lda ph
        bne ic1
        lda front
        eor #1
        sta front
        tax
        lda d018_tab,x
        sta $d018
ic1:    ; watchdog: the main loop increments cr_heartbeat once per frame
        lda cr_heartbeat
        cmp cr_last
        sta cr_last
        bne ic_alive
        inc cr_stall
        lda cr_stall
        cmp #100
        bcc ic_done
        tsx
        lda $0103,x
        sta crash_record+3
        lda $0102,x
        sta crash_record+4
        lda $0101,x
        sta crash_record+5
        lda $0104,x
        sta crash_record+7
        lda $0105,x
        sta crash_record+8
        lda $0106,x
        sta crash_record+9
        txa
        clc
        adc #6
        sta crash_record+6
        lda #3
        jmp cr_finish
ic_alive:
        lda #0
        sta cr_stall
ic_done:
        lda #1
        sta frame_flag
irq_c_end:
        jmp $ea81

d018_tab: .byte D018_A,D018_B

; Glyph g (screen code 64+g) is a single dot in column g, in pixel row ph; row prev_row is cleared.
; Absolute indexed addressing only, so irq_c shares no zero page with the main program.
star_glyphs:
        ldx #0
sg1:    txa
        asl
        asl
        asl
        sta sg_base
        ora prev_row
        tay
        lda #0
        sta STARS,y
        lda sg_base
        ora ph
        tay
        lda bitmask,x
        sta STARS,y
        inx
        cpx #8
        bne sg1
        rts

bitmask: .byte 1,2,4,8,16,32,64,128,1,2,4,8,16,32,64,128 ; twice: build_zones indexes it with back+n

; ---------------------------------------------------------------- random numbers, star rows
rand:
        lda rng
        lsr
        bcc rd1
        eor #$b8
rd1:    sta rng
        rts

; Fills the 40 bytes at ($f9) with stars (about one in seven) and spaces.
new_row:
        ldy #39
nr1:    jsr rand
        cmp #36
        bcs nr2
        jsr rand
        and #7
        ora #64
        bne nr3
nr2:    lda #32
nr3:    sta ($f9),y
        dey
        bpl nr1
        rts

next_row:
        lda $f9
        clc
        adc #40
        sta $f9
        bcc nx1
        inc $fa
nx1:    rts

; Colour RAM: HUD yellow, stars dim in the far rows and bright in the near rows, barrier white.
color_init:
        lda #<$d800
        sta $f9
        lda #>$d800
        sta $fa
        ldx #0
ci1:    lda color_rows,x
        ldy #39
ci2:    sta ($f9),y
        dey
        bpl ci2
        jsr next_row
        inx
        cpx #25
        bne ci1
        rts
color_rows:
 .byte 7,7,7,11,11,11,11,11,11,1,1
 .byte 12,12,12,12,12,12,12,15,15,15,15,15,15,15,15

; ---------------------------------------------------------------- text and HUD
; Writes the bytes at ($f7) up to $ff to the screen address X (low), Y (high) on both screens.
put_str:
        stx $f9
        sty $fa
        stx $f5
        tya
        clc
        adc #$2c
        sta $f6
        ldy #0
ps1:    lda ($f7),y
        cmp #$ff
        beq ps2
        sta ($f9),y
        sta ($f5),y
        iny
        bne ps1
ps2:    rts

; A = character code; fills the barrier rows 9-10 of both screens.
fill_barrier:
        ldx #79
fb1:    sta SCR_A+360,x
        sta SCR_B+360,x
        dex
        bpl fb1
        rts

hud_labels:
        lda #<t_score
        sta $f7
        lda #>t_score
        sta $f8
        ldx #<SCR_A
        ldy #>SCR_A
        jsr put_str
        lda #<t_hi
        sta $f7
        lda #>t_hi
        sta $f8
        ldx #<(SCR_A+24)
        ldy #>(SCR_A+24)
        jsr put_str
        lda #<t_lives
        sta $f7
        lda #>t_lives
        sta $f8
        ldx #<(SCR_A+40)
        ldy #>(SCR_A+40)
        jsr put_str
        lda #<t_level
        sta $f7
        lda #>t_level
        sta $f8
        ldx #<(SCR_A+64)
        ldy #>(SCR_A+64)
        jmp put_str

title_text:
        lda #32
        jsr fill_barrier
        lda #<t_title
        sta $f7
        lda #>t_title
        sta $f8
        ldx #<(SCR_A+360+16)
        ldy #>(SCR_A+360+16)
        jsr put_str
        lda #<t_press
        sta $f7
        lda #>t_press
        sta $f8
        ldx #<(SCR_A+400+10)
        ldy #>(SCR_A+400+10)
        jmp put_str

over_text:
        lda #32
        jsr fill_barrier
        lda #<t_over
        sta $f7
        lda #>t_over
        sta $f8
        ldx #<(SCR_A+360+15)
        ldy #>(SCR_A+360+15)
        jmp put_str

t_score: !scr "score",$ff
t_hi:    !scr "hi",$ff
t_lives: !scr "lives",$ff
t_level: !scr "level",$ff
t_title: !scr "starfall",$ff
t_press: !scr "press fire to start",$ff
t_over:  !scr "game over",$ff

; A = BCD byte, Y = column on row 0; prints two digits on both screens, advances Y by 2.
print_bcd:
        pha
        lsr
        lsr
        lsr
        lsr
        ora #$30
        sta SCR_A,y
        sta SCR_B,y
        iny
        pla
        and #$0f
        ora #$30
        sta SCR_A,y
        sta SCR_B,y
        iny
        rts

hud_numbers:
        ldy #6
        lda sc2
        jsr print_bcd
        lda sc1
        jsr print_bcd
        lda sc0
        jsr print_bcd
        ldy #27
        lda hi2
        jsr print_bcd
        lda hi1
        jsr print_bcd
        lda hi0
        jsr print_bcd
        lda lives
        ora #$30
        sta SCR_A+46
        sta SCR_B+46
        lda level
        ora #$30
        sta SCR_A+70
        sta SCR_B+70
        lda #0
        sta dirty
        rts

; ---------------------------------------------------------------- objects
; 16 logical objects: 0 player, 1-3 player bullets, 4-5 bombs, 6-11 enemies, 12-15 unused.
clear_objects:
        ldx #15
co1:    lda #0
        sta oact,x
        dex
        bpl co1
        rts

; Sorts the active objects into the two zones of the hidden half of the shadow tables (index back:
; 0 or 8), at most 8 per zone. The loop runs from object 15 down to 0, so the enemies (6-11) get a
; sprite before the bombs (4-5) and the bullets (1-3). The main loop then makes that half the shown one.
build_zones:
        lda shown
        eor #8
        sta back
        lda #0
        sta n1
        sta n2
        sta m1
        sta m2
        ldx #15
bz1:    lda oact,x
        beq bz9
        lda oy,x
        cmp #ZONE1_MAX+1
        bcs bz2
        lda n1
        cmp #8
        bcs bz9
        ora back
        tay
        lda oy,x
        sta s1_y,y
        lda ox_lo,x
        sta s1_x,y
        lda osh,x
        sta s1_ptr,y
        lda ocol,x
        sta s1_col,y
        lda ox_hi,x
        beq bz1a
        lda m1
        ora bitmask,y
        sta m1
bz1a:   inc n1
        jmp bz9
bz2:    cmp #ZONE2_MIN
        bcc bz9
        lda n2
        cmp #8
        bcs bz9
        ora back
        tay
        lda oy,x
        sta s2_y,y
        lda ox_lo,x
        sta s2_x,y
        lda osh,x
        sta s2_ptr,y
        lda ocol,x
        sta s2_col,y
        lda ox_hi,x
        beq bz2a
        lda m2
        ora bitmask,y
        sta m2
bz2a:   inc n2
bz9:    dex
        bpl bz1
        ldy back
        lda m1
        sta s1_msb,y
        lda m2
        sta s2_msb,y
        ldx n1
        lda enmask,x
        sta s1_en,y
        ldx n2
        lda enmask,x
        sta s2_en,y
        rts

enmask: .byte 0,1,3,7,15,31,63,127,255

; ---------------------------------------------------------------- game
game_update:
        lda state
        beq gu_title
        cmp #1
        beq gu_play
        ; game over
        dec delay
        bne gu_ret
        jsr title_text
        lda #0
        sta state
        lda #30
        sta delay
gu_ret: rts
gu_title:
        lda delay
        beq gt1
        dec delay
        jmp gt2
gt1:    lda th_joy
        and #$10
        bne gt2
        jsr start_game
gt2:    ; keep the fire edge state current
        lda th_joy
        and #$10
        sta fire_prev
        rts
gu_play:
        jmp play_update

start_game:
        lda #0
        sta sc0
        sta sc1
        sta sc2
        sta inv
        lda #3
        sta lives
        lda #1
        sta level
        jsr clear_objects
        lda #1
        sta oact
        lda #<172
        sta ox_lo
        lda #0
        sta ox_hi
        lda #PLAYER_Y
        sta oy
        lda #SPR_PLAYER
        sta osh
        lda #1
        sta ocol
        jsr new_wave
        lda #61
        jsr fill_barrier
        jsr hud_numbers
        lda #1
        sta state
        rts

new_wave:
        ldx #0
nw1:    txa
        clc
        adc #6
        tay
        lda #1
        sta oact,y
        lda ey_tab,x
        sta oy,y
        lda ecol_tab,x
        sta ocol,y
        lda #SPR_ENEMY
        sta osh,y
        inx
        cpx #NENEMY
        bne nw1
        lda #NENEMY
        sta alive
        lda #60
        sta gx
        lda #0
        sta gdir
        lda #1
        sta gspd
        lda level
        cmp #4
        bcc nw2
        inc gspd
nw2:    cmp #8
        bcc nw3
        inc gspd
nw3:    lda #70
        sta bomb_timer
        lda #0
        sta wave_timer
        rts

ey_tab:   .byte 84,108,84,108,84,108
ecol_tab: .byte 5,13,5,13,5,13
eoff_tab: .byte 0,36,72,108,144,180

play_update:
        ; fire edge
        lda th_joy
        and #$10
        tax
        lda fire_prev
        sta tmp
        stx fire_prev
        ; invulnerability blink
        lda inv
        beq pu1
        dec inv
        lda inv
        and #4
        beq pu0
        lda #0
        beq pu0a
pu0:    lda #1
pu0a:   sta oact
        lda inv
        bne pu1
        lda #1
        sta oact
pu1:    ; player movement, 3 pixels per frame, X 24..320
        lda th_joy
        and #$04
        bne pu2
        sec
        lda ox_lo
        sbc #3
        sta ox_lo
        lda ox_hi
        sbc #0
        sta ox_hi
        bne pu2
        lda ox_lo
        cmp #24
        bcs pu2
        lda #24
        sta ox_lo
pu2:    lda th_joy
        and #$08
        bne pu3
        clc
        lda ox_lo
        adc #3
        sta ox_lo
        lda ox_hi
        adc #0
        sta ox_hi
        beq pu3
        lda ox_lo
        cmp #$41
        bcc pu3
        lda #$40
        sta ox_lo
        lda #1
        sta ox_hi
pu3:    ; fire: a new press, free bullet slot
pu4:    lda fire_prev
        bne pu7
        lda tmp
        beq pu7
        ldx #1
pu5:    lda oact,x
        beq pu6
        inx
        cpx #4
        bne pu5
        jmp pu7
pu6:    lda #1
        sta oact,x
        lda ox_lo
        sta ox_lo,x
        lda ox_hi
        sta ox_hi,x
        lda #208
        sta oy,x
        lda #SPR_BULLET
        sta osh,x
        lda #7
        sta ocol,x
        lda #0
        jsr play_sfx
pu7:    jsr update_bullets
        jsr update_enemies
        jsr update_bombs
        lda dirty
        beq pu8
        jsr hud_numbers
pu8:    rts

; Bullets rise 5 pixels per frame and are tested against the enemies.
update_bullets:
        ldx #1
ub1:    lda oact,x
        beq ub9
        lda oy,x
        sec
        sbc #5
        sta oy,x
        cmp #58
        bcs ub2
        lda #0
        sta oact,x
        beq ub9
ub2:    ldy #6
ub3:    lda oact,y
        beq ub8
        jsr near_x
        bcc ub8
        lda oy,x
        sec
        sbc oy,y
        clc
        adc #7
        cmp #19
        bcs ub8
        ; hit
        lda #0
        sta oact,y
        sta oact,x
        dec alive
        bne ub4
        lda #60
        sta wave_timer
ub4:    sed
        clc
        lda sc0
        adc #$10
        sta sc0
        lda sc1
        adc #0
        sta sc1
        lda sc2
        adc #0
        sta sc2
        cld
        lda #1
        sta dirty
        lda #1
        jsr play_sfx
        jmp ub9
ub8:    iny
        cpy #12
        bne ub3
ub9:    inx
        cpx #4
        bne ub1
        rts

; Carry set when the X distance of objects X and Y is below 24 pixels.
near_x:
        sec
        lda ox_lo,x
        sbc ox_lo,y
        sta tmp
        lda ox_hi,x
        sbc ox_hi,y
        beq nx1p
        cmp #$ff
        bne nxno
        lda tmp
        cmp #$e9
        bcs nxyes
nxno:   clc
        rts
nx1p:   lda tmp
        cmp #24
        bcs nxno
nxyes:  sec
        rts

update_enemies:
        ; wave end: wait, then the next wave at the next level
        lda alive
        bne ue1
        dec wave_timer
        bne ue0
        lda level
        cmp #9
        bcs ue2
        inc level
        lda #1
        sta dirty
ue2:    jsr new_wave
ue0:    rts
ue1:    ; group movement
        lda gdir
        bne ue3
        lda gx
        clc
        adc gspd
        sta gx
        cmp #140
        bcc ue5
        lda #140
        sta gx
        lda #1
        sta gdir
        bne ue5
ue3:    lda gx
        sec
        sbc gspd
        sta gx
        cmp #24
        bcs ue5
        lda #24
        sta gx
        lda #0
        sta gdir
ue5:    ldx #0
ue6:    txa
        clc
        adc #6
        tay
        lda oact,y
        beq ue7
        lda gx
        clc
        adc eoff_tab,x
        sta ox_lo,y
        lda #0
        adc #0
        sta ox_hi,y
        lda th_frame
        lsr
        lsr
        lsr
        lsr
        and #1           ; animation frame: SPR_ENEMY or SPR_ENEMY+1, every 16 frames
        clc
        adc #SPR_ENEMY
        sta osh,y
ue7:    inx
        cpx #NENEMY
        bne ue6
        rts

update_bombs:
        ; a bomb falls from a random live enemy
        dec bomb_timer
        bne ubm1
        lda #50
        sec
        sbc level
        sbc level
        sbc level
        sta bomb_timer
        jsr rand
        and #7
        cmp #NENEMY
        bcs ubm1
        clc
        adc #6
        tay
        lda oact,y
        beq ubm1
        ldx #4
        lda oact,x
        beq ubm2
        inx
        lda oact,x
        bne ubm1
ubm2:   lda #1
        sta oact,x
        lda ox_lo,y
        sta ox_lo,x
        lda ox_hi,y
        sta ox_hi,x
        lda oy,y
        clc
        adc #10
        sta oy,x
        lda #SPR_BOMB
        sta osh,x
        lda #10
        sta ocol,x
ubm1:   ldx #4
ubm3:   lda oact,x
        beq ubm9
        lda oy,x
        clc
        adc #3
        sta oy,x
        cmp #236
        bcc ubm4
        lda #0
        sta oact,x
        beq ubm9
ubm4:   lda inv
        bne ubm9
        ldy #0
        jsr near_x
        bcc ubm9
        lda oy,x
        sec
        sbc #PLAYER_Y-7
        cmp #19
        bcs ubm9
        ; the player is hit
        lda #0
        sta oact,x
        lda #1
        jsr play_sfx
        dec lives
        lda #1
        sta dirty
        lda lives
        bne ubm5
        jsr hud_numbers
        jmp game_over
ubm5:   lda #90
        sta inv
ubm9:   inx
        cpx #6
        bne ubm3
        rts

game_over:
        jsr clear_objects
        ; new high score
        lda sc2
        cmp hi2
        bcc go9
        bne go1
        lda sc1
        cmp hi1
        bcc go9
        bne go1
        lda sc0
        cmp hi0
        bcc go9
        beq go9
go1:    lda sc0
        sta hi0
        lda sc1
        sta hi1
        lda sc2
        sta hi2
go9:    jsr hud_numbers
        jsr over_text
        lda #2
        sta state
        lda #150
        sta delay
        lda #2
        jmp play_sfx

; A = effect index; keeps X and Y.
play_sfx:
        stx sfx_x
        sty sfx_y
        ldy #$ff
        jsr sidsource_sfx
        ldx sfx_x
        ldy sfx_y
        rts

; ---------------------------------------------------------------- variables
frame_flag: .byte 0
state:      .byte 0
delay:      .byte 0
ph:         .byte 0
prev_row:   .byte 0
front:      .byte 0
rng:        .byte 0
fire_prev:  .byte 0
tmp:        .byte 0
dirty:      .byte 0
sc0:        .byte 0
sc1:        .byte 0
sc2:        .byte 0
hi0:        .byte 0
hi1:        .byte 0
hi2:        .byte 0
lives:      .byte 0
level:      .byte 0
inv:        .byte 0
alive:      .byte 0
gx:         .byte 0
gdir:       .byte 0
gspd:       .byte 0
bomb_timer: .byte 0
wave_timer: .byte 0
sfx_x:      .byte 0
sfx_y:      .byte 0
n1:         .byte 0
n2:         .byte 0
sg_base:    .byte 0
back:       .byte 0      ; half of the shadow tables that build_zones writes: 0 or 8
shown:      .byte 0      ; half that irq_a shows next
latched:    .byte 0      ; half that irq_a showed this frame; irq_b uses it
zones_ready: .byte 0     ; 1 when the main loop showed new tables since the last irq_a
race_count: .byte 0      ; frames in which irq_a found no new tables (the main loop was late)
m1:         .byte 0
m2:         .byte 0
oact:   .fill 16, 0
bullet1 = oact+1          ; first bullet slot, named for the scenarios
ox_lo:  .fill 16, 0
ox_hi:  .fill 16, 0
oy:     .fill 16, 0
osh:    .fill 16, 0
ocol:   .fill 16, 0
s1_x:   .fill 16, 0    ; two halves of 8 entries: index 0-7 and 8-15
s1_y:   .fill 16, 0
s1_ptr: .fill 16, 0
s1_col: .fill 16, 0
s1_msb: .fill 16, 0    ; entries 0 and 8 are used
s1_en:  .fill 16, 0
s2_x:   .fill 16, 0    ; two halves of 8 entries: index 0-7 and 8-15
s2_y:   .fill 16, 0
s2_ptr: .fill 16, 0
s2_col: .fill 16, 0
s2_msb: .fill 16, 0    ; entries 0 and 8 are used
s2_en:  .fill 16, 0

 .include "shift.asm"
 .include "testhook.asm"
 .include "crash.asm"

 .segment music
 .include "../music/starfall.inc"
