// A VICE monitor stand-in whose CPU really executes (the 6502 emulator of 6502-toolkit), with checkpoints, history,
// registers and memory. It serves the parts of the debugger that control the CPU without a VICE process.
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";

export const REGISTERS = [["A", 0], ["X", 1], ["Y", 2], ["PC", 3], ["SP", 4], ["FL", 5], ["LIN", 53], ["CYC", 54], ["00", 55], ["01", 56]]
  .map(([name, id]) => ({ name, id, bits: name === "PC" ? 16 : 8, size: name === "PC" ? 2 : 1 }));

/** Loads `source` and starts at its first address; `idle` is a loop at $0810 that the program is called from; `standard` is VICE's MachineVideoStandard; `speed` 0.3 is an emulator on a busy computer; `irqEvery` cycles pass between two interrupt requests. */
export function fakeVice(source, { memory = {}, idle = false, history = true, standard = 1, speed = 1, irqEvery = 0 } = {}) {
  const { prg, symbols } = assemblyToPrgDetailed(source);
  const load = prg[0] | (prg[1] << 8);
  const mem = new Uint8Array(0x10000);
  mem[0] = 0x2f;
  mem[1] = 0x37;
  mem[0xdd00] = 0x03; // VIC bank $0000, screen $0400, ROM characters, display on
  mem[0xd018] = 0x15;
  mem[0xd011] = 0x1b;
  mem.set([0x31, 0xea], 0x0314); // the KERNAL's vectors
  mem.set([0x47, 0xfe], 0x0318);
  mem.set(prg.subarray(2), load);
  mem.set([0x4c, 0x10, 0x08], 0x0810);
  mem.set([0x66, 0xfe], 0xfffe); // BRK arrives at the KERNAL's BRK handler address
  for (const [address, bytes] of Object.entries(memory)) mem.set(bytes, Number(address));
  const touched = [];
  const cpu = new Cpu6502(mem);
  cpu.pc = idle ? 0x0810 : load;
  cpu.sp = 0xf6;
  cpu.cycles = 1000;
  const executed = [];
  // The ring buffer of VICE 3.10 (monitor/mon_memmap.c): `stored` instructions since it was last allocated.
  const ring = { lines: 8192, stored: 0 };
  const ringSize = () => Math.max(ring.lines, 10140) * 5 + 1;
  const checkpoints = new Map();
  let next = 1;
  const [lines, cyclesPerLine] = [[312, 63], [263, 65], [262, 64], [312, 65]][standard - 1];
  const beamLine = () => Math.floor(cpu.cycles / cyclesPerLine) % lines;
  const holds = (condition) => {
    const match = /^SP == \$([0-9A-F]+)$/.exec(condition ?? "");
    if (match) return cpu.sp === parseInt(match[1], 16);
    // The raster beam: `( RL >= $0010 ) && ( RL < $0018 )`, or with || across the end of the frame.
    const beam = /^\( RL >= \$([0-9A-F]{4}) \) (&&|\|\|) \( RL < \$([0-9A-F]{4}) \)$/.exec(condition ?? "");
    if (!beam) return true;
    const line = beamLine();
    const [above, below] = [line >= parseInt(beam[1], 16), line < parseInt(beam[3], 16)];
    return beam[2] === "&&" ? above && below : above || below;
  };
  const hits = (kind, address) => [...checkpoints.values()].filter((entry) => entry.operations[kind] && address >= entry.start && address <= entry.end && holds(entry.condition)).map((entry) => entry.id);
  const client = {
    calls: [],
    async registersAvailable() { return REGISTERS; },
    withCiaTimers: (_timers, fn) => fn(),
    async checkpointCreate(options) {
      const id = next++;
      const checkpoint = { id, hitCount: 0, ignoreCount: 0, hasCondition: false, hit: false, ...options };
      checkpoints.set(id, checkpoint);
      return checkpoint;
    },
    async checkpointSetCondition(id, condition) {
      if (condition === "bad") throw new Error("VICE command 0x22 failed");
      checkpoints.get(id).condition = condition;
    },
    async checkpointDelete(id) { checkpoints.delete(id); },
    async checkpointGet(id) { return checkpoints.get(id); },
    async registersGet() {
      const values = { A: cpu.a, X: cpu.x, Y: cpu.y, PC: cpu.pc, SP: cpu.sp, FL: cpu.status() & 0xef, LIN: beamLine(), CYC: cpu.cycles % cyclesPerLine, "00": mem[0], "01": mem[1] };
      return REGISTERS.map(({ id, name, size }) => ({ id, size, value: values[name] }));
    },
    async registersSet(writes) {
      for (const { name, value } of writes) {
        if (name === "FL") cpu.setStatus(value);
        else cpu[name.toLowerCase()] = value;
      }
    },
    async cpuHistoryGet(count) {
      if (!history) throw new Error("VICE command 0x86 failed (0x8f)");
      if (ring.stored % ringSize() === ringSize() - 1) throw new Error("VICE 3.10 hangs: the newest entry is in the last slot of the ring buffer");
      // The count is a uint16_t (monitor_binary.c:1457).
      if ((count & 0xffff) === 0) throw new Error("VICE command 0x86 failed (0x81)");
      return executed.slice(-(count & 0xffff));
    },
    async memGet(start, end) { return Buffer.from(mem.subarray(start, end + 1)); },
    async memGetBank(start, end) { return Buffer.from(mem.subarray(start, end + 1)); },
    async memSet(start, bytes) { mem.set(bytes, start); touched.push(start); },
    async banksAvailable() { return [{ id: 0, name: "cpu" }, { id: 1, name: "ram" }, { id: 3, name: "io" }]; },
    async resourceGet(name) { client.calls.push(name); return { type: "int", value: name === "MonitorChisLines" ? ring.lines : name === "MachineVideoStandard" ? standard : 1 }; },
    async resourceSet(name, value) {
      client.calls.push(`${name}=${value}`);
      if (name !== "MonitorChisLines") return;
      const size = ringSize();
      ring.lines = value;
      if (ringSize() !== size) executed.length = 0;
      ring.stored = 0;
    },
  };
  const chips = new Map();
  let kept;
  // VICE checks the checkpoints on the next instruction again unless one of them has just stopped the CPU before it.
  let checked = false;
  const registers = ["a", "x", "y", "sp", "pc", "cycles", "jammed"];
  let saved;
  let total = 0;
  const interrupts = { next: irqEvery, pending: false };
  const interrupt = () => {
    if (irqEvery && cpu.cycles >= interrupts.next) {
      interrupts.pending = true;
      interrupts.next += irqEvery;
    }
    const taken = interrupts.pending && cpu.irq() > 0;
    if (taken) interrupts.pending = false;
    return taken;
  };
  const control = {
    wasStopped: false,
    calls: [],
    async save() {
      control.calls.push("save");
      saved = { mem: Uint8Array.from(mem), status: cpu.status(), ...Object.fromEntries(registers.map((name) => [name, cpu[name]])) };
    },
    async restore() {
      control.calls.push("restore");
      mem.set(saved.mem);
      for (const name of registers) cpu[name] = saved[name];
      cpu.setStatus(saved.status);
    },
    async wake() {
      control.calls.push("wake");
      const woken = cpu.jammed;
      cpu.jammed = false;
      return woken;
    },
    leaveStopped(stop) { kept = stop ?? {}; },
    async run(timeoutMs) {
      const until = cpu.cycles + timeoutMs * 985 * speed;
      let first = checked;
      checked = true;
      while (!cpu.jammed && cpu.cycles < until) {
        if (interrupt()) first = false;
        const before = first ? [] : hits("execute", cpu.pc);
        if (before.length) return { stopped: true, checkpointIds: before, jammed: false };
        first = false;
        ring.stored += 1;
        total += 1;
        executed.push({ pc: cpu.pc, a: cpu.a, x: cpu.x, y: cpu.y, sp: cpu.sp, flags: cpu.status() & 0xef, cycle: BigInt(cpu.cycles), bytes: [mem[cpu.pc], mem[(cpu.pc + 1) & 0xffff], mem[(cpu.pc + 2) & 0xffff]] });
        for (const [address, read] of chips) mem[address] = read();
        const found = new Set();
        const operand = cpu.pc;
        cpu.bus = (address, data, isWrite) => { if (address < operand || address > operand + 2) for (const id of hits(isWrite ? "store" : "load", address)) found.add(id); };
        cpu.step();
        cpu.bus = undefined;
        if (cpu.jammed) continue;
        if (found.size) return { stopped: true, checkpointIds: [...found], jammed: false };
      }
      // With the default JAMAction the clock runs on at the opcode, no history is recorded, and checkpoints there are hit.
      for (; cpu.jammed && cpu.cycles < until; cpu.cycles += 2) {
        const ids = hits("execute", cpu.pc);
        if (ids.length) return { stopped: true, checkpointIds: ids, jammed: false };
      }
      if (cpu.jammed) return { stopped: true, checkpointIds: [], jammed: true };
      checked = false;
      return { stopped: false, checkpointIds: [], jammed: false };
    },
  };
  return { interrupt, interrupts, live: (address, read) => chips.set(address, read), ring, client, control, cpu, mem, checkpoints, touched, names: symbols, symbols: new Map([...symbols].map(([name, address]) => [address, name])), image: { address: load, bytes: prg.subarray(2), entry: load }, get kept() { return kept; }, get history() { return executed; }, /** All instructions so far. */ get total() { return total; } };
}
