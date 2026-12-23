// Graphics results of the bridge checked in x64sc: one emulator runs all programs of this file. Gating is in
// test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { FRAMES, TABLES, checkConstants, colour, column, program, tables, tightLayout } from "../helpers/multiplexer.mjs";
import { served, servedBlocks, withMachine } from "../helpers/servedCode.mjs";
import { MotionAnalyzer } from "../../src/testing/motion.js";
import { convertTiles } from "../../src/assets/tiles.js";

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

const techniquesBlock = (start) => servedBlocks("c64://gamedev/techniques").find((block) => block.text.trimStart().startsWith(start)).text;

/** The writes of the open border listing: RSEL 0 at line $03, RSEL 1 at line $02, found by polling. */
function borderProgram() {
  const [open, close] = techniquesBlock("lda #$13").split(/^\s*; \.\.\. IRQ at a line below 52.*$/m);
  assert.ok(close?.includes("lda #$1b"), "the listing has two entries");
  const wait = (label, address) => `${label}: bit $d011\n        bmi ${label}\n        lda $d012\n        cmp ${address}\n        bne ${label}\n`;
  return `* = $c000
        sei
        lda #2
        sta $d020
        lda #6
        sta $d021
        lda #1
        sta $d027
        lda #$ff
        sta $d015
        lda #160
        sta $d000
        lda #252
        sta $d001
        lda #13
        sta $07f8
        lda #$ff
        ldx #62
shape:  sta $0340,x
        dex
        bpl shape
        lda #$20
        ldx #0
        stx $3fff
clear:  sta $0400,x
        sta $0500,x
        sta $0600,x
        sta $06e8,x
        inx
        bne clear
loop:
${wait("first", "$03")}${open}${wait("next", "$02")}${close}        jmp loop
`;
}

/** Waits for the flag in $02, copies the colours at $C400 to colour RAM and runs `setup`. */
const showProgram = (setup) => `* = $c000
        sei
        lda #0
        sta $02
wait:   lda $02
        beq wait
        ldx #0
        stx $d020
copy:   lda $c400,x
        sta $d800,x
        lda $c500,x
        sta $d900,x
        lda $c600,x
        sta $da00,x
        lda $c6e8,x
        sta $dae8,x
        inx
        bne copy
${setup}
stay:   jmp stay
`;

function random(seed) {
  let state = seed;
  return (n) => (state = (Math.imul(state, 1103515245) + 12345) >>> 0, (state >>> 16) % n);
}

/** Pictures drawn with the address formulas of the document, 7 colours in each multicolour cell row at random. */
function bitmapPicture(multicolor) {
  const rnd = random(multicolor ? 3 : 4);
  const bitmap = Buffer.alloc(8000), screen = Buffer.from(Array.from({ length: 1000 }, () => rnd(256))), colours = Buffer.from(Array.from({ length: 1000 }, () => rnd(16)));
  const expected = new Uint8Array(320 * 200);
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x < (multicolor ? 160 : 320); x += 1) {
      const cell = (y >> 3) * 40 + (x >> (multicolor ? 2 : 3));
      const value = rnd(multicolor ? 4 : 2);
      if (multicolor) {
        bitmap[40 * (y & 248) + (y & 7) + 2 * (x & 252)] |= value << ((3 - (x & 3)) * 2);
        expected.fill([6, screen[cell] >> 4, screen[cell] & 15, colours[cell]][value], y * 320 + 2 * x, y * 320 + 2 * x + 2);
      } else {
        bitmap[40 * (y & 248) + (y & 7) + (x & 504)] |= value << (7 - (x & 7));
        expected[y * 320 + x] = value ? screen[cell] >> 4 : screen[cell] & 15;
      }
    }
  }
  return { expected, memory: [[0x2000, bitmap], [0x0400, screen], [0xc400, colours]] };
}
const bitmapSetup = (multicolor) => {
  const listing = techniquesBlock("lda #$3b");
  assert.match(listing, /lda #\$18\s+; \$D016: MCM, CSEL \(use #\$08 for hires bitmap\)/);
  return showProgram(`        lda #6\n        sta $d021\n${multicolor ? listing : listing.replace("lda #$18", "lda #$08")}`);
};

/** A tile set of convert_tiles in mode multicolor as the VIC-II shows it: hires and multicolor characters in one picture. */
function tilePicture() {
  const rnd = random(9);
  const [paper, shared] = [0, [11, 12]];
  const kinds = Array.from({ length: 24 }, (_, n) => {
    const hires = n % 3 === 0, ink = hires ? 1 + rnd(7) : rnd(7) + 1;
    return Array.from({ length: 256 }, (_, i) => (hires ? [paper, ink][rnd(2)] : i & 1 ? undefined : [paper, ...shared, ink][rnd(4)]));
  }).map((pixels) => pixels.map((colour, i) => colour ?? pixels[i - 1]));
  const picture = Int8Array.from({ length: 320 * 192 }, (_, i) => {
    const x = i % 320, y = Math.floor(i / 320);
    return kinds[((y >> 4) * 20 + (x >> 4)) % 24][(y & 15) * 16 + (x & 15)];
  });
  const { set, clashes } = convertTiles({ width: 320, height: 192, pixels: picture }, { tileWidth: 16, tileHeight: 16, colorMode: "char", mode: "multicolor" });
  assert.deepEqual(clashes, []);
  const screen = Buffer.alloc(1000), colours = Buffer.alloc(1000);
  set.map.forEach((tile, at) => {
    set.tiles[tile].chars.forEach((char, cell) => {
      const to = (Math.floor(at / 20) * 2 + (cell >> 1)) * 40 + (at % 20) * 2 + (cell & 1);
      screen[to] = char;
      colours[to] = set.tiles[tile].colors[cell];
    });
  });
  const setup = [[set.background, "$d021"], [set.shared[0], "$d022"], [set.shared[1], "$d023"], [0x18, "$d016"], [0x1c, "$d018"]]
    .map(([value, register]) => `        lda #${value}\n        sta ${register}\n`).join("");
  return { expected: Uint8Array.from(picture), program: showProgram(setup), memory: [[0x3000, Buffer.from(set.charset.bytes)], [0x0400, screen], [0xc400, colours]] };
}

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
    // A busy computer runs VICE slower than a C64, so the waits count what the CPU has done and not the time.
    const last = async () => {
      const [entry] = await m.client.cpuHistoryGet(1);
      await m.client.exitMonitor();
      return { pc: entry.pc, cycle: Number(entry.cycle) };
    };
    const passed = async (frames) => {
      const from = (await last()).cycle;
      while ((await last()).cycle - from < frames * 312 * 63) await sleep(40);
    };
    const start = async (source) => {
      await m.asm(source, { wait: false });
      // SYS has been typed: the CPU leaves the ROM and the zero page for the program.
      const inProgram = ({ pc }) => (pc >= 0x0801 && pc < 0xa000) || (pc >= 0xc000 && pc < 0xd000);
      while (!inProgram(await last())) await sleep(40);
      await passed(75);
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
    const tooTight = await sprites(WITHOUT_DMA);

    // Borders: one program, whose two lines are changed while it runs.
    await start(borderProgram().replace("sei", "sei\n        lda #249\n        sta $03\n        lda #30\n        sta $02"));
    const borders = {};
    for (const [name, first, next, idle] of [["open", 249, 30, 0], ["idle", 249, 30, 0xaa], ["stays open", 249, 53, 0], ["closed", 100, 53, 0], ["stays closed", 249, 53, 0]]) {
      await m.client.memSet(0x02, Buffer.from([next, first]));
      await m.client.memSet(0x3fff, Buffer.from([idle]));
      await m.client.exitMonitor();
      await passed(30);
      borders[name] = await canvas();
    }

    // Still pictures.
    const pictures = [];
    for (const [name, source, picture] of [
      ["multicolour bitmap", bitmapSetup(true), bitmapPicture(true)], ["hires bitmap", bitmapSetup(false), bitmapPicture(false)],
      ["multicolor tiles", ...[tilePicture()].flatMap((tiles) => [tiles.program, tiles])],
    ]) {
      await start(source);
      for (const [address, bytes] of picture.memory) await m.client.memSet(address, bytes);
      await m.client.memSet(0x02, Buffer.from([1]));
      await m.client.exitMonitor();
      await passed(30);
      const { width, pixels } = await canvas();
      let wrong = 0;
      picture.expected.forEach((colour, i) => { if (pixels[(50 + Math.floor(i / 320)) * width + 136 + (i % 320)] !== colour) wrong += 1; });
      pictures.push({ name, wrong });
    }
    return { split, layouts, tooTight, borders, pictures };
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

viceKnowledgeTest(["GDEV-821", "GDEV-026", "GDEV-703"], "the open border listing opens the top and bottom border; RSEL 0 to 1 at line 53 keeps an open border open and a closed one closed", { display: true }, async (t, vice) => {
  const { borders } = await observe(vice);
  const line = ({ width, pixels }, row, from = 136) => [...new Set(pixels.subarray(row * width + from, row * width + from + 24))];
  // Canvas rows of the bottom border, the top border and the text area, away from the sprite.
  const rows = (name) => [255, 280, 30, 45, 100].map((row) => line(borders[name], row));
  assert.deepEqual(rows("open"), [[6], [6], [6], [6], [6]]);
  assert.deepEqual(line(borders.open, 255, 108), [2], "the side border stays");
  assert.deepEqual([line(borders.open, 252, 136 + 160 - 24), line(borders.open, 272, 136 + 160 - 24), line(borders.open, 273, 136 + 160 - 24)].map((colours) => colours.includes(1)), [true, true, false], "sprite 0 with Y 252 shows in lines 253 to 273");
  assert.deepEqual(rows("idle").slice(0, 4), Array(4).fill([0, 6]), "the byte at $3FFF, set bits in black");
  assert.deepEqual(rows("stays open"), rows("open"));
  assert.deepEqual(rows("closed"), Array(5).fill([2]));
  assert.deepEqual(rows("stays closed"), Array(5).fill([2]));
});

viceKnowledgeTest(["GDEV-113", "GDEV-114", "TOOL-987"], "bitmaps written with the setup and the address formulas of the document, and a multicolor tile set, show every pixel", { display: true }, async (t, vice) => {
  const { pictures } = await observe(vice);
  assert.deepEqual(pictures, ["multicolour bitmap", "hires bitmap", "multicolor tiles"].map((name) => ({ name, wrong: 0 })));
});
