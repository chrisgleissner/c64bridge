import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
  const run = MOCK_FIRMWARE_PROFILES[profile] ? test : test.skip;
  run(`mock profile ${profile} answers the shared REST definitions as ${fx.product} ${fx.firmware} did (${fx.recorded})`, async (t) => {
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

test("mock profile u2-3.15a (source-derived, no recording): poweroff 501, U64-only routes absent", async (t) => {
  const mock = await startMockC64Server({ profile: "u2-3.15a" });
  t.after(() => mock.close());
  const poweroff = await fetch(`${mock.baseUrl}/v1/machine:poweroff`, { method: "PUT" });
  assert.equal(poweroff.status, 501);
  assert.deepEqual((await poweroff.json()).errors, ["This command is not supported on this architecture"]);
  assert.equal(mock.state.poweroffs, 0);
  for (const [method, route] of [["GET", "/v1/machine:input"], ["GET", "/v1/machine:debugreg"], ["PUT", "/v1/streams/video:start?ip=127.0.0.1"]]) {
    assert.equal((await fetch(`${mock.baseUrl}${route}`, { method })).status, 404, route);
  }
  assert.equal((await fetch(`${mock.baseUrl}/v1/machine:menu_screen`)).status, 404, "no menu shown");
});
