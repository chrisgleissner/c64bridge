; ---------------------------------------------------------------------------
; ORCHARD
; Catch the ripe fruit with the basket, keep away from the rotten ones.
; Joystick in port 2. PAL machine.
;
; Assemble with 64tass:  64tass -o game.prg game.asm
; ---------------------------------------------------------------------------

; --- zero page ---
frameflag       = $02           ; set by the raster interrupt, once per frame
ptr             = $fb           ; general pointer (main program)
ptrhi           = $fc
tmp             = $fd           ; scratch
tmp2            = $fe           ; scratch
mptr            = $f7           ; pointer of the music player
mptrhi          = $f8
mtmp            = $f9           ; scratch of the music player

; --- hardware ---
screen          = $0400
colram          = $d800
sprptr          = $07f8
vicx            = $d000
vicy            = $d001
vicxmsb         = $d010
vicctrl         = $d011
raster          = $d012
sprenable       = $d015
vicirq          = $d019
vicirqen        = $d01a
sprprio         = $d01b
sprmulti        = $d01c
sprexpx         = $d01d
sprexpy         = $d017
border          = $d020
paper           = $d021
sprcol          = $d027
sid             = $d400
joy2            = $dc00
ciaicr          = $dc0d

; --- KERNAL ---
irqvec          = $0314
irqend          = $ea81

; --- constants ---
fruits          = 5             ; number of fruit slots, sprites 1 to 5
baskety         = 220
starty          = 50
groundy         = 232
minx            = 24
maxxlo          = <320
maxxhi          = >320
catches_per_level = 8
maxlevel        = 9
speedstep       = 26

typeapple       = 0
typepear        = 1
typeplum        = 2
typerotten      = 3

; --- game variables, cleared as one block before each game ---
vars            = $0340
speedextra      = vars+0        ; added to the fall speed, 1/256 pixel
catches         = vars+1        ; fruit caught in this level
score           = vars+2        ; three bytes BCD, low byte first
shake           = vars+5        ; frames of border flash left
walkanim        = vars+6
combo           = vars+7        ; caught in a row without a miss
sfxtimer        = vars+8
sfxkind         = vars+9
slotstate       = vars+10       ; 0 waits, 1 falls (five bytes)
slotdelay       = vars+15       ; five bytes
fruitylo        = vars+20       ; fraction of the row (five bytes)
fruity          = vars+25       ; row (five bytes)
fruitcol        = vars+30       ; column 0 to 35 (five bytes)
fruittype       = vars+35       ; five bytes
varslen         = 40

; --- variables that live longer than one game ---
lives           = $0370
level           = $0371
basketlo        = $0372
baskethi        = $0373
hiscore         = $0374         ; three bytes BCD
seed          = $0377
seedhi        = $0378
msbmask         = $0379
framecount      = $037a
musicpos        = $037b
musicwait       = $037c
musicon         = $037d
points          = $037e
titlecol        = $037f

; ---------------------------------------------------------------------------
; BASIC line: 10 SYS 2064
; ---------------------------------------------------------------------------
                * = $0801
                .word basicend
                .word 10
                .byte $9e
                .text "2064"
                .byte 0
basicend        .word 0

                * = $0810
; ---------------------------------------------------------------------------
; Start: machine set-up, runs once
; ---------------------------------------------------------------------------
start           sei
                ldx #$ff
                txs
                lda #0
                sta hiscore
                sta hiscore+1
                sta hiscore+2
                sta framecount
                sta musicpos
                sta musicon
                sta frameflag
                lda #1
                sta musicwait
                lda #$a7
                sta seed
                lda #$39
                sta seedhi

                jsr initsound
                jsr initirq
                cli

; ---------------------------------------------------------------------------
; Outer loop: title, game, game over
; ---------------------------------------------------------------------------
restart         jsr titlescreen
                jsr newgame

gameloop        jsr waitframe
                jsr flashborder
                jsr movebasket
                jsr movefruits
                jsr placebasket
                jsr placefruits
                jsr checkcatch
                jsr showstatus
                lda lives
                bne gameloop

                jsr gameover
                jmp restart

; ---------------------------------------------------------------------------
; Interrupts. The raster interrupt gives the frame rhythm of the game, the
; timer of CIA 1 the tempo of the music (independent of the frame rate).
; ---------------------------------------------------------------------------
initirq         lda #<irq
                sta irqvec
                lda #>irq
                sta irqvec+1
                lda #250
                sta raster
                lda vicctrl
                and #$7f
                sta vicctrl
                lda #$01
                sta vicirqen
                sta vicirq
                rts

irq             lda vicirq
                and #$01
                beq irqtimer
                sta vicirq
                lda #1
                sta frameflag
                inc framecount
                jsr playeffect
irqtimer        lda ciaicr
                and #$01
                beq irqdone
                jsr playmusic
irqdone         jmp irqend

waitframe       lda frameflag
                beq waitframe
                lda #0
                sta frameflag
                rts

; ---------------------------------------------------------------------------
; Title screen: waits for the fire button
; ---------------------------------------------------------------------------
titlescreen     lda #0
                sta sprenable
                sta musicon
                sta border
                sta paper
                jsr clearscreen
                ldx #0
titletext       lda txttitle,x
                beq titletext2
                and #$3f
                sta screen+5*40+13,x
                lda #7
                sta colram+5*40+13,x
                inx
                bne titletext
titletext2      ldx #0
titleline       lda txtrules1,x
                beq titleline2
                and #$3f
                sta screen+10*40+6,x
                lda #5
                sta colram+10*40+6,x
                inx
                bne titleline
titleline2      ldx #0
titleline3      lda txtrules2,x
                beq titlefire
                and #$3f
                sta screen+12*40+6,x
                lda #10
                sta colram+12*40+6,x
                inx
                bne titleline3
titlefire       ldx #0
titlefire2      lda txtfire,x
                beq titlehigh
                and #$3f
                sta screen+18*40+10,x
                inx
                bne titlefire2
titlehigh       ldx #0
titlehigh2      lda txthigh,x
                beq titlehigh3
                and #$3f
                sta screen+21*40+12,x
                lda #15
                sta colram+21*40+12,x
                inx
                bne titlehigh2
titlehigh3      lda #<(screen+21*40+23)
                sta ptr
                lda #>(screen+21*40+23)
                sta ptrhi
                ldx #2
titlehigh4      lda hiscore,x
                jsr printbcd
                dex
                bpl titlehigh4
                lda #15
                ldx #5
titlehigh5      sta colram+21*40+23,x
                dex
                bpl titlehigh5

; Wait until fire is released, then until it is pressed.
titlerelease    jsr titleframe
                lda joy2
                and #$10
                beq titlerelease
titlewait       jsr titleframe
                lda joy2
                and #$10
                bne titlewait
                lda framecount          ; the moment of the start varies the game
                eor seed
                bne titleseed
                lda #$5b
titleseed       sta seed
                rts

; One frame of the title: colour cycle of the fire line
titleframe      jsr waitframe
                lda framecount
                lsr a
                lsr a
                and #$07
                tax
                lda titlecolours,x
                ldx #19
titleframe2     sta colram+18*40+10,x
                dex
                bpl titleframe2
                rts

; ---------------------------------------------------------------------------
; New game: clears the variables, draws the orchard
; ---------------------------------------------------------------------------
newgame         lda #0
                ldx #varslen-1
clearvars       sta vars,x
                dex
                bpl clearvars

                lda #3
                sta lives
                lda #1
                sta level
                lda #<172
                sta basketlo
                lda #>172
                sta baskethi

; The slots start one after the other.
                ldx #fruits-1
newslots        lda startdelay,x
                sta slotdelay,x
                dex
                bpl newslots

                jsr clearscreen
                jsr drawscene
                jsr drawstatus
                jsr initsprites
                lda #0
                sta musicpos
                lda #1
                sta musicwait
                sta musicon
                rts

clearscreen     ldx #0
clearscreen2    lda #$20
                sta screen,x
                sta screen+$100,x
                sta screen+$200,x
                sta screen+$2e8,x
                lda #1
                sta colram,x
                sta colram+$100,x
                sta colram+$200,x
                sta colram+$2e8,x
                inx
                bne clearscreen2
                rts

; Sky, two trees and the ground
drawscene       lda #6
                sta border
                lda #0
                sta paper
                ldx #39
drawground      lda #$66
                sta screen+23*40,x
                sta screen+24*40,x
                lda #5
                sta colram+23*40,x
                lda #9
                sta colram+24*40,x
                dex
                bpl drawground

                lda #2                  ; left tree at column 2
                jsr drawtree
                lda #30                 ; right tree at column 30
                jsr drawtree
                rts

; Draws a tree. A: column of its left edge
drawtree        sta tmp
                ldx #0
drawtreerow     lda treerowlo,x
                clc
                adc tmp
                sta ptr
                lda treerowhi,x
                adc #0
                sta ptrhi
                ldy #0
drawtreechar    lda treewidth,x
                sta tmp2
                cpy tmp2
                bcs drawtreenext
                lda treechar,x
                sta (ptr),y
                lda ptrhi               ; same place in the colour RAM
                pha
                clc
                adc #$d4
                sta ptrhi
                lda treecolour,x
                sta (ptr),y
                pla
                sta ptrhi
                iny
                bne drawtreechar
drawtreenext    inx
                cpx #8
                bne drawtreerow
                rts

; ---------------------------------------------------------------------------
; Sprites
; ---------------------------------------------------------------------------
initsprites     lda #0
                sta sprmulti
                sta sprexpx
                sta sprexpy
                sta sprprio
                sta vicxmsb
                ldx #15
hidesprites     sta vicx,x
                dex
                bpl hidesprites
                lda #sprbasket
                sta sprptr
                lda #8
                sta sprcol
                lda #$3f
                sta sprenable
                rts

; ---------------------------------------------------------------------------
; Basket: two pixels per frame, over the whole width of the screen
; ---------------------------------------------------------------------------
movebasket      lda joy2
                and #$04
                bne notleft
                lda basketlo
                sec
                sbc #2
                sta basketlo
                lda baskethi
                sbc #0
                sta baskethi
                bne walking             ; right of column 255: no limit check
                lda basketlo
                cmp #minx
                bcs walking
                lda #minx
                sta basketlo
                bne walking

notleft         lda joy2
                and #$08
                bne standing
                lda basketlo
                clc
                adc #2
                sta basketlo
                lda baskethi
                adc #0
                sta baskethi
                beq walking
                lda basketlo
                cmp #maxxlo
                bcc walking
                lda #maxxlo
                sta basketlo

walking         inc walkanim
                rts

standing        lda #0
                sta walkanim
                rts

placebasket     lda basketlo
                sta vicx
                lda vicxmsb
                and #$fe
                ora baskethi
                sta vicxmsb
                lda #baskety
                sta vicy
                lda walkanim            ; the basket swings while it moves
                lsr a
                lsr a
                lsr a
                and #$01
                clc
                adc #sprbasket
                sta sprptr
                rts

; ---------------------------------------------------------------------------
; Fruit: each slot waits for its delay, then its fruit falls to the ground
; ---------------------------------------------------------------------------
movefruits      ldx #fruits-1
moveslot        lda slotstate,x
                bne moveslotfall

                txa                     ; level 1 has three slots, 2 four, 3 five
                sec
                sbc #2
                cmp level
                bcc moveslotwait
                txa
                cmp #3
                bcs moveslotnext
moveslotwait    lda slotdelay,x
                beq moveslotspawn
                dec slotdelay,x
                jmp moveslotnext
moveslotspawn   jsr spawnfruit
                jmp moveslotnext

moveslotfall    lda fruitylo,x          ; speed = 1 pixel + speedextra/256
                clc
                adc speedextra
                sta fruitylo,x
                lda fruity,x
                adc #1
                sta fruity,x
                cmp #groundy
                bcc moveslotnext

                lda fruittype,x         ; a ripe fruit on the ground ends the combo
                cmp #typerotten
                beq moveslotend
                lda #0
                sta combo
moveslotend     jsr endslot

moveslotnext    dex
                bpl moveslot
                rts

; New fruit in slot X
spawnfruit      lda #1
                sta slotstate,x
                lda #starty
                sta fruity,x
                lda #0
                sta fruitylo,x
spawncolumn     jsr nextrandom
                and #$3f
                cmp #36
                bcs spawncolumn
                sta fruitcol,x
                jsr nextrandom
                lsr a
                lsr a
                lsr a
                and #$07
                tay
                lda typetable,y
                sta fruittype,x
                rts

; Slot X is free again; the next fruit comes after a random time
endslot         lda #0
                sta slotstate,x
                sta fruity,x
                jsr nextrandom
                and #$1f
                clc
                adc #10
                sta slotdelay,x
                rts

; Sixteen bit shift register. Result in A, X and Y are kept
nextrandom      lda seedhi
                lsr a
                lda seed
                ror a
                eor seedhi
                sta seedhi
                ror a
                eor seed
                sta seed
                eor seedhi
                sta seedhi
                rts

; X position of the fruit in slot X: tmp = low byte, tmp2 = high byte.
; Column 0 is at sprite position 32.
fruitx          lda #0
                sta tmp2
                lda fruitcol,x
                asl a
                asl a
                asl a
                rol tmp2
                sta tmp
                lda tmp
                clc
                adc #32
                sta tmp
                lda tmp2
                adc #0
                sta tmp2
                rts

; Copies the slots to sprites 1 to 5
placefruits     ldx #fruits-1
placeslot       jsr fruitx
                lda fruittype,x
                tay
                lda typesprite,y
                sta sprptr+1,x
                lda typecolour,y
                sta sprcol+1,x
                lda slotmask,x
                sta msbmask
                txa
                asl a
                tay
                lda fruity,x
                sta vicy+2,y
                lda tmp
                sta vicx+2,y
                lda tmp2
                beq placelow
                lda vicxmsb
                ora msbmask
                sta vicxmsb
                jmp placenext
placelow        lda msbmask
                eor #$ff
                and vicxmsb
                sta vicxmsb
placenext       dex
                bpl placeslot
                rts

; ---------------------------------------------------------------------------
; Catch: a falling fruit at the height of the basket, less than 16 pixels away
; ---------------------------------------------------------------------------
checkcatch      ldx #fruits-1
checkslot       lda slotstate,x
                beq checknext
                lda fruity,x
                cmp #baskety-14
                bcc checknext
                cmp #baskety+4
                bcs checknext

                jsr fruitx
                lda tmp                 ; distance = fruit - basket
                sec
                sbc basketlo
                sta tmp
                lda tmp2
                sbc baskethi
                beq checkright
                cmp #$ff                ; fruit is left of the basket
                bne checknext
                lda tmp
                cmp #$f1
                bcc checknext
                bcs caught
checkright      lda tmp
                cmp #16
                bcs checknext

caught          jsr catchfruit
checknext       dex
                bpl checkslot
                rts

; The fruit in slot X is in the basket
catchfruit      lda fruittype,x
                cmp #typerotten
                beq catchrotten
                tay
                lda typepoints,y
                sta points
                jsr endslot
                jsr addscore
                inc combo
                lda #1
                jsr starteffect

                inc catches
                lda catches
                cmp #catches_per_level
                bcc catchdone
                lda #0
                sta catches
                lda level
                cmp #maxlevel
                bcs catchdone
                inc level
                lda speedextra
                clc
                adc #speedstep
                sta speedextra
                lda #3
                jsr starteffect
catchdone       rts

catchrotten     jsr endslot
                dec lives
                lda #0
                sta combo
                lda #20
                sta shake
                lda #2
                jsr starteffect
                rts

; ---------------------------------------------------------------------------
; Score: adds the BCD byte in points (10 to 99)
; ---------------------------------------------------------------------------
addscore        sed
                lda score
                clc
                adc points
                sta score
                lda score+1
                adc #0
                sta score+1
                lda score+2
                adc #0
                sta score+2
                cld
                rts

; ---------------------------------------------------------------------------
; Status line
; ---------------------------------------------------------------------------
drawstatus      ldx #0
drawstatus2     lda txtstatus,x
                beq drawstatus3
                and #$3f
                sta screen,x
                lda #15
                sta colram,x
                inx
                bne drawstatus2
drawstatus3     lda #<(screen+16)
                sta ptr
                lda #>(screen+16)
                sta ptrhi
                ldx #2
drawstatus4     lda hiscore,x
                jsr printbcd
                dex
                bpl drawstatus4
                rts

showstatus      lda #<(screen+6)
                sta ptr
                lda #>(screen+6)
                sta ptrhi
                ldx #2
showscore       lda score,x
                jsr printbcd
                dex
                bpl showscore
                lda lives
                ora #$30
                sta screen+29
                lda level
                ora #$30
                sta screen+37
                rts

; Prints the BCD byte in A as two digits at ptr and moves ptr on. Keeps X
printbcd        pha
                lsr a
                lsr a
                lsr a
                lsr a
                ora #$30
                ldy #0
                sta (ptr),y
                pla
                and #$0f
                ora #$30
                iny
                sta (ptr),y
                lda ptr
                clc
                adc #2
                sta ptr
                bcc printbcd2
                inc ptrhi
printbcd2       rts

; Red border after a rotten fruit
flashborder     lda shake
                beq flashoff
                dec shake
                and #$04
                beq flashoff
                lda #2
                sta border
                rts
flashoff        lda #6
                sta border
                rts

; ---------------------------------------------------------------------------
; Game over: keeps the high score, waits, then back to the title
; ---------------------------------------------------------------------------
gameover        lda #0
                sta musicon
                sta sprenable
                lda #6
                sta border
                ldx #0
gameover2       lda txtover,x
                beq gameover3
                and #$3f
                sta screen+12*40+15,x
                lda #1
                sta colram+12*40+15,x
                inx
                bne gameover2

gameover3       ldx #2                  ; score > high score?
comparehigh     lda score,x
                cmp hiscore,x
                bcc gameoverwait
                bne newhigh
                dex
                bpl comparehigh
                bmi gameoverwait
newhigh         ldx #2
newhigh2        lda score,x
                sta hiscore,x
                dex
                bpl newhigh2

gameoverwait    ldy #100
gameoverwait2   jsr waitframe
                dey
                bne gameoverwait2
                rts

; ---------------------------------------------------------------------------
; Sound. Voice 1: melody, voice 2: bass, voice 3: effects
; ---------------------------------------------------------------------------
initsound       ldx #$18
                lda #0
initsound2      sta sid,x
                dex
                bpl initsound2
                lda #$0f
                sta sid+24
                lda #$09
                sta sid+5
                lda #$00
                sta sid+6
                lda #$0a
                sta sid+12
                lda #$00
                sta sid+13
                lda #$08
                sta sid+3
                sta sid+10
                rts

; Music player, called by the CIA timer about sixty times per second.
; Each step of the tune has a melody note and a bass note (0: no new note).
playmusic       lda musicon
                bne playmusic2
                lda #0
                sta sid+4
                sta sid+11
                rts
playmusic2      dec musicwait
                beq playstep
                rts
playstep        lda #7
                sta musicwait
                lda #<tune
                sta mptr
                lda #>tune
                sta mptrhi
                lda musicpos
                asl a
                tay
                lda (mptr),y            ; melody
                beq playbass
                sta mtmp
                lda #$10
                sta sid+4
                ldx mtmp
                lda notelo,x
                sta sid
                lda notehi,x
                sta sid+1
                lda #$11
                sta sid+4
playbass        iny
                lda (mptr),y            ; bass
                beq playnext
                sta mtmp
                lda #$20
                sta sid+11
                ldx mtmp
                lda notelo,x
                sta sid+7
                lda notehi,x
                sta sid+8
                lda #$21
                sta sid+11
playnext        ldx musicpos
                inx
                cpx #tunesteps
                bcc playnext2
                ldx #0
playnext2       stx musicpos

; The volume gives an accent on every fourth step
                txa
                and #$03
                beq playaccent
                lda #$0c
                bne playvolume
playaccent      lda #$0f
playvolume      sta sid+24
                rts

; Starts effect A (1 catch, 2 rotten, 3 next level). Keeps X
starteffect     sta sfxkind
                tay
                lda effectlength,y
                sta sfxtimer
                rts

; One frame of the running effect, called by the raster interrupt
playeffect      lda sfxtimer
                beq effectoff
                dec sfxtimer
                ldy sfxkind
                lda effectad,y
                sta sid+19
                lda effectsr,y
                sta sid+20
                lda sfxtimer
                asl a
                asl a
                eor effectpitch,y
                sta sid+15
                lda #0
                sta sid+14
                lda effectwave,y
                sta sid+18
                rts
effectoff       lda #0
                sta sid+18
                rts

; ---------------------------------------------------------------------------
; Tables
; ---------------------------------------------------------------------------
slotmask        .byte $02,$04,$08,$10,$20
startdelay      .byte 10,60,110,40,90

; Eight equally frequent results: three apples, two pears, one plum, two rotten
typetable       .byte typeapple,typerotten,typepear,typeapple
                .byte typeplum,typeapple,typerotten,typepear
typesprite      .byte sprapple,sprpear,sprplum,sprrotten
typecolour      .byte 2,5,4,9
typepoints      .byte $10,$20,$30,$00

effectlength    .byte 0,8,24,20
effectad        .byte 0,$08,$0a,$09
effectsr        .byte 0,$00,$80,$40
effectpitch     .byte 0,$30,$08,$44
effectwave      .byte 0,$11,$81,$21

titlecolours    .byte 11,12,15,1,1,15,12,11

treerowlo       .byte <(screen+3*40+2),<(screen+4*40+1),<(screen+5*40)
                .byte <(screen+6*40),<(screen+7*40+1),<(screen+8*40+3)
                .byte <(screen+9*40+3),<(screen+10*40+3)
treerowhi       .byte >(screen+3*40+2),>(screen+4*40+1),>(screen+5*40)
                .byte >(screen+6*40),>(screen+7*40+1),>(screen+8*40+3)
                .byte >(screen+9*40+3),>(screen+10*40+3)
treewidth       .byte 4,6,8,8,6,2,2,2
treechar        .byte $66,$66,$66,$66,$66,$a0,$a0,$a0
treecolour      .byte 5,5,13,5,5,9,9,9

; Frequencies of the notes C-2 to B-5 (PAL), entry 0 is not used
notelo          .byte 0
                .byte $5a,$9c,$e2,$2d,$7b,$cf,$27,$85,$e8,$51,$c1,$37
                .byte $b4,$38,$c4,$59,$f7,$9d,$4e,$0a,$d0,$a2,$81,$6d
                .byte $67,$70,$89,$b2,$ed,$3b,$9c,$13,$a0,$45,$02,$da
                .byte $ce,$e0,$11,$64,$da,$76,$39,$26,$40,$89,$04,$b4
notehi          .byte 0
                .byte $04,$04,$04,$05,$05,$05,$06,$06,$06,$07,$07,$08
                .byte $08,$09,$09,$0a,$0a,$0b,$0c,$0d,$0d,$0e,$0f,$10
                .byte $11,$12,$13,$14,$15,$17,$18,$1a,$1b,$1d,$1f,$20
                .byte $22,$24,$27,$29,$2b,$2e,$31,$34,$37,$3a,$3e,$41

; The tune: melody, bass
tunesteps       = 64
tune            .byte 25,1, 0,0, 29,13, 0,0, 32,1, 29,0, 25,13, 0,0
                .byte 27,8, 0,0, 31,20, 0,0, 34,8, 31,0, 27,20, 0,0
                .byte 29,10, 0,0, 32,22, 0,0, 37,10, 32,0, 29,22, 0,0
                .byte 30,6, 29,0, 27,18, 25,0, 24,8, 0,0, 27,20, 0,0
                .byte 25,1, 0,0, 29,13, 0,0, 32,1, 29,0, 25,13, 0,0
                .byte 27,8, 29,0, 31,20, 32,0, 34,8, 31,0, 27,20, 0,0
                .byte 37,10, 36,0, 34,22, 32,0, 30,6, 29,0, 27,18, 0,0
                .byte 25,1, 0,0, 24,8, 0,0, 25,1, 0,0, 0,13, 0,0

txttitle        .text "O R C H A R D"
                .byte 0
txtrules1       .text "CATCH APPLES, PEARS AND PLUMS"
                .byte 0
txtrules2       .text "BEWARE OF THE ROTTEN FRUIT"
                .byte 0
txtfire         .text "PRESS FIRE TO START!"
                .byte 0
txthigh         .text "HIGH SCORE"
                .byte 0
txtstatus       .text "SCORE 000000 HI 000000 LIVES 3 LEVEL 1"
                .byte 0
txtover         .text "GAME OVER"
                .byte 0

; ---------------------------------------------------------------------------
; Sprite shapes
; ---------------------------------------------------------------------------
sprbasket       = sprites/64
sprapple        = sprbasket+2
sprpear         = sprbasket+3
sprplum         = sprbasket+4
sprrotten       = sprbasket+5

                * = $2000
sprites
; basket 1
                .byte %00000000,%00000000,%00000000
                .byte %00000111,%11111111,%11100000
                .byte %00011000,%00000000,%00011000
                .byte %00100000,%00000000,%00000100
                .byte %01000000,%00000000,%00000010
                .byte %01000000,%00000000,%00000010
                .byte %11111111,%11111111,%11111111
                .byte %11111111,%11111111,%11111111
                .byte %01101101,%10110110,%11011010
                .byte %01101101,%10110110,%11011010
                .byte %01111111,%11111111,%11111110
                .byte %00110110,%11011011,%01101100
                .byte %00110110,%11011011,%01101100
                .byte %00111111,%11111111,%11111100
                .byte %00011011,%01101101,%10111000
                .byte %00011011,%01101101,%10111000
                .byte %00011111,%11111111,%11111000
                .byte %00001111,%11111111,%11110000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte 0
; basket 2
                .byte %00000000,%00000000,%00000000
                .byte %00001111,%11111111,%11000000
                .byte %00110000,%00000000,%00110000
                .byte %01000000,%00000000,%00001000
                .byte %01000000,%00000000,%00000100
                .byte %01000000,%00000000,%00000010
                .byte %11111111,%11111111,%11111111
                .byte %11111111,%11111111,%11111111
                .byte %01011011,%01101101,%10110110
                .byte %01011011,%01101101,%10110110
                .byte %01111111,%11111111,%11111110
                .byte %00101101,%10110110,%11011100
                .byte %00101101,%10110110,%11011100
                .byte %00111111,%11111111,%11111100
                .byte %00010110,%11011011,%01101000
                .byte %00010110,%11011011,%01101000
                .byte %00011111,%11111111,%11111000
                .byte %00001111,%11111111,%11110000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte 0
; apple
                .byte %00000000,%00000110,%00000000
                .byte %00000000,%00001100,%00000000
                .byte %00000000,%00011000,%00000000
                .byte %00000011,%11011011,%11000000
                .byte %00001111,%11111111,%11110000
                .byte %00011111,%11111111,%11111000
                .byte %00011001,%11111111,%11111000
                .byte %00110011,%11111111,%11111100
                .byte %00110111,%11111111,%11111100
                .byte %00111111,%11111111,%11111100
                .byte %00111111,%11111111,%11111100
                .byte %00111111,%11111111,%11111100
                .byte %00111111,%11111111,%11111100
                .byte %00011111,%11111111,%11111000
                .byte %00011111,%11111111,%11111000
                .byte %00001111,%11111111,%11110000
                .byte %00000111,%11111111,%11100000
                .byte %00000011,%11100111,%11000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte 0
; pear
                .byte %00000000,%00011000,%00000000
                .byte %00000000,%00110000,%00000000
                .byte %00000000,%01111000,%00000000
                .byte %00000000,%11111100,%00000000
                .byte %00000001,%11111110,%00000000
                .byte %00000001,%11111110,%00000000
                .byte %00000001,%11111110,%00000000
                .byte %00000011,%11111111,%00000000
                .byte %00000111,%11111111,%10000000
                .byte %00001111,%11111111,%11000000
                .byte %00011111,%11111111,%11100000
                .byte %00011111,%11111111,%11100000
                .byte %00111111,%11111111,%11110000
                .byte %00111111,%11111111,%11110000
                .byte %00111111,%11111111,%11110000
                .byte %00011111,%11111111,%11100000
                .byte %00001111,%11111111,%11000000
                .byte %00000111,%11111111,%10000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte 0
; plum
                .byte %00000000,%00110000,%00000000
                .byte %00000000,%01100000,%00000000
                .byte %00000001,%11111110,%00000000
                .byte %00000111,%11111111,%10000000
                .byte %00001111,%11111111,%11000000
                .byte %00011100,%11111111,%11100000
                .byte %00011001,%11111111,%11100000
                .byte %00111011,%11111111,%11110000
                .byte %00111111,%11111111,%11110000
                .byte %00111111,%11111111,%11110000
                .byte %00111111,%11111111,%11110000
                .byte %00011111,%11111111,%11100000
                .byte %00011111,%11111111,%11100000
                .byte %00001111,%11111111,%11000000
                .byte %00000111,%11111111,%10000000
                .byte %00000001,%11111110,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte 0
; rotten fruit
                .byte %00000000,%00000100,%00000000
                .byte %00000000,%00001000,%00000000
                .byte %00000000,%00011000,%00000000
                .byte %00000011,%11011001,%11000000
                .byte %00001101,%11111111,%10110000
                .byte %00011111,%10011111,%11111000
                .byte %00010011,%11111100,%11111000
                .byte %00110011,%11111100,%11101100
                .byte %00111111,%10111111,%11111100
                .byte %00111011,%11111111,%10011100
                .byte %00111111,%11100111,%10011100
                .byte %00101111,%11100111,%11111100
                .byte %00111110,%11111111,%11011100
                .byte %00011111,%11111011,%11111000
                .byte %00011011,%11111111,%01111000
                .byte %00001111,%10011111,%11110000
                .byte %00000111,%11111101,%11100000
                .byte %00000011,%01100111,%10000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte %00000000,%00000000,%00000000
                .byte 0
