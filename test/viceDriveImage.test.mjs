// The host file of a disk image attached to VICE (src/vice/driveImage.ts): a pending track is written on request, and a file
// that the host rebuilt is never overwritten by the drive's late write. The first part uses a fake drive, the second x64sc.
import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { C64Client } from "../src/c64Client.js";
import { ViceBackend } from "../src/device.js";
import { decodeTrack, settleDriveImage, snapshotDiskTracks } from "../src/vice/driveImage.js";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { encodeTrack, g64Of, SECTORS, START } from "./helpers/gcrDisk.mjs";
import { gateVice, skipOrFail, withViceLock } from "./helpers/knowledgeVice.mjs";
import { debugModuleGroup } from "../src/tools/debug.js";
import { fakeVice } from "./helpers/fakeViceCpu.mjs";
import { context } from "./helpers/gd2Mocks.mjs";

const D64_BYTES = 174848;

const snapshots = new WeakMap(); // the encoding is slow, and several tests save the same disk
function snapshotOf(image) {
  if (!snapshots.has(image)) snapshots.set(image, encodeSnapshot(image));
  return snapshots.get(image);
}

function encodeSnapshot(image) {
  const tracks = [];
  for (let half = 0; half < 84; half += 1) {
    const raw = half % 2 === 0 && half < 70 ? encodeTrack(image, half / 2 + 1, half) : Buffer.alloc(0);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(raw.length);
    tracks.push(size, raw);
  }
  const module = (name, body) => {
    const header = Buffer.alloc(22);
    header.write(name, "latin1");
    header.writeUInt32LE(22 + body.length, 18);
    return Buffer.concat([header, body]);
  };
  return Buffer.concat([Buffer.alloc(58), module("DRIVE8", Buffer.alloc(9)), module("GCRIMAGE0", Buffer.concat([Buffer.from([84, 0, 0, 0]), ...tracks]))]);
}

/** A drive that holds `disk` and has not yet written the tracks of `pending` to `file`; saving a snapshot writes them. */
function fakeDrive(file, disk, pending) {
  return {
    async dumpSnapshot(target) {
      const handle = fs.openSync(file, "r+");
      for (const track of pending.splice(0)) fs.writeSync(handle, disk, START[track], SECTORS(track) * 256, START[track]);
      fs.closeSync(handle);
      fs.writeFileSync(target, snapshotOf(disk));
    },
  };
}

function image(...changes) {
  const bytes = Buffer.alloc(D64_BYTES);
  for (const [track, sector, value] of changes) bytes.fill(value, START[track] + sector * 256, START[track] + sector * 256 + 256);
  return bytes;
}

function workFile(t, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-drive-image-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "work.d64");
  fs.writeFileSync(file, bytes);
  return file;
}

test("the disk of a VICE snapshot decodes to the sectors of the image, at any bit position", () => {
  const disk = image([1, 0, 0x11], [18, 1, 0xff], [35, 16, 0x5a]);
  const tracks = snapshotDiskTracks(snapshotOf(disk));
  assert.equal(tracks.size, 35);
  for (const track of [1, 18, 35]) {
    const sectors = decodeTrack(tracks.get(track));
    assert.equal(sectors.size, SECTORS(track));
    for (const [sector, data] of sectors) assert.ok(data.equals(disk.subarray(START[track] + sector * 256, START[track] + sector * 256 + 256)), `${track}/${sector}`);
  }
  assert.equal(snapshotDiskTracks(Buffer.alloc(100)), null);
});

test("a pending save reaches the host file, also after earlier tracks were written", async (t) => {
  const saved = image([18, 0, 2], [18, 1, 2], [17, 0, 3]);
  // The data track and a first version of the directory are in the file already; the closed directory is pending.
  const file = workFile(t, image([18, 0, 9], [18, 1, 9], [17, 0, 3]));
  const settled = await settleDriveImage(fakeDrive(file, saved, [18]), file);
  assert.deepEqual([settled.state, settled.discardedWrite], ["current", false]);
  assert.ok(fs.readFileSync(file).equals(saved));
  const again = await settleDriveImage(fakeDrive(file, saved, []), file);
  assert.deepEqual([again.state, again.discardedWrite], ["current", false]);
});

test("an image rebuilt on the host keeps its bytes when the drive writes late", async (t) => {
  const saved = image([18, 0, 2], [17, 0, 3]);
  const rebuilt = image([18, 0, 7], [17, 0, 8], [20, 3, 9]);
  const file = workFile(t, rebuilt);
  const settled = await settleDriveImage(fakeDrive(file, saved, [18]), file);
  assert.deepEqual([settled.state, settled.discardedWrite], ["changed_on_host", true]);
  assert.ok(fs.readFileSync(file).equals(rebuilt));
  // Nothing is pending any more, and the drive still works on the old disk.
  assert.equal((await settleDriveImage(fakeDrive(file, saved, []), file)).state, "changed_on_host");
});

test("a rebuild that ends while the snapshot is saved is kept; only the drive's own track is put back", async (t) => {
  const saved = image([18, 0, 2], [17, 0, 3]);
  const partial = image([18, 0, 7], [20, 3, 9]);
  const finished = image([18, 0, 7], [20, 3, 9], [25, 1, 4]);
  for (const [pending, discarded] of [[[18], true], [[], false]]) {
    const file = workFile(t, partial);
    const drive = fakeDrive(file, saved, pending);
    const settled = await settleDriveImage({
      async dumpSnapshot(target) {
        const handle = fs.openSync(file, "r+"); // the build tool on the host writes its last track
        fs.writeSync(handle, finished, START[25], SECTORS(25) * 256, START[25]);
        fs.closeSync(handle);
        await drive.dumpSnapshot(target);
      },
    }, file);
    assert.deepEqual([settled.state, settled.discardedWrite], ["changed_on_host", discarded]);
    assert.ok(fs.readFileSync(file).equals(finished), "the host's late bytes stay");
  }
});

test("a file that grows while the snapshot is saved was written by the host and is not touched", async (t) => {
  const finished = image([1, 0, 5], [18, 0, 7]);
  const file = workFile(t, finished.subarray(0, START[10]));
  const settled = await settleDriveImage({
    async dumpSnapshot(target) {
      fs.writeFileSync(file, finished);
      fs.writeFileSync(target, snapshotOf(image([18, 0, 2])));
    },
  }, file);
  assert.deepEqual([settled.state, settled.discardedWrite], ["changed_on_host", false]);
  assert.ok(fs.readFileSync(file).equals(finished));
});

test("a second save with the same data is the drive's own write, although only the directory track differs from the mounted image", async (t) => {
  // "S0:SCORES" and a new SCORES with the same content: the data track ends as it was, and the drive writes the
  // directory track twice, first with the open entry and then with the closed one.
  const openEntry = image([18, 0, 1], [18, 1, 2], [17, 0, 5]);
  const closedEntry = image([18, 0, 1], [18, 1, 3], [17, 0, 5]);
  const file = workFile(t, openEntry);
  const settled = await settleDriveImage(fakeDrive(file, closedEntry, [18]), file);
  assert.deepEqual([settled.state, settled.discardedWrite], ["current", false]);
  assert.ok(fs.readFileSync(file).equals(closedEntry));
});

test("a G64 is compared by its raw tracks", async (t) => {
  const disk = image([18, 0, 2], [17, 0, 3]);
  const g64 = path.join(path.dirname(workFile(t, disk)), "work.g64");
  const idle = { dumpSnapshot: async (target) => fs.writeFileSync(target, snapshotOf(disk)) };
  fs.writeFileSync(g64, g64Of(disk));
  assert.equal((await settleDriveImage(idle, g64)).state, "current");
  fs.writeFileSync(g64, g64Of(image([18, 0, 9])));
  assert.equal((await settleDriveImage(idle, g64)).state, "changed_on_host");
});

test("a VICE that writes no snapshot of the disk leaves the state unknown", async (t) => {
  const file = workFile(t, image());
  const settled = await settleDriveImage({ dumpSnapshot: async (target) => fs.writeFileSync(target, "") }, file);
  assert.deepEqual([settled.state, settled.discardedWrite], ["unknown", false]);
});

/** A client on a VICE whose drive 8 holds `disk` with track 18 pending; every command that moves the head writes it. */
function attachedDrive(file, disk) {
  const pending = [18];
  const drive = { portB: 0, pcr: 0xee };
  const write = () => {
    const handle = fs.openSync(file, "r+");
    for (const track of pending.splice(0)) fs.writeSync(handle, disk, START[track], SECTORS(track) * 256, START[track]);
    fs.closeSync(handle);
  };
  const vice = fakeVice("*=$c000\nstart: inc $0400\n jmp start");
  const monitor = {
    ...vice.client,
    async dumpSnapshot(target) { write(); fs.writeFileSync(target, snapshotOf(disk)); },
    async undumpSnapshot() { write(); return 0xe5cd; },
    async resetDrive() { write(); },
    async resourceSet() { write(); },
    async resourceGet(name) { return { type: "int", value: name === "MachineVideoStandard" ? 1 : 1541 }; },
    async memGetBank(start, end, bank, memspace) { return memspace === 1 ? Buffer.from([start === 0x1c00 ? drive.portB : drive.pcr]) : vice.client.memGetBank(start, end, bank); },
    async exitMonitor() { drive.onResume?.(); },
  };
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  backend.manageProcess = false;
  backend.withClient = async (fn) => fn(monitor);
  backend.withMonitor = async (fn) => fn(monitor);
  backend.withNewClient = async (fn) => fn(monitor);
  backend.attachedImages.set(8, file);
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve(backend);
  return { backend, client, drive, vice };
}

test("no operation lets the drive write a pending track into an image that the host rebuilt", async (t) => {
  const saved = image([18, 0, 2], [17, 0, 3]);
  const rebuilt = image([18, 0, 7], [17, 0, 8]);
  const operations = {
    "drive reset": ({ backend }) => backend.driveReset("drive8"),
    "drive off": ({ backend }) => backend.driveOff("drive8"),
    "drive mode": ({ backend }) => backend.driveSetMode("drive8", "1571"),
    "config set": ({ backend }) => backend.configSet("Drives", "Drive8Type", "1571"),
    "config batch": ({ backend }) => backend.configBatchUpdate({ Drives: { Drive8Type: 1571 } }),
    "resource set": ({ client }) => client.viceResourceSet("Drive8Type", 1571),
    // A new video standard power-cycles the machine with its drives.
    "video standard": ({ backend }) => backend.configSet("VICE", "MachineVideoStandard", "2"),
    "video standard in a batch": ({ backend }) => backend.configBatchUpdate({ VICE: { MachineVideoStandard: 2 } }),
    "video standard as a resource": ({ client }) => client.viceResourceSet("MachineVideoStandard", 2),
    "mains frequency": ({ client }) => client.viceResourceSet("MACHINEPOWERFREQUENCY", 60),
    "snapshot save": ({ client }) => client.viceSnapshotSave(path.join(os.tmpdir(), `drive-image-${process.pid}.vsf`), { saveDisks: true }),
    "snapshot restore": ({ client }) => client.viceSnapshotRestore("game.vsf"),
    "scenario from a snapshot": ({ client }) => client.viceExclusiveMonitor((_monitor, tools) => tools.loadSnapshot("game.vsf")),
    async diagnose({ backend, client, vice }) {
      backend.manageProcess = true; // the interrupt sources are read from a snapshot only when VICE runs here
      await vice.control.run(20);
      const result = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(client, "vice"));
      assert.equal(result.structuredContent.data.verdict, "running");
    },
  };
  for (const [name, run] of Object.entries(operations)) {
    const file = workFile(t, rebuilt);
    await run(attachedDrive(file, saved));
    assert.ok(fs.readFileSync(file).equals(rebuilt), `${name} changed the rebuilt image`);
    const own = workFile(t, image([18, 0, 1], [17, 0, 3]));
    await run(attachedDrive(own, saved));
    assert.ok(fs.readFileSync(own).equals(saved), `${name} lost the drive's own write`);
  }
  fs.rmSync(path.join(os.tmpdir(), `drive-image-${process.pid}.vsf`), { force: true });
});

test("list_drives waits for the drive, has it write the track and reports the host file", async (t) => {
  const saved = image([18, 0, 2], [17, 0, 3]);
  const hostImage = async ({ backend }) => (await backend.drivesList()).find((entry) => entry.id === "drive8")?.hostImage;
  const open = (bytes = image([18, 0, 1], [17, 0, 3])) => {
    const file = workFile(t, bytes);
    return { file, ...attachedDrive(file, saved) };
  };

  const closing = open();
  closing.drive.portB = 0x08; // the light is on until the program closes its file
  closing.drive.onResume = () => { closing.drive.portB = 0; };
  assert.deepEqual(await hostImage(closing), { state: "current" });
  assert.ok(fs.readFileSync(closing.file).equals(saved));

  const stopped = open();
  stopped.backend.isCpuStopped = () => true; // the drive cannot go on, so there is no wait
  stopped.drive.portB = 0x08;
  assert.equal((await hostImage(stopped)).state, "open");
  stopped.drive.pcr = 0xce; // CB2 low: the head writes
  assert.equal((await hostImage(stopped)).state, "writing");

  assert.equal((await hostImage(open(image([18, 0, 7], [17, 0, 8])))).state, "changed_on_host");

  const unreadable = open();
  fs.rmSync(unreadable.file);
  assert.equal(await hostImage(unreadable), undefined);
});

// ------------------------------------------------------------------------------------------------------- real x64sc

const c1541 = (...args) => execFileSync("c1541", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const listing = (file) => c1541("-attach", file, "-list");

function buildImage(directory, file, programs, format = "d64") {
  const fresh = path.join(directory, `new-${programs[0][0]}.${format}`);
  c1541("-format", "game,01", format, fresh);
  for (const [name, bytes] of programs) {
    const source = path.join(directory, `${name}.prg`);
    fs.writeFileSync(source, bytes);
    c1541("-attach", fresh, "-write", source, name);
  }
  fs.writeFileSync(file, fs.readFileSync(fresh)); // in place, as cp and most build scripts do
}

const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

const hello = (text) => Buffer.from([1, 8, 10 + text.length, 8, 10, 0, 0x99, 0x22, ...Buffer.from(text), 0x22, 0, 0, 0]);

for (const format of ["d64", "g64", "d81"]) {
  test(`[A:TOOL-898e A:TOOL-898f] x64sc: a save is complete in the ${format} after list_drives, and a rebuilt image survives the next mount`, async (t) => {
    const vice = gateVice(t, { display: true, tools: ["c1541"] });
    if (!vice) return;
    if (format === "d81" && !fs.existsSync(path.join(vice.romDir, "DRIVES", "dos1581-318045-02.bin"))) return skipOrFail(t, "VICE has no ROM of the 1581");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-drive-image-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, `game.${format}`);
    const save = async (call, name) => {
      await call("c64_program", { op: "upload_run_basic", program: `10 OPEN 2,8,2,"${name},S,W"\n20 PRINT#2,"9999"\n30 CLOSE 2\n40 PRINT "DO";"NE"` });
      await call("c64_memory", { op: "wait_for_text", pattern: "DONE", timeoutMs: 60_000 });
    };
    const drive8 = async (call) => {
      const listed = await call("c64_disk", { op: "list_drives" });
      return listed.drives.find((drive) => drive.id === "drive8");
    };
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":87", vice }, async (call) => {
      buildImage(dir, file, [["v1", hello("VERSION ONE")]], format);
      const mounted = await call("c64_disk", { op: "mount", drive: "drive8", image: file });
      assert.match(JSON.stringify(mounted), /list the drives before you read, copy or rebuild/);
      await save(call, "HISCORE");
      assert.deepEqual((await drive8(call)).hostImage, { state: "current" });
      assert.match(listing(file), /\d+\s+"hiscore"\s+seq/, "the directory entry is closed");

      // The same high score again: its data track ends as it was, only the directory differs.
      for (let round = 0; round < 2; round += 1) {
        await call("c64_program", { op: "upload_run_basic", program: '10 OPEN 15,8,15,"S0:HISCORE":CLOSE 15\n20 OPEN 2,8,2,"HISCORE,S,W"\n30 PRINT#2,"9999"\n40 CLOSE 2\n50 PRINT "AG";"AIN"' });
        await call("c64_memory", { op: "wait_for_text", pattern: "AGAIN", timeoutMs: 60_000 });
        assert.deepEqual((await drive8(call)).hostImage, { state: "current" });
        assert.match(listing(file), /[1-9]\d*\s+"hiscore"\s+seq/, `round ${round}: the saved file stays closed`);
      }

      // A second save that nobody flushed, then a rebuild on the host.
      await save(call, "SECOND");
      buildImage(dir, file, [["level", Buffer.concat([Buffer.from([0, 0x20]), Buffer.alloc(1500, 0x5a)])], ["v2", hello("VERSION TWO")]], format);
      const rebuilt = fs.readFileSync(file);
      const again = await call("c64_disk", { op: "mount", drive: "drive8", image: file });
      assert.ok(fs.readFileSync(file).equals(rebuilt), `the mount changed the rebuilt image: ${listing(file)}`);
      assert.match(JSON.stringify(again), /replaced on the host while mounted/);

      // A save that the next mount of the same file must keep.
      await save(call, "THIRD");
      await call("c64_disk", { op: "mount", drive: "drive8", image: file });
      assert.match(listing(file), /\d+\s+"third"\s+seq/);
      assert.match(listing(file), /"v2"\s+prg/);

      // The host changes the image without mounting it again.
      buildImage(dir, file, [["v3", hello("VERSION 3")]], format);
      assert.equal((await drive8(call)).hostImage.state, "changed_on_host");
      const third = fs.readFileSync(file);
      await call("c64_system", { op: "reset" });
      await call("c64_system", { op: "poweroff" });
      assert.ok(fs.readFileSync(file).equals(third), "reset and poweroff leave the new image alone");
    }));
  });
}

test("x64sc: a LOAD works after a mount whose first program is machine code above BASIC", async (t) => {
  const vice = gateVice(t, { display: true, tools: ["c1541"] });
  if (!vice) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-drive-image-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "game.d64");
  buildImage(dir, file, [["code", Buffer.concat([Buffer.from([0, 0xc0]), Buffer.alloc(300, 0xea)])], ["second", hello("SECOND RUNS")]]);
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":87", vice }, async (call) => {
    const mounted = await call("c64_disk", { op: "mount", drive: "drive8", image: file });
    assert.equal(mounted.details.loadedFirstProgram, true);
    await call("c64_input", { op: "write_text", text: 'LOAD"SECOND",8{RETURN}RUN{RETURN}' });
    await call("c64_memory", { op: "wait_for_text", pattern: "SECOND RUNS", timeoutMs: 30_000 });
  }));
});

/** Saves $2000-$27FF, filled with a value, or loads it again; `done` counts the finished transfers and `status` is ST. */
const TRANSFERS = `*=$c000
start: jmp start
savetrial: lda #$41
 ldx #<trial
 ldy #>trial
 bne save
saveown: lda #$42
 ldx #<own
 ldy #>own
save: stx $fd
 sty $fe
 ldx #0
fill: sta $2000,x
 sta $2100,x
 sta $2200,x
 sta $2300,x
 sta $2400,x
 sta $2500,x
 sta $2600,x
 sta $2700,x
 inx
 bne fill
 jsr name
 lda #0
 sta $fb
 lda #$20
 sta $fc
 lda #$fb
 ldx #0
 ldy #$28
 jsr $ffd8
 jmp finish
loadown: lda #0
 sta $27ff
 ldx #<own
 ldy #>own
 stx $fd
 sty $fe
 jsr name
 lda #0
 ldx #0
 ldy #$20
 jsr $ffd5
 stx length
 sty length+1
finish: lda $90
 sta status
 inc done
 rts
name: lda #5
 ldx $fd
 ldy $fe
 jsr $ffbd
 lda #1
 ldx #8
 ldy #0
 jmp $ffba
trial: .text "TRIAL"
own: .text "MYOWN"
done: .byte 0
status: .byte 0
length: .word 0`;

for (const format of ["d64", "d81"]) {
  test(`[A:TOOL-962d A:TOOL-962e A:TOOL-962f] x64sc: a trial leaves no trace on a ${format}, and a transfer that it interrupts goes on`, async (t) => {
    const vice = gateVice(t, { display: true, tools: ["c1541"] });
    if (!vice) return;
    if (format === "d81" && !fs.existsSync(path.join(vice.romDir, "DRIVES", "dos1581-318045-02.bin"))) return skipOrFail(t, "VICE has no ROM of the 1581");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vice-drive-image-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, `game.${format}`);
    buildImage(dir, file, [["first", hello("FIRST")]], format);
    const port = await freePort();
    await withViceLock(() => realViceSession({ port, display: ":87", vice }, async (call) => {
      await call("c64_disk", { op: "mount", drive: "drive8", image: file });
      await call("c64_program", { op: "upload_run_asm", program: TRANSFERS });
      const mounted = fs.readFileSync(file);
      const tried = await call("c64_debug", { op: "try_run", address: "savetrial", frames: 1500 });
      assert.equal(tried.outcome, "returned", "a drive that starts its motor is not a program that waits");
      assert.match(tried.state, /^Restored: memory, registers, chips and drives, and the disk image .*, to which the trial had written\.$/);
      assert.ok(fs.readFileSync(file).equals(mounted));

      // Now the program saves for real. Its drive must know the disk as it is.
      const kept = await call("c64_debug", { op: "try_run", address: "saveown", frames: 1500, keep: true });
      assert.equal(kept.outcome, "returned");
      const listed = await call("c64_disk", { op: "list_drives" });
      assert.deepEqual(listed.drives.find(({ id }) => id === "drive8").hostImage, { state: "current" });
      assert.match(listing(file), /9 +"myown" +prg /);
      assert.ok(!listing(file).includes("trial"));
      const read = path.join(dir, "own.prg");
      c1541("-attach", file, "-read", "myown", read);
      assert.ok(fs.readFileSync(read).equals(Buffer.concat([Buffer.from([0, 0x20]), Buffer.alloc(0x800, 0x42)])));
      const free = /(\d+) blocks free/.exec(listing(file))[1];
      c1541("-attach", file, "-validate");
      assert.equal(/(\d+) blocks free/.exec(listing(file))[1], free, "the block map agrees with the files");

      // Trials in every phase of real loads: search of the directory, sector reads, transfer of the bytes.
      const byte = async (address) => Number.parseInt((await call("c64_memory", { op: "read", address, length: 1 })).hexData.replace(/^\$/, ""), 16);
      let trials = 0;
      for (const page of [0, 0x21, 0x25]) {
        await call("c64_program", { op: "upload_run_asm", program: TRANSFERS.replace("start: jmp start", "start: jsr loadown\nhalt: jmp halt") });
        const until = async (reached) => {
          const deadline = Date.now() + 150_000; // a hang, also on a computer that is under load
          while (await byte("done") === 0 && !await reached()) assert.ok(Date.now() < deadline, `the load with trials from page ${page} on hangs after ${trials} trials`);
        };
        await until(async () => await byte("$af") >= page);
        for (let count = 0; count < 15 && await byte("done") === 0; count += 1, trials += 1) await call("c64_debug", { op: "try_run", frames: 1 + trials % 9 });
        await until(() => false);
        assert.deepEqual([await byte("status"), await byte("length"), await byte("length+1"), await byte("$27ff")], [0x40, 0, 0x28, 0x42], `trials from page ${page} on`);
      }
      t.diagnostic(`${trials} trials during 3 loads`);
      assert.ok(trials >= 10);
    }));
  });
}
