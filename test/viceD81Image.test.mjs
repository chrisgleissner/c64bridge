// The host file of a D81 attached to VICE (src/vice/d81Image.ts): the side of a track that the 1581 still holds reaches the
// file, and an image that the host rebuilt keeps its bytes. The first part uses a fake drive, the second x64sc.
import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { ViceBackend } from "../src/device.js";
import { attachedD81, heldSide, lastWriter, settleD81 } from "../src/vice/d81Image.js";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, skipOrFail, withViceLock } from "./helpers/knowledgeVice.mjs";

const D81_BYTES = 819200;
const SIDE = 5120;
const DIRECTORY = 78 * SIDE; // track 40, sectors 0 to 19

function crc16(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return [crc >> 8, crc & 0xff];
}

/** A snapshot with the FDD module of drive 8 as VICE 3.10 writes it (fdd.c): the raw side, rotated by `shift` bytes. */
function snapshotOf(disk, side, { pending = true, shift = 0, broken = [] } = {}) {
  const size = 6250;
  const track = side >> 1;
  const raw = [];
  const marks = [];
  const put = (bytes, mark = false) => { for (const byte of bytes) { raw.push(byte); marks.push(mark); } };
  put(new Array(32).fill(0x4e));
  for (let sector = 0; sector < 10; sector += 1) {
    const id = [0xfe, track, side & 1, sector + 1, 2];
    put(new Array(12).fill(0)); put([0xa1, 0xa1, 0xa1], true); put([...id, ...crc16([0xa1, 0xa1, 0xa1, ...id])]);
    put(new Array(22).fill(0x4e));
    const data = [0xfb, ...disk.subarray(side * SIDE + sector * 512, side * SIDE + sector * 512 + 512)];
    const crc = crc16([0xa1, 0xa1, 0xa1, ...data]);
    put(new Array(12).fill(0)); put([0xa1, 0xa1, 0xa1], true); put([...data, ...(broken.includes(sector) ? [crc[0] ^ 1, crc[1]] : crc)]);
    put([0xff, ...new Array(34).fill(0x4e)]);
  }
  while (raw.length < size) put([0x4e]);
  const rotated = Buffer.alloc(size), sync = Buffer.alloc((size + 7) >> 3);
  raw.forEach((byte, i) => {
    const at = (i + shift) % size;
    rotated[at] = byte;
    if (marks[i]) sync[at >> 3] |= 0x80 >> (at & 7);
  });
  const fields = Buffer.alloc(29);
  fields[27] = side ^ 1; // physical track * 2 + head, whose sense is inverted
  fields[28] = pending ? 1 : 0;
  const module = (name, body) => {
    const header = Buffer.alloc(22);
    header.write(name, "latin1");
    header.writeUInt32LE(22 + body.length, 18);
    return Buffer.concat([header, body]);
  };
  return Buffer.concat([Buffer.alloc(58), module("DRIVE8", Buffer.alloc(9)), module("FDD0", Buffer.concat([fields, rotated, sync])), module("FDD4", Buffer.alloc(40))]);
}

const TYPE = { open: 0x01, seq: 0x81, prg: 0x82, scratched: 0 };
/** A disk whose directory has the given entries ({slot, type, start, name, blocks}) and whose data tracks hold `data` ([side, value]). */
function disk({ title = "GAME", files = [], data = [] } = {}) {
  const bytes = Buffer.alloc(D81_BYTES);
  bytes.write(title.padEnd(16, "\xa0"), DIRECTORY + 4, "latin1");
  for (const { slot, type = TYPE.prg, start: [track, sector], name, blocks = 1 } of files) {
    const at = DIRECTORY + 3 * 256 + slot * 32;
    bytes[at + 2] = type; bytes[at + 3] = track; bytes[at + 4] = sector;
    bytes.write(name.padEnd(16, "\xa0"), at + 5, "latin1");
    bytes[at + 30] = blocks;
  }
  for (const [side, value] of data) bytes.fill(value, side * SIDE, (side + 1) * SIDE);
  return bytes;
}
const AA = { slot: 0, start: [39, 0], name: "AA", blocks: 2 };
const MINE = { slot: 1, start: [39, 2], name: "MINE" };

function workFile(t, bytes) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vice-d81-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "work.d81");
  fs.writeFileSync(file, bytes);
  return file;
}

/** A 1581 that holds `side` of `held`; VICE writes a pending side when the image is detached. */
function fakeDrive(file, held, { side = 78, pending = true, ...options } = {}) {
  const drive = {
    pending,
    readonly: 0,
    detached: 0,
    async dumpSnapshot(target) { fs.writeFileSync(target, snapshotOf(held, side, { pending: drive.pending, ...options })); },
    async resourceSet(name, value) {
      assert.equal(name, "AttachDevice8d0Readonly");
      if (drive.readonly === value) return;
      drive.readonly = value;
      drive.detached += 1;
      if (!drive.pending) return;
      drive.pending = false;
      const handle = fs.openSync(file, "r+");
      fs.writeSync(handle, held, side * SIDE, SIDE, side * SIDE);
      fs.closeSync(handle);
    },
  };
  return drive;
}
const summary = ({ state, discardedWrite, undecided }) => [state, discardedWrite, undecided === true];

test("the side of a track in a VICE snapshot decodes to the sectors of the image, at any position", () => {
  const bytes = disk({ files: [AA], data: [[7, 0x5a]] });
  for (let i = 0; i < SIDE; i += 1) bytes[9 * SIDE + i] = (i * 31) & 0xff;
  for (const [side, shift] of [[78, 0], [7, 6000], [9, 90]]) {
    const held = heldSide(snapshotOf(bytes, side, { shift }));
    assert.deepEqual([held.side, held.pending, held.sectors.size], [side, true, 10]);
    for (const [sector, data] of held.sectors) assert.ok(data.equals(bytes.subarray(side * SIDE + sector * 512, side * SIDE + sector * 512 + 512)), `${side}/${sector}`);
  }
  assert.equal(heldSide(snapshotOf(bytes, 78, { broken: [4] })).sectors.has(4), false, "a sector that is being written is left out");
  assert.equal(heldSide(Buffer.alloc(100)), null);
  const unloaded = snapshotOf(bytes, 78);
  unloaded[58 + 31 + 22 + 27] = 0xff; // no track read since the image was attached
  assert.equal(heldSide(unloaded), null);
});

test("a save that the 1581 still holds reaches the host file and stays there", async (t) => {
  const mounted = disk({ files: [AA] });
  const file = workFile(t, mounted);
  const attached = await attachedD81(file);
  // The data and the open entry were written, the closed entry is in the drive.
  fs.writeFileSync(file, disk({ files: [AA, { ...MINE, type: TYPE.open, blocks: 0 }], data: [[76, 0x11]] }));
  const saved = disk({ files: [AA, MINE], data: [[76, 0x11]] });
  const drive = fakeDrive(file, saved);
  for (let round = 0; round < 2; round += 1) {
    assert.deepEqual(summary(await settleD81(drive, file, attached)), ["current", false, false]);
    assert.ok(fs.readFileSync(file).equals(saved));
  }
  assert.equal(drive.detached, 0, "the running program keeps its disk");
});

test("an image rebuilt on the host keeps its bytes when the 1581 still holds an older directory", async (t) => {
  const mounted = disk({ files: [AA] });
  const saved = disk({ files: [AA, MINE] });
  const rebuilds = {
    "other program, same title": disk({ files: [AA], data: [[3, 9]] }),
    "other title": disk({ title: "SECOND", files: [AA], data: [[3, 9]] }),
    "more files": disk({ files: [AA, { slot: 1, start: [39, 7], name: "BB" }, { slot: 2, start: [38, 0], name: "CC" }] }),
  };
  for (const [name, rebuilt] of Object.entries(rebuilds)) {
    const file = workFile(t, mounted);
    const attached = await attachedD81(file);
    fs.writeFileSync(file, rebuilt);
    const drive = fakeDrive(file, saved);
    assert.deepEqual(summary(await settleD81(drive, file, attached)), ["changed_on_host", true, false], name);
    assert.ok(fs.readFileSync(file).equals(rebuilt), name);
    assert.deepEqual([drive.pending, drive.readonly, drive.detached], [false, 0, 2], "VICE has nothing left to write");
    assert.deepEqual(summary(await settleD81(fakeDrive(file, rebuilt, { pending: false }), file, attached)), ["changed_on_host", false, false], "until the next mount");
  }
});

test("a save after list_drives and a rebuild in between: the settled save counts as known", async (t) => {
  const file = workFile(t, disk({ files: [AA] }));
  const attached = await attachedD81(file);
  const saved = disk({ files: [AA, MINE] });
  await settleD81(fakeDrive(file, saved), file, attached);
  const rebuilt = disk({ files: [AA], data: [[3, 9]] });
  fs.writeFileSync(file, rebuilt);
  assert.deepEqual(summary(await settleD81(fakeDrive(file, saved), file, attached)), ["changed_on_host", true, false]);
  assert.ok(fs.readFileSync(file).equals(rebuilt));
});

test("[A:TOOL-898g] the write of the drive stays when nothing shows that the host changed the file", async (t) => {
  const mounted = disk({ files: [AA, MINE], data: [[20, 1]] });
  // A block written twice by the program itself: the file has the first version, the drive the second, which equals the
  // content at the mount.
  const twice = workFile(t, mounted);
  const attached = await attachedD81(twice);
  fs.writeFileSync(twice, disk({ files: [AA, MINE], data: [[20, 2]] }));
  const drive = fakeDrive(twice, mounted, { side: 20 });
  assert.deepEqual(summary(await settleD81(drive, twice, attached)), ["current", false, true]);
  assert.ok(fs.readFileSync(twice).equals(mounted), "the last write of the program is in the file");
  assert.equal(attached.undecided, true, "and the result says so until the next mount");

  // The only difference to the mounted file is the pending side: nobody else wrote.
  const scratch = workFile(t, mounted);
  const scratched = disk({ files: [AA, { ...MINE, type: TYPE.scratched }], data: [[20, 1]] });
  assert.deepEqual(summary(await settleD81(fakeDrive(scratch, scratched), scratch, await attachedD81(scratch))), ["current", false, false]);
  assert.ok(fs.readFileSync(scratch).equals(scratched));
});

test("a sector that the drive is writing is not copied to the file", async (t) => {
  const mounted = disk({ files: [AA] });
  const file = workFile(t, mounted);
  const attached = await attachedD81(file);
  const half = disk({ files: [AA, MINE], title: "GAME" });
  await settleD81(fakeDrive(file, half, { broken: [1] }), file, attached);
  assert.ok(fs.readFileSync(file).equals(mounted));
});

test("a file that took the place of the attached one, was read without a change or is half written is left alone", async (t) => {
  const mounted = disk({ files: [AA] });
  const saved = disk({ files: [AA, MINE] });
  const renamed = workFile(t, mounted);
  let attached = await attachedD81(renamed);
  const rebuilt = disk({ files: [AA], data: [[3, 9]] });
  fs.writeFileSync(`${renamed}.new`, rebuilt);
  fs.renameSync(`${renamed}.new`, renamed);
  assert.deepEqual(summary(await settleD81(fakeDrive(renamed, saved), renamed, attached)), ["changed_on_host", false, false]);
  assert.ok(fs.readFileSync(renamed).equals(rebuilt));

  const read = workFile(t, mounted);
  attached = await attachedD81(read);
  const other = disk({ files: [AA], title: "SECOND" });
  fs.writeFileSync(read, other);
  const clean = fakeDrive(read, mounted, { pending: false });
  assert.deepEqual(summary(await settleD81(clean, read, attached)), ["changed_on_host", false, false]);
  assert.ok(fs.readFileSync(read).equals(other));

  const partial = workFile(t, mounted);
  attached = await attachedD81(partial);
  fs.writeFileSync(partial, rebuilt.subarray(0, 100_000));
  const drive = fakeDrive(partial, saved);
  assert.deepEqual(summary(await settleD81(drive, partial, attached)), ["changed_on_host", false, false]);
  assert.deepEqual([fs.statSync(partial).size, drive.detached], [100_000, 0]);

  const withErrors = workFile(t, mounted);
  attached = await attachedD81(withErrors);
  fs.writeFileSync(withErrors, Buffer.concat([rebuilt, Buffer.alloc(3200, 1)]));
  assert.deepEqual(summary(await settleD81(fakeDrive(withErrors, saved), withErrors, attached)), ["changed_on_host", true, false]);
  assert.ok(fs.readFileSync(withErrors).equals(Buffer.concat([rebuilt, Buffer.alloc(3200, 1)])));

  const unread = workFile(t, mounted);
  attached = await attachedD81(unread);
  assert.equal((await settleD81({ dumpSnapshot: async (target) => fs.writeFileSync(target, "") }, unread, attached)).state, "unknown");
});

test("the directory tells who wrote a file last", () => {
  const side = (options) => disk(options).subarray(DIRECTORY, DIRECTORY + SIDE);
  const known = side({ files: [AA] });
  const cases = [
    ["the open entry of the closed file is on disk", "drive", [AA, { ...MINE, type: TYPE.open }], [AA, MINE]],
    ["the drive holds a file that never was on disk", "host", [AA], [AA, MINE]],
    ["a new file in place of the old one", "host", [AA, { ...MINE, start: [38, 1] }], [AA, MINE]],
    ["a renamed file", "unknown", [AA, MINE], [AA, { ...MINE, name: "NEW" }]],
    ["a scratched file", "unknown", [AA, MINE], [AA, { ...MINE, type: TYPE.scratched }]],
    ["a sorted directory", "unknown", [{ ...AA, slot: 1 }, { ...MINE, slot: 0 }], [AA, MINE]],
    ["a file replaced with @:", "unknown", [AA, { ...MINE, type: 0xa2 }], [AA, { ...MINE, start: [38, 5] }]],
    ["a new partition", "unknown", [AA], [AA, { slot: 1, type: 0x85, start: [1, 0], name: "PART" }]],
    ["an entry that the drive never had", "host", [AA, MINE], [AA]],
    ["a formatted disk", "unknown", [AA, MINE], []],
  ];
  for (const [name, expected, inFile, held] of cases) assert.equal(lastWriter(known, side({ files: inFile }), side({ files: held })), expected, name);
  assert.equal(lastWriter(known, side({ title: "SECOND", files: [AA] }), side({ files: [AA] })), "host", "a title that the drive did not change");
  assert.equal(lastWriter(known, side({ files: [AA] }), side({ title: "RENAMED", files: [AA] })), "unknown", "a title that the program changed");
});

// ----------------------------------------------------------------------------------------------- through the backend

/** A backend whose drive 8 has `file` attached and holds the directory side of `held`. */
async function attachedDrive(file, held) {
  const monitor = fakeDrive(file, held);
  const light = { on: false };
  Object.assign(monitor, {
    light,
    async resourceGet() { return { type: "int", value: 1581 }; },
    async memGetBank(address, _end, _bank, memspace) {
      assert.deepEqual([address, memspace], [0x4000, 1], "a 1581 has no VIA at $1C00");
      return Buffer.from([light.on ? 0x40 : 0]);
    },
    async exitMonitor() { monitor.onResume?.(); },
  });
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  backend.manageProcess = false;
  backend.withClient = async (fn) => fn(monitor);
  backend.withMonitor = async (fn) => fn(monitor);
  backend.attachedImages.set(8, file);
  backend.d81 = await attachedD81(file);
  const hostImage = async () => (await backend.drivesList()).find((entry) => entry.id === "drive8")?.hostImage;
  return { backend, monitor, light, hostImage };
}

test("[A:TOOL-898g] list_drives waits until the 1581 has closed its file, and reports the host file", async (t) => {
  const mounted = disk({ files: [AA] });
  const saved = disk({ files: [AA, MINE] });
  const file = workFile(t, mounted);
  const own = await attachedDrive(file, saved);
  own.light.on = true;
  own.monitor.onResume = () => { own.light.on = false; };
  assert.deepEqual(await own.hostImage(), { state: "current" });
  assert.ok(fs.readFileSync(file).equals(saved));

  const stopped = await attachedDrive(workFile(t, mounted), saved);
  stopped.backend.isCpuStopped = () => true;
  stopped.light.on = true;
  assert.equal((await stopped.hostImage()).state, "open");

  const rebuiltFile = workFile(t, mounted);
  const rebuilt = await attachedDrive(rebuiltFile, saved);
  fs.writeFileSync(rebuiltFile, disk({ files: [AA], data: [[3, 9]] }));
  assert.equal((await rebuilt.hostImage()).state, "changed_on_host");

  // The program renamed AA; the host file has other data that nothing explains.
  const unclearFile = workFile(t, mounted);
  const unclear = await attachedDrive(unclearFile, disk({ files: [{ ...AA, name: "RENAMED" }] }));
  fs.writeFileSync(unclearFile, disk({ files: [AA], data: [[3, 9]] }));
  const state = await unclear.hostImage();
  assert.equal(state.state, "current");
  assert.match(state.note, /The write of the drive was kept\. If you rebuilt the file/);
});

test("no operation lets the 1581 write an old directory into an image that the host rebuilt", async (t) => {
  const mounted = disk({ files: [AA] });
  const saved = disk({ files: [AA, MINE] });
  const rebuilt = disk({ files: [AA], data: [[3, 9]] });
  const operations = {
    "drive off": (backend) => backend.driveOff("drive8"),
    "drive mode": (backend) => backend.driveSetMode("drive8", "1571"),
    "config set": (backend) => backend.configSet("Drives", "Drive8Type", "1571"),
  };
  for (const [name, run] of Object.entries(operations)) {
    const file = workFile(t, mounted);
    const drive = await attachedDrive(file, saved);
    const setResource = drive.monitor.resourceSet;
    // Another drive type detaches the image as another write protection does.
    drive.monitor.resourceSet = (resource, value) => setResource(resource === "Drive8Type" ? "AttachDevice8d0Readonly" : resource, resource === "Drive8Type" ? 2 : value);
    fs.writeFileSync(file, rebuilt);
    await run(drive.backend);
    assert.ok(fs.readFileSync(file).equals(rebuilt), `${name} changed the rebuilt image`);
    const own = workFile(t, mounted);
    const program = await attachedDrive(own, saved);
    let resumed = 0;
    program.light.on = true; // the directory entry is still to come
    program.monitor.onResume = () => { program.light.on = false; resumed += 1; };
    program.monitor.resourceSet = async () => undefined;
    await run(program.backend);
    assert.ok(fs.readFileSync(own).equals(saved), `${name} lost the drive's own write`);
    assert.ok(resumed > 0, `${name} did not wait for the drive`);
  }
});

test("a snapshot is saved without letting the CPU run on, and another one is loaded only after the 1581 has written its directory", async (t) => {
  const saved = disk({ files: [AA, MINE] });
  const start = async () => {
    const file = workFile(t, disk({ files: [AA] }));
    const drive = await attachedDrive(file, saved);
    let resumed = 0;
    drive.light.on = true;
    drive.monitor.onResume = () => { drive.light.on = false; resumed += 1; };
    drive.monitor.undumpSnapshot = async () => 0xe5cd;
    return { ...drive, resumed: () => resumed, written: () => fs.readFileSync(file).equals(saved), target: `${file}.vsf` };
  };
  // diagnose and try_run save while they read the machine: a CPU that runs on would mix two moments.
  const save = await start();
  await save.backend.saveSnapshot(save.monitor, save.target);
  assert.deepEqual([save.resumed(), save.written()], [0, true]);
  await save.backend.loadSnapshot(save.monitor, save.target, { savedJustNow: true });
  assert.equal(save.resumed(), 0);
  // A snapshot of an earlier time replaces the drive, and with it a directory entry that is still to come.
  const load = await start();
  await load.backend.loadSnapshot(load.monitor, load.target);
  assert.deepEqual([load.resumed(), load.written()], [1, true]);
});

// ------------------------------------------------------------------------------------------------------- real x64sc

const c1541 = (...args) => execFileSync("c1541", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

test("x64sc: a program's own saves to a d81 are complete on the host after list_drives, before a mount and at the poweroff", async (t) => {
  const vice = gateVice(t, { display: true, tools: ["c1541"] });
  if (!vice) return;
  if (!fs.existsSync(path.join(vice.romDir, "DRIVES", "dos1581-318045-02.bin"))) return skipOrFail(t, "VICE has no ROM of the 1581");
  const directory = path.dirname(workFile(t, Buffer.alloc(0)));
  const file = path.join(directory, "game.d81");
  const other = path.join(directory, "other.d81");
  const first = path.join(directory, "first.prg");
  fs.writeFileSync(first, Buffer.from([1, 8, 11, 8, 10, 0, 0x99, 0x22, 0x41, 0x22, 0, 0, 0]));
  for (const [image, title] of [[file, "game"], [other, "other"]]) c1541("-format", `${title},01`, "d81", image, "-write", first, "aa");
  const listing = () => c1541("-attach", file, "-list");
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":89", vice }, async (call) => {
    await call("c64_disk", { op: "mount", drive: "8", image: file });
    const run = async (lines, done) => {
      await call("c64_program", { op: "upload_run_basic", program: lines.join("\n") });
      await call("c64_memory", { op: "wait_for_text", pattern: done, timeoutMs: 60_000 });
    };
    await run(["10 A$=\"ABC\"", "20 SAVE\"MINE\",8", "30 PRINT \"STORED\""], "STORED");
    const drives = await call("c64_disk", { op: "list_drives" });
    assert.match(JSON.stringify(drives), /"hostImage":\{"state":"current"\}/);
    assert.match(listing(), /"mine" +prg /);
    // Delete and save again, then mount another image at once.
    await run(["10 OPEN 15,8,15,\"S0:MINE\":CLOSE 15", "20 SAVE\"LATER\",8", "30 PRINT \"SECOND\""], "SECOND");
    await call("c64_disk", { op: "mount", drive: "8", image: other });
    assert.match(listing(), /"later" +prg /);
    assert.ok(!listing().includes('"mine"'));
    // The emulator ends directly after a save, as it does when the server exits.
    await call("c64_disk", { op: "mount", drive: "8", image: file });
    await run(["10 SAVE\"LAST\",8", "20 PRINT \"THIRD\""], "THIRD");
    await call("c64_system", { op: "poweroff" });
    assert.match(listing(), /[1-9]\d* +"last" +prg /);
  }));
});
