// Exact-mode halts of the hardware scenario driver on a cycle-counted machine model: a 6510 (the
// sidwave CPU emulator) runs the real sprite.asm and the real test hook, while a PAL VIC model keeps
// counting raster lines and latching the raster interrupt in $D019, as the VIC does while th_tick
// holds the CPU. Every REST call of the driver costs machine time, so a halt lasts several frames.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cpu6502 } from "../node_modules/sidwave/dist/sidwaveEmulator.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { HardwareScenarioDriver } from "../src/testing/scenarioRunnerHardware.js";
import { parseTimeline, runScenario } from "../src/testing/scenario.js";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2");
const CYCLES_PER_MS = 985.248; // PAL CPU cycles per millisecond
const CYCLES_PER_LINE = 63;
const LINES = 312;
/** Screen codes of "READY.". */
const READY = [0x12, 0x05, 0x01, 0x04, 0x19, 0x2e];

/** sprite.asm with the test hook inlined; `edit` changes the game source before it is assembled. */
function build(edit = (source) => source) {
  const hook = fs.readFileSync(path.join(fixtures, "testhook", "testhook.asm"), "utf8");
  const source = fs.readFileSync(path.join(fixtures, "scenario", "sprite.asm"), "utf8")
    .replace('.include "../testhook/testhook.asm"', hook);
  return assemblyToPrgDetailed(`* = $c000\n${edit(source)}`);
}

/** A PAL C64 with a raster interrupt, the KERNAL interrupt entry and exit, and REST calls that take `latencyMs` each. */
class Machine {
  constructor(latencyMs) {
    this.latencyMs = latencyMs;
    this.mem = new Uint8Array(0x10000);
    this.compare = 0;
    this.latch = 0;
    this.line = 0;
    this.running = false;
    this.cpu = new Cpu6502(this.mem, {
      read: (address) => {
        if (address === 0xd012) return this.raster() & 0xff;
        if (address === 0xd011) return (this.mem[0xd011] & 0x7f) | ((this.raster() >> 8) << 7);
        if (address === 0xd019) return this.latch | 0x70 | (this.latch & this.mem[0xd01a] & 0x0f ? 0x80 : 0);
        return undefined;
      },
      write: (address, value) => {
        if (address === 0xd012) this.compare = (this.compare & 0x100) | value;
        if (address === 0xd011) this.compare = (this.compare & 0xff) | ((value & 0x80) << 1);
        if (address === 0xd019) this.latch &= ~value & 0x0f;
      },
    });
    // KERNAL: IRQ entry at $FF48 saves A, X, Y and jumps through $0314; $EA81 restores them and returns.
    this.mem.set([0x48, 0x8a, 0x48, 0x98, 0x48, 0x6c, 0x14, 0x03], 0xff48);
    this.mem.set([0x68, 0xa8, 0x68, 0xaa, 0x68, 0x40], 0xea81);
    this.mem[0xfffe] = 0x48;
    this.mem[0xffff] = 0xff;
  }

  raster() { return Math.floor(this.cpu.cycles / CYCLES_PER_LINE) % LINES; }
  ms() { return this.cpu.cycles / CYCLES_PER_MS; }

  /** Runs the machine for `ms`; the raster keeps counting while the CPU is stopped (before the program starts). */
  run(ms) {
    const target = this.cpu.cycles + ms * CYCLES_PER_MS;
    while (this.cpu.cycles < target) {
      if (!this.running) this.cpu.cycles = Math.min(target, this.cpu.cycles + CYCLES_PER_LINE);
      else {
        this.cpu.step();
        if (this.cpu.i === 0 && (this.latch & this.mem[0xd01a] & 1)) this.irq();
      }
      const line = Math.floor(this.cpu.cycles / CYCLES_PER_LINE);
      for (let next = this.line + 1; next <= line; next += 1) if (next % LINES === this.compare) this.latch |= 1;
      this.line = line;
    }
  }

  irq() {
    const cpu = this.cpu;
    cpu.push(cpu.pc >> 8);
    cpu.push(cpu.pc & 0xff);
    cpu.push(0x20 | (cpu.n << 7) | (cpu.v << 6) | (cpu.d << 3) | (cpu.i << 2) | (cpu.z << 1) | cpu.c);
    cpu.i = 1;
    cpu.pc = this.mem[0xfffe] | (this.mem[0xffff] << 8);
    cpu.cycles += 7;
  }

  /** The HardwareMachine interface of the driver: each call lets the machine run for the REST latency first. */
  client() {
    const call = async (fn) => { this.run(this.latencyMs); return fn(); };
    return {
      readMemoryRaw: (address, length) => call(() => this.mem.slice(address, address + length)),
      writeMemoryRaw: (address, bytes) => call(() => { this.mem.set(bytes, address); }),
      reset: () => call(() => {
        this.running = false;
        this.mem.fill(0x20, 0x0400, 0x07e8);
        this.mem.set(READY, 0x0400 + 40);
        return { success: true };
      }),
      loadPrg: (prg) => call(() => {
        this.mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
        return { success: true };
      }),
      injectKeyboardQueue: (bytes) => call(() => {
        assert.equal(Buffer.from(bytes).toString("ascii"), "SYS49152\r");
        this.cpu.pc = 0xc000;
        this.cpu.sp = 0xff;
        this.running = true;
      }),
      sendInputEvents: () => call(() => undefined),
    };
  }
}

/** Fire from frame 10 to 99 and from frame 120 on: sprite X is 64 at frame 50 and 144 at frame 150 (as on VICE). */
const TIMELINE = [
  { frame: 10, input: { joy2: ["fire"] } },
  { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] },
  { frame: 100, input: { joy2: [] } },
  { frame: 120, input: { joy2: ["fire"] } },
  { frame: 150, assert: [{ sprite: { index: 0, x: 144 } }, { memory: { at: "th_frame", type: "u16", equals: 150 } }] },
];

async function runOn(built, latencyMs) {
  const machine = new Machine(latencyMs);
  const driver = new HardwareScenarioDriver(machine.client(), {
    program: built.prg,
    symbols: built.symbols,
    now: () => machine.ms(),
    sleep: async (ms) => machine.run(ms),
  });
  return runScenario(parseTimeline(TIMELINE, 151), driver, { mode: "exact", maxFrames: 151, symbols: built.symbols });
}

test("exact mode: a halt that lasts several frames does not cost the game a frame of logic", async () => {
  // Each REST call takes 12 ms, as on the U64 and the C64U: the CPU spins in th_tick for several
  // frames while the VIC latches the raster interrupt of each. Without the raster resync in th_tick
  // the latched interrupt runs the frame tick again as soon as the first one returns, and the main
  // loop misses one pass (sprite X 143 at frame 150).
  const result = await runOn(build(), 12);
  assert.equal(result.mode, "exact");
  assert.deepEqual(result.failed, []);
  assert.equal(result.passed, true);
});

test("exact mode: assertions see the state after the game logic of frame N - 1, also when that logic takes most of a frame", async () => {
  // About 13 ms of logic after th_poll in every frame. th_frame reads N from the frame tick of frame
  // N - 1 on, while that logic still runs; the driver must wait until th_tick halts before it reads.
  const slow = build((source) => source.replace(
    "         jsr th_poll\n",
    "         jsr th_poll\n         ldy #10\ndelay    dex\n         bne delay\n         dey\n         bne delay\n",
  ));
  const result = await runOn(slow, 1);
  assert.deepEqual(result.failed, []);
  assert.equal(result.passed, true);
});
