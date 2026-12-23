// Programs that do not come to their first instruction, or come there in an unusual way (c64_program run_and_check).

const MAIN = ` lda #6
 sta $d021
loop: inc $0400
 jmp loop`;

/** The variables stand first and with bytes, so the PRG begins in the zero page and the code comes far behind. */
export const FROM_ZERO_PAGE = `*=$a5
fx_a: !byte 0
fx_b: !byte 0
FX_WARN = $02
*=$0c00
start: lda #0
 sta fx_a
 sta FX_WARN
${MAIN}`;

export const UNDER_ROM = `*=$a000
start:
${MAIN}`;

export const NO_BASIC_LINE = `*=$0801
start:
${MAIN}`;

/** `10 SYS49152`, and code that begins behind it. */
export const SYS_ELSEWHERE = `*=$0801
 !byte $0c, $08, $0a, $00, $9e, $34, $39, $31, $35, $32, $00, $00, $00
start:
${MAIN}`;

/** Starts itself when BASIC prints the next character: it loads over the vector of CHROUT. That is wanted. */
export const AUTOSTART = `*=$0326
 !word start
 !fill $0334-$0328, 0
*=$0334
start: ldx #$ca
 stx $0326
 ldx #$f1
 stx $0327
 sei
${MAIN}`;

/** Starts well and then leaves its own memory. */
export const LEAVES = `*=$c000
FX_WARN = $02
start: lda #0
 sta FX_WARN
off: jmp FX_WARN`;
