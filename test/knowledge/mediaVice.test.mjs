// Graphics results of the bridge checked in x64sc: one emulator runs all programs of this file. Gating is in
// test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { FRAMES, TABLES, checkConstants, colour, column, program, tables, tightLayout } from "../helpers/multiplexer.mjs";
import { served, withMachine } from "../helpers/servedCode.mjs";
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

const CHECK = checkConstants(served("c64://gamedev/techniques"));
/** Layouts for the multiplexer: the tightest ones that the check of the document allows, with first rows of different heights. */
const LAYOUTS = [
  { name: "58 sprites", ys: tightLayout(CHECK) },
  { name: "rows 46 lines apart", ys: [50, 96, 142, 188].flatMap((y) => Array(8).fill(y)) },
  ...Array.from({ length: 18 }, (_, i) => ({
    name: `layout ${i}`,
    ys: tightLayout(CHECK, { rows: Array.from({ length: 8 }, (_, k) => 50 + Math.floor((k * (i % 9 + 1)) / 5)), later: i % 3 ? () => 0 : ((n) => () => (n += 1) % 4 === i % 4 ? 1 : 0)(0) }),
  })),
];
const WITHOUT_DMA = tightLayout({ first: 155, step: 156 }, { last: 227 });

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

    // The multiplexer: new tables are written while it runs, and the picture is read some frames later.
    await start(program());
    const sprites = async (ys) => {
      await m.client.memSet(TABLES, tables(ys));
      await m.client.memSet(0x03, Buffer.from([ys.length]));
      await m.client.exitMonitor();
      const [from] = await m.peek(FRAMES);
      while (((await m.peek(FRAMES))[0] - from & 255) < 4) await sleep(40);
      const { width, pixels } = await canvas();
      // Lines of each sprite that do not show all of its 24 pixels. Sprite line 1 is raster line Y + 1, canvas row Y; X 24 is column 136.
      return ys.map((y, k) => Array.from({ length: 21 }, (_, line) => (y + line) * width + 136 + column(k))
        .filter((at) => pixels.subarray(at, at + 24).some((value) => value !== colour(k))).length);
    };
    const layouts = [];
    for (const { name, ys } of LAYOUTS) layouts.push({ name, ys, missing: await sprites(ys) });
    return { split, layouts, tooTight: await sprites(WITHOUT_DMA) };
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

viceKnowledgeTest(["GDEV-699", "GDEV-714", "GDEV-820"], "the multiplexer shows every line of every sprite in the tightest layouts that the sort-stage check allows", { display: true }, async (t, vice) => {
  const { layouts, tooTight } = await observe(vice);
  assert.deepEqual([layouts[0].ys.length, layouts[0].ys.at(-1)], [58, 228]);
  for (const { name, ys, missing } of layouts) assert.deepEqual(missing, ys.map(() => 0), `${name}: ${ys}`);
  assert.ok(tooTight.includes(21), "the constants of a model without sprite DMA lose a whole sprite");
});
