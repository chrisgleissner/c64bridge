// VICE experiments for banking facts that the CPU can observe (gating: test/helpers/knowledgeVice.mjs; the emulator runs behind the MCP server):
// what the CPU reads at $A000, $D000 and $E000 for each $01 mode, writes through ROM, DDR pull-ups, and which VIC banks show the
// character ROM. The expectations come from test/fixtures/knowledge/cpu-mem/banking-vice-3.10.json (VICE source) and rom-signatures.json
// (ROM bytes); the experiment checks the running emulator against them. Without VICE the experiments are skipped (a failure under KNOWLEDGE_VICE=1); the comparison
// logic is also tested here without VICE.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realViceSession } from "../helpers/gd1Vice.mjs";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest, withViceLock } from "../helpers/knowledgeVice.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
const banking = json("test/fixtures/knowledge/cpu-mem/banking-vice-3.10.json");
const sig = json("test/fixtures/knowledge/cpu-mem/rom-signatures.json");
const first = (hex) => parseInt(hex.slice(0, 2), 16);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Expected CPU read of $A000, $D000 and $E000 for CPU-port mode 0-7 with $A5 in the RAM under each of them. */
export function expectedReads(mode) {
  const c = banking.configs[mode];
  return {
    a000: c.a000 === "basic" ? first(sig.basicAtA000) : 0xa5,
    d000: c.d000 === "chargen" ? first(sig.chargenAtD000) : c.d000 === "ram" ? 0xa5 : null, // null: I/O register, any value except the two above
    e000: c.e000 === "kernal" ? first(sig.kernalAtE000) : 0xa5,
  };
}

export function compareReads(observed) {
  const problems = [];
  for (let mode = 0; mode < 8; mode++) {
    const want = expectedReads(mode);
    const got = observed[mode];
    if (got.a000 !== want.a000) problems.push(`mode ${mode}: $A000 read ${got.a000.toString(16)}, expected ${want.a000.toString(16)}`);
    if (got.e000 !== want.e000) problems.push(`mode ${mode}: $E000 read ${got.e000.toString(16)}, expected ${want.e000.toString(16)}`);
    if (want.d000 !== null && got.d000 !== want.d000) problems.push(`mode ${mode}: $D000 read ${got.d000.toString(16)}, expected ${want.d000.toString(16)}`);
  }
  return problems;
}

knowledgeTest(["MEM-004"], "the experiment's comparison accepts the expected reads and rejects a wrong mode table (negative case)", () => {
  const good = Array.from({ length: 8 }, (_, m) => { const e = expectedReads(m); return { a000: e.a000, d000: e.d000 ?? 0, e000: e.e000 }; });
  assert.deepEqual(compareReads(good), []);
  const wrong = good.map((g) => ({ ...g }));
  wrong[6].a000 = first(sig.basicAtA000); // BASIC visible with LORAM=0 would be wrong
  assert.match(compareReads(wrong)[0], /mode 6: \$A000 read 94, expected a5/);
  wrong[6].a000 = good[6].a000;
  wrong[1].d000 = 0xa5; // RAM instead of the character ROM at %001
  assert.match(compareReads(wrong)[0], /mode 1: \$D000/);
});

const program = `
* = $C800
start:  sei
        lda #$34
        sta $01
        lda #$A5
        sta $A000
        sta $D000
        sta $E000
        ldx #0
next:   txa
        ora #$30
        sta $01
        lda $A000
        sta $CA00,x
        lda $D000
        sta $CA08,x
        lda $E000
        sta $CA10,x
        inx
        cpx #8
        bne next
        lda #$37
        sta $01
        lda #$5A
        sta $A000
        sta $E000
        lda #$33
        sta $01
        lda #$5B
        sta $D000
        lda #$34
        sta $01
        lda $A000
        sta $CA30
        lda $E000
        sta $CA31
        lda $D000
        sta $CA32
        lda #$A5
        sta $A000
        lda #$00
        sta $00
        lda $A000
        sta $CA33
        lda #$2F
        sta $00
        lda $A000
        sta $CA34
        lda #$37
        sta $01
        lda #$FF
        sta $CA3F
done:   jmp done
`;

const vicProgram = `
* = $C800
start:  sei
        lda #$34
        sta $01
        lda #0
        sta idx
prep:   lda idx
        asl
        asl
        asl
        asl
        asl
        asl
        sta bank
        ; zero the character image at VIC $1000
        clc
        adc #$10
        sta $FC
        lda #0
        sta $FB
        ldx #8
        jsr fill
        ; sprite block $80 at VIC $2000
        lda bank
        clc
        adc #$20
        sta $FC
        lda #0
        sta $FB
        lda #$FF
        ldx #1
        jsr fill
        ; screen at VIC $0400, all screen code 1
        lda bank
        clc
        adc #$04
        sta $FC
        lda #0
        sta $FB
        lda #1
        ldx #4
        jsr fill
        ; sprite 0 pointer at VIC $07F8
        lda bank
        clc
        adc #$07
        sta $FC
        lda #$F8
        sta $FB
        ldy #0
        lda #$80
        sta ($FB),y
        inc idx
        lda idx
        cmp #4
        bne prep
        lda #$35
        sta $01
        ldx #0
bankloop: lda $DD00
        and #$FC
        sta tmp
        txa
        eor #3
        ora tmp
        sta $DD00
        lda #$14
        sta $D018
        lda #$01
        sta $D015
        lda #$30
        sta $D000
        lda #$70
        sta $D001
        lda $D01F
        jsr waitframe
        jsr waitframe
        lda $D01F
        sta $CB00,x
        inx
        cpx #4
        bne bankloop
        lda #$FF
        sta $CB0F
done:   jmp done
fill:   ldy #0
fl:     sta ($FB),y
        iny
        bne fl
        inc $FC
        dex
        bne fl
        rts
waitframe: lda $D012
        cmp #$F0
        bne waitframe
wf2:    lda $D012
        cmp #$F0
        beq wf2
wf3:    lda $D012
        cmp #$F0
        bne wf3
        rts
bank:   .byte 0
tmp:    .byte 0
idx:    .byte 0
`;

async function readBytes(call, address, length) {
  const data = await call("c64_memory", { op: "read", address, length });
  return [...data.hexData.replace(/^\$/, "").matchAll(/../g)].map((m) => parseInt(m[0], 16));
}

async function runAndWait(call, source, flagAddress) {
  await call("c64_program", { op: "upload_run_asm", program: source });
  for (let attempt = 0; attempt < 30; attempt++) {
    await delay(1_000);
    const [flag] = await readBytes(call, flagAddress, 1);
    if (flag === 0xff) return;
  }
  throw new Error("the experiment program did not finish");
}

viceKnowledgeTest(["MEM-001", "MEM-004", "MEM-006", "MEM-007", "MEM-008"], "real VICE: reads at $A000, $D000, $E000 in the 8 CPU-port modes, writes under ROM, and DDR pull-ups", { display: true }, async (t, vice) => {
  await withViceLock(() => realViceSession({ port: 6540, display: ":140", vice }, async (call) => {
    await runAndWait(call, program, "$CA3F");
    const table = await readBytes(call, "$CA00", 0x18);
    const observed = Array.from({ length: 8 }, (_, m) => ({ a000: table[m], d000: table[8 + m], e000: table[16 + m] }));
    assert.deepEqual(compareReads(observed), [], JSON.stringify(observed));
    const after = await readBytes(call, "$CA30", 5);
    assert.equal(after[0], 0x5a); // write to $A000 under BASIC landed in RAM
    assert.equal(after[1], 0x5a); // write to $E000 under KERNAL landed in RAM
    assert.equal(after[2], 0x5b); // write to $D000 under the character ROM landed in RAM
    assert.equal(after[3], first(sig.basicAtA000)); // DDR = 0: the banking lines are pulled up, BASIC visible although $01 data is $34
    assert.equal(after[4], 0xa5); // DDR = $2F again: $01 data $34 means all RAM
  }));
});

viceKnowledgeTest(["MEM-001"], "real VICE: $01 reads $37 after the KERNAL has started", { display: true }, async (t, vice) => {
  await withViceLock(() => realViceSession({ port: 6541, display: ":141", vice }, async (call) => {
    const [ddr, dataRegister] = await readBytes(call, "$0000", 2);
    assert.equal(ddr, 0x2f);
    assert.equal(dataRegister, 0x37);
  }));
});

viceKnowledgeTest(["MEM-009", "MEM-010"], "real VICE: the VIC sees the character ROM at VIC $1000 in banks 0 and 2 and RAM in banks 1 and 3 (sprite-background collision)", { display: true }, async (t, vice) => {
  await withViceLock(() => realViceSession({ port: 6542, display: ":142", vice }, async (call) => {
    await runAndWait(call, vicProgram, "$CB0F");
    const collision = await readBytes(call, "$CB00", 4);
    assert.deepEqual(collision.map((v) => v & 1), [1, 0, 1, 0], JSON.stringify(collision));
  }));
});
