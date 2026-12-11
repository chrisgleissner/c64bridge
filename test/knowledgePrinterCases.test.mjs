// Replays the recorded jobs of every printer HIL case (device runs, stored as gzip JSON) through the case's own check
// function (runChecks). The recorded run must pass every check. Then every recorded job is altered in turn and the checks must
// notice: each job that wrote a page must make some check fail, and every check (by its key) must fail under at least one
// alteration of some job, including the checks of jobs that wrote no page (a page added, READST set, end flag cleared).
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import test from "#test/runner";
import { fileURLToPath } from "node:url";
import { glyphLefts, gunzipJson, replaySession } from "../scripts/hil/knowledge/printer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = process.env.PRINTER_FIXTURES ?? path.join(here, "fixtures/knowledge/printer");
const fixtures = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^(protocol-basics|mps-text|mps-bitmap|epson-text|epson-bitmap)-.*\.json\.gz$/.test(f)) : [];

const EMULATIONS = ["Commodore MPS", "Epson FX-80/JX-80", "IBM Graphics Printer", "IBM Proprinter"];

/** The recordings hold the printer jobs only; the one REST read of a case (the Emulation values) is answered here. */
async function replay(caseName, calls, emulations = EMULATIONS) {
  const mod = await import(`../scripts/hil/knowledge/cases/printer-${caseName}.mjs`);
  const results = [];
  const ctx = { check: (key, ok, detail) => results.push({ key, ok: !!ok, detail }), observe() {}, notApplicable() {}, rest: async () => ({ json: { "Printer Settings": { Emulation: { values: emulations } } } }) };
  let error = null;
  try { await mod.runChecks(ctx, replaySession(calls)); } catch (e) { error = e; }
  return { results, error };
}

const mutations = {
  dropPage: (c) => { c.pages.pop(); },
  dropGlyph: (c) => { for (const p of c.pages) { const lefts = glyphLefts(p, {}); if (lefts.length) { const L = lefts[lefts.length - 1]; for (let k = p.length - 1; k >= 0; k--) if (p[k][0] >= L) p.splice(k, 1); } } },
  moveDown: (c) => { for (const p of c.pages) for (const d of p) d[1] += 36; },
  moveRight: (c) => { for (const p of c.pages) for (const d of p) d[0] += 8; },
  addPage: (c) => { c.pages.push([[0, 0, 3], [4, 0, 3]]); },
  setReadst: (c) => { c.st = 1; },
  clearEndFlag: (c) => { c.done = 0; },
};

test("the Emulation values check fails when the device lists other values", async () => {
  const file = fixtures.find((f) => f.startsWith("protocol-basics-"));
  if (!file) return;
  const rec = gunzipJson(fs.readFileSync(path.join(dir, file)));
  const { results } = await replay("protocol-basics", rec.calls, EMULATIONS.slice(0, 3));
  assert.ok(results.some((r) => !r.ok && r.key.includes("PRN-056")));
});

for (const file of fixtures) {
  const rec = gunzipJson(fs.readFileSync(path.join(dir, file)));
  const caseName = file.replace(/-(u64|u2|c64u)\.json\.gz$/, "");
  test(`${file}: the recorded run passes every check of printer-${caseName}`, async () => {
    const { results, error } = await replay(caseName, rec.calls);
    assert.equal(error, null, String(error));
    assert.ok(results.length > 5);
    assert.deepEqual(results.filter((r) => !r.ok), []);
  });
  test(`${file}: every recorded job and every check is sensitive to the result of the printer`, async () => {
    const baseline = await replay(caseName, rec.calls);
    const keys = new Set(baseline.results.map((r) => r.key));
    const failedKeys = new Set();
    const silentJobs = [];
    for (let i = 0; i < rec.calls.length; i++) {
      let detected = false;
      for (const mutate of Object.values(mutations)) {
        const calls = JSON.parse(JSON.stringify(rec.calls));
        mutate(calls[i]);
        if (JSON.stringify(calls[i]) === JSON.stringify(rec.calls[i])) continue;
        const { results, error } = await replay(caseName, calls);
        const failed = results.filter((r) => !r.ok);
        if (error || failed.length) detected = true;
        for (const r of failed) failedKeys.add(r.key);
      }
      if (!detected) silentJobs.push(i);
    }
    assert.deepEqual(silentJobs, [], "jobs that no alteration makes a check fail");
    assert.deepEqual([...keys].filter((k) => !failedKeys.has(k) && !k.includes("PRN-056")), [], "checks that no alteration of any job makes fail");
  });
}
