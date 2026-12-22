// The code of c64://assembly/recipes, taken from the served text, assembled by the server's own assembler and by 64tass and
// run on x64sc. One emulator run collects the observations of all tests. Gating is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { servedBlock, servedBlocks, withMachine } from "../helpers/servedCode.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const RECIPES = "c64://assembly/recipes";
const block = (heading) => servedBlock(RECIPES, heading, "asm");
const line = (text) => `buffer: .text "${text}"\n        .byte 0\n`;

let observations;
function observe(vice) {
  observations ??= withMachine(vice, {}, async (m) => {
    const o = {};
    const regs = async () => { const r = await m.peek(0x030c, 4); return { a: r[0], x: r[1], y: r[2], zero: (r[3] >> 1) & 1, carry: r[3] & 1 }; };
    // prompt, then the line; the program copies the buffer to $C000
    const inputProgram = `        ldx #0\nprompt: lda ask,x\n        beq asked\n        jsr $ffd2\n        inx\n        bne prompt\nasked:  jsr input\n        ldx #38\nkeep:   lda buffer,x\n        sta $c000,x\n        dex\n        bpl keep\n        rts\nask:    .text "NAME? "\n        .byte 0\n${block("Read a line")}`;
    const typed = async (keys) => {
      await m.asm(inputProgram, { wait: false });
      await m.until((rows) => rows.includes("NAME?"), "the prompt");
      await m.type(keys);
      const rows = await m.settle("the input line");
      const bytes = await m.peek(0xc000, 39);
      return { rows, text: Buffer.from(bytes.slice(0, bytes.indexOf(0))).toString("latin1") };
    };
    o.input = await typed("GET LAMQ\x14P, 1:2\r");
    o.empty = await typed("\r");
    o.long = await typed(`${"ABCDEFGHIJ".repeat(5)}\r`);
    o.number = await m.asm(block("Print a string"));
    o.numbers = [];
    for (const n of [0, 65535]) o.numbers.push(await m.asm(block("Print a string").replace("score = 12345", `score = ${n}`)));
    await m.asm(`        jsr fill\n        ldx #0\nmore:   lda $0700,x\n        sta $c000,x\n        lda $0400,x\n        sta $c100,x\n        inx\n        bne more\n        rts\n${block("Clear or fill").replace("lda #$66            ; screen code\nfill:", "nop\nfill:   lda #$66\n")}`, { wait: false });
    await m.until((rows) => rows.some((row) => row.startsWith("READY.&")), "the filled screen"); // screen code $66 reads as "&" here
    o.fillEnd = await m.peek(0xc000, 256);
    o.fillStart = await m.peek(0xc100, 256);
    await m.asm(block("Copy more than"));
    o.source = await m.peek(0xa000, 2100);
    o.target = await m.peek(0xc000, 2101);
    const compare = async (one, two) => { await m.asm(block("Compare two").replace('"LAMP"', `"${one}"`).replace('"LAMPS"', `"${two}"`)); const r = await regs(); return [r.zero, r.carry]; };
    o.compare = { shorter: await compare("LAMP", "LAMPS"), equal: await compare("LAMP", "LAMP"), later: await compare("LAND", "LAMP"), emptyBoth: await compare("A", "B") };
    o.parse = {};
    for (const text of ["GET LAMP", "TAKE LAMP", "GO  NORTH", "NORTH", "GOAT NORTH", "GE LAMP", "", "  TAKE XYZZY"]) {
      await m.asm(`        jsr parse\n        lda verb\n        sta $c000\n        lda noun\n        sta $c001\n        rts\n${block("Two-word")}${text ? line(text) : "buffer: .byte 0\n"}`);
      o.parse[text] = await m.peek(0xc000, 2);
    }
    // the GET program of c64://basic/pitfalls, with its counters set and printed around it
    const getProgram = servedBlock("c64://basic/pitfalls", "Read a key without waiting", "basic");
    await m.basic(`5 X=10:Y=10\n${getProgram}95 PRINT "X";X;"Y";Y\n96 POKE 631,65:POKE 198,1:GET A$:PRINT "KEY ";A$\n97 POKE 631,65:POKE 198,1:POKE 198,0:GET A$:PRINT "BUFFER";LEN(A$)`, { wait: false });
    await m.type(" \x11\x11\x91\x1d\x1d\x1d\x9d\r");
    o.get = await m.settle("the GET program");
    await m.type("PRINT CHR$(147):GET A$\r");
    o.getDirect = await m.settle("GET in direct mode");
    return o;
  });
  if (process.env.KNOWLEDGE_VICE_DEBUG) observations.then((o) => console.error(JSON.stringify({ ...o, source: 0, target: 0, fillEnd: 0, fillStart: 0 }, null, 1)), (error) => console.error(error));
  return observations;
}

knowledgeTest(["GDEV-804"], "every recipe assembles to the same bytes with the built-in assembler and 64tass", (t) => {
  const blocks = servedBlocks(RECIPES);
  assert.equal(blocks.length, 6);
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  for (const b of blocks) {
    const source = `* = $0810\n${b.text}${b.heading.startsWith("Two-word") ? line("GO") : ""}`;
    assert.deepEqual([...assemble64tass(source).prg], [...assemblyToPrgDetailed(source).prg], b.heading);
  }
});

viceKnowledgeTest(["KRN-034"], "the line input returns the edited text without the prompt, an empty line, and at most 38 characters", { display: true }, async (t, vice) => {
  const o = await observe(vice);
  assert.equal(o.input.text, "GET LAMP, 1:2");
  assert.equal(o.empty.text, "");
  assert.equal(o.long.text, "ABCDEFGHIJ".repeat(5).slice(0, 38));
});

viceKnowledgeTest(["BAS-075", "BAS-076"], "the GET program acts on the cursor keys, ends with RETURN, and POKE 198,0 drops a key in the buffer; GET in direct mode is refused", { display: true }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(o.get.join("\n"), /X 12 Y 11\nKEY A\nBUFFER 0\nREADY\./);
  assert.match(o.getDirect.join("\n"), /\?ILLEGAL DIRECT {2}ERROR/);
});

viceKnowledgeTest(["BAS-074"], "the string and the number are printed: 12345, 0 and 65535", { display: true }, async (t, vice) => {
  const o = await observe(vice);
  assert.equal(o.number[0], "SCORE: 12345");
  assert.deepEqual(o.numbers.map((rows) => rows[0]), ["SCORE: 0", "SCORE: 65535"]);
});

viceKnowledgeTest(["GDEV-804", "GDEV-805"], "fill writes exactly 1000 cells, copy moves exactly 2100 bytes", { display: true }, async (t, vice) => {
  const o = await observe(vice);
  assert.ok(o.fillStart.every((b) => b === 0x66));
  assert.ok(o.fillEnd.slice(0, 0xe8).every((b) => b === 0x66));
  assert.notEqual(o.fillEnd[0xe8], 0x66, "the bytes behind the screen stay");
  assert.deepEqual(o.target.slice(0, 2100), o.source);
  assert.ok(new Set(o.source).size > 100, "the BASIC ROM is not uniform");
});

viceKnowledgeTest(["GDEV-804"], "string comparison: Z for equal, C=0 when the first string is earlier", { display: true }, async (t, vice) => {
  const o = await observe(vice);
  assert.deepEqual(o.compare, { shorter: [0, 0], equal: [1, 1], later: [0, 1], emptyBoth: [0, 0] });
});

viceKnowledgeTest(["GDEV-806"], "the parser returns verb and noun numbers, accepts synonyms and spaces, and gives 0 for unknown, longer, shorter and missing words", { display: true }, async (t, vice) => {
  const o = await observe(vice);
  assert.deepEqual(o.parse, { "GET LAMP": [2, 0x11], "TAKE LAMP": [2, 0x11], "GO  NORTH": [1, 0x10], NORTH: [0x10, 0], "GOAT NORTH": [0, 0x10], "GE LAMP": [0, 0x11], "": [0, 0], "  TAKE XYZZY": [2, 0] });
});
