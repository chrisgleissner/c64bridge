import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { loadContext, parseTsv, runCheck, scanMarkdown, scanTestSource, findUris, findRelativeLinks, computeStatus, caseAssertionIds, checkRagIndex, ciViceTestsFromWorkflow, packageMatches, REPO } from "../scripts/knowledge.mjs";
import { computeVerdicts, idsOf, idsWithoutCheck } from "../scripts/hil/knowledge/verdicts.mjs";
import { viceVersionProblem } from "./helpers/knowledgeVice.mjs";

const HEADER = "id\tmethod\ttargets\tevidence\tchecked\tnote\n";
const INV_HEADER = "path\tcategory\tserved\tdisposition\tnote\n";
const SOURCES = [
  "## Source code", "| Code | Source | Revision |", "|---|---|---|", "| `1541U` | fw | abc |",
  "## ROM images", "| Code | Image | SHA-256 |", "|---|---|---|", "| `KERNAL-03` | k | `" + "a".repeat(64) + "` |",
  "## Publications", "| Code | Pub | Id |", "|---|---|---|", "| `PRG` | prg | p |",
  "## Firmware builds", "| Label | Device | Meaning |", "|---|---|---|", "| `u64@ea0ec543` | U64 | build |", "| `c64u@1.2.1` | C64U | release |", "| `u64@3.15a` | U64 | release |", "| `u64@3.15a-reported` | U64 | reported |",
].join("\n");

/** A consistent in-memory repository; each test overrides one part to violate one rule. */
function repo(over = {}) {
  const base = {
    mdFiles: { "data/a.md": "Fact one. <!-- A:UCI-001 -->\nSee c64://ultimate/uci and [b](b.md).\n", "data/b.md": "b\n" },
    inventory: { path: "doc/knowledge/inventory.tsv", text: INV_HEADER + "data/a.md\tknowledge\tresource\tpending\t\ndata/b.md\tknowledge\tno\tpending\t\n" },
    registry: [{ path: "doc/knowledge/assertions/uci.tsv", text: HEADER + "UCI-001\treference\tany\tref:PRG:p.1\t2026-12-03\t\n" }],
    sourcesText: SOURCES,
    ledgerRows: [{ ts: "2026-12-03T14:05Z" }],
    ledgerTs: new Set(["2026-12-03T14:05Z"]),
    hilCases: new Set(),
    testFiles: {},
    servedUris: new Set(["c64://ultimate/uci", "c64://skills/demo"]),
    fileExists: (p) => p === "data/b.md" || p === "data/a.md",
  };
  return { ...base, ...over };
}
const messages = (ctx) => runCheck(ctx).errors.map((e) => `${e.file}:${e.line}: ${e.message}`);
const expectError = (ctx, re) => assert.ok(messages(ctx).some((m) => re.test(m)), `expected ${re} in:\n${messages(ctx).join("\n")}`);
const reg = (rows) => [{ path: "doc/knowledge/assertions/uci.tsv", text: HEADER + rows.join("\n") + "\n" }];

test("the consistent in-memory repository passes", () => {
  assert.deepEqual(messages(repo()), []);
});

test("the real repository passes knowledge:check", async () => {
  const ctx = await loadContext();
  assert.ok(ctx.servedUris.size > 40, "served URI registry loaded");
  assert.deepEqual(messages(ctx), []);
});

test("check: duplicate ID across registry files", () => {
  const dup = { path: "doc/knowledge/assertions/uci2.tsv", text: HEADER + "UCI-001\treference\tany\tref:PRG:p.1\t2026-12-03\t\n" };
  expectError(repo({ registry: [...repo().registry, dup] }), /duplicate ID UCI-001/);
});

test("check: unregistered ID in Markdown", () => {
  expectError(repo({ mdFiles: { ...repo().mdFiles, "data/b.md": "x <!-- A:UCI-099 -->\n" } }), /unregistered assertion ID A:UCI-099/);
});

test("check: retired ID in Markdown", () => {
  expectError(repo({ registry: reg(["UCI-001\tretired\t\t\t\t"]) }), /retired assertion ID A:UCI-001/);
});

test("check: registry row without occurrence", () => {
  expectError(repo({ registry: reg(["UCI-001\treference\tany\tref:PRG:p.1\t2026-12-03\t", "UCI-002\treference\tany\tref:PRG:p.2\t2026-12-03\t"]) }), /UCI-002: registered but no marker/);
});

test("check: invalid method, targets, date and evidence", () => {
  expectError(repo({ registry: reg(["UCI-001\tguess\tany\t\t2026-12-03\t"]) }), /invalid method "guess"/);
  expectError(repo({ registry: reg(["UCI-001\treference\tmoon\tref:PRG:p.1\t2026-12-03\t"]) }), /invalid targets/);
  expectError(repo({ registry: reg(["UCI-001\treference\tany\tref:PRG:p.1\t03.12.2026\t"]) }), /checked must be YYYY-MM-DD/);
  expectError(repo({ registry: reg(["UCI-001\treference\tany\tref:NOPE:p.1\t2026-12-03\t"]) }), /publication "NOPE"/);
  expectError(repo({ registry: reg(["UCI-001\tsource\tany\tsrc:1541U:file.cc\t2026-12-03\t"]) }), /src: code must be/);
  expectError(repo({ registry: reg(["UCI-001\tsource\tany\tsrc:XXXX:file.cc:1-2\t2026-12-03\t"]) }), /source "XXXX"/);
  expectError(repo({ registry: reg(["UCI-001\trom\tc64\trom:KERNAL-03:FFD2\t2026-12-03\t"]) }), /rom: code must be/);
});

test("check: ledger and hil evidence must exist", () => {
  expectError(repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2020-01-01T00:00Z\t2026-12-03 u64 3.15a\t"]) }), /no row with ts/);
  expectError(repo({ registry: reg(["UCI-001\tphysical\tu64\thil:knowledge/uci-identify\t2026-12-03 u64 3.15a\t"]) }), /no HIL case "uci-identify"/);
  assert.deepEqual(messages(repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z ; hil:knowledge/x\t2026-12-03 u64 3.15a/1.50\t"]), hilCases: new Set(["x"]), ledgerRows: [{ ts: "2026-12-03T14:05Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" } }] })), []);
});

test("check: physical row without firmware", () => {
  expectError(repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z\t2026-12-03\t"]) }), /physical rows need checked/);
});

test("check: unverified row whose Markdown does not say not verified", () => {
  expectError(repo({ registry: reg(["UCI-001\tunverified\tany\t\t\t"]) }), /unverified, but no occurrence says "not verified"/);
  const ok = repo({ registry: reg(["UCI-001\tunverified\tany\t\t\t"]), mdFiles: { ...repo().mdFiles, "data/a.md": "Fact one, Not verified. <!-- A:UCI-001 -->\nc64://ultimate/uci\n" } });
  assert.deepEqual(messages(ok), []);
});

test("check: method test needs a test, tests may not reference unknown or retired IDs", () => {
  const testRow = reg(["UCI-001\ttest\tany\t\t2026-12-03\t"]);
  expectError(repo({ registry: testRow }), /method test, but no test references/);
  assert.deepEqual(messages(repo({ registry: testRow, testFiles: { "test/x.test.mjs": 'test("[A:UCI-001] ok", () => {})' } })), []);
  assert.deepEqual(messages(repo({ registry: testRow, testFiles: { "test/x.test.mjs": 'knowledgeTest(["UCI-001"], "ok", () => {})' } })), []);
  expectError(repo({ testFiles: { "test/x.test.mjs": 'test("[A:UCI-050] x", () => {})' } }), /test references unregistered assertion ID A:UCI-050/);
  expectError(repo({ registry: reg(["UCI-001\tretired\t\t\t\t", "UCI-002\treference\tany\tref:PRG:p.1\t2026-12-03\t"]), mdFiles: { ...repo().mdFiles, "data/a.md": "x <!-- A:UCI-002 -->\n" }, testFiles: { "test/x.test.mjs": "// A:UCI-001" } }), /test references retired assertion ID A:UCI-001/);
});

test("check: unresolved c64:// URI in served Markdown, templates allowed, unserved files skipped", () => {
  const files = (t) => ({ ...repo().mdFiles, "data/a.md": `Fact. <!-- A:UCI-001 -->\n${t}\n` });
  expectError(repo({ mdFiles: files("Read c64://ultimate/nope.") }), /unresolved resource URI c64:\/\/ultimate\/nope$/);
  assert.deepEqual(messages(repo({ mdFiles: files("Read c64://ultimate/uci, then (c64://skills/<name>) and c64://skills/demo.") })), []);
  assert.deepEqual(messages(repo({ mdFiles: { ...repo().mdFiles, "data/b.md": "c64://nope/x\n" } })), []);
});

test("check: broken relative link; external links and anchors are ignored", () => {
  const files = (t) => ({ ...repo().mdFiles, "data/b.md": t });
  expectError(repo({ mdFiles: files("[x](missing.md)") }), /data\/b.md:1: broken relative link missing.md/);
  assert.deepEqual(messages(repo({ mdFiles: files("[x](https://e.org/a.md) [y](#top) [z](a.md#h) `[c](nope.md)`") })), []);
});

test("check: inventory must list exactly the tracked Markdown files", () => {
  expectError(repo({ inventory: { path: "doc/knowledge/inventory.tsv", text: INV_HEADER + "data/a.md\tknowledge\tresource\tpending\t\n" } }), /inventory is missing tracked file data\/b.md/);
  expectError(repo({ inventory: { path: "doc/knowledge/inventory.tsv", text: repo().inventory.text + "data/gone.md\tknowledge\tno\tpending\t\n" } }), /inventory lists data\/gone.md/);
});

test("check: historical files are not scanned", () => {
  const ctx = repo({ mdFiles: { ...repo().mdFiles, "data/b.md": "old <!-- A:UCI-099 --> [x](gone.md)\n" }, inventory: { path: "x", text: INV_HEADER + "data/a.md\tknowledge\tresource\tpending\t\ndata/b.md\tplan\tno\thistorical\t\n" } });
  assert.deepEqual(messages(ctx), []);
});

test("check: malformed markers", () => {
  for (const [text, re] of [["x <!-- A:uci-1 -->", /malformed assertion marker token "A:uci-1"/], ["x <!-- A:ZZZ-001 -->", /unknown assertion domain "ZZZ"/], ["x <!-- A:UCI-001 A:UCI-2 -->", /malformed .*A:UCI-2/], ["x <!-- A:UCI-001", /unterminated/]]) {
    expectError(repo({ mdFiles: { ...repo().mdFiles, "data/b.md": text } }), re);
  }
});

test("scanners: markers outside code, other comments ignored, suffix IDs", () => {
  const s = scanMarkdown("a <!-- A:UCI-011 A:UCI-012b -->\n`<!-- A:UCI-013 -->`\n```\n<!-- A:UCI-014 -->\n```\n<!-- note -->\n");
  assert.deepEqual(s.markers.map((m) => m.id), ["UCI-011", "UCI-012b"]);
  assert.deepEqual(s.errors, []);
  assert.deepEqual(scanTestSource('knowledgeTest("KRN-012", "t", f); // A:KRN-013').map((x) => x.id).sort(), ["KRN-012"]);
  assert.deepEqual(scanTestSource('viceKnowledgeTest(["MON-006", "MON-007"], "t", {}, f);').map((x) => x.id).sort(), ["MON-006", "MON-007"]);
  assert.deepEqual(findUris("(c64://a/b). `c64://x/<name>` c64://").map((u) => u.uri), ["c64://a/b", "c64://x/<name>"]);
  assert.deepEqual(findRelativeLinks("[a](x.md#h) [b](http://e) [c](#d)").map((l) => l.target), ["x.md"]);
  assert.equal(parseTsv(HEADER + "A-1\tm\n").rows.length, 1);
});

test("status: stale physical rows and device version mismatch", () => {
  // The base ledger row does not list UCI-001: the date and firmware come from `checked`.
  const ctx = repo({ registry: reg(["UCI-001\tphysical\tu64\tissue:1\t2026-01-01 u64 3.15a/1.50\t"]) });
  const { model } = runCheck(ctx);
  assert.equal(computeStatus(ctx, model, { today: "2026-12-03", staleDays: 180 }).stale.length, 1);
  assert.equal(computeStatus(ctx, model, { today: "2026-02-01", staleDays: 180 }).stale.length, 0);
  const s = computeStatus(ctx, model, { today: "2026-02-01", staleDays: 180, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.16", core_version: "1.50" } });
  assert.ok(s.stale[0].reasons[0].includes("firmware evidence 3.15a vs device 3.16"));
  assert.deepEqual(s.unprotected, [{ id: "UCI-001", method: "physical" }]);
  // A device of another model does not make the row stale.
  const other = computeStatus(ctx, model, { today: "2026-02-01", staleDays: 180, deviceInfo: { product: "C64 Ultimate", firmware_version: "1.2.1" } });
  assert.equal(other.stale.length, 0);
});

test("status: the build commit decides when the version string is the same", () => {
  // The bench U64 reports 3.15a from master commit ea0ec5432; a stock 3.15a device has another commit.
  const u64row = { ts: "2026-12-03T14:05Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", git_commit_hash: "ea0ec5432", core: "1.50" };
  const ctx = repo({ registry: reg(["UCI-001\tphysical\tu64@ea0ec543\tledger:2026-12-03T14:05Z\t2026-12-03 u64 ea0ec543/1.50\t"]), ledgerRows: [u64row] });
  assert.deepEqual(messages(ctx), []);
  const { model } = runCheck(ctx);
  const opts = { today: "2026-12-04", staleDays: 180 };
  const same = computeStatus(ctx, model, { ...opts, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "ea0ec5432", core_version: "1.50" } });
  assert.equal(same.stale.filter((x) => x.reasons.some((r) => r.startsWith("build"))).length, 0);
  const stock = computeStatus(ctx, model, { ...opts, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "dddd29b2", core_version: "1.50" } });
  assert.ok(stock.stale[0].reasons.includes("build evidence ea0ec5432 vs device dddd29b2"), JSON.stringify(stock.stale));
  // "3.15a-reported" compares as the version 3.15a.
  const rep = repo({ registry: reg(["UCI-001\tphysical\tu64\tlegacy:2026-11-20\t2026-11-20 u64 3.15a-reported/1.50\t"]) });
  const r = computeStatus(rep, runCheck(rep).model, { ...opts, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.15a", core_version: "1.50" } });
  assert.ok(!r.stale[0].reasons.some((x) => x.startsWith("firmware")), JSON.stringify(r.stale));
});

test("status: a measurement without retained evidence is reported", () => {
  const ctx = repo({ registry: reg(["UCI-001\tphysical\tu64\tlegacy:2026-11-20\t2026-11-20 u64 3.15a/1.50\t"]) });
  assert.deepEqual(messages(ctx), []);
  const s = computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-03", staleDays: 180 });
  assert.ok(s.stale[0].reasons[0].includes("legacy evidence without a cited ledger row of verdict pass"), JSON.stringify(s.stale));
});

test("check: git, calc and legacy evidence codes and firmware-qualified targets", () => {
  const ok = repo({ registry: reg(["UCI-001\tsource\tu64@3.15a,c64u@1.2.1\tgit:1541U:8596576fc..v3.15a ; calc:UCI-001\t2026-12-03\t"]) });
  assert.deepEqual(messages(ok), []);
  for (const bad of ["git:1541U:zz", "git:NOPE:8596576fc", "calc:uci-1", "legacy:2026-13-01"]) {
    const ctx = repo({ registry: reg([`UCI-001\tsource\tu64\t${bad}\t2026-12-03\t`]) });
    expectError(ctx, new RegExp(bad.replace(/[.$]/g, "\\$&")));
  }
});

test("check: inventory dispositions come from the documented set", () => {
  const ctx = repo({ inventory: { path: "doc/knowledge/inventory.tsv", text: INV_HEADER + "data/a.md\tknowledge\tresource\treviewed\t\ndata/b.md\tknowledge\tno\tpending\t\n" } });
  expectError(ctx, /invalid disposition "reviewed"/);
});

// ---------- evidence codes tied to the ID (review cycle 1, finding 5) ----------
const LEDGER_U64 = { ts: "2026-12-03T17:00:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", git_commit_hash: "ea0ec5432", core: "1.50", fpga: "126" };
const LEDGER_C64U = { ts: "2026-12-03T17:10:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "C64 Ultimate", firmware: "1.2.1", git_commit_hash: "3811a3e2", core: "1.50", fpga: "126" };
const LEDGER_VICE = { ts: "2026-12-03T17:20:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "VICE x64sc", firmware: "3.10.0.0" };
const withLedger = (rows, registryRows, over = {}) => repo({ registry: reg(registryRows), ledgerRows: rows, ledgerTs: new Set(rows.map((r) => r.ts)), ...over });

test("check: a ledger: code must cite a row that lists the ID, with verdict pass when the row has verdicts", () => {
  const other = { ...LEDGER_U64, assertions: ["UCI-002"] };
  expectError(withLedger([other], [`UCI-001\tphysical\tu64\tledger:${other.ts}\t2026-12-03 u64 3.15a-reported\t`]), /that ledger row does not list UCI-001 in its assertions/);
  assert.deepEqual(messages(withLedger([LEDGER_U64], [`UCI-001\tphysical\tu64\tledger:${LEDGER_U64.ts}\t2026-12-03 u64 3.15a-reported\t`])), []);
  for (const v of ["fail", "not-checked", "not-applicable"]) {
    const row = { ...LEDGER_U64, verdicts: { "UCI-001": v } };
    expectError(withLedger([row], [`UCI-001\tphysical\tu64\tledger:${row.ts}\t2026-12-03 u64 3.15a-reported\t`]), new RegExp(`verdict of that ledger row for UCI-001 is "${v}"`));
  }
  const pass = { ...LEDGER_U64, verdicts: { "UCI-001": "pass" } };
  assert.deepEqual(messages(withLedger([pass], [`UCI-001\tphysical\tu64\tledger:${pass.ts}\t2026-12-03 u64 3.15a-reported\t`])), []);
});

test("check: a hil: code must name a case whose assertions list the ID", () => {
  const ctx = (ids) => repo({ registry: reg(["UCI-001\tphysical\tu64\thil:knowledge/x ; legacy:2026-12-03\t2026-12-03 u64 3.15a-reported\t"]), hilCases: new Set(["x"]), hilCaseAssertions: new Map([["x", ids]]) });
  expectError(ctx(["UCI-002"]), /case x does not list UCI-001 in its assertions/);
  assert.deepEqual(messages(ctx(["UCI-001"])), []);
  assert.deepEqual(caseAssertionIds('export default {\n  assertions: ["A:UCI-001", "A:UCI-054b"],\n  targets: ["u64"],'), ["UCI-001", "UCI-054b"]);
});

// ---------- firmware labels that are build commits (finding 7) ----------
test("check: a physical row may carry a build-commit label only with a cited ledger row of that build", () => {
  const legacy = "UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-11-30\t2026-11-30 u64 ea0ec543\t";
  expectError(withLedger([], [legacy]), /targets names build u64@ea0ec543, but no cited ledger row of u64 recorded git_commit_hash ea0ec543/);
  expectError(withLedger([], [legacy]), /checked names build u64@ea0ec543/);
  // A cited row of the build supports the label; a row of another device or one without a commit does not.
  assert.deepEqual(messages(withLedger([LEDGER_U64], [`UCI-001\tphysical\tu64@ea0ec543\tledger:${LEDGER_U64.ts}\t2026-12-03 u64 ea0ec543/1.50\t`])), []);
  const noCommit = { ...LEDGER_U64, git_commit_hash: undefined };
  expectError(withLedger([noCommit], [`UCI-001\tphysical\tu64@ea0ec543\tledger:${noCommit.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /no cited ledger row of u64 recorded/);
  expectError(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tu64@ea0ec543\tledger:${LEDGER_C64U.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /no cited ledger row of u64 recorded/);
  // A commit label must be registered in sources.md, "Firmware builds"; a version label is not checked against it.
  expectError(withLedger([LEDGER_U64], [`UCI-001\tsource\tu64@ea0ec54\tsrc:1541U:a.cc:1\t2026-12-03\t`]), /firmware label u64@ea0ec54 in targets is not in doc\/knowledge\/sources.md/);
  assert.deepEqual(messages(withLedger([], ["UCI-001\tphysical\tu64@3.15a-reported\tlegacy:2026-11-30\t2026-11-30 u64 3.15a-reported\t"])), []);
});

test("check: legacy:DATE@ts names a ledger row that identifies device and build, but is no verdict", () => {
  const other = { ...LEDGER_U64, assertions: ["UCI-002"] };
  // The row recorded the build, so the label is supported although the row does not list the ID.
  assert.deepEqual(messages(withLedger([other], [`UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03@${other.ts}\t2026-12-03 u64 ea0ec543/1.50\t`])), []);
  // A timestamp without a ledger row is refused, and a row of another device does not support the label.
  expectError(withLedger([], ["UCI-001\tphysical\tu64\tlegacy:2026-12-03@2026-12-03T00:00:00Z\t2026-12-03 u64 3.15a-reported\t"]), /no ledger row with timestamp 2026-12-03T00:00:00Z/);
  expectError(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03@${LEDGER_C64U.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /no cited ledger row of u64 recorded/);
  // Plain legacy still names no build.
  expectError(withLedger([other], ["UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03\t2026-12-03 u64 ea0ec543/1.50\t"]), /no cited ledger row of u64 recorded/);
});

// ---------- test protection that CI actually runs (finding 6) ----------
test("check: a test row needs a reference that CI runs; HIL cases and VICE experiments outside the CI step do not count", () => {
  const row = reg(["UCI-001\ttest\tany\t\t2026-12-03\t"]);
  const vice = { "test/knowledge/xVice.test.mjs": 'viceKnowledgeTest(["UCI-001"], "t", {}, f);' };
  expectError(repo({ registry: row, testFiles: { "scripts/hil/knowledge/cases/x.mjs": 'assertions: ["A:UCI-001"]' } }), /every reference is outside CI \(scripts\/hil\/knowledge\/cases\/x.mjs: HIL case, run by hand\)/);
  expectError(repo({ registry: row, testFiles: vice, ciViceTests: new Set() }), /VICE experiment that the CI VICE step does not run/);
  assert.deepEqual(messages(repo({ registry: row, testFiles: vice, ciViceTests: new Set(["test/knowledge/xVice.test.mjs"]) })), []);
  // A file that gates with gateVice() counts as a VICE experiment as a whole.
  const gated = { "test/knowledge/yVice.test.mjs": 'test("[A:UCI-001] t", (t) => { const v = gateVice(t); });' };
  expectError(repo({ registry: row, testFiles: gated, ciViceTests: new Set() }), /VICE experiment that the CI VICE step does not run/);
  // status: only CI references protect.
  const ctx = repo({ testFiles: { "scripts/hil/knowledge/cases/x.mjs": 'assertions: ["A:UCI-001"]' } });
  assert.deepEqual(computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-03" }).unprotected, [{ id: "UCI-001", method: "reference" }]);
});

test("the CI VICE step list is read from the workflow and holds every VICE experiment file", () => {
  const yaml = fs.readFileSync(path.join(REPO, ".github/workflows/build-and-test.yaml"), "utf8");
  const list = ciViceTestsFromWorkflow(yaml);
  for (const f of fs.readdirSync(path.join(REPO, "test/knowledge")).filter((f) => /\.test\.mjs$/.test(f))) {
    const text = fs.readFileSync(path.join(REPO, "test/knowledge", f), "utf8");
    if (/\bviceKnowledgeTest\(|\bgateVice\(/.test(text)) assert.ok(list.has(`test/knowledge/${f}`), `test/knowledge/${f} runs VICE experiments but is not in the KNOWLEDGE_VICE=1 step of build-and-test.yaml`);
  }
  assert.deepEqual([...ciViceTestsFromWorkflow('      - name: a\n        env:\n          KNOWLEDGE_VICE: "0"\n        run: node x test/a.test.mjs\n      - name: b\n        env:\n          KNOWLEDGE_VICE: "1"\n        run: node x test/b.test.mjs test/c.test.mjs\n')], ["test/b.test.mjs", "test/c.test.mjs"]);
});

// ---------- status --device per target (finding 3) ----------
test("status --device: compares only ledger rows of the device's product family, for every target of the row", () => {
  const opts = { today: "2026-12-04", staleDays: 180 };
  const u64dev = { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "ea0ec5432", core_version: "1.50", fpga_version: "126" };
  const c64udev = { product: "C64 Ultimate", firmware_version: "1.2.1", git_commit_hash: "3811a3e2", core_version: "1.50", fpga_version: "126" };
  const reasons = (ctx, dev) => computeStatus(ctx, runCheck(ctx).model, { ...opts, deviceInfo: dev }).stale.flatMap((x) => x.reasons);
  // The newest row is the U64 run; a C64U device is compared with the older C64U row, not with it (the review's CPU-001 case).
  const mixed = withLedger([LEDGER_C64U, { ...LEDGER_U64, ts: "2026-12-03T17:30:00Z" }, LEDGER_VICE], ["UCI-001\tphysical\tc64u@1.2.1,u64@ea0ec543,vice\tledger:2026-12-03T17:10:00Z ; ledger:2026-12-03T17:30:00Z ; ledger:2026-12-03T17:20:00Z\t2026-12-03 c64u 1.2.1/1.50\t"]);
  assert.deepEqual(messages(mixed), []);
  assert.deepEqual(reasons(mixed, c64udev), []);
  assert.deepEqual(reasons(mixed, u64dev), []);
  // A target that is not the one in `checked` is still compared: a U64 with another build is reported.
  assert.ok(reasons(mixed, { ...u64dev, git_commit_hash: "abcdef12" }).includes("build evidence ea0ec5432 vs device abcdef12"), JSON.stringify(reasons(mixed, { ...u64dev, git_commit_hash: "abcdef12" })));
  assert.ok(reasons(mixed, { ...c64udev, firmware_version: "1.3.0" }).includes("firmware evidence 1.2.1 vs device 1.3.0"));
  // VICE rows are never compared with a device; the newest row being VICE does not make a C64U row stale.
  const viceNewest = withLedger([LEDGER_C64U, { ...LEDGER_VICE, ts: "2026-12-03T18:00:00Z" }], ["UCI-001\tphysical\tc64u,vice\tledger:2026-12-03T17:10:00Z ; ledger:2026-12-03T18:00:00Z\t2026-12-03 c64u 1.2.1/1.50\t"]);
  assert.deepEqual(reasons(viceNewest, c64udev), []);
  // A target named in the row without any evidence of it is reported under --device.
  const claimOnly = withLedger([LEDGER_C64U], ["UCI-001\tphysical\tc64u,u64\tledger:2026-12-03T17:10:00Z\t2026-12-03 c64u 1.2.1/1.50\t"]);
  assert.ok(reasons(claimOnly, u64dev).some((r) => /targets name u64, but no evidence of u64/.test(r)), JSON.stringify(reasons(claimOnly, u64dev)));
});

// ---------- RAG index freshness (finding 1) ----------
test("check: the RAG index must match a fresh chunking of the current Markdown", () => {
  const chunk = (text) => text.split(/\n(?=## )/).map((t, i) => ({ text: t, origin: `data/a.md#${i}` }));
  const strip = (text) => text.replace(/\s*<!--\s*A:[^>]*-->/g, "");
  const files = { "data/a.md": "# A\nfact one <!-- A:UCI-001 -->\n## B\nfact two\n" };
  const index = (texts) => texts.map((t) => ({ index: "basic", sourcePath: "data/a.md", text: t }));
  const fresh = chunk(strip(files["data/a.md"])).map((c) => `<!-- Source: ${c.origin} -->\n${c.text}`);
  const rag = (records, read = (p) => files[p] ?? null) => ({ records, read, chunk, strip });
  assert.deepEqual(checkRagIndex(rag(index(fresh))), []);
  const stale = checkRagIndex(rag(index([fresh[0], "<!-- Source: data/a.md#1 -->\n## B\nfact two, old\n"])));
  assert.match(stale[0]?.message ?? "", /RAG index is out of date for data\/a.md: 1 of 2 indexed chunk\(s\) differ/);
  assert.match(checkRagIndex(rag(index(fresh), () => null))[0]?.message ?? "", /no longer exists/);
  // A file indexed whole, with or without the source comment, matches only without its markers.
  assert.deepEqual(checkRagIndex(rag(index([`<!-- Source: data/a.md -->\n${strip(files["data/a.md"])}`]))), []);
  assert.deepEqual(checkRagIndex(rag(index([strip(files["data/a.md"])]))), []);
  assert.match(checkRagIndex(rag(index([files["data/a.md"]])))[0]?.message ?? "", /out of date/);
});

// ---------- HIL per-assertion verdicts (finding 4) ----------
test("HIL verdicts: pass, fail, not-checked and not-applicable per ID; IDs from the key and the ids argument", () => {
  assert.deepEqual(idsOf("verify FAULT set (REU-044)", ["A:REU-045", "REU-092"]).sort(), ["REU-044", "REU-045", "REU-092"]);
  const { verdicts, unknown } = computeVerdicts(["A:X-001", "A:X-002", "A:X-003", "A:X-004"], {
    checks: [{ ids: ["X-001"], ok: true }, { ids: ["X-002"], ok: true }, { ids: ["X-002"], ok: false }, { ids: [], ok: false }, { ids: ["Y-009"], ok: true }],
    notApplicable: [{ ids: ["X-004"] }],
  });
  assert.deepEqual(verdicts, { "X-001": "pass", "X-002": "fail", "X-003": "not-checked", "X-004": "not-applicable" });
  assert.deepEqual(unknown, ["Y-009"]);
  // A case that lists an ID it never names outside `assertions` (comments do not count) is refused.
  const src = 'export default {\n  assertions: ["A:X-001", "A:X-002"],\n  // X-002 recorded only\n  run(ctx) { ctx.check("a", true, "", "X-001"); },\n};';
  assert.deepEqual(idsWithoutCheck(src, ["A:X-001", "A:X-002"]), ["X-002"]);
});

test("HIL cases: every listed assertion ID is backed by a named check or a notApplicable record", () => {
  const dir = path.join(REPO, "scripts/hil/knowledge/cases");
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    assert.deepEqual(idsWithoutCheck(src, caseAssertionIds(src)), [], `${f} lists IDs without a check`);
  }
});

test("knowledgeVice: under KNOWLEDGE_VICE=1 an x64sc older than the registered 3.10 is a failure", () => {
  assert.match(viceVersionProblem({ version: "3.7.1", binary: "x64sc" }, "require"), /VICE 3\.7\.1; the registry names VICE 3\.10/);
  assert.equal(viceVersionProblem({ version: "3.10", binary: "x64sc" }, "require"), "");
  assert.equal(viceVersionProblem({ version: "3.7.1", binary: "x64sc" }, "auto"), "");
  assert.match(viceVersionProblem({ version: null, binary: "x64sc" }, "require"), /unknown version/);
});

// ---------- method and target rules (review cycle 1, findings 8, 9 and 14) ----------
test("check: calc needs a formula, test may not rest on legacy evidence alone, each physical target needs evidence", () => {
  expectError(repo({ registry: reg(["UCI-001\tcalc\tany\tcalc:UCI-001\t2026-12-03\t"]) }), /method calc needs the formula in the note/);
  expectError(repo({ registry: reg(["UCI-001\ttest\tu64\tlegacy:2026-11-30\t2026-12-03\t"]), testFiles: { "test/knowledge/x.test.mjs": 'test("[A:UCI-001] t", f);' } }), /method test with only legacy: evidence/);
  // A u64 measurement does not cover u64e2 or c64u.
  const legacyU64 = "UCI-001\tphysical\tu64,u64e2\tlegacy:2026-11-30\t2026-11-30 u64 3.15a-reported\t";
  expectError(withLedger([], [legacyU64]), /target u64e2 has no evidence/);
  assert.equal(messages(withLedger([], [legacyU64])).filter((m) => /target u64 has/.test(m)).length, 0);
  // Covered by a cited ledger row of the target (VICE included), or by a code that is not a measurement.
  assert.deepEqual(messages(withLedger([LEDGER_C64U, LEDGER_VICE], [`UCI-001\tphysical\tu64,c64u,vice\tledger:${LEDGER_C64U.ts} ; ledger:${LEDGER_VICE.ts}\t2026-11-30 u64 3.15a-reported\t`])), []);
  assert.deepEqual(messages(withLedger([], ["UCI-001\tphysical\tu64,u64e2\tlegacy:2026-11-30 ; src:1541U:a.cc:1\t2026-11-30 u64 3.15a-reported\t"])), []);
});

test("the committed RAG index serves no assertion markers", () => {
  for (const name of ["asm", "basic", "hardware", "mixed", "other"]) {
    const data = JSON.parse(fs.readFileSync(new URL(`../data/embeddings_${name}.json`, import.meta.url), "utf8"));
    const marked = (data.records ?? data.entries ?? data).filter((r) => /<!--\s*A:[A-Z]+-\d+[a-z]?\s*-->/.test(r.text ?? "")).map((r) => r.sourcePath);
    assert.deepEqual(marked, [], `embeddings_${name}.json holds marked chunks of ${[...new Set(marked)].join(", ")}`);
  }
});

// ---------- review cycle 2 (infrastructure) ----------
test("check: a ledger: code that cites a row without per-ID verdicts is refused; legacy:DATE@ts is the form for it", () => {
  // Review cycle 2, finding 1: a verdict-free row whose result is fail passed as full evidence.
  const old = { ...LEDGER_U64, verdicts: undefined, result: "fail" };
  expectError(withLedger([old], [`UCI-001\tphysical\tu64\tledger:${old.ts}\t2026-12-03 u64 3.15a-reported\t`]), /has no per-ID verdicts; cite it as legacy:2026-12-03@2026-12-03T17:00:00Z/);
  assert.deepEqual(messages(withLedger([old], [`UCI-001\tphysical\tu64\tlegacy:2026-12-03@${old.ts}\t2026-12-03 u64 3.15a-reported\t`])), []);
  // A row whose configuration differed after the run is no verdict either (finding 9).
  const differs = { ...LEDGER_U64, verdicts: { "UCI-001": "pass" }, configDiffers: ["C64 and Cartridge Settings/Turbo: 1 -> 2"] };
  expectError(withLedger([differs], [`UCI-001\tphysical\tu64\tledger:${differs.ts}\t2026-12-03 u64 3.15a-reported\t`]), /configuration differed after that run/);
});

test("status: every row with legacy: evidence is listed, whatever its method, until a cited pass row covers each target", () => {
  const ids = (ctx) => computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-04", staleDays: 180 }).stale.map((x) => x.id);
  const old = { ...LEDGER_U64, assertions: ["UCI-002"], verdicts: undefined };
  // legacy:DATE@ts on a physical row (finding 2: none of the 11 such rows was listed).
  assert.deepEqual(ids(withLedger([old], [`UCI-001\tphysical\tu64\tlegacy:2026-12-03@${old.ts}\t2026-12-03 u64 3.15a-reported\t`])), ["UCI-001"]);
  // emulator, test, source and reference rows with a legacy: code.
  for (const [m, ev] of [["emulator", "legacy:2026-11-30"], ["source", "src:1541U:a.cc:1 ; legacy:2026-11-30"], ["reference", "ref:PRG:p.1 ; legacy:2026-11-30"]])
    assert.deepEqual(ids(withLedger([], [`UCI-001\t${m}\tu64\t${ev}\t2026-12-03\t`])), ["UCI-001"], m);
  // A cited pass row of each target ends the listing; a pass row of another target does not.
  const pass = { ...LEDGER_U64, verdicts: { "UCI-001": "pass" } };
  assert.deepEqual(ids(withLedger([pass], [`UCI-001\temulator\tu64\tlegacy:2026-11-30 ; ledger:${pass.ts}\t2026-12-03\t`])), []);
  const c64u = { ...LEDGER_C64U, verdicts: { "UCI-001": "pass" } };
  assert.deepEqual(ids(withLedger([c64u], [`UCI-001\temulator\tu64,c64u\tlegacy:2026-11-30 ; ledger:${c64u.ts}\t2026-12-03\t`])), ["UCI-001"]);
  // A ledger row that lists the ID but is not cited, or has no pass verdict, is not retained evidence.
  const uncited = { ...LEDGER_U64, verdicts: { "UCI-001": "fail" } };
  assert.deepEqual(ids(withLedger([uncited], ["UCI-001\tphysical\tu64\tlegacy:2026-11-30\t2026-11-30 u64 3.15a-reported\t"])), ["UCI-001"]);
});

test("check: the inventory served column agrees with the RAG sources and the npm package files", () => {
  const inv = (rows) => ({ path: "doc/knowledge/inventory.tsv", text: INV_HEADER + rows.join("\n") + "\n" });
  const files = { "data/a.md": "Fact one. <!-- A:UCI-001 -->\nSee c64://ultimate/uci and [b](b.md).\n", "data/b.md": "b\n", "doc/h.md": "old\n" };
  const base = { mdFiles: files, ragSources: new Set(["data/a.md"]), packageFiles: ["data/**"] };
  const ok = ["data/a.md\tknowledge\tresource\tpending\t", "data/b.md\tknowledge\tpackaged\tpending\t", "doc/h.md\tother\tno\thistorical\t"];
  assert.deepEqual(messages(repo({ ...base, inventory: inv(ok) })), []);
  // A RAG source marked "no" or historical (sweep 4 M1: doc/sidwave-1.3-handover.md).
  expectError(repo({ ...base, ragSources: new Set(["data/a.md", "doc/h.md"]), inventory: inv(ok) }), /doc\/h.md is indexed for RAG.*historical/);
  expectError(repo({ ...base, ragSources: new Set(["data/a.md", "doc/h.md"]), inventory: inv([ok[0], ok[1], "doc/h.md\tother\tno\taudited\t"]) }), /doc\/h.md is indexed for RAG, but its inventory row says served "no"/);
  // "no" for a packaged file, and "rag" for a file that is not indexed.
  expectError(repo({ ...base, inventory: inv([ok[0], "data/b.md\tknowledge\tno\tpending\t", ok[2]]) }), /data\/b.md is in the npm package \(package.json files\), but its inventory row says served "no"/);
  expectError(repo({ ...base, inventory: inv([ok[0], ok[1], "doc/h.md\tother\trag\taudited\t"]) }), /doc\/h.md: served "rag", but the RAG index has no chunk of it/);
  expectError(repo({ ...base, inventory: inv([ok[0], ok[1], "doc/h.md\tother\tmaybe\taudited\t"]) }), /invalid served value "maybe"/);
});

test("check: package.json files patterns are matched as npm does for Markdown files", () => {
  const pats = ["data/**", "doc/c64u/**", "doc/hardening-behavior.md", ".github/skills/**", "!.github/skills/pr-converge/**", "README.md"];
  assert.equal(packageMatches(pats, "data/ultimate/uci.md"), true);
  assert.equal(packageMatches(pats, "doc/hardening-behavior.md"), true);
  assert.equal(packageMatches(pats, "doc/sidwave-1.3-handover.md"), false);
  assert.equal(packageMatches(pats, ".github/skills/pr-converge/SKILL.md"), false);
  assert.equal(packageMatches(pats, ".github/skills/hello-world/SKILL.md"), true);
  assert.equal(packageMatches([...pats, "examples/starfall/**"], "examples/README.md"), true, "npm packs the README of a directory with packed files");
  assert.equal(packageMatches(pats, "doc/knowledge/README.md"), false);
});

test("check: a src: or git: code covers a physical target only when its source builds that target", () => {
  const sources = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | abc |\n| `BRIDGE` | this repository | x |\n| `VICE` | vice | y |");
  const row = (targets, ev) => repo({ sourcesText: sources, registry: reg([`UCI-001\tphysical\t${targets}\tlegacy:2026-11-30 ; ${ev}\t2026-11-30 u64 3.15a-reported\t`]), ledgerRows: [], ledgerTs: new Set() });
  // Review cycle 2, finding 8a: TOOL-726 covered u64e2 with src:BRIDGE.
  expectError(row("u64,u64e2", "src:BRIDGE:src/x.ts:1"), /target u64e2 has no evidence/);
  expectError(row("u64,vice", "src:1541U:a.cc:1"), /target vice has no evidence/);
  expectError(row("u64,u64e2", "src:VICE:a.c:1"), /target u64e2 has no evidence/);
  assert.deepEqual(messages(row("u64,u64e2,u2", "src:1541U:a.cc:1")), []);
  assert.deepEqual(messages(row("u64,u64e2", "git:1541U:8596576fc")), []);
  assert.deepEqual(messages(row("u64,c64", "rom:KERNAL-03:$FFD2")), []);
});

test("check: calc: inputs must be registered and neither retired nor unverified", () => {
  const rows = (input) => reg([`UCI-001\tcalc\tany\tcalc:${input}\t2026-12-03\tUCI-001 = UCI-002 * 2`, "UCI-002\treference\tany\tref:PRG:p.2\t2026-12-03\t", "UCI-003\tretired\t\t\t\t", "UCI-004\tunverified\tany\t\t\t"]);
  const md = { ...repo().mdFiles, "data/b.md": "two <!-- A:UCI-002 -->\nfour, not verified <!-- A:UCI-004 -->\n" };
  assert.deepEqual(messages(repo({ registry: rows("UCI-002"), mdFiles: md })), []);
  expectError(repo({ registry: rows("UCI-999"), mdFiles: md }), /calc input UCI-999 is not registered/);
  expectError(repo({ registry: rows("UCI-003"), mdFiles: md }), /calc input UCI-003 is retired/);
  expectError(repo({ registry: rows("UCI-002,UCI-004"), mdFiles: md }), /calc input UCI-004 is unverified/);
});

test("check: emulator rows need evidence; a physical row needs more than a hil: case name", () => {
  expectError(repo({ registry: reg(["UCI-001\temulator\tvice\t\t2026-12-03\t"]) }), /method emulator needs evidence/);
  // Finding 8c: hil: alone with a version label passed check and status without any ledger row.
  const hilOnly = repo({ registry: reg(["UCI-001\tphysical\tc64u@1.2.1\thil:knowledge/x\t2026-12-03 c64u 1.2.1\t"]), hilCases: new Set(["x"]), hilCaseAssertions: new Map([["x", ["UCI-001"]]]) });
  expectError(hilOnly, /a hil: case is not a measurement; cite its ledger row/);
});

test("scanTestSource: only test titles and knowledgeTest IDs count, not comments or other strings", () => {
  const src = [
    'test("[A:UCI-001] title", () => {',
    '  // A:UCI-002 only mentioned in a comment',
    '  const note = "see A:UCI-003";',
    '});',
    'it(`[A:UCI-004] template title`, f);',
    'knowledgeTest(["UCI-005"], "t", f);',
    'test.skip("[A:UCI-006] skipped title", f);',
  ].join("\n");
  assert.deepEqual(scanTestSource(src).map((x) => x.id).sort(), ["UCI-001", "UCI-004", "UCI-005", "UCI-006"]);
  // A table row that feeds a knowledgeTest loop: the comment token counts only next to the quoted ID.
  assert.deepEqual(scanTestSource('const rows = [\n  [["UCI-007"], "limit", 1],  // A:UCI-007\n  [["UCI-009"], "x", 2],  // A:UCI-008\n];').map((x) => x.id), ["UCI-007"]);
});

test("check: every firmware label in targets is registered in sources.md, not only build commits", () => {
  expectError(repo({ registry: reg(["UCI-001\tsource\tu64@master\tsrc:1541U:a.cc:1\t2026-12-03\t"]) }), /firmware label u64@master in targets is not in doc\/knowledge\/sources.md/);
  assert.deepEqual(messages(repo({ registry: reg(["UCI-001\tsource\tc64u@1.2.1\tsrc:1541U:a.cc:1\t2026-12-03\t"]) })), []);
});

test("check: ledger timestamps are unique, and a shared ts cannot be cited", () => {
  const rows = [{ ts: "2026-12-03T22:15:57Z", assertions: [] }, { ts: "2026-12-03T22:15:57Z", assertions: [] }];
  expectError(repo({ ledgerRows: rows, ledgerTs: new Set(["2026-12-03T22:15:57Z"]) }), /evidence\/ledger.jsonl: 2 rows share ts "2026-12-03T22:15:57Z"/);
  // Rows from before the knowledge runner carry a date only and may share it, but no code may cite that ts.
  const old = [{ ts: "2026-11-26", assertions: ["UCI-001"] }, { ts: "2026-11-26", assertions: [] }];
  assert.deepEqual(messages(repo({ ledgerRows: old, ledgerTs: new Set(["2026-11-26"]) })), []);
  expectError(repo({ ledgerRows: old, ledgerTs: new Set(["2026-11-26"]), registry: reg(["UCI-001\tphysical\tu64\tlegacy:2026-11-26@2026-11-26\t2026-11-26 u64 3.15a-reported\t"]) }), /several ledger rows have ts 2026-11-26/);
});

test("HIL runner: the device must answer as the target's product before anything is written", async () => {
  const { targetProductProblem } = await import("../scripts/hil/knowledge/device.mjs");
  assert.equal(targetProductProblem({ product: "C64 Ultimate" }, "c64u"), "");
  assert.equal(targetProductProblem({ product: "Ultimate 64 Elite" }, "u64"), "");
  assert.match(targetProductProblem({ product: "Ultimate 64 Elite" }, "c64u"), /not c64u; nothing was written/);
  assert.match(targetProductProblem(undefined, "u64"), /no product/);
});

test("HIL runner: a timed-out case loses device access; rows of a run whose configuration differs are marked", async () => {
  const { makeContext } = await import("../scripts/hil/knowledge/device.mjs");
  const { markConfigDiff, codeProvenance } = await import("../scripts/hil/knowledge/run.mjs");
  const calls = [];
  const be = { info: {}, readmem: async () => { calls.push("read"); return Buffer.from([0]); }, configGet: async () => 1, configPut: async () => { calls.push("put"); }, writemem: async () => {}, reset: async () => {}, runPrg: async () => {} };
  const run = makeContext("u64", be, { workDir: "/nonexistent", artifactDir: "/nonexistent" });
  await run.ctx.readmem(0, 1);
  run.abort("case timeout 10 ms");
  await assert.rejects(run.ctx.readmem(0, 1), /device access after the case ended: case timeout 10 ms/);
  await assert.rejects(run.ctx.configSet("C", "I", 2), /device access after the case ended/);
  assert.deepEqual(calls, ["read"]);
  assert.equal(run.ctx.signal.aborted, true);
  const rows = [{ ts: "a", result: "pass", verdicts: { "X-001": "pass" } }, { ts: "b", result: "fail" }];
  assert.equal(markConfigDiff(rows, []), rows);
  assert.deepEqual(markConfigDiff(rows, ["C/I: 1 -> 2"]).map((r) => [r.result, r.configDiffers]), [["error", ["C/I: 1 -> 2"]], ["fail", ["C/I: 1 -> 2"]]]);
  // Blob ids name the code that ran; a file that differs from HEAD (or is not in HEAD) makes the run dirty.
  const fake = (blobs, head) => (args) => { if (args[0] === "hash-object") return blobs[args[2]]; const h = head[args[1].slice(5)]; if (!h) throw new Error("not in HEAD"); return h; };
  const f = path.join(REPO, "scripts/hil/knowledge/cases/x.mjs");
  assert.deepEqual(codeProvenance([f], fake({ "scripts/hil/knowledge/cases/x.mjs": "b1" }, { "scripts/hil/knowledge/cases/x.mjs": "b1" })), { code: { "scripts/hil/knowledge/cases/x.mjs": "b1" }, dirty: false });
  assert.equal(codeProvenance([f], fake({ "scripts/hil/knowledge/cases/x.mjs": "b2" }, { "scripts/hil/knowledge/cases/x.mjs": "b1" })).dirty, true);
  assert.equal(codeProvenance([f], fake({ "scripts/hil/knowledge/cases/x.mjs": "b2" }, {})).dirty, true);
});
