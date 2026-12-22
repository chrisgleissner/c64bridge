// The code of c64://drive/spec and the drive test of c64://basic/pitfalls, taken from the served text, translated by the server's own
// assembler and tokenizer and run on x64sc with a 1541 (true drive emulation, registered DOS ROM) and a prepared D64.
// One emulator run collects the observations of all tests. Gating is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { createD64, servedBlock, servedBlocks, withMachine } from "../helpers/servedCode.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { basicToPrg } from "../../src/tools/translation/basicTokenizer.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const DRIVE = "c64://drive/spec";
const block = (heading, lang = "asm") => servedBlock(DRIVE, heading, lang);
const channel = () => block("Read the drive status (error channel, assembly)");
/** The assembly recipes as complete programs: a block that needs the error channel routines gets them appended. */
const program = {
  save: () => block("Save memory to a file") + channel(),
  load: () => block("Load a file into memory"),
  part1: () => block("Load the next part"),
  sequential: () => block("Write and read a sequential file (assembly)") + channel(),
  directory: () => block("List the directory (assembly)"),
};
/** Replaces text that must be present exactly `count` times, so that a changed block cannot make a variant silently equal the original. */
const change = (text, from, to, count = 1) => {
  assert.equal(text.split(from).length - 1, count, `${JSON.stringify(from)} occurrences`);
  return text.replaceAll(from, to);
};
const prgBytes = (source) => Buffer.from(assemblyToPrgDetailed(source).prg);

let observations;
function observe(vice) {
  observations ??= (async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drive-vice-"));
    const d64 = path.join(dir, "work.d64");
    const part2 = '* = $4000\n        ldx #0\nnext:   lda text,x\n        beq done\n        jsr $ffd2\n        inx\n        bne next\ndone:   rts\ntext:   .text "PART 2 RUNS"\n        .byte 13,0\n';
    createD64(d64, { HELLO: [0x00, 0xc0, 1, 2, 3], SECOND: [0x00, 0x90, 1], DATA: [0x00, 0xc0, 11, 22, 33], PART1: prgBytes(program.part1()), PART2: prgBytes(part2) });
    try {
      return await withMachine(vice, { d64 }, async (m) => {
        const o = {};
        /** Registers that SYS left: A at $030C, status at $030F (bit 0 = carry). */
        const regs = async () => { const r = await m.peek(0x030c, 4); return { a: r[0], x: r[1], y: r[2], carry: r[3] & 1 }; };
        const statusBasic = block("Read the drive status (error channel, BASIC)", "basic");
        o.statusTwice = await m.basic(`${statusBasic}45 IF N=0 THEN N=1:GOTO 10\n`);
        // directory first, while the disk holds only the prepared files
        o.directoryBasic = await m.basic(block("List the directory (BASIC)", "basic"));
        await m.type("PRINT CHR$(147):LIST 10\r");
        o.directoryBasicList = await m.settle("LIST after the directory program");
        o.directoryAsm = await m.asm(program.directory());
        o.directoryAsmRegs = await regs();
        await m.type('PRINT CHR$(147):LOAD"$",8:LIST\r');
        o.directoryOneLine = await m.settle('LOAD"$",8:LIST');
        await m.type("PRINT CHR$(147):LIST\r");
        o.directoryTwoLines = await m.settle("LIST");

        // SAVE and LOAD
        o.save1 = (await m.asm(program.save()), await regs());
        o.save2 = (await m.asm(change(program.save(), ".byte 1,2,3", ".byte 7,8,9")), await regs());
        o.load = (await m.asm(program.load()), await regs());
        o.loaded = await m.peek(0xc000, 4);
        const noScratch = change(program.save(), '.text "S0:SCORES"', '.text "I0:SCORES"');
        o.saveExisting = (await m.asm(change(noScratch, ".byte 1,2,3", ".byte 4,5,6")), await regs());
        o.saveExistingReadst = (await m.asm(change(noScratch, "        jsr status\nsaved:", "        jsr $ffb7\nsaved:")), await regs());
        o.loadAfterRefusal = (await m.asm(program.load()), await m.peek(0xc000, 3));
        o.saveNoDrive = (await m.asm(change(program.save(), "ldx #8", "ldx #9", 2)), await regs());
        o.loadMissing = (await m.asm(change(program.load(), '.text "SCORES"', '.text "NOFILE"')), await regs());
        o.loadNoDrive = (await m.asm(change(program.load(), "ldx #8", "ldx #9")), await regs());

        // a program in two parts, started from the disk as a user does
        await m.reset();
        await m.type('PRINT CHR$(147):LOAD"PART1",8\r');
        await m.settle("LOAD PART1");
        await m.type("PRINT CHR$(147):RUN\r");
        o.parts = await m.until((rows) => rows.join().includes("PART 2 RUNS"), "PART2");
        await m.settle("PART2");

        // sequential files
        const seq = block("Write and read a sequential file (BASIC)", "basic");
        o.seqBasic = await m.basic(seq);
        o.seqBasicMissing = await m.basic(change(seq, '"SCORES,S,R"', '"NOFILE,S,R"'));
        const readBack = seq.split("\n").filter((l) => /^(40|50|60|1[01]0) /.test(l)).join("\n");
        o.seqBasicAppend = await m.basic(`10 OPEN 15,8,15\n20 OPEN 2,8,2,"SCORES,S,A":PRINT#2,"A,B:C":CLOSE 2\n${readBack.replace("INPUT#2,A:", "INPUT#2,A$:").replace("PRINT A:", "PRINT A$;S:")}`);
        o.seqAsm = await m.asm(program.sequential());
        o.seqAsmRegs = await regs();
        // the block as a routine that is called again after a refused open: the first read name does not exist
        const twice = `        jsr log
        jsr keep
        lda #'L'
        sta rname
        jsr log
        jsr keep
        rts
keep:   ldy #0              ; per call: A, status, number of open files ($98)
        sta $c100,y
        php
        pla
        sta $c101,y
        lda $98
        sta $c102,y
        lda keep+1
        clc
        adc #3
        sta keep+1
        rts
`;
        await m.asm(twice + change(program.sequential(), '.text "LOG,S,R"', '.text "XOG,S,R"'));
        o.seqAsmRetry = await m.peek(0xc100, 6);
        const longItem = (extra) => `10 A$="1234567890A":FOR I=1 TO 3:A$=A$+A$:NEXT:A$=A$+"${extra}"\n20 OPEN 15,8,15,"S0:L":OPEN 2,8,2,"L,S,W":PRINT#2,A$:CLOSE 2\n30 OPEN 2,8,2,"L,S,R":INPUT#2,B$:PRINT LEN(B$):CLOSE 2:CLOSE 15`;
        o.item88 = await m.basic(longItem(""));
        o.item89 = await m.basic(longItem("X"));
        const closeTest = (close) => `10 OPEN 15,8,15,"S0:T"\n20 OPEN 2,8,2,"T,S,W":PRINT#2,"ONE"\n30 ${close}\n40 PRINT#2,"TWO":CLOSE 2\n50 OPEN 2,8,2,"T,S,R"\n60 INPUT#2,A$:S=ST:PRINT A$:IF S=0 THEN 60\n70 CLOSE 2:CLOSE 15`;
        o.close15 = await m.basic(closeTest("CLOSE 15:OPEN 15,8,15"));
        o.keep15 = await m.basic(closeTest("REM"));

        o.basicLoad = await m.basic(block("Load a data or machine-code file", "basic"));
        o.basicLoadData = await m.peek(0xc000, 3);

        const rel = block("Write and read records of a relative file", "basic");
        o.rel = await m.basic(rel);
        o.relNew = await m.basic(change(change(change(rel, "BOOK,L", "NEW,L"), "R=20", "R=6", 2), "PRINT#2", "R=7:GOSUB 100:PRINT E:R=6:GOSUB 100:PRINT#2"));
        o.relAgain = await m.basic(rel);
        // record 300 needs the high byte; byte 5 of a record; a text longer than the record; the first byte of the next record is unchanged
        o.relMore = await m.basic(change(rel, "30 R=20:GOSUB 100:PRINT E;E$\n40 PRINT#2,\"EVA,555-1234\"\n50 R=20:GOSUB 100:INPUT#2,N$,T$:PRINT N$;\" \";T$\n60 R=2:GOSUB 100:GET#2,A$:IF A$=CHR$(255) THEN PRINT \"RECORD 2 IS FREE\"\n",
          `30 R=20:GOSUB 100
31 PRINT#15,"P"+CHR$(3)+CHR$(20)+CHR$(0)+CHR$(5):INPUT#2,A$:PRINT "FROM 5: ";A$
32 PRINT#15,"P"+CHR$(3)+CHR$(44)+CHR$(1)+CHR$(1):INPUT#15,E,E$,T,S:PRINT E:PRINT#2,"R300"
33 R=44:GOSUB 100:GET#2,A$:PRINT "44:";ASC(A$)
34 PRINT#15,"P"+CHR$(3)+CHR$(44)+CHR$(1)+CHR$(1):INPUT#15,E,E$,T,S:INPUT#2,A$:PRINT E;A$
35 R=7:GOSUB 100:A$="1234567890":A$=A$+A$+A$+A$
36 PRINT#2,A$:INPUT#15,E,E$,T,S:PRINT "40:";E
37 R=8:GOSUB 100:GET#2,A$:PRINT "8:";ASC(A$)
38 R=7:GOSUB 100:B$="1234567890":B$=LEFT$(B$+B$+B$+B$,39)
39 PRINT#2,B$:INPUT#15,E,E$,T,S:PRINT "39:";E
40 R=7:GOSUB 100:INPUT#2,A$:PRINT LEN(A$)
`));
        const probe = servedBlock("c64://basic/pitfalls", "Check whether a drive", "basic");
        o.probe = await m.basic(probe);
        o.probe9 = await m.basic(change(change(probe, "15,8,15", "15,9,15"), "DRIVE 8", "DRIVE 9", probe.split("DRIVE 8").length - 1));
        return o;
      });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  })();
  if (process.env.KNOWLEDGE_VICE_DEBUG) observations.then((o) => console.error(JSON.stringify(o, null, 1)), (error) => console.error(error));
  return observations;
}
const text = (rows) => rows.join("\n");

knowledgeTest(["DRV-097"], "every assembly block of the drive document assembles alike with the built-in assembler and 64tass, every BASIC block tokenizes", (t) => {
  const blocks = servedBlocks(DRIVE);
  assert.equal(blocks.filter((b) => b.lang === "asm").length, Object.keys(program).length + 1, "each block has a program here");
  assert.ok(blocks.every((b) => ["asm", "basic"].includes(b.lang)));
  for (const b of blocks.filter((x) => x.lang === "basic")) assert.ok(basicToPrg(b.text).length > 20, b.heading);
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  for (const [name, source] of Object.entries(program)) {
    const text = `* = $0810\n${source()}`;
    assert.deepEqual([...assemble64tass(text).prg], [...assemblyToPrgDetailed(text).prg], name);
  }
});

viceKnowledgeTest(["DRV-096"], "the BASIC status block prints the power-up message once and then 0", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(text(o.statusTwice), /73 CBM DOS V2\.6 1541 0 {2}0\n 0 OK 0 {2}0/);
});

viceKnowledgeTest(["DRV-094", "DRV-098", "KRN-032", "KRN-033"], "the SAVE block replaces the file; a refused SAVE returns with the carry clear, READST $80 and status 63, and the old content stays; an absent drive gives A = 5", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.deepEqual([o.save1.carry, o.save1.a, o.save2.carry, o.save2.a], [0, 0, 0, 0]);
  assert.deepEqual([o.load.carry, o.load.x, o.load.y], [0, 0x03, 0xc0], "X/Y is the address after the last byte");
  assert.deepEqual(o.loaded.slice(0, 3), [7, 8, 9], "the second save replaced the first");
  assert.deepEqual([o.saveExisting.carry, o.saveExisting.a], [1, 63]);
  assert.equal(o.saveExistingReadst.a, 0x80, "READST after SAVE; the block reaches it only when SAVE returned with the carry clear");
  assert.deepEqual(o.loadAfterRefusal, [7, 8, 9]);
  for (const r of [o.saveNoDrive, o.loadNoDrive]) assert.deepEqual([r.carry, r.a], [1, 5]);
  assert.deepEqual([o.loadMissing.carry, o.loadMissing.a], [1, 4]);
});

viceKnowledgeTest(["DRV-099"], "part 1, loaded from the disk, loads part 2 and starts it", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(text(o.parts), /PART 2 RUNS/);
});

viceKnowledgeTest(["DRV-100", "DRV-101"], "the sequential file blocks write and read back their data; ST is 64 at the last item; a missing file ends with status 62", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(text(o.seqBasic), /^ 100\n 200\n 300\nREADY\./);
  assert.match(text(o.seqBasicMissing), /^ 62 FILE NOT FOUND\nREADY\./);
  assert.match(text(o.seqBasicAppend), /100 {2}0\n200 {2}0\n300 {2}0\nA 64\nREADY\./, "INPUT# keeps the text before the comma and drops the rest of the appended line");
  assert.match(text(o.item88), /^ 88\nREADY\./);
  assert.match(text(o.item89), /\?STRING TOO LONG {2}ERROR IN 30/);
  assert.match(text(o.seqAsm), /^LINE ONE\nLINE TWO\nREADY\./);
  assert.equal(o.seqAsmRegs.carry, 0);
});

viceKnowledgeTest(["DRV-104"], "the assembly block closes file 2 after a refused open, so that the next call works", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const [a1, p1, open1, a2, p2, open2] = (await observe(vice)).seqAsmRetry;
  assert.deepEqual([a1, p1 & 1, open1], [62, 1, 0], "first call: 62 FILE NOT FOUND, no file left open");
  assert.deepEqual([p2 & 1, open2], [0, 0], `second call with the right name: status ${a2}`);
});

viceKnowledgeTest(["DRV-095"], "closing channel 15 closes the data file of the drive; without that the write succeeds", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(text(o.close15), /^ONE\nREADY\./, "the second PRINT# is lost");
  assert.match(text(o.keep15), /^ONE\nTWO\nREADY\./);
});

viceKnowledgeTest(["DRV-102"], "both directory programs list the files and the BASIC one stays in memory; LOAD\"$\",8:LIST on one line lists nothing", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  for (const rows of [o.directoryBasic, o.directoryAsm, o.directoryTwoLines]) assert.match(text(rows), /0 "WORK {12}" 01 2A\n *1 {4}"HELLO" {12}PRG\n *1 {4}"SECOND" {11}PRG\n[^]*\d+ BLOCKS FREE\./);
  assert.equal(o.directoryAsmRegs.carry, 0);
  assert.match(text(o.directoryBasicList), /10 OPEN 1,8,0,"\$0"/);
  assert.doesNotMatch(text(o.directoryOneLine), /HELLO/);
});

viceKnowledgeTest(["DRV-103"], "the BASIC program loads the file once, to the address in its header, and goes on", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(text(o.basicLoad), /LOADED\nREADY\./);
  assert.deepEqual(o.basicLoadData, [11, 22, 33]);
});

viceKnowledgeTest(["DRV-105", "DRV-106", "DRV-107", "DRV-108"], "the relative file is created or opened, a record behind the end gives status 50 and is written, and a record holds 40 bytes with the RETURN", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.match(text(o.rel), /50 ?RECORD NOT PRESENT\nEVA 555-1234\nRECORD 2 IS FREE\nREADY\.$/);
  assert.match(text(o.relNew), /0 OK\n 50\nEVA 555-1234\nRECORD 2 IS FREE\nREADY\.$/);
  assert.match(text(o.relAgain), /0 OK\nEVA 555-1234\nRECORD 2 IS FREE\nREADY\.$/);
  assert.match(text(o.relMore), /FROM 5: 555-1234\n 50\n44: 255\n 0 R300\n40: 51\n8: 255\n39: 0\n 39\nREADY\.$/);
});

viceKnowledgeTest(["BAS-073"], "OPEN without a name and CLOSE leave ST = 0 for a present drive and a negative ST for an absent one, and the program goes on", { display: true, tools: ["c1541"] }, async (t, vice) => {
  const o = await observe(vice);
  assert.doesNotMatch(text(o.probe), /NO DRIVE|ERROR/);
  assert.match(text(o.probe), /READY\.$/);
  assert.match(text(o.probe9), /NO DRIVE 9\nREADY\.$/);
});
