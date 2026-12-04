import test from "#test/runner";
import assert from "#test/assert";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { BASIC_STUB, assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only (undici dispatcher, tsx module loading)" : false;

// The startup of uciProgram (scripts/hil/knowledge/uci-asm.mjs) against a model of the command interface in which the
// firmware handles an ABORT `abortCycles` after it was written, as the UCI server task of firmware 3.15a does: the
// handling sets STATE to idle, clears ABORT_P and empties the command buffer, so a command pushed before it is lost.
// On the U64 (ea0ec543) the handling took up to about 300 us; a command pushed 250 us after the ABORT of the recovery
// was lost in 9 of 1000 runs of the program start (2026-12-04).
const REPLY = [..."ULTIMATE-II DOS V1.2"].map((c) => c.charCodeAt(0));
const STATUS = [..."00,OK"].map((c) => c.charCodeAt(0));

function runStartup(prg, { abortCycles, commandCycles = 300, maxCycles = 3_000_000 }) {
  const mem = new Uint8Array(65536);
  const load = prg[0] | (prg[1] << 8);
  mem.set(prg.subarray(2), load);
  const uci = { state: 0, abort: false, error: false, buf: [], resp: [], stat: [], events: [], pushes: [] };
  let cpu;
  const at = (delay, fn) => uci.events.push({ t: cpu.cycles + delay, fn });
  const raster = () => Math.floor(cpu.cycles / 63) % 312;
  const hooks = {
    read(a) {
      if (a === 0xd012) return raster() & 255;
      if (a === 0xd011) return (raster() >> 1) & 0x80;
      if (a === 0xdf1c) return (uci.state << 4) | (uci.abort ? 4 : 0) | (uci.error ? 8 : 0)
        | (uci.state >= 2 && !uci.abort && uci.resp.length ? 0x80 : 0) | (uci.state >= 2 && !uci.abort && uci.stat.length ? 0x40 : 0);
      if (a === 0xdf1d) return 0xc9;
      if (a === 0xdf1e) return uci.state >= 2 && !uci.abort ? uci.resp.shift() ?? 0 : 0;
      if (a === 0xdf1f) return uci.state >= 2 && !uci.abort ? uci.stat.shift() ?? 0 : 0;
      return undefined;
    },
    write(a, v) {
      if (a === 0xdf1d) uci.buf.push(v);
      if (a !== 0xdf1c) return;
      if (v & 8) uci.error = false;
      if (v & 1) {
        uci.pushes.push({ cycles: cpu.cycles, abortPending: uci.abort, bytes: [...uci.buf] });
        if (uci.state === 0) {
          uci.state = 1;
          at(commandCycles, () => {
            if (uci.state !== 1) return;
            const cmd = uci.buf; uci.buf = [];
            const known = cmd.length === 2 && cmd[0] === 0x01 && cmd[1] === 0x01;
            uci.resp = known ? [...REPLY] : []; uci.stat = known ? [...STATUS] : [];
            uci.state = 2;
          });
        } else uci.error = true;
      }
      if (v & 2 && uci.state >= 2) uci.state = 0;
      if (v & 4) {
        uci.abort = true;
        at(abortCycles, () => { uci.state = 0; uci.abort = false; uci.buf = []; uci.resp = []; uci.stat = []; });
      }
    },
  };
  cpu = new Cpu6502(mem, hooks);
  cpu.pc = 0x080d; // SYS 2061 of BASIC_STUB
  while (mem[0xcfff] !== 0xa5) {
    cpu.step();
    for (const e of uci.events.filter((x) => x.t <= cpu.cycles)) { e.fn(); uci.events.splice(uci.events.indexOf(e), 1); }
    if (cpu.cycles > maxCycles) throw new Error("program did not finish");
  }
  return { mem, uci };
}

const identify = async () => (await assemble(uciProgram([[0x01, 0x01]], { stub: BASIC_STUB }))).prg;

test("uciProgram pushes its first command only after the firmware has handled the ABORT of the recovery", { skip: skipOnBun }, async () => {
  const prg = await identify();
  for (const abortCycles of [400, 5000, 20]) {
    const { mem, uci } = runStartup(prg, { abortCycles });
    assert.equal(uci.pushes.length, 1);
    assert.equal(uci.pushes[0].abortPending, false, `abort handled after ${abortCycles} cycles`);
    // Slot 0: response count at +3, the reply from +16.
    assert.equal(mem[0xc003], REPLY.length);
    assert.deepEqual([...mem.subarray(0xc010, 0xc010 + REPLY.length)], REPLY);
    // $CFFE: $DF1C after the recovery shows STATE idle and ABORT_P clear.
    assert.equal(mem[0xcffe] & 0x34, 0);
  }
});
