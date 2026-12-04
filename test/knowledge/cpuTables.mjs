// Parsers and comparisons for the opcode tables of data/assembly/assembly-spec.md (shared by the CPU knowledge tests).


// Document names and VICE names of the same opcode.
export const DOC_MODE = { IMP: "IMPLIED", A: "ACCUMULATOR", IMM: "IMMEDIATE", "#": "IMMEDIATE", ZP: "ZERO_PAGE", ZPX: "ZERO_PAGE_X", ZPY: "ZERO_PAGE_Y", ABS: "ABSOLUTE", ABSX: "ABSOLUTE_X", ABSY: "ABSOLUTE_Y", IND: "ABS_INDIRECT", IZX: "INDIRECT_X", IZY: "INDIRECT_Y", REL: "RELATIVE" };
const DOC_NAME = { KIL: "JAM", ALR: "ASR", XAA: "ANE", AHX: "SHA", TAS: "SHS", AXS: "SBX", ISC: "ISB" };
/** VICE mnemonic expected for a document row. */
export function viceName(opcode, docName) {
  if (opcode === 0xab) return "LXA"; // document: LAX #imm
  if (opcode === 0xeb) return "USBC"; // document: SBC #imm (unofficial duplicate)
  if (docName === "NOP") return opcode === 0xea ? "NOP" : "NOOP";
  return DOC_NAME[docName] ?? docName;
}
// The 151 documented opcodes are the ones whose VICE mnemonic is one of the 56 documented mnemonics, except the
// duplicates of NOP and SBC.
export const OFFICIAL = new Set("ADC AND ASL BCC BCS BEQ BIT BMI BNE BPL BRK BVC BVS CLC CLD CLI CLV CMP CPX CPY DEC DEX DEY EOR INC INX INY JMP JSR LDA LDX LDY LSR NOP ORA PHA PHP PLA PLP ROL ROR RTI RTS SBC SEC SED SEI STA STX STY TAX TAY TSX TXA TXS TYA".split(" "));

export function parseOpcodeTable(markdown) {
  const m = /\n#### Table\n[\s\S]*?```text\n([\s\S]*?)```/.exec(markdown);
  if (!m) throw new Error("opcode table block not found");
  return m[1].split("\n").filter((l) => /^[0-9A-F]{2} /.test(l)).map((line) => {
    const p = /^([0-9A-F]{2}) (\S+) (\S+) (\S+) (\S+) (-|\+1 if page-cross|\+1 if branch taken; \+1 more if page-cross) (.*)$/.exec(line);
    if (!p) throw new Error("unparsable opcode row: " + line);
    return { opcode: parseInt(p[1], 16), mnemonic: p[2], mode: p[3], flags: p[4], cycles: p[5], penalty: p[6], semantics: p[7], line };
  });
}

/** Differences between the document rows and the fixture; empty when they agree. */
export function compareOpcodeRows(rows, opcodes) {
  const problems = [];
  if (rows.length !== 256) problems.push(`table has ${rows.length} rows, expected 256`);
  rows.forEach((r, i) => {
    const f = opcodes[i];
    const where = `row ${r.opcode.toString(16).toUpperCase().padStart(2, "0")} (${r.line.slice(0, 22)})`;
    if (r.opcode !== i) { problems.push(`${where}: out of order, expected ${i.toString(16)}`); return; }
    if (viceName(i, r.mnemonic) !== f.mnemonic) problems.push(`${where}: mnemonic ${r.mnemonic}, VICE ${f.mnemonic}`);
    if (DOC_MODE[r.mode] !== f.mode) problems.push(`${where}: mode ${r.mode}, VICE ${f.mode}`);
    const official = OFFICIAL.has(f.mnemonic);
    if (r.flags.startsWith("O") !== official) problems.push(`${where}: flag ${r.flags}, official=${official}`);
    if (f.cycles === null) {
      if (r.cycles !== "halt" || !/H/.test(r.flags)) problems.push(`${where}: JAM must be marked halt/H`);
      return;
    }
    if (String(f.cycles.base) !== r.cycles) problems.push(`${where}: cycles ${r.cycles}, measured ${f.cycles.base}`);
    const expected = f.mode === "RELATIVE" ? (f.cycles.taken === 1 && f.cycles.takenPageCross === 2 ? "+1 if branch taken; +1 more if page-cross" : "?") : f.cycles.pageCross === 1 ? "+1 if page-cross" : f.cycles.pageCross === 0 || f.cycles.pageCross === undefined ? "-" : "?";
    if (r.penalty !== expected) problems.push(`${where}: penalty "${r.penalty}", measured "${expected}"`);
  });
  return problems;
}


// ---------- matrix and profile tables ----------
export const MATRIX_COLUMNS = ["A", "#", "ZP", "ZPX", "ZPY", "ABS", "ABSX", "ABSY", "IND", "IZX", "IZY", "REL", "IMP"];
const MATRIX_MODE = { A: "ACCUMULATOR", "#": "IMMEDIATE", ZP: "ZERO_PAGE", ZPX: "ZERO_PAGE_X", ZPY: "ZERO_PAGE_Y", ABS: "ABSOLUTE", ABSX: "ABSOLUTE_X", ABSY: "ABSOLUTE_Y", IND: "ABS_INDIRECT", IZX: "INDIRECT_X", IZY: "INDIRECT_Y", REL: "RELATIVE", IMP: "IMPLIED" };

/** The 151 documented opcodes of the fixture: VICE mnemonic in the documented set, except the NOP and SBC duplicates. */
export function officialOpcodes(opcodes) {
  return opcodes.filter((o) => OFFICIAL.has(o.mnemonic));
}

export function parseMatrix(markdown) {
  const start = markdown.indexOf("### Opcode × Addressing");
  const block = markdown.slice(start, markdown.indexOf("### Opcode Decode Table"));
  const out = new Map();
  for (const line of block.split("\n")) {
    const m = /^\| ([A-Z]{3}) \|(.*)\|$/.exec(line);
    if (!m) continue;
    const cells = m[2].split("|");
    if (cells.length !== MATRIX_COLUMNS.length) throw new Error("matrix row width: " + line);
    out.set(m[1], new Set(MATRIX_COLUMNS.filter((c, i) => cells[i].trim() === "✓").map((c) => MATRIX_MODE[c])));
  }
  return out;
}

export function compareMatrix(matrix, opcodes) {
  const expected = new Map();
  for (const o of officialOpcodes(opcodes)) {
    if (!expected.has(o.mnemonic)) expected.set(o.mnemonic, new Set());
    expected.get(o.mnemonic).add(o.mode);
  }
  const problems = [];
  for (const [mnemonic, modes] of expected) {
    const got = matrix.get(mnemonic);
    if (!got) { problems.push(`${mnemonic}: missing row`); continue; }
    if ([...modes].sort().join() !== [...got].sort().join()) problems.push(`${mnemonic}: document ${[...got].sort().join("/")}, VICE ${[...modes].sort().join("/")}`);
  }
  for (const m of matrix.keys()) if (!expected.has(m)) problems.push(`${m}: not a documented mnemonic`);
  return problems;
}

// Mnemonics of each row of the "Addressing-Mode Profiles" table (the row's first cell names them).
const PROFILE_GROUPS = {
  "ALU (ADC,AND,CMP,EOR,LDA,ORA,SBC)": ["ADC", "AND", "CMP", "EOR", "LDA", "ORA", "SBC"],
  "CPX/CPY": ["CPX", "CPY"], STA: ["STA"], STX: ["STX"], STY: ["STY"], LDX: ["LDX"], LDY: ["LDY"],
  "INC/DEC (mem)": ["INC", "DEC"], "INX/INY/DEX/DEY": ["INX", "INY", "DEX", "DEY"],
  "ASL/LSR/ROL/ROR": ["ASL", "LSR", "ROL", "ROR"], BIT: ["BIT"], JMP: ["JMP"],
  "JSR/RTS/RTI/BRK": ["JSR", "RTS", "RTI", "BRK"],
  "Branches (Bcc)": ["BCC", "BCS", "BEQ", "BMI", "BNE", "BPL", "BVC", "BVS"],
  "Flag ops": ["CLC", "CLD", "CLI", "CLV", "SEC", "SED", "SEI"], "Stack ops": ["PHA", "PHP", "PLA", "PLP"],
  Transfers: ["TAX", "TAY", "TXA", "TYA", "TSX", "TXS"], NOP: ["NOP"],
};

/** Bytes, cycles and page-cross flag stated by the profile table, as `${mnemonic} ${VICE mode}` -> {length, cycles, plus}. */
export function parseProfiles(markdown) {
  const start = markdown.indexOf("### Addressing‑Mode Profiles");
  const block = markdown.slice(start, markdown.indexOf("### Opcode × Addressing"));
  const stated = new Map();
  for (const line of block.split("\n")) {
    const m = /^\| \*\*(.+?)\*\* \| (.*?) \|/.exec(line);
    if (!m) continue;
    const group = PROFILE_GROUPS[m[1]];
    if (!group) throw new Error("unknown profile group " + m[1]);
    for (const token of m[2].split(" · ")) {
      const t = /^`([^`]+)`\s+(\d)\/(\d)(\+?)/.exec(token.trim());
      if (!t) throw new Error("unparsable profile token: " + token);
      const words = t[1].split(/[ ,]/);
      let names = group, mode;
      if (words.every((w) => PROFILE_GROUPS_FLAT.has(w))) { names = words; mode = "IMP"; }
      else if (PROFILE_GROUPS_FLAT.has(words[0])) { names = [words[0]]; mode = words[1]; }
      else mode = words[0];
      for (const n of names) stated.set(`${n} ${DOC_MODE[mode]}`, { length: Number(t[2]), cycles: Number(t[3]), plus: t[4] === "+" });
    }
  }
  return stated;
}
const PROFILE_GROUPS_FLAT = new Set(Object.values(PROFILE_GROUPS).flat());

export function compareProfiles(stated, opcodes) {
  const problems = [];
  const byKey = new Map(officialOpcodes(opcodes).map((o) => [`${o.mnemonic} ${o.mode}`, o]));
  for (const [key, s] of stated) {
    const o = byKey.get(key);
    if (!o) { problems.push(`${key}: no such documented opcode`); continue; }
    const base = o.mode === "RELATIVE" ? 2 : o.cycles.base;
    if (o.length !== s.length) problems.push(`${key}: ${s.length} bytes, VICE ${o.length}`);
    if (base !== s.cycles) problems.push(`${key}: ${s.cycles} cycles, measured ${base}`);
    const plus = o.mode !== "RELATIVE" && o.cycles.pageCross === 1;
    if (plus !== s.plus && o.mode !== "RELATIVE") problems.push(`${key}: page-cross flag ${s.plus}, measured ${plus}`);
  }
  // every documented opcode must be stated
  for (const key of byKey.keys()) if (!stated.has(key)) problems.push(`${key}: not stated in the profile table`);
  return problems;
}


/** Flags named by the semantics column: `set(C,Z,N,V)` and assignments such as `C←0`, `I←1`, `Z←(A&M)=0`. */
export function docFlags(semantics) {
  const flags = new Set();
  for (const m of semantics.matchAll(/set\(([CZNV,]+)\)/g)) m[1].split(",").forEach((f) => flags.add(f));
  for (const m of semantics.matchAll(/(?<![A-Za-z\[.])([CVIDZN])←/g)) flags.add(m[1]);
  return [...flags].sort().join("");
}

/** Differences between the flags of the semantics column and the flags VICE changes (opcodes that load or push P are skipped). */
export function compareFlags(rows, opcodes) {
  const problems = [];
  rows.forEach((r, i) => {
    const f = opcodes[i];
    if (f.flagsChanged === null) return; // JAM, PLP, RTI, BRK
    const measured = [...f.flagsChanged].sort().join("");
    const stated = docFlags(r.semantics);
    if (stated !== measured) problems.push(`${r.opcode.toString(16).toUpperCase().padStart(2, "0")} ${r.mnemonic} ${r.mode}: document flags "${stated}", VICE changes "${measured}"`);
  });
  return problems;
}
