// data/gamedev/test-hook.md: the include is assembled and executed on the sidsource 6502 model, and the
// c64_test statements about the hardware runner are compared with the exported constants of src/testing.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { Cpu6502 } from "../../node_modules/sidsource/dist/sidSourceEmulator.js";
import { defaultTapeAddress, HOOK_LABELS } from "../../src/testing/scenarioRunnerHardware.js";
import { buildInputTape, MAX_TAPE_RUN } from "../../src/testing/inputTape.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const doc = read("data/gamedev/test-hook.md");

/** The asm block under "## Include (testhook.asm)". */
export function includeOf(markdown) {
  const m = /^## Include \(testhook\.asm\)\s*\n+```asm\n([\s\S]*?)\n```/m.exec(markdown);
  if (!m) throw new Error("no include block");
  return `${m[1]}\n`;
}

const include = includeOf(doc);

/** The include for a program in ROM: the block of "## In a cartridge" in place of the lines before th_tick. */
export function cartridgeIncludeOf(markdown) {
  const m = /^## In a cartridge\n[\s\S]*?```asm\n([\s\S]*?)\n```/m.exec(markdown);
  if (!m) throw new Error("no block for a cartridge");
  const whole = includeOf(markdown);
  return `${m[1]}\n${whole.slice(whole.indexOf("\nth_tick ") + 1)}`;
}
const ORIGIN = 0xc000;
const assembled = assemblyToPrgDetailed(`* = $${ORIGIN.toString(16)}\n${include}`);
const sym = (name, image = assembled) => {
  const v = image.symbols.get(name);
  assert.ok(v !== undefined, `label ${name}`);
  return v;
};

/** A machine with the hook loaded. `cia` holds $DC00/$DC01; `d012` returns the raster the VIC model reports. */
function machine({ d012 = () => 100, d011 = () => 0, d019 = () => 0, image = assembled } = {}) {
  const mem = new Uint8Array(0x10000);
  mem.set(image.prg.subarray(2), image.prg[0] | (image.prg[1] << 8));
  const state = { cia: [0xff, 0xff], writes19: [], writes19At: [] };
  const cpu = new Cpu6502(mem, {
    read: (address) => {
      if (address === 0xdc00) return state.cia[0];
      if (address === 0xdc01) return state.cia[1];
      if (address === 0xd012) return d012(cpu.cycles);
      if (address === 0xd011) return d011(cpu.cycles);
      if (address === 0xd019) return d019(cpu.cycles);
      return undefined;
    },
    write: (address, value) => { if (address === 0xd019) { state.writes19.push(value); state.writes19At.push(cpu.cycles); } },
  });
  const call = (name, { maxSteps = 200_000 } = {}) => {
    // JSR stub at $0300: jsr <name>; then a JMP * marks the return.
    const stub = 0x0300;
    const target = sym(name, image);
    mem.set([0x20, target & 0xff, target >> 8, 0x4c, (stub + 3) & 0xff, (stub + 3) >> 8], stub);
    cpu.pc = stub;
    cpu.sp = 0xff;
    let steps = 0;
    const start = cpu.cycles;
    while (cpu.pc !== stub + 3 && steps < maxSteps) { cpu.step(); steps += 1; }
    return { returned: cpu.pc === stub + 3, cycles: cpu.cycles - start, steps };
  };
  return { mem, cpu, state, call, word: (name) => mem[sym(name)] | (mem[sym(name) + 1] << 8) };
}

// ---------------------------------------------------------------------------------------------- the include
knowledgeTest(["GDEV-579", "GDEV-580", "GDEV-581", "GDEV-582", "GDEV-583", "GDEV-584", "GDEV-585", "GDEV-586", "GDEV-598"], "the include assembles with the built-in assembler (and 64tass) and exports the contract labels with their sizes and initial values", (t) => {
  const order = ["th_frame", "th_mode", "th_tape", "th_halt", "th_joy", "th_run", "th_line", "th_wait", "th_read", "th_tick"];
  const sizes = [2, 1, 2, 2, 2, 3, 3, 2, 4];
  order.slice(0, -1).forEach((name, i) => assert.equal(sym(order[i + 1]) - sym(name), sizes[i], `size of ${name}`));
  for (const label of ["th_poll", "th_tick"]) assert.ok(sym(label) > sym("th_wait"));
  const at = (name, n) => [...assembled.prg.subarray(2 + sym(name) - ORIGIN, 2 + sym(name) - ORIGIN + n)];
  assert.deepEqual(at("th_frame", 2), [0, 0]);
  assert.deepEqual(at("th_mode", 1), [0]);
  assert.deepEqual(at("th_tape", 2), [0, 0]);
  assert.deepEqual(at("th_halt", 2), [0xff, 0xff], "th_halt starts at $FFFF (never)");
  assert.deepEqual(at("th_joy", 2), [0xff, 0xff], "th_joy starts as no input");
  for (const label of HOOK_LABELS) assert.ok(assembled.symbols.has(label), `runner label ${label}`);
  assert.deepEqual([...HOOK_LABELS], ["th_frame", "th_mode", "th_tape", "th_halt"]);
  assert.match(doc, /A runner detects the hook by the labels `th_frame`, `th_mode`, `th_tape` and `th_halt`/);
  // The same bytes from 64tass.
  const probe = spawnSync("64tass", ["--version"], { encoding: "utf8" });
  if (probe.error) return skipOrFail64tass(t, "64tass is not installed (built-in assembler checks passed)");
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "gdev-hook-"));
  try {
    fs.writeFileSync(path.join(dir, "h.asm"), `* = $${ORIGIN.toString(16)}\n${include}`);
    const run = spawnSync("64tass", ["-a", "-o", path.join(dir, "h.prg"), path.join(dir, "h.asm")], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(Buffer.compare(fs.readFileSync(path.join(dir, "h.prg")), Buffer.from(assembled.prg)), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

knowledgeTest(["GDEV-580", "GDEV-651"], "examples/starfall/src/testhook.asm equals the include of the document (scripts/sync-exemplar-testhook.mjs --check)", () => {
  const check = spawnSync(process.execPath, ["scripts/sync-exemplar-testhook.mjs", "--check"], { cwd: root, encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(read("examples/starfall/src/testhook.asm"), include);
  // Negative case: a different include is reported by the comparison used by the script.
  assert.notEqual(read("examples/starfall/src/testhook.asm"), include.replace("th_frame .word 0", "th_frame .word 1"));
});

// ---------------------------------------------------------------------------------------------- th_poll
knowledgeTest(["GDEV-585", "GDEV-586"], "th_poll in live mode copies $DC00 and $DC01 to th_joy", () => {
  const m = machine();
  m.state.cia = [0xef, 0xfe];
  assert.equal(m.call("th_poll").returned, true);
  assert.deepEqual([m.mem[sym("th_joy")], m.mem[sym("th_joy") + 1]], [0xef, 0xfe]);
});

/** Replays `tape` from address $0400 and returns th_joy after each call of th_poll. */
function replay(tapeBytes, calls, { mode = 1 } = {}) {
  const m = machine();
  m.mem.set(tapeBytes, 0x0400);
  m.mem[sym("th_tape")] = 0x00;
  m.mem[sym("th_tape") + 1] = 0x04;
  m.mem[sym("th_mode")] = mode;
  m.state.cia = [0x12, 0x34];
  const seen = [];
  for (let i = 0; i < calls; i += 1) {
    assert.equal(m.call("th_poll").returned, true);
    seen.push([m.mem[sym("th_joy")], m.mem[sym("th_joy") + 1], m.mem[sym("th_mode")]]);
  }
  return { m, seen };
}

knowledgeTest(["GDEV-587", "GDEV-588", "GDEV-589", "GDEV-606"], "th_poll replays 3-byte runs: the N-th call delivers frame N, the zero run ends the tape with $FF $FF and th_mode 0", () => {
  const { m, seen } = replay([3, 0xfe, 0xff, 2, 0xef, 0xfb, 0, 0xff, 0xff], 7);
  assert.deepEqual(seen.map((s) => s.slice(0, 2).map((v) => v.toString(16)).join(" ")), ["fe ff", "fe ff", "fe ff", "ef fb", "ef fb", "ff ff", "12 34"]);
  assert.deepEqual(seen.map((s) => s[2]), [1, 1, 1, 1, 1, 0, 0], "th_mode returns to 0 at the end of the tape; later calls are live");
  assert.equal(m.word("th_tape"), 0x0400 + 6, "th_tape advanced by 3 per run read");
  // Negative case: a run of 2 gives 2 frames, not 3.
  assert.notEqual(replay([2, 0xfe, 0xff, 0, 0xff, 0xff], 3).seen[2].slice(0, 2).join(), [0xfe, 0xff].join());
});

knowledgeTest(["GDEV-587", "GDEV-606"], "a tape built by src/testing/inputTape.ts delivers the scenario input on the frame it names", () => {
  const actions = new Map([[2, { joy2: 0xef }], [5, { joy2: 0xff, joy1: 0xfe }], [300, { joy2: 0xfe }]]);
  const tape = buildInputTape(actions, 305);
  assert.equal(MAX_TAPE_RUN, 255);
  assert.deepEqual([...tape.subarray(tape.length - 3)], [0, 0xff, 0xff], "ends with the zero run");
  assert.ok(tape.length % 3 === 0);
  const { seen } = replay([...tape], 306);
  const joy2 = (frame) => seen[frame][0];
  const joy1 = (frame) => seen[frame][1];
  assert.equal(joy2(0), 0xff);
  assert.equal(joy2(1), 0xff);
  assert.equal(joy2(2), 0xef, "input of frame 2 on the third call");
  assert.equal(joy2(4), 0xef);
  assert.equal(joy2(5), 0xff);
  assert.equal(joy1(5), 0xfe);
  assert.equal(joy2(299), 0xff);
  assert.equal(joy2(300), 0xfe, "a run longer than 255 frames is split and still exact");
  assert.equal(joy2(305), 0xfe);
});

knowledgeTest(["GDEV-590"], "a replay stopped before the tape ended leaves th_run non-zero; the next replay repeats the old input until th_run is cleared", () => {
  const first = replay([5, 0xfe, 0xff, 0, 0xff, 0xff], 2);
  const m = first.m;
  assert.equal(m.mem[sym("th_run")], 3, "3 frames of the first run are left");
  m.mem[sym("th_mode")] = 0; // the host stops the replay
  m.mem.set([1, 0xef, 0xff, 0, 0xff, 0xff], 0x0500);
  m.mem[sym("th_tape")] = 0x00;
  m.mem[sym("th_tape") + 1] = 0x05;
  m.mem[sym("th_mode")] = 1;
  m.call("th_poll");
  assert.equal(m.mem[sym("th_joy")], 0xfe, "the old run is still delivered");
  // With th_run cleared the new tape starts at once.
  const second = replay([5, 0xfe, 0xff, 0, 0xff, 0xff], 2);
  second.m.mem[sym("th_mode")] = 0;
  second.m.mem.set([1, 0xef, 0xff, 0, 0xff, 0xff], 0x0500);
  second.m.mem[sym("th_tape")] = 0x00;
  second.m.mem[sym("th_tape") + 1] = 0x05;
  second.m.mem[sym("th_run")] = 0;
  second.m.mem[sym("th_mode")] = 1;
  second.m.call("th_poll");
  assert.equal(second.m.mem[sym("th_joy")], 0xef);
});

// ---------------------------------------------------------------------------------------------- th_tick
knowledgeTest(["GDEV-581", "GDEV-584", "GDEV-592"], "th_tick increments th_frame with carry, does not halt at th_halt = $FFFF, and cannot halt at frame $FFFF", () => {
  const m = machine();
  m.mem[sym("th_frame")] = 0xff;
  m.mem[sym("th_frame") + 1] = 0x00;
  assert.equal(m.call("th_tick").returned, true);
  assert.equal(m.word("th_frame"), 0x0100);
  // th_halt $FFFF (initial): never halts, th_frame $FFFF wraps to 0.
  m.mem[sym("th_frame")] = 0xff;
  m.mem[sym("th_frame") + 1] = 0xff;
  assert.equal(m.call("th_tick").returned, true, "frame $FFFF with th_halt $FFFF does not halt");
  assert.equal(m.word("th_frame"), 0);
});

knowledgeTest(["GDEV-584", "GDEV-591"], "th_tick spins while th_frame equals th_halt, before it increments th_frame, and goes on when the host writes another th_halt", () => {
  const m = machine();
  m.mem[sym("th_frame")] = 7;
  m.mem[sym("th_halt")] = 7;
  m.mem[sym("th_halt") + 1] = 0;
  const halted = m.call("th_tick", { maxSteps: 5000 });
  assert.equal(halted.returned, false, "stuck in the halt loop");
  assert.equal(m.word("th_frame"), 7, "th_frame not incremented while halted");
  // The host releases it with $FFFF.
  m.mem[sym("th_halt")] = 0xff;
  m.mem[sym("th_halt") + 1] = 0xff;
  m.cpu.sp = 0xfd; // the stub's return address is still on the stack
  let steps = 0;
  while (m.cpu.pc !== 0x0303 && steps < 20_000) { m.cpu.step(); steps += 1; }
  assert.equal(m.cpu.pc, 0x0303);
  assert.equal(m.word("th_frame"), 8);
  // Negative case: th_halt = 6 does not halt frame 7.
  const other = machine();
  other.mem[sym("th_frame")] = 7;
  other.mem[sym("th_halt")] = 6;
  other.mem[sym("th_halt") + 1] = 0;
  assert.equal(other.call("th_tick").returned, true);
});

/**
 * Halts th_tick at frame 3, releases it, and returns what the acknowledge did. With `rasterSeen` false the raster
 * keeps running (one line per 63 cycles, 312 lines) but bit 8 of the line never matches the halt line, so the wait
 * can end only through its bound.
 */
function haltAndRelease({ latchedBefore, rasterSeen }) {
  let base = null;
  const line = (cycles) => (base === null ? 100 : (100 + Math.floor((cycles - base) / 63)) % 312);
  const m = machine({
    d012: (c) => (rasterSeen ? 100 : line(c) & 0xff),
    d011: () => (rasterSeen || base === null ? 0 : 0x80),
    d019: () => (latchedBefore ? 0x81 : 0x00),
  });
  m.mem[sym("th_frame")] = 3;
  m.mem[sym("th_halt")] = 3;
  m.mem[sym("th_halt") + 1] = 0;
  m.call("th_tick", { maxSteps: 3000 });
  const lineSeen = m.mem[sym("th_line")];
  m.mem[sym("th_halt")] = 0xff;
  m.mem[sym("th_halt") + 1] = 0xff;
  base = m.cpu.cycles;
  const start = m.cpu.cycles;
  let steps = 0;
  while (m.cpu.pc !== 0x0303 && steps < 500_000) { m.cpu.step(); steps += 1; }
  return { m, lineSeen, cycles: m.cpu.cycles - start, returned: m.cpu.pc === 0x0303 };
}

knowledgeTest(["GDEV-593", "GDEV-594"], "after the release th_tick acknowledges $D019 bit 0 unless it was set before the halt, and gives up the raster wait after about three frames", () => {
  const ack = haltAndRelease({ latchedBefore: false, rasterSeen: true });
  assert.equal(ack.returned, true);
  assert.deepEqual(ack.m.state.writes19, [1], "bit 0 acknowledged");
  const skipped = haltAndRelease({ latchedBefore: true, rasterSeen: true });
  assert.deepEqual(skipped.m.state.writes19, [], "no acknowledge when the bit was pending before the halt");
  // The raster line of the halt is never confirmed: the wait ends after six raster wraps (about 2.7 PAL frames here) without the acknowledge.
  const lost = haltAndRelease({ latchedBefore: false, rasterSeen: false });
  assert.equal(lost.returned, true);
  assert.deepEqual(lost.m.state.writes19, []);
  const frames = lost.cycles / 19_656;
  assert.ok(frames > 2.5 && frames < 3.5, `waited ${frames.toFixed(2)} PAL frames`);
  // Negative case: the claim "about three frames" would not hold for one frame.
  assert.ok(!(frames > 0.5 && frames < 1.5));
});

// ---------------------------------------------------------------------------------------------- c64_test claims
knowledgeTest(["GDEV-603", "GDEV-602"], "the default tape address is the first page boundary at or above the PRG end plus one page; with a project the highest segment end counts", () => {
  const rule = (end, reservedEnd) => (((reservedEnd === undefined ? end : Math.max(end, reservedEnd + 1)) + 0xff) & 0xff00) + 0x100;
  for (const [end, reserved] of [[0x2991, undefined], [0x2991, 0x3fff], [0x2a00, undefined], [0x0801, undefined], [0xc001, undefined], [0x2991, 0x1000]]) {
    assert.equal(defaultTapeAddress(end, reserved), rule(end, reserved), `end $${end.toString(16)} reserved ${reserved}`);
  }
  assert.equal(defaultTapeAddress(0x2991), 0x2b00, "Starfall PRG without a project");
  assert.equal(defaultTapeAddress(0x2991, 0x3fff), 0x4100, "Starfall with its project segments");
  // The old wording "one page after the page in which the PRG ends" gives $2A00 for Starfall: not what the runner does.
  assert.notEqual(defaultTapeAddress(0x2991), 0x2a00);
  assert.match(doc, /\(\(end \+ \$FF\) & \$FF00\) \+ \$100/);
});

/**
 * Halts th_tick on haltLine and releases three lines earlier, phase cycles into that line.
 * Returns the cycles from the start of haltLine (raster advancing one line per 63
 * cycles, PAL, no bad lines) to the end of the $D019 write. The CPU model adds an instruction's cycles before its
 * operand access, so a read or write is timed at the end of its instruction, as the 6502 does for absolute operands.
 */
function ackDelay(image, haltLine, phase) {
  let base = null;
  const line = (cycles) => (base === null ? haltLine : (haltLine + 309 + Math.floor((cycles - base + phase) / 63)) % 312);
  const m = machine({ image, d012: (c) => line(c) & 0xff, d011: (c) => ((line(c) >> 1) & 0x80) | 0x1b, d019: () => 0 });
  m.mem[sym("th_frame", image)] = 3;
  m.mem[sym("th_halt", image)] = 3;
  m.mem[sym("th_halt", image) + 1] = 0;
  assert.equal(m.call("th_tick", { maxSteps: 3000 }).returned, false, "halted");
  m.mem[sym("th_halt", image)] = 0xff;
  m.mem[sym("th_halt", image) + 1] = 0xff;
  base = m.cpu.cycles;
  let steps = 0;
  while (m.cpu.pc !== 0x0303 && steps < 500_000) { m.cpu.step(); steps += 1; }
  assert.equal(m.state.writes19At.length, 1, "one acknowledge");
  return m.state.writes19At[0] - (base + 3 * 63 - phase);
}

knowledgeTest(["GDEV-596"], "the halt-line acknowledgement bound includes low-byte wraps and taken branches crossing a page", () => {
  const line = doc.split("\n").find((text) => text.includes("A:GDEV-596"));
  const bound = Number(/at most (\d+) cycles/.exec(line)?.[1]);
  assert.ok(Number.isInteger(bound), "the document gives the no-bad-line cycle bound");

  // PAL: 63 cycles per line. The matching read to the acknowledgement is 49 cycles
  // (at most 50 with a taken branch crossing a page), or 56 if the wrap path runs.
  // A preceding nonmatching sample can take 22 cycles, plus at most two branch-page
  // penalties and seven for its own wrap. A matching wrap follows an ordinary line.
  const cycleBound = Math.max(50 + (22 + 2 + 7 - 1), 56 + (22 + 2 - 1));
  const relocated = assemblyToPrgDetailed(`* = $C0A0\n${include}`);
  for (const [image, label] of [[assembled, "$C000"], [relocated, "$C0A0"]]) {
    for (const haltLine of [0, 1, 100, 255, 256, 257]) {
      const delays = Array.from({ length: 63 }, (_, phase) => ackDelay(image, haltLine, phase));
      const worst = Math.max(...delays);
      assert.ok(worst <= bound, `${label}, line ${haltLine}: worst delay ${worst} exceeds the documented ${bound}`);
      assert.ok(worst <= cycleBound, `${label}, line ${haltLine}: worst delay ${worst} exceeds the derived ${cycleBound}`);
    }
  }
  assert.equal(bound, cycleBound, "documented bound follows the instruction paths");
  assert.ok(bound + 43 < 2 * 63, "even a bad line keeps the acknowledge before the second line after the halt");
});

/**
 * Halts th_tick on raster line `haltLine`, releases it while the raster is on line `releaseLine`, and runs it to its
 * return with a raster that advances one line per 63 PHI2 cycles (PAL, 312 lines), `cpuPerPhi2` CPU cycles per PHI2 cycle.
 */
function rasterRelease({ cpuPerPhi2, haltLine = 100, releaseLine = 150 }) {
  let base = null;
  const line = (cycles) => (base === null ? haltLine : (releaseLine + Math.floor((cycles - base) / (63 * cpuPerPhi2))) % 312);
  const m = machine({ d012: (c) => line(c) & 0xff, d011: (c) => ((line(c) >> 1) & 0x80) | 0x1b, d019: () => 0 });
  m.mem[sym("th_frame")] = 3;
  m.mem[sym("th_halt")] = 3;
  m.mem[sym("th_halt") + 1] = 0;
  assert.equal(m.call("th_tick", { maxSteps: 3000 }).returned, false, "halted");
  m.mem[sym("th_halt")] = 0xff;
  m.mem[sym("th_halt") + 1] = 0xff;
  base = m.cpu.cycles;
  let steps = 0;
  while (m.cpu.pc !== 0x0303 && steps < 500_000) { m.cpu.step(); steps += 1; }
  assert.equal(m.cpu.pc, 0x0303, "th_tick returned");
  return { acked: m.state.writes19.length === 1, lines: (m.cpu.cycles - base) / (63 * cpuPerPhi2) };
}

knowledgeTest(["GDEV-594", "GDEV-702"], "the raster wait of th_tick is bounded by raster wraps, not loop passes: the acknowledge happens at 1, 2, 20 and 48 MHz", () => {
  // Oracle: a PAL frame has 312 lines of 63 PHI2 cycles; $D012 holds the low 8 bits, so it wraps twice per frame
  // (255 to 0 and 55 to 0). The old counted loop was dec abs (6), bne (3), lda abs (4), cmp abs (4), bne (3) = 20 cycles
  // per pass x 12 x 256 passes = 61,440 CPU cycles: 19-21 lines at 47 CPU cycles per PHI2 cycle (c64ref cpu_6502.txt).
  for (const cpuPerPhi2 of [1, 2, 20, 47]) {
    const r = rasterRelease({ cpuPerPhi2 });
    assert.equal(r.acked, true, `x${cpuPerPhi2}: the halt line is seen and the latched interrupt acknowledged`);
    assert.ok(r.lines > 261 && r.lines < 264, `x${cpuPerPhi2}: ${r.lines.toFixed(1)} lines`);
  }
  // A release shortly before the halt line acknowledges at once at any speed.
  for (const cpuPerPhi2 of [1, 47]) assert.equal(rasterRelease({ cpuPerPhi2, releaseLine: 90 }).acked, true);
  // The bound: a raster that runs but never confirms the halt line ends the wait after 6 wraps, without an acknowledge.
  const lost = haltAndRelease({ latchedBefore: false, rasterSeen: false });
  assert.equal(lost.returned, true);
  assert.deepEqual(lost.m.state.writes19, []);
  assert.ok(lost.cycles / 19_656 > 2 && lost.cycles / 19_656 < 3.2, `${(lost.cycles / 19_656).toFixed(2)} PAL frames at 1 MHz`);
  assert.match(doc, /counts raster wraps/);
  assert.ok(!/Run exact scenarios on hardware at 1 MHz/.test(doc));
});

// ---------------------------------------------------------------------------------------------- a program in ROM
knowledgeTest(["GDEV-812", "GDEV-812b"], "with the lines for a cartridge the hook writes to RAM only, has the same start values, and reads frames, input and tape", (t) => {
  const source = `* = $8000\n${cartridgeIncludeOf(doc)}`;
  const image = assemblyToPrgDetailed(source);
  const at = (name) => sym(name, image);
  const variables = assembled.prg.subarray(2, 2 + sym("th_tick") - sym("th_frame"));
  assert.equal(variables.length, 21);
  for (const name of ["th_frame", "th_mode", "th_tape", "th_halt", "th_joy", "th_run", "th_line", "th_wait", "th_read"]) {
    assert.equal(at(name) - at("th_ram"), sym(name) - sym("th_frame"), name);
  }
  const m = machine({ image });
  const rom = () => Buffer.from(m.mem.subarray(0x8000, 0x8000 + image.prg.length - 2));
  assert.equal(m.call("th_init").returned, true);
  assert.deepEqual([...m.mem.subarray(at("th_ram"), at("th_ram") + 21)], [...variables], "the start values of the include");
  m.state.cia = [0xf7, 0xff];
  for (const name of ["th_tick", "th_tick", "th_poll"]) assert.equal(m.call(name).returned, true);
  assert.deepEqual([m.mem[at("th_frame")], m.mem[at("th_joy")]], [2, 0xf7]);
  m.mem.set([1, 0xef, 0xfe, 0], 0x0400);
  m.mem.set([1, 0x00, 0x04], at("th_mode"));
  m.call("th_poll");
  assert.deepEqual([m.mem[at("th_joy")], m.mem[at("th_joy") + 1]], [0xef, 0xfe]);
  m.call("th_poll");
  assert.deepEqual([m.mem[at("th_joy")], m.mem[at("th_mode")]], [0xff, 0]);
  assert.ok(rom().equals(Buffer.from(image.prg.subarray(2))), "nothing was written to the ROM");

  // The include as it is keeps its variables where it is assembled.
  const plain = assemblyToPrgDetailed(`* = $8000\n${include}`);
  assert.ok(plain.symbols.get("th_frame") >= 0x8000);
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  assert.deepEqual([...assemble64tass(source).prg], [...image.prg]);
});
