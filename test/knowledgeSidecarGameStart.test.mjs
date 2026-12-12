import test from "#test/runner";
import assert from "#test/assert";
import { minimalCrt, minimalD64, uploadFolderOf, uploadNames } from "../scripts/hil/knowledge/cases/sidecar-config.mjs";
import { changedReads, screenCodes } from "../scripts/hil/knowledge/cases/game-start.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("minimalCrt is a CRT file with one 8 KB CHIP packet and the CBM80 signature", { skip: skipOnBun }, () => {
  const crt = minimalCrt();
  assert.equal(crt.subarray(0, 16).toString("latin1"), "C64 CARTRIDGE   ");
  assert.equal(crt.readUInt32BE(16), 0x40);
  assert.equal(crt.subarray(0x40, 0x44).toString("latin1"), "CHIP");
  assert.equal(crt.readUInt32BE(0x44), 0x2010);
  assert.equal(crt.length, 0x40 + 0x2010);
  assert.equal(crt.subarray(0x50 + 4, 0x50 + 9).toString("hex"), "c3c2cd3830");
});

test("minimalD64 has the size of a 35-track 1541 image and a BAM header at track 18", { skip: skipOnBun }, () => {
  const d64 = minimalD64();
  assert.equal(d64.length, 174848);
  assert.deepEqual([...d64.subarray(91392, 91395)], [18, 1, 0x41]);
});

test("screenCodes maps lower case letters to 1-26 and keeps spaces and plus", { skip: skipOnBun }, () => {
  assert.deepEqual(screenCodes("c64 +a"), [3, 54, 52, 32, 43, 1]);
});

test("changedReads counts reads that differ from the previous one", { skip: skipOnBun }, () => {
  const b = (...x) => Buffer.from(x);
  assert.equal(changedReads([b(1), b(2), b(2), b(3)]), 2);
  assert.equal(changedReads([b(1)]), 0);
});

test("uploadNames keeps generated temp names and ignores sidecars and other files", { skip: skipOnBun }, () => {
  assert.deepEqual(uploadNames(["temp00a3", "temp00a3.cfg", "temp0001_2", "upload.cfg", "_kc-scratch", "temp12"]), ["temp00a3", "temp0001_2"]);
});

test("uploadFolderOf names /Temp/cache/upload only when /Temp/cache lists it, so a freshly started firmware needs a first upload", { skip: skipOnBun }, () => {
  assert.equal(uploadFolderOf(["upload", "other"]), "/Temp/cache/upload");
  assert.equal(uploadFolderOf(["upload\r"]), "/Temp/cache/upload");
  assert.equal(uploadFolderOf(["", "other"]), null);
  assert.equal(uploadFolderOf([]), null);
});
