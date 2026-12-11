// REU register and command behaviour (data/ultimate/reu.md "Registers", "Command bytes", "Pitfalls"; data/gamedev/architecture.md
// overlay and 64 KB rows). One program runs the transfers and leaves the registers and the data in C64 RAM; the host judges
// them (reuRegisters.mjs). The $DF18-$DF1F window is read by a second program with the Command Interface switched off.
// The REU of the Ultimates is enabled with 16 MB for the run; VICE runs with -reu -reusize 16384. The case changes
// RAM Expansion Unit, REU Size and, on the Ultimates, Command Interface; the runner restores them.
import { decodeRegisters, hex } from "../reuProgram.mjs";
import { BASE, LEN, P, Q, registersProgram, S, uciWindowProgram } from "../reuRegisters.mjs";

const CAT = "C64 and Cartridge Settings";

const slice = (mem, addr, n) => [...mem.subarray(addr - BASE, addr - BASE + n)];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Judge a memory image (`LEN` bytes from $C000). target: "vice" or an Ultimate (u64, c64u, u2). Returns { observed, checks }
 * where each check is { key, ok, detail, ids }.
 */
export function judge(mem, target) {
  const vice = target === "vice";
  const reg = (slot) => decodeRegisters(slice(mem, slot, 11));
  const at = (addr) => mem[addr - BASE];
  const stash = reg(S.stash), autoload = reg(S.autoload), len0 = reg(S.len0), fixC64 = reg(S.fixC64), fixReu = reg(S.fixReu), verify = reg(S.verify);
  const out = [];
  const add = (key, ok, detail, ids) => out.push({ key, ok: Boolean(ok), detail, ids });
  const j = JSON.stringify;
  const h = (n, w = 4) => `$${hex(n, w)}`;
  add("a 16-byte stash without autoload leaves the C64 address register one past the last byte ($C410)", stash.c64 === 0xc410, h(stash.c64), ["REU-032"]);
  add("after the transfer both base addresses point past the last byte (REU $010010) and the length reads 1", stash.reu === 0x010010 && stash.length === 1 && stash.c64 === 0xc410, j({ c64: h(stash.c64), reu: h(stash.reu, 6), length: stash.length }), ["REU-041"]);
  add("with autoload the address registers and the length are restored (C64 $C400, REU $010000, length 16)", autoload.c64 === 0xc400 && autoload.reu === 0x010000 && autoload.length === 16, j({ c64: h(autoload.c64), reu: h(autoload.reu, 6), length: autoload.length }), ["REU-042"]);
  add("a second transfer started by writing only $DF01 repeats the first (the changed C64 data is stashed)", same(slice(mem, S.autoloadBack, 16), Q), Buffer.from(slice(mem, S.autoloadBack, 16)).toString("hex"), ["REU-042"]);
  const back = slice(mem, S.len0Back, 3);
  add("length 0 moves 65,536 bytes: the REU address advances by $010000 (to $030000), the first and last byte of the block are written and the byte after it is not", len0.reu === 0x030000 && len0.length === 1 && back[0] === Q[0] && back[1] === Q[0] && back[2] === 0xee, j({ reu: h(len0.reu, 6), length: len0.length, back }), ["REU-034"]);
  const wantLeft = vice ? 10 : 11, wantC64 = vice ? 0xc676 : 0xc675;
  add(`the length register reads the bytes not yet processed: after a verify mismatch at byte 5 of 16 it holds ${wantLeft}`, verify.length === wantLeft && verify.c64 === wantC64, j({ length: verify.length, c64: h(verify.c64) }), ["REU-034"]);
  add("a fetch with $DF0A = $80 writes every REU byte to one C64 address: it holds the last byte, its neighbour is untouched and the C64 address register does not advance", at(S.fixC64Data) === Q[15] && slice(mem, S.fixC64Data + 1, 31).every((b) => b === 0) && fixC64.c64 === S.fixC64Data && fixC64.reu === 0x010010, j({ first: at(S.fixC64Data), c64: h(fixC64.c64), reu: h(fixC64.reu, 6) }), ["REU-049"]);
  add("a fetch with $DF0A = $40 fills memory with the byte at the fixed REU address, and the REU address register does not advance", slice(mem, S.fixReuData, 16).every((b) => b === Q[0]) && at(S.fixReuData + 16) === 0 && fixReu.reu === 0x010000 && fixReu.c64 === S.fixReuData + 16, j({ data: Buffer.from(slice(mem, S.fixReuData, 17)).toString("hex"), reu: h(fixReu.reu, 6), c64: h(fixReu.c64) }), ["REU-050"]);
  add("a swap exchanges the two blocks: the C64 holds the REU data and the REU holds the C64 data", same(slice(mem, S.swapC64, 16), Q) && same(slice(mem, S.swapReu, 16), P), j({ c64: slice(mem, S.swapC64, 16), reu: slice(mem, S.swapReu, 16) }), ["REU-043"]);
  const f1 = at(S.fault1), f2 = at(S.fault2);
  add("after a verify mismatch the first read of $DF00 shows FAULT and the second shows no flag", (f1 & 0x20) !== 0 && (f2 & 0xe0) === 0, j({ first: h(f1, 2), second: h(f2, 2) }), ["REU-047", "REU-153"]);
  const irqCount = at(S.irqCount), irqStatus = at(S.irqStatus);
  add("an interrupt on end of block (mask $C0) is taken once, with IRQ pending and END OF BLOCK read in the handler, and reading $DF00 there ends it", irqCount === 1 && (irqStatus & 0xc0) === 0xc0, j({ count: irqCount, status: h(irqStatus, 2) }), ["REU-153"]);
  const ffBefore = at(S.ffBefore), ffAfter = at(S.ffAfter);
  add("a command written with bit 4 clear ($81) does not run before $FF00 is written: END OF BLOCK is clear and the C64 memory is unchanged; after the write to $FF00 the 16 bytes are there", (ffBefore & 0x40) === 0 && at(S.ffByte) === 0 && (ffAfter & 0x40) !== 0 && same(slice(mem, S.ffData, 16), P), j({ before: h(ffBefore, 2), byte: at(S.ffByte), after: h(ffAfter, 2), data: slice(mem, S.ffData, 16) }), ["REU-081", "REU-153"]);
  const io = slice(mem, S.io, 6);
  add("a transfer into $D020/$D021 with $01 = $35 goes to the VIC registers (2, 5); a transfer started by the $FF00 trigger with $01 = $34 goes to the RAM under them (7, 9) and leaves the VIC registers unchanged", (io[0] & 15) === 2 && (io[1] & 15) === 5 && io[2] === 7 && io[3] === 9 && (io[4] & 15) === 2 && (io[5] & 15) === 5, j(io), ["REU-081"]);
  const wrap = slice(mem, S.wrap, 6);
  add("the C64 address wraps at $FFFF: a fetch of 8 bytes at $FFFC puts bytes 0-3 at $FFFC-$FFFF and bytes 6-7 at $0002-$0003", wrap[0] === 0xc6 && wrap[1] === 0xc7 && same(wrap.slice(2), [0xa0, 0xa1, 0xa2, 0xa3]), j(wrap), ["REU-048"]);
  const idle = slice(mem, S.idle, 10), after = slice(mem, S.idleAfterWrite, 10);
  add("$DF0B and $DF0F-$DF17 read $FF while the REU is idle", idle.every((b) => b === 0xff), Buffer.from(idle).toString("hex"), ["REU-055"]);
  add("writes to $DF00 and to $DF0B, $DF0F-$DF17 change nothing: those registers still read $FF and the flags of the last transfer are still there", after.every((b) => b === 0xff) && (at(S.statusAfterWrite) & 0xe0) === 0x40, j({ after: Buffer.from(after).toString("hex"), status: h(at(S.statusAfterWrite), 2) }), ["REU-056"]);
  const d6 = slice(mem, S.df06, 3);
  add("$DF06 bits 7-3 read 1 (written $00, $03, $FF: read $F8, $FB, $FF)", same(d6, [0xf8, 0xfb, 0xff]), Buffer.from(d6).toString("hex"), ["REU-094"]);
  return {
    observed: {
      stash, autoload, len0, fixC64, fixReu, verify, faultReads: [f1, f2], staleFaultReads: [at(S.stale1), at(S.stale2)], irq: { count: irqCount, status: irqStatus }, ff00: { before: ffBefore, after: ffAfter },
      io, wrap, idle, after, statusAfterWrite: at(S.statusAfterWrite), df06: d6,
    },
    checks: out,
  };
}

/**
 * Judge the $DF18-$DF1F window run: each of the eight addresses is read 32 times. An address the REU drives answers with the
 * REU register value, which is $FF for every address outside $DF00-$DF0A (the idle registers), so all 32 reads of it are $FF.
 * The REU does not drive an address when at least one of its 32 reads is not $FF. As a control the unused $DE40-$DE47 are read
 * the same way: when all of those reads are $FF too, the bus floats high on this device, $FF says nothing about the REU, and
 * the run is inconclusive. mem[0..7] hold the $FF counts per window address, mem[8..15] those of the control addresses.
 */
export function judgeUciWindow(mem) {
  const ff = [...mem.subarray(0, 8)], control = [...mem.subarray(8, 16)], first = [...mem.subarray(0x10, 0x18)];
  const inconclusive = control.every((n) => n === 32);
  return {
    observed: { ffReadsPerAddress: ff, controlFfReads: control, firstReads: first }, inconclusive, ok: !inconclusive && ff.every((n) => n < 32),
    detail: `$FF reads of 32 per address $DF18-$DF1F: ${ff.join(" ")}; control $DE40-$DE47: ${control.join(" ")}; first reads ${Buffer.from(first).toString("hex")}`,
  };
}

const ULT_ONLY = ["REU-043", "REU-056"];

export default {
  assertions: ["A:REU-032", "A:REU-034", "A:REU-041", "A:REU-042", "A:REU-043", "A:REU-047", "A:REU-048", "A:REU-049", "A:REU-050", "A:REU-055", "A:REU-056", "A:REU-057", "A:REU-081", "A:REU-094", "A:REU-153"],
  targets: ["u64", "c64u", "u2", "vice"],
  viceArgs: ["-reu", "-reusize", "16384"],
  description: "REU registers and commands: advancing addresses, length 0, autoload, fixed addresses, swap, FAULT and IRQ flags, $FF00 trigger, I/O overlay, C64 address wrap, idle registers, $DF18-$DF1F",
  timeoutMs: 180000,
  async run(ctx) {
    const vice = ctx.target === "vice";
    if (!vice) {
      await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
      await ctx.configSet(CAT, "REU Size", "16 MB");
    }
    const go = async (src, addr, len) => {
      await ctx.runPrg(src);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1000, timeoutMs: 20000 });
      return ctx.readmem(addr, len);
    };
    const mem = await go(registersProgram(), 0xc000, LEN);
    const { observed, checks } = judge(mem, ctx.target);
    ctx.observe("registers", observed);
    ctx.expect("registers", "reu.md Registers/Command bytes/Pitfalls: see the check texts");
    for (const c of checks) {
      const ids = ULT_ONLY.filter((id) => c.ids.includes(id) && vice);
      if (ids.length) continue; // stated for the Ultimates only
      ctx.check(c.key, c.ok, c.detail, c.ids);
    }
    if (vice) ctx.notApplicable(["REU-043", "REU-056", "REU-057"], "the registry lists the Ultimates only; the VICE values are recorded");
    // $DF18-$DF1F belong to UCI: with the Command Interface off, no read of them returns the $FF that a driven REU register gives.
    if (!vice) {
      await ctx.configSet(CAT, "Command Interface", "Disabled");
      const w = await go(uciWindowProgram(), 0xc000, 0x20);
      const r = judgeUciWindow(w);
      ctx.observe("uciWindow", r.observed);
      if (r.inconclusive) ctx.notApplicable("REU-057", `the unused $DE40-$DE47 read $FF in all 32 reads too: the bus floats high on this device, so $FF does not tell a driven register from an open bus (${r.detail})`);
      else ctx.check("at each of $DF18-$DF1F at least one of 32 reads is not $FF with the Command Interface off (an address the REU drives returns $FF in all 32)", r.ok, r.detail, "REU-057");
    }
  },
};
