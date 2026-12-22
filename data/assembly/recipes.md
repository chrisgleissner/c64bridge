# Assembly Recipes: Text Input, Numbers, Memory, Strings

Routines for tools, text adventures and other programs without a game loop. Each block runs with `upload_run_asm` and assembles unchanged with 64tass. <!-- A:GDEV-804 -->
They use the zero-page bytes `$FB-$FE`, which BASIC and the KERNAL leave free. Text is upper-case PETSCII and ends with a 0 byte.

Elsewhere: files `c64://drive/spec#files-in-a-program`; joystick, single keys, raster interrupts, music and random numbers `c64://gamedev/techniques`.

## Read a line of text from the keyboard

The KERNAL screen editor does the work: the cursor blinks, DEL and the cursor keys edit, RETURN ends the line. A prompt printed before the call, on the same line, is not part of the result. <!-- A:KRN-034 -->

```asm
; X = length; at most 38 characters are kept
input:  ldx #0
key:    jsr $ffcf           ; CHRIN: waits for RETURN once, then returns the line character by character
        cmp #13
        beq entered
        cpx #38
        bcs key
        sta buffer,x
        inx
        bne key
entered: lda #0
        sta buffer,x
        lda #13
        jmp $ffd2           ; CHROUT: next screen line
buffer: .fill 39, 0
```

It needs the KERNAL keyboard interrupt. With your own interrupts or display, read single keys with `GETIN` (`$FFE4`; 0 = no key) in your main loop and build the line yourself.

## Print a string and a number

`$BDCD` (BASIC ROM) prints A*256+X, 0 to 65535, in decimal without leading spaces. <!-- A:BAS-074 -->

```asm
        lda #<text
        ldy #>text
        jsr print
        ldx #<score
        lda #>score
        jmp $bdcd
; A/Y = address of the text, at most 255 characters
print:  sta $fb
        sty $fc
        ldy #0
shown:  lda ($fb),y
        beq printed
        jsr $ffd2           ; CHROUT
        iny
        bne shown
printed: rts
text:   .text "SCORE: "
        .byte 0
score = 12345
```

## Clear or fill the screen

`lda #147`, `jsr $ffd2` clears it. To fill it with another character:

```asm
        lda #$66            ; screen code
fill:   ldx #250            ; 4 x 250 = 1000 bytes; the sprite pointers behind them stay
cells:  sta $0400-1,x
        sta $0400+249,x
        sta $0400+499,x
        sta $0400+749,x
        dex
        bne cells
        rts
```

## Copy more than 256 bytes

If the areas overlap, the destination must be below the source. <!-- A:GDEV-805 -->

```asm
copy:   lda #<source
        sta $fb
        lda #>source
        sta $fc
        lda #<target
        sta $fd
        lda #>target
        sta $fe
        ldy #0
        ldx #>size          ; whole pages
        beq tail
page:   lda ($fb),y
        sta ($fd),y
        iny
        bne page
        inc $fc
        inc $fe
        dex
        bne page
tail:   cpy #<size          ; the rest
        beq copied
        lda ($fb),y
        sta ($fd),y
        iny
        bne tail
copied: rts
source = $a000
target = $c000
size = 2100
```

## Compare two strings

```asm
        lda #<one
        sta $fb
        lda #>one
        sta $fc
        lda #<two
        sta $fd
        lda #>two
        sta $fe
; ($fb) and ($fd): Z=1 equal; otherwise C=0 when the first comes earlier in the alphabet
compare: ldy #0
letter: lda ($fb),y
        cmp ($fd),y
        bne differ
        iny
        cmp #0
        bne letter
differ: rts
one:    .text "LAMP"
        .byte 0
two:    .text "LAMPS"
        .byte 0
```

## Two-word commands (text adventure parser)

Turns a line such as `GET LAMP` into two numbers for a jump table. In the word table a number with bit 7 set ends each word; words with the same number are synonyms. The table takes at most 255 bytes. <!-- A:GDEV-806 -->

```asm
; buffer = the line from "Read a line of text"; verb and noun = number, 0 = missing or unknown
parse:  ldx #0
        jsr word
        sta verb
        jsr word
        sta noun
        rts
word:   lda buffer,x        ; skip spaces
        cmp #32
        bne found
        inx
        bne word
found:  stx start
        ldy #0
try:    ldx start
same:   lda words,y
        beq unknown         ; end of the table
        bmi ends            ; end of the table word: the typed word must end too
        cmp buffer,x
        bne skip
        iny
        inx
        bne same
ends:   lda buffer,x
        beq match
        cmp #32
        beq match
skip:   lda words,y         ; go to the next word of the table
        iny
        cmp #$80
        bcc skip
        bcs try
match:  lda words,y
        and #$7f
        rts
unknown: lda buffer,x       ; step over the typed word
        beq none
        cmp #32
        beq none
        inx
        bne unknown
none:   lda #0
        rts
start:  .byte 0
verb:   .byte 0
noun:   .byte 0
words:  .text "GO"
        .byte $81
        .text "TAKE"
        .byte $82
        .text "GET"
        .byte $82
        .text "NORTH"
        .byte $90
        .text "LAMP"
        .byte $91
        .byte 0
```
