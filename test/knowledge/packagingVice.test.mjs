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
import { readDirectory, readDiskFile } from "../../src/disk/cbmDisk.js";
import { buildImage } from "../../src/tools/diskFiles.js";
import { ViceCartridgeSlot } from "../../src/vice/cartridge.js";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const TOOLCHAIN = "c64://gamedev/toolchain";
const DISK = "Disk image (D64)";
const CARTRIDGE = "Cartridge image (CRT)";
const BANKED = "Cartridge image larger than 16 KB";
const cartridge = () => servedBlock(TOOLCHAIN, CARTRIDGE, "asm");
const prg = (source) => Buffer.from(assemblyToPrgDetailed(source).prg);
/** The include of c64://gamedev/test-hook with the lines for a program in ROM in place of those before th_tick. */
const cartridgeHook = () => {
  const whole = servedBlock("c64://gamedev/test-hook", "Include (testhook.asm)", "asm");
  return servedBlock("c64://gamedev/test-hook", "In a cartridge", "asm") + whole.slice(whole.indexOf("\nth_tick ") + 1);
};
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

/** Runs the served build_image call in the project directory and compares its file with the one that the served lines wrote. */
async function sameAsServedCall(dir, heading) {
  const { op, ...args } = JSON.parse(servedBlock(TOOLCHAIN, heading, "json"));
  assert.equal(op, "build_image");
  const at = (name) => path.join(dir, name);
  const expected = fs.readFileSync(at(args.path));
  await buildImage({ ...args, path: at(args.path), files: args.files.map((file) => ({ path: at(file.path) })), overwrite: true }, { platform: { id: "c64u" } });
  assert.ok(fs.readFileSync(at(args.path)).equals(expected), `${args.path} differs from the file of cartconv`);
}

viceKnowledgeTest(["TCH-108"], "build_image and the c1541 line put both parts on one D64; LOAD\"*\",8 and RUN start part 1, which starts part 2", { display: true }, async (t, vice) => {
  const files = { "part1.prg": prg(servedBlock("c64://drive/spec", "Load the next part", "asm")), "part2.prg": prg(part2) };
  await inProject(files, async (dir) => {
    run(dir, command(DISK, "c1541"));
    const d64 = path.join(dir, "build", "game.d64");
    const contents = () => {
      const image = fs.readFileSync(d64);
      const directory = readDirectory(image, d64);
      return [image.length, directory, directory.files.map(({ name }) => readDiskFile(image, d64, name).bytes.toString("hex"))];
    };
    const [size, { title, files: listed }, bytes] = contents();
    assert.deepEqual([size, title, listed.length], [174848, "GAME", 2]);
    const { op, ...args } = JSON.parse(servedBlock(TOOLCHAIN, DISK, "json"));
    assert.equal(op, "build_image");
    const at = (name) => path.join(dir, name);
    await buildImage({ ...args, path: at(args.path), files: args.files.map((file) => ({ path: at(file.path) })), overwrite: true }, { platform: { id: "c64u" } });
    const [builtSize, built, builtBytes] = contents();
    const names = (entries) => entries.map(({ name, type, blocks }) => ({ name, type, blocks }));
    assert.deepEqual([builtSize, built.title, names(built.files), builtBytes], [size, title, names(listed), bytes]);
    await withMachine(vice, { d64 }, async (m) => {
      await m.type('LOAD"*",8\r');
      await m.until((rows) => rows.includes("LOADING"), "LOAD");
      await m.settle("LOAD");
      await m.type("RUN\r");
      await m.until((rows) => rows.join().includes("PART 2 RUNS"), "part 2");
    });
  });
});

viceKnowledgeTest(["TCH-109", "TCH-110", "TCH-110d"], "cartconv accepts the PRG as served, refuses a file that is not 8 KB, and the CRT starts by itself", { display: true }, async (t, vice) => {
  const cart = prg(cartridge());
  await inProject({ "cart.prg": cart, "short.prg": cart.subarray(0, 1000) }, async (dir) => {
    const line = command(CARTRIDGE, "cartconv");
    run(dir, line);
    await sameAsServedCall(dir, CARTRIDGE);
    const short = spawnSync("sh", ["-c", line.replace("build/cart.prg", "build/short.prg").replace("build/cart.crt", "build/short.crt")], { cwd: dir });
    assert.notEqual(short.status, 0, "a short file is refused");
    const args = command(CARTRIDGE, "x64sc").split(" ").slice(1).map((arg) => (arg.startsWith("build/") ? path.join(dir, arg) : arg));
    const running = (rows) => rows.some((row) => row.includes("CARTRIDGE RUNS"));
    const rows = await withMachine(vice, { args, ready: running }, async (m) => m.rows());
    assert.ok(running(rows));
    assert.ok(!rows.join().includes("READY."), "BASIC did not start");
  });
});

/** The served 8 KB cartridge with the bank routine, which then prints the text at the start of banks 1 and 3. */
function bankedCartridge() {
  const line = /^main:   jmp main .*\n/m;
  assert.match(cartridge(), line);
  const show = (bank) => `        lda #${bank}\n        jsr getbank\n        lda #13\n        jsr $ffd2\n        ldx #0\nprint${bank}: lda $4000,x\n        beq shown${bank}\n        jsr $ffd2\n        inx\n        bne print${bank}\nshown${bank}:\n`;
  const block = servedBlock(TOOLCHAIN, BANKED, "asm");
  const start = /^main:   lda #1\n        jsr getbank .*\n/;
  assert.match(block, start);
  return cartridge().replace(line, () => block.replace(start, () => `main:\n${show(1)}${show(3)}`));
}

knowledgeTest(["TCH-112"], "the banked cartridge source is the same with 64tass, and its RAM routine fits into the tape buffer", (t) => {
  const built = assemblyToPrgDetailed(bankedCartridge());
  const symbols = new Map(built.symbols);
  assert.equal(built.prg.length, 2 + 0x2000);
  assert.ok(symbols.get("ramend") - symbols.get("ram") <= 0x0400 - 0x0340);
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  assert.deepEqual([...assemble64tass(bankedCartridge()).prg], [...built.prg]);
});

viceKnowledgeTest(["TCH-112", "TCH-112b"], "the served lines build a Magic Desk image; run_crt's attach starts it, and the program reads banks 1 and 3", { display: true }, async (t, vice) => {
  const bank = (n) => { const bytes = Buffer.alloc(8192, 0xff); bytes.write(`DATA OF BANK ${n}\0`, 0, "latin1"); bytes[8191] = n; return bytes; };
  await inProject({ "cart.prg": prg(bankedCartridge()), "bank1.bin": bank(1), "bank2.bin": bank(2), "bank3.bin": bank(3) }, async (dir) => {
    for (const line of servedBlock(TOOLCHAIN, BANKED, "sh").trim().split("\n")) run(dir, line);
    await sameAsServedCall(dir, BANKED);
    const crt = fs.readFileSync(path.join(dir, "build", "game.crt"));
    const refused = spawnSync("sh", ["-c", "head -c 24576 build/all.bin > build/three.bin && cartconv -t md -i build/three.bin -o build/three.crt"], { cwd: dir });
    assert.notEqual(refused.status, 0, "24 KB are refused");
    await withMachine(vice, {}, async (m) => {
      const slot = new ViceCartridgeSlot();
      assert.equal((await slot.attach(m.client, crt)).hardwareType, 19);
      await m.client.exitMonitor();
      const rows = await m.until((r) => r.includes("DATA OF BANK 3"), "bank 3");
      assert.ok(rows.includes("DATA OF BANK 1"), rows.join("\n"));
      assert.equal((await m.peek(0x5fff))[0], 3, "the whole bank is copied");
      assert.deepEqual(await m.peek(0x8004, 5), [0xc3, 0xc2, 0xcd, 0x38, 0x30], "bank 0 is selected again");
      await slot.detach(m.client);
      await m.client.exitMonitor();
      await m.until((r) => r.at(-1) === "READY." && /38911 BASIC BYTES FREE/.test(r.join()), "BASIC after the detach");
    });
  });
});

viceKnowledgeTest(["TCH-112c", "TCH-113", "GDEV-812b"], "a cartridge with the test hook in RAM counts frames, sees the joystick and copies banks while its raster handler is in bank 0", { display: true }, async (t, vice) => {
  const block = servedBlock(TOOLCHAIN, BANKED, "asm");
  const main = `main:   jsr th_init
        sei
        lda #$7f
        sta $dc0d
        lda $dc0d
        lda #<irq
        sta $0314
        lda #>irq
        sta $0315
        lda #$1b
        sta $d011
        lda #250
        sta $d012
        lda #1
        sta $d01a
        ldx #0
        stx copies
        lda #$a5            ; the RAM has defined values from here on
        sta copies+1
        lda #$5a
        sta copies+2
        cli
again:  lda #1
        jsr getbank
        inc copies
        jsr th_poll
        jmp again
copies = $c100
irq:    lda #1
        sta $d019
        jsr th_tick
        jmp $ea81
`;
  const program = `${main}${block.slice(block.indexOf("getbank:"))}${cartridgeHook()}`;
  const built = assemblyToPrgDetailed(cartridge().replace(/^main:   jmp main .*\n/m, () => program));
  const at = (name) => built.symbols.get(name);
  await inProject({ "cart.prg": Buffer.from(built.prg), "bank1.bin": Buffer.alloc(8192, 0x02), "bank2.bin": Buffer.alloc(16) }, async (dir) => {
    const file = (name) => path.join(dir, "build", name);
    await buildImage({ path: file("game.crt"), diskname: "GAME", overwrite: false, files: ["cart.prg", "bank1.bin", "bank2.bin"].map((name) => ({ path: file(name) })) }, { platform: { id: "c64u" } });
    await withMachine(vice, {}, async (m) => {
      await new ViceCartridgeSlot().attach(m.client, fs.readFileSync(file("game.crt")));
      await m.client.exitMonitor();
      const reached = async (what, done) => {
        const limit = Date.now() + 240_000;
        while (!await done()) assert.ok(Date.now() < limit, what);
      };
      const word = async (address) => { const [low, high] = await m.peek(address, 2); return low + 256 * high; };
      await reached("the cartridge has set its variables", async () => { const [a, b] = await m.peek(at("copies") + 1, 2); return a === 0xa5 && b === 0x5a; });
      await reached("the counter of th_tick passes 256 frames", async () => (await word(at("th_frame"))) >= 256);
      await reached("banks are copied", async () => (await m.peek(at("copies")))[0] >= 5);
      assert.equal((await m.peek(0x5fff))[0], 0x02);
      await m.client.resourceSet("JoyPort2Device", 37); // VICE's I/O simulation, which the monitor sets; active low
      await m.client.joyportSet(2, 0x1f & ~0x08);
      await reached("th_joy shows the joystick", async () => ((await m.peek(at("th_joy")))[0] & 0x1f) === 0x17);
    });
  });
});
