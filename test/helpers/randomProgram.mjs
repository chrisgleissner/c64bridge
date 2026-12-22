// Random valid 6502 programs and a run of them on an independent emulator that notes everything that the debugger later
// has to say about them: each access, the interrupts, and memory at the end. The programs are correct by construction:
// each statement of the generator is an idiom that real programs use, and no variable has two owners.
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";

/** Mulberry32: the same seed gives the same programs on every computer. */
export function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, chance: (p) => next() < p, pick: (list) => list[below(list.length)] };
}

/** `{ source, subs, interrupts }`: `subs` are labels of routines that return, `interrupts` is undefined, "ram" ($FFFE) or "kernal" ($0314). */
export function randomProgram(seed) {
  const r = random(seed);
  let unique = 0;
  let zeroPage = 2;
  let page = 0x40;
  const data = [];
  const label = (name = "l") => `${name}${unique++}`;
  const byte = () => r.below(256);
  const variable = () => {
    if (r.chance(0.5) && zeroPage < 0x4e) return `$${(zeroPage++).toString(16).padStart(2, "0")}`;
    const name = label("v");
    data.push(`${name}: .byte ${byte()}`);
    return name;
  };
  const pointer = () => {
    zeroPage += 2;
    return `$${(zeroPage - 2).toString(16).padStart(2, "0")}`;
  };
  const high = (name) => `$${(parseInt(name.slice(1), 16) + 1).toString(16).padStart(2, "0")}`;
  const buffer = (pages = 1) => {
    page += pages;
    return `$${((page - pages) * 256).toString(16)}`;
  };
  const interrupts = r.pick([undefined, "ram", "kernal"]);

  /** Uses A and the flags only. */
  const simple = (depth = 0) => {
    const v = variable();
    const all = [
      () => [`lda #${byte()}`, `sta ${v}`],
      () => [`${r.pick(["inc", "dec", "asl", "lsr", "rol", "ror"])} ${v}`],
      () => [`lda ${v}`, "clc", `adc #${byte()}`, `sta ${v}`],
      () => [`lda ${v}`, `${r.pick(["eor", "ora", "and"])} #${byte()}`, `sta ${v}`],
      () => ["sed", `lda ${v}`, r.pick(["clc", "sec"]), `${r.pick(["adc", "sbc"])} #$${r.below(10)}${r.below(10)}`, `sta ${v}`, "cld"],
      () => [`${r.pick(["inc", "dec"])} $d020`, `lda #${byte()}`, "sta $d021"],
      () => { const op = label("op"); return [`lda ${v}`, `sta ${op}+1`, `${op}: lda #0`, "sta $d022"]; },
      () => { const skip = label("s"); return [`lda ${v}`, `cmp #${byte()}`, `${r.pick(["bcc", "bcs", "bne", "beq", "bmi", "bpl"])} ${skip}`, `inc ${v}`, `${skip}:`]; },
      ...(depth > 1 ? [] : [
        () => ["pha", ...simple(depth + 1), "pla"],
        () => ["php", "sei", ...simple(depth + 1), "plp"],
      ]),
    ];
    return r.pick(all)();
  };
  const body = () => Array.from({ length: r.below(3) }, () => simple()).flat();

  const routines = [];
  const compound = (level, nested = false) => {
    const again = label("again");
    const all = [
      () => {
        const [from, to] = [buffer(), buffer()];
        const count = 1 + r.below(255);
        return r.chance(0.5)
          ? [`ldx #${count}`, `${again}: lda ${from}-1,x`, `sta ${to}-1,x`, ...body(), "dex", `bne ${again}`]
          : ["ldy #0", `${again}: lda ${from},y`, `sta ${to},y`, ...body(), "iny", `cpy #${count}`, `bne ${again}`];
      },
      () => {
        const p = pointer();
        const pages = 1 + r.below(3);
        const to = buffer(pages);
        const count = variable();
        return [`lda #<${to}`, `sta ${p}`, `lda #>${to}`, `sta ${high(p)}`, `lda #${pages}`, `sta ${count}`, "ldy #0", `lda #${byte()}`,
          `${again}: sta (${p}),y`, "iny", `bne ${again}`, `inc ${high(p)}`, `dec ${count}`, `bne ${again}`];
      },
      () => {
        const p = pointer();
        const to = buffer();
        const skip = label("s");
        return [`lda #<${to}`, `sta ${p}`, `lda #>${to}`, `sta ${high(p)}`, "ldy #0", `${again}: lda #${byte()}`, `sta (${p}),y`, `inc ${p}`, `bne ${skip}`, `inc ${high(p)}`,
          `${skip}: lda ${p}`, `cmp #${1 + r.below(200)}`, `bne ${again}`];
      },
      () => {
        const p = pointer();
        const to = buffer();
        return [`lda #<${to}`, `sta ${p}`, `lda #>${to}`, `sta ${high(p)}`, `ldx #${p}`, "lda #7", "sta ($00,x)", "ldx #0", `lda (${p},x)`, `sta ${variable()}`];
      },
      () => {
        const count = variable();
        return [`lda #${1 + r.below(6)}`, `sta ${count}`, `${again}: ${body().join("\n ") || "nop"}`, ...(nested ? [] : compound(level, true)), `dec ${count}`, `bne ${again}`];
      },
      // Bytes on the stack as an argument.
      () => {
        const name = label("arg");
        routines.push([name, ["tsx", "lda $0103,x", `sta ${variable()}`, ...body(), "rts"], true]);
        return [`lda #${byte()}`, "pha", `jsr ${name}`, "pla"];
      },
      // An argument behind the JSR.
      () => {
        const name = label("inline");
        const p = pointer();
        routines.push([name, ["pla", `sta ${p}`, "pla", `sta ${high(p)}`, "ldy #1", `lda (${p}),y`, `sta ${variable()}`, "clc", `lda ${p}`, "adc #1", `sta ${p}`, `lda ${high(p)}`, "adc #0", "pha", `lda ${p}`, "pha", "rts"], true]);
        return [`jsr ${name}`, `.byte ${byte()}`];
      },
      // A jump through the stack.
      () => { const there = label("there"); return [`lda #>(${there}-1)`, "pha", `lda #<(${there}-1)`, "pha", "rts", `${there}: ${body().join("\n ") || "nop"}`]; },
      // A second stack, in a place of its own for each level, because the levels are active at the same time.
      () => { const saved = variable(); return ["tsx", `stx ${saved}`, `ldx #$${((3 - level) * 0x20 + 0x18 + r.below(8)).toString(16)}`, "txs", `lda #${byte()}`, "pha", ...simple(), "pla", ...(level < 2 ? call(level + 1, true) : []), `ldx ${saved}`, "txs"]; },
      ...(level < 3 ? [() => call(level + 1), () => call(level + 1)] : []),
    ];
    return r.pick(all)();
  };
  const subs = [];
  // `whole`: not one that leaves two levels, because the return address of the second level is on another stack.
  const call = (level, whole = false) => {
    const known = subs.filter((sub) => sub.level === level && !(whole && sub.drops));
    if (known.length && r.chance(0.4)) return [`jsr ${r.pick(known).name}`];
    const name = label("sub");
    const lines = [...compound(level), ...body()];
    // Leaves two levels at once.
    const drops = level > 1 && !whole && r.chance(0.15);
    if (drops) {
      const drop = label("drop");
      const v = variable();
      lines.push(`lda ${v}`, `cmp #${byte()}`, `bcc ${drop}`, "rts", `${drop}: pla`, "pla", "rts");
    } else lines.push("rts");
    subs.push({ name, level, lines, drops });
    return [`jsr ${name}`];
  };

  const loop = Array.from({ length: 1 + r.below(4) }, () => compound(0)).flat();
  const ends = r.chance(0.2);
  const ticks = variable();
  const waits = interrupts !== undefined && !ends && r.chance(0.5);
  const seen = variable();
  const handler = !interrupts ? [] : [
    "irq:", ...(interrupts === "ram" ? ["pha", "txa", "pha", "tya", "pha"] : []), "cld", `inc ${ticks}`, ...simple(), ...(r.chance(0.3) ? compound(3) : []), "lda #1", "sta $d019",
    ...(interrupts === "ram" ? ["pla", "tay", "pla", "tax", "pla", "rti"] : ["jmp $ea81"]),
  ];
  const vector = interrupts === "ram" ? "$fffe" : "$0314";
  const source = [
    "*=$c000", "start: sei", ...(r.chance(0.3) ? ["cld", "ldx #$ff", "txs"] : []),
    ...(interrupts ? [...(interrupts === "ram" ? ["lda #$35", "sta $01"] : []), "lda #<irq", `sta ${vector}`, "lda #>irq", `sta ${vector}+1`, "cli"] : []),
    `main: ${loop.join("\n ")}`,
    ...(waits ? [`lda ${ticks}`, `sta ${seen}`, `wait: lda ${ticks}`, `cmp ${seen}`, "beq wait"] : []),
    ends ? "halt: jmp halt" : "jmp main",
    ...handler,
    ...subs.flatMap(({ name, lines }) => [`${name}: ${lines.join("\n ")}`]), ...routines.flatMap(([name, lines]) => [`${name}: ${lines.join("\n ")}`]), ...data,
  ].map((line) => (/^[\w]+:|^\*/.test(line) ? line : ` ${line}`)).join("\n");
  return { source, interrupts, subs: subs.filter(({ drops }) => !drops).map(({ name }) => name), pages: page };
}

/** The parts of the KERNAL that an interrupt passes. */
export const KERNAL = {
  0xff48: [0x48, 0x8a, 0x48, 0x98, 0x48, 0xba, 0xbd, 0x04, 0x01, 0x29, 0x10, 0xf0, 0x03, 0x6c, 0x16, 0x03, 0x6c, 0x14, 0x03],
  0xea81: [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x40],
  0xfffe: [0x48, 0xff],
};

/** The memory with the program, and its symbols. */
export function loadProgram(source) {
  const { prg, symbols } = assemblyToPrgDetailed(source);
  const memory = new Uint8Array(0x10000);
  memory[0] = 0x2f;
  memory[1] = 0x37;
  memory.set([0x31, 0xea], 0x0314);
  for (const [address, bytes] of Object.entries(KERNAL)) memory.set(bytes, Number(address));
  memory.set(prg.subarray(2), prg[0] | (prg[1] << 8));
  return { memory, symbols, names: new Map([...symbols].map(([name, address]) => [address, name])), prg };
}

/**
 * Runs `instructions` instructions; every `irqEvery` of them an interrupt is requested. `truth[i]` is what instruction i did:
 * `reads` and `writes` on the bus without those of the opcode, and `depth`, the interrupts that it ran in.
 */
export function runRandom(source, { instructions, irqEvery = 0 }) {
  const { memory, symbols, names } = loadProgram(source);
  const initial = Uint8Array.from(memory);
  const cpu = new Cpu6502(memory);
  cpu.pc = symbols.get("start");
  cpu.sp = 0xf6;
  const entries = [];
  const truth = [];
  let depth = 0;
  let pending = false;
  let entered = [];
  for (let index = 0; index < instructions && !cpu.jammed; index += 1) {
    if (irqEvery && index % irqEvery === irqEvery - 1) pending = true;
    if (pending && cpu.irq() > 0) {
      pending = false;
      depth += 1;
      entered.push(index);
    }
    const { pc } = cpu;
    const bytes = [memory[pc], memory[(pc + 1) & 0xffff], memory[(pc + 2) & 0xffff]];
    entries.push({ pc, a: cpu.a, x: cpu.x, y: cpu.y, sp: cpu.sp, flags: cpu.status() & 0xef, cycle: BigInt(cpu.cycles), bytes });
    const accesses = [];
    cpu.bus = (address, value, isWrite) => accesses.push({ address, value, isWrite });
    const start = cpu.cycles;
    cpu.step();
    cpu.bus = undefined;
    truth.push({ accesses, writes: accesses.filter(({ isWrite }) => isWrite), depth, cycles: cpu.cycles - start });
    if (bytes[0] === 0x40) depth -= 1;
  }
  return { entries, truth, memory, initial, symbols: names, names: symbols, cpu, entered };
}
