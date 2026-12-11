// What a C64 reset leaves in the Ultimate (data/ultimate/uci.md "Exchange": UCI-059 HTTP handles, UCI-060 the open DOS
// file; HTTP section UCI-214; pilot audit P7 and P8). Program A writes a 20-byte file in a scratch folder on /Temp,
// opens it for reading and leaves it open, frees all HTTP headers and creates 17 (the 17th must fail: 16 slots).
// After a REST machine:reset, program B reads 16 bytes without opening the file and creates one more HTTP header.
// 3.15a prediction: B reads the 16 bytes and HEADER_CREATE answers 507 (nothing freed); master: `85,NO FILE OPEN`
// and `000 OK`.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { SCRATCH_DIR, makeScratch, removeScratch } from "../ftp.mjs";
import { ascii, parseSlot, uciProgram } from "../uci-asm.mjs";
import { buildContains } from "../builds.mjs";

/** Master commit that frees the HTTP handles at a C64 reset (UCI-059); builds decided in the 1541ultimate clone on 2026-12-04. */
const HTTP_RESET = "e041c0c46";
const KNOWN = { ea0ec5432: true, bc1e47f85: true };

const URL = ascii("http://a.invalid/");
const DATA = Array.from({ length: 20 }, (_, i) => 0x30 + i);

function slots(mem, labels) {
  return labels.map((label, k) => {
    const s = parseSlot(mem.subarray(k * 128, k * 128 + 128));
    return { label, status: s.status, respHex: s.respHex.slice(0, 40), respCount: s.respCount, timeout: s.timeout };
  });
}

export default {
  // UCI-060 (master after 2026-11-22 closes the file at a reset) names a build that neither bench device runs; the bench
  // measurement is UCI-060b.
  assertions: ["A:UCI-060", "A:UCI-059", "A:UCI-060b", "A:UCI-214", "A:UCI-213"],
  // u2: UCI-213, and UCI-059 when the build contains e041c0c46; UCI-060b and UCI-214 name other builds (recorded only).
  targets: ["u64", "c64u", "u2"],
  description: "UCI state across a C64 reset: DOS file left open (READ_DATA without OPEN) and 16 HTTP header slots left allocated",
  timeoutMs: 120000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp scratch folder");
    if (leftover?.length) ctx.observe("scratchLeftover", leftover);
    const file = [...ascii(`/Temp/${SCRATCH_DIR}/r.bin`), 0];
    try {
      const a = [
        ["cd scratch", [0x01, 0x11, ...ascii(`/Temp/${SCRATCH_DIR}`), 0]], ["create", [0x01, 0x02, 0x06, ...file]], ["write 20", [0x01, 0x05, 0x00, 0x00, ...DATA]], ["close", [0x01, 0x03]],
        ["open read (left open)", [0x01, 0x02, 0x01, ...file]],
        ["http FREE_ALL", [0x06, 0x10]],
        ...Array.from({ length: 17 }, (_, i) => [`http HEADER_CREATE ${i + 1}`, [0x06, 0x11, 0x01, ...URL]]),
      ];
      await ctx.runPrg(uciProgram(a.map((c) => c[1]), { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const ra = slots(await ctx.readmem(0xc000, a.length * 128), a.map((c) => c[0]));
      await ctx.reset();
      await ctx.sleep(2500);
      const b = [
        ["GET_PATH after reset", [0x01, 0x12]], ["READ_DATA 16 without OPEN", [0x01, 0x04, 0x10, 0x00]],
        ["close", [0x01, 0x03]],
        ["http HEADER_CREATE after reset", [0x06, 0x11, 0x01, ...URL]],
        ["http FREE_ALL", [0x06, 0x10]],
        ["http HEADER_CREATE after FREE_ALL", [0x06, 0x11, 0x01, ...URL]],
        ["http FREE_ALL 2", [0x06, 0x10]],
        ["delete", [0x01, 0x09, ...file]], ["cd root", [0x01, 0x11, ...ascii("/"), 0]],
      ];
      await ctx.runPrg(uciProgram(b.map((c) => c[1]), { stub: BASIC_STUB }));
      await ctx.waitByte(0xcfff, (v) => v === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const rb = slots(await ctx.readmem(0xc000, b.length * 128), b.map((c) => c[0]));
      ctx.artifact("reset-state.json", { programA: ra, programB: rb });
      const brief = (r) => `${r.label}: ${JSON.stringify(r.status)} resp ${r.respCount}B ${r.respHex}`;
      ctx.observe("programA", ra.filter((r, i) => i < 6 || i >= a.length - 2).map(brief));
      ctx.observe("programAHeaderStatuses", ra.slice(6).map((r) => r.status.slice(0, 3)).join(" "));
      ctx.observe("programB", rb.map(brief));
      ctx.expect("afterReset", "3.15a: READ_DATA returns the 16 bytes (file kept open) and HEADER_CREATE answers 507; master: 85,NO FILE OPEN and 000 OK");
      ctx.check("16 header slots, the 17th HEADER_CREATE answers 507", ra.slice(6, -1).every((r) => r.status.startsWith("000")) && ra.at(-1).status.startsWith("507"), ra.slice(6).map((r) => r.status.slice(0, 3)).join(" "), "UCI-213");
      // UCI-214 only where it applies (C64U): the case records it as not applicable on the U64, and computeVerdicts turns an
      // ID with both a check and a notApplicable record into an error run (review cycle 4, finding 2).
      ctx.check("the DOS current directory is kept across a reset: GET_PATH returns the scratch folder set before it", rb[0].status === "00,OK" && new RegExp(`^/Temp/${SCRATCH_DIR}/?$`).test(Buffer.from(rb[0].respHex, "hex").toString("latin1")), brief(rb[0]), "UCI-060");
      ctx.check("HEADER_CREATE works after FREE_ALL", rb[5].status.startsWith("000"), rb[5].status, ctx.target === "c64u" ? ["UCI-213", "UCI-214"] : ["UCI-213"]);
      if (ctx.target === "u2") {
        const http = buildContains(ctx.info?.git_commit_hash, HTTP_RESET, { known: KNOWN });
        ctx.observe("httpResetBuild", http);
        ctx.notApplicable(["UCI-060b", "UCI-214"], "stated for the C64U 1.2.1, the U64 ea0ec543 and the 3.15a release; the U2 replies are recorded (programB)");
        if (http.contains === true) ctx.check(`U2 build with ${HTTP_RESET}: a reset frees the header slots`, rb[3].status.startsWith("000"), rb[3].status, "UCI-059");
        else ctx.notApplicable("UCI-059", `stated for master builds since ${HTTP_RESET}; ${http.how}`);
      } else {
        ctx.check("READ_DATA after a reset without a new OPEN returns the file's bytes", rb[1].respCount === 16 && rb[1].respHex.startsWith("30313233"), brief(rb[1]), "UCI-060b");
        if (ctx.target === "c64u") ctx.check("C64U: header slots stay allocated across a reset (507)", rb[3].status.startsWith("507"), rb[3].status, ["UCI-059", "UCI-214"]);
        else {
          ctx.check("U64 ea0ec543: a reset frees the header slots", rb[3].status.startsWith("000"), rb[3].status, "UCI-059");
          ctx.notApplicable("UCI-214", "stated for 3.15a (source) and the C64U 1.2.1; the bench U64 runs ea0ec543");
        }
      }
    } finally {
      const left = removeScratch(host, "/Temp", ["r.bin"], leftover || []);
      ctx.check("cleanup", left.length === 0, `left in the scratch folder: ${left.join(", ")}`);
    }
  },
};
