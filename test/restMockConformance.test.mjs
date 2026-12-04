import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { MOCK_FIRMWARE_PROFILES, startMockC64Server } from "../scripts/mockC64Server.mjs";
import { REST_CASES, recordable, runRestCase } from "./conformance/rest-cases.mjs";

// Replays the shared REST definitions (test/conformance/rest-cases.mjs) against the mock and compares the answers with
// the responses recorded on devices (test/fixtures/knowledge/rest/<target>-<firmware>.json, written by
// `npm run hil:knowledge -- --target <t> --case rest-conformance`). A fixture is replayed against the mock profile
// with the same target and firmware; `exclusions` in the fixture name the cases where the mock differs on purpose.
// doc/knowledge/conventions.md section 7: a mock response that a recorded device response contradicts is a mock defect.

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/knowledge/rest");
const fixtures = fs.readdirSync(FIXTURE_DIR)
  .filter((f) => /^(u64|c64u|u64e2|u2)-[^/]+\.json$/.test(f))
  .map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), "utf8")) }));

// Definitions added after a recording was made, which the device of that recording could not answer since (the U64 is
// offline since 2026-12-03). Each entry is a case missing from the fixture; the coverage test below fails for any other
// missing case, and for an entry that the fixture has recorded since (review cycle 5, m5).
const NOT_RECORDED = {
  "u64-ea0ec543.json": {
    "configs-wildcard-item": "added in review cycle 4 (ULT-092) after the U64 recording of 2026-12-03; the U64 has been offline since, so its answer is not recorded",
    "configs-put-unknown-category": "added in review cycle 4 (ULT-092) after the U64 recording of 2026-12-03; the U64 has been offline since, so its answer is not recorded",
    "configs-put-unknown-item": "added in review cycle 4 (ULT-092) after the U64 recording of 2026-12-03; the U64 has been offline since, so its answer is not recorded",
  },
};

/** Definitions of REST_CASES that a fixture neither recorded nor excludes and that NOT_RECORDED does not name. */
function uncoveredDefinitions(fx, defs = REST_CASES, notRecorded = NOT_RECORDED[fx.file] ?? {}) {
  return defs.map((d) => d.id).filter((id) => !(id in fx.cases) && !fx.exclusions?.[id] && !notRecorded[id]);
}

test("REST fixtures: every shared definition is recorded, excluded or listed as not recorded, with a reason", () => {
  for (const fx of fixtures) {
    assert.deepEqual(uncoveredDefinitions(fx), [], `${fx.file}: definitions without a recording, an exclusion or a NOT_RECORDED entry`);
    for (const [id, reason] of Object.entries(NOT_RECORDED[fx.file] ?? {})) {
      assert.ok(!(id in fx.cases), `${fx.file}: ${id} is recorded now; remove its NOT_RECORDED entry`);
      assert.ok(REST_CASES.some((c) => c.id === id), `NOT_RECORDED ${fx.file}: ${id} names no definition`);
      assert.ok(reason.length > 20, `NOT_RECORDED ${fx.file}: ${id} needs a reason`);
    }
  }
  for (const file of Object.keys(NOT_RECORDED)) assert.ok(fixtures.some((f) => f.file === file), `NOT_RECORDED names ${file}, which is not a fixture`);
  // The check fails for a fixture that lacks a definition without an entry (the u64 fixture before the entries above).
  const u64 = fixtures.find((f) => f.file === "u64-ea0ec543.json");
  assert.deepEqual(uncoveredDefinitions(u64, REST_CASES, {}), ["configs-wildcard-item", "configs-put-unknown-category", "configs-put-unknown-item"]);
});

test("REST fixtures: every recorded case exists in the shared definitions and every exclusion has a reason", () => {
  assert.ok(fixtures.length > 0, "no device fixture recorded");
  const ids = new Set(REST_CASES.map((c) => c.id));
  for (const fx of fixtures) {
    for (const id of Object.keys(fx.cases)) assert.ok(ids.has(id), `${fx.file}: case ${id} is not in rest-cases.mjs`);
    for (const [id, reason] of Object.entries(fx.exclusions ?? {})) {
      assert.ok(ids.has(id), `${fx.file}: exclusion ${id} names no case`);
      assert.ok(typeof reason === "string" && reason.length > 20, `${fx.file}: exclusion ${id} needs a reason`);
    }
  }
});

for (const fx of fixtures) {
  const profile = `${fx.target}-${fx.firmware}`;
  // A recording without a matching mock profile fails: skipping it would leave a new device recording unchecked.
  test(`mock profile ${profile} answers the shared REST definitions as ${fx.product} ${fx.firmware} did (${fx.recorded})`, async (t) => {
    assert.ok(MOCK_FIRMWARE_PROFILES[profile], `${fx.file}: no mock profile "${profile}" in scripts/mockC64Server.mjs (MOCK_FIRMWARE_PROFILES); add one that models this device and firmware`);
    const mock = await startMockC64Server({ profile });
    t.after(() => mock.close());
    const mismatches = [];
    for (const def of REST_CASES) {
      const res = await runRestCase(mock.baseUrl, def);
      if (def.check) def.check(res, assert);
      if (fx.exclusions?.[def.id] || !fx.cases[def.id]) continue;
      const got = recordable(res);
      if (!isDeepStrictEqual(got, fx.cases[def.id])) mismatches.push(`${def.id}\n  mock:   ${JSON.stringify(got)}\n  device: ${JSON.stringify(fx.cases[def.id])}`);
    }
    assert.deepEqual(mismatches, [], `mock differs from ${fx.file}:\n${mismatches.join("\n")}`);
  });
}

test("the comparison detects a device answer that the mock does not give (palette=1 recorded as 200)", async (t) => {
  const fx = fixtures.find((f) => MOCK_FIRMWARE_PROFILES[`${f.target}-${f.firmware}`]);
  assert.ok(fx, "no fixture with a mock profile");
  const mock = await startMockC64Server({ profile: `${fx.target}-${fx.firmware}` });
  t.after(() => mock.close());
  // The old mock accepted any stream parameter with 200; the device refuses palette with 400 (#240).
  const tampered = structuredClone(fx.cases["stream-video-palette-1"]);
  tampered[0].status = 200;
  const got = recordable(await runRestCase(mock.baseUrl, REST_CASES.find((c) => c.id === "stream-video-palette-1")));
  assert.equal(isDeepStrictEqual(got, tampered), false);
});

// TOOL-726. A raw GET /v1/configs/%2E%2E on the C64U 1.2.1 answered 404 with JSON errors
// ["No configuration category matches '..'."] (fix-c3-ultimate finding 1). fetch removes %2E%2E as a dot segment and
// sends GET /v1/, which answers 404 with an empty body, so a fetch-based runner records the wrong route's answer.
test("runRestCase sends configs/%2E%2E unchanged and the mock answers for category '..' (TOOL-726)", async (t) => {
  const mock = await startMockC64Server({ profile: "c64u-1.2.1" });
  t.after(() => mock.close());
  const [r] = await runRestCase(mock.baseUrl, REST_CASES.find((c) => c.id === "configs-dotdot-category"));
  assert.equal(r.request.path, "/v1/configs/%2E%2E");
  assert.equal(r.status, 404);
  assert.equal(r.body.contentType, "application/json");
  assert.deepEqual(r.body.json?.errors, ["No configuration category matches '..'."]);
  // The same request through fetch reaches a different route; this is the difference the raw runner removes.
  const viaFetch = await fetch(`${mock.baseUrl}/v1/configs/%2E%2E`);
  assert.equal(await viaFetch.text(), "");
});

test("mock profile u2-3.15a answers like the firmware source table (source-derived, no recording)", async (t) => {
  const table = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "source-table-u2-3.15a.json"), "utf8"));
  const mock = await startMockC64Server({ profile: "u2-3.15a" });
  t.after(() => mock.close());
  for (const exp of table.expected) {
    const res = await fetch(`${mock.baseUrl}${exp.path}`, { method: exp.method, ...(exp.method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{}" } : {}) });
    assert.equal(res.status, exp.status, `${exp.method} ${exp.path}`);
    if (exp.errors) assert.deepEqual((await res.json()).errors, exp.errors, `${exp.method} ${exp.path}`);
  }
  assert.equal(mock.state.poweroffs, 0);
  assert.equal((await fetch(`${mock.baseUrl}/v1/machine:menu_screen`)).status, 404, "no menu shown");
});

// The table is read from the firmware source; when a local clone is present, check the table against the pinned source.
const FIRMWARE_REPO = process.env.FIRMWARE_REPO ?? path.join(os.userInfo().homedir, "dev/c64/1541ultimate");
const firmwareAvailable = fs.existsSync(path.join(FIRMWARE_REPO, ".git"));
(firmwareAvailable ? test : test.skip)("u2-3.15a source table agrees with the pinned firmware source", () => {
  const table = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "source-table-u2-3.15a.json"), "utf8"));
  const show = (file) => execFileSync("git", ["-C", FIRMWARE_REPO, "show", `${table.revision}:${file}`], { encoding: "utf8", maxBuffer: 1 << 26 });
  const input = show("software/api/route_input.cc");
  assert.ok(input.includes(`INPUT_CAPABILITY_ERROR = "${table.inputCapabilityError}"`));
  const [head, tail] = [input.split("API_CALL(GET, machine, input")[0], input.split("API_CALL(GET, machine, input")[1]];
  assert.ok(!/#if U64\s*$/.test(head.split("\n").slice(-2).join("\n")) || head.trimEnd().endsWith("#endif"), "GET machine:input must be registered outside #if U64");
  assert.match(tail, /#else\s+resp->error\(INPUT_CAPABILITY_ERROR\);\s+resp->json_response\(HTTP_NOT_IMPLEMENTED\);/);
  for (const mk of ["target/u2/riscv", "target/u2plus/nios", "target/u2plus_L/riscv"]) {
    const make = show(`${mk}/ultimate/Makefile`);
    assert.ok(make.includes("route_input.cc"), `${mk} builds route_input.cc`);
    assert.ok(!make.includes("route_streams.cc"), `${mk} does not build route_streams.cc`);
  }
  const machine = show("software/api/route_machine.cc");
  const dbg = machine.indexOf("API_CALL(GET, machine, debugreg");
  assert.ok(dbg > 0 && machine.lastIndexOf("#if U64", dbg) > machine.lastIndexOf("#endif", dbg), "debugreg is inside #if U64");
});
