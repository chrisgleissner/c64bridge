// Graphics results of the bridge checked in x64sc: one emulator runs all programs of this file. Gating is in
// test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { withMachine } from "../helpers/servedCode.mjs";
import { MotionAnalyzer } from "../../src/testing/motion.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** An unstable colour split on raster line 100, found by polling, and a line of text whose fine scroll moves by one pixel per frame. */
const SPLIT = `* = $c000
        sei
        lda #$7f
        sta $dc0d
        lda $dc0d
        lda #0
        sta $d020
        lda #6
        sta $d021
        ldx #0
fill:   txa
        sta $0400+800,x
        lda #1
        sta $d800+800,x
        inx
        cpx #40
        bne fill
loop:   lda $d012
        cmp #100
        bne loop
        ldy $02             ; 0 to 3 turns of delay, another one in every frame
delay:  dey
        bpl delay
        lda #2
        sta $d021
        nop
        nop
        nop
        lda #6
        sta $d021
        lda $02
        clc
        adc #1
        and #3
        sta $02
wait:   lda $d012
        cmp #200
        bne wait
        dec $03
        lda $03
        and #7
        ora #8
        sta $d016
        inc $04             ; frames
wait2:  lda $d012
        cmp #230
        bne wait2
        lda #8
        sta $d016
        jmp loop
`;

let observations;
function observe(vice) {
  observations ??= withMachine(vice, { warp: false }, async (m) => {
    const canvas = async () => {
      const d = await m.client.displayGet();
      await m.client.exitMonitor();
      return { width: d.debugWidth, height: d.debugHeight, pixels: Uint8Array.from(d.pixels) };
    };
    const start = async (source) => {
      await m.asm(source, { wait: false });
      await sleep(1500);
    };
    await start(SPLIT);
    const split = [];
    for (let i = 0; i < 24; i += 1) {
      split.push(await canvas());
      await sleep(30);
    }
    return { split };
  });
  return observations;
}

viceKnowledgeTest(["TOOL-991"], "the change on raster line 100 is on canvas row 99, apart from the scroller that starts on line 211", { display: true }, async (t, vice) => {
  const { split } = await observe(vice);
  // The canvas data ends 4 bytes early (MON-094).
  const frames = split.map((frame) => ({ ...frame, pixels: frame.pixels.length < frame.width * frame.height ? Uint8Array.from({ length: frame.width * frame.height }, (_, i) => frame.pixels[i] ?? 0) : frame.pixels }));
  assert.deepEqual([frames[0].width, frames[0].height], [504, 312]);
  const analyzer = new MotionAnalyzer();
  for (const frame of frames) analyzer.push(frame);
  const { changing, still } = analyzer.finish().areas;
  const line = changing.find((area) => area.rows[0] < 200);
  assert.deepEqual(line.rows, [99, 99], JSON.stringify(changing));
  assert.ok(line.columns[0] >= 136 && line.columns[1] < 456);
  assert.deepEqual(still.slice(0, 2), [[0, 98], [100, 209]]);
  assert.deepEqual([Math.min(...changing.filter((area) => area !== line).map((area) => area.rows[0])), Math.max(...changing.map((area) => area.rows[1]))], [210, 217]);
});
