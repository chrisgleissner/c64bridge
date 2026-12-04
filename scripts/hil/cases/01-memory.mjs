// c64_memory, c64_input, c64_system (non-power), c64_rag, c64_select_backend, c64_batch.
import fs from "node:fs";
import path from "node:path";
import { assert, parseHex, sleep } from "../lib.mjs";

const hex = (v) => String(v.hexData ?? v.data ?? "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();

// The gate runs one harness process per device group in parallel, and every MCP server process shares the task registry
// (~/.c64bridge/tasks.json), whose listing includes the tasks of other live processes. Task names therefore carry the backend
// and the harness PID, so a case never sees, or collides with, the same-named task of another group.
const tn = (c, base) => `${base}-${c.backend}-${process.pid}`;

async function readBytes(c, addr, n) {
  const r = await c.must("c64_memory", { op: "read", address: addr, length: n });
  return hex(r.val);
}


/** Put a marker on screen, run a machine restart op, require the marker to be gone and READY. back. */
async function restartClearsScreen(c, args, timeout = 60000) {
  await c.must("c64_input", { op: "write_text", text: "PRINT \"HILMARK\"\n" });
  await c.must("c64_memory", { op: "wait_for_text", pattern: "^HILMARK", isRegex: true, timeoutMs: 8000 });
  const r = await c.must("c64_system", { ...args, waitForReady: true, readyTimeoutMs: timeout }, { timeoutMs: timeout + 60000 });
  assert.notEqual(r.val?.ready, false, JSON.stringify(r.val).slice(0, 300));
  const s = await c.must("c64_memory", { op: "read_screen" });
  assert.ok(!/HILMARK/.test(s.val.screen), "stale screen: READY. was reported before the machine restarted\n" + s.val.screen);
  assert.match(s.val.screen, /READY\./);
  return r;
}

const basic = (c, program, extra = {}) => c.must("c64_program", { op: "upload_run_basic", program, verify: true, ...extra });

export default {
  "c64_memory.write": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "DE AD BE EF 01 02" });
      assert.equal(await readBytes(c, "$C000", 6), "DEADBEEF0102");
      await c.must("c64_memory", { op: "write", address: "$C002", bytes: "$AA", verify: true, expected: "BE" });
      assert.equal(await readBytes(c, "$C000", 4), "DEADAAEF");
      // abortOnMismatch: the pre-write expectation fails, memory must stay unchanged.
      const r = await c.call("c64_memory", { op: "write", address: "$C000", bytes: "11", expected: "99", abortOnMismatch: true });
      assert.ok(!r.ok || /mismatch|abort/i.test(r.text), "abortOnMismatch did not report");
      assert.equal(await readBytes(c, "$C000", 1), "DE", "memory changed despite abortOnMismatch");
    },
  },
  "c64_memory.read": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C100", bytes: "48 49 21 00" });
      assert.equal(await readBytes(c, "$C100", 4), "48492100");
      const d = await c.must("c64_memory", { op: "read", address: "$C100", length: 4, format: "dump" });
      assert.match(JSON.stringify(d.val), /C100/i);
      // Reading BASIC start pointer: $2B/$2C point to $0801 after reset.
      assert.equal(await readBytes(c, "$002B", 2), "0108");
      await c.mustFail("c64_memory", { op: "read", address: "C000", length: 1 }, /ambiguous|address/i);
    },
  },
  "c64_memory.read_screen": {
    async run(c) {
      const r = await c.must("c64_memory", { op: "read_screen" });
      assert.match(r.val.screen, /COMMODORE 64 BASIC V2/);
      assert.match(r.val.screen, /READY\./);
    },
  },
  "c64_memory.wait_for_text": {
    async run(c) {
      await c.must("c64_input", { op: "write_text", text: "PRINT \"WAITFOR\"\n" });
      const r = await c.must("c64_memory", { op: "wait_for_text", pattern: "^WAITFOR", isRegex: true, timeoutMs: 8000 });
      assert.ok(JSON.stringify(r.val).match(/WAITFOR/), "pattern not reported");
      const miss = await c.call("c64_memory", { op: "wait_for_text", pattern: "NEVERSEEN123", timeoutMs: 500 });
      assert.ok(!miss.ok || /found.{0,5}false|not found|timed out|timeout/i.test(miss.text), `miss not reported: ${miss.text.slice(0, 200)}`);
    },
  },
  "c64_memory.wait_until": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C200", bytes: "00" });
      await c.must("c64_memory", { op: "write", address: "$C200", bytes: "5A" });
      const r = await c.must("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$C200", bytes: "5A" }, timeoutMs: 3000 });
      assert.equal(r.val.met, true, JSON.stringify(r.val).slice(0, 300));
      const n = await c.must("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$C200", bytes: "11" }, timeoutMs: 400 });
      assert.equal(n.val.met, false);
      const s = await c.must("c64_memory", { op: "wait_until", condition: { type: "screen_text", text: "READY." }, timeoutMs: 3000 });
      assert.equal(s.val.met, true);
    },
  },
  "c64_memory.list_basic": {
    needsRunner: true,
    async run(c) {
      await basic(c, `10 REM HILLIST\n20 PRINT "A"\n30 END`);
      const r = await c.must("c64_memory", { op: "list_basic" });
      const t = JSON.stringify(r.val);
      assert.match(t, /HILLIST/);
      assert.match(t, /PRINT/);
    },
  },
  "c64_memory.disassemble": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C300", bytes: "A9 05 8D 20 D0 60" });
      const r = await c.must("c64_memory", { op: "disassemble", address: "$C300", instructionCount: 3 });
      const t = JSON.stringify(r.val);
      assert.match(t, /LDA/i); assert.match(t, /STA/i); assert.match(t, /RTS/i);
    },
  },
  "c64_memory.fill_memory": {
    async run(c) {
      await c.must("c64_memory", { op: "fill_memory", address: "$C400", length: 8, pattern: "AA 55" });
      assert.equal(await readBytes(c, "$C400", 8), "AA55AA55AA55AA55");
    },
  },
  "c64_memory.copy_memory": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C500", bytes: "01 02 03 04 05" });
      await c.must("c64_memory", { op: "copy_memory", source: "$C500", dest: "$C600", length: 5 });
      assert.equal(await readBytes(c, "$C600", 5), "0102030405");
    },
  },
  "c64_memory.search_memory": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C700", bytes: "00 00 CA FE BA BE 00" });
      const r = await c.must("c64_memory", { op: "search_memory", startAddress: "$C700", endAddress: "$C7FF", pattern: "CA FE BA BE" });
      assert.match(JSON.stringify(r.val), /C702/i);
    },
  },
  "c64_memory.compare_memory": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C800", bytes: "01 02 03 04" });
      await c.must("c64_memory", { op: "write", address: "$C900", bytes: "01 FF 03 EE" });
      const r = await c.must("c64_memory", { op: "compare_memory", address1: "$C800", address2: "$C900", length: 4 });
      const t = JSON.stringify(r.val);
      assert.match(t, /C801/i); assert.match(t, /C803/i);
    },
  },
  "c64_memory.save_memory": {
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$CA00", bytes: "10 20 30 40" });
      const f = path.join(c.work, "save.prg");
      await c.must("c64_memory", { op: "save_memory", startAddress: "$CA00", endAddress: "$CA03", filePath: f });
      const b = fs.readFileSync(f);
      assert.equal(b.toString("hex"), "00ca10203040", "PRG header + data");
      const f2 = path.join(c.work, "save.bin");
      await c.must("c64_memory", { op: "save_memory", startAddress: "$CA00", endAddress: "$CA03", filePath: f2, asPrg: false });
      assert.equal(fs.readFileSync(f2).toString("hex"), "10203040");
      const outside = await c.call("c64_memory", { op: "save_memory", startAddress: "$CA00", endAddress: "$CA03", filePath: "/etc/hil-denied.bin" });
      assert.ok(!outside.ok && /allowed|outside/i.test(outside.text), "host path outside allowed roots was not rejected");
    },
  },

  // ---- c64_input
  "c64_input.write_text": {
    async run(c) {
      await c.must("c64_input", { op: "write_text", text: "PRINT 6*7\n" });
      const r = await c.must("c64_memory", { op: "wait_for_text", pattern: "^ 42", isRegex: true, timeoutMs: 8000 });
      assert.ok(r.ok);
    },
  },
  "c64_input.key": {
    async run(c) {
      await c.must("c64_input", { op: "key", key: "X", count: 3 });
      const r = await c.must("c64_memory", { op: "wait_for_text", pattern: "XXX", timeoutMs: 6000 });
      assert.ok(r.ok);
    },
  },
  "c64_input.joystick": {
    skip: { vice: undefined },
    async run(c) {
      if (c.isVice) {
        // VICE attaches the joyport: poll CIA1 $DC00 (port 2) while the joystick is held.
        await c.must("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "press" });
        await sleep(300);
        const held = parseInt(await readBytes(c, "$DC00", 1), 16);
        await c.must("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "release" });
        await sleep(300);
        const rel = parseInt(await readBytes(c, "$DC00", 1), 16);
        assert.equal(held & 0x10, 0, `fire not seen on $DC00 while held: ${held.toString(16)}`);
        assert.equal(rel & 0x10, 0x10, `fire still seen after release: ${rel.toString(16)}`);
        return;
      }
      // Hardware: the injected joystick shows in a CIA1 port register (active low): fire is bit 4.
      // The "Joystick Swapper" setting (U64 Specific Settings) exchanges the two ports: with "Swapped" port 2 reads at $DC01.
      const sw = (await c.must("c64_config", { op: "get", category: "U64 Specific Settings", item: "Joystick Swapper" })).val.value?.["U64 Specific Settings"]?.["Joystick Swapper"]?.current;
      const reg = sw === "Swapped" ? "$DC01" : "$DC00";
      await c.must("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "press" });
      const held = parseInt(await readBytes(c, reg, 1), 16);
      const st = (await c.must("c64_input", { op: "state" })).val;
      await c.must("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "release" });
      const rel = parseInt(await readBytes(c, reg, 1), 16);
      assert.equal(held & 0x10, 0, `fire not seen on ${reg} while held (swapper ${sw}): ${held.toString(16)}`);
      assert.equal(rel & 0x10, 0x10, `fire still seen after release: ${rel.toString(16)}`);
      assert.deepEqual(st.joysticks.find((j) => j.port === 2).inputs, ["fire"]);
    },
  },
  "c64_input.keyboard": {
    async run(c) {
      // A held key shows as its scan code in $CB ($0A for A, $40 for none) and in the injected state; a tap types the character.
      await c.must("c64_input", { op: "keyboard", inputs: ["a"], transition: "press" });
      let held = "";
      for (let k = 0; k < 10 && held !== "0A"; k++) { await sleep(100); held = await readBytes(c, "$00CB", 1); }
      const st = (await c.must("c64_input", { op: "state" })).val;
      await c.must("c64_input", { op: "keyboard", inputs: ["a"], transition: "release" });
      await sleep(200);
      const rel = await readBytes(c, "$00CB", 1);
      assert.equal(held, "0A", "scan code of A while held");
      assert.deepEqual(st.keyboard.inputs, ["a"]);
      assert.equal(rel, "40", "no key after release");
      await c.must("c64_input", { op: "keyboard", inputs: ["b"], transition: "tap" });
      // The held A repeated on the cursor row, so the B follows a run of As.
      await c.must("c64_memory", { op: "wait_for_text", pattern: "^A*B", isRegex: true, timeoutMs: 5000 });
    },
  },
  "c64_input.release_all": {
    async run(c) {
      await c.must("c64_input", { op: "keyboard", inputs: ["a"], transition: "press" });
      const held = await c.must("c64_input", { op: "state" });
      assert.match(JSON.stringify(held.val), /a/i);
      await c.must("c64_input", { op: "release_all" });
      const st = await c.must("c64_input", { op: "state" });
      const t = JSON.stringify(st.val);
      assert.ok(!/"keys":\[[^\]]+\]/.test(t), `keys still held after release_all: ${t.slice(0, 200)}`);
    },
  },
  "c64_input.state": {
    async run(c) {
      const st = await c.must("c64_input", { op: "state" });
      assert.deepEqual(st.val.keyboard.inputs, [], "nothing is held after the reset of the case");
      await c.must("c64_input", { op: "joystick", port: 1, controls: ["left", "fire"], action: "press" });
      const held = (await c.must("c64_input", { op: "state" })).val.joysticks.find((j) => j.port === 1).inputs;
      await c.must("c64_input", { op: "release_all" });
      assert.deepEqual([...held].sort(), ["fire", "left"]);
      assert.deepEqual((await c.must("c64_input", { op: "state" })).val.joysticks.find((j) => j.port === 1).inputs, []);
    },
  },

  // ---- c64_system
  "c64_system.pause": {
    async run(c) {
      await c.must("c64_system", { op: "pause" });
      // While paused the jiffy clock ($A2) must stand still.
      const a = await readBytes(c, "$00A2", 1); await sleep(600); const b = await readBytes(c, "$00A2", 1);
      assert.equal(a, b, "jiffy clock advanced while paused");
      await c.must("c64_system", { op: "resume" });
    },
  },
  "c64_system.resume": {
    async run(c) {
      await c.must("c64_system", { op: "pause" });
      await c.must("c64_system", { op: "resume" });
      const a = await readBytes(c, "$00A2", 1); await sleep(700); const b = await readBytes(c, "$00A2", 1);
      assert.notEqual(a, b, "jiffy clock did not advance after resume");
    },
  },
  "c64_system.reset": {
    async run(c) { await restartClearsScreen(c, { op: "reset" }, 20000); },
  },
  "c64_system.reboot": {
    timeoutMs: 200000,
    async run(c) { await restartClearsScreen(c, { op: "reboot" }, 90000); },
  },
  "c64_system.menu": {
    weak: "checks only that read_menu_screen succeeds while the menu is open",
    async run(c) {
      await c.must("c64_system", { op: "menu" });
      await sleep(1500);
      const m = await c.call("c64_system", { op: "read_menu_screen" });
      await c.must("c64_system", { op: "menu" });
      await sleep(1000);
      assert.ok(m.ok, `read_menu_screen failed while the menu was open: ${m.text.slice(0, 200)}`);
    },
  },
  "c64_system.read_menu_screen": {
    async run(c) {
      await c.must("c64_system", { op: "menu" });
      await sleep(1500);
      try {
        const m = await c.must("c64_system", { op: "read_menu_screen" });
        assert.ok(JSON.stringify(m.val).length > 200, "menu matrix is empty");
      } finally {
        await c.must("c64_system", { op: "menu" });
        await sleep(800);
      }
    },
  },
  "c64_system.start_task": {
    async run(c) {
      await c.must("c64_system", { op: "start_task", name: tn(c, "hil-read"), operation: "read", arguments: { address: "$00A2", length: 1 }, intervalMs: 200, maxIterations: 3 });
      await sleep(1500);
      const r = await c.must("c64_system", { op: "task_result", name: tn(c, "hil-read"), waitMs: 3000 });
      assert.match(JSON.stringify(r.val), new RegExp(tn(c, "hil-read")));
      const l = await c.must("c64_system", { op: "list_tasks" });
      assert.match(JSON.stringify(l.val), new RegExp(tn(c, "hil-read")));
      await c.must("c64_system", { op: "stop_task", name: tn(c, "hil-read") }).catch(() => {});
      await c.must("c64_system", { op: "delete_task", name: tn(c, "hil-read") });
    },
  },
  "c64_system.task_result": {
    async run(c) {
      await c.must("c64_system", { op: "start_task", name: tn(c, "hil-wu"), operation: "c64_memory.wait_until", arguments: { condition: { type: "screen_text", text: "READY." }, timeoutMs: 5000 } });
      const r = await c.must("c64_system", { op: "task_result", name: tn(c, "hil-wu"), waitMs: 10000 });
      const t = JSON.stringify(r.val);
      assert.match(t, /completed|done|succe|met/i, t.slice(0, 400));
      await c.must("c64_system", { op: "delete_task", name: tn(c, "hil-wu") });
    },
  },
  "c64_system.list_tasks": {
    async run(c) {
      await c.must("c64_system", { op: "start_task", name: tn(c, "hil-list"), operation: "read_screen", intervalMs: 500, maxIterations: 1000 });
      const l = await c.must("c64_system", { op: "list_tasks" });
      assert.match(JSON.stringify(l.val), new RegExp(tn(c, "hil-list")));
      await c.must("c64_system", { op: "stop_task", name: tn(c, "hil-list") });
      await c.must("c64_system", { op: "delete_task", name: tn(c, "hil-list") });
    },
  },
  "c64_system.stop_task": {
    async run(c) {
      await c.must("c64_system", { op: "start_task", name: tn(c, "hil-stop"), operation: "read_screen", intervalMs: 300, maxIterations: 1000 });
      await c.must("c64_system", { op: "stop_task", name: tn(c, "hil-stop") });
      const r = await c.must("c64_system", { op: "task_result", name: tn(c, "hil-stop"), waitMs: 0 });
      assert.match(JSON.stringify(r.val), /stopped|cancel/i);
      await c.must("c64_system", { op: "delete_task", name: tn(c, "hil-stop") });
    },
  },
  "c64_system.delete_task": {
    async run(c) {
      const name = tn(c, "hil-del");
      await c.must("c64_system", { op: "start_task", name, operation: "read_screen", intervalMs: 300, maxIterations: 2 });
      // Two iterations take about 0.7 s on the U64 and C64U; the task must be finished before it can be deleted.
      const done = (await c.must("c64_system", { op: "task_result", name, waitMs: 5000 })).val;
      assert.equal(done.status, "completed", JSON.stringify(done).slice(0, 300));
      const d = await c.must("c64_system", { op: "delete_task", name });
      assert.equal(d.val.deleted, true, JSON.stringify(d.val));
      const left = ((await c.must("c64_system", { op: "list_tasks" })).val.tasks ?? []).filter((t) => t.name === name || t.id === done.id);
      assert.ok(left.length === 0, `deleted task still listed: ${JSON.stringify(left).slice(0, 600)}`);
    },
  },
  "c64_system.stop_all_tasks": {
    async run(c) {
      await c.must("c64_system", { op: "start_task", name: tn(c, "hil-all1"), operation: "read_screen", intervalMs: 300, maxIterations: 1000 });
      await c.must("c64_system", { op: "start_task", name: tn(c, "hil-all2"), operation: "read_screen", intervalMs: 300, maxIterations: 1000 });
      await c.must("c64_system", { op: "stop_all_tasks" });
      for (const n of [tn(c, "hil-all1"), tn(c, "hil-all2")]) {
        assert.match(JSON.stringify((await c.must("c64_system", { op: "task_result", name: n, waitMs: 0 })).val), /stopped|cancel/i);
        await c.must("c64_system", { op: "delete_task", name: n });
      }
    },
  },
  "c64_system.performance_report": {
    async run(c) {
      await c.must("c64_memory", { op: "read", address: "$0400", length: 1 });
      const r = await c.must("c64_system", { op: "performance_report", scope: "current" });
      assert.ok(r.val.eventCount > 0, "no events");
      assert.match(JSON.stringify(r.val.topSpans), /c64_memory/, "the calls of this session are not in the spans");
    },
  },
  "c64_system.poweroff": {
    last: true,
    skip: {
      hw: "destructive power operation: on hardware poweroff leaves the machine off until its outlet is switched; recorded as manually verified-skipped (outlet identification and automatic-startup precondition per the C64U power-control rule).",
      u2: "unsupported: U2-family cartridges cannot power off",
    },
    async run(c) {
      // VICE: quits the managed emulator; the next call must start a fresh instance.
      await c.must("c64_system", { op: "poweroff" });
      await sleep(1500);
      const r = await c.must("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 30000 }, { timeoutMs: 90000 });
      assert.ok(r.ok);
    },
    noReset: true,
  },
  "c64_system.power_cycle": {
    last: true,
    skip: {
      u64: "destructive power operation: the Tool Menu power cycle on C64U/U64 drives the Ultimate menu and powers the machine off/on; not automated (see power-control rule); recorded as manually verified-skipped.",
      c64u: "destructive power operation: the Tool Menu power cycle on C64U/U64 drives the Ultimate menu and powers the machine off/on; not automated (see power-control rule); recorded as manually verified-skipped.",
    },
    async run(c) { await restartClearsScreen(c, { op: "power_cycle" }, 90000); },
    timeoutMs: 180000,
  },

  // ---- c64_rag
  "c64_rag.basic": {
    async run(c) {
      const r = await c.must("c64_rag", { op: "basic", q: "how do I read the joystick in BASIC", k: 3 });
      assert.match(JSON.stringify(r.val), /joystick|56320|DC00/i, "result is not about the joystick");
      assert.ok(JSON.stringify(r.val).length > 200, "empty rag result");
    },
  },
  "c64_rag.asm": {
    async run(c) {
      const r = await c.must("c64_rag", { op: "asm", q: "raster interrupt setup", k: 3 });
      assert.match(JSON.stringify(r.val), /raster|\$D012|D012|IRQ/i, "result is not about raster interrupts");
      const few = await c.must("c64_rag", { op: "asm", q: "raster interrupt setup", k: 1 });
      assert.ok(JSON.stringify(few.val).length < JSON.stringify(r.val).length, "k=1 should return less than k=3");
    },
  },
  "c64_rag.docs": {
    async run(c) {
      const r = await c.must("c64_rag", { op: "docs", q: "UCI command interface network sockets", k: 3 });
      assert.match(JSON.stringify(r.val), /UCI|Command Interface|socket/i, "result is not about the UCI");
      await c.mustFail("c64_rag", { op: "docs", q: "x".repeat(501) }, /500|too long|max/i);
    },
  },
};
