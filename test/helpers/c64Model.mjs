// A small C64 for the tests of the debugger: the 6502 emulator of 6502-toolkit with the VIC raster interrupt, the
// timers of both CIAs, the memory banks of $01 and a few KERNAL routines of our own. It runs a program for some frames
// and returns what c64_debug diagnose reads from VICE, so that a corpus of programs is judged in seconds without VICE.
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";

const PER_LINE = 63;
const LINES = 312;
export const FRAME = PER_LINE * LINES;

/**
 * Our own routines at the addresses of the KERNAL entries that programs and the debugger use. The interrupt changes the
 * zero page as with a key down: without one the KERNAL leaves $F5 and $F6 alone, but clears $C0 each time.
 */
const KERNAL = [
  "*=$e000\n rts",
  "*=$e5cd\nwait: lda $c6\n sta $cc\n sta $0292\n beq wait\n jmp wait",
  "*=$ea31\n inc $a2\n bne scan\n inc $a1\n bne scan\n inc $a0\nscan: ldy #0\n sty $c0\n lda #$40\n sta $cb\n lda #0\n sta $028d\n lda #$81\n sta $f5\n lda #$eb\n sta $f6\n lda $dc01\n jmp $ea7e",
  "*=$ea7e\n lda $dc0d\n pla\n tay\n pla\n tax\n pla\n rti",
  "*=$fe43\n sei\n jmp ($0318)\n pha\n txa\n pha\n tya\n pha\n lda #$7f\n sta $dd0d\n ldy $dd0d\n pla\n tay\n pla\n tax\n pla\n rti",
  "*=$fd15\n rts",
  "*=$fe66\n jsr $fd15\n jmp $e5cd",
  "*=$ff48\n pha\n txa\n pha\n tya\n pha\n tsx\n lda $0104,x\n and #$10\n beq irq\n jmp ($0316)\nirq: jmp ($0314)",
  "*=$ffba\n clc\n rts",
  "*=$ffbd\n clc\n rts",
  "*=$ffd2\n jmp $e000",
  "*=$ffd5\n lda #4\n sec\n rts",
  "*=$fffa\n .word $fe43, $fce2, $ff48",
].map((source) => assemblyToPrgDetailed(source).prg);
const BASIC = assemblyToPrgDetailed("*=$a474\nready: jmp $e5cd").prg;

function timer() {
  return { latch: 0xffff, counter: 0xffff, control: 0 };
}

/** One CIA: both timers count the CPU clock, and the interrupt register clears when it is read. */
function createCia(onStart = {}) {
  const cia = { a: timer(), b: timer(), mask: 0, flags: 0, ...onStart };
  cia.tick = (cycles) => {
    for (const [name, bit] of [["a", 1], ["b", 2]]) {
      const entry = cia[name];
      if (!(entry.control & 1)) continue;
      entry.counter -= cycles;
      if (entry.counter > 0) continue;
      cia.flags |= bit;
      if (entry.control & 8) { entry.control &= ~1; entry.counter = entry.latch; }
      else while (entry.counter <= 0) entry.counter += entry.latch + 1;
    }
  };
  cia.write = (register, value) => {
    const entry = register < 6 ? cia.a : cia.b; // registers 4 and 5 are timer A, 6 and 7 are timer B
    if (register === 4 || register === 6) entry.latch = (entry.latch & 0xff00) | value;
    if (register === 5 || register === 7) {
      entry.latch = (entry.latch & 0xff) | (value << 8);
      if (!(entry.control & 1)) entry.counter = entry.latch;
    }
    if (register === 13) cia.mask = value & 0x80 ? cia.mask | (value & 0x1f) : cia.mask & ~value;
    if (register === 14 || register === 15) {
      const chosen = register === 14 ? cia.a : cia.b;
      if (value & 0x10) chosen.counter = chosen.latch;
      chosen.control = value & ~0x10;
    }
  };
  cia.read = (register) => {
    if (register !== 13) return undefined;
    const value = cia.flags | (cia.flags & cia.mask ? 0x80 : 0);
    cia.flags = 0;
    return value;
  };
  cia.state = () => ({ mask: cia.mask, controlA: cia.a.control, controlB: cia.b.control, latchA: cia.a.latch, latchB: cia.b.latch, pending: cia.flags });
  return cia;
}

/**
 * The machine at the first instruction of `source`, as after SYS. `step` executes one instruction and enters a pending
 * interrupt before it, `read` gives what diagnose() reads, and `joystick` is the active-low byte that $DC00 shows.
 */
export function createC64(source, { instructions = 8192 } = {}) {
  const { prg, symbols } = assemblyToPrgDetailed(source);
  const load = prg[0] | (prg[1] << 8);
  const ram = new Uint8Array(0x10000);
  const io = new Uint8Array(0x1000);
  const rom = new Uint8Array(0x10000);
  for (const part of [...KERNAL, BASIC]) rom.set(part.subarray(2), part[0] | (part[1] << 8));
  ram.fill(0x20, 0x0400, 0x07e8);
  ram.set([0x31, 0xea, 0x66, 0xfe, 0x47, 0xfe], 0x0314);
  ram.set([0x2f, 0x37], 0);
  ram.set(prg.subarray(2), load);
  ram.set([0x73, 0xa4], 0x01f7); // the return address of SYS: BASIC goes on after the program
  io.set([0x1b], 0x11);
  io.set([0xc8, 0x00, 0x15], 0x16);
  io.fill(0xf0, 0x400, 0x800);
  io[0xd00] = 0x03;

  const mem = new Uint8Array(0x10000);
  const cia1 = createCia({ mask: 1, a: { latch: 0x4025, counter: 0x4025, control: 1 } });
  const cia2 = createCia();
  let vicFlags = 0;
  let rasterLine = 0;
  const visible = (address) => {
    const port = ram[1] & 7;
    if (address >= 0xa000 && address < 0xc000) return (port & 3) === 3 ? "rom" : "ram";
    if (address >= 0xe000) return port & 2 ? "rom" : "ram";
    if (address >= 0xd000 && address < 0xe000) return !(port & 3) ? "ram" : port & 4 ? "io" : "rom";
    return "ram";
  };
  const show = (from, to) => { const area = { ram, rom, io: undefined }[visible(from)]; mem.set(area ? area.subarray(from, to) : io, from); };
  const map = () => { show(0xa000, 0xc000); show(0xd000, 0xe000); show(0xe000, 0x10000); };
  mem.set(ram);
  map();

  const hidden = [];
  let banked = false;
  // What a replay of the whole history needs: the memory before the first instruction.
  const start = { ram: Uint8Array.from(ram), rom: Uint8Array.from(rom), io: Uint8Array.from(io), line: 0, cycle: 0 };
  const machine = { joystick: 0xff };
  const cpu = new Cpu6502(mem, {
    read(address) {
      if (address < 0xd000 || address > 0xdfff || visible(address) !== "io") return undefined;
      const register = address & 0xfff;
      if (register === 0x11) return (io[0x11] & 0x7f) | (rasterLine > 255 ? 0x80 : 0);
      if (register === 0x12) return rasterLine & 0xff;
      if (register === 0x19) return vicFlags | (vicFlags & io[0x1a] ? 0xf0 : 0x70);
      if (register >= 0xc00 && register < 0xd00) return cia1.read(register & 15) ?? ((register & 15) === 0 ? machine.joystick : 0xff);
      if (register >= 0xd00 && register < 0xe00) return cia2.read(register & 15) ?? io[register];
      return io[register];
    },
    write(address, value) {
      const area = visible(address);
      if (area === "io" && address >= 0xd000 && address <= 0xdfff) {
        const register = address & 0xfff;
        if (register >= 0xc00 && register < 0xd00) cia1.write(register & 15, value);
        else if (register >= 0xd00 && register < 0xe00) cia2.write(register & 15, value);
        if (register !== 0x19) io[register] = value;
        return;
      }
      ram[address] = value;
      if (area === "rom") hidden.push(address);
      if (address === 1) banked = true;
    },
    // ASL $D019 clears the flags with the first of its two writes, which writes back what it read.
    bus(address, value, isWrite) {
      if (isWrite && address === 0xd019 && visible(address) === "io") vicFlags &= ~value;
    },
  });
  cpu.pc = load;
  cpu.sp = 0xf6;
  cpu.i = 0;
  const history = [];
  const symbolMap = new Map([...symbols].map(([name, address]) => [address, name]));
  const image = { address: load, bytes: prg.subarray(2), entry: load };

  let before = 0;
  let executed = 0;
  let nmiLine = false;
  const step = () => {
    const nmi = (cia2.flags & cia2.mask) !== 0;
    if (nmi && !nmiLine) cpu.nmi();
    else if ((vicFlags & io[0x1a] & 0x0f) || (cia1.flags & cia1.mask)) cpu.irq();
    nmiLine = nmi;
    const { pc, a, x, y, sp } = cpu;
    history.push({ pc, a, x, y, sp, flags: cpu.status() & 0xef, cycle: BigInt(cpu.cycles), bytes: [mem[pc], mem[(pc + 1) & 0xffff], mem[(pc + 2) & 0xffff]] });
    executed += 1;
    if (history.length > instructions + 10_000) history.splice(0, 10_000);
    cpu.step();
    for (const address of hidden.splice(0)) mem[address] = rom[address];
    if (banked) { banked = false; map(); }
    const elapsed = cpu.cycles - before;
    before = cpu.cycles;
    cia1.tick(elapsed);
    cia2.tick(elapsed);
    const now = Math.floor(cpu.cycles / PER_LINE) % LINES;
    const compare = io[0x12] | ((io[0x11] & 0x80) << 1);
    if (now !== rasterLine && now === compare) vicFlags |= 1;
    rasterLine = now;
  };
  const read = () => {
    ram.set(mem.subarray(2, 0x0200), 2); // the stack is written past the hooks
    const seen = Uint8Array.from(io);
    seen[0x11] = (io[0x11] & 0x7f) | (rasterLine > 255 ? 0x80 : 0);
    seen[0x12] = rasterLine & 0xff;
    const memory = Uint8Array.from(mem);
    if (visible(0xd000) === "io") memory.set(seen, 0xd000);
    return {
      view: {
        registers: { pc: cpu.pc, a: cpu.a, x: cpu.x, y: cpu.y, sp: cpu.sp, p: cpu.status() & 0xef, port: ram[1], line: rasterLine, cycle: cpu.cycles % PER_LINE },
        history: history.slice(-instructions), memory, checkpoints: [],
      },
      ram: Uint8Array.from(ram), io: seen,
      chips: { vicMask: io[0x1a] & 0x0f, vicPending: vicFlags, rasterLine: io[0x12] | ((io[0x11] & 0x80) << 1), cia1: cia1.state(), cia2: cia2.state() },
      image, symbols: symbolMap, stopped: false, complete: executed <= instructions, lines: 0, frameCycles: FRAME, start,
    };
  };
  /** A write from outside, as a monitor does it. */
  const poke = (address, bytes) => { ram.set(bytes, address); if (visible(address) === "ram") mem.set(bytes, address); };
  return Object.assign(machine, { cpu, step, read, poke, history, prg, symbols, executed: () => executed, next: () => mem[cpu.pc], beam: () => ({ line: rasterLine, cycle: cpu.cycles % PER_LINE }) });
}

/**
 * Runs `source` from its first address as after SYS. `frames` lists the moments at which the machine is read; the
 * result has one input for diagnose() for each, with the last `instructions` as the history, and the memory at the
 * start in "start".
 */
export function runProgram(source, { frames = [30, 47.3, 61.7], instructions = 8192 } = {}) {
  const machine = createC64(source, { instructions });
  return frames.map((frame) => {
    while (machine.cpu.cycles < frame * FRAME && !machine.cpu.jammed) machine.step();
    return machine.read();
  });
}
