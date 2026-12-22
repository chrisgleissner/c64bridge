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
