// The stable raster routine of c64://gamedev/techniques section 1 in x64sc, PAL and NTSC. A CIA timer that runs exactly one frame
// is read at `stable`: the same value in every frame means the same cycle. Gating is in test/helpers/knowledgeVice.mjs.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { viceKnowledgeTest } from "../helpers/knowledgeVice.mjs";
import { servedBlock, servedBlocks, withMachine } from "../helpers/servedCode.mjs";
import { assemblyToPrgDetailed } from "../../src/tools/translation/assembler.js";
import { assemble64tass, have64tass, skipOrFail64tass } from "./gdevSupport.mjs";

const TECHNIQUES = "c64://gamedev/techniques";
const routine = () => servedBlock(TECHNIQUES, "Stable raster", "asm");
const replace = (text, from, to) => { assert.equal(text.split(from).length, 2, from); return text.replace(from, to); };
const MODELS = [{ arg: "-pal", cycles: 63 * 312 }, { arg: "-ntsc", cycles: 65 * 263 }];

/** Counts, per frame, the timer value at `stable` in $C200 and the outcome of the second $D012 read in $C000 (equal) or $C001. */
const COUNT = `stable: php
        ldx $dd04
        inc $c200,x
        pla
        and #2
        bne equal
        inc $c001
        jmp counted
equal:  inc $c000
counted:
`;

/** The setup of section 1 with the served routine. The main loop has instructions of 2 to 7 cycles, so the interrupt starts at different cycles. */
function program({ cycles }, source) {
  const setup = servedBlocks(TECHNIQUES).find((b) => b.text.includes("irq_top: pha")).text;
  const start = replace(replace(replace(replace(setup.slice(0, setup.indexOf("irq_top: pha")),
    "#<irq_top", "#<irq1"), "#>irq_top", "#>irq1"), "lda #50\n", "lda #LINE\n"), "main:   jmp main          ; main loop; never fall through into nmi\n", `main:   inc $c800,x
        inx
        bne main
        lda $c7ff,x
        nop
        jmp main
`);
  const detect = servedBlocks(TECHNIQUES).find((b) => b.text.startsWith("detect: lda $d011")).text;
  return `* = $0810
        sei
        ldx #0
        txa
clear:  sta $c000,x
        sta $c200,x
        inx
        bne clear
        lda #$5a
        sta $c002
        jsr detect
        sta pal
        lda #<(${cycles}-1)
        sta $dd04
        lda #>(${cycles}-1)
        sta $dd05
        lda #$11
        sta $dd0e
${start}
${detect}
        .align 256
${source}`;
}

async function count(vice, model, source) {
  return withMachine(vice, { args: [model.arg] }, async (m) => {
    const built = assemblyToPrgDetailed(program(model, source));
    await m.asm(program(model, source), { wait: false });
    const deadline = Date.now() + 120_000;
    let timer, equal, different;
    while ((await m.peek(0xc002))[0] !== 0x5a) assert.ok(Date.now() < deadline, "the counters are cleared");
    do {
      assert.ok(Date.now() < deadline, "the interrupt runs");
      timer = await m.peek(0xc200, 256);
      [equal, different] = await m.peek(0xc000, 2);
    } while (timer.reduce((a, b) => a + b, 0) < 100);
    // The monitor's raster position at `stable`.
    const at = new Map(built.symbols).get("stable");
    const checkpoint = await m.client.checkpointCreate({ start: at, end: at, stopOnHit: true, enabled: true });
    await m.client.exitMonitor();
    const names = new Map((await m.client.registersAvailable()).map((r) => [r.name, r.id]));
    let position;
    do {
      assert.ok(Date.now() < deadline, "the checkpoint is hit");
      const registers = new Map((await m.client.registersGet()).map((r) => [r.id, r.value]));
      position = registers.get(names.get("PC")) === at ? [registers.get(names.get("LIN")), registers.get(names.get("CYC"))] : undefined;
      if (!position) await m.client.exitMonitor();
    } while (!position);
    await m.client.checkpointDelete(checkpoint.id);
    return { values: timer.filter(Boolean).length, equal, different, position };
  });
}

knowledgeTest(["GDEV-808"], "the stable raster routine assembles to the same bytes with the built-in assembler and 64tass", (t) => {
  const source = program(MODELS[0], routine());
  const built = assemblyToPrgDetailed(source);
  const symbols = new Map(built.symbols);
  assert.equal(symbols.get("irq2") >> 8, symbols.get("stable") >> 8);
  if (!have64tass) return skipOrFail64tass(t, "64tass is required");
  assert.deepEqual([...assemble64tass(source).prg], [...built.prg]);
});

for (const model of MODELS) {
  viceKnowledgeTest(["GDEV-808"], `x64sc ${model.arg}: the code at stable starts in the same cycle of every frame, although IRQ 2 starts 0 or 1 cycle late`, { display: true }, async (t, vice) => {
    const source = replace(routine(), "stable: ;", `${COUNT}        ;`);
    const good = await count(vice, model, source);
    assert.equal(good.values, 1, JSON.stringify(good));
    assert.ok(good.equal > 0 && good.different > 0, `both cases occur: ${JSON.stringify(good)}`);
    assert.deepEqual(good.position, [102, 3]);
    // Control: two more cycles in the delay, and the start varies.
    const late = await count(vice, model, replace(source, "        lda pal\n", "        nop\n        lda pal\n"));
    assert.ok(late.values > 1, JSON.stringify(late));
  });
}

/**
 * A main loop that expects its registers and the stack pointer to stay as they are; $C004 tells a lost register, $C005 a lost or added
 * stack byte. Each pass sets $C008 to 1.
 */
const WATCH = `main:   tsx
        stx $c006
again:  lda #$11
        ldx #$22
        ldy #$33
check:  pha
        lda #1
        sta $c008
        pla
        cmp #$11
        bne lost
        cpx #$22
        bne lost
        cpy #$33
        bne lost
        tsx
        cpx $c006
        bne shifted
        ldx #$22
        jmp check
shifted: lda #1
        sta $c005
        jmp main
lost:   lda #1
        sta $c004
        jmp again
`;

/**
 * What the main loop has lost after 256 interrupts, or as soon as it has lost something. `stopped`: a whole frame without a pass of the
 * loop. A frame of IRQ 2 that stays on the stack makes RTI jump to an address made of the registers, so the loop may never run again
 * and cannot tell what it lost.
 */
async function losses(vice, source) {
  const text = program(MODELS[0], replace(source, "stable: ;", `stable: lda $c008
        cmp #2
        bne passed
        inc $c009
passed: lda #2
        sta $c008
        inc $c003
        bne few
        inc $c007
few:    ;`));
  const start = text.indexOf("main:   inc $c800,x"), end = text.indexOf("jmp main\n", start) + "jmp main\n".length;
  return withMachine(vice, { args: ["-pal"] }, async (m) => {
    await m.asm(replace(text.slice(0, start) + WATCH + text.slice(end), "        sta $c002\n", "        sta $c002\n        lda #1\n        sta $c008\n"), { wait: false });
    const deadline = Date.now() + 120_000;
    while ((await m.peek(0xc002))[0] !== 0x5a) assert.ok(Date.now() < deadline, "the counters are cleared");
    for (;;) {
      const [registers, stack, , many, , stopped] = await m.peek(0xc004, 6);
      if (registers || stack || stopped || many) return { registers, stack, stopped };
      assert.ok(Date.now() < deadline, "the interrupt runs");
    }
  });
}

viceKnowledgeTest(["GDEV-808"], "x64sc -pal: IRQ 2 restores the registers that IRQ 1 saved, and leaves the stack as it was", { display: true }, async (t, vice) => {
  assert.deepEqual(await losses(vice, routine()), { registers: 0, stack: 0, stopped: 0 });
  // Controls: without the TXS the frame of IRQ 2 stays on the stack, and without the TAX the X register is lost, which the loop
  // can also notice where X holds the stack pointer.
  for (const [from, to] of [["irq2:   txs ", "irq2:   nop "], ["        pla\n        tax\n", "        pla\n        nop\n"]]) {
    const lost = await losses(vice, replace(routine(), from, to));
    assert.ok(lost.stack > 0 || lost.registers > 0 || lost.stopped > 0, `${from}: ${JSON.stringify(lost)}`);
  }
});

/** The routine with other code at `stable`, on another line, in the setup of section 1 after `prepare`. */
const effect = (line, code, prepare) => replace(program(MODELS[0], replace(replace(routine(), "LINE = 100 ", `LINE = ${line} `), "stable: ; ... cycle-exact code, always from the same cycle of LINE+2 ...\n", `stable:\n${code}`)),
  "        lda #$5a\n", `${prepare}        lda #$5a\n`);
const poke = (...pairs) => pairs.map(([value, address]) => `        lda #${value}\n        sta ${address}\n`).join("");

/** Runs the program and returns pictures of different frames: rows of colours, where column 136 is sprite X 24 and row 50 is raster line 51. */
function pictures(vice, args, source, memory, count) {
  return withMachine(vice, { args, warp: false }, async (m) => {
    await m.asm(source, { wait: false }); // resets the machine and its memory first
    const deadline = Date.now() + 120_000;
    while ((await m.peek(0xc002))[0] !== 0x5a) assert.ok(Date.now() < deadline, "the program runs");
    for (const [address, bytes] of memory) await m.client.memSet(address, bytes);
    await m.client.exitMonitor();
    const seen = [];
    for (let i = 0; i < count; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const d = await m.client.displayGet();
      await m.client.exitMonitor();
      seen.push(Array.from({ length: d.debugHeight }, (_, row) => [...d.pixels.subarray(row * d.debugWidth, (row + 1) * d.debugWidth)]));
    }
    return seen;
  });
}

viceKnowledgeTest(["GDEV-831"], "x64sc -pal: the served loop opens both side borders and shows a whole sprite in the right one", { display: true }, async (t, vice) => {
  const code = servedBlock(TECHNIQUES, "Open side border", "asm");
  // A solid sprite at X 338; border red, background blue.
  const source = effect(248, code, poke([1, "$d015"], [251, "$d001"], [82, "$d000"], [1, "$d010"], [1, "$d027"], ["$c8", "$d016"], [13, "$07f8"], [2, "$d020"], [6, "$d021"], [0, "$3fff"]));
  const sprite = [[0x0340, Buffer.alloc(63, 0xff)]];
  for (const picture of await pictures(vice, ["-pal"], source, sprite, 5)) {
    for (let row = 251; row < 272; row += 1) {
      const line = picture[row];
      assert.ok(line.slice(450, 474).every((colour) => colour === 1), `row ${row}: ${line.slice(430, 500)}`);
      assert.ok([...line.slice(104, 450), ...line.slice(474, 488)].every((colour) => colour === 6), `row ${row}: ${line.slice(90, 140)}`);
    }
    assert.ok(picture[200].slice(460, 480).every((colour) => colour === 2), "the border of the text lines is closed");
  }
  const [cut] = await pictures(vice, ["-pal"], replace(source, "lda #82\n", "lda #88\n"), sprite, 1);
  assert.deepEqual([...new Set(cut[260].slice(456, 474)), ...new Set(cut[260].slice(474, 488))], [1, 6], "X 344: nothing beyond X 361");
  const late = await pictures(vice, ["-pal"], replace(source, "bne delay\n", "bne delay\n        nop\n"), sprite, 1);
  assert.ok(late[0][260].slice(456, 480).every((colour) => colour === 2), "two cycles later the border stays");
});

viceKnowledgeTest(["GDEV-832"], "x64sc: the served FLI loop gives every line the colours of its own screen, PAL and NTSC", { display: true }, async (t, vice) => {
  const [code, tables] = servedBlocks(TECHNIQUES).filter(({ heading, lang }) => heading.startsWith("FLI") && lang === "asm").map(({ text }) => text);
  const source = `tab18 = $3000\ntab11 = $3100\n${replace(effect(46, code, `        jsr fill\n${poke(["$96", "$dd00"], ["$08", "$d018"], ["$c8", "$d016"])}`), "lda #$1b          ; bit 7", "lda #$3b          ; bit 7")}\n${tables}`;
  const screens = Array.from({ length: 8 }, (_, n) => [0x4000 + n * 0x400, Buffer.alloc(1000, (n + 1) * 17)]);
  const ntsc = replace(replace(source, "bne fwait\n", "bne fwait\n        .fill 4, $ea\n"), "        inx\n        cpx #248", "        inx\n        nop\n        cpx #248");
  for (const [arg, text, first] of [["-pal", source, 1], ["-ntsc", ntsc, 20]]) { // the picture begins at raster line `first`
    for (const picture of await pictures(vice, [arg], text, screens, 4)) {
      const colours = (row) => [...new Set(picture[row].slice(160, 456))];
      for (let line = 51; line <= 250; line += 1) assert.deepEqual(colours(line - first), [((Math.min(line, 247) - 51) & 7) + 1], `${arg} line ${line}`);
      assert.deepEqual([...new Set(picture[100].slice(136, 160))], [15], `${arg}: the left three columns`);
    }
  }
});
