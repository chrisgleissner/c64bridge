// src/vice/mockServer.ts (the VICE binary monitor mock) against observations of x64sc 3.10
// (test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.10.json) and the extract of monitor_binary.c.
// Out-of-scope differences (no CPU, no character ROM) are listed in the last test and asserted, so the list stays true.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startViceMockServer } from "../../src/vice/mockServer.js";
import { Monitor, SHORT_BODIES, delay, u16, u32, text, frameTypes, memGet } from "./viceMonitorClient.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const recorded = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.10.json"), "utf8"));
// Error codes of the extract of VICE 3.10 monitor_binary.c (oracle for the behaviours that are read from source, not recorded).
const extract = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/vice/monitor-binary-3.10.json"), "utf8"));
const ERR = (name) => extract.errors[`e_MON_ERR_${name}`];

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
    const image = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mock-autostart-")), "a.d64");
    fs.writeFileSync(image, Buffer.alloc(16));
    await m.call(0xdd, [0, ...u16(0), image.length, ...text(image)]);
    assert.deepEqual(frameTypes(m, mark), [0xdd, 0x63], "Autostart: response, then Resumed, no Stopped");
    await m.call(0x81);
    mark = m.mark();
    await m.call(0x71, [0, ...u16(3)]);
    await delay(50);
    assert.deepEqual(frameTypes(m, mark), recorded.stepFrames.map((f) => (f.startsWith("0x71") ? 0x71 : Number(f))), "step: response, Resumed, Register Info, Stopped");
    // JAM (machine.c machine_jam): the event is sent only for the first JAM since a reset, and only when JAMAction is 0.
    // The empty body is followed by Register Info and Stopped.
    const name = text("JAMAction");
    const jamAt = async () => {
      await m.call(0x02, [...memGet(0xc000, 0xc000), 0x02]);
      await m.call(0x32, [0, ...u16(1), 3, withId("PC"), 0x00, 0xc0]);
    };
    await jamAt();
    mark = m.mark();
    await m.call(0xaa);
    await delay(50);
    assert.ok(!frameTypes(m, mark).includes(0x61), "JAMAction 1 (continue) sends no JAM event");
    await m.call(0x81);
    assert.equal((await m.call(0x52, [1, name.length, ...name, 4, 0, 0, 0, 0])).err, 0);
    mark = m.mark();
    await m.call(0xaa);
    await delay(50);
    assert.ok(!frameTypes(m, mark).includes(0x61), "the first JAM set the latch, so JAMAction 0 afterwards sends no event until a reset");
    assert.equal(server.running, true, "the CPU keeps running on the JAM opcode");
    await m.call(0xcc, [0]); // the reset clears the latch
    await jamAt();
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

// Behaviours below are read from monitor_binary.c of VICE 3.10 (line numbers in the comments); they were not recorded.
test("mock Memory Set and Memory Get check their parameters in the order of monitor_binary.c 3.10", async () => {
  await withMock(async (m) => {
    const read = async (a, b) => [...(await m.call(0x01, memGet(a, b))).body.subarray(2)];
    // :1713 a body shorter than 8 + length is rejected, a longer one is accepted and the extra bytes are ignored
    assert.equal((await m.call(0x02, [...memGet(0x3000, 0x3001), 0x11])).err, ERR("CMD_INVALID_LENGTH"));
    assert.equal((await m.call(0x02, [...memGet(0x3000, 0x3001), 0x11, 0x22, 0x33, 0x44])).err, 0);
    assert.deepEqual(await read(0x3000, 0x3003), [0x11, 0x22, 0, 0], "only the bytes of the range are written");
    // :1726 an unknown bank of the main CPU is INVALID_PARAMETER; the drive memspaces do not look at it (as for Memory Get)
    assert.equal((await m.call(0x02, [...memGet(0x3000, 0x3000, { bank: 99 }), 1])).err, ERR("INVALID_PARAMETER"));
    assert.equal((await m.call(0x02, [...memGet(0x3000, 0x3000, { bank: 99, memspace: 1 }), 1])).err, 0);
    // order of the checks: start after end (:1706), body length (:1713), memspace (:1719), bank (:1726); Memory Get: :1639, :1646, :1652, :1659
    for (const [command, tail] of [[0x02, [1]], [0x01, []]]) {
      assert.equal((await m.call(command, [...memGet(0x3005, 0x3000, { memspace: 5, bank: 99 }), ...tail])).err, ERR("INVALID_PARAMETER"), `${command}: start after end before memspace`);
      assert.equal((await m.call(command, [...memGet(0x3000, 0x3000, { memspace: 5, bank: 99 }), ...tail])).err, ERR("INVALID_MEMSPACE"), `${command}: memspace before bank`);
    }
    assert.equal((await m.call(0x02, [...memGet(0x3000, 0x3001, { memspace: 5 }), 1])).err, ERR("CMD_INVALID_LENGTH"), "length before memspace");
    // monitor_binary.c:1636-1648 and 1706-1714: SA > EA is tested before the body length (a body of 5 to 7 bytes with SA > EA gets INVALID_PARAMETER)
    for (const command of [0x01, 0x02]) {
      assert.equal((await m.call(command, [0, ...u16(0x3005), ...u16(0x3000)])).err, ERR("INVALID_PARAMETER"), `${command}: start after end before length`);
      assert.equal((await m.call(command, [0, ...u16(0x3000), ...u16(0x3005)])).err, ERR("CMD_INVALID_LENGTH"), `${command}: short body, valid range`);
    }
    // Joyport Set (monitor.c:1406): the value is checked before the port
    assert.equal((await m.call(0xa2, [...u16(5), ...u16(0x1ff)])).err, ERR("INVALID_PARAMETER"));
    assert.equal((await m.call(0xa2, [...u16(5), ...u16(0)])).err, ERR("OBJECT_MISSING"));
  });
});

test("mock answers a body that is too short with CMD_INVALID_LENGTH and keeps the connection", async () => {
  await withMock(async (m, server) => {
    server.cpuHistory = [];
    for (const { command, body, check } of SHORT_BODIES) {
      const reply = await m.call(command, body, { timeoutMs: 2000 });
      assert.equal(reply.err, ERR("CMD_INVALID_LENGTH"), `0x${command.toString(16)} ${check}`);
    }
    assert.equal((await m.call(0x81)).err, 0, "the connection still answers after the short bodies");
  });
});

test("mock models Resource Get with an empty name and the checks of Resource Set like monitor_binary.c 3.10", async () => {
  await withMock(async (m) => {
    const name = text("JAMAction");
    // :929 an empty name sends CMD_INVALID_LENGTH without returning, then the lookup of "" sends OBJECT_MISSING (both with the request ID)
    const id = m.send(0x51, [0]);
    await m.waitFor((f) => f.id === id && f.err === ERR("OBJECT_MISSING"));
    assert.deepEqual(m.frames.filter((f) => f.id === id).map((f) => f.err), [ERR("CMD_INVALID_LENGTH"), ERR("OBJECT_MISSING")]);
    // :981 NL and VL of 0 are rejected; :1013 an integer value must have 1, 2 or 4 bytes (checked before the resource is looked up)
    assert.equal((await m.call(0x52, [1, 0, 0, 1, 1])).err, ERR("CMD_INVALID_LENGTH"));
    assert.equal((await m.call(0x52, [1, name.length, ...name, 0])).err, ERR("CMD_INVALID_LENGTH"));
    assert.equal((await m.call(0x52, [1, name.length, ...name, 3, 1, 0, 0])).err, ERR("CMD_INVALID_LENGTH"));
    const nope = text("NoSuchResource");
    assert.equal((await m.call(0x52, [1, nope.length, ...nope, 3, 1, 0, 0])).err, ERR("CMD_INVALID_LENGTH"), "the length check comes before the lookup");
    // :1022 a type other than 0 and 1 is INVALID_PARAMETER, also for an unknown resource
    assert.equal((await m.call(0x52, [7, nope.length, ...nope, 1, 1])).err, ERR("INVALID_PARAMETER"));
    // :995 an unknown resource is OBJECT_MISSING through the string path and CMD_FAILURE through the integer path
    assert.equal((await m.call(0x52, [0, nope.length, ...nope, 1, 0x31])).err, ERR("OBJECT_MISSING"));
    assert.equal((await m.call(0x52, [1, nope.length, ...nope, 1, 1])).err, ERR("CMD_FAILURE"));
    // :1000 resource values of 1 and 2 bytes are zero-extended, 4 bytes are signed
    const get = async () => (await m.call(0x51, [name.length, ...name])).body.readInt32LE(2);
    assert.equal((await m.call(0x52, [1, name.length, ...name, 1, 0xff])).err, 0);
    assert.equal(await get(), 255);
    assert.equal((await m.call(0x52, [1, name.length, ...name, 2, 0xff, 0xff])).err, 0);
    assert.equal(await get(), 65535);
    assert.equal((await m.call(0x52, [1, name.length, ...name, 4, 0xff, 0xff, 0xff, 0xff])).err, 0);
    assert.equal(await get(), -1);
    // resources.c:557-567: resources_set_int returns -1 for a string resource, which the monitor reports as CMD_FAILURE; the value stays
    const str = text("KernalName");
    const before = (await m.call(0x51, [str.length, ...str])).body;
    assert.equal(before[0], 0, "KernalName is a string resource");
    assert.equal((await m.call(0x52, [1, str.length, ...str, 1, 0x31])).err, ERR("CMD_FAILURE"), "an integer value for a string resource");
    assert.deepEqual([...(await m.call(0x51, [str.length, ...str])).body], [...before]);
  });
});

test("mock default of Drive8Type is DRIVE_TYPE_1541II (1542), the default registered by machine_drive_resources_init in c64drive.c:44-49", async () => {
  await withMock(async (m) => {
    const name = text("Drive8Type");
    const body = (await m.call(0x51, [name.length, ...name])).body;
    assert.deepEqual([...body.subarray(0, 2)], [1, 4]);
    assert.equal(body.readInt32LE(2), 1542);
  });
});

test("mock defaults of Sid2AddressStart..Sid8AddressStart are those registered in vice-3.10 src/c64/c64-resources.c:402-414", async () => {
  // oracle: the source table, { "SidNAddressStart", value } for N = 2..8
  const source = { 2: 0xde00, 3: 0xdf00, 4: 0xdf80, 5: 0xde80, 6: 0xdf40, 7: 0xde40, 8: 0xdfc0 };
  await withMock(async (m) => {
    for (const [n, value] of Object.entries(source)) {
      const name = text(`Sid${n}AddressStart`);
      const body = (await m.call(0x51, [name.length, ...name])).body;
      assert.equal(body.readInt32LE(2), value, `Sid${n}AddressStart`);
    }
  });
});

test("mock condition parser follows the lexer of mon_lex.l: spaced and unspaced binary + and -, @bank:(expression), but +digits is a number", async () => {
  await withMock(async (m) => {
    const cp = (await m.call(0x12, [...u16(0x2000), ...u16(0x2000), 1, 1, 4, 0])).body.readUInt32LE(0);
    const set = async (expression) => (await m.call(0x22, [...u32(cp), expression.length, ...text(expression)])).err;
    for (const expression of ["A + 1 == 2", "A-1 == 2", "@cpu:(pc) < $80"]) assert.equal(await set(expression), 0, `accepted: ${expression}`);
    for (const expression of ["A+1 == 2", "-1", "A == -1"]) assert.notEqual(await set(expression), 0, `rejected: ${expression}`);
  });
});

test("mock sets the hit flag of Checkpoint Info only in the hit event, as monitor_binary.c 3.10 does", async () => {
  await withMock(async (m, server) => {
    // :556, :597, :630 Get, Set and List pass hit = 0; only the event of a hit has CH = 1
    const created = await m.call(0x12, [...u16(0x2000), ...u16(0x2000), 0, 1, 4, 0]);
    const id = created.body.readUInt32LE(0);
    await m.call(0xaa); // leave the monitor so that the checkpoint can be hit
    assert.equal(server.hitCheckpoint(id), true);
    const event = await m.waitFor((f) => f.type === 0x11 && f.id === 0xffffffff);
    assert.equal(event.body[4], 1, "the event has CH = 1");
    const get = await m.call(0x11, u32(id));
    assert.deepEqual([get.body[4], get.body.readUInt32LE(13)], [0, 1], "Get: CH = 0, the hit count shows the hit");
    const mark = m.mark();
    await m.call(0x14);
    assert.ok(m.frames.slice(mark).filter((f) => f.type === 0x11).every((f) => f.body[4] === 0), "List: CH = 0");
  });
});

test("mock CPU History items have the 8-register layout of VICE 3.10", async () => {
  await withMock(async (m, server) => {
    server.cpuHistory = [{ pc: 0xc000, a: 1, x: 2, y: 3, sp: 0xf0, flags: 0x24, cycle: 5000, bytes: [0xa9, 0x01] }];
    const body = (await m.call(0x86, [0, ...u32(1)])).body;
    // :1457 item size 2 + 8 * 4 + 8 + 1 + 4 = 47, every item is preceded by this size byte; :1531 the registers PC A X Y SP FL LIN CYC (template order), LIN and CYC are 0xffff
    assert.equal(body.readUInt32LE(0), 1);
    assert.equal(body[4], 47);
    assert.equal(body.length, 4 + 1 + 47);
    assert.equal(body.readUInt16LE(5), 8, "register count");
    const regs = []; for (let i = 0; i < 8; i += 1) regs.push([body[7 + i * 4], body[8 + i * 4], body.readUInt16LE(9 + i * 4)]);
    const ids = ["PC", "A", "X", "Y", "SP", "FL", "LIN", "CYC"].map(withId);
    assert.deepEqual(regs, [[3, ids[0], 0xc000], [3, ids[1], 1], [3, ids[2], 2], [3, ids[3], 3], [3, ids[4], 0xf0], [3, ids[5], 0x24], [3, ids[6], 0xffff], [3, ids[7], 0xffff]]);
    assert.equal(body.readBigUInt64LE(39), 5000n);
    assert.deepEqual([...body.subarray(47, 52)], [4, 0xa9, 0x01, 0, 0xff]);
  });
});

test("mock Autostart fails like VICE for a file that cannot be autostarted", async () => {
  await withMock(async (m) => {
    // :787 mon_autostart fails -> CMD_FAILURE
    assert.equal((await m.call(0xdd, [1, ...u16(0), 4, ...text("/nop")])).err, ERR("CMD_FAILURE"));
  });
});

test("mock scans the rest of a dropped frame for the next STX, as VICE 3.10 does (monitor_binary.c:1932)", async () => {
  await withMock(async (m) => {
    // STX, API version 3, body length, request ID 0x55, command 0x81, then a complete ping frame with request ID 0x77 inside the "body".
    const embedded = [0x02, 0x02, 0, 0, 0, 0, 0x77, 0, 0, 0, 0x81];
    m.socket.write(Buffer.from([0x02, 0x03, embedded.length, 0, 0, 0, 0x55, 0, 0, 0, 0x81, ...embedded]));
    const reply = await m.waitFor((f) => f.type === 0x81);
    assert.equal(reply.id, 0x77, "the embedded ping is answered");
    assert.ok(!m.frames.some((f) => f.id === 0x55), "the dropped command is not");
  });
});

test("mock consumes only STX, version and length of a frame with an invalid API version, also when the length bytes contain STX (monitor_binary.c:1913-1938)", async () => {
  await withMock(async (m) => {
    // Body length 0x0102 (258): its bytes 02 01 look like a frame start to a scanner that drops one byte only.
    // The oracle is the source read: VICE reads STX, 5 more header bytes, sees the invalid version and continues scanning after those 6 bytes.
    const dropped = [0x02, 0x03, 0x02, 0x01, 0x00, 0x00, 0x55, 0, 0, 0, 0x81, ...new Array(258).fill(0)];
    m.socket.write(Buffer.from([...dropped.slice(0, 6)]));
    m.socket.write(Buffer.from(dropped.slice(6)));
    m.send(0x81, [], { id: 0x77 });
    const reply = await m.waitFor((f) => f.id === 0x77, 3000);
    assert.equal(reply.type, 0x81);
    assert.ok(!m.frames.some((f) => f.id === 0x55));
  });
});

test("mock Dump preserves an existing host file and Undump looks up saved names", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mock-dump-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hostFile = path.join(dir, "existing.vsf");
  const original = Buffer.from("original host contents");
  fs.writeFileSync(hostFile, original);
  const name = Buffer.from(hostFile, "utf8");
  const undump = [name.length, ...name];

  await withMock(async (m) => {
    // VICE 3.10 reports CMD_FAILURE when it cannot load a snapshot (monitor_binary.c:903-905).
    const unknown = await m.call(0x42, undump);
    assert.deepEqual([unknown.type, unknown.err, unknown.body.length], [0, ERR("CMD_FAILURE"), 0]);

    assert.equal((await m.call(0x41, [0, 0, name.length, ...name])).err, 0);
    assert.deepEqual(fs.readFileSync(hostFile), original, "mock Dump must preserve host file contents");
    fs.unlinkSync(hostFile);
    assert.equal((await m.call(0x42, undump)).err, 0, "the in-memory snapshot is independent of the host file");
  });
});

// Oracles below: VICE 3.10 monitor.c:1335-1353 and machine.c:171-213 (only a power cycle runs mem_powerup), ram.c:50-52 and :296-308
// (default pattern: 128 bytes of $FF, then 128 bytes of $00), autostart.c:1541 (reboot_for_autostart power-cycles), monitor_binary.c:774 (!!body[0]).
test("mock Reset keeps RAM except for a power cycle, which writes the VICE power-up pattern (monitor.c:1335, ram.c:50)", async () => {
  await withMock(async (m) => {
    const read = async (a) => (await m.call(0x01, memGet(a, a))).body[2];
    await m.call(0x02, [...memGet(0x0801, 0x0801), 0xab]);
    await m.call(0x02, [...memGet(0xc000, 0xc000), 0xcd]);
    await m.call(0xcc, [0]);
    assert.equal(await read(0x0801), 0xab, "type 0 (soft reset) keeps RAM");
    await m.call(0xcc, [7]);
    assert.equal(await read(0xc000), 0xcd, "an unlisted type resets the CPU and keeps RAM");
    await m.call(0xcc, [1]);
    // ram.c:296-308 with start value 255 and value invert 128: byte = 0xff ^ (((offset / 128) & 1) ? 0xff : 0). $0801 / 128 = 16 (even), $0880 / 128 = 17 (odd)
    assert.equal(await read(0x0801), 0xff, "type 1 writes the power-up pattern");
    assert.equal(await read(0x0880), 0x00);
    assert.equal(await read(0xc000), 0xff);
  });
});

test("mock Autostart power-cycles: RAM gets the power-up pattern and the run flag is !!body[0] (autostart.c:1541, monitor_binary.c:774)", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vice-mock-autostart-")), "a.prg");
  fs.writeFileSync(file, Buffer.from([1, 8, 0, 0]));
  await withMock(async (m, server) => {
    await m.call(0x02, [...memGet(0x0801, 0x0801), 0xab]);
    await m.call(0x02, [...memGet(0x0880, 0x0880), 0xcd]);
    assert.equal((await m.call(0xdd, [2, ...u16(0), Buffer.byteLength(file), ...text(file)])).err, 0);
    assert.equal(server.autostarts.at(-1).run, true, "any non-zero byte means run");
    const read = async (a) => (await m.call(0x01, memGet(a, a))).body[2];
    assert.equal(await read(0x0801), 0xff, "RAM was cleared to the power-up pattern");
    assert.equal(await read(0x0880), 0x00);
    assert.equal((await m.call(0xdd, [0, ...u16(0), Buffer.byteLength(file), ...text(file)])).err, 0);
    assert.equal(server.autostarts.at(-1).run, false);
  });
});

test("mock CPU History validates its parameters like monitor_binary.c 3.10 (:1466, :1473, :1604)", async () => {
  await withMock(async (m, server) => {
    // no history configured: a build without FEATURE_CPUMEMHISTORY answers CMD_FAILURE-class 0x8f, not "unknown command"
    assert.equal((await m.call(0x86, [0, ...u32(1)])).err, 0x8f);
    // monitor_binary.c:1609-1613: the #else branch answers 0x8f without looking at the arguments, also for HC 0, a bad memspace or a short body
    assert.equal((await m.call(0x86, [0, ...u32(0)])).err, 0x8f, "no history: HC 0");
    assert.equal((await m.call(0x86, [9, ...u32(1)])).err, 0x8f, "no history: bad memspace");
    assert.equal((await m.call(0x86, [0])).err, 0x8f, "no history: short body");
    server.cpuHistory = [{ pc: 0xc000, bytes: [0xea] }];
    assert.equal((await m.call(0x86, [0, ...u32(0)])).err, 0x81, "HC 0");
    assert.equal((await m.call(0x86, [0, ...u32(65536)])).err, 0x81, "HC is a uint16_t, 65536 becomes 0 (MON-138)");
    assert.equal((await m.call(0x86, [5, ...u32(1)])).err, 0x02, "memspace above 4");
    assert.equal((await m.call(0x86, [4, ...u32(1)])).err, 0);
  });
});

test("mock Keyboard Feed ends the text at the first NUL byte (kbdbuf.c:246-248)", async () => {
  await withMock(async (m, server) => {
    await m.call(0x72, [3, 0x41, 0x00, 0x42]);
    assert.deepEqual([...server.keyboardFeeds.at(-1)], [0x41]);
  });
});
