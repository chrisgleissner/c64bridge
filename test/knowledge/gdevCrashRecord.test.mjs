// data/gamedev/crash-record.md: the fixture listing of the document is executed on the sidsource 6502 model with the
// KERNAL interrupt entries (bytes checked against the KERNAL-03 and KERNAL-02 images), and the c64_debug diagnose
// statements are compared with the tool through the mock backends.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { assemble64tass, skipOrFail64tass } from "./gdevSupport.mjs";
import { spawnSync } from "node:child_process";
import { gateRom } from "../helpers/knowledgeVice.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { Cpu6502 } from "../../node_modules/sidsource/dist/sidSourceEmulator.js";
import { CRASH_RECORD_SIZE, decodeCrashRecord, diagnoseRecordedCrash } from "../../src/testing/crashDiagnosis.js";
import { debugModuleGroup } from "../../src/tools/debug.js";
import { setViceSymbols } from "../../src/tools/translation/symbolRegistry.js";
import { context, withMocks } from "../helpers/gd2Mocks.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const doc = read("data/gamedev/crash-record.md");

/** The listing under "## Fixture". */
export function fixtureOf(markdown) {
  const m = /## Fixture[\s\S]*?```\n([\s\S]*?)\n```/.exec(markdown);
  if (!m) throw new Error("no fixture block");
  return `${m[1]}\n`;
}

const source = fixtureOf(doc);
const { prg, symbols } = assemblyToPrgDetailed(source);
const sym = (name) => {
  const v = symbols.get(name);
  assert.ok(v !== undefined, `label ${name}`);
  return v;
};
const RECORD = sym("crash_record");

// KERNAL entries: IRQ/BRK at $FF48 (checked below against the ROM images), NMI at $FE43, and the end of the IRQ routine at $EA31
// reduced to the register restore of $EA81 (the clock and keyboard work is irrelevant here).
const KERNAL_IRQ = [0x48, 0x8a, 0x48, 0x98, 0x48, 0xba, 0xbd, 0x04, 0x01, 0x29, 0x10, 0xf0, 0x03, 0x6c, 0x16, 0x03, 0x6c, 0x14, 0x03];
const KERNAL_NMI = [0x78, 0x6c, 0x18, 0x03];
const RESTORE = [0x68, 0xa8, 0x68, 0xaa, 0x68, 0x40];

const status = (cpu, b = false) => (cpu.n << 7) | (cpu.v << 6) | 0x20 | (b ? 0x10 : 0) | (cpu.d << 3) | (cpu.i << 2) | (cpu.z << 1) | cpu.c;

function machine({ fill = 0x00 } = {}) {
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0xc000);
  mem.fill(fill, RECORD, RECORD + 16);
  mem.set(KERNAL_IRQ, 0xff48);
  mem.set(KERNAL_NMI, 0xfe43);
  mem.set(RESTORE, 0xea31);
  mem.set([0x48, 0xff, 0x43, 0xfe, 0x48, 0xff], 0xfffa); // NMI, reset (unused), IRQ vectors: low, high pairs
  mem[0xfffa] = 0x43; mem[0xfffb] = 0xfe; mem[0xfffe] = 0x48; mem[0xffff] = 0xff;
  mem[1] = 0x37;
  const cpu = new Cpu6502(mem, { read: () => undefined, write: () => {} });
  const push = (value) => { mem[0x100 + cpu.sp] = value; cpu.sp = (cpu.sp - 1) & 0xff; };
  const interrupt = (vector, b = false) => {
    push(cpu.pc >> 8); push(cpu.pc & 0xff); push(status(cpu, b));
    cpu.i = 1;
    cpu.pc = mem[vector] | (mem[vector + 1] << 8);
  };
  const runUntil = (pc, limit = 100_000) => {
    let steps = 0;
    while (cpu.pc !== pc && steps < limit) { cpu.step(); steps += 1; }
    assert.equal(cpu.pc, pc, `pc $${pc.toString(16)} not reached (at $${cpu.pc.toString(16)})`);
  };
  cpu.pc = sym("start");
  cpu.sp = 0xff;
  return { mem, cpu, interrupt, runUntil, irq: () => interrupt(0xfffe), nmi: () => interrupt(0xfffa), record: () => [...mem.subarray(RECORD, RECORD + 16)] };
}

/** Runs the start code until the main loop is entered. */
function started(options) {
  const m = machine(options);
  m.runUntil(sym("main"));
  return m;
}

knowledgeTest(["GDEV-566", "GDEV-567"], "the KERNAL IRQ entry sends BRK through $0316 and the NMI entry jumps through $0318 (KERNAL-03 and KERNAL-02 bytes)", (t) => {
  const facts = JSON.parse(read("test/fixtures/knowledge/rom-facts.json"));
  for (const code of ["KERNAL-03", "KERNAL-02"]) {
    // gateRom: a missing image skips the test (fails under KNOWLEDGE_VICE=1) instead of passing on the fixture alone.
    const file = gateRom(t, `C64/${facts.sources[code].file}`);
    if (!file) return;
    const rom = fs.readFileSync(file);
    assert.equal(crypto.createHash("sha256").update(rom).digest("hex"), facts.sources[code].sha256);
    const at = (a, n) => [...rom.subarray(a - 0xe000, a - 0xe000 + n)];
    assert.deepEqual(at(0xff48, KERNAL_IRQ.length), KERNAL_IRQ, `${code} $FF48`);
    assert.deepEqual(at(0xfe43, KERNAL_NMI.length), KERNAL_NMI, `${code} $FE43`);
  }
  // The hardware vectors of both images point at these entries (fixture extracted from the images).
  for (const code of ["KERNAL-03", "KERNAL-02"]) {
    assert.equal(facts.kernal[code].hardwareVectors.irq, "$FF48", `${code} IRQ vector`);
    assert.equal(facts.kernal[code].hardwareVectors.nmi, "$FE43", `${code} NMI vector`);
  }
  // KERNAL_IRQ: PHA TXA PHA TYA PHA TSX LDA $0104,X AND #$10 BEQ +3 JMP ($0316) JMP ($0314)
  assert.deepEqual(KERNAL_IRQ.slice(5, 13), [0xba, 0xbd, 0x04, 0x01, 0x29, 0x10, 0xf0, 0x03]);
  assert.deepEqual(KERNAL_IRQ.slice(13, 16), [0x6c, 0x16, 0x03], "B flag set: through $0316");
  assert.deepEqual(KERNAL_IRQ.slice(16), [0x6c, 0x14, 0x03], "otherwise through $0314");
  assert.deepEqual(KERNAL_NMI.slice(1), [0x6c, 0x18, 0x03], "NMI through $0318");
});

knowledgeTest(["GDEV-578", "GDEV-577"], "the fixture exports crash_record $CFF0, th_frame $CFE0, cr_heartbeat $CFE2, demo_mode $CFE5 and starts at $C000", () => {
  assert.equal(RECORD, 0xcff0);
  assert.equal(sym("th_frame"), 0xcfe0);
  assert.equal(sym("cr_heartbeat"), 0xcfe2);
  assert.equal(sym("demo_mode"), 0xcfe5);
  assert.equal(prg[0] | (prg[1] << 8), 0xc000);
  assert.ok(sym("crash_brk") > 0xc000);
  assert.equal(CRASH_RECORD_SIZE, 16);
});

knowledgeTest(["GDEV-557", "GDEV-558", "GDEV-559", "GDEV-560", "GDEV-561", "GDEV-562", "GDEV-563", "GDEV-564", "GDEV-565", "GDEV-566", "GDEV-570"], "a BRK fills the 16-byte block: magic, reason 1, A, X, Y, SP before, P, address of the BRK opcode, $01, th_frame, three zero bytes; start does not clear it", () => {
  const m = started({ fill: 0xaa });
  assert.deepEqual(m.record(), new Array(16).fill(0xaa), "start does not touch the block");
  m.mem[sym("th_frame")] = 0x02;
  m.mem[sym("th_frame") + 1] = 0x01;
  m.cpu.x = 0x34;
  m.cpu.y = 0x56;
  m.mem[sym("demo_mode")] = 1;
  m.runUntil(sym("crash_brk"));
  const spBefore = m.cpu.sp;
  m.cpu.step(); // BRK
  m.runUntil(sym("brk_handler"));
  const s = (n) => m.mem[0x100 + m.cpu.sp + n];
  assert.deepEqual([s(1), s(2), s(3)], [0x56, 0x34, 1], "stack from the top: Y, X, A");
  const pushedP = s(4);
  assert.equal(pushedP & 0x10, 0x10, "the break flag is set in the pushed P");
  assert.equal(s(5) | (s(6) << 8), sym("crash_brk") + 2, "the pushed PC is the BRK address plus 2");
  m.runUntil(sym("halt"));
  assert.deepEqual(m.record(), [0xc6, 0x52, 1, 1, 0x34, 0x56, spBefore, pushedP, sym("crash_brk") & 0xff, sym("crash_brk") >> 8, 0x37, 0x02, 0x01, 0, 0, 0]);
  assert.equal(m.cpu.i, 1, "sei before the halt loop");
  // The decoder of the tool reads the same block.
  assert.deepEqual(decodeCrashRecord(Uint8Array.from(m.record())), {
    reason: 1, reasonName: "BRK", a: 1, x: 0x34, y: 0x56, sp: spBefore, p: pushedP, pc: sym("crash_brk"), port01: 0x37, frame: 0x0102,
  });
  // Negative case: a record whose magic bytes are swapped is not decoded.
  assert.equal(decodeCrashRecord(Uint8Array.from([0x52, 0xc6, ...m.record().slice(2)])), undefined);
});

knowledgeTest(["GDEV-567", "GDEV-559", "GDEV-560", "GDEV-561", "GDEV-562", "GDEV-558"], "an NMI records A, X, Y live, SP before the interrupt, P and the interrupted address with reason 2", () => {
  const m = started();
  m.cpu.x = 0x77;
  m.cpu.y = 0x88;
  for (let i = 0; i < 7; i += 1) m.cpu.step(); // somewhere in the main loop
  const before = { a: m.cpu.a, pc: m.cpu.pc, sp: m.cpu.sp, p: status(m.cpu) };
  m.nmi();
  m.runUntil(sym("nmi_handler"));
  const s = (n) => m.mem[0x100 + m.cpu.sp + n];
  assert.deepEqual([m.cpu.a, m.cpu.x, m.cpu.y], [before.a, 0x77, 0x88], "A, X and Y are live in the handler");
  assert.deepEqual([s(1), s(2) | (s(3) << 8)], [before.p, before.pc], "stack from the top: P, PC low, PC high");
  m.runUntil(sym("halt"));
  const r = m.record();
  assert.deepEqual(r.slice(0, 10), [0xc6, 0x52, 2, before.a, 0x77, 0x88, before.sp, before.p, before.pc & 0xff, before.pc >> 8]);
});

/** Delivers one frame interrupt and runs until the main loop continues or the handler halts. */
function frameInterrupt(m) {
  m.irq();
  let steps = 0;
  const back = () => m.cpu.pc >= sym("main") && m.cpu.pc <= sym("main") + 0x10 && m.cpu.i === 0;
  while (!back() && m.cpu.pc !== sym("halt") && steps < 3000) { m.cpu.step(); steps += 1; }
  assert.ok(back() || m.cpu.pc === sym("halt"), `IRQ did not return (pc $${m.cpu.pc.toString(16)})`);
}

knowledgeTest(["GDEV-568", "GDEV-562", "GDEV-558"], "the watchdog records reason 3 with the interrupted address after 100 frames without a heartbeat, and never while the heartbeat runs", () => {
  const stalled = started();
  stalled.mem[sym("demo_mode")] = 3;
  let frames = 0;
  while (stalled.cpu.pc !== sym("halt") && frames < 300) {
    for (let i = 0; i < 20; i += 1) stalled.cpu.step();
    frameInterrupt(stalled);
    frames += 1;
  }
  const r = stalled.record();
  assert.equal(r[2], 3);
  assert.ok(frames >= 100 && frames <= 102, `fired after ${frames} frames`);
  const pc = r[8] | (r[9] << 8);
  assert.ok(pc >= sym("main") && pc <= sym("main") + 6, `interrupted address $${pc.toString(16)} is in the main loop`);
  assert.equal(r[11] | (r[12] << 8), frames, "th_frame counts the frame interrupts");

  const alive = started();
  for (let f = 0; f < 300; f += 1) {
    for (let i = 0; i < 25; i += 1) alive.cpu.step();
    frameInterrupt(alive);
  }
  assert.deepEqual(alive.record(), new Array(16).fill(0), "no record while the main loop increments cr_heartbeat");
});

knowledgeTest(["GDEV-569"], "sei does not mask an NMI: an NMI after the halt rewrites the record with reason 2", () => {
  const m = started();
  m.mem[sym("demo_mode")] = 1;
  m.runUntil(sym("crash_brk"));
  m.cpu.step();
  m.runUntil(sym("halt"));
  assert.equal(m.record()[2], 1);
  assert.equal(m.cpu.i, 1);
  m.nmi(); // the interrupt model ignores the I flag, as the 6510 does for NMI
  m.runUntil(sym("halt"));
  assert.equal(m.record()[2], 2, "the BRK record is overwritten");
});

// ---------------------------------------------------------------------------------------------- the tool
const RECORD_BYTES = [0xc6, 0x52, 1, 0x12, 0x34, 0x56, 0xf3, 0x21, 0xab, 0xc0, 0x37, 0x02, 0x01, 0, 0, 0];

async function diagnoseWith(backend, args, bytes = RECORD_BYTES, at = 0xcff0) {
  let result;
  await withMocks("c64u", async (client, _vice, c64u) => {
    c64u.state.memory.set(bytes, at);
    c64u.state.memory.set([0x4c, 0xab, 0xc0], 0xc0ab);
    setViceSymbols([["main", 0xc000]]);
    result = await debugModuleGroup.invoke("c64_debug", { op: "diagnose", ...args }, context(client, backend));
  });
  return result;
}

knowledgeTest(["GDEV-554"], "diagnose accepts a block below $D000 or at $E000 and above, and rejects one that touches $D000-$DFFF or leaves fewer than 16 bytes below $10000", async () => {
  for (const address of ["$0400", "$CFF0", "$E000", "$FFF0"]) {
    const ok = await diagnoseWith("c64u", { crashRecord: address });
    assert.equal(ok.isError, undefined, `${address}: ${JSON.stringify(ok.content)}`);
  }
  for (const address of ["$D000", "$D800", "$DFFF", "$CFF8", "$FFF1", "$FFFF"]) {
    const bad = await diagnoseWith("c64u", { crashRecord: address });
    assert.equal(bad.isError, true, address);
  }
});

knowledgeTest(["GDEV-572"], "diagnose takes stackDepth from 2 to 64 (default 16) and codeRange with start and end", async () => {
  for (const stackDepth of [2, 16, 64]) assert.equal((await diagnoseWith("c64u", { crashRecord: "$CFF0", stackDepth })).isError, undefined, `stackDepth ${stackDepth}`);
  for (const stackDepth of [1, 65]) assert.equal((await diagnoseWith("c64u", { crashRecord: "$CFF0", stackDepth })).isError, true, `stackDepth ${stackDepth}`);
  const outside = await diagnoseWith("c64u", { crashRecord: "$CFF0", codeRange: { start: "$0801", end: "$0900" } });
  assert.equal(outside.structuredContent.data.verdict, "pc_outside_code");
  const inside = await diagnoseWith("c64u", { crashRecord: "$CFF0", codeRange: { start: "$C000", end: "$CFFF" } });
  assert.equal(inside.structuredContent.data.verdict, "recorded_crash");
});

knowledgeTest(["GDEV-573", "GDEV-574"], "the hardware verdicts are recorded_crash, no_record, jam, pc_outside_code and stack_low; stuck_pc and running do not occur", () => {
  const memory = new Uint8Array(0x10000);
  const verdict = (bytes, extra = {}, patch = () => {}) => {
    const mem = new Uint8Array(memory);
    patch(mem);
    return diagnoseRecordedCrash({ record: decodeCrashRecord(Uint8Array.from(bytes)), memory: mem, stackDepth: 8, ...extra }).verdict;
  };
  const record = (patch) => { const b = [...RECORD_BYTES]; patch(b); return b; };
  assert.equal(verdict(RECORD_BYTES), "recorded_crash");
  assert.equal(verdict(RECORD_BYTES, {}, (mem) => { mem[0xc0ab] = 0x02; }), "jam");
  assert.equal(verdict(RECORD_BYTES, { codeRange: { start: 0x0801, end: 0x0fff } }), "pc_outside_code");
  assert.equal(verdict(record((b) => { b[6] = 0x08; })), "stack_low");
  // A record with the PC at a wait loop and reason 3 is still recorded_crash, never stuck_pc.
  assert.equal(verdict(record((b) => { b[2] = 3; })), "recorded_crash");
  // The tool returns no_record for missing magic and for reason 0.
  assert.equal(decodeCrashRecord(Uint8Array.from(new Array(16).fill(0))), undefined);
  assert.equal(decodeCrashRecord(Uint8Array.from(record((b) => { b[2] = 0; })))?.reasonName, "none");
  assert.match(doc, /`stuck_pc` and `running` are VICE verdicts/);
});

knowledgeTest(["GDEV-552", "GDEV-576"], "diagnose on c64u reads memory in two parts around $D000-$DFFF and resumes the machine", async () => {
  const reads = [];
  await withMocks("c64u", async (client, _vice, c64u) => {
    c64u.state.memory.set(RECORD_BYTES, 0xcff0);
    setViceSymbols([["crash_record", 0xcff0]]);
    const spy = new Proxy(client, {
      get(target, key) {
        if (key === "readMemoryRaw") return (address, length, facade) => { reads.push([address, address + length]); return target.readMemoryRaw(address, length, facade); };
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = await debugModuleGroup.invoke("c64_debug", { op: "diagnose" }, context(spy, "c64u"));
    assert.equal(result.structuredContent.data.verdict, "recorded_crash");
    assert.equal(c64u.state.paused, false, "the machine runs again");
  });
  assert.deepEqual(reads, [[0, 0xd000], [0xe000, 0x10000]]);
});

knowledgeTest(["GDEV-555"], "the KERNAL RAM test at reset clears $0002-$0101 and $0200-$03FF and restores the bytes it tests above them", (t) => {
  const facts = JSON.parse(read("test/fixtures/knowledge/rom-facts.json"));
  // gateRom checks the registered SHA-256 and fails under KNOWLEDGE_VICE=1 instead of skipping.
  const file = gateRom(t, `C64/${facts.sources["KERNAL-03"].file}`);
  if (!file) return;
  const rom = fs.readFileSync(file);
  const bytes = [...rom.subarray(0xfd50 - 0xe000, 0xfd50 - 0xe000 + 0x4b)];
  // RAMTAS: LDA #0 TAY; loop: STA $0002,Y STA $0200,Y STA $0300,Y INY BNE loop
  assert.deepEqual(bytes.slice(0, 15), [0xa9, 0x00, 0xa8, 0x99, 0x02, 0x00, 0x99, 0x00, 0x02, 0x99, 0x00, 0x03, 0xc8, 0xd0, 0xf4]);
  // The memory test: LDA ($C1),Y TAX ... TXA STA ($C1),Y: the tested byte is restored.
  const test = bytes.slice(25);
  const restore = [0x8a, 0x91, 0xc1];
  assert.ok(test.some((_, i) => restore.every((b, k) => test[i + k] === b)), "TXA STA ($C1),Y restores the tested byte");
  // The $0002,Y store covers $0002-$0101 (Y = 0..255), $0200,Y and $0300,Y cover $0200-$03FF.
  assert.equal(0x0002 + 255, 0x0101);
  assert.equal(0x0300 + 255, 0x03ff);
});

knowledgeTest(["GDEV-709"], "the reset path calls CINT, which fills the 25 lines of 40 bytes of the screen at $0288 (default $0400-$07E7) with spaces", (t) => {
  const facts = JSON.parse(read("test/fixtures/knowledge/rom-facts.json"));
  const file = gateRom(t, `C64/${facts.sources["KERNAL-03"].file}`);
  if (!file) return;
  const rom = fs.readFileSync(file);
  const at = (addr, n) => [...rom.subarray(addr - 0xe000, addr - 0xe000 + n)];
  // Reset $FCE2: ... JSR $FDA3 (IOINIT), JSR $FD50 (RAMTAS), JSR $FD15 (RESTOR), JSR $FF5B (CINT).
  assert.deepEqual(at(0xfcf2, 12), [0x20, 0xa3, 0xfd, 0x20, 0x50, 0xfd, 0x20, 0x15, 0xfd, 0x20, 0x5b, 0xff]);
  // CINT $FF5B: JSR $E518; $E518 runs on into the clear-screen code at $E544 (44 bytes further, no branch out before it).
  assert.deepEqual(at(0xff5b, 3), [0x20, 0x18, 0xe5]);
  assert.deepEqual(at(0xe544, 3), [0xad, 0x88, 0x02], "$E544: LDA $0288 (screen page)");
  const between = at(0xe518, 0xe544 - 0xe518);
  assert.ok(!between.some((b) => [0x4c, 0x60, 0x6c].includes(b)), "no JMP or RTS byte between $E518 and $E544");
  // $E55E: LDX #$18 / JSR $E9FF / DEX / BPL: lines 24..0 (25 lines).
  assert.deepEqual(at(0xe55e, 8), [0xa2, 0x18, 0x20, 0xff, 0xe9, 0xca, 0x10, 0xfa]);
  // $E9FF: LDY #$27 ... LDA #$20 / STA ($D1),Y / DEY / BPL: 40 bytes of spaces per line, colour through $E4DA.
  assert.deepEqual(at(0xe9ff, 2), [0xa0, 0x27]);
  assert.deepEqual(at(0xea07, 7), [0x20, 0xda, 0xe4, 0xa9, 0x20, 0x91, 0xd1]);
  // RAMTAS sets the screen page $0288 to 4 at reset: the cleared range is $0400 + 25 * 40 - 1 = $07E7.
  assert.deepEqual(at(0xfd95, 5), [0xa9, 0x04, 0x8d, 0x88, 0x02], "RAMTAS: LDA #4 / STA $0288");
  assert.equal(0x0400 + 25 * 40 - 1, 0x07e7);
  assert.match(read("data/gamedev/crash-record.md"), /the 1,000 bytes of the default screen `\$0400-\$07E7` become spaces/);
});

knowledgeTest(["GDEV-577"], "the fixture assembles with 64tass to the same bytes as the built-in assembler", (t) => {
  if (spawnSync("64tass", ["--version"], { encoding: "utf8" }).error) return skipOrFail64tass(t, "64tass is not installed");
  const tass = assemble64tass(source);
  assert.equal(Buffer.compare(Buffer.from(tass.prg), Buffer.from(prg)), 0, "64tass and built-in assembler outputs differ");
});

knowledgeTest(["GDEV-707"], "a BRK entered through the hardware vector $FFFE (KERNAL off) pushes only P, PC low, PC high with bit 4 set, leaves A, X, Y live, and returns PC + 2 (6502 model); the document states the KERNAL-on prerequisite", () => {
  const mem = new Uint8Array(0x10000);
  // lda #$11, ldx #$22, ldy #$33, brk (at $C006), nop; handler at $C100 only stops (jmp itself)
  mem.set([0xa9, 0x11, 0xa2, 0x22, 0xa0, 0x33, 0x00, 0xea], 0xc000);
  mem.set([0x4c, 0x00, 0xc1], 0xc100);
  mem[0xfffe] = 0x00; mem[0xffff] = 0xc1;
  const cpu = new Cpu6502(mem, { read: () => undefined, write: () => {} });
  cpu.pc = 0xc000; cpu.sp = 0xff;
  for (let i = 0; i < 4; i += 1) cpu.step();
  assert.equal(cpu.pc, 0xc100, "BRK enters through $FFFE");
  assert.equal(cpu.sp, 0xfc, "three bytes pushed");
  assert.equal(mem[0x1ff], 0xc0, "PC high");
  assert.equal(mem[0x1fe], 0x08, "PC low = BRK address $C006 + 2");
  assert.ok((mem[0x1fd] & 0x10) !== 0, "bit 4 (B) of the pushed P is set for BRK");
  assert.deepEqual([cpu.a, cpu.x, cpu.y], [0x11, 0x22, 0x33], "A, X, Y are live");
  const doc = read("data/gamedev/crash-record.md");
  for (const text of ["assume the KERNAL ROM is banked in", "`$01` = `$36` or `$37`", "`$FFFE`", "`$FFFA`", "returns `no_record`", "bit 4 of the pushed P"]) assert.ok(doc.includes(text), text);
});
