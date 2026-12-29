// Exact-mode halts of the test hook on a cycle-counted machine model: a 6510 (the sidsource CPU
// emulator) runs the real fixture programs and the real test hook, while a VIC model (PAL or NTSC)
// keeps counting raster lines and latching the raster interrupt in $D019, as the VIC does while
// th_tick holds the CPU. Every REST call of the hardware driver costs machine time, so a halt lasts
// several frames.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cpu6502 } from "../node_modules/sidsource/dist/sidSourceEmulator.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { HardwareScenarioDriver } from "../src/testing/scenarioRunnerHardware.js";
import { parseTimeline, runScenario } from "../src/testing/scenario.js";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2");
/** CPU cycles per millisecond, cycles per raster line and lines per frame. */
const STANDARDS = {
  PAL: { cyclesPerMs: 985.248, cyclesPerLine: 63, lines: 312 },
  NTSC: { cyclesPerMs: 1022.727, cyclesPerLine: 65, lines: 263 },
};
/** Screen codes of "READY.". */
const READY = [0x12, 0x05, 0x01, 0x04, 0x19, 0x2e];

/** A fixture program with the test hook inlined; `edit` changes the game source before it is assembled. */
function build(name, edit = (source) => source) {
  const hook = fs.readFileSync(path.join(fixtures, "testhook", "testhook.asm"), "utf8");
  const source = fs.readFileSync(path.join(fixtures, "scenario", name), "utf8")
    .replace('.include "../testhook/testhook.asm"', hook);
  return assemblyToPrgDetailed(`* = $c000\n${edit(source)}`);
}

/** A C64 with a raster interrupt, the KERNAL interrupt entry and exit, and REST calls that take `latencyMs` each. */
class Machine {
  constructor({ standard = "PAL", latencyMs = 0 } = {}) {
    Object.assign(this, STANDARDS[standard]);
    this.latencyMs = latencyMs;
    this.mem = new Uint8Array(0x10000);
    this.compare = 0;
    this.latch = 0;
    this.line = 0;
    this.running = false;
    /** Cycle and raster line of every interrupt the CPU took. */
    this.irqs = [];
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

  get frameCycles() { return this.lines * this.cyclesPerLine; }
  raster() { return Math.floor(this.cpu.cycles / this.cyclesPerLine) % this.lines; }
  ms() { return this.cpu.cycles / this.cyclesPerMs; }

  /** One instruction (or one raster line while the CPU is stopped), then the raster compare and the interrupt. */
  step() {
    const cpu = this.cpu;
    if (!this.running) cpu.cycles += this.cyclesPerLine;
    else {
      cpu.step();
      if (cpu.i === 0 && (this.latch & this.mem[0xd01a] & 1)) {
        this.irqs.push({ cycle: cpu.cycles, line: this.raster() });
        cpu.push(cpu.pc >> 8);
        cpu.push(cpu.pc & 0xff);
        cpu.push(0x20 | (cpu.n << 7) | (cpu.v << 6) | (cpu.d << 3) | (cpu.i << 2) | (cpu.z << 1) | cpu.c);
        cpu.i = 1;
        cpu.pc = this.mem[0xfffe] | (this.mem[0xffff] << 8);
        cpu.cycles += 7;
      }
    }
    const line = Math.floor(cpu.cycles / this.cyclesPerLine);
    for (let next = this.line + 1; next <= line; next += 1) if (next % this.lines === this.compare) this.latch |= 1;
    this.line = line;
  }

  run(ms) {
    const target = this.cpu.cycles + ms * this.cyclesPerMs;
    while (this.cpu.cycles < target) this.step();
  }

  /** Steps until `done()` holds; fails after `limit` cycles. */
  until(done, limit, what) {
    const end = this.cpu.cycles + limit;
    while (!done()) {
      assert.ok(this.cpu.cycles < end, `${what} did not happen within ${limit} cycles`);
      this.step();
    }
  }

  word(address) { return this.mem[address] | (this.mem[address + 1] << 8); }

  start(prg) {
    this.mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
    this.cpu.pc = prg[0] | (prg[1] << 8);
    this.cpu.sp = 0xff;
    this.running = true;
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

async function runOn(built, { standard = "PAL", latencyMs, timeline = TIMELINE }) {
  const machine = new Machine({ standard, latencyMs });
  const driver = new HardwareScenarioDriver(machine.client(), {
    program: built.prg,
    symbols: built.symbols,
    now: () => machine.ms(),
    sleep: async (ms) => machine.run(ms),
  });
  return runScenario(parseTimeline(timeline, 151), driver, { mode: "exact", maxFrames: 151, symbols: built.symbols });
}

for (const standard of ["PAL", "NTSC"]) {
  test(`${standard}: a halt that lasts several frames does not cost the game a frame of logic`, async () => {
    // Each REST call takes 12 ms, as on the U64 and the C64U: the CPU spins in th_tick for several
    // frames while the VIC latches the raster interrupt of each. Without the raster resync in th_tick
    // the latched interrupt runs the frame tick again as soon as the first one returns, and the main
    // loop misses one pass (sprite X 143 at frame 150).
    const result = await runOn(build("sprite.asm"), { standard, latencyMs: 12 });
    assert.equal(result.mode, "exact");
    assert.deepEqual(result.failed, []);
  });

  test(`${standard}: assertions see the state after the game logic of frame N - 1, also when that logic takes most of a frame`, async () => {
    // About 13 ms of logic after th_poll in every frame. th_frame reads N from the frame tick of frame
    // N - 1 on, while that logic still runs; the driver must wait until th_tick halts before it reads.
    const slow = build("sprite.asm", (source) => source.replace(
      "         jsr th_poll\n",
      "         jsr th_poll\n         ldy #10\ndelay    dex\n         bne delay\n         dey\n         bne delay\n",
    ));
    const result = await runOn(slow, { standard, latencyMs: 1 });
    assert.deepEqual(result.failed, []);
  });

  test(`${standard}: a game that acknowledges $D019 after th_tick keeps its raster interrupt at a halt`, async () => {
    // The handler calls th_tick first and then tests $D019 for a raster interrupt, so the raster bit
    // is set when th_tick halts. th_tick must leave that bit to the game; acknowledging it in the hook
    // makes the handler skip the frame and the main loop miss a pass.
    const late = build("sprite.asm", (source) => source.replace(
      "irq      lda #$01\n         sta $d019\nframe_tick jsr th_tick\n         lda #1\n         sta flag\n",
      "irq\nframe_tick jsr th_tick\n         lda $d019\n         and #$01\n         beq irqx\n         sta $d019\n         lda #1\n         sta flag\nirqx\n",
    ));
    assert.notEqual(late.symbols.get("irqx"), undefined, "the handler was rewritten");
    const result = await runOn(late, { standard, latencyMs: 12 });
    assert.deepEqual(result.failed, []);
  });

  test(`${standard}: three chained raster interrupts (exemplar layout) each run once per frame through halts`, async () => {
    const counts = [50, 150].map((frame) => ({
      frame,
      assert: ["cnt_a", "cnt_b", "cnt_c"].map((at) => ({ memory: { at, type: "u8", equals: frame + 1 } })),
    }));
    const timeline = TIMELINE.map((step) => {
      const extra = counts.find((entry) => entry.frame === step.frame);
      return extra ? { ...step, assert: [...step.assert, ...extra.assert] } : step;
    });
    const result = await runOn(build("chain.asm"), { standard, latencyMs: 12, timeline });
    assert.deepEqual(result.failed, []);
  });
}

/**
 * Runs chain.asm, halts at frame 20 and releases it at the start of `releaseLine`, then returns the
 * cycles from the return of th_tick to the next interrupt, for the halted frame and for frame 19.
 */
function gapsAfterRelease(standard, releaseLine) {
  const built = build("chain.asm");
  const machine = new Machine({ standard });
  const at = (label) => built.symbols.get(label);
  const tickReturn = at("tick_ret");
  const frame = () => machine.word(at("th_frame"));
  machine.start(built.prg);
  machine.mem.set([20, 0], at("th_halt"));
  const gapAfterTick = () => {
    machine.until(() => machine.cpu.pc === tickReturn, 4 * machine.frameCycles, "the return of th_tick");
    const returned = machine.cpu.cycles;
    const irqs = machine.irqs.length;
    machine.until(() => machine.irqs.length > irqs, 4 * machine.frameCycles, "the next interrupt");
    return machine.irqs.at(-1).cycle - returned;
  };
  machine.until(() => frame() === 19, 40 * machine.frameCycles, "frame 19");
  const reference = gapAfterTick();
  // th_tick of frame 20 spins; the VIC latches the line-30 interrupt in each of the next frames.
  machine.until(() => frame() === 20 && machine.cpu.pc >= at("th_spin") && machine.cpu.pc < at("th_rel"), 3 * machine.frameCycles, "the halt");
  machine.run(3 * machine.frameCycles / machine.cyclesPerMs);
  machine.until(() => machine.raster() === releaseLine, 2 * machine.frameCycles, `raster line ${releaseLine}`);
  machine.mem.set([0xff, 0xff], at("th_halt"));
  return { reference, halted: gapAfterTick(), machine };
}

for (const standard of ["PAL", "NTSC"]) {
  // Line 29 is one line before irq_a: a hook that acknowledges $D019 as soon as it is released clears
  // the line-30 interrupt of the running frame and the game waits a whole frame more. A hook that
  // goes on at once from another line gives the main loop a different time until the next
  // interrupt. th_tick resumes at its own raster line, so the gap equals that of an unhalted frame.
  for (const releaseLine of [29, 30, 100, 200, 252]) {
    test(`${standard}: released at raster line ${releaseLine}, the game goes on at the line where it halted`, () => {
      const { reference, halted, machine } = gapsAfterRelease(standard, releaseLine);
      assert.ok(Math.abs(halted - reference) <= machine.cyclesPerLine,
        `cycles from th_tick to the next interrupt: ${halted} after the halt, ${reference} without (line ${machine.cyclesPerLine} cycles)`);
    });
  }
}

/** Calls th_tick halted at frame 5 at `startCycle`, releases it two frames later and returns when it returns. */
function haltAt(standard, startCycle) {
  const built = build("sprite.asm");
  const machine = new Machine({ standard });
  const at = (label) => built.symbols.get(label);
  machine.mem.set(built.prg.subarray(2), 0xc000);
  machine.mem.set([5, 0], at("th_frame"));
  machine.mem.set([5, 0], at("th_halt"));
  machine.mem[0xd01a] = 0;
  const cpu = machine.cpu;
  cpu.cycles = startCycle;
  machine.line = Math.floor(startCycle / machine.cyclesPerLine);
  cpu.i = 1;
  cpu.sp = 0xff;
  cpu.push(0xff);
  cpu.push(0xef); // RTS returns to $FFF0
  cpu.pc = at("th_tick");
  machine.running = true;
  machine.until(() => cpu.pc === at("th_spin"), machine.frameCycles, "the halt");
  const entryLine = machine.mem[at("th_line")] | ((machine.mem[at("th_line") + 1] & 0x80) << 1);
  machine.run(2 * machine.frameCycles / machine.cyclesPerMs);
  machine.mem.set([0xff, 0xff], at("th_halt"));
  const released = cpu.cycles;
  machine.until(() => cpu.pc === 0xfff0, 4 * machine.frameCycles, "the return of th_tick");
  return { machine, entryLine, waited: cpu.cycles - released, frame: machine.word(at("th_frame")) };
}

for (const standard of ["PAL", "NTSC"]) {
  test(`${standard}: a halt whose raster reads straddle lines 255 and 256 records the right line and resumes on it`, () => {
    const { cyclesPerLine } = STANDARDS[standard];
    // th_tick reads $D012 and $D011 a few cycles apart; start it at every cycle from line 254 to 256.
    for (let start = 254 * cyclesPerLine; start < 257 * cyclesPerLine; start += 1) {
      const { machine, entryLine, waited, frame } = haltAt(standard, start);
      assert.ok(entryLine >= 254 && entryLine <= 257, `start ${start}: recorded line ${entryLine}`);
      assert.equal(frame, 6, `start ${start}: th_frame after the release`);
      const lines = (machine.raster() - entryLine + machine.lines) % machine.lines;
      assert.ok(lines <= 1, `start ${start}: th_tick returned on line ${machine.raster()}, halted on ${entryLine}`);
      assert.ok(waited <= machine.frameCycles + 2 * cyclesPerLine, `start ${start}: the raster wait took ${waited} cycles`);
    }
  });
}
