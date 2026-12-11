// REU register and DMA behaviour on the device (data/ultimate/reu.md; audit ultimate-b candidates P-REU-1..6):
//   P-REU-1 (REU-044/045/092/093): registers after a VERIFY mismatch at byte 3 of 8, without and with autoload.
//   P-REU-2 (REU-003/024): REU contents survive a REST machine:reset and a run_prg start (no reboot is used).
//   P-REU-3 (REU-054/055/056): $DF0C-$DF0F read before and after writing $55 (original values written back).
//   P-REU-4 (REU-022/090): REU Size 256 KB and 128 KB: bank 4 / bank 2 offset $10 aliases offset $10 of bank 0.
//   P-REU-5 (REU-072): REU Size 2 MB, a stash of 8 bytes at $07FFFC wraps to $000000 (bits 23-19 fixed).
//   P-REU-6 (REU-061): a CIA 1 timer IRQ requested during a 32 KB stash is handled after the transfer.
// Only REU Size and RAM Expansion Unit are changed (restored by the runner). Fetches write only to $C000-$CFFF.
import { BASIC_STUB } from "../device.mjs";

const hex = (n, w = 2) => n.toString(16).padStart(w, "0");
/** REU DMA: cmd ($90 stash, $91 fetch, $93 verify, $B3 verify with autoload), C64 address, 24-bit REU address, length. */
const dma = (cmd, c64, reu, len) => ` lda #$${hex(c64 & 255)}
 sta $df02
 lda #$${hex(c64 >> 8)}
 sta $df03
 lda #$${hex(reu & 255)}
 sta $df04
 lda #$${hex((reu >> 8) & 255)}
 sta $df05
 lda #$${hex(reu >> 16)}
 sta $df06
 lda #$${hex(len & 255)}
 sta $df07
 lda #$${hex((len >> 8) & 255)}
 sta $df08
 lda #0
 sta $df0a
 lda #$${hex(cmd)}
 sta $df01`;
/** Copy $DF00-$DF0A to `dst` (the read of $DF00 clears its flags). */
const regs = (dst, tag) => ` ldx #0
${tag}: lda $df00,x
 sta $${hex(dst, 4)},x
 inx
 cpx #11
 bne ${tag}`;
const bytes = (addr, list) => list.map((b, i) => ` lda #$${hex(b)}\n sta $${hex(addr + i, 4)}`).join("\n");
const prog = (body) => `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${body}
 lda #$a5
 sta $cfff
hang: jmp hang
`;

const SEED = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88];
const OTHER = [0x11, 0x22, 0x33, 0xee, 0x55, 0x66, 0x77, 0x88];
const MARK = [0xc6, 0x4b, 0x52, 0x45, 0x55, 0x2d, 0x6d, 0x6b];

// P-REU-1: REU $000100 = SEED; C64 $C100 = OTHER; verify $93 then (re-seeded) $B3. Registers to $C200 / $C210.
const verifyProgram = prog(`${bytes(0xc100, SEED)}
${dma(0x90, 0xc100, 0x000100, 8)}
${bytes(0xc100, OTHER)}
 lda $df00
${dma(0x93, 0xc100, 0x000100, 8)}
${regs(0xc200, "r1")}
 lda $df00
${dma(0xb3, 0xc100, 0x000100, 8)}
${regs(0xc210, "r2")}`);

// P-REU-2 part 1: stash MARK to REU $123450.
const markProgram = prog(`${bytes(0xc100, MARK)}
${dma(0x90, 0xc100, 0x123450, 8)}`);
// P-REU-2 part 2: fetch $123450 to $C300.
const markFetch = prog(`${dma(0x91, 0xc300, 0x123450, 8)}`);

// P-REU-3: $DF0C-$DF0F before ($C400), after writing $55 ($C404), then write back the first values.
const extProgram = prog(` ldx #0
e1: lda $df0c,x
 sta $c400,x
 inx
 cpx #4
 bne e1
 lda #$55
 sta $df0c
 sta $df0d
 sta $df0e
 sta $df0f
 ldx #0
e2: lda $df0c,x
 sta $c404,x
 inx
 cpx #4
 bne e2
 ldx #0
e3: lda $c400,x
 sta $df0c,x
 inx
 cpx #4
 bne e3`);

// P-REU-4 / P-REU-5: zero `zeroAt`, stash MARK at `at`, fetch 8 bytes from each `fetch` address to $C500 + 8 i.
const aliasProgram = (zeroAt, at, fetch) => prog(` lda #0
 ldx #7
z: sta $c180,x
 dex
 bpl z
${zeroAt.map((a) => dma(0x90, 0xc180, a, 8)).join("\n")}
${bytes(0xc100, MARK)}
${dma(0x90, 0xc100, at, 8)}
${fetch.map((a, i) => dma(0x91, 0xc500 + 8 * i, a, 8)).join("\n")}`);

// P-REU-6: CIA 2 timer A free-running from $FFFF; CIA 1 timer A one-shot 200 cycles with IRQ; a 32 KB stash from
// $2000 starts a few cycles later. The IRQ handler stores CIA 2 TA at $C600/1 and counts at $C602; after the stash
// the main program stores CIA 2 TA at $C603/4 (before CLI ... the IRQ is taken at the first instruction boundary).
const irqProgram = prog(` lda #0
 sta $c602
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #0
 sta $dd0e
 lda #$ff
 sta $dd04
 sta $dd05
 lda #$11
 sta $dd0e
 lda #200
 sta $dc04
 lda #0
 sta $dc05
 lda #$81
 sta $dc0d
 lda #$19
 sta $dc0e
 lda #$00
 sta $df02
 lda #$20
 sta $df03
 lda #0
 sta $df04
 sta $df05
 sta $df06
 sta $df07
 lda #$80
 sta $df08
 lda #0
 sta $df0a
 lda $dd04
 sta $c605
 lda $dd05
 sta $c606
 cli
 lda #$90
 sta $df01
 ldx $dd04
 ldy $dd05
 sei
 stx $c603
 sty $c604
 jmp done
irq: lda $dd04
 sta $c600
 lda $dd05
 sta $c601
 inc $c602
 lda $dc0d
 jmp $ea81
done:`);

export default {
  assertions: ["A:REU-044", "A:REU-045", "A:REU-092", "A:REU-093", "A:REU-003", "A:REU-024", "A:REU-054", "A:REU-055", "A:REU-022", "A:REU-090", "A:REU-072", "A:REU-061", "A:REU-060"],
  // u2: the U2's REU in the C64U's cartridge port. REU-024 (U64 family), REU-054 and REU-061 (C64U) are recorded only.
  targets: ["u64", "c64u", "u2"],
  description: "REU: registers after a verify mismatch, contents across machine:reset and run_prg, $DF0C-$DF0F, address aliasing at 256 KB / 128 KB, 512 KB wrap at 2 MB, CIA IRQ during a DMA",
  timeoutMs: 180000,
  async run(ctx) {
    const h = (b) => Buffer.from(b).toString("hex");
    const go = async (src, addr, len) => {
      await ctx.runPrg(src);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 800, timeoutMs: 15000 });
      return ctx.readmem(addr, len);
    };
    await ctx.configSet("C64 and Cartridge Settings", "RAM Expansion Unit", "Enabled");
    await ctx.configSet("C64 and Cartridge Settings", "REU Size", "16 MB");

    // P-REU-1
    const v = await go(verifyProgram, 0xc200, 0x20);
    const dec = (r) => ({ status: `$${hex(r[0])}`, c64: `$${hex(r[2] | (r[3] << 8), 4)}`, reu: `$${hex(r[4] | (r[5] << 8) | (r[6] << 16), 6)}`, len: r[7] | (r[8] << 8), df06: `$${hex(r[6])}`, raw: h(r.subarray(0, 11)) });
    const ver = { noAutoload: dec(v.subarray(0, 11)), autoload: dec(v.subarray(16, 27)) };
    ctx.observe("verifyMismatch", ver);
    ctx.expect("verifyMismatch", { ultimateSource: "status FAULT set, EOB clear; C64 $C103, REU $000103, length 5; no autoload (REU-045, REU-092, REU-093)", vice: "C64 $C104, REU $000104, length 4; autoload applied" });
    ctx.check("verify FAULT set, EOB clear (REU-044)", (v[0] & 0x60) === 0x20, ver.noAutoload.status);
    // Mismatch at byte 3 of 8 (C64 $C100, REU $xx0100): registers at the mismatching byte, length 5 left.
    const atMismatch = (r) => (r[2] | (r[3] << 8)) === 0xc103 && (r[4] | (r[5] << 8)) === 0x0103 && (r[7] | (r[8] << 8)) === 5;
    ctx.check("address registers at the mismatching byte, length 5", atMismatch(v.subarray(0, 11)), JSON.stringify(ver.noAutoload), ["REU-045", "REU-092"]);
    ctx.check("autoload not applied after a mismatch", atMismatch(v.subarray(16, 27)), JSON.stringify(ver.autoload), ["REU-045", "REU-093"]);

    // P-REU-2
    await go(markProgram, 0xc100, 8);
    await ctx.reset();
    await ctx.sleep(1500);
    const m = await go(markFetch, 0xc300, 8);
    ctx.observe("markerAfterResetAndRunPrg", { written: h(MARK), read: h(m) });
    const u2 = ctx.target === "u2";
    if (u2) ctx.notApplicable(["REU-024", "REU-054", "REU-061"], "stated for the U64 family or the C64U; the U2 values are recorded");
    ctx.check("REU contents survive machine:reset and run_prg", h(m) === h(MARK), h(m), u2 ? ["REU-003"] : ["REU-003", "REU-024"]);

    // P-REU-3
    const e = await go(extProgram, 0xc400, 8);
    ctx.observe("df0c_df0f", { before: h(e.subarray(0, 4)), afterWrite55: h(e.subarray(4, 8)) });
    ctx.expect("df0c_df0f", "REU-054/055: read $FF, writes ignored (no g_extended)");
    ctx.check("$DF0C-$DF0F read $FF before and after a write of $55", h(e) === "ff".repeat(8), h(e), u2 ? ["REU-055"] : ["REU-054", "REU-055"]);

    // P-REU-4: 256 KB, MARK at $040010 -> read at $000010; 128 KB, MARK at $020010 -> read at $000010.
    const alias = {};
    for (const [size, bank] of [["256 KB", 0x04], ["128 KB", 0x02]]) {
      await ctx.configSet("C64 and Cartridge Settings", "REU Size", size);
      const at = (bank << 16) | 0x10;
      const r = await go(aliasProgram([0x000010, at], at, [0x000010, at]), 0xc500, 16);
      alias[size] = { stashAt: `$${hex(at, 6)}`, fetch000010: h(r.subarray(0, 8)), fetchSame: h(r.subarray(8, 16)) };
      ctx.check(`${size}: bank ${bank} offset $10 aliases $000010 (REU-022)`, h(r.subarray(0, 8)) === h(MARK), alias[size].fetch000010);
    }
    ctx.observe("alias", alias);

    // P-REU-5: 2 MB, MARK stashed at $07FFFC; fetch $07FFFC, $000000 and $080000.
    await ctx.configSet("C64 and Cartridge Settings", "REU Size", "2 MB");
    const w = await go(aliasProgram([0x07fff8, 0x000000, 0x080000], 0x07fffc, [0x07fffc, 0x000000, 0x080000]), 0xc500, 24);
    const wrap = { at07FFFC: h(w.subarray(0, 8)), at000000: h(w.subarray(8, 16)), at080000: h(w.subarray(16, 24)) };
    ctx.observe("wrap512k", wrap);
    ctx.expect("wrap512k", "REU-072: bytes 5-8 of the stash land at $000000, nothing at $080000");
    ctx.check("512 KB wrap (REU-072)", wrap.at000000.startsWith(h(MARK.slice(4))) && wrap.at080000.startsWith("00000000"), JSON.stringify(wrap), ["REU-072", "REU-090"]);

    // P-REU-6
    await ctx.configSet("C64 and Cartridge Settings", "REU Size", "16 MB");
    const q = await go(irqProgram, 0xc600, 7);
    const tIrq = q[0] | (q[1] << 8), tAfter = q[3] | (q[4] << 8), tStart = q[5] | (q[6] << 8);
    const irq = { irqCount: q[2], cyclesStartToIrq: tStart - tIrq, cyclesStartToAfterDma: tStart - tAfter, note: "CIA 2 TA counts down from $FFFF; the timer was armed for 200 cycles before the 32,768-byte stash" };
    ctx.observe("irqDuringDma", irq);
    ctx.expect("irqDuringDma", "REU-061: the IRQ is handled after the transfer (cyclesStartToIrq >= about 32,768), and it is not lost");
    if (!u2) {
      ctx.check("IRQ handled once (REU-061)", q[2] === 1, `count ${q[2]}`, ["REU-061", "REU-060"]);
      ctx.check("IRQ handled after the 32,768-byte transfer (REU-061)", irq.cyclesStartToIrq >= 32768, `${irq.cyclesStartToIrq} cycles`, ["REU-061", "REU-060"]);
    }
  },
};
