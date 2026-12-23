// The Binary Monitor of a VICE that is the model of the C64: enough of it for a checked run (src/testing/review/runVice.ts)
// without an emulator. The history comes as the bytes that VICE 3.10 sends.
import { createC64 } from "./c64Model.mjs";

const REGISTERS = [["PC", 3, 2], ["A", 0, 1], ["X", 1, 1], ["Y", 2, 1], ["SP", 4, 1], ["FL", 5, 1], ["LIN", 0x35, 2], ["CYC", 0x36, 2]];
/** VICE has the port of the CPU among the registers, but not in the history. */
export const METADATA = [...REGISTERS.map(([name, id, bytes]) => ({ id, name, size: bytes * 8 })), { id: 0x38, name: "01", size: 8 }];
/** One history item of VICE 3.10: length, eight registers of 16 bits, the cycle, the bytes of the instruction. */
const ITEM = 48;

/** CPU History Get as VICE answers it: a header of 12 bytes, the count, the items. */
export function historyFrame(entries) {
  const frame = Buffer.alloc(16 + entries.length * ITEM);
  frame[6] = 0x86;
  frame.writeUInt32LE(entries.length, 12);
  entries.forEach(({ pc, a, x, y, sp, flags, cycle, bytes }, index) => {
    let at = 16 + index * ITEM;
    frame[at] = ITEM - 1;
    frame.writeUInt16LE(REGISTERS.length, at + 1);
    at += 3;
    for (const value of [pc, a, x, y, sp, flags, 0xffff, 0xffff].map((value, register) => [REGISTERS[register][1], value])) {
      frame[at] = 3;
      frame[at + 1] = value[0];
      frame.writeUInt16LE(value[1], at + 2);
      at += 4;
    }
    frame.writeBigUInt64LE(cycle, at);
    frame[at + 8] = 4;
    frame.set([...bytes, 0xff], at + 9);
  });
  return frame;
}

/**
 * `log` collects the inputs; `late(batch)` says when VICE has run one more frame before it takes the commands;
 * with `hits` VICE reports each checkpoint that it stops at; `draw(machine)` gives the 384x272 pixels of a picture, by default one of two colours.
 */
export function reviewMonitor(source, { resources = {}, draw, late, hits = false } = {}) {
  const machine = createC64(source, { instructions: 200_000 });
  const values = new Map(Object.entries({ MonitorChisLines: 8192, VICIIFilter: 1, MachineVideoStandard: 1, JoyPort2Device: 1, JoyPort1Device: 1, ...resources }));
  const log = [];
  /** The reads of the memory; those that are `alone` make VICE and the server wait for each other. */
  const reads = [];
  let handler = () => {};
  let checkpoints = 0;
  /** The CPU stops at these addresses in a batch. */
  const places = new Map();
  /** Checkpoints of a range, without those of the whole memory. */
  let ranges = [];
  /** Checkpoints that stop the CPU only with this stack pointer. */
  const stacks = new Map();
  const placeAt = (pc) => (stacks.has(places.get(pc)) && stacks.get(places.get(pc)) !== machine.cpu.sp ? undefined : places.get(pc)) ?? ranges.find(({ start, end }) => pc >= start && pc <= end)?.id;
  /** The checkpoint that stops the CPU at each BRK. */
  let brk;
  let brkEnabled = true;
  let known = 0;
  let started = false;
  const { history } = machine;
  const io = () => machine.read().io;
  const frameNumber = () => Math.floor(machine.cpu.cycles / 19656);
  const toNextFrame = () => { const frame = frameNumber(); do machine.step(); while (frameNumber() === frame && !machine.cpu.jammed && placeAt(machine.cpu.pc) === undefined && !(brk !== undefined && brkEnabled && machine.next() === 0)); };
  let batches = 0;
  let inBatch = false;
  /** Nothing follows the last exit: VICE then runs on past the end of the frame. */
  let open = false;
  const registers = () => {
    const { cpu } = machine;
    const { line, cycle } = machine.beam();
    return Object.entries({ PC: cpu.pc, A: cpu.a, X: cpu.x, Y: cpu.y, SP: cpu.sp, FL: cpu.status() & 0xef, LIN: line, CYC: cycle, "01": machine.read().view.memory[1] }).map(([name, value]) => ({ id: METADATA.find((register) => register.name === name).id, size: 16, value }));
  };
  const monitor = {
    cpuRunning: false,
    machine, log, values, reads,
    setUnsolicitedHandler(next) { handler = next; },
    decodeCheckpoint: (frame) => ({ id: frame[0], hit: true }),
    memGet: async (from, to) => { open = false; reads.push({ from, to, alone: !inBatch }); const { view } = machine.read(); return Buffer.from(view.memory.subarray(from, to + 1)); },
    async memGetBank(from, to, bank) {
      open = false;
      reads.push({ from, to, bank, alone: !inBatch });
      if (bank === 0) return Buffer.from(machine.read().view.memory.subarray(from, to + 1));
      if (bank !== 1) return Buffer.from(io().subarray(from - 0xd000, to - 0xd000 + 1));
      const { ram } = machine.read();
      // VICE shows the RAM below the CPU port in this bank, which is 0.
      ram.fill(0, 0, 2);
      return Buffer.from(ram.subarray(from, to + 1));
    },
    memSet: async (address, bytes) => { log.push(`write ${address.toString(16)} ${Buffer.from(bytes).toString("hex")}`); if (started) machine.poke(address, bytes); },
    /** VICE takes the commands behind an exit when the next frame begins. */
    batch(fn) { inBatch = true; batches += 1; try { return fn(); } finally { inBatch = false; if (open && started) toNextFrame(); open = false; } },
    banksAvailable: async () => [{ id: 0, name: "cpu" }, { id: 0, name: "default" }, { id: 1, name: "ram" }, { id: 2, name: "rom" }, { id: 3, name: "io" }],
    checkpointCreate: async ({ start, end }) => { checkpoints += 1; if (end > start && start > 0) ranges.push({ start, end, id: checkpoints }); else places.set(start, checkpoints); log.push(`checkpoint ${start.toString(16)}`); return { id: checkpoints }; },
    checkpointDelete: async (id) => { log.push(`delete ${id}`); for (const [start, known] of places) if (known === id) places.delete(start); ranges = ranges.filter((range) => range.id !== id); if (id === brk) brk = undefined; },
    checkpointToggle: async (id, enabled) => { log.push(`${enabled ? "enable" : "disable"} ${id}`); if (id === brk) brkEnabled = enabled; },
    checkpointSetCondition: async (id, condition) => { if (condition === "@cpu:(PC) == $00") { brk = id; places.delete(0); } const stack = /^SP == \$([0-9a-f]+)$/.exec(condition); if (stack) stacks.set(id, parseInt(stack[1], 16)); },
    // The program is typed in and runs to its first instruction, where the model stands already.
    async exitMonitor() {
      open = inBatch;
      // Before the start the machine stands at the BASIC prompt.
      if (inBatch && !started) return;
      if (inBatch && hits) { toNextFrame(); const place = brk !== undefined && brkEnabled && machine.next() === 0 ? brk : placeAt(machine.cpu.pc); if (place !== undefined) handler(0x11, Buffer.from([place])); handler(0x31, { values: registers() }); return; }
      if (inBatch) { toNextFrame(); if (late?.(batches)) toNextFrame(); return; }
      started = true;
      const stop = Buffer.alloc(14);
      stop.writeUInt16LE(machine.cpu.pc, 12);
      setImmediate(() => { handler(0x11, Buffer.from([1])); handler(0x62, stop); });
    },
    joyportSet: async (port, mask) => { log.push(`joy${port} ${mask.toString(16)} at ${Math.floor(machine.cpu.cycles / 19656)}`); if (port === 2) machine.joystick = mask; },
    keyboardFeed: async (text) => { log.push(`keys ${JSON.stringify(text)}`); },
    resourceGet: async (name) => { if (!values.has(name)) throw new Error("no such resource"); return { type: "int", value: values.get(name) }; },
    resourceSet: async (name, value) => { values.set(name, value); if (name === "MonitorChisLines") known = machine.executed(); },
    async displayGet() {
      open = false;
      const pixels = Buffer.alloc(384 * 272, 6);
      if (draw) draw(machine, pixels); else pixels[0] = 1;
      return { bitsPerPixel: 8, debugWidth: 384, debugHeight: 272, pixels };
    },
    undumpSnapshot: async () => 0,
    registersAvailable: async () => METADATA,
    decodeRegisters: ({ values }) => values,
    async registersGet() { open = false; return registers(); },
    async registersSet(writes) { for (const { name, value } of writes) if (name === "FL") machine.cpu.setStatus(value); else machine.cpu[name.toLowerCase()] = value; },
    // A JAM ends the step without a stop; a BRK stops at the checkpoint in the KERNAL.
    async stepInstructions(count) {
      for (let index = 0; index < count; index += 1) {
        if (machine.cpu.jammed) return false;
        machine.step();
      }
      return true;
    },
    cpuHistoryFrame: async (count) => { open = false; return historyFrame(history.slice(Math.max(0, history.length - Math.min(count, machine.executed() - known)))); },
  };
  return monitor;
}
