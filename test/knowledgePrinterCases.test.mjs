// Replays the recorded jobs of every printer HIL case (device runs, stored as gzip JSON) through the case's own check
// function (runChecks). The recorded run must pass every check. Each recorded job is then altered in turn (the last dot of
// each page removed; one page dropped) and at least one check must fail, which shows that every job result is compared.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipJson, replaySession } from "../scripts/hil/knowledge/printer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "fixtures/knowledge/printer");
const fixtures = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^(protocol-basics|mps-text|mps-bitmap|epson-text|epson-bitmap)-.*\.json\.gz$/.test(f)) : [];

async function replay(caseName, calls) {
  const mod = await import(`../scripts/hil/knowledge/cases/printer-${caseName}.mjs`);
  const results = [];
  const ctx = { check: (key, ok, detail) => results.push({ key, ok: !!ok, detail }), observe() {}, notApplicable() {} };
  let error = null;
  try { await mod.runChecks(ctx, replaySession(calls)); } catch (e) { error = e; }
  return { results, error };
}

for (const file of fixtures) {
  const rec = gunzipJson(fs.readFileSync(path.join(dir, file)));
  const caseName = file.replace(/-(u64|u2|c64u)\.json\.gz$/, "");
  test(`${file}: the recorded run passes every check of printer-${caseName}`, async () => {
    const { results, error } = await replay(caseName, rec.calls);
    assert.equal(error, null, String(error));
    assert.ok(results.length > 5);
    assert.deepEqual(results.filter((r) => !r.ok), []);
  });
  test(`${file}: altering any recorded job makes a check fail`, async () => {
    const silent = [];
    for (let i = 0; i < rec.calls.length; i++) {
      for (const how of ["dot", "page"]) {
        const calls = JSON.parse(JSON.stringify(rec.calls));
        const pages = calls[i].pages;
        if (how === "dot") { if (!pages.some((p) => p.length)) continue; for (const p of pages) p.pop(); } else { if (!pages.length) continue; pages.pop(); }
        const { results, error } = await replay(caseName, calls);
        if (!error && results.every((r) => r.ok)) silent.push(`${i}:${how}`);
      }
    }
    assert.deepEqual(silent, []);
  });
}
