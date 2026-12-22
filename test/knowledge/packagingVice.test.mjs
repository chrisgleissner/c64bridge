// The packaging recipes of c64://gamedev/toolchain section 4: the served command lines run as written on the built files, and
// the resulting D64 and CRT start on x64sc. Gating is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { servedBlock, withMachine } from "../helpers/servedCode.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const TOOLCHAIN = "c64://gamedev/toolchain";
const DISK = "Disk image (D64)";
const CARTRIDGE = "Cartridge image (CRT)";
const cartridge = () => servedBlock(TOOLCHAIN, CARTRIDGE, "asm");
const prg = (source) => Buffer.from(assemblyToPrgDetailed(source).prg);
const part2 = '* = $4000\n        ldx #0\nnext:   lda text,x\n        beq done\n        jsr $ffd2\n        inx\n        bne next\ndone:   rts\ntext:   .text "PART 2 RUNS"\n        .byte 13,0\n';

/** Runs `fn(dir)` in a new project directory with build/ and the given files. */
async function inProject(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "packaging-"));
  try {
    fs.mkdirSync(path.join(dir, "build"));
    for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir, "build", name), bytes);
    return await fn(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const command = (heading, tool) => servedBlock(TOOLCHAIN, heading, "sh").split("\n").find((line) => line.startsWith(tool));
const run = (dir, line) => execFileSync("sh", ["-c", line], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

knowledgeTest(["TCH-109"], "the cartridge source fills $8000-$9FFF, starts with its vectors and CBM80, and is the same with 64tass", (t) => {
  const built = assemblyToPrgDetailed(cartridge());
  const symbols = new Map(built.symbols);
  assert.equal(built.prg.length, 2 + 0x2000);
  assert.equal(built.prg[0] | (built.prg[1] << 8), 0x8000);
  const word = (at) => built.prg[2 + at] | (built.prg[3 + at] << 8);
  assert.deepEqual([word(0), word(2)], [symbols.get("cold"), symbols.get("warm")]);
  assert.deepEqual([...built.prg.slice(6, 11)], [0xc3, 0xc2, 0xcd, 0x38, 0x30]);
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  assert.deepEqual([...assemble64tass(cartridge()).prg], [...built.prg]);
});

viceKnowledgeTest(["TCH-108"], "the c1541 line puts both parts on one D64; LOAD\"*\",8 and RUN start part 1, which starts part 2", { display: true }, async (t, vice) => {
  const files = { "part1.prg": prg(servedBlock("c64://drive/spec", "Load the next part", "asm")), "part2.prg": prg(part2) };
  await inProject(files, async (dir) => {
    run(dir, command(DISK, "c1541"));
    const d64 = path.join(dir, "build", "game.d64");
    assert.equal(fs.statSync(d64).size, 174848);
    await withMachine(vice, { d64 }, async (m) => {
      await m.type('LOAD"*",8\r');
      await m.until((rows) => rows.includes("LOADING"), "LOAD");
      await m.settle("LOAD");
      await m.type("RUN\r");
      await m.until((rows) => rows.join().includes("PART 2 RUNS"), "part 2");
    });
  });
});

viceKnowledgeTest(["TCH-109", "TCH-110"], "cartconv accepts the PRG as served, refuses a file that is not 8 KB, and the CRT starts by itself", { display: true }, async (t, vice) => {
  const cart = prg(cartridge());
  await inProject({ "cart.prg": cart, "short.prg": cart.subarray(0, 1000) }, async (dir) => {
    const line = command(CARTRIDGE, "cartconv");
    run(dir, line);
    const short = spawnSync("sh", ["-c", line.replace("build/cart.prg", "build/short.prg").replace("build/cart.crt", "build/short.crt")], { cwd: dir });
    assert.notEqual(short.status, 0, "a short file is refused");
    const args = command(CARTRIDGE, "x64sc").split(" ").slice(1).map((arg) => (arg.startsWith("build/") ? path.join(dir, arg) : arg));
    const running = (rows) => rows.some((row) => row.includes("CARTRIDGE RUNS"));
    const rows = await withMachine(vice, { args, ready: running }, async (m) => m.rows());
    assert.ok(running(rows));
    assert.ok(!rows.join().includes("READY."), "BASIC did not start");
  });
});
