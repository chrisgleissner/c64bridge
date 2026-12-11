// Getting data into the REU (data/ultimate/reu.md "Getting data into the REU"; data/gamedev/architecture.md; uci.md LOAD_REU).
// Files are written to /Temp/_kc-scratch by FTP and removed afterwards. The REU is read back by C64 DMA.
//   B: DOS LOAD_REU of a 32-byte file; the address and length words use bits 23-0 and 24-0; a load that reaches the end of
//      the 16 MB is cut with status 02 (UCI-126, REU-126).
//   C: UCI Control LOAD_REU `04 08` with the preload image, REU Preload Disabled: a 32-byte image into a 16 MB REU (REU-122,
//      REU-121, REU-126), and a 131,136-byte image into a 128 KB REU, where the count is the REU size (REU-119, bound).
//   D: REU Preload set to Enabled at run time does not load the image on machine:reset or run_prg (REU-112, REU-118, REU-120).
//   E: C64 activity during a 1 MB LOAD_REU (REU-157): passes of the 51-cycle poll loop against elapsed cycles.
//   A: REST writemem/readmem address range (REU-117).
//   F: runners:modplay (U64, C64U): the MOD lands at REU offset 0 (REU-115), REU Size under modplay (REU-160).
import { HOSTS } from "../device.mjs";
import { SCRATCH_DIR, ftpPut, makeScratch, removeScratch } from "../ftp.mjs";
import { parseSlot } from "../uci-asm.mjs";
import { BASIC_STUB } from "../device.mjs";
import { dma, hex } from "../reuProgram.mjs";
import { CLOSE, CONTROL_LOAD, judgeControl128k, judgeModAtZero, judgeModBeyond, judgeRestReads, judgeRestWrites, judgeRunning, modBig, modFetchProgram, fetchProgram, stashProgram, countOf, DIR, fetch, fileBytes, fillReu, loadReu, modFile, openRead, POLL_CYCLES, program, saveTmo, textOf, TMO_START, writeLocal } from "../reuLoading.mjs";

const CAT = "C64 and Cartridge Settings";
const hexs = (b) => Buffer.from(b).toString("hex");
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

export default {
  assertions: ["A:REU-005", "A:REU-112", "A:REU-115", "A:REU-117", "A:REU-118", "A:REU-119", "A:REU-120", "A:REU-121", "A:REU-122", "A:REU-126", "A:REU-157", "A:REU-160", "A:UCI-126"],
  targets: ["u64", "c64u", "u2"],
  description: "Loading the REU: DOS LOAD_REU address and length bits, cut at 16 MB, Control 04 08 with a smaller or larger image, preload set at run time, C64 activity during LOAD_REU, REST memory range, modplay",
  timeoutMs: 900000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const u2 = ctx.target === "u2";
    const root = "/Temp";
    const names = ["f32.bin", "f128k.bin", "f1m.bin"];
    const left0 = makeScratch(host, root);
    ctx.check("scratch folder", left0, "cannot create the /Temp scratch folder");
    try {
      for (const n of names) ctx.check(`upload ${n}`, ftpPut(host, `${DIR}/${n}`, writeLocal(ctx.workDir, n, fileBytes(n))), `FTP upload of ${n} failed`);
      await ctx.configSet(CAT, "Command Interface", "Enabled");
      await ctx.configSet(CAT, "RAM Expansion Unit", "Enabled");
      await ctx.configSet(CAT, "REU Size", "16 MB");
      const run = async (src, slots, timeoutMs = 60000) => {
        await ctx.writemem(0xcfff, [0]);
        await ctx.runPrg(src);
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 2500, timeoutMs });
        const mem = await ctx.readmem(0xc000, 0xd00);
        return { mem, slots: Array.from({ length: slots }, (_, k) => parseSlot(mem.subarray(k * 128, k * 128 + 128))) };
      };
      const D32 = fileBytes("f32.bin");

      // B: DOS LOAD_REU
      const B = await run(program([
        openRead("f32.bin"), { bytes: loadReu(0x0f0000, 32), after: fetch(0xcc00, 0x0f0000, 32) }, CLOSE,
        openRead("f32.bin"), { bytes: loadReu(0xab0f1000, 0xfe000010), after: fetch(0xcc20, 0x0f1000, 32) }, CLOSE,
        openRead("f32.bin"), { bytes: loadReu(0xfffff8, 32), after: `${fetch(0xcc40, 0xfffff8, 8)}\n${fetch(0xcc50, 0x000000, 16)}` }, CLOSE,
      ], { pre: `${fillReu(0xee, 0xcd00, 0x0f1000, 32, "f1")}\n${fillReu(0xee, 0xcd00, 0x000000, 16, "f2")}` }), 9);
      const at = (a, n) => B.mem.subarray(a - 0xc000, a - 0xc000 + n);
      const r = (k) => `${JSON.stringify(B.slots[k].status)} ${B.slots[k].resp.trim()}`;
      ctx.observe("dosLoadReu", { replies: [1, 4, 7].map(r), plain: hexs(at(0xcc00, 32)), masked: hexs(at(0xcc20, 32)), cut: hexs(at(0xcc40, 8)), cutLowEnd: hexs(at(0xcc50, 16)) });
      ctx.check("LOAD_REU of a 32-byte file to REU $0F0000: the REU holds the file bytes, from offset 0, without a header", same(at(0xcc00, 32), D32), hexs(at(0xcc00, 32)), "REU-126");
      ctx.check("the address word uses bits 23-0 ($AB0F1000 loads at $0F1000) and the length word bits 24-0 ($FE000010 loads 16 bytes)", same(at(0xcc20, 16), D32.subarray(0, 16)) && at(0xcc20 + 16, 16).every((x) => x === 0xee) && /\$000010 BYTES LOADED TO REU \$0F1000/.test(B.slots[4].resp), `${r(4)} ${hexs(at(0xcc20, 32))}`, "UCI-126");
      ctx.check("addr + len above 16 MB is cut to the end: 8 of 32 bytes load at $FFFFF8, status 02,REQUEST TRUNCATED, nothing wraps to REU $000000", B.slots[7].status.startsWith("02,REQUEST TRUNCATED") && same(at(0xcc40, 8), D32.subarray(0, 8)) && at(0xcc50, 16).every((x) => x === 0xee), `${r(7)} ${hexs(at(0xcc40, 8))} ${hexs(at(0xcc50, 16))}`, "UCI-126");

      // C: Control 04 08
      await ctx.configSet(CAT, "REU Preload Image", `${DIR}/f32.bin`);
      const C1 = await run(program([{ bytes: CONTROL_LOAD, after: fetch(0xcc00, 0x000000, 32) }], { pre: fillReu(0xee, 0xcd00, 0x000000, 64, "g1") }), 1);
      const c1 = C1.slots[0], c1d = C1.mem.subarray(0xc00, 0xc20);
      ctx.observe("controlLoad32", { status: c1.status, count: countOf(c1.resp), text: textOf(c1.resp), reu: hexs(c1d) });
      ctx.check("UCI Control `04 08` with REU Preload Disabled loads the 32-byte image into a 16 MB REU at offset 0: count 32, the REU holds the file bytes", c1.status.startsWith("00") && countOf(c1.resp) === 32 && same(c1d, D32), `${JSON.stringify(c1.status)} count ${countOf(c1.resp)} ${hexs(c1d)}`, ["REU-121", "REU-122", "REU-126"]);
      await ctx.configSet(CAT, "REU Size", "128 KB");
      await ctx.configSet(CAT, "REU Preload Image", `${DIR}/f128k.bin`);
      const F = fileBytes("f128k.bin");
      const C2 = await run(program([{ bytes: CONTROL_LOAD, after: `${fetch(0xcc00, 0x000000, 16)}\n${fetch(0xcc10, 0x01fff0, 16)}` }], {}), 1);
      const c2 = C2.slots[0], low = C2.mem.subarray(0xc00, 0xc10), high = C2.mem.subarray(0xc10, 0xc20);
      ctx.observe("controlLoad128k", { status: c2.status, count: countOf(c2.resp), low: hexs(low), high: hexs(high) });
      ctx.check("a 131,136-byte image into a 128 KB REU loads REU Size minus offset bytes (131,072): the count is 131072, the first 16 bytes are the file's, the last 16 REU bytes are file bytes 131,056-131,071, and the surplus 64 bytes do not wrap to offset 0", judgeControl128k(c2.resp, low, high, F), `${JSON.stringify(c2.status)} count ${countOf(c2.resp)} ${hexs(low)} ${hexs(high)}`, "REU-119");
      await ctx.configSet(CAT, "REU Size", "16 MB");
      await ctx.configSet(CAT, "REU Preload Image", `${DIR}/f32.bin`);

      // D: preload enabled at run time
      const X = Buffer.from(Array.from({ length: 32 }, (_, i) => 0xe0 ^ i));
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(stashProgram(X));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
      await ctx.configSet(CAT, "REU Preload", "Enabled");
      const pre = await ctx.configGet(CAT, "REU Preload");
      await ctx.reset();
      await ctx.sleep(2500);
      await ctx.writemem(0xcfff, [0]);
      await ctx.runPrg(fetchProgram());
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
      const after = await ctx.readmem(0xc900, 32);
      ctx.observe("preloadAtRuntime", { preload: pre, afterResetAndRunPrg: hexs(after), marker: hexs(X), image: hexs(D32) });
      ctx.check("REU Preload set to Enabled by REST after the start does not load the image: after machine:reset and a new run_prg the REU still holds the marker, not the image", pre === "Enabled" && same(after, X) && !same(after, D32), `${pre} ${hexs(after)}`, ["REU-112", "REU-118", "REU-120"]);
      await ctx.configSet(CAT, "REU Preload", "Disabled");

      // E: C64 activity during LOAD_REU of 1 MB
      const E = await run(program([
        openRead("f1m.bin"),
        { bytes: loadReu(0x100000, 0x100000), after: `${saveTmo(0xcc00)}\n${fetch(0xcc10, 0x100000, 16)}\n${fetch(0xcc20, 0x1ffff0, 16)}` },
        CLOSE,
      ], { timed: true }), 3, 120000);
      const e = E.slots[1], tmo = E.mem[0xc00] | (E.mem[0xc01] << 8) | (E.mem[0xc02] << 16), passes = TMO_START - tmo;
      const FM = fileBytes("f1m.bin");
      const share = (passes * POLL_CYCLES) / e.cycles;
      ctx.observe("loadReu1M", { status: e.status, resp: e.resp.trim(), cycles: e.cycles, pollPasses: passes, pollCycles: passes * POLL_CYCLES, runningShare: +share.toFixed(3), first: hexs(E.mem.subarray(0xc10, 0xc20)), last: hexs(E.mem.subarray(0xc20, 0xc30)) });
      ctx.check("LOAD_REU of a 1 MB file to $100000 moves the whole file (first and last 16 bytes read back)", same(E.mem.subarray(0xc10, 0xc20), FM.subarray(0, 16)) && same(E.mem.subarray(0xc20, 0xc30), FM.subarray(0xffff0, 0x100000)) && e.status.startsWith("00"), `${JSON.stringify(e.status)} ${e.resp.trim()}`, "REU-126");
      // The poll loop counts one pass per iteration (51 cycles). A C64 that the firmware halts counts none in that time (runningShare in reuLoading.mjs).
      const run1m = judgeRunning(passes, e.cycles);
      ctx.check("while LOAD_REU of 1 MB runs, the C64 executes code: its poll loop ran for at least half of the elapsed cycles (a C64 halted for the command counts no passes)", run1m.ok, run1m.detail, "REU-157");

      // A: REST address range. Reads are probed on every target. Writes past the documented range are probed where the firmware is public (U64, U2), not on the C64U 1.2.1.
      const rest = {};
      const bytes = (arr) => ({ body: Buffer.from(arr), headers: { "Content-Type": "application/octet-stream" } });
      rest.readLast = (await ctx.rest("GET", "/v1/machine:readmem?address=FFFF&length=1")).status;
      const over = await ctx.rest("GET", "/v1/machine:readmem?address=FFFF&length=2");
      const above = await ctx.rest("GET", "/v1/machine:readmem?address=10000&length=1");
      rest.over = over.status; rest.above = above.status;
      ctx.observe("restRange", { ...rest, overText: over.text.slice(0, 120), aboveText: above.text.slice(0, 120) });
      ctx.check("REST readmem takes C64 addresses up to $FFFF only: a read that passes $FFFF, and an address above $FFFF, is refused (HTTP 400)", judgeRestReads(rest), JSON.stringify(rest), "REU-117");
      if (ctx.target !== "c64u") {
        const zero = [...(await ctx.readmem(0x0000, 2))], tail = [...(await ctx.readmem(0xfffc, 4))];
        const wr1 = await ctx.rest("POST", "/v1/machine:writemem?address=FFFE", bytes([tail[2], tail[3], ...zero]));
        const wr2 = await ctx.rest("POST", "/v1/machine:writemem?address=10000", bytes([0]));
        const w = { writeOver: wr1.status, writeAbove: wr2.status, tail, tailAfter: [...(await ctx.readmem(0xfffc, 4))], zero, zeroAfter: [...(await ctx.readmem(0x0000, 2))] };
        ctx.observe("restWrites", { writeOver: wr1.text.slice(0, 120), writeAbove: wr2.text.slice(0, 120), ...w });
        ctx.check("REST writemem takes C64 addresses up to $FFFF only: a write that passes $FFFF, and an address above $FFFF, is refused (HTTP 400) and the RAM is unchanged", judgeRestWrites(w), JSON.stringify(w), "REU-117");
      }

      // F: modplay
      if (ctx.target === "u2") ctx.notApplicable(["REU-005", "REU-115", "REU-160"], "runners:modplay needs the sampler and is stated for the U64 and C64U");
      else {
        const mod = modBig();
        await ctx.configSet(CAT, "REU Size", "128 KB");
        await ctx.writemem(0xcfff, [0]);
        await ctx.runPrg(stashProgram(X));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
        const pr = await ctx.rest("POST", "/v1/runners:modplay", { body: mod, headers: { "Content-Type": "application/octet-stream" }, timeoutMs: 30000 });
        await ctx.sleep(3000);
        // The cartridge is replaced by the next PRG start; the REU content stays (REU-003). Size 16 MB again so offset $030000 is addressable.
        await ctx.configSet(CAT, "REU Size", "16 MB");
        await ctx.writemem(0xcfff, [0]);
        await ctx.runPrg(modFetchProgram());
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
        const head = await ctx.readmem(0xc900, 64), samples = await ctx.readmem(0xca00, 64), high = await ctx.readmem(0xcb00, 64);
        ctx.observe("modplay", { http: pr.status, size: mod.length, head: hexs(head), samples: hexs(samples), high: hexs(high) });
        ctx.check("runners:modplay with a POST body loads the MOD file into REU offset 0 (first 64 bytes and 64 sample bytes at offset 2,108) and replaces the marker", judgeModAtZero(pr.status, head, samples, mod), `${pr.status} ${hexs(head)}`, ["REU-005", "REU-115"]);
        ctx.check("with REU Size 128 KB (131,072 bytes) the 200,000-byte MOD is in the REU beyond offset $030000: modplay is not limited to the configured size", judgeModBeyond(pr.status, high, mod), hexs(high), "REU-160");
      }
    } finally {
      const left = removeScratch(host, root, names, Array.isArray(left0) ? left0 : []);
      ctx.check("cleanup", left.length === 0, `left in the scratch folder: ${left.join(", ")}`);
    }
  },
};
