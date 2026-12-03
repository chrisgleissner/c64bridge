// src/vice/mockServer.ts (the VICE binary monitor mock) against observations of x64sc 3.10
// (test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.10.json) and the extract of monitor_binary.c.
// Out-of-scope differences (no CPU, no character ROM) are listed in the last test and asserted, so the list stays true.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startViceMockServer } from "../../src/vice/mockServer.js";
import { Monitor, delay, u16, u32, text, frameTypes, memGet } from "./viceMonitorClient.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const recorded = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.10.json"), "utf8"));

async function withMock(fn) {
  const server = await startViceMockServer();
  const monitor = await Monitor.connect(server.port);
  try { await fn(monitor, server); } finally { monitor.close(); await server.stop(); }
}

// Register Available: [{ name, id, bits }] in list order.
const parseAvail = (body) => { const out = []; let at = 2; for (let i = 0; i < body.readUInt16LE(0); i += 1) { out.push({ id: body[at + 1], bits: body[at + 2], name: body.subarray(at + 4, at + 4 + body[at + 3]).toString() }); at += body[at] + 1; } return out; };
// Register Info: [{ id, size, value }] in list order.
const parseInfo = (body) => { const out = []; let at = 2; for (let i = 0; i < body.readUInt16LE(0); i += 1) { out.push({ id: body[at + 1], size: body[at], value: body.readUInt16LE(at + 2) }); at += body[at] + 1; } return out; };
const withId = (name) => recorded.registers[name];

test("mock answers like x64sc 3.10: unknown command, ping, info, error form, API versions, validation", async () => {
  await withMock(async (m) => {
    const unknown = await m.call(0x77);
    assert.deepEqual([unknown.type, unknown.err, unknown.body.length], [recorded.unknownCommand.responseType, recorded.unknownCommand.error, recorded.unknownCommand.bodyLength]);
    const ping = await m.call(0x81);
    assert.deepEqual([ping.type, ping.err, ping.body.length], [recorded.ping.responseType, recorded.ping.error, recorded.ping.bodyLength]);
    assert.deepEqual([...(await m.call(0x85)).body], recorded.info);
    const bad = await m.call(0x01, [0, 5, 0, 3, 0, 0, 0, 0]);
    assert.deepEqual([bad.type, bad.err], [0, recorded.memGetStartAfterEndError], "an error response has type 0x00");
    assert.equal((await m.call(0x01, memGet(0, 3, { memspace: 5 }))).err, recorded.memspace5Error);
    assert.equal((await m.call(0x11, u32(99))).err, recorded.checkpointMissingError);
    assert.equal((await m.call(0x72, [1, 0x41], { api: 1 })).err, recorded.keyboardFeedApi1Error);
    assert.equal((await m.call(0x84, [0, 0], { api: 1 })).err, recorded.displayApi1Error);
    assert.equal((await m.call(0x81, [], { api: 1 })).err, 0, "API version 1 is accepted");
    const mark = m.mark();
    m.send(0x81, [], { api: 3, id: 0x55 });
    await delay(300);
    assert.equal(m.frames.length, mark, "a command with API version 3 gets no answer");
    const created = await m.call(0x12, [...u16(0x1000), ...u16(0x1001), 2, 1, 4, 0]);
    assert.equal(created.body[9], 1, "a stop flag of 2 is reported as 1");
    assert.equal((await m.call(0x12, [...u16(0x1000), ...u16(0x1001), 1, 1, 4, 0, 9])).err, 2, "invalid memspace");
    assert.equal((await m.call(0x12, [1, 2, 3])).err, 0x80, "short checkpoint set body");
    // the first command enters the monitor: events 0x31 and 0x62 precede the first response
    assert.deepEqual(frameTypes(m, 0).slice(0, 2), [0x31, 0x62]);
  });
});

test("mock lists the registers and banks of x64sc 3.10, with the same Registers Set and Memory Get validation", async () => {
  await withMock(async (m) => {
    const avail = parseAvail((await m.call(0x83, [0])).body);
    assert.deepEqual(avail.map((r) => r.name), recorded.registerOrder);
    for (const r of avail) assert.deepEqual([r.id, r.bits], [withId(r.name), recorded.registerBits[r.name]], r.name);
    assert.deepEqual(parseAvail((await m.call(0x83, [1])).body).map((r) => r.name), recorded.driveRegisterOrder);
    assert.deepEqual(parseAvail((await m.call(0x83, [4])).body).map((r) => r.name), recorded.driveRegisterOrder, "memspaces 2 to 4 list the drive registers too");
    assert.equal((await m.call(0x83, [5])).err, recorded.registersMemspace5Error);
    const info = parseInfo((await m.call(0x31, [0])).body);
    assert.deepEqual(info.map((r) => r.id), avail.map((r) => r.id));
    assert.ok(info.every((r) => r.size === recorded.registerItemSize), "every Register Info item has size 3");
    assert.equal((await m.call(0x31, [5])).err, recorded.registersMemspace5Error);
    // Registers Set: validation, 8-bit registers are masked, the CPU port bytes are read-only, the response is Register Info
    assert.equal((await m.call(0x32, [0, ...u16(1), 3, 0xee, 1, 0])).err, recorded.registersSetUnknownIdError);
    assert.equal((await m.call(0x32, [0, ...u16(1), 3, withId("00"), 1, 0])).err, recorded.registersSetCpuPortIdError);
    assert.equal((await m.call(0x32, [0, ...u16(2), 3, 0, 5, 0, 2, 1])).err, recorded.registersSetShortBodyError);
    assert.equal((await m.call(0x32, [7, ...u16(1), 3, 0, 5, 0])).err, recorded.registersMemspace5Error);
    const set = await m.call(0x32, [0, ...u16(2), 3, withId("A"), 0xff, 0x01, 3, withId("PC"), 0x34, 0x12]);
    assert.equal(set.type, 0x31);
    const values = Object.fromEntries(parseInfo(set.body).map((r) => [r.id, r.value]));
    assert.deepEqual([values[withId("A")], values[withId("PC")]], [0xff, 0x1234]);
    // Banks
    const banks = (await m.call(0x82)).body;
    const list = []; let at = 2;
    for (let i = 0; i < banks.readUInt16LE(0); i += 1) { list.push([banks.subarray(at + 4, at + 4 + banks[at + 3]).toString(), banks.readUInt16LE(at + 1)]); at += banks[at] + 1; }
    assert.deepEqual(list, recorded.banks);
    assert.equal((await m.call(0x01, memGet(0x400, 0x403, { bank: 99 }))).err, recorded.memGetUnknownBankError, "unknown bank on memspace 0");
    assert.equal((await m.call(0x01, memGet(0x400, 0x403, { bank: 99, memspace: 1 }))).err, 0, "drive memspaces ignore the bank");
    const long = await m.call(0x01, [...memGet(0x400, 0x403), 9, 9]);
    assert.deepEqual([long.err, long.body.readUInt16LE(0)], [recorded.memGetLongBodyError, 4], "a longer body is accepted");
  });
});

test("mock answers Palette Get, Userport Set and Condition Set like x64sc 3.10", async () => {
  await withMock(async (m) => {
    const palette = (await m.call(0x91, [0])).body;
    assert.equal(palette.readUInt16LE(0), recorded.palette.length);
    assert.deepEqual(recorded.palette.map((_, i) => [...palette.subarray(2 + i * 4, 6 + i * 4)]), recorded.palette.map((c) => [3, ...c]));
    assert.equal((await m.call(0x91, [1])).err, 0, "VC is ignored on a C64");
    assert.equal((await m.call(0x91, [])).err, recorded.paletteEmptyBodyError);
    const up = await m.call(0xb2, [0, 0]);
    assert.deepEqual([up.type, up.err, up.body.length], [0xb2, recorded.userport.value0, 0]);
    assert.equal((await m.call(0xb2, [])).err, recorded.userport.emptyBodyError);
    assert.equal((await m.call(0xb2, [0xff, 0xff])).err, recorded.userport.valueFFFFError);
    const cp = (await m.call(0x12, [...u16(0x2000), ...u16(0x2000), 1, 1, 4, 0])).body.readUInt32LE(0);
    for (const expression of recorded.conditions.accepted) assert.equal((await m.call(0x22, [...u32(cp), expression.length, ...text(expression)])).err, 0, `accepted: ${expression}`);
    for (const expression of recorded.conditions.rejected) assert.equal((await m.call(0x22, [...u32(cp), expression.length, ...text(expression)])).err, recorded.conditions.rejectedError, `rejected: ${expression}`);
  });
});

test("mock sends the events of Exit, Reset, Autostart, step and JAM in the order of x64sc 3.10", async () => {
  await withMock(async (m, server) => {
    await m.call(0x81); // enter the monitor
    let mark = m.mark();
    await m.call(0xaa);
    assert.deepEqual(frameTypes(m, mark), [0xaa, 0x63], "Exit: response, then Resumed");
    mark = m.mark();
    await m.call(0x81);
    assert.deepEqual(frameTypes(m, mark), [0x31, 0x62, 0x81], "the next command enters the monitor again");
    mark = m.mark();
    await m.call(0xcc, [8]);
    await delay(100);
    assert.deepEqual(frameTypes(m, mark), [0xcc], "a drive reset leaves the CPU stopped");
    mark = m.mark();
    await m.call(0xcc, [0]);
    assert.deepEqual(frameTypes(m, mark), [0xcc, 0x63], "a system reset resumes the CPU after the response");
    await m.call(0x81);
    mark = m.mark();
    await m.call(0xdd, [0, ...u16(0), 1, 0x2a]);
    assert.deepEqual(frameTypes(m, mark), [0xdd, 0x63], "Autostart: response, then Resumed, no Stopped");
    await m.call(0x81);
    mark = m.mark();
    await m.call(0x71, [0, ...u16(3)]);
    await delay(50);
    assert.deepEqual(frameTypes(m, mark), recorded.stepFrames.map((f) => (f.startsWith("0x71") ? 0x71 : Number(f))), "step: response, Resumed, Register Info, Stopped");
    // JAM: only with the resource JAMAction 0, the event has no body and is followed by Register Info and Stopped
    const name = text("JAMAction");
    await m.call(0x02, [...memGet(0xc000, 0xc000), 0x02]);
    await m.call(0x32, [0, ...u16(1), 3, withId("PC"), 0x00, 0xc0]);
    mark = m.mark();
    await m.call(0xaa);
    await delay(50);
    assert.ok(!frameTypes(m, mark).includes(0x61), "JAMAction 1 (continue) sends no JAM event");
    await m.call(0x81);
    assert.equal((await m.call(0x52, [1, name.length, ...name, 4, 0, 0, 0, 0])).err, 0);
    mark = m.mark();
    await m.call(0xaa);
    await delay(50);
    const types = frameTypes(m, mark);
    assert.deepEqual(types.slice(types.indexOf(0x61)), [0x61, 0x31, 0x62]);
    const jam = m.frames.slice(mark).find((f) => f.type === 0x61);
    assert.deepEqual([jam.id, jam.body.length], [0xffffffff, 0]);
    assert.equal(server.running, false);
  });
});

test("mock Display Get has the geometry, the byte count and the colour regions of x64sc 3.10 PAL", async () => {
  await withMock(async (m) => {
    const d = recorded.display;
    const b = (await m.call(0x84, [0, 0])).body;
    assert.equal(b.length, d.bodyLength);
    assert.equal(b.readUInt32LE(0), d.FL);
    assert.deepEqual([4, 6, 8, 10, 12, 14].map((o) => b.readUInt16LE(o)), [d.DW, d.DH, d.XO, d.YO, d.IW, d.IH]);
    assert.deepEqual([b[16], b.readUInt32LE(17)], [d.BP, d.BL]);
    const px = (x, y) => b[21 + y * d.DW + x];
    assert.equal(px(0, 0), d.outsideDisplayedArea);
    assert.equal(px(d.displayedArea.x - 1, d.displayedArea.y), d.outsideDisplayedArea);
    assert.equal(px(d.displayedArea.x, d.displayedArea.y), d.borderColor);
    assert.equal(px(d.backgroundRect.x, d.backgroundRect.y), d.backgroundColor);
    assert.equal(px(d.backgroundRect.x + d.backgroundRect.w - 1, d.backgroundRect.y + d.backgroundRect.h - 1), d.backgroundColor);
    assert.equal(px(d.displayedArea.x + d.displayedArea.w - 1, d.displayedArea.y + d.displayedArea.h - 1), d.borderColor);
    assert.equal(px(d.displayedArea.x + d.displayedArea.w, d.displayedArea.y), d.outsideDisplayedArea);
    assert.equal((await m.call(0x84, [0, 1])).err, 0x81, "format 1");
  });
});

// Faithful emulation of these is out of scope: they need a 6510 and the character ROM, which the mock does not have.
test("documented exclusions: the mock has no CPU and no character ROM", async () => {
  await withMock(async (m) => {
    const pc = (info) => info.find((r) => r.id === withId("PC")).value;
    // 1. Registers do not advance while the CPU "runs" (the mock executes no code), and LIN/CYC do not follow the raster and the clock.
    await m.call(0xaa);
    await delay(100);
    const first = parseInfo((await m.call(0x31, [0])).body);
    await m.call(0xaa);
    await delay(100);
    assert.deepEqual(parseInfo((await m.call(0x31, [0])).body), first);
    // 2. Step moves the PC by a fixed 3 bytes per instruction and Execute-until-return by 0x10; VICE decodes the code.
    const before = pc(first);
    await m.call(0x71, [0, ...u16(1)]);
    await delay(50);
    assert.equal(pc(parseInfo((await m.call(0x31, [0])).body)), before + 3);
    // 3. All banks read the same flat RAM, whatever the bank ID.
    await m.call(0x02, [...memGet(0xa000, 0xa000), 0x55]);
    assert.equal((await m.call(0x01, memGet(0xa000, 0xa000, { bank: 2 }))).body[2], 0x55);
    // 4. The picture shows the border and background colours only; screen characters are not drawn.
    const b = (await m.call(0x84, [0, 0])).body;
    const colours = new Set(b.subarray(21, b.length));
    assert.deepEqual([...colours].sort((x, y) => x - y), [0, recorded.display.borderColor, recorded.display.backgroundColor].sort((x, y) => x - y));
  });
});
