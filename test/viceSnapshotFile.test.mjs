import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { clearJam, repairSnapshot, repairSnapshotFile, snapshotModules } from "../src/vice/snapshotFile.js";
import { parseChipState } from "../src/debugger/chips.js";

/** A VICE snapshot file: 58 bytes of header, then modules with name, version and size. */
function snapshot(...modules) {
  return Buffer.concat([Buffer.alloc(58, 1), ...modules.map(([name, data, major = 1]) => {
    const header = Buffer.alloc(22);
    header.write(name, 0, "latin1");
    header[16] = major;
    header.writeUInt32LE(22 + data.length, 18);
    return Buffer.concat([header, data]);
  })]);
}

/** MAINCPU data (mainc64cpu.c, maincpu_snapshot_write_module) with the JAM flag at offset 27. */
const cpu = (jammed) => {
  const data = Buffer.alloc(60, 7);
  data.writeUInt32LE(jammed ? 1 : 0, 27);
  return data;
};

test("the modules of a snapshot are listed up to the first incomplete one", () => {
  const file = snapshot(["MAINCPU", cpu(false)], ["C64MEM", Buffer.from([1, 2, 3]), 2]);
  assert.deepEqual(snapshotModules(file).map(({ name, major, offset, data }) => [name, major, offset, data.length]), [["MAINCPU", 1, 58, 60], ["C64MEM", 2, 140, 3]]);
  assert.deepEqual(snapshotModules(file.subarray(0, file.length - 1)).map(({ name }) => name), ["MAINCPU"]);
  assert.deepEqual(snapshotModules(Buffer.alloc(10)), []);
});

test("a 1581 that never had a disk gets the track buffer that VICE needs to load the snapshot", () => {
  const file = snapshot(["FDD0", Buffer.alloc(29, 5)], ["DRIVE", Buffer.from([9])], ["FDD1", Buffer.alloc(29, 6)]);
  const modules = snapshotModules(repairSnapshot(file));
  // fdd.c reads 29 bytes of fields, 25 bytes per kbit/s at 500 kbit/s, and one sync bit per byte.
  assert.deepEqual(modules.map(({ name, data }) => [name, data.length]), [["FDD0", 14_092], ["DRIVE", 1], ["FDD1", 14_092]]);
  assert.deepEqual([modules[0].data[28], modules[0].data[29], modules[1].data[0], modules[2].data[28]], [5, 0, 9, 6]);
  const complete = snapshot(["FDD0", Buffer.alloc(14_092)]);
  assert.equal(repairSnapshot(complete), complete, "a complete module stays as it is");
});

test("the JAM flag is cleared, because VICE does not stay at the JAM after it has loaded the flag", () => {
  const file = snapshot(["C64MEM", Buffer.from([1])], ["MAINCPU", cpu(true)]);
  assert.equal(clearJam(file), true);
  assert.deepEqual(file, snapshot(["C64MEM", Buffer.from([1])], ["MAINCPU", cpu(false)]));
  assert.equal(clearJam(file), false);
  assert.equal(clearJam(snapshot(["MAINCPU", Buffer.alloc(4)])), false);
});

test("a snapshot file is repaired in place; one that cannot be read here is left to VICE", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-snapshot-"));
  try {
    const file = path.join(directory, "machine.vsf");
    fs.writeFileSync(file, snapshot(["MAINCPU", cpu(true)], ["FDD0", Buffer.alloc(29)]));
    await repairSnapshotFile(file);
    const [main, drive] = snapshotModules(fs.readFileSync(file));
    assert.equal(main.data.readUInt32LE(27), 0);
    assert.equal(drive.data.length, 14_092);
    await repairSnapshotFile(path.join(directory, "missing.vsf"));
    assert.deepEqual(fs.readdirSync(directory), ["machine.vsf"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the JAM flag and the interrupt state are read from the module names of VICE 3.11 x64sc", () => {
  const file = snapshot(["MAINC64CPU", cpu(true)]);
  assert.equal(clearJam(file), true);
  const vicData = Buffer.alloc(83);
  vicData[1 + 0x1a] = 1; // $D01A: raster interrupt enabled
  vicData.writeUInt32LE(100, 79);
  const cia = Buffer.alloc(63);
  cia[13] = 1; // timer A enabled
  for (const vic of ["VIC-II", "VIC-IISC"]) {
    const state = parseChipState(Buffer.concat([Buffer.from("VICE Snapshot File"), snapshot([vic, vicData], ["CIA1", cia, 2], ["CIA2", cia, 2]).subarray(18)]));
    assert.deepEqual([state?.vicMask, state?.rasterLine, state?.cia1.mask], [1, 100, 1], vic);
  }
});
