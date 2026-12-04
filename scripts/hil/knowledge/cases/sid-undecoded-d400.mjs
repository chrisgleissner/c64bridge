// Issue #266: accesses to undecoded addresses in $D400-$D7FF (data/ultimate/multisid.md "never probe candidate
// addresses", "Not verified" row: "an access to an undecoded address stalls the 6510 until reset, and a REST/DMA
// access hangs the Ultimate", maintainer report for U64 Elite 3.15). Reproduces the issue's sequence:
//   Layout A: UltiSID 1 $D400, UltiSID 2 $D420, UltiSID Range Split Off, both sockets Unmapped, Auto Address
//   Mirroring Disabled. Layout B: the same with UltiSID Range Split 1/4 (A7,A8).
//   In each layout a program (1 MHz, IRQs off) reads and then writes $00 to $D440 $D4C0 $D500 $D600 $D6E0 $D700
//   $D7E0 $D7FF, with a step counter in RAM after every access, then returns to BASIC (IRQs on).
//   REST readmem $D600 and writemem $D600, each followed by GET /v1/info.
//   Layout B also: readmem of $D400-$D7FF three times, a 4-byte writemem at $D700, jiffy clock before and after.
// Settings change only in the running configuration (restored by the runner, never saved). A stall is recorded and
// recovered with REST machine:reset.
import { BASIC_STUB } from "../device.mjs";

const ADDRS = [0xd440, 0xd4c0, 0xd500, 0xd600, 0xd6e0, 0xd700, 0xd7e0, 0xd7ff];
const hx = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, "0");

// $C000+i: value read at ADDRS[i]; $C0F0: step counter (2 per address: after the read, after the write).
const program = `${BASIC_STUB}
start: sei
 lda #0
 sta $c0f0
 sta $c0ff
${ADDRS.map((a, i) => ` lda $${hx(a, 4)}
 sta $c0${hx(i)}
 inc $c0f0
 lda #0
 sta $${hx(a, 4)}
 inc $c0f0`).join("\n")}
 lda #$a5
 sta $c0ff
 cli
 rts
`;

export default {
  // MSID-030 (maintainer report for an Ultimate 64 Elite with firmware 3.15) is not listed: the bench U64 runs build
  // ea0ec543, so a run there cannot confirm or refute the report. MSID-031 is the C64U 1.2.1 result, MSID-050 the U64
  // result.
  assertions: ["A:MSID-031", "A:MSID-050"],
  targets: ["c64u", "u64"],
  needs: ["config:SID Addressing"],
  description: "Issue #266: CPU and REST accesses to undecoded $D400-$D7FF addresses in two SID addressing layouts (stall or hang?)",
  timeoutMs: 180000,
  async run(ctx) {
    const cat = "SID Addressing";
    ctx.observe("sidAddressingFound", Object.fromEntries(await Promise.all(["SID Socket 1 Address", "SID Socket 2 Address", "UltiSID 1 Address", "UltiSID 2 Address", "UltiSID Range Split", "Auto Address Mirroring"].map(async (k) => [k, await ctx.configGet(cat, k)]))));
    const info = async () => {
      const t = Date.now();
      try { const r = await ctx.rest("GET", "/v1/info", { timeoutMs: 5000 }); return { status: r.status, ms: Date.now() - t, firmware: r.json?.firmware_version }; }
      catch (e) { return { error: String(e.message ?? e), ms: Date.now() - t }; }
    };
    const rest = async (method, p, opts = {}) => {
      const t = Date.now();
      try { const r = await ctx.rest(method, p, { timeoutMs: 5000, ...opts }); return { status: r.status, ms: Date.now() - t, bytes: r.bytes.length, head: r.contentType.includes("json") ? r.text.replace(/\s+/g, " ").slice(0, 100) : r.bytes.subarray(0, 8).toString("hex") }; }
      catch (e) { return { error: String(e.message ?? e), ms: Date.now() - t }; }
    };
    const layouts = [
      ["A", { "UltiSID 1 Address": "$D400", "UltiSID 2 Address": "$D420", "UltiSID Range Split": "Off", "SID Socket 1 Address": "Unmapped", "SID Socket 2 Address": "Unmapped", "Auto Address Mirroring": "Disabled" }],
      ["B", { "UltiSID Range Split": "1/4 (A7,A8)" }],
    ];
    const ids = ctx.target === "c64u" ? "MSID-031" : "MSID-050";
    if (ctx.target === "c64u") ctx.notApplicable("MSID-050", "stated for the Ultimate 64 Elite; the C64U result is MSID-031");
    else ctx.notApplicable("MSID-031", "stated for the C64 Ultimate 1.2.1; the U64 result is MSID-050");
    for (const [name, items] of layouts) {
      for (const [k, v] of Object.entries(items)) await ctx.configSet(cat, k, v);
      const res = { settings: items };
      await ctx.runPrg(program);
      let done = false;
      try { await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 800, timeoutMs: 8000 }); done = true; } catch { /* stall recorded below */ }
      const m = await ctx.readmem(0xc000, 0xf1).catch(() => null);
      res.cpu = m ? { finished: done, steps: m[0xf0], ofSteps: ADDRS.length * 2, readValues: Object.fromEntries(ADDRS.map((a, i) => [`$${hx(a, 4)}`, `$${hx(m[i])}`])) } : { finished: done, readmemFailed: true };
      if (!done) { res.recovery = await rest("PUT", "/v1/machine:reset"); await ctx.sleep(2500); }
      await ctx.sleep(500);
      res.rest = {
        readmemD600: await rest("GET", "/v1/machine:readmem?address=D600&length=1", { headers: { Accept: "application/octet-stream" } }),
        infoAfterRead: await info(),
        writememD600: await rest("PUT", "/v1/machine:writemem?address=D600&data=00"),
        infoAfterWrite: await info(),
      };
      if (name === "B") {
        const jiffy = async () => { const b = await ctx.readmem(0xa0, 3); return (b[0] << 16) | (b[1] << 8) | b[2]; };
        const j0 = await jiffy();
        res.wholeArea = [];
        for (let i = 0; i < 3; i++) res.wholeArea.push(await rest("GET", "/v1/machine:readmem?address=D400&length=1024", { headers: { Accept: "application/octet-stream" } }));
        res.writememD700x4 = await rest("PUT", "/v1/machine:writemem?address=D700&data=00000000");
        res.infoAfterArea = await info();
        await ctx.sleep(1000);
        const j1 = await jiffy();
        res.jiffy = { before: j0, after: j1, delta: j1 - j0 };
      }
      ctx.observe(`layout${name}`, res);
      ctx.check(`layout ${name}: program finished all ${ADDRS.length * 2} accesses`, done && m?.[0xf0] === ADDRS.length * 2, JSON.stringify(res.cpu), ids);
      ctx.check(`layout ${name}: REST answered`, res.rest.readmemD600.status === 200 && res.rest.infoAfterRead.status === 200 && res.rest.writememD600.status === 200 && res.rest.infoAfterWrite.status === 200, JSON.stringify(res.rest), ids);
      if (name === "B") {
        const area = res.wholeArea.every((r) => r.status === 200 && r.bytes === 1024) && res.writememD700x4.status === 200 && res.infoAfterArea.status === 200;
        ctx.check("layout B: three whole-area reads of 1,024 bytes, a 4-byte write at $D700 and /v1/info answered; the jiffy clock advanced", area && res.jiffy.delta > 0, JSON.stringify({ wholeArea: res.wholeArea.map((r) => r.status ?? r.error), writememD700x4: res.writememD700x4.status ?? res.writememD700x4.error, jiffy: res.jiffy }), ids);
      }
    }
    ctx.expect("result", "MSID-030 (U64 3.15 report): the 6510 stalls at the first undecoded access and a REST access hangs the Ultimate; MSID-031 (issue 266, C64U 1.2.1): neither happens");
  },
};
