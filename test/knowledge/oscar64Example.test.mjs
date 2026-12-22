// The C program of c64://gamedev/toolchain section 1. CI has no Oscar64, so the fixture holds the PRG that the compiler made from
// exactly the served source; x64sc runs it. With an Oscar64 of the same version the fixture is compared with a new build.
// Update the fixture: OSCAR64_FIXTURE=write C64BRIDGE_TOOL_OSCAR64=<path> node scripts/run-tests.mjs test/knowledge/oscar64Example.test.mjs
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { servedBlock, withMachine } from "../helpers/servedCode.mjs";
import { repoRoot } from "./gdevSupport.mjs";

const FIXTURE = path.join(repoRoot, "test/fixtures/knowledge/gamedev-1/oscar64-example.json");
const source = () => servedBlock("c64://gamedev/toolchain", "Complete C program", "c");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const readFixture = () => JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

/** Compiles the served source; the result is the same in every directory. */
function build(compiler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oscar64-example-"));
  try {
    fs.writeFileSync(path.join(dir, "main.c"), source());
    const output = execFileSync(compiler, ["-v", "-n", "-g", "-o=main.prg", "main.c"], { cwd: dir, encoding: "utf8" });
    return { version: /oscar64 (\d[\w.]*)/i.exec(output)?.[1], prg: fs.readFileSync(path.join(dir, "main.prg")) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

knowledgeTest(["TCH-111"], "the recorded PRG was compiled from the served C source", () => {
  const compiler = process.env.C64BRIDGE_TOOL_OSCAR64;
  if (compiler && process.env.OSCAR64_FIXTURE === "write") {
    const { version, prg } = build(compiler);
    fs.writeFileSync(FIXTURE, `${JSON.stringify({ compiler: "oscar64", version, arguments: "-n -g", sourceSha256: sha256(source()), prg: prg.toString("base64") }, null, 2)}\n`);
  }
  const fixture = readFixture();
  assert.equal(sha256(source()), fixture.sourceSha256, "the served source changed: write the fixture again");
  if (!compiler) return;
  const { version, prg } = build(compiler);
  if (version === fixture.version) assert.equal(prg.toString("base64"), fixture.prg);
});

viceKnowledgeTest(["TCH-111"], "the C program moves the sprite with the joystick, shows fire, stops at the edge, and splits the border at two raster lines", { display: true }, async (t, vice) => {
  const prg = Buffer.from(readFixture().prg, "base64");
  await withMachine(vice, {}, async (m) => {
    // The joystick in port 2 is VICE's I/O simulation, which the monitor sets; its lines are active low.
    await m.client.resourceSet("JoyPort2Device", 37);
    await m.client.joyportSet(2, 0x1f);
    await m.load(prg);
    await m.type("RUN\r");
    const sprite = async () => { const r = await m.peek(0xd000, 0x28); return { x: r[0] | ((r[0x10] & 1) << 8), y: r[1], colour: r[0x27] & 15, on: r[0x15] & 1 }; };
    const until = async (done, what) => {
      const limit = Date.now() + 120_000;
      for (;;) {
        const at = await sprite();
        if (done(at)) return at;
        assert.ok(Date.now() < limit, `${what}: ${JSON.stringify(at)}`);
      }
    };
    assert.deepEqual(await until((s) => s.on === 1 && s.y === 140 && s.colour === 7, "the program runs"), { x: 172, y: 140, colour: 7, on: 1 });
    await m.client.joyportSet(2, 0x1f & ~0x08 & ~0x10); // right and fire
    await until((s) => s.x > 260 && s.colour === 1, "right with fire, past x 255");
    assert.equal((await until((s) => s.x === 320, "the right edge")).y, 140);
    await m.client.joyportSet(2, 0x1f & ~0x01 & ~0x04); // up and left
    const corner = await until((s) => s.x === 24 && s.y === 50, "the upper left corner");
    assert.equal(corner.colour, 7);
    // Each write to the border: the raster line and the new colour.
    const line = new Map((await m.client.registersAvailable()).map((r) => [r.name, r.id])).get("LIN");
    const checkpoint = await m.client.checkpointCreate({ start: 0xd020, end: 0xd020, stopOnHit: true, operations: { store: true } });
    const writes = new Set();
    const limit = Date.now() + 120_000;
    for (let hits = 0; hits < 6;) {
      const before = (await m.client.checkpointGet(checkpoint.id)).hitCount;
      // Every command stops the CPU too, so it runs on until a write has stopped it.
      do {
        assert.ok(Date.now() < limit, `${hits} writes`);
        await m.client.exitMonitor();
      } while ((await m.client.checkpointGet(checkpoint.id)).hitCount === before);
      const row = (await m.client.registersGet()).find((r) => r.id === line).value;
      writes.add(`${row}:${(await m.client.memGet(0xd020, 0xd020))[0] & 15}`);
      hits += 1;
    }
    await m.client.checkpointDelete(checkpoint.id);
    assert.deepEqual([...writes].sort(), ["201:2", "41:14"]);
  });
});
