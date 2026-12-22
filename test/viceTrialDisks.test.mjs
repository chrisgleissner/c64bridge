// The disks of a trial (src/vice/trialDisks.ts) and what VICE loses of a 1581 in a snapshot (src/vice/drive1581.ts), with a
// drive that is played here. Trials with x64sc are in viceDriveImage.test.mjs.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ViceBackend } from "../src/device.js";
import { repairHeadPosition, restoreSerialBus } from "../src/vice/drive1581.js";
import { repairSnapshotFile, snapshotModules } from "../src/vice/snapshotFile.js";
import { TrialDisks } from "../src/vice/trialDisks.js";

const module = (name, body) => {
  const header = Buffer.alloc(22);
  header.write(name, "latin1");
  header.writeUInt32LE(22 + body.length, 18);
  return Buffer.concat([header, body]);
};
const snapshot = (...modules) => Buffer.concat([Buffer.alloc(58), ...modules.map(([name, body]) => module(name, Buffer.from(body)))]);

function directory(t) {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), "vice-trial-disks-"));
  t.after(() => fs.rmSync(created, { recursive: true, force: true }));
  return created;
}

/** VICE with the disks `disk` (by drive number) in its memory; drive 8 has attached `file`. */
function vice(file, { disk = {}, pcr = 0xee, trueDrive = [8] } = {}) {
  const state = {
    disk: new Map(Object.entries(disk).map(([unit, bytes]) => [Number(unit), Buffer.from(bytes)])), pcr, readonly: 0, attached: 0,
    async dumpSnapshot(target) {
      const via = Buffer.alloc(28);
      via[17] = state.pcr;
      fs.writeFileSync(target, snapshot(...[8, 9].map((unit) => [`DRIVE${unit}`, [trueDrive.includes(unit) || unit === 9 && !trueDrive.includes(-9) ? 1 : 0]]), ["VIA2D0", via],
        ...[...state.disk].map(([unit, bytes]) => [`${unit === 9 ? "IMAGE" : "GCRIMAGE"}${unit - 8}`, bytes])));
    },
    async resourceGet(name) { assert.equal(name, "AttachDevice8d0Readonly"); return { value: state.readonly }; },
    async resourceSet(name, value) {
      assert.equal(name, "AttachDevice8d0Readonly");
      if (value === state.readonly) return;
      state.readonly = value;
      if (state.pending) fs.writeFileSync(file, state.pending); // detaching writes what the drive still holds
      state.pending = undefined;
      state.disk.set(8, fs.readFileSync(file));
      state.attached += 1;
    },
  };
  return state;
}

const CURRENT = { state: "current", discardedWrite: false };

test("[A:TOOL-962e] a mounted image that the trial has written to gets its old content back, in the file and in the drive", async (t) => {
  const file = path.join(directory(t), "game.d64");
  fs.writeFileSync(file, "old disk");
  const client = vice(file, { disk: { 8: "old disk" } });
  const disks = await TrialDisks.read(client, file, CURRENT);
  assert.deepEqual(await disks.undo(client, CURRENT), { kept: [] });
  assert.equal(client.attached, 0, "a trial that wrote nothing leaves the drive alone");

  client.disk.set(8, Buffer.from("new disk"));
  client.pending = Buffer.from("new disk!"); // the last track is still in the drive
  fs.writeFileSync(file, "nex disk");
  assert.deepEqual(await disks.undo(client, CURRENT), { undone: file, kept: [] });
  assert.equal(fs.readFileSync(file, "latin1"), "old disk");
  assert.deepEqual([client.disk.get(8).toString("latin1"), client.readonly], ["old disk", 0]);

  // A write-protected image stays write-protected.
  client.readonly = 1;
  client.disk.set(8, Buffer.from("other"));
  await disks.undo(client, CURRENT);
  assert.deepEqual([client.disk.get(8).toString("latin1"), client.readonly], ["old disk", 1]);
});

test("a disk that the trial wrote to and that cannot be put back is named", async (t) => {
  const file = path.join(directory(t), "game.d64");
  fs.writeFileSync(file, "old disk");
  const client = vice(file, { disk: { 8: "old disk", 9: "ninth" } });
  const other = await TrialDisks.read(client, file, CURRENT);
  client.disk.set(9, Buffer.from("NINTH"));
  assert.match((await other.undo(client, CURRENT)).kept.join(), /^The disk in drive 9 keeps what the trial wrote, .* reset drive 9 before the program writes to it\.$/);
  // An image that somebody else has attached.
  const foreign = await TrialDisks.read(client, undefined, undefined);
  client.disk.set(8, Buffer.from("new disk"));
  const { undone, kept } = await foreign.undo(client, undefined);
  assert.equal(undone, undefined);
  assert.match(kept.join(), /^The disk in drive 8 keeps/);
  // Without true drive emulation VICE writes the host files itself.
  const virtual = vice(file, { trueDrive: [] });
  const plain = await TrialDisks.read(virtual, undefined, undefined);
  assert.match((await plain.undo(virtual, undefined)).kept.join(), /^Drive 8 has no true drive emulation/);
  // VICE on another computer: its snapshot is not here.
  const remote = { dumpSnapshot: async () => undefined };
  assert.match((await (await TrialDisks.read(remote, undefined, undefined)).undo(remote, undefined)).kept.join(), /does not share its files/);
  await assert.rejects(TrialDisks.read({ dumpSnapshot: async () => { throw new Error("0x8f"); } }, undefined, undefined), /0x8f/);
});

test("an image that the host changes keeps the bytes of the host", async (t) => {
  const file = path.join(directory(t), "game.d64");
  const CHANGED = { state: "changed_on_host", discardedWrite: false };
  fs.writeFileSync(file, "old disk");
  const client = vice(file, { disk: { 8: "old disk" } });
  const during = await TrialDisks.read(client, file, CURRENT);
  fs.writeFileSync(file, "rebuilt!");
  assert.match((await during.undo(client, CHANGED)).kept.join(), /The host changed .*game\.d64 during the trial: mount it again/);
  assert.equal(fs.readFileSync(file, "latin1"), "rebuilt!");

  // Rebuilt before the trial: only the writes of the trial are taken back.
  const before = await TrialDisks.read(client, file, CHANGED);
  client.disk.set(8, Buffer.from("new disk"));
  fs.writeFileSync(file, "rebXilt!");
  assert.match((await before.undo(client, CHANGED)).kept.join(), /had changed .* before the trial/);
  assert.deepEqual([fs.readFileSync(file, "latin1"), client.attached], ["rebuilt!", 0]);
});

test("when VICE has gone during the trial, the host file is put back", async (t) => {
  const file = path.join(directory(t), "game.d64");
  fs.writeFileSync(file, "old disk");
  const disks = await TrialDisks.read(vice(file, { disk: { 8: "old disk" } }), file, CURRENT);
  fs.writeFileSync(file, "new disk");
  await disks.undoWithoutVice();
  assert.equal(fs.readFileSync(file, "latin1"), "old disk");
  fs.writeFileSync(file, "an image of another size");
  await disks.undoWithoutVice();
  assert.equal(fs.readFileSync(file, "latin1"), "an image of another size", "that was not the drive");
});

test("[A:TOOL-962e] a trial waits until the drive has written its sector, and refuses when the CPU is stopped", async () => {
  const backend = new ViceBackend({ host: "127.0.0.1", port: 6502 });
  const client = vice(undefined, { pcr: 0xce });
  let runs = 0;
  const run = async () => { runs += 1; if (runs === 3) client.pcr = 0xee; return { stopped: false, checkpointIds: [], jammed: false }; };
  assert.deepEqual((await backend.readTrialDisks(client, run)).writing, []);
  assert.equal(runs, 3);
  client.pcr = 0xce;
  await assert.rejects(backend.readTrialDisks(client, undefined), /^Error: drive 8 is writing a sector to its disk at this moment; let the program run on until its file is saved/);
  await assert.rejects(backend.readTrialDisks(client, async () => ({ stopped: true })), /try again when the program has saved its file/);
});

/** A side as the 1581 formats it (fdd.c), with the position of each address mark; and the controller at `step` with `count` bytes to go. */
function floppy({ step, count, sector = 4, type = 2, head }) {
  const size = 12500;
  const track = [], marks = [];
  const put = (bytes, mark = false) => { for (const byte of bytes) { track.push(byte); marks.push(mark); } };
  put(new Array(32).fill(0x4e));
  const id = [], data = [];
  for (let number = 1; number <= 10; number += 1) {
    put(new Array(12).fill(0)); put([0xa1, 0xa1, 0xa1], true); put([0xfe]); id[number] = track.length; put([39, 0, number, 2, 1, 1]);
    put(new Array(22).fill(0x4e)); put(new Array(12).fill(0)); put([0xa1, 0xa1, 0xa1], true); put([0xfb]); data[number] = track.length;
    put(new Array(514).fill(number)); put(new Array(35).fill(0x4e));
  }
  while (track.length < size) put([0x4e]);
  const sync = Buffer.alloc((size + 7) >> 3);
  marks.forEach((mark, at) => { if (mark) sync[at >> 3] |= 0x80 >> (at & 7); });
  const position = head({ id: id[sector], data: data[sector] });
  const fields = Buffer.alloc(29);
  fields.writeUInt32LE(position & 0xff, 23); // VICE writes one byte of it
  const controller = Buffer.alloc(36);
  controller[2] = sector;
  controller.writeInt32LE(type, 8); controller.writeInt32LE(step, 12); controller.writeInt32LE(count, 16);
  return { position, file: snapshot(["WD17700", controller], ["FDD0", Buffer.concat([fields, Buffer.from(track), sync])]) };
}
const headOf = (file) => snapshotModules(file).find(({ name }) => name === "FDD0").data.readUInt32LE(23);

test("[A:TOOL-962f] a 1581 that reads or writes a sector gets the position of its head back, of which VICE saves one byte", () => {
  const cases = [
    { step: 7, count: 4, head: ({ id }) => id + 2 },
    { step: 8, count: 30, head: ({ id }) => id + 6 + 13 },
    { step: 9, count: 514, head: ({ data }) => data },
    { step: 9, count: 100, head: ({ data }) => data + 414 },
    { step: 10, count: 12, head: ({ id }) => id + 6 + 12 },
    { step: 11, count: 300, head: ({ data }) => data + 215 },
  ];
  for (const { step, count, head } of cases) {
    const { file, position } = floppy({ step, count, head });
    assert.ok(position > 0xff);
    assert.equal(repairHeadPosition(file), true, `step ${step}`);
    assert.equal(headOf(file), position, `step ${step}`);
    assert.equal(repairHeadPosition(file), false, "once is enough");
  }
  // Between sectors the angle does not matter, and an unknown state is left alone.
  for (const state of [{ step: 6, count: 0 }, { step: 9, count: 100, type: 0 }, { step: 9, count: 99, head: () => 0x1234 }]) {
    const { file } = floppy({ head: ({ data }) => data + 414, ...state });
    assert.equal(repairHeadPosition(file), false);
  }
  assert.equal(repairHeadPosition(snapshot(["FDD0", Buffer.alloc(29)], ["WD17700", Buffer.alloc(36)])), false, "no disk");
  assert.equal(repairHeadPosition(snapshot(["FDD0", Buffer.alloc(14_092)])), false);
});

test("[A:TOOL-962f] the saved file has the whole head position, and after the load the drive puts its levels on the serial bus again", async (t) => {
  const file = path.join(directory(t), "machine.vsf");
  const { file: bytes, position } = floppy({ step: 9, count: 100, head: ({ data }) => data + 414 });
  fs.writeFileSync(file, bytes);
  await repairSnapshotFile(file);
  assert.equal(headOf(fs.readFileSync(file)), position);

  // Data output (bit 1) is on, clock output (bit 3) off; bits 0, 2 and 7 are inputs.
  fs.writeFileSync(file, snapshot(["CIA1581D1", [0xff, 0x52, 0x7f, 0x3a, 0]], ["CIA1", [1, 2, 3, 4]]));
  const writes = [];
  await restoreSerialBus({ memSet: async (address, value, bank, memspace) => { writes.push([address, value[0], bank, memspace]); } }, file);
  assert.deepEqual(writes, [[0x4003, 0xff, 0, 2], [0x4001, ~(0x52 | 0xc5) & 0xff, 0, 2], [0x4001, 0x52, 0, 2], [0x4003, 0x3a, 0, 2]]);
  await restoreSerialBus({ memSet: async () => assert.fail("no snapshot, no write") }, `${file}.missing`);
});
