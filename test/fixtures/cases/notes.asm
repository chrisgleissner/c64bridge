; A small program with a menu, typed input and one file on disk, for the cases of run_and_check. Not an example of how to
; write a program: it exists to be tested.
*=$0801
  .byte $0b, $08, $0a, $00, $9e, $32, $30, $36, $31, $00, $00, $00
*=$080d
start:
  lda #0
  sta count
menu:
  ldx #<menutext
  ldy #>menutext
  jsr print
ask:
  jsr getkey
  cmp #$31
  beq add
  cmp #$32
  beq list
  cmp #$34
  beq reload
  cmp #$33
  bne ask
  jmp save
reload:
  jmp load

getkey:
  jsr $ffe4
  beq getkey
  rts

; --- a note of up to 20 characters
add:
  lda count
  cmp #5
  bne room
  ldx #<fulltext
  ldy #>fulltext
  jsr print
  jmp menu
room:
  ldx #<notetext
  ldy #>notetext
  jsr print
  lda count
  jsr point
  ldy #0
type:
  sty place
  jsr getkey
  ldy place
  cmp #13
  beq typed
  cpy #20
  beq type
  sta ($fb),y
  iny
  jsr $ffd2
  jmp type
typed:
  lda #0
  sta ($fb),y
  inc count
  ldx #<addedtext
  ldy #>addedtext
  jsr print
  lda #0
  sta $c6
  jmp menu

; --- the notes, one on each line
list:
  lda #0
  sta index
nextnote:
  lda index
  cmp count
  beq listed
  jsr point
  lda #13
  jsr $ffd2
  ldy #0
character:
  lda ($fb),y
  beq noteend
  jsr $ffd2
  iny
  bne character
noteend:
  inc index
  bne nextnote
listed:
  lda count
  ora #$30
  jsr $ffd2
  ldx #<listtext
  ldy #>listtext
  jsr print
  jmp menu

; --- the file NOTES
save:
  jsr openchannel
  bcs nodrive
  lda #<initialize
  ldx #1
  jsr command
  jsr status
  bne failed
  lda #<scratch
  ldx #scratchend-scratch
  jsr command
  lda #<writename
  ldx #writeend-writename
  jsr openfile
  jsr status
  bne failed
  ldx #2
  jsr $ffc9
  lda count
  jsr $ffd2
  ldy #0
bytes:
  lda notes,y
  jsr $ffd2
  iny
  cpy #105
  bne bytes
  jsr $ffcc
  lda #2
  jsr $ffc3
  jsr status
  bne failed
  ldx #<savedtext
  ldy #>savedtext
  jmp done
nodrive:
  ldx #<nodrivetext
  ldy #>nodrivetext
  jmp done
failed:
  ldx #<failtext
  ldy #>failtext
  jsr print
  ldx #<message
  ldy #>message
done:
  jsr print
  lda #2
  jsr $ffc3
  lda #15
  jsr $ffc3
  jsr $ffcc
  jmp menu

load:
  jsr openchannel
  bcs nodrive
  lda #<readname
  ldx #readend-readname
  jsr openfile
  jsr status
  bne failed
  ldx #2
  jsr $ffc6
  jsr $ffcf
  sta count
  ldy #0
take:
  jsr $ffcf
  sta notes,y
  iny
  cpy #105
  bne take
  jsr $ffcc
  ldx #<loadedtext
  ldy #>loadedtext
  jmp done

openchannel:
  lda #0
  sta $90
  lda #15
  ldx #8
  ldy #15
  jsr $ffba
  lda #0
  jsr $ffbd
  jsr $ffc0
  bcs without
  ldx #15
  jsr $ffc9
  bcs without
  lda $90
  bmi without
  jsr $ffcc
  clc
  rts
without:
  jsr $ffcc
  sec
  rts

; A: low byte of the text in the page of the names, X: length
command:
  stx place
  sta $fd
  lda #>scratch
  sta $fe
  ldx #15
  jsr $ffc9
  ldy #0
send:
  lda ($fd),y
  jsr $ffd2
  iny
  cpy place
  bne send
  jmp $ffcc

openfile:
  stx place
  sta $fd
  lda #2
  ldx #8
  ldy #2
  jsr $ffba
  lda place
  ldx $fd
  ldy #>scratch
  jsr $ffbd
  jmp $ffc0

; reads the message of the drive; Z is set when it is 00
status:
  ldx #15
  jsr $ffc6
  ldy #0
read:
  jsr $ffcf
  cmp #13
  beq readend2
  sta message,y
  iny
  cpy #38
  bne read
readend2:
  lda #0
  sta message,y
  jsr $ffcc
  lda message
  cmp #$30
  rts

point:
  sta place
  asl
  asl
  clc
  adc place
  asl
  asl
  clc
  adc place
  clc
  adc #<notes
  sta $fb
  lda #>notes
  adc #0
  sta $fc
  rts

print:
  stx $fd
  sty $fe
  ldy #0
letter:
  lda ($fd),y
  beq printed
  jsr $ffd2
  iny
  bne letter
printed:
  rts

menutext: .byte 13
  .text "1 ADD  2 LIST  3 SAVE  4 LOAD"
  .byte 13, 0
notetext: .text "NOTE: "
  .byte 0
addedtext: .byte 13
  .text "ADDED"
  .byte 13, 0
fulltext: .text "NO ROOM FOR MORE"
  .byte 13, 0
listtext: .text " NOTES"
  .byte 13, 0
savedtext: .text "SAVED"
  .byte 13, 0
loadedtext: .text "LOADED"
  .byte 13, 0
nodrivetext: .text "NO DRIVE"
  .byte 13, 0
failtext: .text "DISK ERROR "
  .byte 0
count: .byte 0
index: .byte 0
place: .byte 0
*=$0c00
scratch: .text "S:NOTES"
scratchend:
initialize: .text "I"
writename: .text "NOTES,S,W"
writeend:
readname: .text "NOTES,S,R"
readend:
message: !fill 40, 0
notes: !fill 105, 0
