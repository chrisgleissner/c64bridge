// The listing of upload_run_asm: complete in files, and in the result only the lines that answer a question.
import test from "#test/runner";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { answerListing } from "../src/tools/asmListing.js";
import { constantsOf, parseSymbolFile } from "../src/tools/translation/symbolRegistry.js";
import { assembleWithDiagnostics, assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";

const SOURCE = [
  "* = $c000", "start: ldx #0", "copy: lda table,x", " beq done", " sta $0400,x", " inx", " bne copy", "done: jsr wait", " jmp start",
  "wait: ldy #10", "delay: dey", " bne delay", " rts", "table: !byte 8, 5, 12, 12", " !byte 15, 0", "last: !byte 1",
].join("\n");
const previous = process.env.C64BRIDGE_STATE_DIR;
const state = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-listing-"));
test.before(() => { process.env.C64BRIDGE_STATE_DIR = state; });
test.after(() => {
  if (previous === undefined) delete process.env.C64BRIDGE_STATE_DIR; else process.env.C64BRIDGE_STATE_DIR = previous;
  fs.rmSync(state, { recursive: true, force: true });
});

async function answer(listing, source = SOURCE, fileName) {
  const options = fileName ? { fileName } : {};
  const { listing: entries } = assembleWithDiagnostics(source, options);
  const { symbols, prg } = assemblyToPrgDetailed(source, options);
  return answerListing({ entries, symbols, prg, listing, fileName });
}

test("a short listing is returned whole, and PRG, labels and listing are in files", async () => {
  const { text, files } = await answer(true, SOURCE, "/work/hello.asm");
  assert.match(text, /^3 \$C002 BD 1[0-9A-F] C0 4-5cy \| copy: lda table,x$/m);
  assert.match(files.listing, /\/runs\/asm_[^/]+\/hello\.lst$/);
  assert.equal(fs.readFileSync(files.listing, "utf8").trim().split("\n").length, 16, "one line per source line with output, and the file name");
  assert.deepEqual([...fs.readFileSync(files.prg)].slice(0, 4), [0x00, 0xc0, 0xa2, 0x00]);
  assert.match(fs.readFileSync(files.labels, "utf8"), /al C:c002 \.copy/);
});

knowledgeTest(["TOOL-996"], "a long listing is only named, with the way to ask for a part", async () => {
  const long = `* = $1000\nstart:\n${" lda #1\n sta $0400\n".repeat(600)} rts\nend: !byte 1`;
  const { text, files } = await answer(true, long);
  assert.ok(text.length < 500, text);
  assert.match(text, /1203 lines; listing: "label,120-140"/);
  assert.ok(/^1203 \$1BB8 60 6cy \| rts$/m.test(fs.readFileSync(files.listing, "utf8")), "the file holds the last lines");
  const part = (await answer("start", long)).text;
  assert.match(part, /^start: \(input\) lines 3-1203, .* 3606 cycles when each line runs once$/m);
  assert.match(part, /\n {2}\d+ more lines$/);
  assert.ok(part.length < 3500, `${part.length} characters`);
});

knowledgeTest(["TOOL-996"], "a label returns its routine, with the cycles of the lines and of one pass of a loop", async () => {
  const { text } = await answer("copy, delay");
  // LDA abs,X 4-5, BEQ 2-3, STA abs,X 5, INX 2, BNE 2-3, JSR 6, JMP 3. In the loop BEQ is not taken and BNE is.
  assert.match(text, /^copy: \(input\) lines 3-9, \$C002-\$C012, 17 bytes, 24-27 cycles when each line runs once, without the routines that JSR calls; loop to line 7: 16-17 cycles per pass$/m);
  assert.match(text, /^delay: \(input\) lines 11-13, \$C015-\$C018, 4 bytes, 10-11 cycles when each line runs once; loop to line 12: 5 cycles per pass$/m);
  assert.match(text, /^ {2}12 \$C016 D0 FD 2-3cy \| bne delay$/m);
});

test("a loop whose branch goes to another page needs one cycle more", async () => {
  const { text } = await answer("loop", "* = $10fd\nloop: inx\n dex\n iny\n bne loop\n rts");
  assert.match(text, /loop to line 5: 10 cycles per pass/); // three times 2, and 4 for the branch
});

test("data ends at the next label, and an address, a line and a range name their lines", async () => {
  const { text } = await answer("table, $C003, 5, 9-10");
  assert.match(text, /^table: \(input\) lines 14-15, \$C019-\$C01E, 6 bytes$/m);
  assert.match(text, /^\$C003: \(input\) line 3, \$C002-\$C004/m);
  assert.match(text, /^5: \(input\) line 5, \$C007/m);
  assert.match(text, /^9-10: \(input\) lines 9-10, /m);
});

test("a name that is not in the program is answered with similar labels", async () => {
  const { text } = await answer("cop, nothing, 900");
  assert.match(text, /^cop: no such label; there are copy\.$/m);
  assert.match(text, /^nothing: no such label\.$/m);
  assert.match(text, /^900: no line of the program/m);
});

test("without a folder for the files the parts are still answered", async () => {
  const blocked = path.join(state, "blocked");
  fs.writeFileSync(blocked, "");
  process.env.C64BRIDGE_STATE_DIR = blocked;
  try {
    const { text, files } = await answer("delay");
    assert.equal(files, undefined);
    assert.match(text, /^The listing could not be written: /);
    assert.match(text, /5 cycles per pass/);
  } finally { process.env.C64BRIDGE_STATE_DIR = state; }
});

test("the label file tells numbers from places, so an address keeps the name of its routine", async () => {
  const source = "BONUS = 2100\nyellow = 7\n* = $0811\ndraw: ldx #yellow\n lda #<BONUS\n rts\n .fill 40, 0\n";
  const { files } = await answer(true, source);
  const read = parseSymbolFile(fs.readFileSync(files.labels, "utf8"));
  const { symbols } = assemblyToPrgDetailed(source);
  assert.deepEqual([...constantsOf(read)].sort(), ["BONUS", "yellow"]);
  assert.deepEqual(new Map(read), new Map(symbols));
  assert.equal(constantsOf(read).has("draw"), false);
});

test("a line number without a file belongs to the main source, also when an include has the first output", async () => {
  const main = '* = $c000\n .include "head.inc"\n lda #1\n sta $d020\n rts\n';
  for (const fileName of ["/work/mm.asm", undefined]) {
    const options = { ...(fileName ? { fileName } : {}), resolveInclude: () => ({ contents: " nop\n nop\n nop\n nop\n", fileName: "/work/head.inc" }) };
    const { listing: entries } = assembleWithDiagnostics(main, options);
    const { symbols, prg } = assemblyToPrgDetailed(main, options);
    const { text } = await answerListing({ entries, symbols, prg, listing: "3-5", fileName });
    assert.match(text, fileName ? /^3-5: mm\.asm lines 3-5/m : /^3-5: \(input\) lines 3-5/m);
    assert.match(text, /lda #1/);
  }
});
