// c64_disk build_image and read_image: a D64 from host files and the files of an image, without an external tool. The
// layout is checked by our own reader, by c1541 where it is installed, and by a program on x64sc.
import test from "#test/runner";
import assert from "#test/assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { buildD64, directoryLines, nameToText, readDirectory, readDiskFile } from "../src/disk/cbmDisk.js";
import { ViceBackend } from "../src/device.js";
import { diskModuleGroup } from "../src/tools/registry/disk.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";
import { g64Of, SECTORS, START } from "./helpers/gcrDisk.mjs";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const pattern = (length, seed) => Buffer.from(Array.from({ length }, (_, i) => (i * 7 + seed) & 0xff));
const file = (name, length, type = "PRG") => ({ name, type, bytes: pattern(length, length) });
const offset = (track, sector) => START[track] + sector * 256;

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disk-image-files-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a blank D64 has the layout that the 1541 writes", () => {
  const image = buildD64({ title: "my disk", files: [] });
  assert.equal(image.length, 174848);
  const bam = image.subarray(offset(18, 0), offset(18, 1));
  assert.equal(bam.toString("hex", 0, 8), "1201410015ffff1f"); // link to 18/1, DOS "A", track 1: 21 free sectors
  assert.equal(bam.toString("hex", 72, 76), "11fcff07", "sectors 0 and 1 of track 18 are used");
  assert.equal(bam.toString("latin1", 0x90, 0xab), "MY DISK\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0" + "01\xa02A\xa0\xa0\xa0\xa0");
  assert.equal(image.toString("hex", offset(18, 1), offset(18, 1) + 4), "00ff0000");
  assert.deepEqual(readDirectory(image, "x.d64"), { title: "MY DISK", id: "01", files: [], blocksFree: 664 });
});

test("files of every length come back byte for byte, and each sector belongs to one file", () => {
  const files = [file("first", 1), file("full block", 254), file("one more", 255, "SEQ"), file("LONG.FILE-1", 60_000), file("user/x", 1000, "USR"), file("last", 100_000)];
  const image = buildD64({ title: "GAME", id: "ab", files });
  const listed = readDirectory(image, "x.d64");
  assert.deepEqual(directoryLines(listed), ['1 "FIRST" PRG', '1 "FULL BLOCK" PRG', '2 "ONE MORE" SEQ', '237 "LONG.FILE-1" PRG', '4 "USER/X" USR', '394 "LAST" PRG']);
  assert.equal(listed.blocksFree, 664 - 639);
  for (const { name, bytes } of files) {
    const read = readDiskFile(image, "x.d64", name.toLowerCase());
    assert.ok(read.bytes.equals(bytes) && read.complete, name);
  }
  // The map marks exactly the sectors of the chains as used.
  const used = new Set();
  for (const { start: [first, second] } of listed.files) {
    for (let [track, sector] = [first, second]; track !== 0; [track, sector] = [image[offset(track, sector)], image[offset(track, sector) + 1]]) {
      assert.ok(!used.has(`${track}/${sector}`), `${track}/${sector} twice`);
      used.add(`${track}/${sector}`);
    }
  }
  for (let track = 1; track <= 35; track += 1) {
    if (track === 18) continue;
    const entry = image.subarray(offset(18, 0) + track * 4, offset(18, 0) + track * 4 + 4);
    let free = 0;
    for (let sector = 0; sector < SECTORS(track); sector += 1) {
      const isFree = (entry[1 + (sector >> 3)] & (1 << (sector & 7))) !== 0;
      if (isFree) free += 1;
      assert.equal(isFree, !used.has(`${track}/${sector}`), `${track}/${sector}`);
    }
    assert.equal(entry[0], free);
  }
});

test("a D64 can be filled to the last block and the last directory entry, and nothing beyond that is written", () => {
  const full = buildD64({ title: "FULL", files: [file("ALL", 664 * 254)] });
  assert.equal(readDirectory(full, "x.d64").blocksFree, 0);
  assert.ok(readDiskFile(full, "x.d64", "ALL").bytes.equals(pattern(664 * 254, 664 * 254)));
  const many = Array.from({ length: 144 }, (_, i) => file(`F${i}`, 10));
  const listed = readDirectory(buildD64({ title: "MANY", files: many }), "x.d64");
  assert.deepEqual([listed.files.length, listed.files[143].name], [144, "F143"]);

  const refused = (files, message, title = "D") => assert.throws(() => buildD64({ title, files }), message);
  refused([...many, file("ONE", 1)], /at most 144 files, not 145/);
  refused([file("A", 664 * 254), file("B", 1)], /need 665 blocks, and a D64 has 664/);
  refused([file("same", 1), file("SAME", 1)], /Two files have the name "SAME"/);
  refused([file("empty", 0)], /is empty/);
  refused([file("seventeen letters", 1)], /1 to 16 characters/);
  for (const name of ["A*", "A?", "A:B", "A,S", "A=B", '"A"', "$", "@A", "ÄB", "A_B"]) refused([file(name, 1)], /character that a C64 disk command cannot use/);
  refused([], /Disk title/, 'A"B');
});

test("names are shown as on the C64, and a damaged or unclosed file is reported", () => {
  assert.equal(nameToText(Buffer.from([0x41, 0xc2, 0x20, 0x5b, 0x5f, 0x03, 0xa0, 0x41])), "Ab [{$5F}{$03}");
  const image = buildD64({ title: "D", files: [file("SAVE", 700), file("SAVe2", 5)] });
  const entry = offset(18, 1);
  image[entry + 2] = 0x01; // SEQ, never closed
  image[entry + 34] = 0x82;
  image[entry + 32 + 5 + 3] = 0xc5; // SAVe2 with a shifted letter
  assert.deepEqual(directoryLines(readDirectory(image, "x.d64")), ['3 "SAVE" *SEQ', '1 "SAVe2" PRG']);
  image[entry + 34] = 0xc3; // locked USR
  assert.deepEqual([directoryLines(readDirectory(image, "x.d64"))[1], readDirectory(image, "x.d64").files[1].locked], ['1 "SAVe2" USR<', true]);
  image[entry + 34] = 0x82;
  assert.equal(readDiskFile(image, "x.d64", "save2").entry.name, "SAVe2");
  assert.throws(() => readDiskFile(image, "x.d64", "OTHER"), /The disk has no file "OTHER"\. It has: "SAVE", "SAVe2"/);
  const first = offset(image[entry + 3], image[entry + 4]);
  image.set([image[entry + 3], image[entry + 4]], first); // a chain that returns to its first sector
  assert.equal(readDiskFile(image, "x.d64", "SAVE").complete, false);
  image[entry + 2] = 0x85;
  assert.throws(() => readDiskFile(image, "x.d64", "SAVE"), /is a partition/);
  assert.throws(() => readDirectory(Buffer.alloc(1000), "x.d64"), /no readable directory track/);
});

test("a G64 is read like the D64 with the same sectors", () => {
  const files = [file("ONE", 5000), file("TWO", 300, "SEQ")];
  const d64 = buildD64({ title: "RAW", files });
  const g64 = g64Of(d64);
  assert.deepEqual(readDirectory(g64, "x.g64"), readDirectory(d64, "x.d64"));
  for (const { name, bytes } of files) assert.ok(readDiskFile(g64, "x.g64", name).bytes.equals(bytes), name);
});

const disk = (client, id, args) => diskModuleGroup.invoke("c64_disk", args, context(client, id));
const data = (result) => { assert.ok(!result.isError, JSON.stringify(result.content)); return result.structuredContent.data; };
const failure = async (run) => { try { const result = await run(); assert.ok(result.isError); return result.content[0].text; } catch (error) { return error.message; } };

test("[A:TOOL-973] build_image writes a D64 from host files, read_image lists it and returns its files", async (t) => {
  const dir = directory(t);
  const at = (name) => path.join(dir, name);
  fs.writeFileSync(at("game.prg"), pattern(3000, 1));
  fs.writeFileSync(at("levels.bin"), pattern(1500, 2));
  await withMocks("c64u", async (client) => {
    const run = (args) => disk(client, "c64u", args);
    const built = data(await run({ op: "build_image", path: at("game.d64"), diskname: "my game", files: [{ path: at("game.prg") }, { path: at("levels.bin") }, { path: at("levels.bin"), name: "MAP", type: "prg" }] }));
    assert.deepEqual(built, { path: at("game.d64"), directory: ['12 "GAME" PRG', '6 "LEVELS" SEQ', '6 "MAP" PRG'], blocksFree: 640, note: 'Mount it with location: "host".' });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["game.d64", "game.prg", "levels.bin"], "no temporary file is left");

    assert.match(await failure(() => run({ op: "build_image", path: at("game.d64") })), /exists; pass overwrite: true/);
    assert.equal(data(await run({ op: "read_image", path: at("game.d64") })).title, "MY GAME");
    const shown = data(await run({ op: "read_image", path: at("game.d64"), name: "levels" }));
    assert.deepEqual([shown.length, shown.type, shown.hexData.length, shown.note], [1500, "seq", 2049, "The first 1024 bytes; pass outputPath for the whole file."]);
    const saved = data(await run({ op: "read_image", path: at("game.d64"), name: "GAME", outputPath: at("out.prg") }));
    assert.deepEqual([saved.outputPath, saved.hexData], [at("out.prg"), undefined]);
    assert.ok(fs.readFileSync(at("out.prg")).equals(pattern(3000, 1)));
    assert.match(await failure(() => run({ op: "read_image", path: at("game.d64"), name: "MAP", outputPath: at("out.prg") })), /pass overwrite: true/);
    data(await run({ op: "read_image", path: at("game.d64"), name: "MAP", outputPath: at("out.prg"), overwrite: true }));
    assert.ok(fs.readFileSync(at("out.prg")).equals(pattern(1500, 2)));

    const blank = data(await run({ op: "build_image", path: at("game.d64"), overwrite: true }));
    assert.deepEqual([blank.directory, blank.blocksFree], [[], 664]);

    fs.writeFileSync(at("text.d64"), "no disk");
    for (const [args, message] of [
      [{ op: "build_image", path: at("game.d81") }, /build_image writes D64, CRT and PRG files/],
      [{ op: "build_image", path: at("none/x.d64") }, /Directory does not exist/],
      [{ op: "build_image", path: "/etc/x.d64" }, /outside the allowed directories/],
      [{ op: "build_image", path: at("y.d64"), files: [{ path: at("levels.bin"), name: "A:B" }] }, /character that a C64 disk command cannot use/],
      [{ op: "read_image", path: at("game.d64"), outputPath: at("z") }, /outputPath needs the name/],
      [{ op: "read_image", path: at("game.d64"), name: "NO" }, /The disk has no file "NO"/],
      [{ op: "read_image", path: at("game.prg") }, /read_image reads D64/],
      [{ op: "read_image", path: at("text.d64") }, /Not a disk image/],
      [{ op: "read_image" }, /no image of this host is mounted/],
    ]) assert.match(await failure(() => run(args)), message);
    const pointer = async (args) => { try { return (await run(args)).metadata.error.path; } catch (error) { return error.path; } };
    assert.equal(await pointer({ op: "build_image", path: at("y.d64"), diskname: "GAME \"1\"" }), "$.diskname");
    assert.equal(await pointer({ op: "build_image", path: at("y.d64"), files: [{ path: at("levels.bin"), name: "A:B" }] }), "$.files");
    assert.equal(fs.existsSync(at("y.d64")), false);
  });
});

test("[A:TOOL-973] read_image without path reads the image mounted in VICE after the drive has written it", async (t) => {
  const image = path.join(directory(t), "save.d64");
  fs.writeFileSync(image, buildD64({ title: "SAVE", files: [file("OLD", 5)] }));
  await withMocks("vice", async (client) => {
    assert.match(await failure(() => disk(client, "vice", { op: "read_image" })), /no image of this host is mounted/);
    const backend = await client.facadePromise;
    backend.attachedImages.set(8, image);
    let settled = 0;
    let state = { state: "current" };
    backend.settleAttachedImage = async () => ({ state: "current", discardedWrite: false });
    backend.hostImageState = async () => {
      settled += 1;
      if (state.state === "current") fs.writeFileSync(image, buildD64({ title: "SAVE", files: [file("OLD", 5), file("NEW", 9)] }));
      return state;
    };
    const listed = data(await disk(client, "vice", { op: "read_image" }));
    assert.deepEqual([settled, listed.directory, listed.hostImage], [1, ['1 "OLD" PRG', '1 "NEW" PRG'], undefined]);
    assert.equal(data(await disk(client, "vice", { op: "read_image", path: image, name: "NEW" })).length, 9);
    assert.equal(settled, 2);
    state = { state: "changed_on_host", note: "Mount it again." };
    assert.deepEqual(data(await disk(client, "vice", { op: "read_image" })).hostImage, state);
    assert.match(data(await disk(client, "vice", { op: "build_image", path: image, overwrite: true })).note, /Drive 8 still works on the image that this file replaced/);
  });
});

test("[A:TOOL-974] list_drives on VICE shows the directory of the mounted image", async (t) => {
  const image = path.join(directory(t), "many.d64");
  const list = async (bytes, state) => {
    fs.writeFileSync(image, bytes);
    const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
    backend.manageProcess = false;
    backend.withClient = async (fn) => fn({ async resourceGet() { return { type: "int", value: 1541 }; } });
    backend.attachedImages.set(8, image);
    backend.hostImageState = async () => ({ state });
    const { directory: lines, blocksFree, moreFiles } = (await backend.drivesList())[0];
    return { lines, blocksFree, moreFiles };
  };
  const two = buildD64({ title: "D", files: [file("A", 300), file("B", 3, "SEQ")] });
  assert.deepEqual(await list(two, "current"), { lines: ['2 "A" PRG', '1 "B" SEQ'], blocksFree: 661, moreFiles: undefined });
  assert.deepEqual(await list(two, "changed_on_host"), { lines: undefined, blocksFree: undefined, moreFiles: undefined });
  const many = await list(buildD64({ title: "D", files: Array.from({ length: 50 }, (_, i) => file(`F${i}`, 1)) }), "open");
  assert.deepEqual([many.lines.length, many.moreFiles], [40, 10]);
  assert.deepEqual(await list(Buffer.alloc(100), "current"), { lines: undefined, blocksFree: undefined, moreFiles: undefined });
});

// ------------------------------------------------------------------------------------------------- c1541 and x64sc

const c1541 = (...args) => execFileSync("c1541", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

test("c1541 reads the D64 of build_image, and read_image reads the images of c1541", (t) => {
  const vice = gateVice(t, { tools: ["c1541"] });
  if (!vice) return;
  const dir = directory(t);
  const built = path.join(dir, "built.d64");
  const files = [file("GAME", 40_000), file("LEVELS", 1500, "SEQ"), file("SMALL", 1)];
  fs.writeFileSync(built, buildD64({ title: "BUILT", files }));
  const listing = c1541("-attach", built, "-list");
  assert.match(listing, /158 +"game" +prg[\s\S]*6 +"levels" +seq[\s\S]*1 +"small" +prg[\s\S]*499 blocks free/);
  const before = fs.readFileSync(built);
  c1541("-attach", built, "-validate");
  assert.ok(fs.readFileSync(built).equals(before), "a validate finds nothing to change");
  for (const { name, type, bytes } of files) {
    const out = path.join(dir, "out");
    c1541("-attach", built, "-read", `${name.toLowerCase()}${type === "SEQ" ? ",s" : ""}`, out);
    assert.ok(fs.readFileSync(out).equals(bytes), name);
  }
  const source = path.join(dir, "source.prg");
  fs.writeFileSync(source, pattern(50_000, 3));
  for (const [format, free] of [["d64", 664], ["d71", 1328], ["d81", 3160], ["g64", 664], ["g71", 1328]]) {
    const image = path.join(dir, `made.${format}`);
    c1541("-format", "made,xy", format, image, "-write", source, "one", "-write", source, "two", ...(format === "d71" || format === "g71" ? ["-write", source, "three", "-write", source, "four"] : []));
    const bytes = fs.readFileSync(image);
    const listed = readDirectory(bytes, image);
    assert.deepEqual([listed.title, listed.id], ["MADE", "XY"], format);
    assert.equal(listed.blocksFree, free - 197 * listed.files.length, format);
    for (const { name } of listed.files) assert.ok(readDiskFile(bytes, image, name).bytes.equals(pattern(50_000, 3)), `${format} ${name}`);
  }
});

test("[A:TOOL-973 A:TOOL-974] x64sc: a program loads the files of a built disk, and read_image returns what it saved", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const dir = directory(t);
  const at = (name) => path.join(dir, name);
  fs.writeFileSync(at("scores.txt"), Buffer.from("4711\r"));
  fs.writeFileSync(at("aa.prg"), Buffer.from([1, 8, 11, 8, 10, 0, 0x99, 0x22, 0x41, 0x22, 0, 0, 0]));
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":90", vice }, async (call) => {
    await call("c64_disk", { op: "build_image", path: at("game.d64"), files: [{ path: at("aa.prg") }, { path: at("scores.txt") }] });
    const mounted = await call("c64_disk", { op: "mount", drive: "8", image: at("game.d64"), waitForLoad: false });
    assert.match(JSON.stringify(mounted), /still loading the first program|LOADs the first program/);
    await call("c64_program", { op: "upload_run_basic", program: ['10 OPEN 2,8,2,"SCORES,S,R":INPUT#2,A:CLOSE 2', '20 OPEN 2,8,2,"BEST,S,W":PRINT#2,A+1:CLOSE 2', '30 PRINT "STORED";A'].join("\n") });
    await call("c64_memory", { op: "wait_for_text", pattern: "STORED 4711", timeoutMs: 60_000 });
    const best = await call("c64_disk", { op: "read_image", name: "BEST" });
    assert.equal(Buffer.from(best.hexData.slice(1), "hex").toString("latin1"), " 4712 \r");
    const drive = (await call("c64_disk", { op: "list_drives" })).drives[0];
    assert.deepEqual(drive.directory, ['1 "AA" PRG', '1 "SCORES" SEQ', '1 "BEST" SEQ']);
    assert.equal(drive.blocksFree, 661);
  }));
});

test("create_image on VICE points to build_image", async () => {
  const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
  await assert.rejects(() => toolRegistry.invoke("c64_disk", { op: "create_image", format: "d64", path: "/USB0/new.d64" }, ctx), (error) => error.code === "unsupported_platform" && / On VICE, use build_image: /.test(error.message));
  await assert.rejects(() => toolRegistry.invoke("c64_disk", { op: "file_info", path: "/USB0/new.d64" }, ctx), (error) => error.code === "unsupported_platform" && !/build_image/.test(error.message));
});
