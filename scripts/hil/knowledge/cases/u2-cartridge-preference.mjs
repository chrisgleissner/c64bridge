// Cartridge Preference of the C64 Ultimate that hosts an Ultimate II+L (.github/skills/software-launch/SKILL.md, TOOL-009):
// with External the U2's runners start a program on the host machine; with Auto the report says run_prg and load_prg fail with
// 500 "Internal Error" and run_crt answers 200 without effect. The case runs on the C64U target, sets the preference at runtime
// (the runner restores it) and resets the C64U after each change. The U2 is addressed at its own REST address.
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { errorsOf } from "../rest-api-lib.mjs";

const CAT = "C64 and Cartridge Settings";
const PREF = "Cartridge Preference";

/** The classification of one U2 run_prg answer and whether the program ran on the host machine. */
export function classify(status, errors, ran) {
  if (status === 200 && ran) return "runs";
  if (status === 500 && errors.some((e) => /Internal Error/i.test(e))) return "500 Internal Error";
  return [status, errors.join("|"), ran ? "ran" : "not run"].filter(Boolean).join(" ");
}

export default {
  assertions: ["A:TOOL-009"],
  targets: ["c64u"],
  description: "Ultimate II+L in the C64U's cartridge port: run_prg with Cartridge Preference External and with Auto",
  timeoutMs: 180_000,
  async run(ctx) {
    const u2 = HOSTS.u2;
    const u2rest = (m, p, o) => fetch(`http://${u2}${p}`, { method: m, signal: AbortSignal.timeout(20000), ...o }).then(async (r) => { const t = await r.text(); let j; try { j = JSON.parse(t); } catch { /* not JSON */ } return { status: r.status, json: j, text: t }; });
    const info = (await u2rest("GET", "/v1/info")).json;
    ctx.check("an Ultimate II+L answers at its REST address (precondition)", info?.product === "Ultimate II+L", JSON.stringify(info?.product));
    if (info?.product !== "Ultimate II+L") return;
    const prog = `${BASIC_STUB}
start: sei
loop: inc $c100
 bne loop
 inc $c101
 jmp loop
`;
    const { prg } = await ctx.assemble(prog);
    const word = async () => Buffer.from(await ctx.readmem(0xc100, 2)).readUInt16LE(0);
    const attempt = async (verb) => {
      await ctx.writemem(0xc100, [0, 0]);
      const r = await u2rest("POST", `/v1/runners:${verb}`, { body: prg, headers: { "Content-Type": "application/octet-stream" } });
      await ctx.sleep(2500);
      const a = await word(); await ctx.sleep(300); const b = await word();
      return { status: r.status, errors: errorsOf(r), ran: b !== a && verb === "run_prg", loaded: Buffer.from(await ctx.readmem(0x0801, 4)).equals(prg.subarray(2, 6)) };
    };
    const results = {};
    for (const mode of ["External", "Auto"]) {
      await ctx.configSet(CAT, PREF, mode);
      await ctx.reset();
      await ctx.sleep(4000);
      results[mode] = { run_prg: await attempt("run_prg"), load_prg: await attempt("load_prg") };
    }
    ctx.observe("results", results);
    const ext = results.External, auto = results.Auto;
    ctx.check("with External the U2's run_prg answers 200 and the program runs on the host machine; load_prg loads it", classify(ext.run_prg.status, ext.run_prg.errors, ext.run_prg.ran) === "runs" && ext.load_prg.status === 200 && ext.load_prg.loaded, JSON.stringify(ext), "TOOL-009");
    ctx.check("with Auto the U2's run_prg and load_prg answer 500 Internal Error and nothing runs or loads", classify(auto.run_prg.status, auto.run_prg.errors, auto.run_prg.ran) === "500 Internal Error" && auto.load_prg.status === 500 && !auto.run_prg.ran && !auto.run_prg.loaded && !auto.load_prg.loaded, JSON.stringify(auto), "TOOL-009");
  },
};
