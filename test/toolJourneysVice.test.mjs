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
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

/** Registers a test that runs `body(call)` on a private VICE; `tools` are the external commands that it needs. */
function viceTest(name, body, { tools = [] } = {}) {
  test(`real VICE: ${name}`, async (t) => {
    const vice = gateVice(t, { display: true, tools });
    if (!vice) return;
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":155", vice }, body));
  });
}

const byteAt = async (call, address) => parseInt((await call("c64_memory", { op: "read", address, length: 1 })).hexData.replace("$", ""), 16);

viceTest("a temporary checkpoint with a condition in busy code stops when the condition holds", async (call) => {
  await call("c64_program", { op: "upload_run_asm", program: "* = $c000\nstart: inc $d020\nloop: jsr sub\n jmp loop\nsub: inc $fb\n rts" });
  const hit = await call("c64_debug", { op: "create_checkpoint", address: "sub", temporary: true, condition: "@$fb == 7", waitMs: 10_000 });
  assert.deepEqual([hit.hit, hit.cpu], [true, "stopped"], JSON.stringify(hit));
  assert.equal(await byteAt(call, "$FB"), 7);
  assert.deepEqual((await call("c64_debug", { op: "list_checkpoints" })).checkpoints, []);
});

viceTest("profile_frame finds the end of a routine and names an exit that is not reached", async (call) => {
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
});

viceTest("a zero-page variable defined with = in a 64tass project is known by its name", async (call) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "journey-project-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "main.asm"), "lives = $02\n * = $c000\nstart lda #3\n sta lives\nl inc lives\n jmp l\n");
  fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({
    name: "vars", toolchain: { kind: "64tass" }, sources: ["src/main.asm"], entry: "src/main.asm",
    segments: [{ name: "code", start: 0xc000, end: 0xcfff, kind: "code" }],
  }));
  const built = await call("c64_project", { op: "build", dir });
  assert.equal(built.ok, true, JSON.stringify(built));
  await call("c64_program", { op: "run_prg", path: built.prgPath });
  const traced = await call("c64_debug", { op: "trace", address: "lives", maxHits: 5 });
  assert.match(JSON.stringify(traced), /INC .*l\b/, "the store to the variable is traced by its name");
}, { tools: ["64tass"] });
