// src/vice/mockServer.ts (the VICE binary monitor mock) against observations of x64sc 3.10
// (test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.10.json) and the extract of monitor_binary.c.
// "Known differences" lists what the mock still does differently from VICE 3.10. Each entry is asserted, so the list
// stays true: when the mock is fixed the entry fails and has to be removed.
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

const parseRegs = (body) => { const out = {}; let at = 2; for (let i = 0; i < body.readUInt16LE(0); i += 1) { out[body.subarray(at + 4, at + 4 + body[at + 3]).toString()] = body[at + 1]; at += body[at] + 1; } return out; };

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

test("known differences between the mock and x64sc 3.10 (each one is asserted so the list stays true)", async () => {
  await withMock(async (m) => {
    // 1. Register IDs and names: the mock numbers PC 0 and names the status register SR; x64sc 3.10 uses A 0 ... FL 5 and has 00, 01, LIN, CYC.
    const regs = parseRegs((await m.call(0x83, [0])).body);
    assert.notEqual(JSON.stringify(regs), JSON.stringify(recorded.registers));
    assert.equal(regs.PC, 0);
    assert.ok("SR" in regs && !("FL" in regs));
    // 2. Banks: the mock reports default and ram only.
    const banks = (await m.call(0x82)).body;
    assert.equal(banks.readUInt16LE(0), 2);
    assert.notEqual(banks.readUInt16LE(0), recorded.banks.length);
    // 3. Palette Get and Userport Set are not implemented (answered as unknown command).
    assert.equal((await m.call(0x91, [0])).err, 0x83);
    assert.equal((await m.call(0xb2, [0, 0])).err, 0x83);
    // 4. Memory Get insists on an 8-byte body; VICE accepts a longer one.
    assert.equal((await m.call(0x01, [...memGet(0x400, 0x400), 0])).err, 0x80);
    // 5. Memory Get ignores the bank ID; VICE rejects an unknown bank of memspace 0 with 0x81.
    assert.equal((await m.call(0x01, memGet(0x400, 0x403, { bank: 99 }))).err, 0);
    // 6. Registers Set stores an unknown register ID; VICE answers 0x01.
    assert.equal((await m.call(0x32, [0, ...u16(1), 3, 0xee, 1, 0])).err, 0);
    // 7. Exit: the mock sends Resumed before the direct response; VICE sends the response first.
    const mark = m.mark();
    await m.call(0xaa);
    assert.deepEqual(frameTypes(m, mark), [0x63, 0xaa]);
    // 8. Reset and autostart leave the mock stopped (no Resumed event); VICE resumes the CPU.
    await m.call(0x81);
    const reset = m.mark();
    await m.call(0xcc, [0]);
    await delay(100);
    assert.deepEqual(frameTypes(m, reset), [0xcc]);
    // 9. Condition Set never fails on an expression; VICE answers 0x8f for text that does not parse.
    const cp = (await m.call(0x12, [...u16(0x2000), ...u16(0x2000), 1, 1, 4, 0])).body.readUInt32LE(0);
    assert.equal((await m.call(0x22, [...u32(cp), 3, ...text("@@@")])).err, 0);
    // 10. Display Get: the mock returns a 320 x 200 buffer of 64 bytes; x64sc 3.10 PAL returns 504 x 312 with the picture at (136, 51).
    const display = (await m.call(0x84, [0, 0])).body;
    assert.equal(display.readUInt16LE(4), 320);
    assert.notEqual(display.readUInt16LE(4), 504);
  });
});
