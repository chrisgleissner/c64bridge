// Records the device's answers to the shared REST definitions (test/conformance/rest-cases.mjs) into
// test/fixtures/knowledge/rest/<target>-<firmware>.json, which test/restMockConformance.test.mjs replays against
// the mock. The fixture's `exclusions` (mock differences kept on purpose, with reasons) survive a re-recording.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { makeScratch, removeScratch } from "../ftp.mjs";
import { CREATED_FILES, REST_CASES, recordable, runRestCase } from "../../../../test/conformance/rest-cases.mjs";

// The assertion checks of this case: each ID names the recorded definitions it reads and a check of the claim in the
// documents (marker text quoted). The definitions' own `check` (firmware-independent status codes) is a separate check.
// REST-077 ("writing to 6510 I/O registers is not possible") is not listed: the definition writemem-cpu-port writes the
// value $37 that $0001 already holds and reads back RAM, so it cannot distinguish a write to the CPU port.
const json = (r) => r?.json ?? {};
const ASSERTION_CHECKS = [
  { ids: ["REST-012"], defs: ["machine-measure"], what: "a call the product cannot perform is registered and answers 501",
    check: (target, { "machine-measure": [m] }) => [m.status === 200 || m.status === 501, `machine:measure HTTP ${m.status}`] },
  { ids: ["REST-113", "STRM-011"], defs: ["stream-video-palette-1"], targets: ["c64u"], what: "C64U 1.2.1 refuses palette=1 with 400 'Function start does not have parameter palette'",
    check: (target, { "stream-video-palette-1": [r] }) => [r.status === 400 && (json(r).errors ?? []).some((e) => /does not have parameter palette/.test(e)), `HTTP ${r.status} ${JSON.stringify(json(r).errors)}`] },
  { ids: ["REST-113b", "STRM-011"], defs: ["stream-video-palette-1", "stream-video-palette-2", "stream-audio-palette-0"], targets: ["u64"],
    what: "U64 ea0ec543 accepts palette=1 for video and answers 400 'Palette must be 0 or 1 and is only valid for the video stream' for palette=2 and for audio",
    check: (target, { "stream-video-palette-1": [p1], "stream-video-palette-2": [p2], "stream-audio-palette-0": [a0] }) => {
      const palErr = (r) => r.status === 400 && (json(r).errors ?? []).some((e) => /Palette must be 0 or 1/.test(e));
      // palette=1 to an unresolvable host fails on the host name, not on the parameter.
      const p1ok = !(json(p1).errors ?? []).some((e) => /palette/i.test(e));
      return [p1ok && palErr(p2) && palErr(a0), `palette=1 HTTP ${p1.status} ${JSON.stringify(json(p1).errors)}; palette=2 HTTP ${p2.status}; audio HTTP ${a0.status} ${JSON.stringify(json(a0).errors)}`];
    } },
  { ids: ["ULT-084"], defs: ["version", "machine-measure"], what: "GET /v1/version returns 0.1; machine:measure is registered (200, or 501 without bus measurement)",
    check: (target, { version: [v], "machine-measure": [m] }) => [v.status === 200 && json(v).version === "0.1" && (m.status === 200 || m.status === 501), `version HTTP ${v.status} ${JSON.stringify(json(v).version)}, measure HTTP ${m.status}`] },
  { ids: ["ULT-083"], defs: ["machine-input-get", "machine-debugreg-get"], targets: ["u64", "c64u"], what: "U64 family: machine:input and machine:debugreg are registered (the U2 part of the statement is not measured)",
    check: (target, { "machine-input-get": [i], "machine-debugreg-get": [d] }) => [i.status === 200 && d.status === 200, `input HTTP ${i.status}, debugreg HTTP ${d.status}`] },
  { ids: ["REST-121"], defs: ["create-d64-tracks-41"], what: "create_d64 accepts tracks=41 (41-track image of 200960 bytes)",
    check: (target, { "create-d64-tracks-41": [c] }) => [c.status === 200 && json(c).tracks === 41 && json(c).bytes_written === 200960, `HTTP ${c.status} ${JSON.stringify(json(c))}`] },
  { ids: ["TOOL-069"], defs: ["configs-power-on-after-power-loss"], targets: ["c64u"], what: "C64U has 'Power On After Power Loss' with Off/On/Last State, default Off",
    check: (target, { "configs-power-on-after-power-loss": [r] }) => {
      const it = json(r)["U64 Specific Settings"]?.["Power On After Power Loss"];
      return [r.status === 200 && JSON.stringify(it?.values) === JSON.stringify(["Off", "On", "Last State"]) && it?.default === "Off", JSON.stringify(it)];
    } },
  { ids: ["TOOL-726"], defs: ["configs-colon-category", "configs-dotdot-category"], what: "%3A in a category is not a route (404); '..' is not normalised into another route",
    check: (target, { "configs-colon-category": [c], "configs-dotdot-category": [d] }) => [c.status === 404 && d.status >= 400, `colon HTTP ${c.status}, dotdot HTTP ${d.status}`] },
];

export default {
  assertions: ["A:REST-012", "A:REST-113", "A:REST-113b", "A:STRM-011", "A:ULT-083", "A:ULT-084", "A:REST-121", "A:TOOL-069", "A:TOOL-726"],
  targets: ["u64", "c64u"],
  description: "REST interface: status codes, error texts and state changes of the shared definitions in test/conformance/rest-cases.mjs, recorded as a mock fixture",
  noReset: true,
  timeoutMs: 300000,
  async run(ctx) {
    const cases = {};
    const host = HOSTS[ctx.target];
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp/_kc-scratch");
    if (leftover?.length) ctx.observe("scratchLeftover", leftover);
    try {
      for (const def of REST_CASES) {
        let res;
        try { res = await runRestCase(`http://${host}`, def); }
        catch (e) { ctx.check(def.id, false, `request failed: ${e.message}`); continue; }
        cases[def.id] = recordable(res);
        if (def.check) {
          try { def.check(res, assert); } catch (e) { ctx.check(def.id, false, e.message.split("\n")[0]); }
        }
      }
    } finally {
      const left = removeScratch(host, "/Temp", CREATED_FILES, leftover || []);
      ctx.check("scratch cleanup", left.length === 0, `left in /Temp/_kc-scratch: ${left.join(", ")}`);
    }
    for (const a of ASSERTION_CHECKS) {
      if (a.targets && !a.targets.includes(ctx.target)) { ctx.notApplicable(a.ids, `${a.what}: stated for ${a.targets.join(", ")} only`); continue; }
      const raw = Object.fromEntries(a.defs.map((d) => [d, cases[d]]));
      if (a.defs.some((d) => !raw[d])) { ctx.check(a.what, false, `definition missing: ${a.defs.filter((d) => !raw[d]).join(", ")}`, a.ids); continue; }
      const [ok, detail] = a.check(ctx.target, raw);
      ctx.check(a.what, ok, detail, a.ids);
    }
    // Build label as in doc/knowledge/sources.md "Firmware builds": the release version only for a released build,
    // otherwise the first 8 digits of git_commit_hash (a development build keeps the last release's version string).
    const RELEASE_COMMITS = { "1.2.1": "3811a3e2", "3.15a": "dddd29b2" };
    const hash = String(ctx.info.git_commit_hash ?? "");
    const released = RELEASE_COMMITS[ctx.info.firmware_version];
    const fw = released && hash.startsWith(released) ? ctx.info.firmware_version : hash.slice(0, 8) || ctx.info.firmware_version;
    const file = path.join(REPO, "test/fixtures/knowledge/rest", `${ctx.target}-${fw}.json`);
    const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    const fixture = {
      target: ctx.target, product: ctx.info.product, firmware: fw, reportedFirmware: ctx.info.firmware_version, gitCommitHash: hash, core: ctx.info.core_version, fpga: ctx.info.fpga_version,
      recorded: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      normaliser: "normaliseResponse() in test/conformance/rest-cases.mjs: drops unique_id, ethernet_mac, wifi_mac, hostname; binary bodies as length (+ hex where the step sets keepBytes); dropKeys and keysOnly per step",
      exclusions: old.exclusions ?? {},
      cases,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(fixture, null, 2)}\n`);
    ctx.observe("fixture", path.relative(REPO, file));
    ctx.observe("statuses", Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v.map((s) => s.status).join(",")])));
  },
};
