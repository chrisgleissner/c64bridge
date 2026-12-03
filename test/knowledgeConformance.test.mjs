import test from "#test/runner";
import assert from "#test/assert";
import { loadContext, parseTsv, runCheck, scanMarkdown, scanTestSource, findUris, findRelativeLinks, computeStatus } from "../scripts/knowledge.mjs";

const HEADER = "id\tmethod\ttargets\tevidence\tchecked\tnote\n";
const INV_HEADER = "path\tcategory\tserved\tdisposition\tnote\n";
const SOURCES = [
  "## Source code", "| Code | Source | Revision |", "|---|---|---|", "| `1541U` | fw | abc |",
  "## ROM images", "| Code | Image | SHA-256 |", "|---|---|---|", "| `KERNAL-03` | k | `" + "a".repeat(64) + "` |",
  "## Publications", "| Code | Pub | Id |", "|---|---|---|", "| `PRG` | prg | p |",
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
  assert.deepEqual(messages(repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z ; hil:knowledge/x\t2026-12-03 u64 3.15a/1.50\t"]), hilCases: new Set(["x"]) })), []);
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
  assert.deepEqual(scanTestSource('knowledgeTest("KRN-012", "t", f); // A:KRN-013').map((x) => x.id).sort(), ["KRN-012", "KRN-013"]);
  assert.deepEqual(scanTestSource('viceKnowledgeTest(["MON-006", "MON-007"], "t", {}, f);').map((x) => x.id).sort(), ["MON-006", "MON-007"]);
  assert.deepEqual(findUris("(c64://a/b). `c64://x/<name>` c64://").map((u) => u.uri), ["c64://a/b", "c64://x/<name>"]);
  assert.deepEqual(findRelativeLinks("[a](x.md#h) [b](http://e) [c](#d)").map((l) => l.target), ["x.md"]);
  assert.equal(parseTsv(HEADER + "A-1\tm\n").rows.length, 1);
});

test("status: stale physical rows and device version mismatch", () => {
  const ctx = repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z\t2026-01-01 u64 3.15a/1.50\t"]) });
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
  const ctx = repo({ registry: reg(["UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03\t2026-12-03 u64 ea0ec543/1.50\t"]) });
  const { model } = runCheck(ctx);
  const opts = { today: "2026-12-04", staleDays: 180 };
  const same = computeStatus(ctx, model, { ...opts, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "ea0ec5432", core_version: "1.50" } });
  assert.equal(same.stale.filter((x) => x.reasons.some((r) => r.startsWith("build"))).length, 0);
  const stock = computeStatus(ctx, model, { ...opts, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.15a", git_commit_hash: "dddd29b2", core_version: "1.50" } });
  assert.ok(stock.stale[0].reasons.includes("build evidence ea0ec543 vs device dddd29b2"), JSON.stringify(stock.stale));
  // "3.15a-reported" compares as the version 3.15a.
  const rep = repo({ registry: reg(["UCI-001\tphysical\tu64\tlegacy:2026-11-20\t2026-11-20 u64 3.15a-reported/1.50\t"]) });
  const r = computeStatus(rep, runCheck(rep).model, { ...opts, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.15a", core_version: "1.50" } });
  assert.ok(!r.stale[0].reasons.some((x) => x.startsWith("firmware")), JSON.stringify(r.stale));
});

test("status: a measurement without retained evidence is reported", () => {
  const ctx = repo({ registry: reg(["UCI-001\tphysical\tu64\tlegacy:2026-11-20\t2026-11-20 u64 3.15a/1.50\t"]) });
  assert.deepEqual(messages(ctx), []);
  const s = computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-03", staleDays: 180 });
  assert.ok(s.stale[0].reasons[0].includes("no retained evidence"));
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
