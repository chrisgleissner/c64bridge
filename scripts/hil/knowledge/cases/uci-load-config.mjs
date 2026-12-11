// LOAD_CONFIG (`04 50`, data/ultimate/uci.md "LOAD_CONFIG"): default file name, format (comments, case, spaces, number and
// string values), unknown stores and items, the stores of the list, invalid enum values per device (CPU Speed), the
// 508-byte parse log, the effect of a file with an error on the hardware (the REU appears only after a clean load), and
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

/** Scenarios with one LOAD_CONFIG each: file text, expected status, expected readbacks [category, item, value] and log patterns. */
export function scenarios({ cpuSpeedInvalid, cpuSpeedValid, logWant = "Disabled", closed = false }) {
  const bad = "89,CONFIG FILE HAD ERRORS";
  const pad = (n) => `Soft Drive Bus ID=16`.padEnd(n, " ");
  const f = (n) => `${DIR}/kc${n}.cfg`;
  const s = [
    { id: "default", ids: ["UCI-189"], file: "/Temp/uci_config.cfg", text: `[${SOFT}]\nSoft Drive Bus ID=12\n`, send: cmd(null), status: "00,OK", rest: [[SOFT, "Soft Drive Bus ID", 12]] },
    { id: "format", ids: ["UCI-191", "UCI-193"], file: f(2), text: `# Soft Drive Bus ID=30\n; Soft Drive Bus ID=29\n[softiec DRIVE settings]\nlog every operation =  ${logWant.toUpperCase()}   \nsoft drive bus id=13\n[No Such Store]\nFoo=1\n[${SOFT}]\nNo Such Item=3\n`, status: "00,OK", rest: [[SOFT, "Log Every Operation", logWant], [SOFT, "Soft Drive Bus ID", 13]], log: [6] },
    { id: "nan", ids: ["UCI-194"], file: f(4), text: `[${SOFT}]\nSoft Drive Bus ID=abc\n`, status: bad },
    { id: "noequals", ids: ["UCI-194"], file: f(5), text: `[${SOFT}]\nno equals sign here\n`, status: bad, log: [2] },
    { id: "emptyname", ids: ["UCI-194"], file: f(6), text: `[${SOFT}]\n=5\n`, status: bad, log: [2] },
    { id: "len319", risky: true, ids: ["UCI-255"], file: f(7), text: `[${SOFT}]\n${pad(319)}\n`, status: "00,OK", rest: [[SOFT, "Soft Drive Bus ID", 16]] },
    { id: "len320", risky: true, ids: ["UCI-255", "UCI-194"], file: f(15), text: `[${SOFT}]\n${pad(320)}\n`, status: bad, logLine: true },
    { id: "name39", risky: true, ids: ["UCI-255"], file: f(16), text: `[${SOFT}]\n${"N".repeat(39)}=1\n`, status: "00,OK" },
    { id: "name40", risky: true, ids: ["UCI-255", "UCI-194"], file: f(17), text: `[${SOFT}]\n${"N".repeat(40)}=1\n`, status: bad, logLine: true },
    { id: "nostore", ids: ["UCI-194"], file: f(8), text: `Soft Drive Bus ID=9\n`, status: bad, log: [1] },
    { id: "mixed", ids: ["UCI-194", "UCI-195"], file: f(9), text: `[${SOFT}]\nSoft Drive Bus ID=14\nSoft Drive Bus ID=abc\n`, status: bad, rest: [[SOFT, "Soft Drive Bus ID", 14]] },
    { id: "log", ids: ["UCI-256"], file: f(10), text: `[${SOFT}]\n${Array.from({ length: 60 }, (_, i) => `bogus line number ${i}`).join("\n")}\n`, status: bad, logMax: 508, firstLineAbove: 2 },
    { id: "missing", ids: ["UCI-197"], file: f(11), text: null, send: cmd(f(11)), status: "88,CANNOT OPEN CONFIG FILE" },
    { id: "unterminated", risky: true, ids: ["UCI-197", "UCI-051"], file: f(12), text: `[${SOFT}]\nSoft Drive Bus ID=15\n`, prime: [1, 0xf0, ...Array(100).fill(0x41)], send: [4, 0x50, ...ascii(f(12))], status: "88,CANNOT OPEN CONFIG FILE" },
  ];
  // C64U 1.2.1 is a closed build: the over-long lines, the 39 and 40 character names and the unterminated file name
  // are not sent to it. Its line limit is approached in steps that end at the first 89 (no check carries an ID).
  if (closed) {
    for (const n of [100, 127, 128]) s.push({ id: `ramp${n}`, ramp: true, ids: [], file: f(20 + n), text: `[${SOFT}]\n${pad(n)}\n`, status: "00,OK", rest: [[SOFT, "Soft Drive Bus ID", 16]] });
  }
  if (cpuSpeedInvalid !== undefined) {
    s.push({ id: "cpu-invalid", ids: ["UCI-196"], file: f(13), text: `[U64 Specific Settings]\nCPU Speed=${cpuSpeedInvalid}\n`, status: bad, log: [2] });
    s.push({ id: "cpu-valid", ids: ["UCI-196"], file: f(14), text: `[U64 Specific Settings]\nCPU Speed=${cpuSpeedValid}\n`, status: "00,OK", rest: [["U64 Specific Settings", "CPU Speed", String(cpuSpeedValid)]] });
  }
  return closed ? s.filter((x) => !x.risky) : s;
}

/**
 * Problems of one scenario: status, log lines named, log length, REST readbacks. The log is only bounded above (the
 * 508 bytes come from the source) and must not be empty; that the oldest lines are cut is shown by `firstLineAbove`.
 */
export function judge(scn, slot, read) {
  const bad = [];
  if (slot.timeout) bad.push("timeout");
  if (slot.status !== scn.status) bad.push(`status "${slot.status}"`);
  if (scn.log) for (const n of scn.log) if (!new RegExp(`Line ${n}\\b`).test(slot.resp)) bad.push(`log has no "Line ${n}": ${JSON.stringify(slot.resp.slice(0, 200))}`);
  if (scn.logMax !== undefined && !(slot.respCount <= scn.logMax && slot.respCount > 0)) bad.push(`log of ${slot.respCount} bytes`);
  if (scn.firstLineAbove !== undefined) { const m = /Line (\d+)/.exec(slot.resp); if (!m || Number(m[1]) <= scn.firstLineAbove) bad.push(`the log starts at ${m ? `Line ${m[1]}` : "no line number"}, not above Line ${scn.firstLineAbove} (the oldest lines must be gone)`); }
  if (scn.logLine && !/Line \d+:/.test(slot.resp)) bad.push(`log has no "Line n:" entry: ${JSON.stringify(slot.resp.slice(0, 120))}`);
  for (const [cat, item, value] of scn.rest ?? []) if (String(read[`${cat}/${item}`]).trim() !== String(value).trim()) bad.push(`${item} reads ${JSON.stringify(read[`${cat}/${item}`])}, expected ${JSON.stringify(value)}`);
  return bad;
}

export default {
  assertions: ["A:UCI-189", "A:UCI-255", "A:UCI-191", "A:UCI-193", "A:UCI-194", "A:UCI-195", "A:UCI-196", "A:UCI-051", "A:UCI-197", "A:UCI-256"],
  targets: ["u64", "c64u", "u2"],
  description: "LOAD_CONFIG: default name, comments, case and spaces, string and number values, unknown stores and items, errors and the 508-byte log, CPU Speed values per device",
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
    for (const [cat, item] of [[SOFT, "Soft Drive Bus ID"], [SOFT, "Log Every Operation"]]) await ctx.configSet(cat, item, await read(cat, item));
    let cpuInvalid, cpuValid;
    if (ctx.target !== "u2") {
      const values = (await ctx.rest("GET", "/v1/configs/U64%20Specific%20Settings/CPU%20Speed")).json?.["U64 Specific Settings"]?.["CPU Speed"]?.values ?? [];
      // 64 is not in the list of the U64 / Elite MK1, 5 is not in that of the C64U; the other value is valid.
      cpuInvalid = values.includes("64") ? "5" : "64";
      cpuValid = values.includes("64") ? "64" : "5";
      await ctx.configSet("U64 Specific Settings", "CPU Speed", await read("U64 Specific Settings", "CPU Speed"));
      ctx.observe("cpuSpeedValues", values);
    }
    const logNow = await read(SOFT, "Log Every Operation");
    const list = scenarios({ cpuSpeedInvalid: cpuInvalid, cpuSpeedValid: cpuValid, logWant: logNow === "Enabled" ? "Disabled" : "Enabled", closed: ctx.target === "c64u" });
    const done = [];
    try {
      let rampStopped = false;
      for (const scn of list) {
        if (scn.ramp && rampStopped) continue;
        if (scn.text !== null) { put(scn.file, scn.text); done.push(scn.file); }
        const slots = await runGroup(ctx, [...(scn.prime ? [{ label: "prime", bytes: scn.prime }] : []), { label: scn.id, bytes: scn.send ?? cmd(scn.file) }]);
        const got = {};
        for (const [cat, item] of (scn.rest ?? []).map(([c, i]) => [c, i])) got[`${cat}/${item}`] = await read(cat, item);
        const bad = judge(scn, slots[scn.id], got);
        ctx.observe(scn.id, { status: slots[scn.id].status, respCount: slots[scn.id].respCount, resp: slots[scn.id].resp.slice(0, 600), read: got });
        if (scn.ramp && slots[scn.id].status.startsWith("89")) { rampStopped = true; ctx.observe(`${scn.id}.stopped`, slots[scn.id].status); continue; }
        ctx.check(`LOAD_CONFIG ${scn.id}`, bad.length === 0, bad.join("; "), scn.ids);
      }
    } finally {
      for (const f of done) ftpQuote(host, `DELE ${f}`);
      ftpQuote(host, `RMD ${DIR}`);
    }
    if (ctx.target === "c64u") ctx.notApplicable(["UCI-255", "UCI-051"], "C64U 1.2.1 is a closed build: lines over 128 characters, 39 and 40 character item names and an unterminated file name are not sent to it");
    if (ctx.target === "u2") ctx.notApplicable(["UCI-196"], "CPU Speed exists on the U64 family only");
  },
};
