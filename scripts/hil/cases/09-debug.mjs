// c64_debug and c64_vice
import fs from "node:fs";
import path from "node:path";
import { assemble, assert, repoFile, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);
const num = (s) => (typeof s === "number" ? s : parseInt(String(s).replace("$", ""), 16));

const SUBPROG = `*=$C000
main: jsr sub
 inc $C101
 jmp main
sub: inc $C100
 nop
 rts
`;

async function runSub(c) {
  const r = await c.must("c64_program", { op: "upload_run_asm", program: SUBPROG });
  return { main: num(r.val.symbols.main), sub: num(r.val.symbols.sub) };
}

/** Poll the monitor state until the CPU is stopped; returns the PC or null on timeout. wait_for_state with expectedPC also
 * matches a running CPU whose sampled PC equals the address, so stops are checked through cpu === "stopped". */
async function waitStopped(c, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const s = (await c.must("c64_debug", { op: "get_monitor_state" })).val;
    if (s.cpu === "stopped") return num(s.pc);
    await sleep(50);
  }
  return null;
}

async function stopAt(c, address) {
  const cp = await c.must("c64_debug", { op: "create_checkpoint", address: "$" + address.toString(16) });
  assert.equal(await waitStopped(c, 5000), address, "the CPU did not stop at the checkpoint");
  return cp.val.checkpoint.id;
}

async function cleanup(c) {
  const l = await c.call("c64_debug", { op: "list_checkpoints" });
  for (const cp of l.data?.checkpoints ?? []) await c.call("c64_debug", { op: "delete_checkpoint", id: cp.id });
  await c.call("c64_debug", { op: "continue_execution" });
}

const pcOf = async (c) => num((await c.must("c64_debug", { op: "get_monitor_state" })).val.pc);
const reg = async (c, name) => num((await c.must("c64_debug", { op: "get_registers", registers: [{ name }] })).val.registers.find((r) => r.name === name).value);

export default {
  "c64_debug.create_checkpoint": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const id = await stopAt(c, sub);
        assert.equal(await pcOf(c), sub);
        const l = (await c.must("c64_debug", { op: "list_checkpoints" })).val.checkpoints;
        assert.ok(l.some((x) => x.id === id && num(x.start) === sub));
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.list_checkpoints": {
    async run(c) {
      const { sub, main } = await runSub(c);
      try {
        assert.deepEqual((await c.must("c64_debug", { op: "list_checkpoints" })).val.checkpoints, []);
        const a = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16), enabled: false })).val.checkpoint.id;
        const b = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + main.toString(16), enabled: false })).val.checkpoint.id;
        const ids = (await c.must("c64_debug", { op: "list_checkpoints" })).val.checkpoints.map((x) => x.id);
        assert.deepEqual(ids.sort(), [a, b].sort());
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.get_checkpoint": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const id = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16), enabled: false, label: "hil" })).val.checkpoint.id;
        const g = (await c.must("c64_debug", { op: "get_checkpoint", id })).val;
        assert.equal(num(g.checkpoint?.start ?? g.start), sub);
        await c.mustFail("c64_debug", { op: "get_checkpoint", id: 9999 });
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.delete_checkpoint": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const id = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16), enabled: false })).val.checkpoint.id;
        await c.must("c64_debug", { op: "delete_checkpoint", id });
        assert.ok(!(await c.must("c64_debug", { op: "list_checkpoints" })).val.checkpoints.some((x) => x.id === id));
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.toggle_checkpoint": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const id = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16), enabled: false })).val.checkpoint.id;
        await sleep(400);
        assert.equal(await waitStopped(c, 800), null, "a disabled checkpoint stopped the CPU");
        await c.must("c64_debug", { op: "toggle_checkpoint", id, enabled: true });
        assert.equal(await waitStopped(c, 4000), sub, "the enabled checkpoint did not stop the CPU");
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.set_condition": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const id = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16) })).val.checkpoint.id;
        assert.equal(await waitStopped(c, 4000), sub);
        await c.must("c64_debug", { op: "set_condition", id, expression: "A == $FE" });
        assert.equal((await c.must("c64_debug", { op: "get_checkpoint", id })).val.checkpoint?.hasCondition ?? true, true);
        await c.must("c64_debug", { op: "continue_execution" });
        // A is never $FE in this program, so the CPU must not stop again.
        assert.equal(await waitStopped(c, 1500), null, "condition A == $FE should not hold");
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.list_registers": {
    async run(c) {
      const r = (await c.must("c64_debug", { op: "list_registers" })).val.registers.map((x) => x.name);
      for (const n of ["PC", "A", "X", "Y", "SP", "FL"]) assert.ok(r.includes(n), `${n} missing in ${r}`);
    },
  },
  "c64_debug.get_registers": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        await stopAt(c, sub);
        assert.equal(await reg(c, "PC"), sub);
        const all = (await c.must("c64_debug", { op: "get_registers" })).val.registers;
        assert.ok(all.length >= 6);
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.set_registers": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        await stopAt(c, sub);
        await c.must("c64_debug", { op: "set_registers", writes: [{ name: "A", value: 0x42 }, { name: "X", value: 0x17 }] });
        assert.equal(await reg(c, "A"), 0x42);
        assert.equal(await reg(c, "X"), 0x17);
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.step": {
    async run(c) {
      const { main, sub } = await runSub(c);
      try {
        await stopAt(c, sub);
        const before = (await c.must("c64_memory", { op: "read", address: "$C100", length: 1 })).val.hexData;
        await c.must("c64_debug", { op: "step", count: 1 });
        assert.equal(await pcOf(c), sub + 3, "INC abs is 3 bytes");
        const after = (await c.must("c64_memory", { op: "read", address: "$C100", length: 1 })).val.hexData;
        assert.notEqual(before, after, "the stepped INC did not change $C100");
        await c.must("c64_debug", { op: "step", count: 2 });
        assert.equal(await pcOf(c), main + 3, "NOP then RTS lands after the JSR");
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.step_return": {
    async run(c) {
      const { main, sub } = await runSub(c);
      try {
        await stopAt(c, sub);
        await c.must("c64_debug", { op: "step_return" });
        assert.equal(await waitStopped(c, 3000), main + 3, "should stop after the JSR");
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.get_monitor_state": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        await stopAt(c, sub);
        const s = (await c.must("c64_debug", { op: "get_monitor_state" })).val;
        assert.equal(s.cpu, "stopped");
        assert.equal(num(s.pc), sub);
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.wait_for_state": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const miss = await c.must("c64_debug", { op: "wait_for_state", expectedPC: "$0002", timeoutMs: 300 });
        assert.equal(miss.val.timedOut, true);
        assert.equal(miss.val.matched, false);
        await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16) });
        const hit = await c.must("c64_debug", { op: "wait_for_state", expectedPC: "$" + sub.toString(16), timeoutMs: 4000 });
        assert.equal(hit.val.matched, true);
        assert.equal(hit.val.cpu, "stopped", "matched on a checkpoint stop");
        assert.equal(num(hit.val.pc), sub);
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.continue_execution": {
    async run(c) {
      const { sub } = await runSub(c);
      try {
        const id = await stopAt(c, sub);
        await c.must("c64_debug", { op: "delete_checkpoint", id });
        await c.must("c64_debug", { op: "continue_execution" });
        const a = (await c.must("c64_memory", { op: "read", address: "$C100", length: 1 })).val.hexData;
        await sleep(300);
        const b = (await c.must("c64_memory", { op: "read", address: "$C100", length: 1 })).val.hexData;
        assert.notEqual(a, b, "the program does not run after continue_execution");
      } finally { await cleanup(c); }
    },
  },
  "c64_debug.nuclear_reset": {
    last: true,
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "AA" });
      const r = await c.must("c64_debug", { op: "nuclear_reset" }, { timeoutMs: 90000 });
      assert.ok(J(r.val).length > 5);
      await c.must("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 30000 }, { timeoutMs: 90000 });
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "BB" });
      assert.match((await c.must("c64_memory", { op: "read", address: "$C000", length: 1 })).val.hexData, /BB/);
    },
  },
  "c64_debug.profile_frame": {
    skip: { hw: "unsupported on Ultimate hardware per c64://platform/status" },
    async run(c) {
      const ver = (await c.must("c64_vice", { op: "version" })).val.version;
      const src = fs.readFileSync(repoFile("test/fixtures/gd2/frameprofile/frameprofile.asm"), "utf8");
      const built = await assemble(src, { dir: c.work, name: "frameprofile" });
      await c.must("c64_program", { op: "load_prg", path: built.prgPath, symbolsFile: built.symbolsFile });
      await c.must("c64_program", { op: "upload_run_asm", program: src });
      await sleep(800);
      const r = await c.call("c64_debug", { op: "profile_frame", frameClock: { label: "frame_tick" }, frames: 20, routines: [{ entry: "work", exit: "work_end" }], mainLoop: "main_tick" }, { timeoutMs: 120000 });
      if (!/^3\.(1\d|[2-9])/.test(ver)) { assert.ok(!r.ok, "profile_frame must refuse VICE older than 3.10"); return; }
      assert.ok(r.ok, r.text.slice(0, 400));
      // `work` is 1001 cycles per call in the fixture.
      assert.match(J(r.data), /1001|1000|1002/, J(r.data).slice(0, 500));
    },
  },
  "c64_debug.profile_border": {
    async run(c) {
      // Main loop: colour 2 for ~half the frame work, colour 5 for a shorter part, then idle colour 0.
      const src = `*=$C000
loop: lda $D012
 cmp #$80
 bne loop
 lda #2
 sta $D020
 ldx #40
w1: dex
 bne w1
 lda #5
 sta $D020
 ldx #20
w2: dex
 bne w2
 lda #0
 sta $D020
 jmp loop
`;
      await c.must("c64_program", { op: "upload_run_asm", program: src });
      await sleep(500);
      const r = await c.must("c64_debug", { op: "profile_border", markers: [{ name: "long", color: 2 }, { name: "short", color: 5 }], idleColor: 0, frames: 20 }, { timeoutMs: 120000 });
      const t = J(r.val);
      assert.match(t, /long/); assert.match(t, /short/);
      const m = Object.fromEntries(r.val.markers.map((x) => [x.name, x]));
      // The capture can begin part-way through a frame, and a marker that is outside that part is not seen: 19 or 20 of the 20 captured frames.
      assert.equal(r.val.framesLost, 0);
      for (const k of ["long", "short"]) assert.ok(m[k].framesSeen >= r.val.framesCaptured - 1 && m[k].framesSeen <= r.val.framesCaptured, `${k} seen in ${m[k].framesSeen} of ${r.val.framesCaptured} frames`);
      // 40 and 20 DEX/BNE iterations (5 cycles each) plus the stores: about 230 and 105 cycles.
      assert.ok(m.long.approxCycles.mean > 150 && m.long.approxCycles.mean < 320, J(m.long.approxCycles));
      assert.ok(m.short.approxCycles.mean > 60 && m.short.approxCycles.mean < 160, J(m.short.approxCycles));
      assert.ok(m.long.approxCycles.mean > m.short.approxCycles.mean * 1.5);
    },
    timeoutMs: 150000,
  },
  "c64_debug.diagnose": {
    async run(c) {
      if (c.isVice) {
        await c.must("c64_program", { op: "upload_run_asm", program: "*=$C000\nloop: inc $C100\n jmp loop\n" });
        await sleep(300);
        // VICE samples at frame boundaries, so a tight loop needs frameCounter to be told from a hang (documented in the notes).
        for (let k = 0; k < 6; k++) assert.equal((await c.must("c64_debug", { op: "diagnose", frameCounter: "$C100" })).val.verdict, "running");
        // A JAM opcode at the program counter.
        await c.must("c64_memory", { op: "write", address: "$C000", bytes: "02" });
        await sleep(300);
        const j = (await c.must("c64_debug", { op: "diagnose" })).val;
        assert.equal(j.verdict, "jam", J(j).slice(0, 300));
        await c.must("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 30000 });
        return;
      }
      // Hardware: decode a crash_record block written by hand ($C6 $52, reason 1 = BRK, A X Y SP P, PC $C123).
      await c.must("c64_memory", { op: "write", address: "$C800", bytes: "C6 52 01 11 22 33 F0 20 23 C1 37 05 00 00 00 00" });
      const r = (await c.must("c64_debug", { op: "diagnose", crashRecord: "$C800" })).val;
      assert.equal(r.verdict, "recorded_crash", J(r).slice(0, 400));
      assert.match(J(r), /C123/i);
      await c.must("c64_memory", { op: "fill_memory", address: "$C800", length: 16, pattern: "00" });
      assert.equal((await c.must("c64_debug", { op: "diagnose", crashRecord: "$C800" })).val.verdict, "no_record");
    },
  },

  // ---- c64_vice
  "c64_vice.version": {
    skip: { hw: "unsupported: c64_vice is a VICE-only tool" },
    async run(c) {
      const r = (await c.must("c64_vice", { op: "version" })).val;
      assert.match(r.version, /^3\.\d+/);
    },
  },
  "c64_vice.resource_get": {
    skip: { hw: "unsupported: c64_vice is a VICE-only tool" },
    async run(c) {
      const r = (await c.must("c64_vice", { op: "resource_get", name: "SoundVolume" })).val;
      assert.match(J(r), /\d+/);
      await c.mustFail("c64_vice", { op: "resource_get", name: "AutostartPrgDiskImage" }, /must start with|safe|allowed|prefix|refus/i);
    },
  },
  "c64_vice.resource_set": {
    skip: { hw: "unsupported: c64_vice is a VICE-only tool" },
    async run(c) {
      const get = async () => Number(J((await c.must("c64_vice", { op: "resource_get", name: "SoundVolume" })).val).match(/(\d+)/g).pop());
      const orig = await get();
      try {
        await c.must("c64_vice", { op: "resource_set", name: "SoundVolume", value: orig === 50 ? 60 : 50 });
        assert.notEqual(await get(), orig);
        await c.mustFail("c64_vice", { op: "resource_set", name: "REUfilename", value: "/etc/passwd" });
      } finally { await c.call("c64_vice", { op: "resource_set", name: "SoundVolume", value: orig }); }
    },
  },
  "c64_vice.snapshot_save": {
    skip: { hw: "unsupported: c64_vice is a VICE-only tool" },
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "12 34 56" });
      const f = path.join(c.work, "state.vsf");
      await c.must("c64_vice", { op: "snapshot_save", path: f }, { timeoutMs: 60000 });
      assert.ok(fs.statSync(f).size > 10000, "snapshot file too small");
      assert.equal(fs.readFileSync(f).subarray(0, 18).toString("latin1"), "VICE Snapshot File");
    },
  },
  "c64_vice.snapshot_restore": {
    skip: { hw: "unsupported: c64_vice is a VICE-only tool" },
    async run(c) {
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "12 34 56" });
      const f = path.join(c.work, "state2.vsf");
      await c.must("c64_vice", { op: "snapshot_save", path: f }, { timeoutMs: 60000 });
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "FF FF FF" });
      await c.must("c64_vice", { op: "snapshot_restore", path: f }, { timeoutMs: 60000 });
      assert.match((await c.must("c64_memory", { op: "read", address: "$C000", length: 3 })).val.hexData, /123456/);
    },
  },
};

