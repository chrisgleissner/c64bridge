// Assembler-facing statements of data/assembly/assembly-spec.md, data/context/bootstrap.md and the example sources, tested against the
// assembler of this server (6502-toolkit) and its CPU emulator, plus the opcode data of that package against the VICE fixture.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assemblyToPrg, assemblyToPrgDetailed } from "../../src/tools/translation/assembler.ts";
import { OPCODE_CYCLES } from "../../src/tools/translation/opcodeInventory.ts";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { parseOpcodeTable } from "./cpuTables.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const fixture = JSON.parse(read("test/fixtures/knowledge/cpu-mem/opcodes-vice-3.10.json"));
const romFacts = JSON.parse(read("test/fixtures/knowledge/rom-facts.json"));
const spec = read("data/assembly/assembly-spec.md");

const bytes = (source) => [...assemblyToPrgDetailed(source, {}).prg];
const body = (source) => bytes(source).slice(2);
const word = (source) => { const b = body(`* = $c000\n.word ${source}\n`); return b[0] | (b[1] << 8); };

knowledgeTest(["CPU-016", "CPU-018"], "every mnemonic and mode of the opcode table assembles to the lowest opcode of that pair; KIL is JAM for the assembler", () => {
  const operand = { IMP: "", A: "", IMM: " #$12", ZP: " $12", ZPX: " $12,x", ZPY: " $12,y", ABS: " $1234", ABSX: " $1234,x", ABSY: " $1234,y", IND: " ($1234)", IZX: " ($12,x)", IZY: " ($12),y", REL: " $c004" };
  const lowest = new Map(); // documented opcode when there is one, else the lowest
  for (const r of parseOpcodeTable(spec)) {
    const key = `${r.mnemonic} ${r.mode}`;
    if (!lowest.has(key) || (r.flags.startsWith("O") && !lowest.get(key).official)) lowest.set(key, { opcode: r.opcode, official: r.flags.startsWith("O") });
  }
  const problems = [];
  for (const [key, { opcode }] of lowest) {
    const [mnemonic, mode] = key.split(" ");
    if (mnemonic === "KIL") continue;
    const got = body(`* = $c000\n ${mnemonic}${operand[mode]}\n`)[0];
    if (got !== opcode) problems.push(`${key}: assembled ${got.toString(16)}, table ${opcode.toString(16)}`);
  }
  assert.deepEqual(problems, []);
  assert.throws(() => bytes("* = $c000\n kil\n"), /Unknown instruction "KIL"/);
  assert.deepEqual(body("* = $c000\n jam\n"), [0x02]);
  // duplicates: the lowest opcode is emitted, other duplicates need .byte
  assert.deepEqual(body("* = $c000\n sbc #$01\n"), [0xe9, 0x01]);
  assert.deepEqual(body("* = $c000\n nop\n"), [0xea]);
  assert.deepEqual(body("* = $c000\n anc #$01\n"), [0x0b, 0x01]);
});

knowledgeTest(["CPU-010"], "assembler opcode inventory (6502-toolkit) agrees with the opcode table of the document for all 256 opcodes", async () => {
  const { OPCODES_BY_BYTE } = await import("../../src/tools/translation/opcodeInventory.ts");
  const rows = parseOpcodeTable(spec);
  const names = { KIL: "JAM" };
  for (const r of rows) {
    const inv = OPCODES_BY_BYTE[r.opcode];
    const docName = names[r.mnemonic] ?? r.mnemonic;
    // the inventory uses the canonical monitor names; only compare the documented opcodes and the shared undocumented names
    if (r.flags.startsWith("O")) assert.equal(inv.mnemonic, docName, `opcode ${r.opcode.toString(16)}`);
    assert.equal(inv.illegal, !r.flags.startsWith("O"), `opcode ${r.opcode.toString(16)} illegal flag`);
  }
});

knowledgeTest(["CPU-011"], "cycle data of the assembler package (used by lint and the emulator) equals the VICE measurements", () => {
  const problems = [];
  fixture.opcodes.forEach((o, i) => {
    if (o.cycles === null) return;
    const c = OPCODE_CYCLES[i];
    if (c.base !== o.cycles.base) problems.push(`${i.toString(16)} ${o.mnemonic}: base ${c.base}, VICE ${o.cycles.base}`);
    if (o.mode !== "RELATIVE" && c.pageCross !== (o.cycles.pageCross === 1)) problems.push(`${i.toString(16)} ${o.mnemonic}: pageCross ${c.pageCross}`);
    if (c.branch !== (o.mode === "RELATIVE")) problems.push(`${i.toString(16)} ${o.mnemonic}: branch ${c.branch}`);
  });
  assert.deepEqual(problems, []);
});

knowledgeTest(["CPU-006", "CPU-007", "CPU-022"], "symbols are case-sensitive, labels work with or without a colon, forward references resolve", () => {
  assert.deepEqual(body("* = $c000\nLoop nop\n jmp Loop\n"), [0xea, 0x4c, 0x00, 0xc0]);
  assert.deepEqual(body("* = $c000\nloop: nop\n jmp loop\n"), [0xea, 0x4c, 0x00, 0xc0]);
  assert.throws(() => bytes("* = $c000\nLoop: nop\n jmp loop\n"), /Undefined symbol "loop"/);
  assert.deepEqual(body("* = $c000\n jmp later\nlater: nop\n"), [0x4c, 0x03, 0xc0, 0xea]);
  assert.deepEqual(body("* = $c000\n LDA #1\n lda #1\n"), [0xa9, 1, 0xa9, 1]);
  // the grammar and the lexical rules state what the assembler just accepted: lower-case identifiers, an optional colon
  assert.match(spec, /\*\*Identifiers:\*\* `\[A-Za-z_\]\[A-Za-z0-9_\]\*`/);
  assert.match(spec, /^label\s+= identifier , \[ ":" \] ;/m);
  assert.match(spec, /^identifier\s+= \( "A"\.\."Z" \| "a"\.\."z" \| "_" \)/m);
  // the directive productions cover the forms of the next test: * = expr, name = expr, ds expr, .name operands
  const directive = spec.slice(spec.indexOf("directive   ="), spec.indexOf("operand     ="));
  for (const form of ['"*" , "=" , expr', 'identifier , "=" , expr', '"ds" , expr', '"." , identifier']) assert.ok(directive.includes(form), form);
});

knowledgeTest(["CPU-021b", "CPU-021c"], "* in a data list is the address of the item, and comparisons give 1 or 0", () => {
  const bytes = (source) => [...assemblyToPrg(source).subarray(2)];
  assert.deepEqual(bytes("* = $c000\n .word *, *"), [0x00, 0xc0, 0x02, 0xc0]);
  assert.deepEqual(bytes("* = $c000\n .byte <*, <*"), [0, 1]);
  assert.deepEqual(bytes(".byte 1 == 1, 1 != 1, 1 <> 2, 1 < 2, 2 <= 1, 1 > 2, 2 >= 2"), [1, 0, 1, 1, 0, 0, 1]);
});

knowledgeTest(["CPU-020", "CPU-021"], "expression operators and precedence: unary, * /, + -, << >>, &, ^, | (high to low); < and > select a byte", () => {
  assert.equal(word("1+2<<3"), 24); // (1+2)<<3: + binds tighter than <<
  assert.equal(word("2<<3+1"), 32); // 2<<(3+1)
  assert.equal(word("1<<2|1"), 5);
  assert.equal(word("1|2&3"), 3); // 1|(2&3)
  assert.equal(word("1|2^3"), 1); // 1|(2^3): ^ binds tighter than |
  assert.equal(word("1+2^3"), 0); // (1+2)^3: + binds tighter than ^
  assert.equal(word("6&3<<1"), 6); // 6&(3<<1)
  assert.equal(word("1+2*3"), 7);
  assert.equal(word("7-2-1"), 4);
  assert.equal(word("(1+2)*3"), 9);
  assert.equal(word("~0"), 0xffff);
  assert.equal(word("<$1234"), 0x34);
  assert.equal(word(">$1234"), 0x12);
  assert.equal(word("$80>>2"), 0x20);
  // the grammar of the document lists the same levels
  const grammar = spec.slice(spec.indexOf("expr        ="), spec.indexOf("mnemonic    ="));
  const order = ['"|"', '"^"', '"&"', '"<<"', '"+"', '"*"'].map((t) => grammar.indexOf(t));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

knowledgeTest(["CPU-021d"], "< and > in front of an expression select a byte of all of it; parentheses give the other meaning", () => {
  assert.deepEqual(body("* = $c000\ntable = $04ff\n .byte >$04f0+$20, (>$04f0)+$20, <$04f0+$20, >$0100<<1, 1+>$04f0+$20\n lda #>table+1\n lda #(>table)+1\n lda #>table\n"), [0x05, 0x24, 0x10, 0x02, 0x06, 0xa9, 0x05, 0xa9, 0x05, 0xa9, 0x04]);
  // a table that does not end a page tells the two forms apart
  assert.deepEqual(body("* = $c000\ntable = $0400\n lda #>table+1\n lda #(>table)+1\n"), [0xa9, 0x04, 0xa9, 0x05]);
  assert.match(spec, /^\s+\| \("<"\|">"\) , expr ;/m);
});

knowledgeTest(["CPU-046"], "!scr stores screen codes: lower case shows capitals in the default character set, capitals show graphics characters", () => {
  const line = /`(!scr "hello")`/.exec(spec.slice(spec.indexOf("### Minimal Directives")))[1];
  assert.deepEqual(body(`* = $c000\n ${line}\n`), [0x08, 0x05, 0x0c, 0x0c, 0x0f]);
  assert.deepEqual(body('* = $c000\n !scr "az"\n'), [0x01, 0x1a]);
  assert.deepEqual(body('* = $c000\n !scr "HELLO"\n'), [0x48, 0x45, 0x4c, 0x4c, 0x4f]);
  // the character table: the first five codes are the letters H E L L O, the others are no letters
  const characters = new Map(read("data/graphics/character-set.csv").split("\n").slice(1).map((row) => { const cells = row.split(","); return [Number(cells[1]), cells[6]]; }));
  for (const [index, code] of [0x08, 0x05, 0x0c, 0x0c, 0x0f].entries()) assert.equal(characters.get(code), `latin capital letter ${"hello"[index]}`);
  for (const code of [0x48, 0x45, 0x4c, 0x4f]) assert.doesNotMatch(characters.get(code) ?? "", /letter/);
  for (const other of ['.enc "screen"', '.scrcode "hello"']) assert.throws(() => bytes(`* = $c000\n ${other}\n`), /unsupported directive \.(enc|scrcode) \(use !scr "text" for screen codes, in lower case for the default character set\)/);
});

knowledgeTest(["CPU-023", "CPU-031", "CPU-032", "CPU-033", "CPU-034", "CPU-035"], "directives: .org and * =, .byte, .word, .fill, .align, .equ forms, name = expr, ds", () => {
  assert.deepEqual([...assemblyToPrgDetailed("* = $c000\n nop\n", {}).prg.slice(0, 2)], [0x00, 0xc0]);
  assert.deepEqual([...assemblyToPrgDetailed(" .org $0801\n nop\n", {}).prg.slice(0, 2)], [0x01, 0x08]);
  assert.deepEqual(body("* = $c000\n .byte 1,2,$ff,%101\n .word $1234,2\n"), [1, 2, 0xff, 5, 0x34, 0x12, 2, 0]);
  assert.deepEqual(body("* = $c000\n .fill 3\n nop\n"), [0, 0, 0, 0xea]);
  assert.deepEqual(body("* = $c000\n .fill 3,$aa\n nop\n"), [0xaa, 0xaa, 0xaa, 0xea]);
  assert.deepEqual(body("* = $c001\n nop\n .align 4\n nop\n"), [0xea, 0, 0, 0xea]);
  assert.deepEqual(body("* = $c001\n nop\n .align 4,$ff\n nop\n"), [0xea, 0xff, 0xff, 0xea]);
  assert.deepEqual(body("* = $c000\nfoo .equ $10\n lda #foo\n"), [0xa9, 0x10]);
  assert.deepEqual(body("* = $c000\n .equ foo,$10\n lda #foo\n"), [0xa9, 0x10]);
  assert.deepEqual(body("* = $c000\nfoo = $10\n lda #foo\n"), [0xa9, 0x10]);
  assert.deepEqual(body("* = $c000\n ds 3\n nop\n"), [0, 0, 0, 0xea]);
});

knowledgeTest(["CPU-036"], ".text and .ascii turn a-z and A-Z into $41-$5A, \\n into $0D, keep other ASCII, and reject codes above $7F", () => {
  assert.deepEqual(body('* = $c000\n .text "aZ1 \\n"\n'), [0x41, 0x5a, 0x31, 0x20, 0x0d]);
  assert.deepEqual(body('* = $c000\n .ascii "aZ"\n'), [0x41, 0x5a]);
  assert.deepEqual(body('* = $c000\n .text "!,@"\n'), [0x21, 0x2c, 0x40]);
  assert.throws(() => bytes('* = $c000\n .text "é"\n'), /not ASCII/);
});

knowledgeTest(["CPU-020", "CPU-036"], "the grammar has string and character literals: .byte stores ASCII codes unchanged, only .text and .ascii convert", () => {
  assert.match(spec, /^string\s+=/m);
  assert.match(spec, /^charlit\s+=/m);
  // expected codes are the ASCII codes of the characters, taken from charCodeAt
  const codes = (t) => [...t].map((c) => c.charCodeAt(0));
  assert.deepEqual(body('* = $c000\n .byte "aB",\'h\',27\n'), [...codes("aB"), ...codes("h"), 27]);
  assert.deepEqual(body('* = $c000\n .text "aB"\n'), [0x41, 0x42]);
});

knowledgeTest(["CPU-020", "CPU-029", "CPU-045"], "the 56 documented mnemonics of bootstrap.md and the grammar of assembly-spec.md are the mnemonics of the 151 documented opcodes", () => {
  const official = new Set(parseOpcodeTable(spec).filter((r) => r.flags.startsWith("O")).map((r) => r.mnemonic));
  assert.equal(official.size, 56);
  const boot = read("data/context/bootstrap.md");
  const section = boot.slice(boot.indexOf("- Key opcodes (full set):"), boot.indexOf("- Directives (assembler used here)"));
  const listed = new Set([...section.matchAll(/`([A-Z ]+)`/g)].flatMap((m) => m[1].split(" ")));
  assert.deepEqual([...listed].sort(), [...official].sort());
  const grammar = spec.slice(spec.indexOf("mnemonic    ="), spec.indexOf("identifier  ="));
  const inGrammar = new Set([...grammar.matchAll(/"([A-Z]{3})"/g)].map((m) => m[1]));
  assert.deepEqual([...inGrammar].sort(), [...official].sort());
});

knowledgeTest(["CPU-037", "CPU-038", "CPU-039"], "a PRG starts with the little-endian load address; a BASIC line 10 SYS 4096 at $0801 uses token $9E", () => {
  assert.equal(romFacts.basic.keywords.find((k) => k.name === "SYS").token, "$9E");
  const hello = assemblyToPrgDetailed(read("data/assembly/examples/video/hello_world.asm"), {}).prg;
  assert.deepEqual([...hello.slice(0, 2)], [0x01, 0x08]);
  assert.deepEqual([...hello.slice(2, 2 + 11)], [0x0c, 0x08, 0x0a, 0x00, 0x9e, 0x20, 0x34, 0x30, 0x39, 0x36, 0x00]);
  assert.equal(parseInt("4096", 10), 0x1000);
  assert.equal(hello[2 + (0x1000 - 0x0801)], 0xa2); // LDX #$00 at $1000
});

/** Loads a PRG into a flat 64 KB memory and returns it with the CPU. */
function load(prg) {
  const mem = new Uint8Array(65536);
  const start = prg[0] | (prg[1] << 8);
  mem.set(prg.subarray(2), start);
  return { mem, cpu: new Cpu6502(mem) };
}

knowledgeTest(["CPU-040", "CPU-041", "CPU-042"], "hello_world.asm example: the BASIC stub points at the code, which writes the screen codes of HELLO, WORLD! to $0400", () => {
  const prg = assemblyToPrgDetailed(read("data/assembly/examples/video/hello_world.asm"), {}).prg;
  const { mem, cpu } = load(prg);
  // the stub: link $080C, line 10, SYS 4096
  assert.equal(mem[0x0801] | (mem[0x0802] << 8), 0x080c);
  assert.equal(mem[0x080c] | (mem[0x080d] << 8), 0);
  const sys = Number(String.fromCharCode(...mem.subarray(0x0807, 0x080b)));
  assert.equal(sys, 0x1000);
  cpu.call(sys, {});
  const screen = [...mem.subarray(0x0400, 0x0400 + 13)];
  const expected = [...("HELLO, WORLD!")].map((ch) => (ch >= "A" && ch <= "Z" ? ch.charCodeAt(0) - 0x40 : ch.charCodeAt(0)));
  assert.deepEqual(screen, expected);
  // screen code = PETSCII - $40 for letters (A = $41 -> $01)
  assert.equal("H".charCodeAt(0) - 0x40, 0x08);
});

knowledgeTest(["CPU-043"], "sprite_mover.asm example: stub SYS address is the first instruction; sprite block 13, pointer, enable and position are set; the loop moves sprite 0 right by one pixel per frame (raster line $F8 reached once)", () => {
  const prg = assemblyToPrgDetailed(read("data/assembly/examples/video/sprite_mover.asm"), {}).prg;
  const { mem, cpu } = load(prg);
  const sys = Number(String.fromCharCode(...mem.subarray(0x0806, 0x080a)));
  assert.equal(sys, 0x080d);
  assert.equal(mem[sys], 0xa2); // LDX #$3F: the example does not set the I flag
  cpu.pc = sys;
  // $D012 is plain memory in this emulator: drive it like a raster counter of 63 steps of 8 instruction counts per line,
  // 312 lines per frame (PAL), and count how often X changes; one change per frame is expected, not one per loop pass
  let frames = 0;
  let line = 0;
  let tick = 0;
  let lastX = null;
  const moves = [];
  for (let i = 0; i < 400000; i++) {
    if (++tick % 8 === 0) { line = (line + 1) % 312; if (line === 0) frames++; }
    mem[0xd012] = line & 0xff;
    cpu.step();
    if (lastX !== null && mem[0xd000] === ((lastX + 1) & 0xff)) moves.push(frames); // one pixel to the right
    lastX = mem[0xd000];
  }
  assert.ok(moves.length >= 20, "sprite moved");
  assert.equal(new Set(moves).size, moves.length, "at most one move per frame");
  assert.equal(mem[0x07f8], 13);
  assert.equal(0x0340 % 64, 0);
  assert.ok(mem.subarray(0x0340, 0x0380).every((b) => b === 0xff));
  assert.equal(mem[0xd015], 1);
  assert.equal(mem[0xd001], 0x80);
  assert.ok(mem[0xd000] >= 0x18 && mem[0xd000] <= 0xf0);
});

knowledgeTest(["CPU-020"], "grammar: the bin production derives every digit string, including the documented %00101010 and %0101 (concatenation binds tighter than alternation)", () => {
  const m = /^bin\s*=\s*(.+?)\s*;\s*$/m.exec(spec);
  assert.ok(m, "bin production present");
  // EBNF operators here: "|" alternation, "," concatenation, { } repetition; translate to a regular expression
  const re = new RegExp("^(?:" + m[1].replace(/\s+/g, "").replace(/"/g, "").replace(/,/g, "").replace(/\{([^}]*)\}/g, "(?:$1)*") + ")$");
  for (const digits of ["0", "1", "0101", "00101010", "1111"]) assert.match(digits, re, digits);
  assert.ok(!re.test("2"));
});

knowledgeTest(["CPU-034b"], ".virtual gives addresses to variables and stores nothing; ? reserves memory elsewhere", () => {
  assert.match(spec, /`\.virtual addr` and `\.endv`, `name \.byte \?`, `name \.word \?` and `name \.fill n`/);
  const source = "* = $c000\n .virtual $20\na .byte ?\nb .word ?\nc .fill 3\nd .byte ?\n .endv\n .byte a, b, c, d\n .byte ?\n .byte 9\n";
  assert.deepEqual(body(source), [0x20, 0x21, 0x23, 0x26, 0, 9]);
});
