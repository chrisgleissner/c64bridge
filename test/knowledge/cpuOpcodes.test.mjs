// Opcode table of data/assembly/assembly-spec.md against test/fixtures/knowledge/cpu-mem/opcodes-vice-3.10.json
// (mnemonic, mode and length from VICE 3.10 src/monitor/asm6502.c; cycles and flags measured on x64sc 3.10).
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { compareFlags, compareMatrix, compareOpcodeRows, compareProfiles, officialOpcodes, parseMatrix, parseOpcodeTable, parseProfiles } from "./cpuTables.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixture = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/cpu-mem/opcodes-vice-3.10.json"), "utf8"));
const specPath = "data/assembly/assembly-spec.md";
const spec = fs.readFileSync(path.join(root, specPath), "utf8");
const rows = parseOpcodeTable(spec);

knowledgeTest(["CPU-009", "CPU-010", "CPU-011"], "opcode table: mnemonic, addressing mode, official flag, base cycles and penalty of all 256 rows match VICE", () => {
  assert.deepEqual(compareOpcodeRows(rows, fixture.opcodes), []);
});

knowledgeTest(["CPU-010", "CPU-011"], "opcode table check fails for a wrong cycle count, mode, mnemonic or penalty (negative cases)", () => {
  const mutate = (index, patch) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r));
  assert.match(compareOpcodeRows(mutate(0xbd, { cycles: "5" }), fixture.opcodes)[0], /cycles 5, measured 4/);
  assert.match(compareOpcodeRows(mutate(0x91, { penalty: "+1 if page-cross" }), fixture.opcodes)[0], /penalty/);
  assert.match(compareOpcodeRows(mutate(0x6c, { mode: "ABS" }), fixture.opcodes)[0], /mode ABS/);
  assert.match(compareOpcodeRows(mutate(0xa5, { mnemonic: "LDX" }), fixture.opcodes)[0], /mnemonic LDX/);
  assert.match(compareOpcodeRows(mutate(0x10, { penalty: "+1 if page-cross" }), fixture.opcodes)[0], /penalty/);
});

knowledgeTest(["CPU-012"], "opcode x addressing-mode matrix lists exactly the modes of the 151 documented opcodes (VICE table)", () => {
  assert.equal(officialOpcodes(fixture.opcodes).length, 151);
  assert.deepEqual(compareMatrix(parseMatrix(spec), fixture.opcodes), []);
  const wrong = parseMatrix(spec);
  wrong.get("STA").add("IMMEDIATE");
  assert.match(compareMatrix(wrong, fixture.opcodes)[0], /STA: document/);
});

knowledgeTest(["CPU-010", "CPU-011"], "addressing-mode profile table states the bytes, cycles and page-cross flag of every documented opcode as VICE measures them", () => {
  const stated = parseProfiles(spec);
  assert.deepEqual(compareProfiles(stated, fixture.opcodes), []);
  const bad = new Map(stated);
  bad.set("STA ABSOLUTE_X", { ...bad.get("STA ABSOLUTE_X"), cycles: 4 });
  assert.match(compareProfiles(bad, fixture.opcodes)[0], /STA ABSOLUTE_X: 4 cycles, measured 5/);
});

knowledgeTest(["CPU-024", "CPU-025", "CPU-026", "CPU-027", "CPU-044"], "flags named in the semantics column of all rows equal the flags VICE changes over a grid of inputs", () => {
  assert.deepEqual(compareFlags(rows, fixture.opcodes), []);
  // negative cases: ADC without V, LDA with C, CMP without C, INC with C
  const mutate = (index, semantics) => rows.map((r, i) => (i === index ? { ...r, semantics } : r));
  assert.match(compareFlags(mutate(0x69, "A←A+#+C; set(C,Z,N)"), fixture.opcodes)[0], /69 ADC IMM: document flags "CNZ", VICE changes "CNVZ"/);
  assert.match(compareFlags(mutate(0xa9, "A←#; set(C,Z,N)"), fixture.opcodes)[0], /A9 LDA/);
  assert.match(compareFlags(mutate(0xc9, "tmp←A-#; set(Z,N)"), fixture.opcodes)[0], /C9 CMP/);
  assert.match(compareFlags(mutate(0xe6, "M←M+1; set(C,Z,N)"), fixture.opcodes)[0], /E6 INC/);
});

knowledgeTest(["CPU-004", "CPU-005", "CPU-008", "CPU-013", "CPU-014", "CPU-028"], "behaviour of BRK, PHP, PHA, JSR, RTS, RTI, JMP (indirect) and decimal ADC/SBC as observed on VICE 3.10", () => {
  const b = fixture.behaviour;
  // JMP ($C6FF): the high byte comes from $C600 (page wrap), not from $C700
  assert.equal(b.jmpIndirectPointerAtC6FF.pcAfter, "$C734");
  assert.match(spec, /`JMP \(\$xxFF\)` reads the low byte of the target from `\$xxFF` and the high byte from `\$xx00`/);
  // BRK pushes PC+2 (high byte first) and P with B set; it does not clear D; the vector comes from $FFFE
  assert.deepEqual([b.brk.pushedPCH, b.brk.pushedPCL], ["$C0", "$02"]);
  assert.equal(parseInt(b.brk.pushedP.slice(1), 16) & 0x30, 0x30);
  assert.equal(b.brk.spAfter, "$ED");
  assert.equal(parseInt(b.brk.flagsAfter.slice(1), 16) & 0x08, 0x08);
  assert.equal(b.brk.pcAfter, b.brk.vector);
  // PHP pushes B and bit 5 set; PHA stores at $0100+SP and decrements SP
  assert.equal(b.php.pushedP, "$34");
  assert.deepEqual([b.pha.value, b.pha.spAfter], ["$55", "$EF"]);
  // JSR pushes the address of its last byte; RTS adds 1; RTI does not
  assert.deepEqual([b.jsr.pushedHighAt01F0, b.jsr.pushedLowAt01EF, b.jsr.pcAfter], ["$C0", "$02", "$C700"]);
  assert.equal(b.rts.pcAfter, "$C700");
  assert.equal(b.rti.pcAfter, "$C700");
  // decimal mode: BCD result in A, C; N and Z follow the binary sum
  assert.deepEqual(b.decimal["ADC #$01 with A=$09, D=1, C=0"], { a: "$10", flags: "$2C" });
  const carry = b.decimal["ADC #$01 with A=$99, D=1, C=0"];
  assert.equal(carry.a, "$00");
  assert.equal(parseInt(carry.flags.slice(1), 16) & 0x83, 0x81); // C=1, Z=0, N=1 (binary $9A)
  assert.equal(b.decimal["ADC #$01 with A=$99, D=0, C=0"].a, "$9A");
  assert.equal(b.decimal["SBC #$01 with A=$10, D=1, C=1"].a, "$09");
  assert.equal(b.decimal["SBC #$01 with A=$00, D=1, C=1"].a, "$99");
  assert.match(spec, /`\$99\+\$01` gives `A=\$00`, `C=1`, `Z=0`/);
  assert.match(spec, /the copy of `P` pushed by `BRK` and `PHP` has `B`=1/);
});

knowledgeTest(["CPU-015", "CPU-016"], "flag legend: H marks exactly the JAM opcodes, O the 151 documented opcodes, S the stores that AND with the high byte plus one", () => {
  const byOpcode = new Map(fixture.opcodes.map((o) => [o.opcode, o]));
  for (const r of rows) {
    const f = byOpcode.get(r.opcode);
    assert.equal(/H/.test(r.flags), f.mnemonic === "JAM", `row ${r.opcode.toString(16)}: H`);
    assert.equal(/S/.test(r.flags), ["SHA", "SHS", "SHY", "SHX"].includes(f.mnemonic), `row ${r.opcode.toString(16)}: S`);
    assert.equal(/S/.test(r.flags), /EA\.hi\+1/.test(r.semantics), `row ${r.opcode.toString(16)}: S and (EA.hi+1)`);
  }
  assert.equal(rows.filter((r) => r.flags.startsWith("O")).length, 151);
  assert.equal(rows.filter((r) => /H/.test(r.flags)).length, 12);
  assert.equal(fixture.opcodes.filter((o) => o.cycles === null).length, 12);
});
