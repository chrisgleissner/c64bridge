// Calls that a developer makes while building small programs, on a real x64sc behind the MCP server: checkpoints in busy
// code, cycles of a routine, joystick taps under warp, cartridges with labels, and the screen reader in bitmap mode.
// Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import net from "node:net";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

/** Registers a test that runs `body(call, t)` on a private VICE. */
function viceTest(name, body) {
  test(`real VICE: ${name}`, async (t) => {
    const vice = gateVice(t, { display: true });
    if (!vice) return;
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":155", vice }, (call) => body(call, t)));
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
