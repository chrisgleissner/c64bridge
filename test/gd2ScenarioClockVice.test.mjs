// The frame clocks of c64_test on a real x64sc: an address of the KERNAL, a BASIC program without SYS and a frame counter,
// and the matrix keys that a joystick in port 1 presses. Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { basicToPrg } from "../src/tools/translation/basicTokenizer.js";

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), "clock-vice-"));

function build(dir, name, source) {
  const { prg, symbols } = assemblyToPrgDetailed(source);
  const files = { prgPath: path.join(dir, `${name}.prg`), symbolsFile: path.join(dir, `${name}.lbl`) };
  fs.writeFileSync(files.prgPath, prg);
  fs.writeFileSync(files.symbolsFile, [...symbols].map(([label, address]) => `al C:${address.toString(16).padStart(4, "0")} .${label}`).join("\n"));
  return files;
}

/** Counts frames in `count`, moves `held` while fire is pressed on port 2 and jams at frame 700. */
const COUNTER = `* = $0801
 .word next, 10
 .byte $9e, "2061", 0
next: .word 0
start: sei
 lda #0
 sta count
 sta count+1
 sta held
loop: lda #251
on: cmp $d012
 bne on
off: cmp $d012
 beq off
tick: inc count
 bne low
 inc count+1
low: lda $dc00
 and #$10
 bne free
 inc held
free: lda count
 cmp #<700
 bne loop
 lda count+1
 cmp #>700
 bne loop
dead: .byte 2
count: .word 0
held: .byte 0
`;

test("[A:TOOL-594d A:TOOL-594e A:GDEV-628c] x64sc: a scenario with a frame counter gives the same results, and the program goes on after the run", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const dir = directory();
  const program = build(dir, "count", COUNTER);
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":89", vice }, async (call) => {
    const timeline = [
      { frame: 10, input: { joy2: ["fire"] } },
      { frame: 60, input: { joy2: [] }, assert: [{ memory: { at: "count", type: "u16", equals: 60 } }] },
      { frame: 600, assert: [{ memory: { at: "count", type: "u16", equals: 600 } }, { memory: { at: "held", type: "u8", equals: 50 } }] },
    ];
    const run = (frameClock, steps = timeline) => call("c64_test", { op: "run_scenario", program, frameClock, maxFrames: 900, timeline: steps, verbose: true });
    const every = await run({ label: "tick" });
    assert.equal(every.passed, true, JSON.stringify(every.failed));
    assert.deepEqual(await run({ label: "tick", counter: "count" }), every);
    // A crash between two visited frames is reported with its own frame.
    const late = [{ frame: 5, input: { joy2: [] } }, { frame: 800, assert: [{ memory: { at: "count", type: "u16", equals: 800 } }] }];
    const crashes = [];
    for (const frameClock of [{ label: "tick" }, { label: "tick", counter: "count" }]) {
      const crashed = await run(frameClock, late);
      assert.deepEqual([crashed.failed[0].kind, crashed.failed[0].observed.symbol], ["crash", "dead"]);
      crashes.push(crashed.failed[0].frame);
    }
    assert.deepEqual(crashes, [700, 700]);

    const count = async () => (await call("c64_memory", { op: "read", address: "count", length: 2 })).hexData;
    const short = { op: "run_scenario", program, frameClock: { label: "tick", counter: "count" }, maxFrames: 5, timeline: [{ frame: 1, input: { joy2: [] } }] };
    await call("c64_test", short);
    const states = [await count(), await count(), await count(), await count()];
    assert.ok(new Set(states).size > 1 || states[0].replace(/[^0-9A-F]/g, "") === "BC02", `the program goes on: ${states}`);
    await call("c64_batch", { commands: [{ tool: "c64_test", args: short }, { tool: "c64_system", args: { op: "pause" } }] });
    const held = await count();
    assert.equal(await count(), held, "the pause in the same batch holds the program");
  }));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("[A:TOOL-594c A:TOOL-594d] x64sc: a BASIC program without SYS runs with a raster clock and with the KERNAL interrupt as clock", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const dir = directory();
  const prgPath = path.join(dir, "basic.prg");
  // Without the loop the program would end before frame 60.
  fs.writeFileSync(prgPath, basicToPrg('10 PRINT "STARTED"\n20 POKE 49152,PEEK(49152)+1\n30 IF (PEEK(56320) AND 16)=0 THEN PRINT "FIRE":END\n40 GOTO 30'));
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":90", vice }, async (call) => {
    const run = (frameClock, fire) => call("c64_test", {
      op: "run_scenario", program: { prgPath }, frameClock, maxFrames: 100, hardReset: true,
      timeline: [
        ...(fire ? [{ frame: 40, input: { joy2: ["fire"] } }] : []),
        { frame: 30, assert: [{ screenText: { text: "started", present: true } }, { screenText: { text: "fire", present: false } }] },
        { frame: 99, assert: [{ screenText: { text: "fire", present: true } }] },
      ].sort((a, b) => a.frame - b.frame),
    });
    for (const frameClock of [{ rasterLine: 251 }, { label: "$EA31" }]) {
      const fired = await run(frameClock, true);
      const idle = await run(frameClock, false);
      assert.deepEqual([fired.passed, idle.passed], [true, false], JSON.stringify([frameClock, fired.failed, idle.failed]));
    }
  }));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Reads all eight keyboard columns into `rows` in every pass. */
const MATRIX = `* = $0801
 .word next, 10
 .byte $9e, "2061", 0
next: .word 0
start: sei
loop: ldx #7
 lda #$7f
column: sta $dc00
 pha
 lda $dc01
 sta rows,x
 pla
 sec
 ror
 dex
 bpl column
 jmp loop
rows: .byte 0,0,0,0,0,0,0,0
`;

test("[A:GDEV-808 A:GDEV-809] x64sc: a joystick in port 1 presses the documented matrix keys in every column", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  // The table of the document against the key table of the KERNAL ($EB81: column * 8 + row, unshifted PETSCII).
  const text = fs.readFileSync(fileURLToPath(new URL("../data/gamedev/test-hook.md", import.meta.url)), "utf8");
  const table = [...text.matchAll(/^\| `\$([0-9A-F]{2})` \| (.+?) \| (.+?) \| (.+?) \| (.+?) \| (.+?) \|/gm)].map(([, column, ...keys]) => ({ column: parseInt(column, 16), keys }));
  assert.equal(table.length, 8);
  const names = { 0x14: "DEL", 0x0d: "RETURN", 0x1d: "CRSR right", 0x88: "F7", 0x85: "F1", 0x20: "SPACE", 0x13: "HOME", 0x5f: "arrow left", 0x5c: "pound", 0x01: "SHIFT", 0x04: "CTRL" };
  const dir = directory();
  const program = build(dir, "matrix", MATRIX);
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":91", vice }, async (call) => {
    const rom = (await call("c64_memory", { op: "read", address: "$EB81", length: 64 })).hexData.replace(/[^0-9A-Fa-f]/g, "");
    const kernal = Buffer.from(rom, "hex");
    table.forEach(({ column, keys }, index) => {
      assert.equal(column, 0xff ^ (1 << index));
      assert.deepEqual(keys, [0, 1, 2, 3, 4].map((row) => { const code = kernal[index * 8 + row]; return names[code] ?? String.fromCharCode(code); }), `column ${index}`);
    });
    const directions = ["up", "down", "left", "right", "fire"];
    const timeline = directions.flatMap((direction, row) => [
      { frame: 10 + row * 10, input: { joy1: [direction] } },
      { frame: 15 + row * 10, assert: Array.from({ length: 8 }, (_, column) => ({ memory: { at: `$${(rowsAddress + column).toString(16)}`, type: "u8", mask: 0x1f, equals: 0x1f ^ (1 << row) } })) },
    ]);
    // Attached to port 1, the simulated device also reads bits 5 to 7 as pressed.
    timeline.push({ frame: 70, input: { joy1: [] } }, { frame: 75, assert: [{ memory: { at: "rows", type: "u8", equals: 0x1f } }] });
    const result = await call("c64_test", { op: "run_scenario", program, frameClock: { rasterLine: 251 }, maxFrames: 80, timeline });
    assert.equal(result.passed, true, JSON.stringify(result.failed));
  }));
  fs.rmSync(dir, { recursive: true, force: true });
});
const rowsAddress = Number(assemblyToPrgDetailed(MATRIX).symbols.get("rows"));
