import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { MOCK_FIRMWARE_PROFILES, startMockC64Server } from "../scripts/mockC64Server.mjs";
import { REST_CASES, normaliseResponse, rawRequest, recordable, runRestCase } from "./conformance/rest-cases.mjs";

// Replays the shared REST definitions (test/conformance/rest-cases.mjs) against the mock and compares the answers with
// the responses recorded on devices (test/fixtures/knowledge/rest/<target>-<firmware>.json, written by
// `npm run hil:knowledge -- --target <t> --case rest-conformance`). A fixture is replayed against the mock profile
// with the same target and firmware; `exclusions` in the fixture name the cases where the mock differs on purpose.
// doc/knowledge/conventions.md section 7: a mock response that a recorded device response contradicts is a mock defect.

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/knowledge/rest");
const fixtures = fs.readdirSync(FIXTURE_DIR)
  .filter((f) => /^(u64|c64u|u64e2|u2)-[^/]+\.json$/.test(f))
  .map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), "utf8")) }));

// Definitions added after a recording was made, which the device of that recording has not answered yet. Each entry
// is a case missing from the fixture, with a reason; the coverage test below fails for any other missing case, and for
// an entry that the fixture has recorded since (review cycle 5, m5).
const OPENAPI_PENDING = { "openapi-yaml": "Added after the fixture was recorded; that build is no longer on a bench device." };
const PALETTE_0 = { "stream-video-palette-0": "Added after the fixture was recorded (#274, REST-138)." };
const NOT_RECORDED = {
  "u64-ae97834c.json": { ...PALETTE_0, ...OPENAPI_PENDING },
};

// Definitions whose recording depends on a program that rest-conformance runs on the 6510 first (runDefinition): the
// mock runs no 6510 program and has no ROM images, so it cannot give the CPU-side bytes or the ROM bytes at $A000.
const MOCK_CANNOT_REPLAY = {
  "openapi-yaml": "The body is the specification each firmware generates for itself; the mock serves a minimal document, which the definition's own check covers.",
  "writemem-cpu-port-visibility": "The parked 6510 program stores its own reads at $CFF0, and REST reads BASIC ROM bytes at $A000; the mock has neither.",
};

/** Coverage problems of one fixture: definitions neither recorded, excluded nor listed in `notRecorded`, and
 * `notRecorded` entries that are recorded, name no definition or give no reason. */
function coverageProblems(fx, notRecorded = NOT_RECORDED[fx.file] ?? {}, defs = REST_CASES) {
  const problems = defs.map((d) => d.id)
    .filter((id) => !(id in fx.cases) && !fx.exclusions?.[id] && !(id in notRecorded))
    .map((id) => `${fx.file}: ${id} has no recording, exclusion or NOT_RECORDED entry`);
  for (const [id, reason] of Object.entries(notRecorded)) {
    if (id in fx.cases) problems.push(`${fx.file}: ${id} is recorded now; remove its NOT_RECORDED entry`);
    if (!defs.some((c) => c.id === id)) problems.push(`NOT_RECORDED ${fx.file}: ${id} names no definition`);
    if (!(typeof reason === "string" && reason.length > 20)) problems.push(`NOT_RECORDED ${fx.file}: ${id} needs a reason`);
  }
  return problems;
}

test("REST fixtures: every shared definition is recorded, excluded or listed as not recorded, with a reason", () => {
  for (const fx of fixtures) assert.deepEqual(coverageProblems(fx), []);
  for (const file of Object.keys(NOT_RECORDED)) assert.ok(fixtures.some((f) => f.file === file), `NOT_RECORDED names ${file}, which is not a fixture`);
});

test("the coverage check reports a missing recording and a stale NOT_RECORDED entry (negative cases)", () => {
  const fx = fixtures.find((f) => f.file === "u64-ea0ec543.json");
  assert.ok(fx, "u64 fixture missing");
  // A fixture copy that lacks one recorded definition, without an exclusion or an entry: reported.
  const known = NOT_RECORDED[fx.file];
  const missing = structuredClone(fx);
  delete missing.cases["configs-wildcard-item"];
  assert.deepEqual(coverageProblems(missing, known), ["u64-ea0ec543.json: configs-wildcard-item has no recording, exclusion or NOT_RECORDED entry"]);
  // The same copy with an entry and a reason: accepted.
  assert.deepEqual(coverageProblems(missing, { ...known, "configs-wildcard-item": "not answered by the device of this recording yet" }), []);
  // An entry for a definition that the fixture records: reported as stale (the failure of review cycle 6 finding 1).
  assert.deepEqual(coverageProblems(fx, { ...known, "configs-wildcard-item": "not answered by the device of this recording yet" }),
    ["u64-ea0ec543.json: configs-wildcard-item is recorded now; remove its NOT_RECORDED entry"]);
  // An entry without a reason, and one that names no definition: reported.
  assert.equal(coverageProblems(missing, { ...known, "configs-wildcard-item": "" }).length, 1);
  assert.equal(coverageProblems(fx, { ...known, "no-such-case": "a reason that is long enough to count" }).length, 1);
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
  const profile = fx.file.replace(/\.json$/, "");
  // A recording without a matching mock profile fails: skipping it would leave a new device recording unchecked.
  test(`mock profile ${profile} answers the shared REST definitions as ${fx.product} ${fx.firmware} did (${fx.recorded})`, async (t) => {
    assert.ok(MOCK_FIRMWARE_PROFILES[profile], `${fx.file}: no mock profile "${profile}" in scripts/mockC64Server.mjs (MOCK_FIRMWARE_PROFILES); add one that models this device and firmware`);
    const mock = await startMockC64Server({ profile });
    t.after(() => mock.close());
    const mismatches = [];
    for (const def of REST_CASES) {
      const res = await runRestCase(mock.baseUrl, def);
      if (def.check) def.check(res, assert);
      if (fx.exclusions?.[def.id] || !fx.cases[def.id] || MOCK_CANNOT_REPLAY[def.id]) continue;
      const got = recordable(res);
      if (!isDeepStrictEqual(got, fx.cases[def.id])) mismatches.push(`${def.id}\n  mock:   ${JSON.stringify(got)}\n  device: ${JSON.stringify(fx.cases[def.id])}`);
    }
    assert.deepEqual(mismatches, [], `mock differs from ${fx.file}:\n${mismatches.join("\n")}`);
  });
}

test("the comparison detects a device answer that the mock does not give (palette=1 recorded as 200)", async (t) => {
  const fx = fixtures.find((f) => MOCK_FIRMWARE_PROFILES[f.file.replace(/\.json$/, "")]);
  assert.ok(fx, "no fixture with a mock profile");
  const mock = await startMockC64Server({ profile: fx.file.replace(/\.json$/, "") });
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
    assert.ok(!make.includes("u64_config.cc"), `${mk} does not build u64_config.cc`);
  }
  assert.ok(show("software/u64/u64_config.cc").includes('register_store(STORE_PAGE_ID, "U64 Specific Settings"'), "u64_config.cc registers the U64 store");
  assert.ok(show("software/api/route_configs.cc").includes(`resp->error("No configuration category matches '%s'.", args.get_path(0));`), "configs not-found text");
  const machine = show("software/api/route_machine.cc");
  const dbg = machine.indexOf("API_CALL(GET, machine, debugreg");
  assert.ok(dbg > 0 && machine.lastIndexOf("#if U64", dbg) > machine.lastIndexOf("#endif", dbg), "debugreg is inside #if U64");
});

// Review cycle 6 finding 8. Oracles: the 2000-byte menu recorded on the U2+L bc1e47f8 (test/fixtures/knowledge/menu-screen,
// ledger 2026-12-04T11:49:24.619Z) and the LED categories that the led-registers case read on the devices (ledger rows
// 2026-12-04T11:54:20.490Z, C64U 1.2.1, and 2026-12-04T11:37:28.672Z, U64 ea0ec543: observed.ledStripMode).
test("mock profile u2-3.15a serves the menu recorded on the U2+L, which has no line with a background colour (REST-135)", async (t) => {
  const dir = path.join(path.dirname(FIXTURE_DIR), "menu-screen");
  const recorded = fs.readFileSync(path.join(dir, "u2-bc1e47f8-main-menu.bin"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).files["u2-bc1e47f8-main-menu.bin"].ledger, "2026-12-04T11:49:24.619Z");
  const mock = await startMockC64Server({ profile: "u2-3.15a" });
  t.after(() => mock.close());
  await fetch(`${mock.baseUrl}/v1/machine:menu_button`, { method: "PUT" });
  const body = Buffer.from(await (await fetch(`${mock.baseUrl}/v1/machine:menu_screen`)).arrayBuffer());
  assert.deepEqual(body, recorded);
  const backgroundRows = [...Array(25).keys()].filter((row) => [...body.subarray(1000 + row * 40, 1040 + row * 40)].some((c) => c >> 4));
  assert.deepEqual(backgroundRows, []);
});

const LEDGER = path.join(path.dirname(fileURLToPath(import.meta.url)), "../evidence/ledger.jsonl");
const ledgerRow = (ts) => fs.readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.ts === ts);
for (const [profile, ts] of [["c64u-1.2.1", "2026-12-10T15:18:10.237Z"], ["c64u-3811a3e2", "2026-12-04T11:54:20.490Z"], ["u64-ea0ec543", "2026-12-04T11:37:28.672Z"]]) {
  test(`mock profile ${profile} answers the LED categories as the device did (led-registers ${ts})`, async (t) => {
    const row = ledgerRow(ts);
    assert.equal(`${row.target}-${row.git_commit_hash.slice(0, 8)}`, profile === "c64u-1.2.1" ? "c64u-31687dbd" : profile);
    const mock = await startMockC64Server({ profile });
    t.after(() => mock.close());
    for (const [category, observed] of Object.entries(row.observed.ledStripMode)) {
      const res = await fetch(`${mock.baseUrl}/v1/configs/${encodeURIComponent(category)}`);
      const answer = res.status === 200 ? (await res.json())[category]?.["LedStrip Mode"] : `HTTP ${res.status}`;
      assert.equal(answer, observed, `${profile} GET configs/${category}`);
    }
  });
}

// Review cycle 6 finding 5: a device fixture is the recording of a rest-conformance ledger row (the registry cites those
// rows). A re-recording without a ledger row (for example a run with --no-ledger) changes `recorded` and fails here.
// c64u-3811a3e2.json was recorded as c64u-1.2.1.json, before the build that reports 1.2.1 was told apart from the published one.
const FIXTURE_RENAMED = { "c64u-3811a3e2.json": "c64u-1.2.1.json" };
function recordingRow(fx, rows) {
  const t = Date.parse(fx.recorded);
  // A run whose result is fail because an ID failed (not a precondition) still recorded every answer, as for a ledger: citation.
  const citable = (r) => r.result === "pass" || (r.result === "fail" && Object.values(r.verdicts ?? {}).includes("fail"));
  return rows.find((r) => r.case === "hil:knowledge/rest-conformance" && r.target === fx.target && citable(r)
    && (r.observed?.fixture === `test/fixtures/knowledge/rest/${fx.file}` || r.observed?.fixture === `test/fixtures/knowledge/rest/${FIXTURE_RENAMED[fx.file]}`) && Date.parse(r.ts) >= t && Date.parse(r.ts) - t < 5000);
}
// Review cycle 7, finding 6: the row also records what was written. `statuses` holds every case's status sequence and
// `fixtureSha256` the SHA-256 of the written file, so a hand edit of a recorded status or body fails here. `exclusions`
// are annotations that the runner copies from the committed fixture; the only later edit of them is listed here with the
// exclusions the file had when it was written: the U64 recording of 11:38:15Z copied the configs-dotdot-category entry,
// which review cycle 6 (commit 7148ee98) removed after the case was recorded through the raw-socket runner.
const U64_EXCLUSION_REMOVAL = {
  file: "u64-ea0ec543.json",
  ledgerTimestamp: "2026-12-04T11:38:15.142Z",
  atRecording: { "configs-dotdot-category": "Recorded through fetch, which sent GET /v1/ instead of /v1/configs/%2E%2E; the recording does not show the U64 answer for category '..' (see note). Remove this exclusion after the U64 is re-recorded with the raw-socket runner." },
  current: {},
};
function recordingContentProblems(fx, row) {
  const { file, ...content } = fx;
  const problems = [];
  const statuses = Object.fromEntries(Object.entries(content.cases).map(([k, v]) => [k, v.map((x) => x.status).join(",")]));
  if (!isDeepStrictEqual(statuses, row.observed?.statuses)) problems.push(`${file}: the status sequences differ from observed.statuses of row ${row.ts}`);
  if (file === U64_EXCLUSION_REMOVAL.file && row.ts === U64_EXCLUSION_REMOVAL.ledgerTimestamp) {
    if (isDeepStrictEqual(content.exclusions, U64_EXCLUSION_REMOVAL.current)) {
      content.exclusions = U64_EXCLUSION_REMOVAL.atRecording;
    } else {
      problems.push(`${file}: the exclusions differ from the recorded review correction for row ${row.ts}`);
    }
  }
  const written = `${JSON.stringify(content, null, 2)}\n`;
  if (createHash("sha256").update(written).digest("hex") !== row.observed?.fixtureSha256) problems.push(`${file}: the content differs from the file that row ${row.ts} wrote (fixtureSha256)`);
  return problems;
}

// #274: a fixture names the inputs of the case version that recorded it (restInputsSha256), and the ledger row of the
// recording observed the same hash. The two recordings below were made before the case recorded inputsSha256; they are
// excepted only for that recording time, so a re-recording without the hash fails.
const RECORDED_BEFORE_INPUTS_SHA256 = { "c64u-3811a3e2.json": "2026-12-04T11:44:57Z", "u64-ea0ec543.json": "2026-12-04T11:38:15Z" };
function inputsProblems(fx, row) {
  const recorded = fx.inputsSha256, observed = row.observed?.inputsSha256;
  if (RECORDED_BEFORE_INPUTS_SHA256[fx.file] === fx.recorded) {
    return recorded === undefined && observed === undefined ? [] : [`${fx.file}: listed as recorded before inputsSha256, but it or row ${row.ts} has one`];
  }
  if (!recorded || recorded !== observed) return [`${fx.file}: inputsSha256 ${recorded ?? "(none)"} differs from observed.inputsSha256 ${observed ?? "(none)"} of row ${row.ts}`];
  return [];
}

test("REST fixtures: the fixture inputs hash is the one that its ledger row observed", () => {
  const row = (inputsSha256) => ({ ts: "2026-12-05T10:00:00.000Z", observed: inputsSha256 ? { inputsSha256 } : {} });
  const fx = { file: "c64u-1.2.1.json", recorded: "2026-12-05T10:00:00Z", inputsSha256: "a".repeat(64) };
  assert.deepEqual(inputsProblems(fx, row("a".repeat(64))), []);
  assert.match(inputsProblems(fx, row("b".repeat(64))).join(), /differs from observed.inputsSha256/);
  assert.match(inputsProblems({ ...fx, inputsSha256: undefined }, row(undefined)).join(), /\(none\)/);
  // The exception holds only for the listed recording time.
  assert.deepEqual(inputsProblems({ file: "c64u-3811a3e2.json", recorded: "2026-12-04T11:44:57Z" }, row(undefined)), []);
  assert.match(inputsProblems({ file: "c64u-3811a3e2.json", recorded: "2026-12-04T11:44:57Z" }, row("a".repeat(64))).join(), /listed as recorded before/);
  const rows = fs.readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  for (const f of fixtures) assert.deepEqual(inputsProblems(f, recordingRow(f, rows)), []);
});

test("REST fixtures: the historical U64 exclusion change applies only to the original ledger row", () => {
  const file = "u64-ea0ec543.json";
  const cases = { sample: [{ status: 200 }] };
  const fx = { file, recorded: "2026-12-04T11:38:15Z", cases, exclusions: {} };
  const row = (ts, fixtureSha256) => ({ ts, observed: { statuses: { sample: "200" }, fixtureSha256 } });
  // SHA-256 of the synthetic fixture with the original configs-dotdot-category annotation.
  const original = row("2026-12-04T11:38:15.142Z", "0c844e5fa864477640a626672a0436efdbb22952718d7279e6cfd2b175defb64");
  assert.deepEqual(recordingContentProblems(fx, original), []);
  assert.match(recordingContentProblems({ ...fx, exclusions: { sample: "hand edit" } }, original).join("\n"), /exclusions/);
  assert.match(recordingContentProblems({ ...fx, exclusions: undefined }, original).join("\n"), /exclusions/);
});

test("REST fixtures: a later U64 recording hashes its exclusions as written", () => {
  const fx = { file: "u64-ea0ec543.json", recorded: "2026-12-05T11:38:15Z", cases: { sample: [{ status: 200 }] }, exclusions: {} };
  const later = { ts: "2026-12-05T11:38:15.142Z", observed: {
    statuses: { sample: "200" },
    fixtureSha256: "563b3ead213426de8360772361055cdc919d65444e9f04096c2cbd384546c006",
  } };
  assert.deepEqual(recordingContentProblems(fx, later), []);
  assert.match(recordingContentProblems({ ...fx, exclusions: { sample: "hand edit" } }, later).join("\n"), /fixtureSha256/);
});

test("REST fixtures: each device recording is the recording of a passing rest-conformance ledger row", () => {
  const rows = fs.readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  for (const fx of fixtures) {
    const row = recordingRow(fx, rows);
    assert.ok(row, `${fx.file}: recorded ${fx.recorded} names no rest-conformance ledger row; re-record with the ledger or restore the cited recording`);
    assert.equal(row.git_commit_hash, fx.gitCommitHash, `${fx.file}: build of row ${row.ts}`);
    assert.deepEqual(recordingContentProblems(fx, row), []);
    // Negative cases: a changed status, and a changed body with the same status, are reported.
    const [name, steps] = Object.entries(fx.cases)[0];
    const status = { ...fx, cases: { ...fx.cases, [name]: [{ ...steps[0], status: steps[0].status === 200 ? 404 : 200 }, ...steps.slice(1)] } };
    assert.equal(recordingContentProblems(status, row).length, 2, `${fx.file}: changed status of ${name}`);
    const body = { ...fx, cases: { ...fx.cases, [name]: [{ ...steps[0], edited: true }, ...steps.slice(1)] } };
    assert.deepEqual(recordingContentProblems(body, row), [`${fx.file}: the content differs from the file that row ${row.ts} wrote (fixtureSha256)`]);
  }
  // Negative case: a recording time without a row (a --no-ledger re-recording) is reported.
  assert.equal(recordingRow({ ...fixtures[0], recorded: "2026-12-04T12:16:56Z" }, rows), undefined);
});

test("wake configuration and CPU port visibility have explicit REST probes", async (t) => {
  const mock = await startMockC64Server({ profile: "u64-ea0ec543" });
  t.after(() => mock.close());
  const wake = REST_CASES.find((def) => def.id === "configs-wake-on-wifi");
  const port = REST_CASES.find((def) => def.id === "writemem-cpu-port-visibility");
  assert.ok(wake && port);
  const [wakeResult] = await runRestCase(mock.baseUrl, wake);
  assert.equal(wakeResult.status, 200);
  assert.deepEqual(wakeResult.body.json["U64 Specific Settings"], {});
  const result = recordable(await runRestCase(mock.baseUrl, port));
  const readback = (address) => result.filter((step) => step.request.path.includes(`address=${address}&length=`));
  assert.equal(readback("A000").length, 2);
  const portReads = readback("0000");
  assert.equal(portReads.length, 3);
  assert.equal(portReads[2].hex, portReads[0].hex);
  assert.equal(portReads[1].hex.slice(2), (parseInt(portReads[0].hex.slice(2), 16) ^ 1).toString(16).padStart(2, "0"));
  const restored = await rawRequest(mock.baseUrl, "GET", "/v1/machine:readmem?address=0000&length=2");
  assert.equal(restored.bytes.toString("hex"), portReads[0].hex);
});

test("a failed observation after writing the CPU port still restores it", async (t) => {
  const mock = await startMockC64Server({ profile: "u64-ea0ec543" });
  t.after(() => mock.close());
  const read = () => rawRequest(mock.baseUrl, "GET", "/v1/machine:readmem?address=0000&length=2");
  const original = (await read()).bytes;
  const probe = REST_CASES.find((def) => def.id === "writemem-cpu-port-visibility");
  assert.ok(probe);
  const interrupted = {
    ...probe,
    steps: [...probe.steps.slice(0, 3), { method: "GET", path: () => { throw new Error("observation interrupted"); } }],
  };
  await assert.rejects(runRestCase(mock.baseUrl, interrupted), /observation interrupted/);
  assert.deepEqual((await read()).bytes, original);
});

test("U2+L mock does not expose the Ultimate 64 audio mixer", async (t) => {
  const mock = await startMockC64Server({ profile: "u2-3.15a" });
  t.after(() => mock.close());
  const response = await fetch(`${mock.baseUrl}/v1/configs/Audio%20Mixer`);
  assert.equal(response.status, 404);
});


test("OpenAPI probe recognizes the served snapshot header and rejects other documents", () => {
  const probe = REST_CASES.find((def) => def.id === "openapi-yaml");
  const response = (text) => ({ status: 200, body: normaliseResponse(200, "application/yaml", Buffer.from(text), probe.steps[0]) });
  const snapshot = fs.readFileSync(new URL("../doc/c64u/served/c64u-1.2.1-openapi.yaml", import.meta.url), "utf8");
  probe.check([response(snapshot)], assert);
  assert.throws(() => probe.check([response("# comment\nnot-openapi: 3.1.0\n")], assert));
});
