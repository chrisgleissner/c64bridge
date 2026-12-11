// VIC-II display timing on VICE (data/gamedev/techniques.md, "Open top/bottom border", "Sprite lines"):
//  GDEV-034: the lines in which a sprite is displayed, and the rule that a new Y starts a new display only while the sprite DMA is
//            off. A solid sprite 0 and a sprite 1 with one solid line at its top are placed at the same X; sprite 1 is moved to
//            Y = L - 1 so that its line shows in raster line L only, and the sprite-sprite collision register $D01E says whether
//            sprite 0 is displayed in line L. Sprite 0 stays at Y = 100 (variant "static"), or changes to Y = 125 (variant "restart",
//            during the display, so no second display starts until the first ended, then one at lines 126..146) or to Y = 115
//            (variant "inside", no second display).
//  GDEV-024: the top and bottom border open when RSEL is 0 during lines 248..250 (the video frame is grabbed: with the background
//            colour white and the border colour black, the display shows white in the border area).
import { BASIC_STUB } from "../device.mjs";

export const FIRST = 95, LAST = 150, CHANGE_LINE = 110;
export const VARIANTS = { static: 100, restart: 125, inside: 115 };

/** Lines in which sprite 0 is displayed for a start Y of 100 and a Y of `newY` written in line CHANGE_LINE. */
export function expectedLines(newY) {
  const lines = new Set();
  for (let l = 101; l <= 121; l++) lines.add(l);
  // A new Y starts a display only while the DMA is off: the display of Y = 100 ends in line 121, so a Y of at least 122 starts one.
  if (newY >= 100 + 22) for (let l = newY + 1; l <= newY + 21; l++) lines.add(l);
  return lines;
}

export function probeProgram(newY) {
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
 ldx #62
 lda #$ff
s0: sta $2000,x
 dex
 bpl s0
 ldx #62
 lda #0
s1: sta $2040,x
 dex
 bpl s1
 lda #$ff
 sta $2040
 sta $2041
 sta $2042
 lda #$80
 sta $07f8
 lda #$81
 sta $07f9
 lda #100
 sta $d000
 sta $d002
 lda #0
 sta $d010
 sta $d017
 sta $d01c
 sta $d01d
 lda #3
 sta $d015
 ldy #${FIRST}
next: lda $d011
 bpl next
nb: lda $d011
 bmi nb
 lda #$20
 jsr wait
 lda #100
 sta $d001
 tya
 sec
 sbc #1
 sta $d003
 lda $d01e
 cpy #${CHANGE_LINE - 3}
 bcs after
 tya
 clc
 adc #3
 jsr wait
 lda $d01e
 sta $fc
 lda #${CHANGE_LINE}
 jsr wait
 lda #${newY}
 sta $d001
 jmp store
after: lda #${CHANGE_LINE}
 jsr wait
 lda #${newY}
 sta $d001
 tya
 clc
 adc #3
 jsr wait
 lda $d01e
 sta $fc
store: lda $fc
 sta $c000,y
 iny
 cpy #${LAST + 1}
 bne next
 lda #$a5
 sta $cfff
hang: jmp hang
wait: sta $fb
w: lda $d011
 bmi w
 lda $d012
 cmp $fb
 bcc w
 rts
`;
}

/** Failures of one variant: the set of lines with a collision against expectedLines(newY). */
export function spriteFailures(newY, table) {
  const want = expectedLines(newY);
  const got = [];
  for (let l = FIRST; l <= LAST; l++) if (table[l - FIRST] & 1) got.push(l);
  const f = [];
  const missing = [...want].filter((l) => l >= FIRST && l <= LAST && !got.includes(l));
  const extra = got.filter((l) => !want.has(l));
  if (missing.length) f.push(`not displayed in line(s) ${missing.join(",")}`);
  if (extra.length) f.push(`displayed in line(s) ${extra.join(",")}`);
  return f;
}

export const borderProgram = (trick) => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
 sta $3fff
 sta $d020
 lda #1
 sta $d021
 lda #$03
 sta $dd00
 lda #$1b
 sta $d011
fr: lda $d011
 bmi fr
fa: lda $d011
 bpl fa
loop: lda $d011
 bpl loop
${trick ? ` lda #249
 jsr wait
 lda $d011
 and #$f7
 sta $d011
 lda #254
 jsr wait
 lda $d011
 ora #$08
 sta $d011
` : ""}nb: lda $d011
 bmi nb
 jmp loop
wait: sta $fb
w: lda $d012
 cmp $fb
 bne w
 rts
`;

/** Raster lines whose centre pixel is compared: lines 40 (above the display) and 252..280 (below it) hold the border colour when the border is closed. */
export const BORDER_LINES = [40, 252, 255, 260, 280];

/**
 * Failures of the border frames. Colours: border 0, background 1. `control` is the frame without the RSEL switch (the border
 * colour in every line of BORDER_LINES), `trick` the frame with RSEL = 0 in lines 249..253 (the background colour there).
 */
export function borderFailures({ control, trick }, lines = BORDER_LINES) {
  const f = [];
  for (const l of lines) {
    if (control[l] !== 0) f.push(`without the switch, line ${l} has colour ${control[l]}, expected the border colour 0`);
    if (trick[l] !== 1) f.push(`with RSEL = 0 in lines 249..253, line ${l} has colour ${trick[l]}, expected the background colour 1 (border open)`);
  }
  return f;
}

export default {
  assertions: ["A:GDEV-034", "A:GDEV-024"],
  targets: ["vice"],
  description: "Sprite display lines and the restart rule (GDEV-034, collisions); open top and bottom border by RSEL in lines 248..250 (GDEV-024, video frame)",
  timeoutMs: 240000,
  async run(ctx) {
    const observed = {};
    for (const [name, newY] of Object.entries(VARIANTS)) {
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(probeProgram(newY));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2000, timeoutMs: 120000, intervalMs: 500 });
      const table = [...(await ctx.readmem(0xc000 + FIRST, LAST - FIRST + 1))];
      observed[name] = table.map((b, i) => (b & 1 ? FIRST + i : null)).filter((x) => x !== null);
      const fails = spriteFailures(newY, table);
      ctx.check(`sprite 0 at Y 100, Y ${newY} written in line ${CHANGE_LINE}: displayed in the lines ${[...expectedLines(newY)].filter((l) => l >= FIRST && l <= LAST).reduce((r, l, i, a) => (a[i - 1] === l - 1 ? r : `${r}${r ? "," : ""}${l}`) , "")}... as the rule gives`, fails.length === 0, `${fails.join("; ")} ${observed[name].join(",")}`, "GDEV-034");
    }
    ctx.observe("spriteLines", observed);
    const frames = {};
    for (const trick of [false, true]) {
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(borderProgram(trick));
      await ctx.sleep(2500);
      const d = await ctx.display();
      const sample = (line) => { const row = d.offsetY + (line - 51); return row < 0 || row >= d.debugHeight ? null : d.pixels[row * d.debugWidth + d.offsetX + 160]; };
      frames[trick ? "trick" : "control"] = { geometry: [d.debugWidth, d.debugHeight, d.offsetX, d.offsetY, d.innerWidth, d.innerHeight, d.bitsPerPixel], lines: Object.fromEntries([10, ...BORDER_LINES, 60, 150, 240].map((l) => [l, sample(l)])) };
    }
    ctx.observe("frames", frames);
    const bf = borderFailures({ control: frames.control.lines, trick: frames.trick.lines });
    ctx.check("RSEL = 0 in lines 249..253 leaves the top border of the next frame and the bottom border open (the background colour shows in lines 40 and 252..280); without the switch the border colour shows", bf.length === 0, `${bf.join("; ")} ${JSON.stringify(frames)}`, "GDEV-024");
  },
};
