import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { CRASH_RECORD_SIZE, decodeCrashRecord, diagnoseRecordedCrash } from "../src/testing/crashDiagnosis.js";
import { debugModuleGroup } from "../src/tools/debug.js";
import { describePlatformCapabilities } from "../src/platform.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { clearViceSymbols, setViceSymbols } from "../src/tools/translation/symbolRegistry.js";
import { ViceClient, parseCpuHistory } from "../src/vice/viceClient.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";

const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/gd2/cpuhistory/vice-3.10-cpuhistory.json", import.meta.url), "utf8"));
const frame = (name) => Buffer.from(fixture[name], "hex");
const registersAvailable = () => {
  const body = frame("registersAvailable").subarray(12);
  const result = [];
  for (let offset = 2; offset < body.length; offset += body[offset] + 1) {
    const nameLength = body[offset + 3];
    result.push({ id: body[offset + 1], bits: body[offset + 2], size: Math.ceil(body[offset + 2] / 8), name: body.subarray(offset + 4, offset + 4 + nameLength).toString("latin1") });
  }
  return result;
};

test("parseCpuHistory reads a response recorded from VICE 3.10", () => {
  const entries = parseCpuHistory(frame("cpuHistory"), registersAvailable());
  assert.equal(entries.length, 12);
  const [first, second, third] = entries;
  assert.deepEqual({ pc: first.pc, a: first.a, x: first.x, y: first.y, sp: first.sp, flags: first.flags }, { pc: 0xc000, a: 0x05, x: 0x9a, y: 0xa7, sp: 0xfd, flags: 0xa5 });
  assert.deepEqual(first.bytes, [0xa9, 0x05, 0x8d]);
  assert.equal(first.cycle, 0x249731n);
  assert.deepEqual([second.pc, third.pc], [0xc002, 0xc005]);
  // LDA #imm, STA abs, INX, JMP abs take 2, 4, 2 and 3 cycles; the history is oldest first.
  const deltas = entries.slice(1).map((entry, index) => Number(entry.cycle - entries[index].cycle));
  assert.deepEqual(deltas.slice(0, 4), [2, 4, 2, 3]);
  assert.deepEqual(entries.slice(0, 4).map((entry) => entry.pc), [0xc000, 0xc002, 0xc005, 0xc006]);
});

test("parseCpuHistory refuses a truncated frame and a response of another type", () => {
  const whole = frame("cpuHistory");
  assert.throws(() => parseCpuHistory(whole.subarray(0, 100)), /truncated/);
  assert.throws(() => parseCpuHistory(frame("viceInfo")), /Not a VICE CPU history response/);
});

/** Replays the recorded frames for the commands of the recording, with the request id of each request. */
async function replayServer(replies) {
  const received = [];
  const server = net.createServer((socket) => {
    let buffered = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 11 && buffered.length >= 11 + buffered.readUInt32LE(2)) {
        const length = buffered.readUInt32LE(2);
        const requestId = buffered.readUInt32LE(6);
        const command = buffered[10];
        received.push({ command, body: Buffer.from(buffered.subarray(11, 11 + length)) });
        buffered = buffered.subarray(11 + length);
        const reply = Buffer.from(replies[command] ?? Buffer.from(`0202000000008300${"00000000"}`, "hex"));
        reply.writeUInt32LE(requestId, 8);
        socket.write(reply);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: server.address().port, received, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("cpuHistoryGet sends command 0x86 with memspace and count, and maps register ids by name", async () => {
  const server = await replayServer({ 0x86: frame("cpuHistory"), 0x83: frame("registersAvailable") });
  const client = new ViceClient();
  try {
    await client.connect(server.port);
    const entries = await client.cpuHistoryGet(12, 0, await client.registersAvailable(0));
    assert.equal(entries.length, 12);
    assert.equal(entries[0].pc, 0xc000);
    const request = server.received.find((entry) => entry.command === 0x86);
    assert.deepEqual([...request.body], [0, 12, 0, 0, 0]);
  } finally {
    client.close();
    await server.close();
  }
});

test("cpuHistoryGet rejects when VICE does not know the command (VICE 3.9)", async () => {
  const server = await replayServer({});
  const client = new ViceClient();
  try {
    await client.connect(server.port);
    await assert.rejects(() => client.cpuHistoryGet(4), /0x83|unknown command/);
  } finally {
    client.close();
    await server.close();
  }
});

const HISTORY = [
  { pc: 0xc000, a: 5, sp: 0xfb, flags: 0x30, cycle: 500, bytes: [0xa9, 0x05] },
  { pc: 0xc002, a: 5, sp: 0xfb, flags: 0x30, cycle: 502, bytes: [0x8d, 0x20, 0xd0] },
  { pc: 0xc005, a: 5, sp: 0xfb, flags: 0x30, cycle: 506, bytes: [0x4c, 0x00, 0xc0] },
];

test("diagnose on VICE adds the last executed instructions and leaves them out when the command fails", async () => {
  await withMocks("vice", async (client, vice) => {
    await client.writeMemory("$C000", "$4C00C0");
    await client.viceRegistersSet([{ name: "PC", value: 0xc000 }]);
    setViceSymbols([["main", 0xc000]]);
    vice.cpuHistory = HISTORY;
    const withHistory = await debugModuleGroup.invoke("c64_debug", { op: "diagnose", sampleIntervalMs: 10, history: 2 }, context(client, "vice"));
    assert.equal(withHistory.isError, undefined, JSON.stringify(withHistory.content));
    const { history } = withHistory.structuredContent.data;
    assert.equal(history.length, 2, "the last two instructions");
    assert.deepEqual(history[0], { pc: "$C002", symbol: "main+2", asm: "STA $D020", regs: "A=05 X=00 Y=00 SP=FB P=30", cycle: 502 });
    assert.equal(history[1].asm, "JMP main");

    const off = await debugModuleGroup.invoke("c64_debug", { op: "diagnose", sampleIntervalMs: 10, history: 0 }, context(client, "vice"));
    assert.equal("history" in off.structuredContent.data, false);

    vice.cpuHistory = undefined;
    const old = await debugModuleGroup.invoke("c64_debug", { op: "diagnose", sampleIntervalMs: 10 }, context(client, "vice"));
    assert.equal(old.isError, undefined, "a missing history does not fail the diagnosis");
    assert.equal("history" in old.structuredContent.data, false);
    assert.ok(old.structuredContent.data.notes.some((note) => note.includes("CPU history is not available")), old.structuredContent.data.notes.join(" "));
    assert.ok(old.structuredContent.data.verdict);
  });
});

/** 16 bytes of crash_record version 1: BRK, A=$12 X=$34 Y=$56 SP=$F3 P=$21 PC=$C0AB $01=$37 frame=$0102. */
const RECORD = [0xc6, 0x52, 1, 0x12, 0x34, 0x56, 0xf3, 0x21, 0xab, 0xc0, 0x37, 0x02, 0x01, 0, 0, 0];

test("decodeCrashRecord reads the 16-byte block and refuses memory without the magic", () => {
  assert.equal(CRASH_RECORD_SIZE, 16);
  assert.deepEqual(decodeCrashRecord(Uint8Array.from(RECORD)), {
    reason: 1, reasonName: "BRK", a: 0x12, x: 0x34, y: 0x56, sp: 0xf3, p: 0x21, pc: 0xc0ab, port01: 0x37, frame: 0x0102,
  });
  assert.equal(decodeCrashRecord(Uint8Array.from([0xc6, 0x53, ...RECORD.slice(2)])), undefined);
  assert.equal(decodeCrashRecord(Uint8Array.from(RECORD.slice(0, 15))), undefined);
  assert.equal(decodeCrashRecord(Uint8Array.from([...RECORD.slice(0, 2), 9, ...RECORD.slice(3)])).reasonName, "unknown (9)");
});

test("diagnoseRecordedCrash keeps a JAM verdict at the recorded PC", () => {
  const memory = new Uint8Array(0x10000);
  memory[0xc0ab] = 0x02;
  const report = diagnoseRecordedCrash({ record: decodeCrashRecord(Uint8Array.from(RECORD)), memory, stackDepth: 4 });
  assert.equal(report.verdict, "jam");
  assert.equal(report.pc.address, "$C0AB");
});

async function withHardwareRecord(id, bytes, fn) {
  await withMocks("c64u", async (client, vice, c64u) => {
    // A caller above $D000 would be refused; $CFF0 is where the fixture keeps the block.
    c64u.state.memory.set(bytes, 0xcff0);
    c64u.state.memory.set([0x4c, 0xab, 0xc0], 0xc0ab);
    setViceSymbols([["crash_record", 0xcff0], ["main", 0xc000]]);
    await fn(client, c64u, id);
  });
}

for (const id of ["c64u", "u2"]) {
  test(`diagnose on ${id} decodes a prepared crash_record to its PC and reason and resumes the machine`, async () => {
    await withHardwareRecord(id, RECORD, async (client, c64u) => {
      const result = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(client, id));
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      const data = result.structuredContent.data;
      assert.equal(data.verdict, "recorded_crash");
      assert.deepEqual(data.pc, { address: "$C0AB", symbol: "main+171" });
      assert.deepEqual(data.crashRecord, { address: "$CFF0", symbol: "crash_record", reason: "BRK", frame: 0x0102 });
      assert.deepEqual(data.registers, { A: "$12", X: "$34", Y: "$56", SP: "$F3", P: "$21" });
      assert.equal(data.port01, "$37");
      assert.ok(data.notes[0].includes("BRK"), data.notes[0]);
      assert.equal(c64u.state.paused, false, "the machine runs again");
    });
  });
}

test("diagnose on hardware never reads the I/O area", async () => {
  await withHardwareRecord("c64u", RECORD, async (client) => {
    const reads = [];
    const spy = new Proxy(client, {
      get(target, key) {
        if (key === "readMemoryRaw") return (address, length, facade) => { reads.push([address, address + length]); return target.readMemoryRaw(address, length, facade); };
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(spy, "c64u"));
    assert.equal(result.structuredContent.data.verdict, "recorded_crash");
    assert.ok(reads.length > 0);
    assert.ok(reads.every(([start, end]) => end <= 0xd000 || start >= 0xe000), JSON.stringify(reads));
  });
});

test("diagnose on hardware takes the record address from the crashRecord argument", async () => {
  await withHardwareRecord("c64u", RECORD, async (client) => {
    clearViceSymbols();
    const without = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(client, "c64u"));
    assert.equal(without.structuredContent.data.verdict, "no_record");
    assert.ok(without.structuredContent.data.notes[0].includes("crashRecord"));
    const given = await debugModuleGroup.invoke("c64_debug", { op: "diagnose", crashRecord: "$CFF0" }, context(client, "c64u"));
    assert.equal(given.structuredContent.data.crashRecord.reason, "BRK");
    const io = await debugModuleGroup.invoke("c64_debug", { op: "diagnose", crashRecord: "$D000" }, context(client, "c64u"));
    assert.equal(io.isError, true);
  });
});

test("diagnose on hardware reports no record for missing magic and for reason 0", async () => {
  await withHardwareRecord("c64u", new Uint8Array(16), async (client) => {
    const empty = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(client, "c64u"));
    assert.equal(empty.structuredContent.data.verdict, "no_record");
    assert.ok(empty.structuredContent.data.notes[0].includes("magic"));
  });
  await withHardwareRecord("c64u", [0xc6, 0x52, 0, ...new Array(13).fill(0)], async (client) => {
    const none = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(client, "c64u"));
    assert.equal(none.structuredContent.data.verdict, "no_record");
    assert.ok(none.structuredContent.data.notes[0].includes("reason is 0"));
  });
});

test("platform status offers diagnose on c64u and u2 as well as vice", () => {
  const { platforms } = describePlatformCapabilities(toolRegistry.list());
  for (const id of ["c64u", "u2", "vice"]) {
    assert.ok(platforms[id].tools.includes("c64_debug"), id);
    assert.ok(!platforms[id].unsupported_operations.includes("c64_debug.diagnose"), id);
  }
  assert.ok(platforms.u2.unsupported_operations.includes("c64_debug.profile_border"));
  assert.ok(platforms.c64u.unsupported_operations.includes("c64_debug.get_registers"));
});

test("the crash record fixture assembles with the built-in assembler", () => {
  const source = fs.readFileSync(new URL("./fixtures/gd2/crashrecord/crashrecord.asm", import.meta.url), "utf8");
  const { prg, symbols } = assemblyToPrgDetailed(source);
  assert.equal(symbols.get("crash_record"), 0xcff0);
  assert.ok(symbols.has("crash_brk") && symbols.has("demo_mode"));
  assert.equal(prg[0] | (prg[1] << 8), 0xc000);
});

test("real VICE: the fixture records a BRK and a stalled main loop, and diagnose lists CPU history", { skip: !realVice }, async () => {
  const source = fs.readFileSync(new URL("./fixtures/gd2/crashrecord/crashrecord.asm", import.meta.url), "utf8");
  await realViceSession({ port: 6523, display: ":123" }, async (call) => {
    const run = async (mode) => {
      await call("c64_memory", { op: "fill_memory", address: "$CFF0", length: 16, pattern: "00" });
      await call("c64_program", { op: "upload_run_asm", program: source });
      await delay(1_500);
      await call("c64_memory", { op: "write", address: "demo_mode", bytes: `0${mode}` });
      await delay(mode === 3 ? 6_000 : 1_500);
      const read = await call("c64_memory", { op: "read", address: "crash_record", length: 16 });
      return String(read.hex ?? read.data ?? JSON.stringify(read)).replace(/[^0-9a-fA-F]/g, "").toLowerCase();
    };
    const { symbols } = assemblyToPrgDetailed(source);
    const decode = (digits, reason) => {
      const at = digits.indexOf(`c652${`0${reason}`}`);
      assert.ok(at >= 0, `no record with reason ${reason} in ${digits}`);
      return decodeCrashRecord(Buffer.from(digits.slice(at, at + 32), "hex"));
    };
    const brk = decode(await run(1), 1);
    assert.equal(brk.pc, symbols.get("crash_brk"), "BRK records the address of the BRK opcode");
    assert.equal(brk.sp, 0xf7);
    assert.equal(brk.port01, 0x37);
    const stalled = decode(await run(3), 3);
    assert.ok(stalled.pc >= symbols.get("main") && stalled.pc <= symbols.get("main") + 6, `watchdog PC $${stalled.pc.toString(16)} is in the wait loop`);
    assert.ok(stalled.frame >= 100, "the watchdog fires after 100 frames");
    const report = await call("c64_debug", { op: "diagnose", history: 8 });
    console.log(JSON.stringify(report.history));
    assert.equal(report.history.length, 8);
    assert.ok(report.history.every((entry) => entry.asm && entry.cycle > 0));
  });
});

test("the crash-record resource contains the fixture source verbatim", () => {
  const source = fs.readFileSync(new URL("./fixtures/gd2/crashrecord/crashrecord.asm", import.meta.url), "utf8");
  const resource = fs.readFileSync(new URL("../data/gamedev/crash-record.md", import.meta.url), "utf8");
  assert.ok(resource.includes(source), "data/gamedev/crash-record.md must embed test/fixtures/gd2/crashrecord/crashrecord.asm");
});
