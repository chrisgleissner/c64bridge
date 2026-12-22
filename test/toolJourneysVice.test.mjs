// Calls that a developer makes while building small programs, on a real x64sc behind the MCP server: checkpoints in busy
// code, cycles of a routine, joystick taps under warp, cartridges with labels, and the screen reader in bitmap mode.
// Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

/** A test function that runs `body(call)` on a private VICE; `tools` are the external commands that it needs. */
function onVice(body, { tools = [] } = {}) {
  return async (t) => {
    const vice = gateVice(t, { display: true, tools });
    if (!vice) return;
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":155", vice }, body));
  };
}

const byteAt = async (call, address) => parseInt((await call("c64_memory", { op: "read", address, length: 1 })).hexData.replace("$", ""), 16);

test("real VICE: a temporary checkpoint with a condition in busy code stops when the condition holds", onVice(async (call) => {
  await call("c64_program", { op: "upload_run_asm", program: "* = $c000\nstart: inc $d020\nloop: jsr sub\n jmp loop\nsub: inc $fb\n rts" });
  const hit = await call("c64_debug", { op: "create_checkpoint", address: "sub", temporary: true, condition: "@$fb == 7", waitMs: 10_000 });
  assert.deepEqual([hit.hit, hit.cpu], [true, "stopped"], JSON.stringify(hit));
  assert.equal(await byteAt(call, "$FB"), 7);
  assert.deepEqual((await call("c64_debug", { op: "list_checkpoints" })).checkpoints, []);
}));

test("real VICE: profile_frame finds the end of a routine and names an exit that is not reached", onVice(async (call) => {
  // LDX (2), 200 times DEX (2) and BNE (3, the last time 2): 1,001 cycles, and 6 for the RTS.
  await call("c64_program", { op: "upload_run_asm", program: "* = $c000\nstart: sei\n lda #251\nframe: cmp $d012\n bne frame\n jsr work\nw2: cmp $d012\n beq w2\n jmp frame\nwork: ldx #200\nwloop: dex\n bne wloop\nlast: rts\nafter: rts" });
  const { routines } = await call("c64_debug", {
    op: "profile_frame", frameClock: { rasterLine: 100 }, frames: 10,
    routines: [{ entry: "work" }, { entry: "work", exit: "last" }, { entry: "work", exit: "after" }],
  });
  assert.deepEqual(routines.map((routine) => routine.calls), [10, 10, 10], JSON.stringify(routines));
  // The VIC takes no cycles below line 251, so the count is exact.
  assert.deepEqual(routines.map((routine) => routine.cycles), [1007, 1001, 1007].map((cycles) => ({ min: cycles, mean: cycles, max: cycles })));
  assert.match(routines[2].note, /exit \$[0-9A-F]{4} was not reached/);
  assert.equal(routines[0].note, undefined);
}));

/** Builds a 64tass project with one source for $C000-$CFFF. */
async function buildTass(call, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "journey-project-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "main.asm"), source);
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({
    name: "vars", toolchain: { kind: "64tass" }, sources: ["src/main.asm"], entry: "src/main.asm",
    segments: [{ name: "code", start: 0xc000, end: 0xcfff, kind: "code" }],
  }));
  const built = await call("c64_project", { op: "build", dir });
  assert.equal(built.ok, true, JSON.stringify(built));
  return built;
}

test("real VICE: a zero-page variable defined with = in a 64tass project is known by its name", onVice(async (call) => {
  const built = await buildTass(call, "lives = $02\n * = $c000\nstart lda #3\n sta lives\nl inc lives\n jmp l\n");
  await call("c64_program", { op: "run_prg", path: built.prgPath });
  const traced = await call("c64_debug", { op: "trace", address: "lives", maxHits: 5 });
  assert.match(JSON.stringify(traced), /INC .*l\b/, "the store to the variable is traced by its name");
}, { tools: ["64tass"] }));

test("real VICE: a crash is reported at the routine and not at a constant with a value below the address", onVice(async (call) => {
  const built = await buildTass(call, "BONUS = $c010\n * = $c000\nstart jmp draw\ndraw ldx #0\n .fill 32, $ea\n .byte $02\n");
  // The start reports the crash as an error.
  await assert.rejects(call("c64_program", { op: "run_prg", path: built.prgPath }), /draw\+34/);
  const report = JSON.stringify(await call("c64_debug", { op: "diagnose" }));
  assert.match(report, /draw\+34/);
  assert.doesNotMatch(report, /BONUS/);
}, { tools: ["64tass"] }));

// $C000 counts the frames in which fire is held on port 2, $C001 the presses.
const FIRE_COUNTER = `* = $c100
start: sei
 lda #0
 sta $c000
 sta $c001
frame: lda #251
wait: cmp $d012
 bne wait
again: cmp $d012
 beq again
 lda $dc00
 and #$10
 tax
 bne up
 inc $c000
 lda last
 beq up
 inc $c001
up: stx last
 jmp frame
last: .byte $10`;

test("[A:GDEV-619b] real VICE: a joystick tap lasts as many frames as asked, although VICE runs in warp mode", onVice(async (call) => {
  await call("c64_program", { op: "upload_run_asm", program: FIRE_COUNTER });
  const counts = async () => [await byteAt(call, "$C000"), await byteAt(call, "$C001")];
  const tap = (durationMs) => call("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "tap", durationMs });
  const seen = [];
  for (let taps = 0; taps < 10; taps += 1) {
    const [before] = await counts();
    const held = await tap(80);
    assert.equal(held.frames, 4);
    seen.push((await counts())[0] - before);
  }
  // The program looks once per frame, so it can miss one or see one more only when it looks at the raster line of the press.
  assert.ok(seen.every((frames) => frames >= 3 && frames <= 5), seen.join());
  assert.equal((await counts())[1], 10, "ten presses");
  const [before] = await counts();
  await tap(300);
  assert.ok(Math.abs((await counts())[0] - before - 15) <= 1);

  // A checkpoint in the program ends the tap, and the program stays there.
  await call("c64_debug", { op: "create_checkpoint", address: "up", condition: "@$c001 == 12" });
  const stopped = await tap(1000);
  assert.equal(stopped.interrupted, "checkpoint", JSON.stringify(stopped));
  assert.equal((await call("c64_debug", { op: "get_monitor_state" })).cpu, "stopped");
}));

test("real VICE: a joystick tap leaves a control held that was pressed before", onVice(async (call) => {
  await call("c64_program", { op: "upload_run_asm", program: "* = $c100\nloop: lda $dc00\n and #$1f\n sta $c000\n cmp #$07\n bne loop\n sta $c001\n jmp loop" });
  const joystick = (action, ...controls) => call("c64_input", { op: "joystick", port: 2, controls, action });
  const reads = (bytes) => call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$C000", bytes }, timeoutMs: 20_000 });
  await reads("$1F");
  await joystick("press", "right");
  await reads("$17");
  assert.deepEqual((await joystick("tap", "fire")).held, ["right"]);
  assert.equal(await byteAt(call, "$C001"), 7, "the program has seen right and fire together");
  await reads("$17");
  assert.deepEqual((await joystick("press", "fire")).held, ["right", "fire"]);
  await reads("$07");
  assert.deepEqual((await joystick("release", "fire")).held, ["right"]);
  await reads("$17");
  await joystick("release");
  await reads("$1F");
}));

// Starts from the reset vector and counts frames in $C000.
const CARTRIDGE = `* = $8000
 .word cold, cold
 .byte $c3,$c2,$cd,$38,$30
cold: stx $d016
 jsr $fda3
 jsr $fd50
 jsr $fd15
 jsr $ff5b
 sei
 lda #0
 sta $c000
line: lda #251
wait: cmp $d012
 bne wait
again: cmp $d012
 beq again
tick: inc $c000
 jmp line
 .fill $a000-*, $ff`;

test("[A:TCH-110b A:TCH-110c] real VICE: a cartridge runs with its labels, and a scenario tests it from a snapshot", onVice(async (call) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "journey-cartridge-"));
  const { prg, symbols } = assemblyToPrgDetailed(CARTRIDGE);
  const file = (name) => path.join(dir, name);
  // An 8 KB cartridge: the header (EXROM low, GAME high), then one CHIP packet for $8000.
  const header = Buffer.alloc(0x50);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 0x10);
  header.writeUInt16BE(0x0100, 0x14);
  header[0x19] = 1;
  header.write("CHIP", 0x40, "latin1");
  header.writeUInt32BE(0x2010, 0x44);
  header.writeUInt16BE(0x8000, 0x4c);
  header.writeUInt16BE(0x2000, 0x4e);
  fs.writeFileSync(file("cart.crt"), Buffer.concat([header, prg.subarray(2)]));
  fs.writeFileSync(file("cart.prg"), prg);
  fs.writeFileSync(file("cart.lbl"), [...symbols].map(([name, address]) => `al C:${address.toString(16)} .${name}\n`).join(""));
  await call("c64_program", { op: "run_crt", path: file("cart.crt"), symbolsFile: file("cart.lbl") });
  // The first frames after the start are the memory test of the KERNAL.
  await call("c64_memory", { op: "wait_until", condition: { type: "changed", address: "$C000", length: 1 }, timeoutMs: 20_000 });
  const traced = await call("c64_debug", { op: "trace", address: "tick", access: "execute", frames: 5 });
  assert.ok(traced.hits >= 4, JSON.stringify(traced));

  await call("c64_vice", { op: "snapshot_save", path: file("cart.vsf") });
  const result = await call("c64_test", {
    op: "run_scenario", snapshot: file("cart.vsf"), program: { prgPath: file("cart.prg"), symbolsFile: file("cart.lbl") },
    frameClock: { label: "tick" }, maxFrames: 40, timeline: [{ frame: 30, assert: [{ memory: { at: "$8009", equals: 0x8e } }] }],
  });
  assert.equal(result.passed, true, JSON.stringify(result));
}));

test("[A:TOOL-733b] real VICE: the screen reader tells a bitmap and reverse video from plain text", onVice(async (call) => {
  await call("c64_program", { op: "upload_run_basic", program: '10 PRINT CHR$(147);CHR$(18);"SELECTED"\n20 PRINT "PLAIN"\n30 GOTO 30', verify: true }).catch(() => {});
  await call("c64_memory", { op: "wait_for_text", pattern: "PLAIN", timeoutMs: 20_000 });
  const text = await call("c64_memory", { op: "read_screen" });
  assert.deepEqual([text.reverse, text.mode], ["0:0-7", undefined], JSON.stringify(text));
  await call("c64_program", { op: "upload_run_basic", program: "10 POKE 53265,59:POKE 53272,24\n20 GOTO 20" });
  await call("c64_memory", { op: "wait_until", condition: { type: "masked", address: "$D011", mask: "$20", value: "$20" }, timeoutMs: 20_000 });
  assert.match((await call("c64_memory", { op: "read_screen" })).mode, /bitmap/);
  assert.match((await call("c64_memory", { op: "wait_for_text", pattern: "READY" })).warnings[0], /not visible/);
}));
