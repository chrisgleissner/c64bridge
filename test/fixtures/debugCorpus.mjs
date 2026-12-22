// Programs for c64_debug diagnose, from two reviews of the debugger: correct ones that use a trick or an unusual but
// valid technique, and faulty ones with the text that must name the mistake. test/debuggerCorpus.test.mjs runs them.
export const CORRECT = {
  slowtick: `*=$c000
start: sei
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 cli
main: lda flag
 beq main
 lda #0
 sta flag
 inc $0400
 jmp main
irq: dec cnt
 bne done
 lda #50
 sta cnt
 lda #1
 sta flag
done: jmp $ea31
cnt: !byte 50
flag: !byte 0`,
  pushloop: `*=$c000
start: sei
main: lda #$fb
w: cmp $d012
 bne w
 ldx #15
save: lda buf,x
 pha
 dex
 bpl save
 ldx #15
work: inc buf,x
 dex
 bpl work
 ldx #0
rest: pla
 sta buf,x
 inx
 cpx #16
 bne rest
 ldy #5
d2: ldx #0
d1: dex
 bne d1
 dey
 bne d2
 jmp main
buf: !fill 16,0`,
  recursion: `*=$c000
start: sei
main: lda #24
 jsr rec
 inc $0400
 jmp main
rec: beq out
 pha
 sec
 sbc #1
 jsr rec
 pla
 clc
 adc total
 sta total
out: rts
total: !byte 0`,
  illegal: `*=$c000
start: sei
main: ldx #40
 stx ctr
loop: lda #0
 dcp ctr
 bne loop
 lda val
 cmp #200
 isc val
 lax val
 sax $0400
 lda #$ff
 axs #4
 txa
 cmp #10
 lda #$7f
 dcp val2
 sbc #1
 sta $0401
 jmp main
ctr: !byte 0
val: !byte 0
val2: !byte 9`,
  inline: `*=$c000
start: cli
main: jsr print
 !byte 8,9,0
 jsr print
 !byte 19,8,15,18,20,0
 jmp main
print: pla
 sta $fb
 pla
 sta $fc
 ldy #1
p1: lda ($fb),y
 beq p2
 sta $0400,y
 iny
 bne p1
p2: tya
 clc
 adc $fb
 tax
 lda $fc
 adc #0
 pha
 txa
 pha
 rts`,
  nmi: `*=$c000
start: sei
 lda #<nmi
 sta $0318
 lda #>nmi
 sta $0319
 lda #0
 sta $dd0e
 lda #<4999
 sta $dd04
 lda #>4999
 sta $dd05
 lda #$81
 sta $dd0d
 lda #$11
 sta $dd0e
 cli
main: inc $0400
 jmp main
nmi: pha
 lda $dd0d
 inc ticks
 inc $d020
 pla
 rti
ticks: !byte 0`,
  chain: `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #$35
 sta $01
 lda #<irq1
 sta $fffe
 lda #>irq1
 sta $ffff
 lda #<rtinmi
 sta $fffa
 lda #>rtinmi
 sta $fffb
 lda #50
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #1
 sta $d01a
 lda #$ff
 sta $d019
 cli
main: jmp main
irq1: pha
 lda #2
 sta $d020
 lda #150
 sta $d012
 lda #<irq2
 sta $fffe
 asl $d019
 pla
 rti
irq2: pha
 lda #6
 sta $d020
 lda #50
 sta $d012
 lda #<irq1
 sta $fffe
 asl $d019
 pla
rtinmi: rti`,
  banked: `*=$c000
start: sei
main: lda #$33
 sta $01
 ldx #0
cp: lda $d000,x
 sta $3000,x
 inx
 bne cp
 lda $d800
 sta $3800
 lda #$37
 sta $01
 inc $d020
 jmp main`,
  stackblast: `*=$c000
start: sei
main: tsx
 stx savesp
 ldx #$3f
 txs
 ldy #64
bl: pla
 sta $d020
 dey
 bne bl
 ldx savesp
 txs
 jmp main
savesp: !byte 0`,
  const: `COLS = 40
LIVES = 3
SPEED = 2
SCREEN = $0400
MIDDLE = $0480
*=$c000
start: sei
main: ldx #0
cl: lda #32
 sta SCREEN,x
 inx
 bne cl
 lda #COLS
 sta $29
 lda $04
 sta $fb
 jmp main`,
  nmidriven: `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda #<nmi
 sta $0318
 lda #>nmi
 sta $0319
 lda #<4999
 sta $dd04
 lda #>4999
 sta $dd05
 lda #$81
 sta $dd0d
 lda #$11
 sta $dd0e
main: jmp main
nmi: pha
 lda $dd0d
 inc $d418
 pla
 rti`,
  print: `*=$c000
start: sei
main: ldx #0
ploop: lda text,x
 beq pdone
 sta $0400,x
 inx
 bne ploop
pdone: lda #1
 sta $d800
 jmp main
text: !text "HELLO",0`,
  wait_irqcounter: `*=$c000
start: cli
main: lda $a1
w: cmp $a1
 beq w
 inc $0400
 jmp main`,
  hud: `SCREEN = $0400
SCOREPOS = $0428
*=$c000
start: sei
main: ldx #0
 lda #32
cl: sta SCREEN,x
 sta SCREEN+$100,x
 sta SCREEN+$200,x
 sta SCREEN+$2e8,x
 inx
 bne cl
 lda #48
 sta SCOREPOS
 jmp main`,
  nmiTrick: `*=$0810
main: sei
 lda #<nmi
 sta $0318
 lda #>nmi
 sta $0319
 lda #0
 sta $dd0e
 sta $dd04
 sta $dd05
 lda #$81
 sta $dd0d
 lda #$01
 sta $dd0e
 cli
loop: lda $d012
 cmp #$80
 bne loop
 inc $d020
w: lda $d012
 cmp #$80
 beq w
 jmp loop
nmi: rti`,
  rasterChain: `*=$0810
main: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #1
 sta $d01a
 lda #100
 sta $d012
 lda #$1b
 sta $d011
 lda #<irq1
 sta $0314
 lda #>irq1
 sta $0315
 cli
loop: lda flag
 beq loop
 lda #0
 sta flag
 ldx count
 inx
 stx count
 cpx #50
 bne loop
 ldx #0
 stx count
 inc $0400
 jmp loop
irq1: lda #1
 sta $d020
 lda #150
 sta $d012
 lda #<irq2
 sta $0314
 lda #>irq2
 sta $0315
 asl $d019
 jmp $ea81
irq2: lda #0
 sta $d020
 lda #100
 sta $d012
 lda #<irq1
 sta $0314
 lda #>irq1
 sta $0315
 lda #1
 sta flag
 asl $d019
 jmp $ea31
flag: !byte 0
count: !byte 0`,
  recursion2: `*=$0810
main: lda #6
 jsr rec
 inc $0400
 jmp main
rec: sta n
 beq done
 pha
 sec
 sbc #1
 jsr rec
 pla
 clc
 adc total
 sta total
done: rts
n: !byte 0
total: !byte 0`,
  sprites: `*=$0810
main: sei
 ldx #62
 lda #$ff
f: sta $0340,x
 dex
 bpl f
 lda #$0340/64
 sta $07f8
 lda #1
 sta $d015
 lda #100
 sta $d000
 sta $d001
loop: lda #250
r: cmp $d012
 bne r
r2: cmp $d012
 beq r2
 lda $dc00
 lsr
 bcs nu
 dec $d001
nu: lsr
 bcs nd
 inc $d001
nd: lsr
 bcs nl
 dec $d000
nl: lsr
 bcs nr
 inc $d000
nr: jmp loop`,
  tables: `*=$0810
main: ldx #0
c1: lda msg,x
 beq e
 and #$3f
 sta $0400,x
 inx
 bne c1
e: ldy #0
ptr = $fb
 lda #<$2000
 sta ptr
 lda #>$2000
 sta ptr+1
 ldx #8
cl: lda #0
cl2: sta (ptr),y
 iny
 bne cl2
 inc ptr+1
 dex
 bne cl
m: ldx idx
 inx
 cpx #4
 bcc k
 ldx #0
k: stx idx
 lda jl,x
 sta v
 lda jh,x
 sta v+1
 jsr go
 jmp m
go: jmp (v)
a0: inc $d020
 rts
a1: dec $d021
 rts
jl: !byte <a0,<a1,<a0,<a1
jh: !byte >a0,>a1,>a0,>a1
v: !word 0
idx: !byte 0
msg: !text "HELLO"
 !byte 0`,
  bcd: `*=$0810
main: sed
 clc
 lda score
 adc #1
 sta score
 lda score+1
 adc #0
 sta score+1
 cld
 lda score
 pha
 lsr
 lsr
 lsr
 lsr
 ora #$30
 sta $0400
 pla
 and #$0f
 ora #$30
 sta $0401
 jsr delay
 jmp main
delay: ldx #20
d1: ldy #0
d2: dey
 bne d2
 dex
 bne d1
 rts
score: !byte 0,0`,
  kernalOff: `*=$0810
main: sei
 lda #$35
 sta $01
 lda #<irq
 sta $fffe
 lda #>irq
 sta $ffff
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #$1b
 sta $d011
 lda #50
 sta $d012
 lda #1
 sta $d01a
 cli
loop: jmp loop
irq: pha
 txa
 pha
 tya
 pha
 inc $d020
 lda #$ff
 sta $d019
 jsr play
 pla
 tay
 pla
 tax
 pla
 rti
play: ldx $fd
 lda tab,x
 sta $d400
 inx
 cpx #4
 bne p1
 ldx #0
p1: stx $fd
 rts
tab: !byte 1,2,3,4`,
  hardRestart: `*=$0810
start sei
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #1
 sta $d01a
 lda #$60
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #15
 sta $d418
 cli
main jmp main
irq asl $d019
 ldx cnt
 cpx #1
 bne n1
 lda #$08
 sta $d404
n1 cpx #2
 bne n2
 lda #0
 sta $d405
 lda #$a8
 sta $d406
 lda #$20
 sta $d401
 lda #$09
 sta $d404
n2 cpx #3
 bne n3
 lda #$41
 sta $d404
 lda #8
 sta $d403
n3 cpx #6
 bne n4
 lda #$40
 sta $d404
n4 inx
 cpx #8
 bne n5
 ldx #0
n5 stx cnt
 jmp $ea31
cnt !byte 0`,
  spriteHighBit: `*=$c000
start: lda #1
 sta $d015
 lda #100
 sta $d001
 lda #13
 sta $07f8
 ldx #62
 lda #$ff
f: sta $0340,x
 dex
 bpl f
main: lda #$fb
w: cmp $d012
 bne w
 lda xpos
 clc
 adc #2
 sta xpos
 bcc nc
 inc xpos+1
nc: lda xpos
 sta $d000
 lda xpos+1
 and #1
 sta $d010
 jmp main
xpos: !byte 200,0`,
  twoSources: `*=$c000
start: sei
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #100
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #1
 sta $d01a
 cli
main: jmp main
irq: lda $d019
 and #1
 beq timer
 sta $d019
 inc $d020
 jmp $ea81
timer: jmp $ea31`,
  clockWait: `*=$c000
start: cli
main: lda #0
 sta $a2
w: lda $a2
 cmp #10
 bne w
 lda #0
 sta $c6
 inc $0400
 jmp main`,
  loadChecked: `*=$c000
start: lda #0
 ldx #$00
 ldy #$20
 jsr $ffd5
 bcs failed
 jmp $2000
failed: sta $0400
 lda #2
 sta $d020
main: inc $0401
 jmp main`,
  pushPull: `*=$c000
start: sei
main: ldx #7
s3: lda $02,x
 pha
 dex
 bpl s3
 inc $02
 ldx #0
s4: pla
 sta $02,x
 inx
 cpx #8
 bne s4
 jmp main`,
  compare16: `*=$c000
start: sei
main: lda pos
 cmp #<1000
 lda pos+1
 sbc #>1000
 bcc below
 lda #0
 sta pos
 sta pos+1
below: inc pos
 bne main
 inc pos+1
 jmp main
pos: !word 200`,
};

export const FAULTY = {
  smc: { named: /INC st\+2 .* changes the operand|code was overwritten/, source: `*=$c000
start: sei
main: ldy #4
 lda #0
pg: ldx #0
cl: lda #$a0
st: sta $0400,x
 inx
 bne cl
 inc st+2
 dey
 bne pg
 inc $d020
 jmp main` },
  lax: { named: /CPX #\$28 .* is never equal.*LAX table,Y .* sets X again/, source: `*=$c000
start: sei
main: ldx #0
cl: ldy idx
 lax table,y
 sta $0400,x
 inx
 cpx #40
 bne cl
 inc $d020
 jmp main
idx: !byte 3
table: !byte 1,2,3,4,5,6,7` },
  bank_irqvec: { named: /hides the KERNAL, and the interrupt vector \$FFFE holds/, source: `*=$c000
start: lda #$35
 sta $01
main: inc $0400
 jmp main` },
  bank_ack: { named: /ASL \$D019 .* writes RAM and not the chip/, source: `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #$35
 sta $01
 lda #<irq
 sta $fffe
 lda #>irq
 sta $ffff
 lda #100
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #1
 sta $d01a
 lda #$ff
 sta $d019
 cli
main: lda #$34
 sta $01
 ldx #0
cp: lda $d000,x
 sta $3000,x
 inx
 bne cp
 lda #$35
 sta $01
 inc count
 jmp main
irq: pha
 inc frames
 asl $d019
 pla
 rti
count: !byte 0
frames: !byte 0` },
  nmi_noack: { named: /must read \$DD0D to acknowledge/, source: `*=$c000
start: sei
 lda #<nmi
 sta $0318
 lda #>nmi
 sta $0319
 lda #<4999
 sta $dd04
 lda #>4999
 sta $dd05
 lda #$81
 sta $dd0d
 lda #$11
 sta $dd0e
 cli
main: jmp main
nmi: pha
 inc $d020
 pla
 rti` },
  nmi_reg: { named: /NMI handler nmi .* returns with A changed/, source: `*=$c000
start: sei
 lda #<nmi
 sta $0318
 lda #>nmi
 sta $0319
 lda #<4999
 sta $dd04
 lda #>4999
 sta $dd05
 lda #$81
 sta $dd0d
 lda #$11
 sta $dd0e
main: ldx #0
l1: txa
 sta $0400,x
 inx
 bne l1
 jmp main
nmi: lda $dd0d
 inc $d020
 rti` },
  double_irq: { named: /raster and the CIA 1 timer both enter the IRQ handler irq/, source: `*=$c000
start: sei
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #100
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #1
 sta $d01a
 cli
main: jmp main
irq: inc tempo
 lda #$ff
 sta $d019
 jmp $ea31
tempo: !byte 0` },
  stackleak: { named: /JSR move/, options: { frames: [60], instructions: 1e6 }, source: `*=$c000
start: cli
main: lda #$fb
w: cmp $d012
 bne w
 jsr move
 jmp main
move: inc xpos
 lda xpos
 and #7
 bne ok
 jmp main
ok: rts
xpos: !byte 0` },
  decimal: { named: /calculates in decimal mode.*SED at addscore/, source: `*=$c000
start: cli
main: lda #$fb
w: cmp $d012
 bne w
 jsr addscore
 lda xpos
 clc
 adc #8
 sta xpos
 sta $d000
 jmp main
addscore: sed
 lda score
 clc
 adc #1
 sta score
 bcs carry
 rts
carry: inc score+1
 cld
 rts
score: !byte 0,0
xpos: !byte 0` },
  zp_kernal: { named: /KERNAL.s interrupt writes ptr/, source: `*=$c000
ptr = $f5
start: cli
main: lda #<$0400
 sta ptr
 lda #>$0400
 sta ptr+1
 ldy #0
cl: lda #1
 sta (ptr),y
 inc ptr
 bne cl
 inc ptr+1
 lda ptr+1
 cmp #8
 bne cl
 inc count
 jmp main
count: !byte 0` },
  zp_a2: { named: /KERNAL.s interrupt writes row/, source: `*=$c000
row = $a2
start: cli
main: lda #0
 sta row
rl: ldx row
 lda #1
 sta $0400,x
 ldy #0
dl: dey
 bne dl
 inc row
 lda row
 cmp #25
 bne rl
 inc count
 jmp main
count: !byte 0` },
  d010: { named: /Sprite 0: X comes from xpos.*never writes \$D010/, source: `*=$c000
start: lda #1
 sta $d015
 lda #100
 sta $d001
 lda #13
 sta $07f8
 ldx #62
 lda #$ff
f: sta $0340,x
 dex
 bpl f
main: lda #$fb
w: cmp $d012
 bne w
 lda xpos
 clc
 adc #2
 sta xpos
 bcc nc
 inc xpos+1
nc: lda xpos
 sta $d000
 jmp main
xpos: !byte 200,0` },
  loader: { named: /LOAD at .* failed with error 4 \(file not found\)/, options: { frames: [0.9] }, source: `*=$c000
start: lda #4
 ldx #<name
 ldy #>name
 jsr $ffbd
 lda #1
 ldx #8
 ldy #0
 jsr $ffba
 lda #0
 ldx #$00
 ldy #$20
 jsr $ffd5
 jmp $4000
name: !text "DATA"` },
  overrun: { named: /IRQ handler irq .* took 1\.\d frames/, options: { frames: [30], instructions: 30_000 }, source: `*=$c000
start: sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #100
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #1
 sta $d01a
 cli
main: inc $0400
 jmp main
irq: lda #$ff
 sta $d019
 inc ticks
 ldy #20
a: ldx #0
b: dex
 bne b
 dey
 bne a
 jmp $ea81
ticks: !byte 0` },
  label: { named: /CPX #\$28 .* LDX #\$00 at clr .* sets X again/, source: `*=$c000
start: sei
main: lda #32
clr: ldx #0
 sta $0400,x
 inx
 cpx #40
 bne clr
 inc $d020
 jmp main` },
};
