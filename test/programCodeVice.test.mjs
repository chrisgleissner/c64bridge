// c64_program run_js on a real x64sc: that no frame is lost or counted twice, where the picture lies, and what the chips,
// the KERNAL and the drive do, which programCode.test.mjs has only as a model. Skipped without VICE (see
// test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import { RIGHT, WRONG } from "./fixtures/judgeCorpus.mjs";
import { AUTOSTART } from "./fixtures/startCorpus.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { ViceBackend } from "../src/device.js";
import { CODE_EXAMPLE } from "../src/tools/registry/programCode.js";
import { programModule } from "../src/tools/registry/program.js";
import { assemblyToPrg } from "../src/tools/translation/assembler.js";
import { gateVice, viceCommand, withViceLock } from "./helpers/knowledgeVice.mjs";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Calls the operation on emulators of its own; `cancelAfter` begins when no other test has VICE. */
async function call(vice, args, cancelAfter) {
  const settings = { VICE_TEST_TARGET: "", VICE_BINARY: vice.binary, VICE_VISIBLE: "false", VICE_WARP: "true", VICE_ARGS: "-sounddev dummy -drive8type 1541", ...(vice.env.XDG_DATA_HOME ? { XDG_DATA_HOME: vice.env.XDG_DATA_HOME } : {}) };
  const before = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  try {
    return await withViceLock(async () => {
      const controller = new AbortController();
      if (cancelAfter) setTimeout(() => controller.abort(new Error("enough")), cancelAfter);
      const backend = new ViceBackend({ host: "127.0.0.1", port: 6653 });
      const client = { viceRunsHere: async () => true, viceExclusiveMonitor: (fn) => backend.withExclusiveMonitor(fn), viceSecondEmulator: (options, fn) => backend.withSecondEmulator(options, fn) };
      const result = await programModule.invoke("c64_program", { op: "run_js", ...args }, { client, rag: {}, logger: quiet, signal: controller.signal, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} });
      return { result, text: result.content[0].text, log: result.content[0].text.split("\n").filter((line) => /^\d+: /.test(line)).map((line) => line.replace(/^\d+: /, "")) };
    });
  } finally {
    await ViceBackend.endAllSessions();
    await ViceBackend.quitManagedProcesses(2_000);
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

const vicetest = (title, fn) => test(`real VICE: ${title}`, { timeout: 300_000 }, async (t) => {
  const vice = gateVice(t);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-code-vice-"));
  try { if (vice) await fn((args, cancelAfter) => call(vice, args, cancelAfter), vice, directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

/** Counts frames, shows a red band from line 100 on, and a white sprite at the first place of the text. */
const BAND = `* = $c000
start: sei
  lda #$ff
  ldx #62
fill: sta $0340,x
  dex
  bpl fill
  lda #13
  sta $07f8
  lda #24
  sta $d000
  lda #50
  sta $d001
  lda #1
  sta $d027
  sta $d015
main: lda #100
wait: cmp $d012
  bne wait
band: lda #2
  sta $d020
  lda #110
till: cmp $d012
  bne till
  lda #6
  sta $d020
  inc count
  jmp main
count: .byte 0`;

/** Waits for fire; then a raster interrupt moves `x` with the joystick and counts `score` up at each step. */
const FOLLOWED = `* = $c000
start: ldx #9
text: lda title,x
  sta $0400,x
  dex
  bpl text
fire: lda $dc00
  and #$10
  bne fire
  sei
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
idle: jmp idle
irq: lda #1
  sta $d019
  lda $dc00
  and #8
  bne left
  inc x
  jmp count
left: lda $dc00
  and #4
  bne done
  dec x
count: inc score
  bne done
  inc score+1
done: jmp $ea81
title: .byte 16,18,5,19,19,32,6,9,18,5
x: .byte 90
score: .word 0`;

vicetest("the example of the help runs as it stands and finds the difference of two versions", async (run) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-code-"));
  fs.writeFileSync(path.join(folder, "new.asm"), FOLLOWED);
  fs.writeFileSync(path.join(folder, "old.asm"), FOLLOWED.replace("lda #100", "lda #120"));
  const { op: _op, ...example } = CODE_EXAMPLE;
  const { text, result } = await run({ ...example, path: path.join(folder, example.path), compare: path.join(folder, example.compare) });
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /^Ran new\.asm and old\.asm: \d+ frames each, .*\nResult: \d+\nThe logs differ in 2 of \d lines \(- new\.asm, \+ old\.asm; frame: text\):\n- \d+: line 100 cycle \d+\n\+ \d+: line 120 cycle \d+\n/, text);
  assert.match(text, /new-asm-end\.png, .*old-asm-end\.png/);
});

vicetest("every frame is counted once, with and without a function, and at an address", async (run) => {
  const { log, text } = await run({ program: BAND, code: `
    run(3);
    let before = peek("count");
    const passed = () => { const now = peek("count"), all = (now - before) & 255; before = now; return all; };
    run(200); log(passed());
    let wrong = 0;
    run(300, () => { if (passed() !== 1) wrong += 1; });
    log(wrong);
    const lines = new Set();
    let hits = 0;
    at("band", (cpu) => { hits += 1; lines.add(cpu.line); });
    run(100); at("band"); run(10);
    log(hits, [...lines], passed(), frame);` });
  assert.deepEqual(log, ["200", "0", "100 [100] 110 613"], text);
});

vicetest("the coordinates of the picture are those of sprites and raster lines on both standards", async (run) => {
  const { text, result } = await run({ program: BAND, bothStandards: true, code: `
    run(5);
    const band = column(360), at = band.findIndex(([, colour]) => colour === 2);
    log(band[at][0], band[at + 1][0], band[at + 1][1]);
    log(pixel(23, 51) === 1, pixel(24, 51), pixel(47, 71), pixel(48, 51) === 1, pixel(24, 72) === 1);
    log(row(60)[1][0], picture().pixels.length === picture().width * picture().height);
    shot("band");` });
  assert.equal(result.isError ?? false, false, text);
  assert.match(text, /The logs have the same 3 lines, in the same frames\./, text);
  assert.match(text, /pal-band\.png, .*ntsc-band\.png/);
});

vicetest("chips, port of the CPU, joystick and SID are what the program would see", async (run) => {
  const { log, text } = await run({ program: BAND, code: `
    run(2);
    peek(0xd021);
    poke("$D418", 0x1f); poke(0xd021, 0xf5); poke(0xc800, [1, 2]);
    log(peek(0xd021), peek("$D418"), word(0xc800), peek(1).toString(16));
    joy2("fire left"); run(1); log(peek(0xdc00) & 31);
    joy2(""); run(1); log(peek(0xdc00) & 31, peek("start") === 0x78);
    const { line, cycle, sp, pc } = cpu();
    log(line < 2, cycle < 63, sp > 0xf0, pc > 0xc000);` });
  assert.deepEqual(log, ["5 31 513 37", "11", "31 true", "true true true true"], text);
});

vicetest("keys reach a BASIC program, a disk takes its file, and a reset starts it again", async (run) => {
  const { log, text } = await run({ disk: { files: [] }, program: '10 INPUT "NAME";N$\n20 PRINT "HELLO ";N$\n30 OPEN 2,8,2,N$+",S,W"\n40 PRINT#2,"X"\n50 CLOSE 2\n60 PRINT "DONE"', code: `
    type("ada{RETURN}");
    log(run(1500, () => screen().includes("DONE")), screen().split("\\n").find((line) => line.includes("HELLO")));
    reset();
    log(frame, run(100, () => screen().includes("NAME?")), screen().includes("HELLO"));` });
  assert.deepEqual(log, ["true HELLO ADA", "0 true false"], text);
  assert.match(text, /\nDisk: \+ "ADA" \(SEQ, 1 block\)\.$/);
});

vicetest("a BRK and a JAM end the run with their place, whether the code looks at each frame or not", async (run) => {
  for (const step of ["run(200)", "run(200, () => {})"]) {
    const crash = await run({ program: BAND.replace("inc count", "inc count\n  lda count\n  cmp #20\n  beq bad").replace("count: ", "bad: brk\ncount: "), code: `${step};\nlog("no");` });
    assert.match(crash.text, /^Ran (19|20|21) frames .*\nStopped in frame (19|20|21): the program crashed: BRK at bad \(\$C0/, crash.text);
    const halt = await run({ program: BAND.replace("inc count", "inc count\n  lda count\n  cmp #20\n  beq bad").replace("count: ", "bad: .byte 2\ncount: "), code: `${step};\nlog("no");` });
    assert.match(halt.text, /the CPU halted at a JAM opcode at bad \(\$C0/, halt.text);
  }
});

vicetest("a program that reads timers and the raster line is equal to itself", async (run) => {
  const code = "for (let i = 0; i < 3; i += 1) { run(7); log(peek(0xdc04), peek(0xdc05), peek(0xd012), peek(0xa2), cpu().line, cpu().cycle); }";
  const runs = [];
  for (let n = 0; n < 3; n += 1) runs.push(await run({ program: "* = $c000\nstart: jmp start", compare: "* = $c000\nstart: jmp start", code }));
  for (const { text } of runs) assert.ok(!/differ/.test(text), text);
});

vicetest("two versions of a program are compared, and a cancelled call leaves nothing", async (run) => {
  const { text } = await run({ program: BAND, compare: BAND.replace("#110", "#112"), code: "run(3); log('band', column(360)); log('count', peek('count'));" });
  assert.match(text, /^Ran first and second: 3 frames each, .*\nThe logs differ in 1 of 2 lines \(- first, \+ second; frame: text\):\n- 3: band .*\[110,6\].*\n\+ 3: band .*\[112,6\]/, text);
  const { text: cancelled, result } = await run({ program: BAND, code: "run(() => false);" }, 6_000);
  assert.equal(result.isError, true);
  assert.match(cancelled, /enough|cancel/);
});

vicetest("a program that does not start gives the cause, and others run", async (run) => {
  const body = "start: lda #1\n sta $0400\nmain: jmp main";
  const rom = await run({ program: `*=$a000\n${body}`, code: "run(5);" });
  assert.match(rom.text, /\nStopped in frame 0: The program did not start: it loads from \$A000 to \$A007 into the RAM below the ROM/, rom.text);
  const zero = await run({ program: `*=$00a5\n${body}\n *=$0c00\n .byte 1`, code: "run(5);" });
  assert.match(zero.text, /Stopped in frame 0: The program did not start: its PRG loads from \$00A5 to \$0C00, over the zero page/, zero.text);
  const line = await run({ program: `*=$0801\n${body}`, code: "run(() => false);" });
  assert.match(line.text, /Stopped in frame 100: The program did not start: RUN looks for a BASIC line at \$0801, but the output begins there with start \(\$0801, line 2\)/, line.text);
  assert.equal(line.result.isError, true);
  const good = await run({ program: `*=$0801\n .word next\n .word 10\n .byte $9e, "2061", 0\nnext: .word 0\n${body}`, code: "run(5); return peek(0x400);" });
  assert.match(good.text, /\nResult: 1$/m, good.text);
  const vector = await run({ program: AUTOSTART, code: "return run(60);" });
  assert.match(vector.text, /^Ran 60 frames .*\nResult: false$/m, vector.text);
});

vicetest("a BRK that the program's own interrupt handler takes ends the run, and one that the program uses does not", async (run) => {
  for (const wait of ["run(60)", "run(60, () => {})"]) {
    const taken = await run({ program: WRONG["a BRK that the interrupt handler takes for an interrupt"].source, code: `${wait}; log("no");` });
    assert.match(taken.text, /\nStopped in frame 40: the program crashed: BRK at bad\+5 \(\$C0[0-9A-F]{2}, line \d+\); the interrupt handler irq \(\$C0[0-9A-F]{2}, line \d+\) took it for an interrupt/, taken.text);
    const { log, text } = await run({ program: RIGHT["calls through BRK"], code: `${wait}; ${wait}; log(frame, peek("calls") > 0);` });
    assert.deepEqual(log, ["120 true"], text);
  }
});

/** The upper and lower border open, text moved by both scroll registers, and sprites in the borders, one of them wide and one high. */
const OPEN = (d011, d016) => `* = $c000
start: sei
  ldx #62
fill: txa
  eor #$a5
  sta $0340,x
  dex
  bpl fill
  lda #13
  sta $07f8
  sta $07f9
  sta $07fa
  ldx #17
set: lda value,x
  ldy place,x
  sta $d000,y
  dex
  bpl set
  lda #$a5
  sta $3fff
main: lda #249
bottom: cmp $d012
  bne bottom
  lda #${d011 - 8}
  sta $d011
top: lda $d012
  bne top
  lda #${d011}
  sta $d011
  jmp main
place: .byte $15, 0, 1, 2, 3, 4, 5, $10, $1c, $1d, $17, $25, $26, $27, $28, $29, $16, $20
value: .byte 7, 24, 255, 100, 20, 90, 240, 4, 2, 1, 4, 3, 4, 1, 7, 13, ${d016}, 11`;

/** The colours of a PNG with 8 bits for each part of a colour, one text for each pixel. */
function pngPixels(png) {
  const parts = [];
  let width, height, bytes;
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    const body = png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
    const kind = png.toString("latin1", at + 4, at + 8);
    if (kind === "IHDR") { width = body.readUInt32BE(0); height = body.readUInt32BE(4); assert.equal(body[8], 8); bytes = { 0: 1, 2: 3, 3: 1, 6: 4 }[body[9]]; }
    if (kind === "IDAT") parts.push(body);
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const row = width * bytes;
  const out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < row; x += 1) {
    const left = x >= bytes ? out[y * row + x - bytes] : 0, up = y > 0 ? out[(y - 1) * row + x] : 0, corner = y > 0 && x >= bytes ? out[(y - 1) * row + x - bytes] : 0;
    const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
    out[y * row + x] = raw[y * (row + 1) + 1 + x] + [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner][raw[y * (row + 1)]];
  }
  return { width, height, colours: Array.from({ length: width * height }, (_, index) => out.toString("hex", index * bytes, index * bytes + bytes)) };
}

vicetest("open borders, sprites in them and scrolled text are pixel by pixel those of a picture that VICE saves itself", async (run, vice, directory) => {
  for (const [standard, d011, d016] of [["-pal", 0x1e, 0xcd], ["-ntsc", 0x18, 0xc3]]) {
    const [prg, png, commands] = ["p.prg", "p.png", "m.mon"].map((name) => path.join(directory, `${standard}-${name}`));
    fs.writeFileSync(prg, assemblyToPrg(OPEN(d011, d016)));
    fs.writeFileSync(commands, `load "${prg}" 0\nkeybuf sys49152\\x0d\n`);
    const { command, args, env } = viceCommand(vice, ["-default", standard, "-console", "-warp", "-sounddev", "dummy", "-initbreak", "ready", "-moncommands", commands, "-limitcycles", "12000000", "-exitscreenshot", png], { timeoutSec: 120, lock: false });
    await withViceLock(() => new Promise((resolve) => { spawn(command, args, { env, stdio: "ignore" }).on("close", resolve); }));
    const saved = pngPixels(fs.readFileSync(png));
    const { text, result } = await run({ path: prg, bothStandards: true, code: `
      run(60);
      const { width, height, pixels } = picture();
      log(width, height, pixel(40, 260) !== 11, pixel(100, 262), pixel(100, 30), row(100)[1][0]);
      for (let at = 0; at < pixels.length; at += 3000) log("*" + pixels.slice(at, at + 3000).reduce((all, colour) => all + colour.toString(16), ""));` });
    assert.equal(result.isError ?? false, false, text);
    const log = fs.readFileSync(new RegExp(`\\S+log-${standard === "-pal" ? "PAL" : "NTSC"}\\.txt`).exec(text)[0], "utf8").trim().split("\n").map((line) => line.replace(/^\d+: /, ""));
    assert.match(log[0], new RegExp(`^${saved.width} ${saved.height} true `), "the lower border is open");
    const pixels = log.slice(1).map((line) => line.slice(1)).join("");
    assert.equal(pixels.length, saved.colours.length);
    // Each colour here is one colour there.
    const names = new Map();
    let wrong = 0;
    saved.colours.forEach((colour, index) => { if (!names.has(pixels[index])) names.set(pixels[index], colour); if (names.get(pixels[index]) !== colour) wrong += 1; });
    assert.equal(wrong, 0, standard);
    assert.ok(names.size >= 7 && new Set(names.values()).size === names.size, `${names.size} colours`);
  }
});

vicetest("the ROM is seen with its own word, and a run without a disk has no drive", async (run) => {
  const { log, text } = await run({ program: "10 POKE 57344,7:POKE 1024,1:LOAD\"X\",8", code: `
    run(200, () => screen().includes("ERROR"));
    log(peek(0xe000), peek("cpu $E000"), word("cpu $FFFC").toString(16), peek("cpu $D021"), /DEVICE NOT PRESENT/.test(screen()));` });
  assert.deepEqual(log, ["7 133 fce2 6 true"], text);
});

/** 2 + (count - 1) * 5 + 4 + 2 + 6 cycles from the first instruction to the end of the RTS; `slow` takes many frames. */
const TIMED = `* = $c000
start: sei
  lda #$0b
  sta $d011
  jmp *
short: ldx #5
loop: dex
  bne loop
  nop
  rts
slow: ldy #0
outer: ldx #0
inner: dex
  bne inner
  dey
  bne outer
  rts
sum: clc
  adc $02
  sta $03
  rts`;

vicetest("call gives the cycles of a routine to the cycle, over many frames as well", async (call) => {
  const { log, text } = await call({ program: TIMED, code: `
    run(3);
    const short = []; for (let index = 0; index < 40; index++) short.push(call("short").cycles);
    log(new Set(short).size, short[0], call("slow").cycles);
    let wrong = 0; for (let a = 0; a < 200; a += 7) { poke(2, a); const got = call("sum", { a: 50 }); if (got.a !== ((a + 50) & 255) || peek(3) !== got.a) wrong++; }
    log(wrong, cpu.pc === 0xc006);` });
  // slow: LDY 2; 256 times LDX 2, 256 DEX and BNE with 1279, DEY 2 and BNE 3, the last one 2; RTS 6.
  assert.deepEqual(log, [`1 ${2 + 5 * 2 + 4 * 3 + 2 + 2 + 6} ${2 + 256 * (2 + 1279 + 2 + 3) - 1 + 6}`, "0 true"], text);
});

vicetest("disassemble reads the program of the RAM and the ROM that the CPU sees", async (run) => {
  const { log, text } = await run({
    program: "* = $c000\nstart: inc count\n jmp start\ncount: .byte 0",
    code: 'run(2); log(disassemble("start", 2)); log(disassemble("cpu $ff48", 1));',
  });
  assert.match(text, /\n\d+: start:\nC000 EE06C0 INC \$C006 ;count\nC003 4C00C0 JMP \$C000 ;start\n\d+: FF48 48 PHA\b/, text);
  assert.equal(log.length, 2, text);
});
