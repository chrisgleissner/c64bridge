// CPU history as VICE delivers it, produced by the 6502 emulator of 6502-toolkit. It is an oracle for
// src/debugger that needs no VICE: the emulator, not the code under test, decides what is executed.
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";

/**
 * Assembles `source`, runs `instructions` instructions from its first address and records them.
 * `irqEvery` requests an interrupt every so many instructions; with `irqHeld` the request stays
 * active until the program writes $D019. `memory` sets bytes before the start.
 */
export function record(source, { instructions = 2000, irqEvery = 0, irqHeld = false, memory = {}, start } = {}) {
  const { prg, symbols } = assemblyToPrgDetailed(source);
  const load = prg[0] | (prg[1] << 8);
  const mem = new Uint8Array(0x10000);
  mem[1] = 0x37;
  mem.set(prg.subarray(2), load);
  for (const [address, bytes] of Object.entries(memory)) mem.set(bytes, Number(address));
  let pending = false;
  const cpu = new Cpu6502(mem, { write: (address) => { if (address === 0xd019) pending = false; } });
  cpu.pc = start === undefined ? load : symbols.get(start);
  cpu.sp = 0xf6;
  const entries = [];
  const accesses = [];
  for (let count = 0; count < instructions && !cpu.jammed; count += 1) {
    if (irqEvery && count % irqEvery === irqEvery - 1) pending = true;
    if (pending && cpu.irq() > 0 && !irqHeld) pending = false;
    const bytes = [mem[cpu.pc], mem[(cpu.pc + 1) & 0xffff], mem[(cpu.pc + 2) & 0xffff]];
    entries.push({ pc: cpu.pc, a: cpu.a, x: cpu.x, y: cpu.y, sp: cpu.sp, flags: cpu.status() & 0xef, cycle: BigInt(cpu.cycles), bytes });
    const seen = [];
    cpu.bus = (address, data, isWrite) => seen.push({ address, data, isWrite });
    cpu.step();
    cpu.bus = undefined;
    accesses.push(seen);
  }
  return { entries, accesses, memory: mem, symbols: new Map([...symbols].map(([name, address]) => [address, name])), names: symbols, cpu };
}
