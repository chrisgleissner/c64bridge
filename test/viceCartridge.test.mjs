// c64_program run_crt on VICE: the cartridge is attached to the running emulator, and detached before the next start.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { ViceCartridgeSlot } from "../src/vice/cartridge.js";
import { startViceMockServer } from "../src/vice/mockServer.js";

/** A cartridge image: the 64-byte header with the hardware type, then `rom`. */
function crt(rom, hardwareType = 0) {
  const header = Buffer.alloc(0x40);
  header.write("C64 CARTRIDGE   ", 0, "latin1");
  header.writeUInt32BE(0x40, 0x10);
  header.writeUInt16BE(0x0100, 0x14);
  header.writeUInt16BE(hardwareType, 0x16);
  return Buffer.concat([header, Buffer.from(rom)]);
}
const PRG = Buffer.from([0x00, 0xc0, 0x60]);
const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function onVice(body) {
  const names = ["C64BRIDGE_CONFIG", "C64_MODE", "VICE_TEST_TARGET", "VICE_PORT", "VICE_HOST"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const platform = getPlatformStatus().id;
  const server = await startViceMockServer({ host: "127.0.0.1", port: 0 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-cartridge-"));
  const configPath = path.join(dir, "c64bridge.json");
  fs.writeFileSync(configPath, JSON.stringify({ vice: { host: "127.0.0.1", port: server.port } }), "utf8");
  Object.assign(process.env, { C64BRIDGE_CONFIG: configPath, C64_MODE: "vice", VICE_TEST_TARGET: "mock" });
  delete process.env.VICE_PORT;
  delete process.env.VICE_HOST;
  try {
    const client = new C64Client("http://unused.local", { forceC64uFacade: false });
    setPlatform("vice");
    const call = (tool, args) => toolRegistry.invoke(tool, args, { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform });
    const file = (name, bytes) => { const at = path.join(dir, name); fs.writeFileSync(at, bytes); return at; };
    await body({ client, server, call, file, dir });
  } finally {
    await server.stop();
    setPlatform(platform);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
}

test("run_crt on VICE attaches a copy of the host file and resumes the CPU", () => onVice(async ({ server, call, file }) => {
  const image = crt([1, 2, 3]);
  const at = file("game.crt", image);
  for (const args of [{ path: at }, { path: at, location: "host" }]) {
    const result = await call("c64_program", { op: "run_crt", ...args });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.match(result.content[0].text, /^CRT .*game\.crt started\. It stays attached until the next program start, disk mount or reset\./);
    assert.equal(result.structuredContent.data.location, "host");
    assert.deepEqual([...server.attachedCartridge], [...image]);
    assert.equal(server.running, true);
  }
  assert.notEqual(server.resources.get("CartridgeFile"), at, "VICE writes flash cartridges back to the attached file");
}));

test("run_crt ends a pause, because the machine starts again", () => onVice(async ({ client, server, call, file }) => {
  await client.pause();
  assert.equal(server.running, false);
  const result = await call("c64_program", { op: "run_crt", path: file("game.crt", crt([1])) });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.equal(server.running, true);
}));

for (const [what, next] of Object.entries({
  "a program start": async ({ client }) => assert.equal((await client.runPrg(PRG)).success, true),
  "loading a program": async ({ client }) => assert.equal((await client.loadPrg(PRG)).success, true),
  "a reset": async ({ client }) => assert.equal((await client.reset()).success, true),
  "a disk mount": async ({ call, file }) => {
    const mounted = await call("c64_disk", { op: "mount", drive: "drive8", image: file("work.d64", Buffer.alloc(174848)) });
    assert.equal(mounted.isError, undefined, JSON.stringify(mounted.content));
  },
})) {
  test(`${what} detaches the cartridge of run_crt`, () => onVice(async (session) => {
    await session.call("c64_program", { op: "run_crt", path: session.file("game.crt", crt([1])) });
    assert.ok(session.server.attachedCartridge);
    await next(session);
    assert.equal(session.server.attachedCartridge, null);
  }));
}

test("run_crt works again after a detach, with the same file", () => onVice(async ({ client, server, call, file }) => {
  const at = file("game.crt", crt([7]));
  for (let round = 0; round < 2; round++) {
    await call("c64_program", { op: "run_crt", path: at });
    assert.equal(server.attachedCartridge.at(-1), 7);
    await client.reset();
    assert.equal(server.attachedCartridge, null);
  }
}));

test("a scenario of c64_test starts from BASIC without the cartridge", () => onVice(async ({ client, server, call, file }) => {
  await call("c64_program", { op: "run_crt", path: file("game.crt", crt([7])) });
  await client.viceExclusiveMonitor((_monitor, { bootToBasic }) => bootToBasic());
  assert.equal(server.attachedCartridge, null);
}));

test("run_crt on VICE refuses files that are no cartridge image, and files outside the allowed directories", () => onVice(async ({ server, call, file }) => {
  const text = await call("c64_program", { op: "run_crt", path: file("rom.bin", Buffer.alloc(8192, 0xff)) });
  assert.equal(text.isError, true);
  assert.match(JSON.stringify(text), /not a C64 cartridge image.*cartconv/);
  const outside = await call("c64_program", { op: "run_crt", path: "/etc/hostname" });
  assert.equal(outside.isError, true);
  assert.equal(server.attachedCartridge, null);
}));

test("a cartridge image is refused where a PRG is expected, before the machine is touched", () => onVice(async ({ server, call, file }) => {
  const image = file("game.crt", crt(Buffer.alloc(200_000)));
  await call("c64_memory", { op: "read", address: "$0400", length: 1 });
  const commands = server.commands.length;
  const calls = [
    ["c64_program", { op: "run_prg", path: image }], ["c64_program", { op: "load_prg", path: image }],
    ["c64_test", { op: "run_scenario", program: { prgPath: image }, frameClock: { rasterLine: 251 }, maxFrames: 10, timeline: [{ frame: 1, assert: [{ frameHash: "0".repeat(64) }] }] }],
    ["c64_test", { op: "unit", prgPath: image, entry: "$C000", cases: [{ name: "a" }] }],
  ];
  for (const [tool, args] of calls) {
    const result = await call(tool, args);
    assert.equal(result.isError, true, `${tool} ${args.op}`);
    assert.match(result.content[0].text, /cartridge image \(CRT\), not a PRG.*run_crt/, `${tool} ${args.op}`);
  }
  assert.equal(server.commands.length, commands, "no command reached VICE");
}));

test("run_crt registers the labels of symbolsFile and ends those of the program before it", () => onVice(async ({ call, file }) => {
  const image = file("game.crt", crt([1]));
  const labels = file("game.lbl", "al C:8000 .cold\n");
  const started = await call("c64_program", { op: "run_crt", path: image, symbolsFile: labels });
  assert.match(started.content[0].text, /Loaded 1 debug symbol\(s\): cold=\$8000/);
  assert.equal((await call("c64_memory", { op: "read", address: "cold", length: 1 })).isError, undefined);
  // A label file that cannot be read leaves the machine and the labels alone.
  const missing = await call("c64_program", { op: "run_crt", path: image, symbolsFile: `${labels}.none` });
  assert.equal(missing.isError, true);
  assert.equal((await call("c64_memory", { op: "read", address: "cold", length: 1 })).isError, undefined);
  await call("c64_program", { op: "run_crt", path: image });
  assert.match(JSON.stringify(await call("c64_memory", { op: "read", address: "cold", length: 1 })), /Unknown address or symbol/);
}));

test("batch_run on VICE runs cartridges and programs one after another", () => onVice(async ({ server, call, file, dir }) => {
  const result = await call("c64_program", {
    op: "batch_run", durationMs: 1, resetDelayMs: 0, outputPath: path.join(dir, "out"),
    programs: [{ path: file("one.crt", crt([1])) }, { path: file("two.prg", PRG) }],
  });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  assert.equal(server.attachedCartridge, null);
}));

test("a cartridge that VICE refuses is reported with its hardware type and counts as not attached", async () => {
  const slot = new ViceCartridgeSlot();
  const refusing = { async resourceSet(_name, value) { if (!value.endsWith("none")) throw new Error("BM error 0x8f"); } };
  await assert.rejects(slot.attach(refusing, crt([1], 999)), /hardware type 999/);
  assert.equal(await slot.detach(refusing), false);
});

test("a detach that fails for another reason is not hidden, and a restarted VICE has no cartridge", async () => {
  const slot = new ViceCartridgeSlot();
  await slot.attach({ async resourceSet() {} }, crt([1]));
  await assert.rejects(slot.detach({ async resourceSet() { throw new Error("the connection closed"); } }), /the connection closed/);
  slot.forget();
  assert.equal(await slot.detach({ async resourceSet() { throw new Error("not called"); } }), false);
});

test("run_crt needs a VICE on this computer", () => onVice(async ({ client, file }) => {
  const facade = await client.facadePromise;
  facade.host = "192.0.2.1";
  const result = await client.runCrtFile(file("game.crt", crt([1])));
  assert.equal(result.success, false);
  assert.match(JSON.stringify(result.details), /another computer/);
}));
