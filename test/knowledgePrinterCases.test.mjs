// Replays the recorded jobs of every printer HIL case (device runs, stored as gzip JSON) through the case's own check
// function (runChecks). The recorded run must pass every check. Each recorded job is then altered in turn (the last dot of
// each page removed; one page dropped) and at least one check must fail, which shows that every job result is compared.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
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
  test(`${file}: every recorded job is compared by some check`, async () => {
    // Each job is altered in four ways in turn: the page dropped, the last glyph removed, the page moved one line down, the page moved
    // 8 pixels right. A check must fail for at least one of them, or the job is not used by any check.
    const mutations = {
      dropPage: (pages) => pages.pop(),
      dropGlyph: (pages) => { for (const p of pages) { const lefts = glyphLefts(p, {}); if (lefts.length) { const L = lefts[lefts.length - 1]; for (let k = p.length - 1; k >= 0; k--) if (p[k][0] >= L) p.splice(k, 1); } } },
      moveDown: (pages) => { for (const p of pages) for (const d of p) d[1] += 36; },
      moveRight: (pages) => { for (const p of pages) for (const d of p) d[0] += 8; },
    };
    const silent = [];
    for (let i = 0; i < rec.calls.length; i++) {
      let detected = false;
      for (const mutate of Object.values(mutations)) {
        const calls = JSON.parse(JSON.stringify(rec.calls));
        if (!calls[i].pages.length) continue;
        mutate(calls[i].pages);
        const { results, error } = await replay(caseName, calls);
        if (error || results.some((r) => !r.ok)) { detected = true; break; }
      }
      if (!detected && rec.calls[i].pages.length) silent.push(i);
    }
    assert.deepEqual(silent, []);
  });
}
