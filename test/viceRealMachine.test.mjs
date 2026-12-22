// Behaviour of the VICE backend that only the emulator itself can prove: consecutive pictures, the memory view of the
// screen tools, PRG files over the I/O area and the raster clock under sprites. Uses x64sc of the knowledge environment.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";
import { servedBlock } from "./helpers/servedCode.mjs";

const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

function workDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vice-real-machine-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Raster interrupt at `line` that runs `body` once per frame, with the CIA timer interrupt off. */
const rasterProgram = (line, setup, body, loop = "main: jmp main") => `* = $c000
 sei
 lda #$7f
 sta $dc0d
 lda $dc0d
${setup}
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #$1b
 sta $d011
 lda #${line}
 sta $d012
 lda #1
 sta $d019
 sta $d01a
 cli
${loop}
irq: lda #1
 sta $d019
${body}
 jmp $ea81
`;

// One row of text moves left by one pixel per frame; the pattern repeats every 64 pixels.
const scroller = rasterProgram(251, ` lda #147
 jsr $ffd2
 ldx #0
fill: txa
 and #7
 tay
 lda pattern,y
 sta $0590,x
 lda #1
 sta $d990,x
 inx
 cpx #40
 bne fill`, ` dec fine
 bpl set
 lda #7
 sta fine
 inc coarse
 ldx #0
shift: txa
 clc
 adc coarse
 and #7
 tay
 lda pattern,y
 sta $0590,x
 inx
 cpx #40
 bne shift
set: lda fine
 sta $d016`) + `fine: .byte 7
coarse: .byte 0
pattern: .byte 1,2,32,3,32,32,24,32
`;

// The border takes one of eight colours per frame, changed on a line that is displayed neither on PAL nor on NTSC.
const borderPerFrame = rasterProgram(14, "", ` inc colour
 lda colour
 and #7
 ora #8
 sta $d020`) + "colour: .byte 0\n";

for (const [standard, viceArgs] of [["PAL", "-pal"], ["NTSC", "-ntsc"]]) {
  test(`[A:TOOL-696c] x64sc ${standard}: capture_sequence takes consecutive, complete pictures`, async (t) => {
    const vice = gateVice(t, { display: true });
    if (!vice) return;
    const directory = workDirectory(t);
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":88", vice, viceArgs }, async (call) => {
      await call("c64_program", { op: "upload_run_asm", program: scroller });
      // The program has installed its interrupt handler when the high byte of the vector is $C0.
      const started = () => call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0315", bytes: "C0" }, timeoutMs: 20_000 });
      await started();
      const scroll = path.join(directory, "scroll");
      const captured = await call("c64_graphics", { op: "capture_sequence", frames: 12, outputDir: scroll });
      assert.equal(captured.framesMissingInStream, 0, JSON.stringify(captured));
      const motion = await call("c64_graphics", { op: "analyze_motion", sequenceDir: scroll, scroll: true });
      assert.deepEqual([motion.scroll.vector, motion.scroll.judderFrames, motion.scroll.unmatchedFrames, motion.tearing, motion.programDuplicateFrames], [[-1, 0], [], [], [], []]);

      await call("c64_program", { op: "upload_run_asm", program: borderPerFrame });
      await started();
      const border = path.join(directory, "border");
      await call("c64_graphics", { op: "capture_sequence", frames: 9, outputDir: border });
      const colours = [];
      for (let index = 0; index < 9; index += 1) {
        const picture = await Jimp.read(path.join(border, `frame_${String(index).padStart(4, "0")}.png`));
        const seen = new Set();
        for (let y = 0; y < picture.bitmap.height; y += 1) seen.add(picture.getPixelColor(125, y) >>> 8);
        seen.delete(0); // outside the displayed area
        assert.equal(seen.size, 1, `picture ${index} shows parts of two frames`);
        colours.push([...seen][0]);
      }
      assert.equal(new Set(colours.slice(0, 8)).size, 8, `the border colour changes every frame: ${colours}`);
      assert.equal(colours[8], colours[0]);
    }));
  });
}

test("[A:TOOL-594c A:TOOL-760b A:TOOL-760c] x64sc: screen tools, PRG files over I/O and the raster clock see the machine as it is", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const directory = workDirectory(t);
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":88", vice }, async (call) => {
    // The VIC-II shows RAM at $A000, while the CPU reads the BASIC ROM there.
    await call("c64_program", { op: "upload_run_asm", program: `* = $c000
 sei
 lda #$95
 sta $dd00
 lda #$84
 sta $d018
 ldx #0
clear: lda #32
 sta $a000,x
 sta $a100,x
 sta $a200,x
 sta $a300,x
 inx
 bne clear
text: lda hello,x
 sta $a000,x
 inx
 cpx #10
 bne text
 jmp *
hello: .byte 8,5,12,12,15,32,7,1,13,5
` });
    await call("c64_memory", { op: "wait_for_text", pattern: "HELLO GAME", timeoutMs: 10_000 });
    const underRom = await call("c64_memory", { op: "read_screen" });
    assert.match(JSON.stringify(underRom), /\$A000/);
    assert.match(JSON.stringify(underRom), /HELLO GAME/);

    // With I/O banked out the CPU reads RAM at $D000, but the registers of the VIC-II are unchanged.
    await call("c64_program", { op: "upload_run_asm", program: "* = $c000\n sei\n lda #$34\n sta $01\n lda #1\n sta $c200\nloop: jmp loop\n" });
    await call("c64_memory", { op: "wait_for_text", pattern: "READY", timeoutMs: 10_000 });
    const state = await call("c64_graphics", { op: "get_display_state" });
    assert.match(JSON.stringify(state), /"screenRamAddress":"\$0400"/);

    // A PRG from $C000 to $E0FF: its bytes at $D000 belong into RAM, where the program reads them with I/O banked out.
    const body = Buffer.alloc(0x2100);
    Buffer.from("78a9348501ad00d08d00c3ad00d18d01c3a93785014c15c0", "hex").copy(body);
    body.fill(0x5a, 0x1000, 0x2000);
    body.fill(0xa5, 0x2000);
    const prgPath = path.join(directory, "io.prg");
    const symbolsFile = path.join(directory, "io.lbl");
    fs.writeFileSync(prgPath, Buffer.concat([Buffer.from([0x00, 0xc0]), body]));
    fs.writeFileSync(symbolsFile, "al C:c015 .frame_tick\n");
    await call("c64_program", { op: "run_prg", path: prgPath });
    const under = await call("c64_memory", { op: "read", address: "$D800", length: 4, bank: "ram" });
    assert.equal(under.hexData, "$5A5A5A5A");
    const loaded = await call("c64_test", {
      op: "run_scenario", program: { prgPath, symbolsFile }, frameClock: { label: "frame_tick" }, maxFrames: 3,
      timeline: [{ frame: 1, assert: [{ memory: { at: "$C300", type: "u16", equals: 0x5a5a } }] }],
    });
    assert.equal(loaded.passed, true, JSON.stringify(loaded));

    // Eight sprites on a bad line leave the CPU almost no cycle there; the program counts its frames itself.
    const counted = assemblyToPrgDetailed(rasterProgram(250, ` lda #0
 sta $c201
 sta $c202
 lda #$ff
 sta $d015
 ldx #0
spry: lda #45
 sta $d001,x
 inx
 inx
 cpx #16
 bne spry
 ldx #0
 lda #40
sprx: sta $d000,x
 clc
 adc #24
 inx
 inx
 cpx #16
 bne sprx`, ` inc $c201
 bne done
 inc $c202
done:`, "main: inc $c300\n jmp main"));
    const sprites = path.join(directory, "sprites.prg");
    fs.writeFileSync(sprites, counted.prg);
    for (const rasterLine of [51, 59, 0]) {
      const run = await call("c64_test", {
        op: "run_scenario", program: { prgPath: sprites }, frameClock: { rasterLine }, maxFrames: 41, verbose: true,
        timeline: [0, 1, 40].map((frame) => ({ frame, assert: [{ memory: { at: "$C201", type: "u16", min: 0 } }] })),
      });
      const [first, second, last] = run.steps.map((step) => step.asserts[0].observed);
      assert.deepEqual([second - first, last - first], [1, 40], `raster line ${rasterLine}`);
    }
  }));
});

// The KERNAL's serial routine clears the timer flag with one read of $DC0D and asks for it with the next one. This loop
// does the same with a flag that is certainly old, and collects what the second read returns.
const flagReader = `* = $c000
 sei
 lda #$7f
 sta $dc0d
loop: lda #0
 sta $dc07
 lda #20
 sta $dc06
 lda #$19
 sta $dc0f
 ldx #40
wait: dex
 bne wait
stop: nop
 nop
 nop
 nop
 lda $dc0d
 lda $dc0d
 and #2 ; timer B: timer A still runs and may end between the two reads
 ora flags
 sta flags
 inc passes
 jmp loop
flags: .byte 0
passes: .byte 0
`;

test("[A:TOOL-975] x64sc: a memory read does not bring back a CIA flag that the program has cleared", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":88", vice }, async (call) => {
    const reads = {
      "the screen": { op: "read_screen" },
      "the I/O area": { op: "read", address: "$D000", length: 4096 },
      "the mirrors of CIA 1": { op: "read", address: "$DC10", length: 240 },
    };
    await call("c64_program", { op: "upload_run_asm", program: flagReader });
    for (const [name, args] of Object.entries(reads)) {
      const { checkpoint } = await call("c64_debug", { op: "create_checkpoint", address: "stop", waitMs: 20_000 });
      await call("c64_memory", args);
      const before = (await call("c64_memory", { op: "read", address: "flags", length: 2 })).hexData;
      await call("c64_debug", { op: "delete_checkpoint", id: checkpoint.id });
      await call("c64_debug", { op: "continue_execution" });
      await call("c64_memory", { op: "wait_until", condition: { type: "changed", address: "passes", length: 1 }, timeoutMs: 20_000 });
      const flags = (await call("c64_memory", { op: "read", address: "flags", length: 1 })).hexData;
      assert.equal(flags, "$00", `after a read of ${name} (before: ${before})`);
    }
  }));
});

test("[A:TOOL-975] x64sc: diagnose directly before two reads of a CIA flag does not bring the flag back", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":88", vice }, async (call) => {
    // The one place where six register reads in a stop do harm; five do not.
    await call("c64_program", { op: "upload_run_asm", program: flagReader.replace("stop: nop\n nop\n nop\n nop\n lda", "stop: lda") });
    const { checkpoint } = await call("c64_debug", { op: "create_checkpoint", address: "stop", waitMs: 20_000 });
    await call("c64_debug", { op: "diagnose" });
    await call("c64_debug", { op: "delete_checkpoint", id: checkpoint.id });
    await call("c64_debug", { op: "continue_execution" });
    await call("c64_memory", { op: "wait_until", condition: { type: "changed", address: "passes", length: 1 }, timeoutMs: 20_000 });
    assert.equal((await call("c64_memory", { op: "read", address: "flags", length: 1 })).hexData, "$00");
  }));
});

test("[A:TCH-110] [A:TOOL-031] run_crt starts the served cartridge; the next program start and a reset find BASIC without it, and the REU stays", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const directory = workDirectory(t);
  // The 8 KB image of the served source in a CRT file with one CHIP packet, as cartconv -t normal writes it.
  const rom = Buffer.from(assemblyToPrgDetailed(servedBlock("c64://gamedev/toolchain", "Cartridge image (CRT)", "asm")).prg).subarray(2);
  const header = Buffer.alloc(0x40), chip = Buffer.alloc(0x10);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 0x10);
  header.writeUInt16BE(0x0100, 0x14);
  header[0x19] = 1; // EXROM low, GAME high: 8 KB at $8000
  chip.write("CHIP", 0, "latin1");
  chip.writeUInt32BE(0x10 + rom.length, 4);
  chip.writeUInt16BE(0x8000, 12);
  chip.writeUInt16BE(rom.length, 14);
  const file = path.join(directory, "game.crt");
  fs.writeFileSync(file, Buffer.concat([header, chip, rom]));
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":87", vice, viceArgs: "-reu" }, async (call) => {
    const shows = async (text) => assert.equal((await call("c64_memory", { op: "wait_for_text", pattern: text, timeoutMs: 60_000 })).matched, true, text);
    for (let round = 0; round < 2; round++) {
      await call("c64_program", { op: "run_crt", path: file });
      await shows("CARTRIDGE RUNS");
      await call("c64_program", { op: "upload_run_basic", program: '10 PRINT "BASIC";PEEK(55)+256*PEEK(56);"REU";PEEK(57088)AND16' });
      await shows("BASIC 40960 REU 16"); // a cartridge at $8000 would leave 32768
    }
    await call("c64_program", { op: "run_crt", path: file });
    await shows("CARTRIDGE RUNS");
    await call("c64_system", { op: "reset" });
    await shows("38911 BASIC BYTES FREE");
  }));
});
