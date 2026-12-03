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

export default {
  assertions: ["A:REST-012", "A:REST-077", "A:REST-113", "A:REST-121", "A:TOOL-069", "A:TOOL-726"],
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
