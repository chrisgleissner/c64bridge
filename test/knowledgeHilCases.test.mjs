import { EventEmitter } from "node:events";
import net from "node:net";
import { performance } from "node:perf_hooks";
import test from "#test/runner";
import assert from "#test/assert";
import dma from "../scripts/hil/knowledge/cases/net-dma-service.mjs";
import jiffy from "../scripts/hil/knowledge/cases/jiffy-turbo.mjs";
import menu from "../scripts/hil/knowledge/cases/menu-screen.mjs";
import uciBasics from "../scripts/hil/knowledge/cases/uci-basics.mjs";
import { assemble, makeContext } from "../scripts/hil/knowledge/device.mjs";
import { computeVerdicts, idsOf } from "../scripts/hil/knowledge/verdicts.mjs";

function recorder() {
  const observed = {}, checks = [], notApplicable = [], artifacts = [];
  return {
    observed, checks, artifacts,
    verdicts: (c) => computeVerdicts(c.assertions, { checks, notApplicable }).verdicts,
    ctx: {
      target: "c64u",
      observe: (key, value) => { observed[key] = value; },
      check: (key, ok, detail, ids) => checks.push({ key, ok, detail, ids: idsOf(key, ids) }),
      notApplicable: (ids) => notApplicable.push({ ids: idsOf("", ids) }),
      artifact: (name) => artifacts.push(name),
      expect() {},
    },
  };
}

async function runDma({ visibilityDelay, readMs, firstMissMs = 0 }) {
  const record = recorder();
  const memory = Buffer.alloc(65536), pending = new Map();
  const realNow = Date.now, realConnect = net.connect, realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ errors: [] }), { status: 200, headers: { "content-type": "application/json" } });
  let now = 0, attempts = 0, firstPoll = false;
  Date.now = () => now;
  net.connect = () => {
    const socket = new EventEmitter();
    socket.write = (bytes, done) => {
      const cmd = bytes.readUInt16LE(0);
      if (cmd === 0xff0e) socket.emit("data", Buffer.from([2, 0x4f, 0x4b]));
      const write = cmd === 0xff05 && bytes.length >= 11 ? bytes.subarray(4 + bytes.readUInt16LE(2)) : bytes;
      if (write.length >= 7 && write.readUInt16LE(0) === 0xff06) {
        const addr = write.readUInt16LE(4);
        if (addr === 0xc005) {
          attempts++;
          firstPoll = true;
          pending.set(addr, { at: now + visibilityDelay, value: write[6] });
        } else memory[addr] = write[6];
      }
      done();
    };
    socket.setNoDelay = () => socket;
    socket.destroy = () => { socket.destroyed = true; socket.emit("close"); };
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  };
  try {
    await dma.run({
      ...record.ctx,
      configGet: async (_, item) => item === "Ultimate DMA Service" ? "Enabled" : "",
      rest: async () => ({ status: 200, json: {} }),
      configSet: async () => {},
      reset: async () => {},
      sleep: async (ms) => { now += ms; },
      writemem: async (addr, bytes) => { memory.set(bytes, addr); pending.delete(addr); },
      readmem: async (addr, len) => {
        if (addr === 0xc005 && firstMissMs && firstPoll) {
          firstPoll = false;
          now += firstMissMs;
          return Buffer.from(memory.subarray(addr, addr + len));
        }
        now += addr === 0xc005 ? readMs : 0;
        const change = pending.get(addr);
        if (change && now >= change.at) memory[addr] = change.value;
        return memory.subarray(addr, addr + len);
      },
      runPrg: async () => {},
      waitByte: async () => 0xa5,
    });
  } finally {
    net.connect = realConnect;
    globalThis.fetch = realFetch;
    Date.now = realNow;
  }
  return { ...record, attempts };
}

test("DMA: three slow polls cannot establish a firmware delay for an immediate write", async () => {
  const slow = await runDma({ visibilityDelay: 0, readMs: 1000 });
  assert.equal(slow.attempts, 3);
  assert.equal(slow.observed.ff05["len200-200filler"].resolutionMs, 1000);
  assert.equal(slow.verdicts(dma)["NET-035"], "not-checked");
  assert.match(slow.observed.ff05["len200-200filler"].inconclusive, /1000 ms.*200 ms/);

  // A slow miss samples before the write, then a fast hit sees it. Both reads bound the transition.
  const slowMiss = await runDma({ visibilityDelay: 1, readMs: 10, firstMissMs: 1000 });
  assert.equal(slowMiss.attempts, 3);
  assert.equal(slowMiss.observed.ff05["len200-200filler"].resolutionMs, 1030);
  assert.equal(slowMiss.verdicts(dma)["NET-035"], "not-checked");

  const delayed = await runDma({ visibilityDelay: 1000, readMs: 10 });
  assert.equal(delayed.verdicts(dma)["NET-035"], "pass");
  const immediate = await runDma({ visibilityDelay: 0, readMs: 10 });
  assert.equal(immediate.verdicts(dma)["NET-035"], "fail");
});

test("jiffy clock: five 500 ms reads are a sampling error, with all five latencies retained", async () => {
  const record = recorder();
  const settings = new Map([["Turbo Control", "Auto"], ["CPU Speed", "32"]]);
  const run = makeContext("c64u", {
    configGet: async (_, item) => settings.get(item),
    configPut: async (_, item, value) => settings.set(item, value),
  }, {});
  const realNow = performance.now;
  let now = 0, reads = 0;
  performance.now = () => now;
  try {
    await assert.rejects(() => jiffy.run({
      ...record.ctx,
      info: { product: "C64 Ultimate" },
      configSet: run.ctx.configSet,
      runPrg: async () => {},
      sleep: async (ms) => { now += ms; },
      readmem: async (addr, len) => {
        reads++;
        now += reads <= 5 ? 500 : 15;
        const bytes = Buffer.alloc(len);
        if (addr === 0xa0) bytes.writeUIntBE(Math.floor(now * 60 / 1000), 0, len);
        else bytes.writeUInt32LE(now * 100);
        return bytes;
      },
    }), /sampling.*500 ms/i);
  } finally {
    performance.now = realNow;
    await run.restore();
  }
  assert.deepEqual([...settings], [["Turbo Control", "Auto"], ["CPU Speed", "32"]]);
  assert.equal(reads, 5);
  assert.deepEqual(record.observed.slowReadsMadeAgainMs, [500, 500, 500, 500, 500]);
  assert.equal(record.verdicts(jiffy)["ULT-001"], "not-checked");
});

async function runMenu({ moving = false, openError, closeError, closedStatus = 404 } = {}) {
  const record = recorder();
  const realNow = Date.now;
  let now = 0, open = false, toggles = 0, openReads = 0, error;
  const trace = [];
  const frame = Buffer.alloc(2000);
  frame.write("Back", 40, "ascii");
  frame[0] = 0xc2;
  frame[1040] = 0x61;
  Date.now = () => now;
  try {
    await menu.run({
      ...record.ctx,
      sleep: async (ms) => { now += ms; },
      rest: async (method, path) => {
        if (method === "PUT") {
          assert.equal(path, "/v1/machine:menu_button");
          trace.push("PUT");
          toggles++;
          if (toggles === 1 && openError === "before") throw new Error("open PUT timed out");
          if (toggles === 2 && closeError === "before") throw new Error("close PUT timed out");
          open = !open;
          if (toggles === 2 && closeError === "after") throw new Error("close PUT timed out");
          return { status: 200 };
        }
        assert.equal(path, "/v1/machine:menu_screen");
        if (open && ++openReads === 1 && openError === "poll") {
          trace.push("GET timeout");
          throw new Error("open GET timed out");
        }
        const status = open ? 200 : toggles === 0 ? 404 : closedStatus;
        trace.push(`GET ${status}`);
        const bytes = Buffer.from(frame);
        if (moving) bytes[1999] = openReads % 2;
        return { status, bytes };
      },
    });
  } catch (e) {
    error = e;
  } finally {
    Date.now = realNow;
  }
  return { ...record, trace, toggles, open, error };
}

test("menu: HTTP 200 on an always changing frame cannot verify its layout", async () => {
  const moving = await runMenu({ moving: true });
  assert.equal(moving.error, undefined);
  assert.equal(moving.open, false);
  assert.equal(moving.observed.menuScreenWaits.open.status, 200);
  assert.deepEqual(moving.verdicts(menu), {
    "REST-076": "not-checked", "REST-127": "not-checked", "REST-134": "not-checked", "REST-135": "not-checked",
  });
  assert.equal(moving.observed.menuScreenWaits.open.matched, false);
  assert.deepEqual(moving.artifacts, []);

  const stable = await runMenu();
  assert.equal(stable.error, undefined);
  assert.equal(stable.open, false);
  assert.equal(stable.verdicts(menu)["REST-127"], "pass");
  assert.deepEqual(stable.artifacts, ["menu_screen.bin"]);
});

test("menu: cleanup after an open error toggles only a menu confirmed open", async () => {
  const failedPoll = await runMenu({ openError: "poll" });
  assert.match(failedPoll.error?.message, /open GET timed out/);
  assert.equal(failedPoll.open, false);
  assert.deepEqual(failedPoll.trace, ["GET 404", "PUT", "GET timeout", "GET 200", "PUT", "GET 404"]);

  const failedPress = await runMenu({ openError: "before" });
  assert.match(failedPress.error?.message, /open PUT timed out/);
  assert.equal(failedPress.open, false);
  assert.deepEqual(failedPress.trace, ["GET 404", "PUT", "GET 404"]);
});

test("menu: a failed close request or unknown status cannot justify reopening the menu", async () => {
  const lostCloseResponse = await runMenu({ closeError: "after" });
  assert.equal(lostCloseResponse.open, false);
  assert.equal(lostCloseResponse.toggles, 2);
  assert.equal(lostCloseResponse.observed.menuScreenAfterClose?.status, 404);

  const failedClosePress = await runMenu({ closeError: "before" });
  assert.equal(failedClosePress.open, false);
  assert.equal(failedClosePress.toggles, 3);
  assert.deepEqual(failedClosePress.trace.slice(-3), ["GET 200", "PUT", "GET 404"]);

  const unknownStatus = await runMenu({ closedStatus: 503 });
  assert.equal(unknownStatus.open, false);
  assert.equal(unknownStatus.toggles, 2);
  assert.equal(unknownStatus.verdicts(menu)["REST-076"], "fail");
});

// UCI-054d: after the recovery sequence the program polls $DF1C bit 2 (ABORT_P) for at most 50 frames and stores the
// frames left at $C90C and $DF1C at $C90D; the check passes only when ABORT_P cleared before the deadline.
async function runUciBasics({ framesLeft, df1c }) {
  const record = recorder();
  const mem = Buffer.alloc(0xa00);
  mem[0x900] = 0xc9; mem[0x907] = 0xc9; mem[0x906] = 0x04; mem[0x90b] = 0x04;
  mem[0x90c] = framesLeft; mem[0x90d] = df1c;
  let source = "";
  await uciBasics.run({
    ...record.ctx,
    configSet: async () => {},
    configGet: async (_, item) => (item === "Soft Drive Bus ID" ? "11" : "Enabled"),
    runPrg: async (src) => { source = src; },
    waitByte: async () => 0xa5,
    readmem: async () => mem,
  });
  return { verdict: record.verdicts(uciBasics)["UCI-054d"], source };
}

test("uci-basics: ABORT_P must clear within the 50-frame deadline after the recovery sequence", async () => {
  const cleared = await runUciBasics({ framesLeft: 49, df1c: 0x00 });
  assert.equal(cleared.verdict, "pass");
  assert.match(cleared.source, /ldx #50\nab1: lda \$df1c\n and #\$04\n beq abd/);
  if (typeof globalThis.Bun === "undefined") await assemble(cleared.source);
  assert.equal((await runUciBasics({ framesLeft: 0, df1c: 0x04 })).verdict, "fail");
  // A deadline left but $DF1C still showing ABORT_P is no clearing either.
  assert.equal((await runUciBasics({ framesLeft: 3, df1c: 0x04 })).verdict, "fail");
});
