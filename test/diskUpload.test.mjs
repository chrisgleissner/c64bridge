import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolRegistry } from "../src/tools/registry/index.js";
import { lookupAllowlist } from "../src/tasks/allowlist.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

// In-memory device. Folders are keyed by lower-case absolute path, like the firmware matches names.
// The root holds Flash, Temp and USB2, as on an Ultimate 64 Elite.
function fakeDevice(initial = {}) {
  const dirs = new Map([["/", new Map()]]);
  const log = [];
  const key = (p) => (p === "/" ? "/" : p.replace(/\/+$/, "").toLowerCase());
  const base = (p) => p.slice(p.lastIndexOf("/") + 1);
  const mkdirs = (p) => {
    const k = key(p);
    if (dirs.has(k)) return;
    dirs.set(k, new Map());
    const parentPath = p.slice(0, p.lastIndexOf("/")) || "/";
    mkdirs(parentPath);
    dirs.get(key(parentPath)).set(base(p).toLowerCase(), { name: base(p), dir: true });
  };
  for (const name of ["Flash", "Temp", "USB2"]) mkdirs(`/${name}`);
  for (const [file, bytes] of Object.entries(initial)) {
    const dir = file.slice(0, file.lastIndexOf("/")) || "/";
    mkdirs(dir);
    dirs.get(key(dir)).set(base(file).toLowerCase(), { name: base(file), dir: false, bytes });
  }
  const session = {
    async listDir(dir) {
      log.push(`LIST ${dir}`);
      const d = dirs.get(key(dir));
      return d ? [...d.values()].map((e) => ({ name: e.name, isDirectory: e.dir })) : null;
    },
    async makeDir(dir) { log.push(`MKD ${dir}`); mkdirs(dir); },
    async upload(dir, name, localFile) {
      log.push(`STOR ${dir}/${name}`);
      const bytes = session.truncateTo ?? fs.statSync(localFile).size;
      dirs.get(key(dir)).set(name.toLowerCase(), { name, dir: false, bytes });
    },
    async size(dir, name) {
      log.push(`SIZE ${dir}/${name}`);
      const e = dirs.get(key(dir))?.get(name.toLowerCase());
      return e && !e.dir ? e.bytes : null;
    },
    close() { log.push("CLOSE"); },
  };
  return { session, log, dirs };
}

function clientFor(device, backend) {
  return {
    opened: 0,
    async getActiveBackendType() { return backend; },
    getAvailableBackends() { return [backend]; },
    async openFtpSession() { this.opened += 1; return device.session; },
  };
}

function ctxFor(device, extra = {}, backend = "c64u") {
  device.client = clientFor(device, backend);
  return { client: device.client, logger, rag: {}, platform: { id: backend, features: [], limitedFeatures: [] }, setPlatform: () => ({ id: backend }), ...extra };
}

function scratch(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64b-upload-"));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

// Validation and execution errors are thrown by the registry; the MCP layer turns them into tool errors.
async function upload(device, args, extra, backend) {
  try {
    return await toolRegistry.invoke("c64_disk", { op: "upload", ...args }, ctxFor(device, extra, backend));
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: String(error.message) }], metadata: { error: { kind: error.kind, code: error.code } } };
  }
}
const text = (res) => res.content.map((c) => c.text ?? "").join("\n");
const writes = (device) => device.log.filter((l) => /^(STOR|MKD)/.test(l));

test("upload stores a file, creates missing folders and confirms each file with SIZE", async () => {
  const device = fakeDevice();
  const dir = scratch({ "demo.prg": "abcd" });
  const res = await upload(device, { inputPath: path.join(dir, "demo.prg"), path: "/usb2/Dev/Out" });
  assert.notEqual(res.isError, true, text(res));
  // The storage keeps the case the device lists; the new folders keep the requested case.
  assert.deepEqual(writes(device), ["MKD /USB2/Dev", "MKD /USB2/Dev/Out", "STOR /USB2/Dev/Out/demo.prg"]);
  assert.ok(device.log.includes("SIZE /USB2/Dev/Out/demo.prg"));
  assert.equal(res.structuredContent.data.files[0].bytes, 4);
});

test("upload of a folder keeps its name and structure, skips dot-files and symbolic links", async () => {
  const device = fakeDevice();
  const dir = scratch({ "game/a.prg": "11", "game/sub/b.prg": "222", "game/.hidden": "x", "game/.git/c": "x" });
  fs.symlinkSync(path.join(dir, "game/a.prg"), path.join(dir, "game/link.prg"));
  const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2" });
  assert.notEqual(res.isError, true, text(res));
  assert.deepEqual(writes(device), ["MKD /USB2/game", "MKD /USB2/game/sub", "STOR /USB2/game/a.prg", "STOR /USB2/game/sub/b.prg"]);
  assert.deepEqual(res.structuredContent.data.files.map((f) => f.path), ["/USB2/game/a.prg", "/USB2/game/sub/b.prg"]);
  assert.deepEqual(res.structuredContent.data.skipped.sort(), ["game/.git", "game/.hidden", "game/link.prg"]);
});

for (const [label, target, pattern] of [
  ["/Flash", "/Flash/roms", /\/Flash/],
  ["/temp in any case", "/TEMP", /\/TEMP/],
  ["a path inside a .d64 image", "/USB2/Games/disk.D64/sub", /disk image/],
  ["a path inside a .dnp image", "/USB2/x.dnp", /disk image/],
  ["the device root", "/", /device root/],
]) {
  knowledgeTest(["TOOL-097"], `upload refuses ${label} without touching the device`, async () => {
    const device = fakeDevice();
    const dir = scratch({ "a.prg": "abc" });
    const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: target });
    assert.equal(res.isError, true);
    assert.match(text(res), pattern);
    assert.deepEqual(device.log, [], "no FTP command was sent");
  });
}

test("upload refuses an unknown storage and lists the available ones", async () => {
  const device = fakeDevice();
  const dir = scratch({ "a.prg": "abc" });
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/SD/x" });
  assert.equal(res.isError, true);
  assert.match(text(res), /Available storage: \/USB2/);
  assert.deepEqual(writes(device), []);
});

test("upload refuses the vice backend", async () => {
  const device = fakeDevice();
  const dir = scratch({ "a.prg": "abc" });
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2/x" }, {}, "vice");
  assert.equal(res.isError, true);
  assert.match(text(res), /c64u/);
  assert.deepEqual(device.log, []);
});

knowledgeTest(["TOOL-097"], "upload checks every target before writing: one clash means no STOR and no MKD", async () => {
  const device = fakeDevice({ "/USB2/game/B.PRG": 9 });
  const dir = scratch({ "game/a.prg": "11", "game/b.prg": "222", "game/new/c.prg": "3" });
  const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /\/USB2\/game\/B\.PRG already exists/);
  assert.match(text(res), /overwrite: true/);
  assert.deepEqual(writes(device), []);
});

test("upload with overwrite replaces the existing file case-insensitively and reports it", async () => {
  const device = fakeDevice({ "/USB2/game/B.PRG": 9 });
  const dir = scratch({ "game/a.prg": "11", "game/b.prg": "222" });
  const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2", overwrite: true });
  assert.notEqual(res.isError, true, text(res));
  assert.deepEqual(writes(device), ["STOR /USB2/game/a.prg", "STOR /USB2/game/B.PRG"]);
  assert.deepEqual(res.structuredContent.data.files.map((f) => f.replaced), [false, true]);
});

test("upload refuses a target that is a folder on the device even with overwrite", async () => {
  const device = fakeDevice({ "/USB2/x/a.prg/inner": 1 });
  const dir = scratch({ "x/a.prg": "11" });
  const res = await upload(device, { inputPath: path.join(dir, "x"), path: "/USB2", overwrite: true });
  assert.equal(res.isError, true);
  assert.match(text(res), /is a folder/);
  assert.deepEqual(writes(device), []);
});

test("upload refuses a destination folder component that is a file", async () => {
  const device = fakeDevice({ "/USB2/Dev": 5 });
  const dir = scratch({ "a.prg": "abc" });
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2/Dev/out" });
  assert.equal(res.isError, true);
  assert.match(text(res), /is a file on the device/);
  assert.deepEqual(writes(device), []);
});

knowledgeTest(["TOOL-097"], "upload refuses empty files up front, naming them, before any FTP command", async () => {
  const device = fakeDevice();
  const dir = scratch({ "game/a.prg": "11", "game/empty.prg": "" });
  const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /Empty files cannot be uploaded.*game\/empty\.prg/);
  assert.deepEqual(device.log, []);
});

test("upload refuses names that differ only in case", async () => {
  const dir = scratch({ "game/a.prg": "11" });
  fs.writeFileSync(path.join(dir, "game/A.PRG"), "22");
  if (fs.readdirSync(path.join(dir, "game")).length < 2) return; // case-insensitive host file system
  const device = fakeDevice();
  const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /differ only in case/);
  assert.deepEqual(device.log, []);
});

test("upload fails when SIZE does not match and names the file", async () => {
  const device = fakeDevice();
  device.session.truncateTo = 2;
  const dir = scratch({ "a.prg": "abcd" });
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /failed verification.*2 bytes, expected 4 bytes/);
});

test("upload fails when SIZE finds no file", async () => {
  const device = fakeDevice();
  device.session.size = async () => null;
  const dir = scratch({ "a.prg": "abcd" });
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /reports no file/);
});

test("upload rejects a host path outside the allowed directories", async () => {
  const device = fakeDevice();
  const res = await upload(device, { inputPath: "/etc/hostname", path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /outside the allowed directories/);
  assert.deepEqual(device.log, []);
});

test("upload reports progress per file and stops when the signal aborts", async () => {
  const device = fakeDevice();
  const dir = scratch({ "g/a.prg": "11", "g/b.prg": "22", "g/c.prg": "33" });
  const controller = new AbortController();
  const progress = [];
  const originalUpload = device.session.upload;
  device.session.upload = async (...args) => { await originalUpload(...args); if (args[1] === "a.prg") controller.abort(); };
  const res = await upload(device, { inputPath: path.join(dir, "g"), path: "/USB2" }, { signal: controller.signal, reportProgress: (done, total, message) => progress.push([done, total, message]) });
  assert.equal(res.isError, true);
  assert.equal(res.metadata.cancelled, true);
  assert.deepEqual(writes(device).filter((l) => l.startsWith("STOR")), ["STOR /USB2/g/a.prg"]);
  assert.ok(device.log.includes("CLOSE"), "the FTP connection was closed");
  assert.deepEqual(progress[0], [0, 3, "Uploading g/a.prg"]);
});

test("upload is destructive: no-destructive and read-only access modes block it", async () => {
  for (const mode of ["no-destructive", "read-only"]) {
    const previous = process.env.C64BRIDGE_ACCESS;
    process.env.C64BRIDGE_ACCESS = mode;
    try {
      const device = fakeDevice();
      const dir = scratch({ "a.prg": "abc" });
      const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2" });
      assert.equal(res.isError, true);
      assert.match(text(res), /is blocked/);
      assert.deepEqual(device.log, []);
    } finally {
      if (previous === undefined) delete process.env.C64BRIDGE_ACCESS;
      else process.env.C64BRIDGE_ACCESS = previous;
    }
  }
});

// Review findings.

test("upload opens no FTP connection when the arguments or the host files are invalid", async () => {
  const dir = scratch({ "a.prg": "abc", "empty/e.prg": "" });
  for (const args of [
    { inputPath: path.join(dir, "a.prg"), path: "/Flash/x" },
    { inputPath: path.join(dir, "a.prg"), path: "/USB2/x.d64" },
    { inputPath: path.join(dir, "empty"), path: "/USB2" },
    { inputPath: path.join(dir, "missing"), path: "/USB2" },
  ]) {
    const device = fakeDevice();
    const res = await upload(device, args);
    assert.equal(res.isError, true);
    assert.equal(device.client.opened, 0, JSON.stringify(args));
  }
});

test("upload closes the FTP connection on every path after opening it", async () => {
  const dir = scratch({ "a.prg": "abc" });
  const clash = fakeDevice({ "/USB2/a.prg": 1 });
  assert.equal((await upload(clash, { inputPath: path.join(dir, "a.prg"), path: "/USB2" })).isError, true);
  assert.equal(clash.log.filter((l) => l === "CLOSE").length >= 1, true);
  const broken = fakeDevice();
  broken.session.listDir = async () => { throw new Error("connection reset"); };
  let closed = 0;
  broken.session.close = () => { closed += 1; };
  assert.equal((await upload(broken, { inputPath: path.join(dir, "a.prg"), path: "/USB2" })).isError, true);
  assert.equal(closed >= 1, true);
});

test("upload returns the cancelled result when the signal is already aborted, without opening a connection", async () => {
  const device = fakeDevice();
  const dir = scratch({ "a.prg": "abc" });
  const controller = new AbortController();
  controller.abort();
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2" }, { signal: controller.signal });
  assert.equal(res.isError, true);
  assert.equal(res.metadata.cancelled, true);
  assert.equal(device.client.opened, 0);
});

test("upload refuses a host folder whose own name has a disk image extension", async () => {
  const device = fakeDevice();
  const dir = scratch({ "game.d64/a.prg": "abc" });
  const res = await upload(device, { inputPath: path.join(dir, "game.d64"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /disk image/);
  assert.deepEqual(device.log, []);
});

test("upload of a symbolic link as inputPath uses the name given, not the target name", async () => {
  const device = fakeDevice();
  const dir = scratch({ "real-target.bin": "abcd" });
  fs.symlinkSync(path.join(dir, "real-target.bin"), path.join(dir, "shown.prg"));
  const res = await upload(device, { inputPath: path.join(dir, "shown.prg"), path: "/USB2" });
  assert.notEqual(res.isError, true, text(res));
  assert.deepEqual(writes(device), ["STOR /USB2/shown.prg"]);
});

test("upload refuses a file and a folder whose names differ only in case, before any write", async () => {
  const dir = scratch({ "game/Foo": "11", "game/foo/b.prg": "22" });
  if (fs.readdirSync(path.join(dir, "game")).length < 2) return;
  const device = fakeDevice();
  const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2" });
  assert.equal(res.isError, true);
  assert.match(text(res), /differ only in case/);
  assert.deepEqual(writes(device), []);
});

test("upload refuses a file where the device has a folder, and a folder where the device has a file, differing in case", async () => {
  const dir = scratch({ "x/foo": "11" });
  const folderOnDevice = fakeDevice({ "/USB2/x/FOO/inner": 1 });
  const a = await upload(folderOnDevice, { inputPath: path.join(dir, "x"), path: "/USB2", overwrite: true });
  assert.equal(a.isError, true);
  assert.deepEqual(writes(folderOnDevice), []);
  const dir2 = scratch({ "x/foo/b.prg": "11" });
  const fileOnDevice = fakeDevice({ "/USB2/x/FOO": 3 });
  const b = await upload(fileOnDevice, { inputPath: path.join(dir2, "x"), path: "/USB2", overwrite: true });
  assert.equal(b.isError, true);
  assert.deepEqual(writes(fileOnDevice), []);
});

test("upload refuses host names with control characters or backslashes, so no FTP command can be injected", async () => {
  for (const file of ["a\r\nDELE x.prg", "back\\slash.prg", "tab\there.prg", "a\r\nDELE x/f.prg"]) {
    const dir = scratch({ [`game/${file}`]: "11" });
    const device = fakeDevice();
    const res = await upload(device, { inputPath: path.join(dir, "game"), path: "/USB2" });
    assert.equal(res.isError, true, JSON.stringify(file));
    assert.match(text(res), /control character|backslash/);
    assert.deepEqual(device.log, []);
  }
});

test("every failure after the first write lists the created folders and stored files and warns about a truncated file", async () => {
  const dir = scratch({ "g/a.prg": "11", "g/b.prg": "22", "g/sub/c.prg": "33" });
  const failing = {
    "a transfer error": (device) => { const o = device.session.upload; device.session.upload = async (d, n, f) => { if (n === "b.prg") throw new Error("data connection lost"); return o(d, n, f); }; },
    "a SIZE error": (device) => { device.session.size = async (d, n) => { if (n === "b.prg") throw new Error("control connection lost"); return 2; }; },
    "a folder creation error": (device) => { const o = device.session.makeDir; device.session.makeDir = async (d) => { if (d.endsWith("/sub")) throw new Error("mkdir refused"); return o(d); }; },
  };
  for (const [label, arrange] of Object.entries(failing)) {
    const device = fakeDevice();
    arrange(device);
    const res = await upload(device, { inputPath: path.join(dir, "g"), path: "/USB2" });
    assert.equal(res.isError, true, label);
    const message = text(res);
    assert.match(message, /\/USB2\/g\b/, `${label}: lists created folders: ${message}`);
    if (label !== "a folder creation error") assert.match(message, /truncated|incomplete/, `${label}: ${message}`);
    if (label !== "a folder creation error") assert.match(message, /\/USB2\/g\/a\.prg/, `${label}: lists stored files: ${message}`);
  }
});

test("a SIZE mismatch error says the file on the device may be truncated", async () => {
  const device = fakeDevice();
  device.session.truncateTo = 2;
  const dir = scratch({ "a.prg": "abcd" });
  const res = await upload(device, { inputPath: path.join(dir, "a.prg"), path: "/USB2" });
  assert.match(text(res), /truncated|incomplete/);
});

test("the upload operation description states that a failed transfer can leave a truncated file", () => {
  const tool = toolRegistry.list().find((entry) => entry.name === "c64_disk");
  const variant = tool.inputSchema.oneOf?.find((v) => v.properties?.op?.const === "upload" || v.properties?.op?.enum?.[0] === "upload");
  assert.match(JSON.stringify(variant ?? tool.inputSchema), /truncated/);
});

test("c64_disk.upload is a destructive allowlisted task operation with honoured cancellation", () => {
  const entry = lookupAllowlist("c64_disk.upload");
  assert.equal(entry?.effect, "destructive");
  assert.equal(entry?.cancellation, "honoured");
});
