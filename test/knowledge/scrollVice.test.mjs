// The scroll code of c64://gamedev/techniques section 3 in x64sc, checked in the rendered picture. The program is frozen between two
// steps (a counter that the test increments), so each captured frame shows one step. Gating is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { served, servedBlock, servedBlocks, withMachine } from "../helpers/servedCode.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const TECHNIQUES = "c64://gamedev/techniques";
const STEP = 0xcff0;
const scroller = () => servedBlock(TECHNIQUES, "Text scroller in one line", "asm");
const insert = (text, after, added) => { assert.equal(text.split(after).length, 2, after); return text.replace(after, `${after}${added}`); };
/** One step per increment of $CFF0; in between the display stays as it is. */
const gated = (source) => insert(source, "        ; jsr play          ; music player, once per frame\n", `        lda $${STEP.toString(16)}\n        beq idle\n        dec $${STEP.toString(16)}\n        jmp move\nidle:   jmp $ea31\nmove:\n`);

/** The document's step in a program with two screens; shift_left copies the rows that the text names for A = 7..1. */
function doubleBuffer() {
  const step = servedBlocks(TECHNIQUES).find((b) => b.text.startsWith("scroll: lda $d016")).text;
  return `        sei
        lda #$7f
        sta $dc0d
        lda $dc0d
        lda #$94            ; VIC bank 3
        sta $dd00
        ldx #0
clear:  lda #$20
        sta $c000,x
        sta $c100,x
        sta $c200,x
        sta $c300,x
        sta $c400,x
        sta $c500,x
        sta $c600,x
        sta $c700,x
        lda #1
        sta $d800,x
        sta $d900,x
        sta $da00,x
        sta $db00,x
        inx
        bne clear
        ldx #7              ; a solid character at $E008 is ROM: use a charset at $C800
        lda #$ff
solid:  sta $c800+8,x
        dex
        bpl solid
        ldx #7
        lda #0
blank:  sta $c800+256,x
        dex
        bpl blank
        lda #1
        sta $c000+30        ; markers in the first, a middle and the last row
        sta $c000+480+30
        sta $c000+960+30
        lda #$02            ; screen $C000, charset $C800
        sta $d018
        lda #$c7
        sta $d016
        lda #0
        sta $d020
        sta $d021
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #$1b
        sta $d011
        lda #255
        sta $d012
        lda #1
        sta $d01a
        sta $d019
        cli
        rts
irq:    lda #1
        sta $d019
        lda $${STEP.toString(16)}
        beq still
        dec $${STEP.toString(16)}
        jsr scroll
still:  jmp $ea31
${step}
shift_left: sec
        sbc #1
        asl
        asl
        sta row             ; 4(A-1)
        lda #4
        sta count
nextrow: ldx row
        cpx #25
        bcs done
        lda lows,x
        sta $fb
        sta $fd
        lda $d018
        and #$10
        lsr
        lsr
        ora #$c0
        ora highs,x
        sta $fc
        eor #$04
        sta $fe
        ldy #1
column: lda ($fb),y
        dey
        sta ($fd),y
        iny
        iny
        cpy #40
        bne column
        inc row
        dec count
        bne nextrow
done:   rts
row:    .byte 0
count:  .byte 0
lows:   .byte ${Array.from({ length: 25 }, (_, r) => (r * 40) & 255).join(",")}
highs:  .byte ${Array.from({ length: 25 }, (_, r) => (r * 40) >> 8).join(",")}
`;
}

let observations;
function observe(vice) {
  observations ??= withMachine(vice, {}, async (m) => {
    await m.client.resourceSet("WarpMode", 0); // warp mode does not render every frame
    const picture = async () => {
      const d = await m.client.displayGet();
      await m.client.exitMonitor();
      const line = (y) => [...d.pixels.subarray((d.offsetY + y) * d.debugWidth + d.offsetX, (d.offsetY + y) * d.debugWidth + d.offsetX + d.innerWidth)];
      return { width: d.innerWidth, height: d.innerHeight, line };
    };
    const jiffy = async () => (await m.peek(0xa2))[0];
    const step = async () => {
      await m.client.memSet(STEP, Buffer.from([1]));
      await m.client.exitMonitor();
      const start = await jiffy();
      for (;;) { // the step is done and at least four frames were drawn since
        const [left] = await m.peek(STEP);
        if (left === 0 && ((await jiffy()) - start & 255) >= 6) return picture();
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    const run = async (source, steps) => {
      await m.client.resourceSet("WarpMode", 1);
      await m.client.memSet(STEP, Buffer.from([0]));
      await m.asm(source, { wait: false });
      await new Promise((r) => setTimeout(r, 1500));
      await m.client.resourceSet("WarpMode", 0);
      await m.client.memSet(STEP, Buffer.from([0]));
      await m.client.exitMonitor();
      const frames = [];
      for (let i = 0; i < steps; i += 1) frames.push(await step());
      return frames;
    };
    return { scroller: await run(gated(scroller()), 40), buffered: await run(doubleBuffer(), 20) };
  });
  return observations;
}
const differing = (a, b) => a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0);
/** Text area of the canvas: found from the canvas size, because the border width differs between video standards. */
const area = (frame) => ({ left: (frame.width - 320) / 2, top: Math.floor((frame.height - 200) / 2) });

knowledgeTest(["GDEV-807"], "the scroller assembles to the same bytes with the built-in assembler and 64tass", (t) => {
  assert.ok(served(TECHNIQUES).includes("one pixel per frame"));
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  const source = `* = $0810\n${scroller()}`;
  assert.deepEqual([...assemble64tass(source).prg], [...assemblyToPrgDetailed(source).prg]);
});

viceKnowledgeTest(["GDEV-807"], "the bottom row moves left by one pixel per step over 40 steps, the rows above stay still", { display: true }, async (t, vice) => {
  const frames = (await observe(vice)).scroller;
  const { left, top } = area(frames[0]);
  let moved = 0;
  for (let i = 1; i < frames.length; i += 1) {
    for (let y = 0; y < frames[i].height; y += 1) {
      const before = frames[i - 1].line(y), after = frames[i].line(y);
      const inRow = y >= top + 192 - 8 && y < top + 200 + 8 && differing(before, after) > 0;
      if (!inRow) { assert.equal(differing(before, after), 0, `step ${i}: line ${y} is not in the bottom row`); continue; }
      moved += 1;
      // 38 columns: the window is 8 pixels in from the left edge and 8 from the right (7 and 9)
      assert.equal(differing(before.slice(left + 9, left + 310), after.slice(left + 8, left + 309)), 0, `step ${i}, line ${y}: shifted by one pixel`);
    }
  }
  assert.ok(moved > 100, `${moved} changed lines`);
});

viceKnowledgeTest(["GDEV-802"], "the double-buffer step moves the markers of three rows left by one pixel in each of 20 steps in the rendered picture", { display: true }, async (t, vice) => {
  const frames = (await observe(vice)).buffered;
  const { top } = area(frames[0]);
  const position = (frame, y) => { const line = frame.line(y); const paper = line[line.length >> 2]; return line.findIndex((v, x) => x > 20 && v !== paper); };
  for (const row of [0, 12, 24]) {
    const xs = frames.map((frame) => position(frame, top + row * 8 + 4));
    assert.ok(xs[0] > 0);
    assert.deepEqual(xs, xs.map((_, i) => xs[0] - i), `row ${row}`);
  }
});
