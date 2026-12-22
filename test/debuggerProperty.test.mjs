// Every statement of the debugger about random correct programs, compared with what an independent 6502 emulator did.
// CI runs a fixed set of programs; DEBUGGER_PROGRAMS=2000 DEBUGGER_SEED=100000 runs more.
import test from "#test/runner";
import assert from "#test/assert";
import { diagnose } from "../src/debugger/diagnosis.js";
import { interruptOf } from "../src/debugger/findings.js";
import { analyzeFlow, hex2, hex4 } from "../src/debugger/flow.js";
import { summarizeWrites } from "../src/debugger/writes.js";
import { runTrial } from "../src/debugger/trial.js";
import { fakeVice, REGISTERS } from "./helpers/fakeViceCpu.mjs";
import { KERNAL, loadProgram, random, randomProgram, runRandom } from "./helpers/randomProgram.mjs";

/** What a correct program can be told: how it ends, and that it changes its own code. */
const ALLOWED_NOTE = /has ended: it jumps to itself|changes the (operand|opcode)/;
const PAL_FRAME = 63 * 312;
const PROGRAMS = Number(process.env.DEBUGGER_PROGRAMS ?? 60);
const SEED = Number(process.env.DEBUGGER_SEED ?? 1);

/** Programs whose code and buffers fit; a branch that is too far away is an error of the assembler. */
function* programs() {
  for (let seed = SEED, count = 0; count < PROGRAMS; seed += 1) {
    const program = randomProgram(seed);
    try {
      const { prg } = loadProgram(program.source);
      if (program.pages > 0x9f || prg.length > 0x0f00) continue;
    } catch { continue; }
    count += 1;
    yield { seed, ...program };
  }
}

/** The I/O area with the chips after power-on, and what the program stored there. */
function ioOf(memory) {
  const io = Uint8Array.from(memory.subarray(0xd000, 0xe000));
  for (const [offset, value] of [[0x11, 0x1b], [0x16, 0xc8], [0x18, 0x15], [0xd00, 0x97]]) io[offset] = value;
  return io;
}

const isRom = (pc) => pc >= 0xe000;

/** Compares each decoded instruction with the bus of the emulator. */
function checkSteps(flow, truth, whole, fail) {
  flow.steps.forEach((step, index) => {
    const { accesses, writes, depth, cycles } = truth[index];
    if (index < flow.steps.length - 1) {
      if (step.cycles !== cycles) fail(`cycles of ${index} at $${hex4(step.pc)}: ${step.cycles}, really ${cycles}`);
      if (step.stolen) fail(`stolen cycles at $${hex4(step.pc)}`);
    }
    if (step.access) {
      const last = accesses.at(-1);
      if (step.ea !== undefined && step.ea !== last.address) fail(`address of ${index} at $${hex4(step.pc)}: $${hex4(step.ea)}, really $${hex4(last.address)}`);
      if (step.value !== undefined && step.value !== last.value) fail(`value of ${index} at $${hex4(step.pc)}: $${hex2(step.value)}, really $${hex2(last.value)}`);
      if (whole && step.ea === undefined) fail(`the address at $${hex4(step.pc)} is not known in a whole history`);
      if ((step.access !== "load") !== writes.length > 0) fail(`access at $${hex4(step.pc)}`);
    }
    // A history that is cut need not show that it begins in an interrupt.
    const interrupt = interruptOf(flow, step) !== undefined;
    if (interrupt !== depth > 0 && (whole || interrupt)) fail(`interrupt context of ${index} at $${hex4(step.pc)}: ${flow.frames[step.frame].kind}, really depth ${depth}`);
  });
}

/** Compares the lines of `writes`: with no labels each address in them is a number. */
function checkWrites(lines, steps, truth, { before, now, port }, fail) {
  const own = steps.map((entry, index) => ({ pc: entry.pc, writes: isRom(entry.pc) && port & 2 ? [] : truth[index].writes.slice(-1) })).filter(({ writes }) => writes.length);
  for (const line of lines) {
    if (/^\.\.\. and/.test(line)) continue;
    const loop = /^(\S+) .*? at \$([0-9A-F]{4}): (\d+)x to (?:(\d+) addresses in )?(.*?)(?:, (?:about )?(\d+)x each)?(?:, (?:value|\d+ values) (.*?))?$/.exec(line);
    if (loop) {
      const [, , pc, count, , ranges, , values] = loop;
      const seen = own.filter((entry) => entry.pc === parseInt(pc, 16)).map(({ writes }) => writes[0]);
      const unknown = /(\d+)x to an address that the history does not show/.exec(line);
      if ((ranges.startsWith("an address") ? 0 : Number(count)) + Number(unknown?.[1] ?? 0) !== seen.length) fail(`"${line}": really ${seen.length}x`);
      const spans = [...ranges.matchAll(/\$([0-9A-F]{4})(?:-\$([0-9A-F]{4}))?/g)].map(([, from, to]) => [parseInt(from, 16), parseInt(to ?? from, 16)]);
      const outside = seen.filter(({ address }) => !spans.some(([from, to]) => address >= from && address <= to));
      if (!unknown && !ranges.includes("...") && outside.length) fail(`"${line}": it also wrote $${hex4(outside[0].address)}`);
      if (!spans.every(([from, to]) => seen.some(({ address }) => address === from) && seen.some(({ address }) => address === to))) fail(`"${line}": a limit was not written`);
      if (values) {
        const named = [...values.matchAll(/\$([0-9A-F]{2})\b/g)].map(([, value]) => parseInt(value, 16));
        const inside = / values /.test(line) ? ({ value }) => value >= named[0] && value <= named[1] : ({ value }) => named.includes(value);
        if (!/not all/.test(line) && !seen.every(inside)) fail(`"${line}": it also stored $${hex2(seen.find((write) => !inside(write)).value)}`);
      }
      continue;
    }
    const kind = /^(chips|single): (.*)$/.exec(line);
    if (!kind) { fail(`a line of an unknown form: ${line}`); continue; }
    for (const [, address, old, value, count] of kind[2].matchAll(/\$([0-9A-F]{4})[^=]*=(?:\$([0-9A-F]{2})->)?(\?|\$[0-9A-F]{2})(?: \((\d+)x\))?/g)) {
      const at = parseInt(address, 16);
      const seen = own.map(({ writes }) => writes[0]).filter((write) => write.address === at);
      if (Number(count ?? 1) !== seen.length) fail(`"${line}": $${address} was written ${seen.length}x`);
      if (value !== "?" && parseInt(value.slice(1), 16) !== (kind[1] === "chips" ? seen.at(-1)?.value : now[at])) fail(`"${line}": $${address} is $${hex2(now[at])}`);
      if (old && parseInt(old, 16) !== before[at]) fail(`"${line}": $${address} was $${hex2(before[at])}`);
    }
  }
}

/** One line for each program: the first difference usually causes the others. */
const firstOfEach = (failures) => failures.filter((text, index) => failures.findIndex((other) => other.split(" ")[1] === text.split(" ")[1]) === index);

test("the analysis of random correct programs, also from a history that is cut, agrees with an independent 6502", { timeout: 120_000 }, () => {
  const failures = [];
  let histories = 0;
  for (const { seed, source, interrupts } of programs()) {
    const r = random(seed ^ 0x5eed);
    const options = { instructions: 500 + r.below(6000), irqEvery: interrupts ? 150 + r.below(700) : 0 };
    const run = runRandom(source, options);
    for (const from of [0, r.below(run.entries.length), r.below(run.entries.length)]) {
      histories += 1;
      const fail = (text) => failures.push(`seed ${seed} from ${from} of ${run.entries.length}: ${text}`);
      const entries = run.entries.slice(from);
      const truth = run.truth.slice(from);
      const whole = from === 0;
      const flow = analyzeFlow(entries, run.memory, whole ? run.initial : undefined);
      checkSteps(flow, truth, whole, fail);
      const { lines } = summarizeWrites(flow, new Map(), { ...(whole ? { before: run.initial } : {}), now: run.memory, loops: 99, chips: 99, single: 99 });
      checkWrites(lines, entries, truth, { before: run.initial, now: run.memory, port: run.memory[1] }, fail);
      const { cpu } = run;
      const result = diagnose({
        view: { registers: { pc: cpu.pc, a: cpu.a, x: cpu.x, y: cpu.y, sp: cpu.sp, p: cpu.status() }, history: entries, memory: run.memory, checkpoints: [] },
        ram: run.memory, io: ioOf(run.memory), symbols: run.symbols, stopped: false, lines: 8, ...(whole ? { complete: true, before: run.initial } : {}),
      });
      for (const fault of result.faults ?? []) fail(`fault: ${fault}`);
      for (const note of result.notes ?? []) if (!ALLOWED_NOTE.test(note)) fail(`note: ${note}`);
    }
  }
  assert.deepEqual([failures.length, ...firstOfEach(failures).slice(0, 12)], [0], `${histories} histories`);
  if (process.env.DEBUGGER_PROGRAMS) console.log(`${histories} histories`);
});

/** The same machine again: the emulator alone decides on it what the trial has to report. */
function copyOf(vice, source, options) {
  const copy = fakeVice(source, options);
  copy.mem.set(vice.mem);
  for (const name of ["a", "x", "y", "sp", "pc", "cycles"]) copy.cpu[name] = vice.cpu[name];
  copy.cpu.setStatus(vice.cpu.status());
  Object.assign(copy.interrupts, vice.interrupts);
  return copy;
}

test("the report of try_run about random programs and routines agrees with an independent 6502", { timeout: 120_000 }, async () => {
  const failures = [];
  const outcomes = {};
  for (const { seed, source, interrupts, subs } of programs()) {
    const r = random(seed ^ 0x7e57);
    const options = { memory: { ...KERNAL, 0x0314: [0x81, 0xea] }, irqEvery: interrupts ? 1500 + r.below(20_000) : 0 };
    const vice = fakeVice(source, options);
    await vice.control.run(1 + r.below(60));
    // On its second stack the program cannot call a routine that uses the same one.
    const sub = subs.length && vice.cpu.sp >= 0x80 && r.chance(0.7) ? r.pick(subs) : undefined;
    const frames = 1 + r.below(sub ? 5 : 3);
    const { cpu, mem } = copyOf(vice, source, options);
    const copy = copyOf(vice, source, options);
    const fail = (text) => failures.push(`seed ${seed} ${sub ?? "start"} for ${frames} frames: ${text}`);
    const address = vice.names.get(sub ?? "start");
    const before = vice.total;
    const report = await runTrial(vice.client, vice.control, REGISTERS, new Map(), { registers: new Map(), writes: [], frames, keep: true, address, ...(sub ? {} : { image: vice.image }) });
    outcomes[report.outcome.replace(/[\d.$].*/, "")] = (outcomes[report.outcome.replace(/[\d.$].*/, "")] ?? 0) + 1;

    const executed = vice.total - before;
    // The call as the emulator sees it: the return address on the stack, or the state after RUN for a program.
    const truth = copy.cpu;
    if (!sub) {
      copy.mem.set([0x2f, 0x37]);
      copy.mem.set(vice.image.bytes, vice.image.address);
    }
    const [stack, back] = sub ? [cpu.sp, cpu.pc - 1] : [0xf8, 0xa473];
    copy.mem.set([back & 0xff, back >> 8], 0xff + stack);
    truth.sp = stack - 2;
    truth.pc = address;
    truth.d = 0;
    if (!sub) truth.i = 0;
    const initial = Uint8Array.from(copy.mem);
    const entries = [];
    const did = [];
    let begin;
    let returned;
    let depth = 0;
    let entered = 0;
    let longest = 0;
    while (entries.length < executed && returned === undefined) {
      if (copy.interrupt()) {
        depth += 1;
        entered = truth.cycles;
      }
      if (depth) longest = Math.max(longest, truth.cycles - entered);
      begin ??= truth.cycles;
      const writes = [];
      const op = copy.mem[truth.pc];
      const last = op === 0x60 && depth === 0 && truth.sp === stack - 2;
      entries.push({ pc: truth.pc });
      truth.bus = (at, value, isWrite) => { if (isWrite) writes.push({ address: at, value }); };
      truth.step();
      truth.bus = undefined;
      // A program with a stack of its own can have another RTS at the same place of the stack.
      if (last && truth.pc === back + 1) returned = truth.cycles - begin;
      did.push({ writes: [0x20, 0x48, 0x08].includes(op) ? [] : writes });
      if (op === 0x40) depth -= 1;
    }
    if (entries.length !== executed) fail(`${executed} instructions, really ${entries.length}`);
    if (report.returned !== (returned !== undefined)) fail(`returned ${report.returned}, really after ${returned} cycles`);
    if (report.cycles !== returned) fail(`cycles ${report.cycles}, really ${returned}`);
    const passed = /^still running after ([\d.]+) frames$/.exec(report.outcome)?.[1];
    if (passed !== undefined && !(Number(passed) >= frames && Number(passed) <= frames + 0.1)) fail(report.outcome);
    if (passed === undefined && report.outcome !== "returned" && !/^ended: it (jumps to itself at|waits)/.test(report.outcome)) fail(report.outcome);
    if (mem.length !== 0x10000) fail("memory");
    checkWrites(report.writes ?? [], entries, did, { before: initial, now: copy.mem, port: copy.mem[1] }, fail);
    for (const fault of report.faults ?? []) fail(`fault: ${fault}`);
    for (const note of report.notes ?? []) {
      const long = /^The IRQ handler .* took .*?([\d.]+) frames\. The main program stands still meanwhile/.exec(note)?.[1];
      if (long === undefined ? !ALLOWED_NOTE.test(note) : long !== (longest / PAL_FRAME).toFixed(1)) fail(`note: ${note}, really ${longest} cycles`);
    }
  }
  assert.deepEqual([failures.length, ...firstOfEach(failures).slice(0, 12)], [0], JSON.stringify(outcomes));
  if (process.env.DEBUGGER_PROGRAMS) console.log(JSON.stringify(outcomes));
});
