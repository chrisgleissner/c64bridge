// LOAD_CONFIG (`04 50`, data/ultimate/uci.md "LOAD_CONFIG"): default file name, format (comments, case, spaces, number and
// string values), unknown stores and items, the stores of the list, invalid enum values per device (CPU Speed), the
// 511-byte parse log, the effect of a file with an error on the hardware (the REU appears only after a clean load), and
// the run_prg sidecar. Every item that a file changes is registered for the runner's restore first.
import fs from "node:fs";
import path from "node:path";
import { HOSTS } from "../device.mjs";
import { ascii } from "../uci-asm.mjs";
import { SCRATCH_DIR, ftp, ftpQuote, makeScratch } from "../ftp.mjs";
import { runGroup } from "../uci-lab.mjs";

const DIR = `/Temp/${SCRATCH_DIR}`;
const CPU = "C64 and Cartridge Settings";
const SOFT = "SoftIEC Drive Settings";
const nm = (s) => [...ascii(s), 0];
const cmd = (name) => [4, 0x50, ...(name ? nm(name) : [])];

/** Scenarios with one LOAD_CONFIG each: file text, expected status, expected readbacks { cat, item, value }. */
export function scenarios({ cpuSpeedInvalid, cpuSpeedValid }) {
  const long = `Soft Drive Bus ID=${"9".repeat(320 - "Soft Drive Bus ID=".length)}`;
  const s = [
    { id: "default", ids: ["UCI-189"], file: "/Temp/uci_config.cfg", text: `[${SOFT}]\nSoft Drive Bus ID=12\n`, send: cmd(null), status: "00,OK", rest: [[SOFT, "Soft Drive Bus ID", 12]] },
    { id: "format", ids: ["UCI-190", "UCI-191", "UCI-193"], file: `${DIR}/kcf2.cfg`, text: `# Soft Drive Bus ID=30\n; Soft Drive Bus ID=29\n[c64 AND cartridge settings]\nreu size =  2 mb   \n[${SOFT}]\nsoft drive bus id=13\n[No Such Store]\nFoo=1\n[${SOFT}]\nNo Such Item=3\n`, status: "00,OK", rest: [[CPU, "REU Size", "2 MB"], [SOFT, "Soft Drive Bus ID", 13]] },
    { id: "string", ids: ["UCI-191"], file: `${DIR}/kcf3.cfg`, text: `[${CPU}]\nREU Preload Image=${DIR}/Mixed Case  File.reu\n`, status: "00,OK", rest: [[CPU, "REU Preload Image", `${DIR}/Mixed Case  File.reu`]] },
    { id: "errors", ids: ["UCI-193"], file: `${DIR}/kcf5.cfg`, text: `Soft Drive Bus ID=9\n[${SOFT}]\nSoft Drive Bus ID=abc\nno equals sign here\n=5\n${long}\n`, status: "89,CONFIG FILE HAD ERRORS", log: [1, 3, 4, 5, 6] },
    { id: "log", ids: ["UCI-198"], file: `${DIR}/kcf6.cfg`, text: `[${SOFT}]\n${"Soft Drive Bus ID=x\n".repeat(60)}`, status: "89,CONFIG FILE HAD ERRORS", logMax: 511 },
  ];
  if (cpuSpeedInvalid !== undefined) {
    s.push({ id: "cpu-invalid", ids: ["UCI-196"], file: `${DIR}/kcf7.cfg`, text: `[U64 Specific Settings]\nCPU Speed=${cpuSpeedInvalid}\n`, status: "89,CONFIG FILE HAD ERRORS" });
    s.push({ id: "cpu-valid", ids: ["UCI-196"], file: `${DIR}/kcf8.cfg`, text: `[U64 Specific Settings]\nCPU Speed=${cpuSpeedValid}\n`, status: "00,OK", rest: [["U64 Specific Settings", "CPU Speed", String(cpuSpeedValid)]] });
  }
  return s;
}

/** Problems of one scenario: status, log lines named, log length, REST readbacks. */
export function judge(scn, slot, read) {
  const bad = [];
  if (slot.timeout) bad.push("timeout");
  if (slot.status !== scn.status) bad.push(`status "${slot.status}"`);
  if (scn.log) for (const n of scn.log) if (!new RegExp(`Line ${n}\\b`).test(slot.resp)) bad.push(`log has no "Line ${n}": ${JSON.stringify(slot.resp.slice(0, 60))}`);
  if (scn.logMax !== undefined && !(slot.respCount <= scn.logMax && slot.respCount > 255)) bad.push(`log of ${slot.respCount} bytes`);
  for (const [cat, item, value] of scn.rest ?? []) if (String(read[`${cat}/${item}`]) !== String(value)) bad.push(`${item} reads ${JSON.stringify(read[`${cat}/${item}`])}, expected ${JSON.stringify(value)}`);
  return bad;
}

export default {
  assertions: ["A:UCI-189", "A:UCI-190", "A:UCI-191", "A:UCI-193", "A:UCI-196", "A:UCI-198"],
  targets: ["u64", "c64u", "u2"],
  description: "LOAD_CONFIG: default name, comments, case and spaces, string and number values, unknown stores and items, errors and the 511-byte log, CPU Speed values per device",
  timeoutMs: 240000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    await ctx.configSet(CPU, "Command Interface", "Enabled");
    const left = makeScratch(host, "/Temp");
    ctx.check("scratch folder", left, "cannot create /Temp scratch folder");
    const put = (remote, text) => {
      const local = path.join(ctx.workDir, `lc-${path.basename(remote)}`);
      fs.writeFileSync(local, text);
      ftp(host, ["-T", local, `ftp://${host}${remote}`]);
      fs.rmSync(local, { force: true });
    };
    const read = async (cat, item) => {
      const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(cat)}/${encodeURIComponent(item)}`);
      const o = r.json?.[cat]?.[item];
      return o && typeof o === "object" ? o.current : o;
    };
    // Register every item that a scenario changes: the runner puts the first-seen value back after the case.
    for (const [cat, item] of [[SOFT, "Soft Drive Bus ID"], [CPU, "REU Size"], [CPU, "REU Preload Image"], [CPU, "RAM Expansion Unit"]]) await ctx.configSet(cat, item, await read(cat, item));
    let cpuInvalid, cpuValid;
    if (ctx.target !== "u2") {
      const values = (await ctx.rest("GET", "/v1/configs/U64%20Specific%20Settings/CPU%20Speed")).json?.["U64 Specific Settings"]?.["CPU Speed"]?.values ?? [];
      // 64 is not in the list of the U64 / Elite MK1, 5 is not in that of the C64U; the other value is valid.
      cpuInvalid = values.includes("64") ? "5" : "64";
      cpuValid = values.includes("64") ? "64" : "5";
      await ctx.configSet("U64 Specific Settings", "CPU Speed", await read("U64 Specific Settings", "CPU Speed"));
      ctx.observe("cpuSpeedValues", values);
    }
    const list = scenarios({ cpuSpeedInvalid: cpuInvalid, cpuSpeedValid: cpuValid });
    const done = [];
    try {
      for (const scn of list) {
        put(scn.file, scn.text);
        done.push(scn.file);
        const slots = await runGroup(ctx, [{ label: scn.id, bytes: scn.send ?? cmd(scn.file) }]);
        const got = {};
        for (const [cat, item] of (scn.rest ?? []).map(([c, i]) => [c, i])) got[`${cat}/${item}`] = await read(cat, item);
        const bad = judge(scn, slots[scn.id], got);
        ctx.observe(scn.id, { status: slots[scn.id].status, respCount: slots[scn.id].respCount, resp: slots[scn.id].resp.slice(0, 60), read: got });
        ctx.check(`LOAD_CONFIG ${scn.id}`, bad.length === 0, bad.join("; "), scn.ids);
      }
    } finally {
      for (const f of done) ftpQuote(host, `DELE ${f}`);
      ftpQuote(host, `RMD ${DIR}`);
    }
    if (ctx.target === "u2") ctx.notApplicable(["UCI-196"], "CPU Speed exists on the U64 family only");
  },
};
