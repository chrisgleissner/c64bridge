// The sprite multiplexer of c64://gamedev/techniques section 2 as a program, and layouts that its sort-stage check allows.
// Not a test file.
import { servedBlocks } from "./servedCode.mjs";

const LINE = 63, NEW_Y_CYCLE = 55, REUSE = 22, TABLE = 64;
export const TABLES = 0x1400;
/** Counts frames, so a reader can wait until new tables were displayed. */
export const FRAMES = 0x05;

/** The constants of the check in the document: cycles of the first sprite of an interrupt, and of each further one. */
export function checkConstants(text) {
  const found = /`T\(k\) = max\(63 \* \(Y\(k-8\) \+ 22\) \+ (\d+), T\(k-1\) \+ (\d+)\)` is less than `63 \* Y\(k\) \+ 55`/.exec(text);
  if (!found) throw new Error("the sort-stage check is not in the text");
  return { first: Number(found[1]), step: Number(found[2]) };
}

/** Sorted Y values: 8 first sprites, then each sprite at the first line that the check allows, plus `later()` lines. */
export function tightLayout({ first, step }, { rows = [50, 50, 50, 50, 50, 50, 50, 50], last = 228, later = () => 0, most = TABLE } = {}) {
  const ys = [...rows], placed = rows.map(() => 0);
  for (let k = 8; k < most; k += 1) {
    const at = Math.max(LINE * (ys[k - 8] + REUSE) + first, placed[k - 1] + step);
    const y = Math.max(ys[k - 1], ys[k - 8] + REUSE, Math.floor((at - NEW_Y_CYCLE) / LINE) + 1) + later();
    if (y > last) break;
    ys.push(y);
    placed.push(at);
  }
  return ys;
}

/** X, colour and the other tables of a layout: solid sprites of 24 x 21 pixels in columns 38 pixels apart. */
export function tables(ys) {
  const bytes = Buffer.alloc(TABLE * 7);
  const x = (k) => 24 + 38 * (k % 8);
  for (let k = 0; k < TABLE; k += 1) {
    const bit = 1 << (k % 8);
    [ys[k] ?? 255, x(k) & 255, 0x80, colour(k), x(k) > 255 ? bit : 0, 2 * (k % 8), 255 - bit].forEach((value, table) => { bytes[table * TABLE + k] = value; });
  }
  return bytes;
}
export const colour = (k) => 1 + (k % 14);
export const column = (k) => 38 * (k % 8);

export function program() {
  const code = servedBlocks("c64://gamedev/techniques").find((block) => /^mux:/m.test(block.text)).text;
  const table = (name, index) => `${name} = ${TABLES + index * TABLE}\n`;
  return `* = $1000
slot = $02
nspr = $03
nline = $04
${["sy", "sx", "sp", "sc", "msb", "hw2", "clr"].map(table).join("")}
start:  sei
        lda #$35
        sta $01
        lda #$7f
        sta $dc0d
        sta $dd0d
        lda $dc0d
        lda $dd0d
        lda #<nmi
        sta $fffa
        lda #>nmi
        sta $fffb
        lda #<irq
        sta $fffe
        lda #>irq
        sta $ffff
        ldx #0
        lda #$20
clear:  sta $0400,x
        sta $0500,x
        sta $0600,x
        sta $06e8,x
        inx
        bne clear
        ldx #62
        lda #$ff
solid:  sta $2000,x
        dex
        bpl solid
        lda #0
        sta $d020
        sta $d021
        sta $d01c
        sta $d017
        sta $d01d
        sta $d01b
        sta slot
        sta $05
        lda #8
        sta nspr
        lda #$ff
        sta $d015
        lda #$1b
        sta $d011
        lda #20
        sta $d012
        lda #1
        sta $d01a
        lda #$ff
        sta $d019
        cli
main:   inc $06             ; an instruction of the main loop is up to 7 cycles long
        inc $c000,x
        jmp main
nmi:    rti
irq:    pha
        txa
        pha
        tya
        pha
        lda #$ff
        sta $d019
        lda $d012
        cmp #40
        bcs go
        lda #0
        sta slot
        inc $05
go:     jsr mux
        bcc out
        lda #20
        sta $d012
out:    pla
        tay
        pla
        tax
        pla
        rti
${code}`;
}
