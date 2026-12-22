// c64_disk build_image with a .crt path: 8 KB, 16 KB and Magic Desk cartridges from ROM files. The bytes are compared with
// those of cartconv where it is installed.
import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCartridge } from "../src/disk/cartridgeImage.js";
import { diskModuleGroup } from "../src/tools/registry/disk.js";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";

const rom = (kilobytes, seed) => Buffer.from(Array.from({ length: kilobytes * 1024 }, (_, i) => (i * 7 + (i >> 8) + seed) & 0xff));
const prg = (load, bytes) => Buffer.concat([Buffer.from([load & 0xff, load >> 8]), bytes]);
const cbm80 = Buffer.from("0980bcfec3c2cd3830", "hex");
const bin = (bytes, name = "rom.bin") => ({ name, bytes });

test("the three cartridge types have the header and the chips of cartconv", (t) => {
  const cases = [
    ["normal", [bin(rom(8, 1))], "8 KB", 1],
    ["normal", [bin(rom(16, 2))], "16 KB", 2],
    ["md", [bin(rom(8, 1)), bin(rom(16, 2)), bin(rom(8, 3))], "Magic Desk", 4],
    ["md", [bin(rom(128, 4))], "Magic Desk", 16],
  ];
  const built = cases.map(([, files]) => buildCartridge("MY GAME", files));
  assert.deepEqual(built.map(({ type, banks }) => [type, banks]), cases.map(([, , type, banks]) => [type, banks]));
  assert.equal(built[0].bytes.toString("hex", 0x10, 0x28), "000000400100000000010000000000004d592047414d4500");
  assert.equal(built[1].bytes.toString("hex", 0x40, 0x50), "43484950000040100000000080004000");
  assert.equal(built[2].bytes.toString("hex", 0x16, 0x1a), "00130001");
  if (spawnSync("cartconv", ["--help"]).error) return t.skip?.("cartconv is not installed");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cartridge-image-"));
  try {
    cases.forEach(([type, files], index) => {
      fs.writeFileSync(path.join(dir, "rom.bin"), Buffer.concat(files.map(({ bytes }) => bytes)));
      execFileSync("cartconv", ["-t", type, "-i", "rom.bin", "-o", `${index}.crt`, "-n", "MY GAME"], { cwd: dir, stdio: "ignore" });
      assert.ok(fs.readFileSync(path.join(dir, `${index}.crt`)).equals(built[index].bytes), `${type} ${index}`);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("files begin a new bank, are filled up with $FF, and lose the load address of a PRG", () => {
  const small = buildCartridge("X", [bin(prg(0x8000, cbm80), "cart.prg")]);
  assert.deepEqual([small.type, small.startsItself, small.bytes.length], ["8 KB", true, 0x50 + 0x2000]);
  assert.equal(small.bytes.toString("hex", 0x50, 0x5a), `${cbm80.toString("hex")}ff`);
  assert.equal(buildCartridge("X", [bin(rom(8, 1))]).startsItself, false);

  const two = buildCartridge("X", [bin(prg(0x8000, cbm80), "low.prg"), bin(prg(0xa000, Buffer.from([1, 2])), "high.PRG")]);
  assert.deepEqual([two.type, two.bytes.toString("hex", 0x50 + 0x2000, 0x53 + 0x2000)], ["16 KB", "0102ff"]);

  const five = buildCartridge("X", Array.from({ length: 5 }, (_, i) => bin(Buffer.of(i + 1))));
  assert.equal(five.banks, 8);
  assert.deepEqual(Array.from({ length: 8 }, (_, bank) => five.bytes[0x50 + bank * 0x2010]), [1, 2, 3, 4, 5, 0xff, 0xff, 0xff]);

  for (const [files, message] of [
    [[], /needs at least one ROM file/],
    [[bin(Buffer.alloc(0))], /rom\.bin is empty/],
    [[bin(prg(0x0801, cbm80), "game.prg")], /game\.prg is assembled for \$0801, but its bank appears at \$8000/],
    [[bin(rom(128, 1)), bin(rom(8, 1))], /more than 16 banks/],
    // The second ROM is for the upper half of a 16 KB cartridge, and the third one makes a Magic Desk of it.
    [[bin(prg(0x8000, cbm80), "a.prg"), bin(prg(0xa000, cbm80), "b.prg"), bin(prg(0x8000, cbm80), "c.prg")], /b\.prg is assembled for \$A000, but its bank appears at \$8000/],
    [[bin(prg(0x8000, cbm80), "a.prg"), bin(prg(0xa000, rom(9, 1)), "b.prg")], /b\.prg is assembled for \$A000/],
  ]) assert.throws(() => buildCartridge("X", files), message);
  assert.throws(() => buildCartridge("Ä", [bin(rom(8, 1))]), /ASCII/);
});

test("[A:TCH-042b] build_image writes a cartridge when the path ends in .crt", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cartridge-image-"));
  const at = (name) => path.join(dir, name);
  fs.writeFileSync(at("cart.prg"), prg(0x8000, cbm80));
  fs.writeFileSync(at("data.bin"), rom(8, 1));
  const disk = (client, args) => diskModuleGroup.invoke("c64_disk", args, context(client, "c64u"));
  try {
    await withMocks("c64u", async (client) => {
      const run = async (args) => {
        try {
          const result = await disk(client, { op: "build_image", path: at("my-game.crt"), ...args });
          return result.isError ? result.content[0].text : result.structuredContent.data;
        } catch (error) { return error.message; }
      };
      assert.deepEqual(await run({ files: [{ path: at("cart.prg") }] }), { path: at("my-game.crt"), type: "8 KB", banks: 1, note: 'Start it with c64_program run_crt and location: "host".' });
      assert.equal(fs.readFileSync(at("my-game.crt")).toString("latin1", 0x20, 0x28), "my-game\0");
      assert.match(await run({ files: [{ path: at("cart.prg") }] }), /pass overwrite: true/);
      const data = await run({ files: [{ path: at("data.bin") }], diskname: "DATA", overwrite: true });
      assert.match(data.warning, /no CBM80 at \$8004/);
      assert.equal(fs.readFileSync(at("my-game.crt")).toString("latin1", 0x20, 0x25), "DATA\0");
      assert.match(await run({ files: [{ path: at("data.bin"), name: "A" }], overwrite: true }), /no file names or types/);
      assert.match(await run({ overwrite: true }), /at least one ROM file/);
      // The error names the argument that the name comes from, and a missing file is named without the text of the system.
      const refused = async (args) => { try { const result = await disk(client, args); return JSON.stringify(result); } catch (error) { return `${error.message} ${error.path}`; } };
      assert.match(await refused({ op: "build_image", path: at("Ä.crt"), files: [{ path: at("cart.prg") }] }), /1 to 32 ASCII characters.*\$\.path/);
      assert.match(await refused({ op: "build_image", path: at("a.crt"), diskname: "Ä", files: [{ path: at("cart.prg") }] }), /1 to 32 ASCII characters.*\$\.diskname/);
      assert.match(await refused({ op: "build_image", path: at("a.crt"), files: [{ path: at("none.prg") }] }), /Host file not found: .*none\.prg.*\$\.files\[0\]\.path/);
      assert.match(await refused({ op: "build_image", path: at("a.d64"), files: [{ path: at("none.prg") }] }), /Host file not found: .*none\.prg.*\$\.files\[0\]\.path/);
      assert.match(await refused({ op: "read_image", path: at("none.d64") }), /Host file not found: .*none\.d64.*\$\.path/);
      fs.symlinkSync(at("data.bin"), at("link.crt"));
      assert.match(await run({ files: [{ path: at("data.bin") }], path: at("link.crt"), overwrite: true }), /would replace the input file/);
      assert.deepEqual(fs.readFileSync(at("data.bin")), Buffer.from(rom(8, 1)), "the ROM file is unchanged");
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
