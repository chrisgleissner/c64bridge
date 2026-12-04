import test from "#test/runner";
import assert from "#test/assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeContext } from "../scripts/hil/knowledge/device.mjs";
import { fixtureFile } from "../scripts/hil/knowledge/cases/rest-conformance.mjs";

// A knowledge HIL run with --no-ledger writes no ledger row, so it must not replace a committed REST fixture: the
// fixture names the ledger row of its recording (restMockConformance.test.mjs). Three --no-ledger runs on 2026-12-04
// overwrote test/fixtures/knowledge/rest/u64-ea0ec543.json before this rule.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const be = { info: {} };

test("a --no-ledger run writes the REST fixture into its artifact directory", () => {
  const ctx = makeContext("u64", be, { workDir: "/w", artifactDir: "/tmp/artifacts/rest-conformance", recordFixtures: false }).ctx;
  assert.equal(fixtureFile(ctx, "ea0ec543"), "/tmp/artifacts/rest-conformance/u64-ea0ec543.json");
});

test("a ledger run writes the committed REST fixture", () => {
  const ctx = makeContext("c64u", be, { workDir: "/w", artifactDir: "/tmp/artifacts/rest-conformance" }).ctx;
  assert.equal(fixtureFile(ctx, "1.2.1"), path.join(repo, "test/fixtures/knowledge/rest/c64u-1.2.1.json"));
});

test("REST fixture inputs include the case and request definitions", async () => {
  const { restInputsSha256 } = await import("../scripts/hil/knowledge/cases/rest-conformance.mjs");
  assert.match(restInputsSha256(), /^[0-9a-f]{64}$/);
  assert.notEqual(restInputsSha256([Buffer.from("a"), Buffer.from("bc")]), restInputsSha256([Buffer.from("ab"), Buffer.from("c")]));
  assert.notEqual(restInputsSha256([Buffer.from("a"), Buffer.from("b")]), restInputsSha256([Buffer.from("a"), Buffer.from("c")]));
});
