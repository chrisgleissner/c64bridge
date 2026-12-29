import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkGitCodes, codeProvenanceProblem, gitBlobs, gitMissingObjects, ledgerCodeFacts, localGitContains, markedStatements, squashUnsafeRows } from "../scripts/knowledge.mjs";
import { loadContext, parseTsv, runCheck, scanMarkdown, scanTestSource, findUris, findRelativeLinks, computeStatus, caseAssertionIds, checkRagIndex, checkSourceRanges, ciViceTestsFromWorkflow, ledgerAppendOnly, localSourceReader, packageMatches, pinnedSidSourceVersion, sourceRevisions, REPO } from "../scripts/knowledge.mjs";
import { tableRows } from "./helpers/knowledgeDocs.mjs";
import { computeVerdicts, idsOf, idsWithoutCheck, settleVerdicts } from "../scripts/hil/knowledge/verdicts.mjs";
import { requiredViceVersion, viceVersionProblem } from "./helpers/knowledgeVice.mjs";
import { execFileSync } from "node:child_process";

// Code provenance of a runner row (review cycle 4, finding 7; review cycle 5, M4): the case of the row, the runner and
// the verdict code.
const CODE = { "scripts/hil/knowledge/cases/x.mjs": "2".repeat(40), "scripts/hil/knowledge/run.mjs": "1".repeat(40), "scripts/hil/knowledge/verdicts.mjs": "3".repeat(40) };
const PROV = { case: "hil:knowledge/x", code: CODE };
const HEADER = "id\tmethod\ttargets\tevidence\tchecked\tnote\n";
const INV_HEADER = "path\tcategory\tserved\tdisposition\tnote\n";
const SOURCES = [
  "## Source code", "| Code | Source | Revision |", "|---|---|---|", "| `1541U` | fw | abc |",
  "## ROM images", "| Code | Image | SHA-256 |", "|---|---|---|", "| `KERNAL-03` | k | `" + "a".repeat(64) + "` |",
  "## Publications", "| Code | Pub | Id |", "|---|---|---|", "| `PRG` | prg | p |",
  "## Firmware builds", "| Label | Device | Meaning |", "|---|---|---|", "| `u64@ea0ec543` | U64 | build |", "| `c64u@1.2.1` | C64U | release, `git_commit_hash` `3811a3e2` |", "| `u64@3.15a` | U64 | release |", "| `u64@3.15a-reported` | U64 | reported |",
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
    // A record of the bench U64 (a result file), so that a plain legacy:<date> with the date of checked covers u64
    // (review cycle 6, m6: only a target of which a record exists).
    deviceRecords: new Set(["u64@2026-11-01"]),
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

test("gitBlobs reads several objects at once and leaves out what is missing or no file", () => {
  const blobs = gitBlobs(["HEAD:package.json", "HEAD:no-such-file", "HEAD:src", "HEAD:LICENSE", "HEAD:package.json"]);
  assert.deepEqual([...blobs.keys()], ["HEAD:package.json", "HEAD:LICENSE"]);
  assert.equal(JSON.parse(blobs.get("HEAD:package.json")).name, "c64bridge");
  assert.match(blobs.get("HEAD:LICENSE"), /^\s*GNU GENERAL PUBLIC LICENSE/);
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
  assert.deepEqual(messages(repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z ; hil:knowledge/x\t2026-12-03 u64 3.15a/1.50\t"]), hilCases: new Set(["x"]), ledgerRows: [{ ts: "2026-12-03T14:05Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", core: "1.50", ...PROV }] })), []);
});

test("check: a new physical assertion needs a passing ledger citation and its knowledge case", () => {
  const legacy = "UCI-001\tphysical\tu64\tlegacy:2026-11-01\t2026-11-01 u64 3.15a-reported\t";
  expectError(repo({ registry: reg([legacy]), physicalEvidenceBacklog: new Map(), hilCases: new Set(["x"]) }), /physical row needs a passing ledger citation and its matching knowledge case/);
  const timestamp = "2026-12-03T14:05Z";
  const row = { ts: timestamp, assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", ...PROV };
  const check = (evidence) => repo({
    registry: reg([`UCI-001\tphysical\tu64\t${evidence}\t2026-12-03 u64 3.15a\t`]),
    physicalEvidenceBacklog: new Map(),
    hilCases: new Set(["x", "y"]),
    ledgerRows: [row],
  });
  expectError(check(`ledger:${timestamp} ; hil:knowledge/y`), /matching knowledge case/);
  assert.deepEqual(messages(check(`ledger:${timestamp} ; hil:knowledge/x`)), []);
});

test("check: a physical row needs a passing ledger row of each of its targets", () => {
  const timestamp = "2026-12-03T14:05Z";
  const u64Row = { ts: timestamp, assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", ...PROV };
  const viceRow = { ...u64Row, ts: "2026-12-03T14:06Z", product: "VICE", firmware: "3.10", target: "vice" };
  const check = (targets, rows) => repo({
    registry: reg([`UCI-001\tphysical\t${targets}\t${rows.map((r) => `ledger:${r.ts}`).join(" ; ")} ; hil:knowledge/x\t2026-12-03 u64 3.15a\t`]),
    physicalEvidenceBacklog: new Map(),
    hilCases: new Set(["x"]),
    ledgerRows: rows,
  });
  assert.deepEqual(messages(check("u64", [u64Row])), []);
  // A C64U target cited with a ledger row of another target (here the U64, or VICE) is not measured.
  expectError(check("u64,c64u", [u64Row]), /UCI-001: no cited passing ledger row of c64u/);
  expectError(check("c64u", [viceRow]), /UCI-001: no cited passing ledger row of c64u/);
  expectError(check("u64,u64e2", [u64Row]), /UCI-001: no cited passing ledger row of u64e2/);
});

// The backlog of physical rows without a passing ledger row is fixed by the repository at f0904457 (#272): the IDs are
// the physical rows of that commit whose evidence has no ledger: code, and each row and its marked statements must stay
// as they were then, except that a remark about a missing record may be removed.
const LEGACY = "UCI-001\tphysical\tu64\tlegacy:2026-11-01\t2026-11-01 u64 3.15a-reported\t";
const BASE_ROW = { targets: "u64", evidence: "legacy:2026-11-01", checked: "2026-11-01 u64 3.15a-reported" };
const backlogRepo = ({ md = "Fact one. <!-- A:UCI-001 -->\n", row = LEGACY, backlog = ["UCI-001"], baseline = { ids: new Map([["UCI-001", { row: BASE_ROW, statements: ["Fact one."] }]]) } } = {}) =>
  repo({ mdFiles: { "data/a.md": `${md}\nSee c64://ultimate/uci and [b](b.md).\n`, "data/b.md": "b\n" }, registry: reg([row]), physicalEvidenceBacklog: new Set(backlog), physicalBaseline: baseline });

test("check: the physical evidence backlog only holds physical rows of f0904457 without ledger evidence", () => {
  assert.deepEqual(messages(backlogRepo()), []);
  // An ID added to the backlog that was not such a row at f0904457 is refused, whatever else changed with it.
  expectError(backlogRepo({ baseline: { ids: new Map() } }), /UCI-001 was not a physical row without ledger evidence at f0904457; the backlog may only lose IDs/);
  // Without the reference commit the check cannot verify the backlog and says how to get it.
  expectError(backlogRepo({ baseline: { error: "fatal: bad object f0904457" } }), /reference commit f0904457 .*fetch the full history/);
  // That one error is all: the rows of the backlog are not reported as well, since they cannot be compared (shallow clone).
  const shallow = messages(backlogRepo({ md: "Fact two. <!-- A:UCI-001 -->\n", baseline: { error: "fatal: bad object f0904457" } }));
  assert.equal(shallow.length, 1, shallow.join("\n"));
});

test("check: the real backlog is a subset of the physical rows of f0904457 without ledger evidence", async () => {
  const ctx = await loadContext({ withUris: false, withRag: false });
  assert.equal(ctx.physicalBaseline.error, undefined);
  assert.equal(ctx.physicalBaseline.ids.size, 190);
  for (const id of ctx.physicalEvidenceBacklog) assert.ok(ctx.physicalBaseline.ids.has(id), id);
  // The attack of the re-review: a changed served value with a re-pinned backlog entry is refused (a row still in the backlog).
  // The attacked row is taken from the backlog as it is, so the test does not depend on the text of one assertion: the
  // first backlogged row (in sorted order) whose marked line holds a number gets that number changed.
  let attacked;
  for (const id of [...ctx.physicalEvidenceBacklog].sort()) {
    for (const [file, text] of Object.entries(ctx.mdFiles)) {
      const lines = text.split("\n");
      const at = lines.findIndex((l) => l.includes(`A:${id} -->`) && /\d/.test(l.replace(/<!--.*?-->/g, "")));
      if (at < 0) continue;
      lines[at] = lines[at].replace(/\d+/, (n) => `${n}7`);
      attacked = { id, md: { ...ctx.mdFiles, [file]: lines.join("\n") } };
      break;
    }
    if (attacked) break;
  }
  if (!attacked) {
    // Empty backlog (or no backlogged row with a number): the same attack on a fixture registry with one backlogged row.
    expectError(backlogRepo({ md: "Fact 27. <!-- A:UCI-001 -->\n", baseline: { ids: new Map([["UCI-001", { row: BASE_ROW, statements: ["Fact 2."] }]]) } }), /UCI-001: a physical row needs a passing ledger citation/);
    return;
  }
  const attackErrors = runCheck({ ...ctx, mdFiles: attacked.md }).errors;
  assert.ok(attackErrors.some((e) => e.message.startsWith(`${attacked.id}: a physical row needs a passing ledger citation`)), attacked.id);
});

test("check: a backlogged row may only lose a remark about a missing record", () => {
  // A changed value, a rewording or a changed evidence field ends the exception.
  expectError(backlogRepo({ md: "Fact two. <!-- A:UCI-001 -->\n" }), /UCI-001: a physical row needs a passing ledger citation/);
  expectError(backlogRepo({ row: LEGACY.replace("u64\tlegacy", "u64,c64u\tlegacy") }), /UCI-001: a physical row needs a passing ledger citation/);
  // A second occurrence is a new statement.
  expectError(backlogRepo({ md: "Fact one. <!-- A:UCI-001 -->\nFact one. <!-- A:UCI-001 -->\n" }), /UCI-001: a physical row needs a passing ledger citation/);
  // Removing a remark keeps the exception: the remark phrase with its separator, or a parenthesis, clause or sentence that
  // holds nothing else that limits the claim. Nothing else may go.
  const was = (statement) => ({ ids: new Map([["UCI-001", { row: BASE_ROW, statements: [statement] }]]) });
  const kept = (md, statement) => assert.deepEqual(messages(backlogRepo({ md: `${md} <!-- A:UCI-001 -->\n`, baseline: was(statement) })), [], md);
  const refused = (md, statement) => expectError(backlogRepo({ md: `${md} <!-- A:UCI-001 -->\n`, baseline: was(statement) }), /UCI-001: a physical row needs a passing ledger citation/);
  kept("Fact one.", "Fact one (no retained record).");
  kept("Fact one.", "Fact one. The raw data was not kept.");
  kept("Fact one (2026-11-30; not verified).", "Fact one (2026-11-30, no retained record; not verified).");
  kept("Fact one (C64U figures are not verified).", "Fact one (C64U figures have no retained record and are not verified).");
  kept("Fact one; a 240 ms figure with a C64U (not verified) | x |", "Fact one; a 240 ms figure with a C64U has no retained record (not verified) | x |");
  kept("Fact one. The check ran once, on 2026-11-27.", "Fact one. The check ran once, on 2026-11-27, and its raw data was not kept.");
  refused("Fact one.", "Fact one, measured twice (no retained record).");
  // A removal that also drops a device, a firmware, a date, a video standard or "not measured" widens the claim (#272).
  const GDEV514 = "budget 17,783 cycles per PAL frame and 15,219 on NTSC (both measured at 1 MHz on an Ultimate 64 Elite, firmware reported as 3.15a; the NTSC figure has no retained raw data; a stock C64 was not measured), one SID.";
  refused("budget 17,783 cycles per PAL frame and 15,219 on NTSC, one SID.", GDEV514);
  refused("budget 17,783 cycles per PAL frame and 15,219 on NTSC (both measured at 1 MHz on an Ultimate 64 Elite, firmware reported as 3.15a), one SID.", GDEV514);
  refused("Fact one.", "Fact one (C64U figures have no retained record and are not verified).");
  refused("Fact one.", "Fact one. A U64 run has no retained record; not verified.");
  refused("Fact one.", "Fact one. The check ran once, on 2026-11-27, and its raw data was not kept.");
  // A sentence followed by a link on the same line: only the sentence goes.
  assert.deepEqual(messages(backlogRepo({ md: "Fact one. <!-- A:UCI-001 --> [Details](b.md)\n", baseline: was("Fact one. Its raw data was not kept. [Details](b.md)") })), []);
});

test("check: the statement of a marker includes the unmarked lines of its paragraph or list item", () => {
  const was = { ids: new Map([["UCI-001", { row: BASE_ROW, statements: ["- Start of the item\n  Fact one."] }]]) };
  assert.deepEqual(messages(backlogRepo({ md: "- Start of the item\n  Fact one. <!-- A:UCI-001 -->\n", baseline: was })), []);
  // A changed first line of the item changes the statement.
  expectError(backlogRepo({ md: "- Start of another item\n  Fact one. <!-- A:UCI-001 -->\n", baseline: was }), /UCI-001: a physical row needs a passing ledger citation/);
  // The unmarked lines below the marker, up to a blank line, a marked line or the next list item, belong to it too
  // (examples/pulse-guard/README.md GDEV-694: a changed line 84 below the marker on line 82).
  const below = { ids: new Map([["UCI-001", { row: BASE_ROW, statements: ["Fact one. On an Ultimate 64 Elite\n2026-11-27) the title screen was checked;\nnobody listened to it."] }]]) };
  assert.deepEqual(messages(backlogRepo({ md: "Fact one. On an Ultimate 64 Elite <!-- A:UCI-001 -->\n2026-11-27) the title screen was checked;\nnobody listened to it.\n", baseline: below })), []);
  expectError(backlogRepo({ md: "Fact one. On an Ultimate 64 Elite <!-- A:UCI-001 -->\n2026-11-27) the title screen was checked;\nthe game was played to the end.\n", baseline: below }), /UCI-001: a physical row needs a passing ledger citation/);
  assert.deepEqual(markedStatements({ "a.md": "- A <!-- A:UCI-001 -->\n  b\n- C\n  d <!-- A:UCI-002 -->\n  e\n\nf\n" }, ["a.md"]).get("UCI-001"), ["- A\n  b"]);
  assert.deepEqual(markedStatements({ "a.md": "A <!-- A:UCI-001 -->\nb\nC <!-- A:UCI-002 -->\n" }, ["a.md"]).get("UCI-001"), ["A\nb"]);
  // A line with its own marker is not part of the next statement.
  assert.deepEqual(markedStatements({ "a.md": "Other. <!-- A:UCI-002 -->\nFact one. <!-- A:UCI-001 -->\n" }, ["a.md"]).get("UCI-001"), ["Fact one."]);
  // A heading marker covers the table below it.
  assert.deepEqual(markedStatements({ "a.md": "## Head <!-- A:UCI-001 -->\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nNext.\n" }, ["a.md"]).get("UCI-001"), ["## Head\n| a | b |\n|---|---|\n| 1 | 2 |"]);
});

test("check: served Markdown under data/ carries no provenance remarks about missing records", () => {
  for (const remark of ["(measured C64U, 2026-11-20, no retained record)", "reported, without a retained record (not verified)", "free-cycle table: no raw data retained", "the NTSC figure has no retained raw data", "an earlier comparison is not kept as registered evidence"]) {
    expectError(repo({ mdFiles: { "data/a.md": `Fact one ${remark}. <!-- A:UCI-001 -->\nSee c64://ultimate/uci and [b](b.md).\n`, "data/b.md": "b\n" } }), /provenance remark/);
  }
  // The README and the skills are served too.
  for (const file of ["README.md", ".github/skills/demo/SKILL.md"]) {
    expectError(repo({ mdFiles: { ...repo().mdFiles, [file]: "The check ran once, and its raw data was not kept.\n" } }), new RegExp(`${file.replace(/\./g, "\\.")}:1: provenance remark`));
  }
  for (const remark of ["also seen on the C64U, not registered for that target", "the C64U figure is ULT-060b, legacy)", "registered: Ultimate 64 Elite, 2026-11-20)", "2026-11-20; registered for the Ultimate 64 Elite)"]) {
    expectError(repo({ mdFiles: { ...repo().mdFiles, "data/c.md": `Fact (${remark}.\n` } }), /data\/c\.md:1: provenance remark/);
  }
  // A sentence about records that is not a provenance remark of a measurement stays.
  assert.deepEqual(messages(repo({ mdFiles: { "data/a.md": "Fact one; a copy has no record of where it came from. <!-- A:UCI-001 -->\nSee c64://ultimate/uci and [b](b.md).\n", "data/b.md": "b\n" } })), []);
});

test("check: physical row without firmware", () => {
  expectError(repo({ registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z\t2026-12-03\t"]) }), /physical rows need checked/);
});

test("check: a manual row needs a dated legacy code, a note and Markdown that names how it was observed", () => {
  const row = (evidence, note) => reg([`UCI-001\tmanual\tany\t${evidence}\t2026-12-05\t${note}`]);
  const md = (text) => ({ ...repo().mdFiles, "data/a.md": `${text} <!-- A:UCI-001 -->\n` });
  expectError(repo({ registry: row("legacy:2026-11-30", "seen on camera"), mdFiles: md("Fact one.") }), /manual, but no occurrence says how it was observed/);
  expectError(repo({ registry: row("", "seen on camera"), mdFiles: md("Fact one (camera).") }), /manual needs a legacy:<date> code and a note/);
  expectError(repo({ registry: row("legacy:2026-11-30", ""), mdFiles: md("Fact one (camera).") }), /manual needs a legacy:<date> code and a note/);
  const ok = repo({ registry: row("legacy:2026-11-30", "seen on camera"), mdFiles: md("Fact one (camera).") });
  assert.deepEqual(messages(ok).filter((e) => /manual/.test(String(e))), []);
});

test("check: unverified row whose Markdown does not say not verified", () => {
  expectError(repo({ registry: reg(["UCI-001\tunverified\tany\t\t\t"]) }), /unverified, but no occurrence says "not verified"/);
  const ok = repo({ registry: reg(["UCI-001\tunverified\tany\t\t\t"]), mdFiles: { ...repo().mdFiles, "data/a.md": "Fact one, Not verified. <!-- A:UCI-001 -->\nc64://ultimate/uci\n" } });
  assert.deepEqual(messages(ok), []);
});

test("check: method test needs a test, tests may not reference unknown or retired IDs", () => {
  const testRow = reg(["UCI-001\ttest\tvice\t\t2026-12-03\t"]);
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
  const ctx = repo({ mdFiles: { ...repo().mdFiles, "data/b.md": "> Historical record (2025-11-01); not active guidance.\nold <!-- A:UCI-099 --> [x](gone.md)\n" }, inventory: { path: "x", text: INV_HEADER + "data/a.md\tknowledge\tresource\tpending\t\ndata/b.md\tplan\tno\thistorical\t\n" } });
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
  // An issue is a report, not a ledger row: the row is listed for that alone (review cycle 3, M3); age adds a reason.
  const issueOnly = ["no cited ledger row with verdict pass for u64 (an issue report is not a ledger row); re-measure and record a ledger row"];
  assert.deepEqual(computeStatus(ctx, model, { today: "2026-02-01", staleDays: 180 }).stale.map((x) => x.reasons), [issueOnly]);
  assert.deepEqual(computeStatus(ctx, model, { today: "2026-12-03", staleDays: 180 }).stale.map((x) => x.reasons), [[...issueOnly, "checked 2026-01-01, older than 180 days"]]);
  const s = computeStatus(ctx, model, { today: "2026-02-01", staleDays: 180, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.16", core_version: "1.50" } });
  assert.ok(s.stale[0].reasons.includes("firmware evidence 3.15a vs device 3.16"), JSON.stringify(s.stale));
  assert.deepEqual(s.unprotected, [{ id: "UCI-001", method: "physical" }]);
  // A device of another model does not make the row stale.
  const other = computeStatus(ctx, model, { today: "2026-02-01", staleDays: 180, deviceInfo: { product: "C64 Ultimate", firmware_version: "1.2.1" } });
  assert.deepEqual(other.stale.map((x) => x.reasons), [issueOnly]);
});

test("status: the build commit decides when the version string is the same", () => {
  // The bench U64 reports 3.15a from master commit ea0ec5432; a stock 3.15a device has another commit.
  const u64row = { ts: "2026-12-03T14:05Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", git_commit_hash: "ea0ec5432", core: "1.50", ...PROV };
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
  const ok = repo({ registry: reg(["UCI-001\tsource\tu64@3.15a,c64u@1.2.1\tgit:1541U:8596576fc..v3.15a ; calc:UCI-001\t2026-12-03\tc64u inferred from the 1541U base, not measured"]) });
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
// Code provenance of a runner row (review cycle 4, finding 7): a ledger: citation needs it.
const LEDGER_U64 = { ts: "2026-12-03T17:00:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", git_commit_hash: "ea0ec5432", core: "1.50", fpga: "126", ...PROV };
const LEDGER_C64U = { ts: "2026-12-03T17:10:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "C64 Ultimate", firmware: "1.2.1", git_commit_hash: "3811a3e2", core: "1.50", fpga: "126", ...PROV };
const LEDGER_VICE = { ts: "2026-12-03T17:20:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "VICE x64sc", firmware: "3.10.0.0", ...PROV };
const withLedger = (rows, registryRows, over = {}) => repo({ registry: reg(registryRows), ledgerRows: rows, ledgerTs: new Set(rows.map((r) => r.ts)), ...over });

test("check: a ledger: code must cite a row that lists the ID, with verdict pass when the row has verdicts", () => {
  const other = { ...LEDGER_U64, assertions: ["UCI-002"] };
  expectError(withLedger([other], [`UCI-001\tphysical\tu64\tledger:${other.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /that ledger row does not list UCI-001 in its assertions/);
  assert.deepEqual(messages(withLedger([LEDGER_U64], [`UCI-001\tphysical\tu64\tledger:${LEDGER_U64.ts}\t2026-12-03 u64 ea0ec543/1.50\t`])), []);
  for (const v of ["fail", "not-checked", "not-applicable"]) {
    const row = { ...LEDGER_U64, verdicts: { "UCI-001": v } };
    expectError(withLedger([row], [`UCI-001\tphysical\tu64\tledger:${row.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), new RegExp(`verdict of that ledger row for UCI-001 is "${v}"`));
  }
  const pass = { ...LEDGER_U64, verdicts: { "UCI-001": "pass" } };
  assert.deepEqual(messages(withLedger([pass], [`UCI-001\tphysical\tu64\tledger:${pass.ts}\t2026-12-03 u64 ea0ec543/1.50\t`])), []);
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
  const other = { ...LEDGER_U64, assertions: ["UCI-002"], observed: { flags: 1 } };
  // The row recorded the build, so the label is supported although the row does not list the ID: the code names the
  // observed key that holds the observation (review cycle 4, finding 6).
  assert.deepEqual(messages(withLedger([other], [`UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03@${other.ts}#flags\t2026-12-03 u64 ea0ec543/1.50\t`])), []);
  // A timestamp without a ledger row is refused, and a row of another device does not support the label.
  expectError(withLedger([], ["UCI-001\tphysical\tu64\tlegacy:2026-12-03@2026-12-03T00:00:00Z\t2026-12-03 u64 3.15a-reported\t"]), /no ledger row with timestamp 2026-12-03T00:00:00Z/);
  expectError(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03@${LEDGER_C64U.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /no cited ledger row of u64 recorded/);
  // Plain legacy still names no build.
  expectError(withLedger([other], ["UCI-001\tphysical\tu64@ea0ec543\tlegacy:2026-12-03\t2026-12-03 u64 ea0ec543/1.50\t"]), /no cited ledger row of u64 recorded/);
  // Review cycle 4, finding 6: legacy:2020-01-01@<a 2026-12-03 row> and a row that lists neither the ID nor a key passed.
  expectError(withLedger([other], [`UCI-001\tphysical\tu64\tlegacy:2026-12-03@${other.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /that ledger row does not list UCI-001; name the key of its observed object/);
  expectError(withLedger([LEDGER_U64], [`UCI-001\tphysical\tu64\tlegacy:2020-01-01@${LEDGER_U64.ts}\t2020-01-01 u64 3.15a-reported\t`]), /the date 2020-01-01 is not the date of that ledger row \(2026-12-03\)/);
  expectError(withLedger([other], [`UCI-001\tphysical\tu64\tlegacy:2026-12-03@${other.ts}#nothing\t2026-12-03 u64 ea0ec543/1.50\t`]), /that ledger row has no observed key "nothing"/);
  // A suffixed ID is covered by a row that lists its base ID (UCI-054 for UCI-054b).
  assert.deepEqual(messages(withLedger([LEDGER_U64], [`UCI-001b\tphysical\tu64\tlegacy:2026-12-03@${LEDGER_U64.ts}\t2026-12-03 u64 ea0ec543/1.50\t`], { mdFiles: { "data/a.md": "Fact one. <!-- A:UCI-001b -->\nSee c64://ultimate/uci and [b](b.md).\n", "data/b.md": "b\n" } })), []);
});

// ---------- test protection that CI actually runs (finding 6) ----------
test("check: a test row needs a reference that CI runs; HIL cases and VICE experiments outside the CI step do not count", () => {
  const row = reg(["UCI-001\ttest\tvice\t\t2026-12-03\t"]);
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
    if (/\bviceKnowledgeTest\(|\bgateVice\(|\bgateRom\(|\bskipOrFail\w*\(/.test(text)) assert.ok(list.has(`test/knowledge/${f}`), `test/knowledge/${f} runs VICE experiments or reads ROM images through a gate helper but is not in the KNOWLEDGE_VICE=1 step of build-and-test.yaml`);
  }
  assert.deepEqual([...ciViceTestsFromWorkflow('      - name: a\n        env:\n          KNOWLEDGE_VICE: "0"\n        run: node scripts/run-tests.mjs test/a.test.mjs\n      - name: b\n        env:\n          KNOWLEDGE_VICE: "1"\n        run: node scripts/run-tests.mjs test/b.test.mjs test/c.test.mjs\n')], ["test/b.test.mjs", "test/c.test.mjs"]);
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
    checks: [{ ids: ["X-001"], ok: true }, { ids: ["X-002"], ok: true }, { ids: ["X-002"], ok: false }, { ids: [], ok: true }, { ids: ["Y-009"], ok: true }],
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

test("knowledgeVice: under KNOWLEDGE_VICE=1 an x64sc older than the registered 3.11 is a failure", () => {
  assert.match(viceVersionProblem({ version: "3.7.1", binary: "x64sc" }, "require"), /VICE 3\.7\.1; the registry names VICE 3\.11/);
  assert.equal(viceVersionProblem({ version: "3.11", binary: "x64sc" }, "require"), "");
  assert.equal(viceVersionProblem({ version: "3.7.1", binary: "x64sc" }, "auto"), "");
  assert.match(viceVersionProblem({ version: null, binary: "x64sc" }, "require"), /unknown version/);
});

// ---------- method and target rules (review cycle 1, findings 8, 9 and 14) ----------
test("check: calc needs a formula, test may not rest on legacy evidence alone, each physical target needs evidence", () => {
  expectError(repo({ registry: reg(["UCI-001\tcalc\tany\tcalc:UCI-001\t2026-12-03\t"]) }), /method calc needs the formula in the note/);
  expectError(repo({ registry: reg(["UCI-001\ttest\tu64\tlegacy:2026-11-30\t2026-12-03\t"]), testFiles: { "test/knowledge/x.test.mjs": 'test("[A:UCI-001] t", f);' } }), /method test with only legacy: evidence/);
  // A u64 measurement does not cover u64e2 or c64u.
  const legacyU64 = "UCI-001\tphysical\tu64,u64e2\tlegacy:2026-11-30\t2026-11-30 u64 3.15a-reported\t";
  // Review cycle 4, finding 5: the checked label alone is no observation of its target.
  expectError(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tu64,c64u\tledger:${LEDGER_C64U.ts}\t2026-11-30 u64 3.15a-reported\t`]), /target u64 has no evidence/);
  expectError(withLedger([], [legacyU64]), /target u64e2 has no evidence/);
  assert.equal(messages(withLedger([], [legacyU64])).filter((m) => /target u64 has/.test(m)).length, 0);
  // Covered by a cited ledger row of the target (VICE included), or by a code that is not a measurement.
  assert.deepEqual(messages(withLedger([LEDGER_C64U, LEDGER_VICE], [`UCI-001\tphysical\tu64,c64u,vice\tledger:${LEDGER_C64U.ts} ; ledger:${LEDGER_VICE.ts} ; legacy:2026-11-30\t2026-11-30 u64 3.15a-reported\t`])), []);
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
  expectError(withLedger([old], [`UCI-001\tphysical\tu64\tledger:${old.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /has no per-ID verdicts; cite it as legacy:2026-12-03@2026-12-03T17:00:00Z/);
  assert.deepEqual(messages(withLedger([old], [`UCI-001\tphysical\tu64\tlegacy:2026-12-03@${old.ts}\t2026-12-03 u64 ea0ec543/1.50\t`])), []);
  // A row whose configuration differed after the run is no verdict either (finding 9).
  const differs = { ...LEDGER_U64, verdicts: { "UCI-001": "pass" }, configDiffers: ["C64 and Cartridge Settings/Turbo: 1 -> 2"] };
  expectError(withLedger([differs], [`UCI-001\tphysical\tu64\tledger:${differs.ts}\t2026-12-03 u64 ea0ec543/1.50\t`]), /configuration differed after that run/);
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
  const files = { "data/a.md": "Fact one. <!-- A:UCI-001 -->\nSee c64://ultimate/uci and [b](b.md).\n", "data/b.md": "b\n", "doc/h.md": "old 2025-11-01\n" };
  const base = { mdFiles: files, ragSources: new Set(["data/a.md"]), packageFiles: ["data/**"] };
  const ok = ["data/a.md\tknowledge\tresource\tpending\t", "data/b.md\tknowledge\tpackaged\tpending\t", "doc/h.md\tother\tno\thistorical\t"];
  assert.deepEqual(messages(repo({ ...base, inventory: inv(ok) })), []);
  // A RAG source marked "no" or historical (sweep 4 M1: doc/sidsource-1.3-handover.md).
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
  assert.equal(packageMatches(pats, "doc/sidsource-1.3-handover.md"), false);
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
    'const quote = s.replace(/"/g, "x"); test.only("[A:UCI-010] after a regular expression with a quote", f);',
  ].join("\n");
  assert.deepEqual(scanTestSource(src).map((x) => x.id).sort(), ["UCI-001", "UCI-004", "UCI-005", "UCI-010"]);
  // Review cycle 3, M1: skipped, todo and commented-out tests protect nothing.
  assert.deepEqual(scanTestSource('test.skip("[A:UCI-006] skipped title", f);\nit.todo("[A:UCI-011] later");'), []);
  assert.deepEqual(scanTestSource('// knowledgeTest(["UCI-001"], "disabled", f);\n/* test("[A:UCI-002] old", f) */\n/*\nknowledgeTest(["UCI-012"], "t", f);\n*/'), []);
  // A table row that feeds a knowledgeTest loop: the comment token counts only next to the quoted ID.
  const loop = "\nfor (const [ids, title] of rows) knowledgeTest(ids, title, f);";
  assert.deepEqual(scanTestSource('const rows = [\n  [["UCI-007"], "limit", 1],  // A:UCI-007\n  [["UCI-009"], "x", 2],  // A:UCI-008\n];' + loop).map((x) => x.id), ["UCI-007"]);
  // Review cycle 3, m1: a quoted ID outside an array row, a file without a knowledgeTest loop and a commented-out row do not count.
  assert.deepEqual(scanTestSource('const unused = "UCI-003"; // A:UCI-003' + loop), []);
  assert.deepEqual(scanTestSource('const rows = [\n  [["UCI-007"], "limit", 1],  // A:UCI-007\n];\nknowledgeTest(["UCI-005"], "t", f);').map((x) => x.id), ["UCI-005"]);
  assert.deepEqual(scanTestSource('const rows = [\n  // [["UCI-007"], "limit", 1],  // A:UCI-007\n];' + loop), []);
});

test("check: every firmware label in targets is registered in sources.md, not only build commits", () => {
  expectError(repo({ registry: reg(["UCI-001\tsource\tu64@master\tsrc:1541U:a.cc:1\t2026-12-03\t"]) }), /firmware label u64@master in targets is not in doc\/knowledge\/sources.md/);
  assert.deepEqual(messages(repo({ registry: reg(["UCI-001\tsource\tc64u@1.2.1\tsrc:1541U:a.cc:1\t2026-12-03\tc64u inferred from the 1541U base, not measured"]) })), []);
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

test("check: a source or test row covers c64u only with a C64U observation or a stated inference (review cycle 3, M2)", () => {
  const row = (method, targets, ev, note = "", over = {}) => repo({ registry: reg([`UCI-001\t${method}\t${targets}\t${ev}\t2026-12-03\t${note}`]), testFiles: { "test/x.test.mjs": 'test("[A:UCI-001] t", f);' }, ...over });
  // 433 source rows claimed c64u from 1541U source alone; no public source builds the C64U firmware.
  expectError(row("source", "u64,c64u", "src:1541U:a.cc:1"), /UCI-001: target c64u has no evidence: no public source builds the C64U firmware/);
  assert.deepEqual(messages(row("source", "u64,c64u", "src:1541U:a.cc:1", "c64u inferred from the 1541U base, not measured")), []);
  assert.deepEqual(messages(row("source", "u64,c64u", "src:1541U:a.cc:1 ; issue:7@c64u")), []);
  assert.deepEqual(messages(row("source", "u64,u64e2,u2", "src:1541U:a.cc:1")), []);
  expectError(row("test", "u64,c64u", "src:1541U:a.cc:1"), /target c64u has no evidence/);
  // A test whose oracle is a recorded C64U measurement names the firmware and carries legacy:<date>.
  // Review cycle 5, m6: the legacy date must be that of a C64U record (a bench result file of a C64 Ultimate, or a ledger
  // row of c64u); a legacy code of another device's measurement does not cover c64u.
  assert.deepEqual(messages(row("test", "c64u@1.2.1", "legacy:2026-11-13 ; src:1541U:a.cc:1", "", { deviceRecords: new Set(["c64u@2026-11-13"]) })), []);
  expectError(row("test", "c64u@1.2.1", "legacy:2026-11-13 ; src:1541U:a.cc:1", "", { deviceRecords: new Set(["u64@2026-11-13"]) }), /target c64u has no evidence/);
  expectError(row("test", "c64u@1.2.1", "legacy:2026-11-14 ; src:1541U:a.cc:1", "", { deviceRecords: new Set(["c64u@2026-11-13"]) }), /target c64u has no evidence/);
  // The other targets of a source row need a source that builds them (VICE source does not build a C64).
  const vice = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | abc |\n| `VICE` | vice | y |");
  expectError(repo({ sourcesText: vice, registry: reg(["UCI-001\tsource\tc64,vice\tsrc:VICE:a.c:1\t2026-12-03\t"]) }), /target c64 has no evidence/);
  assert.deepEqual(messages(repo({ sourcesText: vice, registry: reg(["UCI-001\tsource\tc64,vice\tsrc:VICE:a.c:1\t2026-12-03\tc64 inferred from the VICE emulation, not measured"]) })), []);
  // design rows name the backend the tool talks to; the rule does not apply.
  assert.deepEqual(messages(row("design", "c64u", "src:1541U:a.cc:1")), []);
  // status lists the inferred targets.
  const ctx = row("source", "u64,c64u", "src:1541U:a.cc:1", "c64u inferred from the 1541U base, not measured");
  assert.deepEqual(computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-04" }).inferred, [{ id: "UCI-001", targets: ["c64u"] }]);
});

test("check and status: issue:<n>@<target> covers that target of a physical row, and an issue is never a ledger row (review cycle 3, M3)", () => {
  const row = (targets, ev) => repo({ registry: reg([`UCI-001\tphysical\t${targets}\t${ev}\t2026-11-30 u64 3.15a-reported\t`]) });
  // UCI-107..114: u64 rows cited issue 238, which measures a C64U; the issue now names the target it measured.
  expectError(row("u64,c64u@1.2.1", "legacy:2026-11-30 ; issue:238"), /target c64u has no evidence/);
  const ok = row("u64,c64u@1.2.1", "legacy:2026-11-30 ; issue:238@c64u");
  assert.deepEqual(messages(ok), []);
  expectError(row("u64", "issue:238@moon"), /issue target "moon"/);
  // knowledge:status listed no row with an issue: code; now every target without a cited pass row is listed.
  const s = computeStatus(ok, runCheck(ok).model, { today: "2026-12-04" });
  assert.match(s.stale[0].reasons[0], /without a cited ledger row of verdict pass for u64, c64u/);
  const issueOnly = row("u64", "issue:238@u64");
  assert.match(computeStatus(issueOnly, runCheck(issueOnly).model, { today: "2026-12-04" }).stale[0].reasons[0], /no cited ledger row with verdict pass for u64 \(an issue report is not a ledger row\)/);
});

test("check: a target labelled @3.15a needs source of tag v3.15a, not master (review cycle 3, M4)", () => {
  const sources = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | abc |\n| `1541U-3.15a` | tag | def |") + "\n| `u2@3.15a` | U2 | release |";
  const row = (ev) => repo({ sourcesText: sources, registry: reg([`UCI-001\tsource\tu2@3.15a,u64@3.15a\t${ev}\t2026-12-03\t`]) });
  // UCI-214 cited master http_target.cc, whose c64_reset frees the handles, for what 3.15a does.
  expectError(row("src:1541U:software/io/command_interface/http_target.cc:1141-1144"), /a target labelled @3.15a needs a src:1541U-3.15a code or a git:1541U:<commit>..v3.15a code/);
  assert.deepEqual(messages(row("src:1541U-3.15a:software/io/command_interface/http_target.cc:315-321")), []);
  assert.deepEqual(messages(row("git:1541U:8596576fc..v3.15a")), []);
  expectError(row("git:1541U:e041c0c46"), /labelled @3.15a/);
});

test("HIL: a run that ended with an error has no pass verdict, and its ledger row cannot be cited (review cycle 3, M5)", () => {
  const v = computeVerdicts(["UCI-001", "UCI-002", "UCI-003"], { checks: [{ ids: ["UCI-001"], ok: true }, { ids: ["UCI-002"], ok: false }] }).verdicts;
  assert.deepEqual(v, { "UCI-001": "pass", "UCI-002": "fail", "UCI-003": "not-checked" });
  assert.deepEqual(settleVerdicts(v, "error"), { "UCI-001": "not-checked", "UCI-002": "fail", "UCI-003": "not-checked" });
  assert.equal(settleVerdicts(v, "fail"), v);
  const cite = (extra) => {
    const lrow = { ts: "2026-12-03T14:05Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", core: "1.50", ...PROV, ...extra };
    return repo({ ledgerRows: [lrow], registry: reg(["UCI-001\tphysical\tu64\tledger:2026-12-03T14:05Z\t2026-12-03 u64 3.15a/1.50\t"]) });
  };
  assert.deepEqual(messages(cite({ result: "pass" })), []);
  expectError(cite({ result: "error", error: "case timeout 300000 ms" }), /that run ended with an error \(case timeout 300000 ms\)/);
  expectError(cite({ result: "fail", error: "\nrestore failed: HTTP 500" }), /that run ended with an error \(restore failed: HTTP 500\)/);
});

test("HIL runner: the code provenance covers every repository file a case imports and the assembler (review cycle 3, M6)", async () => {
  const { dependencyFiles } = await import("../scripts/hil/knowledge/run.mjs");
  const rel = (files) => files.map((f) => path.relative(REPO, f).split(path.sep).join("/"));
  const deps = rel(dependencyFiles([path.join(REPO, "scripts/hil/knowledge/cases/rest-conformance.mjs"), path.join(REPO, "scripts/hil/knowledge/run.mjs"), path.join(REPO, "src/tools/translation/assembler.ts")]));
  for (const f of ["test/conformance/rest-cases.mjs", "scripts/hil/session.mjs", "scripts/knowledge.mjs", "scripts/hil/knowledge/device.mjs", "scripts/hil/knowledge/ftp.mjs", "scripts/hil/knowledge/verdicts.mjs", "src/tools/translation/assembler.ts"]) assert.ok(deps.includes(f), `${f} in ${deps.join(", ")}`);
  assert.ok(rel(dependencyFiles([path.join(REPO, "scripts/hil/knowledge/cases/vic-cia-hw.mjs")])).includes("test/helpers/viceVicCiaPrograms.mjs"));
  // In-memory sources: imports in comments of other forms are followed too, packages are not.
  const files = { "/r/a.mjs": 'import x from "./b.mjs";\nimport fs from "node:fs";\nexport { y } from "../r/c.mjs";', "/r/b.mjs": "", "/r/c.mjs": "" };
  assert.equal(dependencyFiles(["/r/a.mjs"], (f) => files[f]).length, 0, "files outside the repository are not recorded");
  // A ".js" import of a TypeScript module records the tracked ".ts" source even when a build left an ignored ".js" beside it.
  const dir = fs.mkdtempSync(path.join(REPO, ".scratch-deps-"));
  try {
    fs.writeFileSync(path.join(dir, "a.mjs"), 'import x from "./m.js";');
    fs.writeFileSync(path.join(dir, "m.ts"), "");
    fs.writeFileSync(path.join(dir, "m.js"), "");
    assert.deepEqual(rel(dependencyFiles([path.join(dir, "a.mjs")])).map((f) => path.basename(f)), ["a.mjs", "m.ts"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("check: src: line ranges must lie inside the file at the pinned revision (review cycle 3, m2)", () => {
  assert.deepEqual(sourceRevisions("## Source code\n| Code | S | R |\n|---|---|---|\n| `1541U` | fw | `" + "8".repeat(40) + "` (2026) |\n| `BRIDGE` | this | head |\n## ROM images\n| `X` | x | `" + "a".repeat(40) + "` |"), new Map([["1541U", "8".repeat(40)], ["BRIDGE", null]]));
  const rows = [{ file: "doc/knowledge/assertions/rest.tsv", row: { id: "REST-020", method: "source", evidence: "src:1541U:software/api/routes.cc:100-260 ; src:1541U:a.cc:1-3,5 ; src:OTHER:x.c:9", _line: 14 } }];
  const text = "l\n".repeat(253);
  const read = (code, p) => (code === "OTHER" ? undefined : p === "a.cc" ? "1\n2\n3\n4\n5\n" : p === "software/api/routes.cc" ? text : null);
  // routes.cc has 253 lines at 8094c166 and v3.15a; 49 rows cited 100-260.
  assert.deepEqual(checkSourceRanges(rows, read).map((e) => e.message), ["REST-020: evidence \"src:1541U:software/api/routes.cc:100-260\": lines 100-260 are not a range inside software/api/routes.cc (253 lines in 1541U)"]);
  rows[0].row.evidence = "src:1541U:software/api/routes.cc:100-253 ; src:1541U:gone.cc:1 ; src:1541U:a.cc:4-2";
  assert.deepEqual(checkSourceRanges(rows, read).map((e) => e.message), ["REST-020: evidence \"src:1541U:gone.cc:1\": gone.cc does not exist in 1541U", "REST-020: evidence \"src:1541U:a.cc:4-2\": lines 4-2 are not a range inside a.cc (5 lines in 1541U)"]);
});

test("ledger: rows are only appended; a changed field needs a <field>_source annotation (review cycle 3, m3)", () => {
  const base = [{ ts: "a", verdicts: { "X-001": "pass" }, assertions: [] }, { ts: "b", result: "pass" }];
  assert.deepEqual(ledgerAppendOnly(base, [...base, { ts: "c" }]), []);
  // Review cycle 4, finding 3: only identity recorded after the run may be corrected in place (git_commit_hash, and
  // assertions on a row without verdicts); a verdict, result, ts or observation cannot.
  assert.deepEqual(ledgerAppendOnly(base, [base[0], { ...base[1], assertions: ["X-001"], assertions_source: "added from the case file" }]), []);
  assert.deepEqual(ledgerAppendOnly(base, [{ ...base[0], git_commit_hash: "3811a3e2", git_commit_hash_source: "reported by /v1/info" }, base[1]]), []);
  assert.deepEqual(ledgerAppendOnly(base, [{ ...base[0], assertions: ["X-001"], assertions_source: "x" }, base[1]]), ["row 1 (ts a): field assertions cannot be corrected in place (only an empty git_commit_hash, and assertions on a row without verdicts); append a new row that names this one"]);
  const fail = [{ ts: "a", verdicts: { "X-001": "fail" }, result: "fail" }];
  assert.deepEqual(ledgerAppendOnly(fail, [{ ts: "a", verdicts: { "X-001": "pass" }, verdicts_source: "fixed", result: "pass", result_source: "fixed" }]).length, 2);
  assert.deepEqual(ledgerAppendOnly(fail, [{ ...fail[0], ts: "b", ts_source: "moved" }]), ["row 1 (ts a): field ts cannot be corrected in place (only an empty git_commit_hash, and assertions on a row without verdicts); append a new row that names this one"]);
  assert.deepEqual(ledgerAppendOnly(fail, [{ ...fail[0], verdicts: { "X-001": "pass" } }]), ["row 1 (ts a): field verdicts differs from the base; it cannot be corrected in place, append a new row that names this one"]);
  assert.deepEqual(ledgerAppendOnly(base, [base[1]]).length, 5);
});

test("check: resource and skill-resource rows agree with what the server serves (review cycle 3, m5)", () => {
  const inv = (rows) => ({ path: "doc/knowledge/inventory.tsv", text: INV_HEADER + rows.join("\n") + "\n" });
  const files = { "data/a.md": "Fact one. <!-- A:UCI-001 -->\n", ".github/skills/demo/SKILL.md": "s\n", ".github/skills/pr-converge/SKILL.md": "p\n", "CLAUDE.md": "c\n" };
  const servedFiles = { resources: new Set(["data/a.md"]), skills: new Set(["demo"]) };
  const base = { mdFiles: files, servedFiles };
  const ok = ["data/a.md\tk\tresource\tpending\t", ".github/skills/demo/SKILL.md\ts\tskill-resource\tpending\t", ".github/skills/pr-converge/SKILL.md\ts\tno\trules\t", "CLAUDE.md\ta\tno\trules\t"];
  assert.deepEqual(messages(repo({ ...base, inventory: inv(ok) })), []);
  expectError(repo({ ...base, inventory: inv([ok[0], ok[1], ok[2], "CLAUDE.md\ta\tresource\trules\t"]) }), /CLAUDE.md: served "resource", but no c64:\/\/ resource serves it/);
  expectError(repo({ ...base, inventory: inv([ok[0], ok[1], ".github/skills/pr-converge/SKILL.md\ts\tskill-resource\trules\t", ok[3]]) }), /pr-converge\/SKILL.md: served "skill-resource", but it is not in a served skill/);
  expectError(repo({ ...base, inventory: inv(["data/a.md\tk\tpackaged\tpending\t", ok[1], ok[2], ok[3]]) }), /data\/a.md is served as a c64:\/\/ resource, but its inventory row says served "packaged"/);
});

test("check: a historical Markdown file opens with a dating line (review cycle 3, m4)", () => {
  const inv = (rows) => ({ path: "doc/knowledge/inventory.tsv", text: INV_HEADER + rows.join("\n") + "\n" });
  const row = ["data/a.md\tknowledge\tresource\tpending\t", "data/b.md\tknowledge\tpackaged\tpending\t", "doc/plans/x.md\tplan\tno\thistorical\t"];
  const withBase = (extra) => ({ ...repo().mdFiles, ...extra });
  const dated = { "doc/plans/x.md": "# Plan\n\n> Historical record (2025-11-01); not active guidance.\n\nBody\n" };
  assert.deepEqual(messages(repo({ mdFiles: withBase(dated), inventory: inv(row) })), []);
  assert.deepEqual(messages(repo({ mdFiles: withBase({ "doc/plans/x.md": "# Plan\n\nStatus 2026-03-08, done.\n" }), inventory: inv(row) })), []);
  expectError(repo({ mdFiles: withBase({ "doc/plans/x.md": "# Plan\n\nBody\n\nMore\n\nMore\n\nMore\n\n> Historical record (2025-11-01); not active guidance.\n" }), inventory: inv(row) }), /doc\/plans\/x.md: disposition historical, but its first 6 lines have neither/);
  expectError(repo({ mdFiles: withBase({ "doc/plans/x.md": "# Plan\n\nBody\n" }), inventory: inv(row) }), /disposition historical/);
  // an active file needs no such line, and CHANGELOG.md is exempt
  assert.deepEqual(messages(repo({ mdFiles: withBase({ "doc/plans/x.md": "# Plan\n\nBody\n" }), inventory: inv([...row.slice(0, 2), "doc/plans/x.md\tplan\tno\trules\t"]) })), []);
});

test("check: the RAG index holds every Markdown file that the indexer selects, and no other (review cycle 3, m6)", () => {
  const rag = (records, files) => ({ records, files, read: (p) => (files.includes(p) ? "# T\n\nbody\n" : null), chunk: () => [{ text: "# T\n\nbody\n", origin: "" }], strip: (t) => t, selects: (p) => p.startsWith("data/") });
  const rec = (p) => ({ index: "other", sourcePath: p, text: "# T\n\nbody\n" });
  assert.deepEqual(checkRagIndex(rag([rec("data/a.md")], ["data/a.md", "doc/x.md"])), []);
  assert.match(checkRagIndex(rag([rec("data/a.md")], ["data/a.md", "data/new.md"]))[0].message, /data\/new.md is selected by src\/rag\/indexer.ts, but the RAG index has no chunk of it/);
  assert.match(checkRagIndex(rag([rec("data/a.md"), rec("doc/x.md")], ["data/a.md", "doc/x.md"]))[0].message, /the RAG index holds doc\/x.md, which src\/rag\/indexer.ts no longer selects/);
});

test("the Dockerfile pins the VICE and 64tass sources that sources.md registers (review cycle 3, m8)", () => {
  const docker = fs.readFileSync(path.join(REPO, "Dockerfile"), "utf8");
  const sources = fs.readFileSync(path.join(REPO, "doc/knowledge/sources.md"), "utf8");
  const arg = (name) => new RegExp(`^ARG ${name}=(\\S+)$`, "m").exec(docker)?.[1];
  const row = (code) => sources.split("\n").find((l) => l.startsWith(`| \`${code}\` |`)) ?? "";
  const sha = (code) => /SHA-256 `([0-9a-f]{64})`/.exec(row(code))?.[1];
  assert.match(arg("VICE_SHA256") ?? "", /^[0-9a-f]{64}$/);
  assert.equal(arg("VICE_SHA256"), sha("VICE"), "VICE tarball hash");
  assert.equal(arg("TASS_SHA256"), sha("64TASS"), "64tass source hash");
  assert.ok(row("VICE").includes(`VICE ${arg("VICE_VERSION")} release source`), row("VICE"));
  assert.ok(row("64TASS").includes(`64tass ${arg("TASS_VERSION")} source release`), row("64TASS"));
});

test("status: only a pass run, with the configuration restored, dates the evidence and is compared with a device (review cycle 3, m9)", () => {
  const pass = { ts: "2026-06-01T10:00:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "pass" }, product: "Ultimate 64 Elite", firmware: "3.15a", core: "1.50", ...PROV };
  const failing = { ts: "2026-12-01T10:00:00Z", assertions: ["UCI-001"], verdicts: { "UCI-001": "fail" }, product: "Ultimate 64 Elite", firmware: "3.16", core: "1.50" };
  const ctx = repo({ ledgerRows: [pass, failing], ledgerTs: new Set([pass.ts, failing.ts]), registry: reg(["UCI-001\tphysical\tu64\tledger:2026-06-01T10:00:00Z\t2026-06-01 u64 3.15a/1.50\t"]) });
  assert.deepEqual(messages(ctx), []);
  const { model } = runCheck(ctx);
  // The failing rerun of 2026-12-01 neither refreshes the age nor stands for the evidence in a device comparison; it is
  // listed as a contradiction (review cycle 4, finding 2).
  const fails = "newer run fails: 2026-12-01T10:00:00Z (u64); find out whether the document, the firmware or the case is wrong";
  assert.deepEqual(computeStatus(ctx, model, { today: "2026-12-04", staleDays: 180 }).stale.map((x) => x.reasons), [[fails, "checked 2026-06-01T10:00:00Z, older than 180 days"]]);
  const dev = computeStatus(ctx, model, { today: "2026-06-02", staleDays: 180, deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.16", core_version: "1.50" } });
  assert.deepEqual(dev.stale.map((x) => x.reasons), [[fails, "firmware evidence 3.15a vs device 3.16"]]);
});

// ---------- review cycle 4 ----------
test("scanTestSource: a test skipped by an options object, a describe.skip block or a bare t.skip is not CI protection (review cycle 4, finding 1)", () => {
  // Each form passed knowledge:check as a test that CI runs.
  assert.deepEqual(scanTestSource('test("[A:UCI-001] t", { skip: true }, fn);\ntest("[A:UCI-002] t", { todo: "later" }, fn);\nit("[A:UCI-003] t", { skip: !realVice }, fn);'), []);
  assert.deepEqual(scanTestSource('describe.skip("g", () => {\n  test("[A:UCI-001] t", fn);\n  knowledgeTest(["UCI-002"], "t", fn);\n});\ntest("[A:UCI-003] after the block", fn);').map((x) => x.id), ["UCI-003"]);
  assert.deepEqual(scanTestSource('const ok = /x/.test("[A:UCI-001] not a test");\nexpect(obj.test("[A:UCI-002] x")).toBe(true);'), []);
  // { skip: false } still runs.
  assert.deepEqual(scanTestSource('test("[A:UCI-001] t", { skip: false }, fn);').map((x) => x.id), ["UCI-001"]);
  // The memBanking.test.mjs form (MEM-010, MEM-122): a bare t.skip inside the test body; skipOrFail is not bare.
  const bare = 'knowledgeTest(["UCI-001"], "t", (t) => {\n  if (!fs.existsSync(file)) { t.skip("not available"); return; }\n});\nknowledgeTest(["UCI-002"], "u", (t) => { if (!x) return skipOrFail(t, "missing"); });';
  assert.deepEqual(scanTestSource(bare).map((x) => [x.id, Boolean(x.skips)]), [["UCI-001", true], ["UCI-002", false]]);
  const row = reg(["UCI-001\ttest\tvice\t\t2026-12-03\t"]);
  expectError(repo({ registry: row, testFiles: { "test/knowledge/x.test.mjs": bare } }), /every reference is outside CI \(test\/knowledge\/x.test.mjs: the test calls a bare t.skip\(\)/);
  // Even in the CI VICE step a bare t.skip skips.
  expectError(repo({ registry: row, testFiles: { "test/knowledge/x.test.mjs": bare }, ciViceTests: new Set(["test/knowledge/x.test.mjs"]) }), /the test calls a bare t.skip\(\)/);
});

test("status: a newer failing run contradicts a cited pass row, for every method; evidence ages per target (review cycle 4, findings 2 and 10)", () => {
  const opts = { today: "2026-12-04", staleDays: 180 };
  const reasons = (ctx, o = {}) => computeStatus(ctx, runCheck(ctx).model, { ...opts, ...o }).stale.flatMap((x) => x.reasons);
  const pass = { ...LEDGER_C64U, ts: "2026-12-01T10:00:00Z" };
  // The failed run has other case code (a later change); the same code and build is the flip of review cycle 6, M2.
  const fail = { ...LEDGER_C64U, ts: "2026-12-03T10:00:00Z", verdicts: { "UCI-001": "fail" }, result: "fail", code: { ...CODE, "scripts/hil/knowledge/cases/x.mjs": "4".repeat(40) } };
  // The review's case: UCI-001 cites the pass row of 2026-12-01, the same case fails on 2026-12-03; check and status were silent.
  const ctx = withLedger([pass, fail], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${pass.ts}\t2026-12-01 c64u 1.2.1/1.50\t`]);
  assert.deepEqual(messages(ctx), []);
  assert.ok(reasons(ctx).some((r) => r.startsWith("newer run fails: 2026-12-03T10:00:00Z (c64u")), JSON.stringify(reasons(ctx)));
  assert.ok(reasons(ctx, { deviceInfo: { product: "C64 Ultimate", firmware_version: "1.2.1", git_commit_hash: "3811a3e2", core_version: "1.50", fpga_version: "126" } }).some((r) => /^newer run fails/.test(r)));
  // An older failure, and a failure of another target, are not contradictions.
  assert.deepEqual(reasons(withLedger([{ ...fail, ts: "2026-11-30T10:00:00Z" }, pass], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${pass.ts}\t2026-12-01 c64u 1.2.1/1.50\t`])), []);
  assert.deepEqual(reasons(withLedger([pass, { ...LEDGER_VICE, ts: "2026-12-03T11:00:00Z", verdicts: { "UCI-001": "fail" } }], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${pass.ts}\t2026-12-01 c64u 1.2.1/1.50\t`])), []);
  // A source row whose target fails on a device is listed too.
  assert.ok(reasons(withLedger([fail], ["UCI-001\tsource\tc64u\tsrc:1541U:a.cc:1\t2026-12-03\tc64u inferred from the 1541U base, not measured"])).some((r) => /^newer run fails/.test(r)));
  // Finding 10: an uncited C64U rerun does not refresh the age of U64 evidence; each target is dated by its own cited row.
  const oldU64 = { ...LEDGER_U64, ts: "2026-03-01T10:00:00Z" };
  const newC64u = { ...LEDGER_C64U, ts: "2026-12-02T10:00:00Z" };
  const two = withLedger([oldU64, newC64u], [`UCI-001\tphysical\tu64,c64u\tledger:${oldU64.ts} ; ledger:${newC64u.ts}\t2026-12-02 c64u 1.2.1/1.50\t`]);
  assert.deepEqual(reasons(two), ["checked 2026-03-01T10:00:00Z (u64), older than 180 days"]);
  const uncited = withLedger([oldU64, newC64u], [`UCI-001\tphysical\tu64\tledger:${oldU64.ts}\t2026-03-01 u64 3.15a/1.50\t`]);
  assert.deepEqual(reasons(uncited), ["checked 2026-03-01T10:00:00Z, older than 180 days"]);
  // An uncited newer U64 row is not compared with a device: the cited row is.
  const newerU64 = { ...LEDGER_U64, ts: "2026-12-02T12:00:00Z", firmware: "3.16" };
  const cmp = withLedger([oldU64, newerU64], [`UCI-001\tphysical\tu64\tledger:${oldU64.ts}\t2026-03-01 u64 3.15a/1.50\t`]);
  assert.ok(reasons(cmp, { today: "2026-03-02", deviceInfo: { product: "Ultimate 64 Elite", firmware_version: "3.16", git_commit_hash: "ea0ec5432", core_version: "1.50", fpga_version: "126" } }).includes("firmware evidence 3.15a vs device 3.16"));
});

test("check: src:SIDSOURCE ranges are read in the pinned sidsource package, and the cited Markdown lines hold the cited text (review cycle 4, finding 4)", () => {
  const sources = fs.readFileSync(path.join(REPO, "doc/knowledge/sources.md"), "utf8");
  const pinned = pinnedSidSourceVersion(sources);
  assert.match(pinned ?? "", /^\d+\.\d+\.\d+$/);
  // The reader takes SIDSOURCE from the package only at the pinned version; another version is not read.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sidsource-"));
  fs.mkdirSync(path.join(dir, "data/sound"), { recursive: true });
  fs.writeFileSync(path.join(dir, "data/sound/sidsource.md"), "a\nb\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: pinned }));
  const env = process.env.KNOWLEDGE_SOURCES;
  delete process.env.KNOWLEDGE_SOURCES;
  try {
    assert.equal(localSourceReader(sources, { sidsourceDir: dir })("SIDSOURCE", "data/sound/sidsource.md"), "a\nb\n");
    assert.equal(localSourceReader(sources, { sidsourceDir: dir })("SIDSOURCE", "data/sound/gone.md"), null);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "0.0.1" }));
    assert.equal(localSourceReader(sources, { sidsourceDir: dir })("SIDSOURCE", "data/sound/sidsource.md"), undefined);
  } finally { if (env === undefined) delete process.env.KNOWLEDGE_SOURCES; else process.env.KNOWLEDGE_SOURCES = env; fs.rmSync(dir, { recursive: true, force: true }); }
  // Content anchors: every src:SIDSOURCE code into the specification Markdown names lines of the installed package
  // (node_modules/sidsource, checked to be the pinned version) that hold the text the assertion rests on. The repository copy
  // data/sound/sidsource.md holds the C64 Bridge addendum and has other line numbers (SWV-016 cited 307-313 there).
  const ANCHORS = {
    "data/sound/sidsource.md": {
      "SWV-016": ["lib:kick", "lib:snare", "lib:hat", "lib:bass_pluck", "lib:filter_bass", "lib:lead_pwm", "lib:chip_arp_major", "lib:chip_arp_minor"],
      "SWV-295": ["`effects` maps up to 32 names"],
      "SWV-296": ["## Form", "## Dynamics"],
      "SWV-307": ["| `on_voice` | 1..30 | 3 | With `oscillator`: the voice that plays the samples.", "8-bit samples through the oscillator of one SID voice", "The other voices and the filter are not affected.", "The player switches the display off while it"],
      "SWV-308": ["plays the same 4-bit samples as `volume` in about half the CPU time", "The KERNAL is switched off while the song plays; the display stays on."],
    },
    "data/sound/sidsource-quick.md": {
      "SWV-296": ["## Form and dynamics"],
    },
  };
  const pkg = path.join(REPO, "node_modules/sidsource");
  assert.equal(JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")).version, pinned, "installed sidsource is the pinned version");
  const rows = parseTsv(fs.readFileSync(path.join(REPO, "doc/knowledge/assertions/swv.tsv"), "utf8")).rows;
  for (const [file, anchors] of Object.entries(ANCHORS)) {
    const spec = fs.readFileSync(path.join(pkg, file), "utf8").split("\n");
    const pattern = new RegExp(`src:SIDSOURCE:${file.replaceAll(".", "\\.")}:(\\d+)(?:-(\\d+))?`, "g");
    const cited = rows.flatMap((r) => [...(r.evidence ?? "").matchAll(pattern)].map((m) => ({ id: r.id, a: Number(m[1]), b: Number(m[2] ?? m[1]) })));
    assert.deepEqual([...new Set(cited.map((c) => c.id))].sort(), Object.keys(anchors).sort(), `every Markdown citation of ${file} has an anchor`);
    for (const { id, a, b } of cited) {
      const text = spec.slice(a - 1, b).join("\n");
      for (const anchor of anchors[id]) assert.ok(text.includes(anchor), `${id}: lines ${a}-${b} of the sidsource ${pinned} ${file} do not contain ${anchor}`);
    }
  }
});

test("check: a physical row needs a measurement code, and a ledger: citation needs code provenance held by git (review cycle 4, findings 5 and 7)", () => {
  // UCI-048: physical with source codes only and the note "no ledger row".
  expectError(repo({ registry: reg(["UCI-001\tphysical\tu64\tsrc:1541U:a.cc:1\t2026-11-30 u64 3.15a-reported\t"]) }), /a physical row needs a measurement code/);
  // SMP-009: a plain issue with a C64U checked label; the issue that holds the C64U measurement names the target.
  expectError(repo({ registry: reg(["UCI-001\tphysical\tc64u\tissue:242\t2026-11-30 c64u 1.2.1/1.50\t"]) }), /target c64u has no evidence/);
  assert.deepEqual(messages(repo({ registry: reg(["UCI-001\tphysical\tc64u\tissue:242@c64u\t2026-11-30 c64u 1.2.1/1.50\t"]) })), []);
  // TOOL-726: the checked label names u64 on a date on which no u64 measurement is recorded.
  expectError(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tu64,c64u\tlegacy:2026-11-20 ; ledger:${LEDGER_C64U.ts}\t2026-12-04 u64 3.15a-reported\t`]), /target u64 has no evidence/);
  assert.deepEqual(messages(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tu64,c64u\tlegacy:2026-11-20 ; ledger:${LEDGER_C64U.ts}\t2026-11-20 u64 3.15a-reported\t`])), []);
  // Finding 7: rows of 19:33:50Z..19:42:57Z had verdicts but no code; 22:50:42.448Z names a blob that no commit holds.
  const noCode = { ...LEDGER_C64U, code: undefined };
  expectError(withLedger([noCode], [`UCI-001\tphysical\tc64u\tledger:${noCode.ts}\t2026-12-03 c64u 1.2.1/1.50\t`]), /that ledger row records no code provenance \(code\); cite it as legacy:2026-12-03@2026-12-03T17:10:00Z/);
  const lost = withLedger([LEDGER_C64U], [`UCI-001\tphysical\tc64u\tledger:${LEDGER_C64U.ts}\t2026-12-03 c64u 1.2.1/1.50\t`], { missingBlobs: new Set(["1".repeat(40)]) });
  expectError(lost, /the code of that ledger row is not reachable from HEAD \(scripts\/hil\/knowledge\/run.mjs 11111111\)/);
  assert.deepEqual(messages(withLedger([LEDGER_C64U], [`UCI-001\tphysical\tc64u\tledger:${LEDGER_C64U.ts}\t2026-12-03 c64u 1.2.1/1.50\t`], { missingBlobs: new Set() })), []);
});

test("HIL: a failed check without an ID leaves no pass verdict, and an older row that failed that way cannot be cited (review cycle 4, finding 9)", () => {
  assert.deepEqual(computeVerdicts(["X-001", "X-002"], { checks: [{ ids: ["X-001"], ok: true }, { ids: [], ok: false }, { ids: ["X-002"], ok: false }] }).verdicts, { "X-001": "not-checked", "X-002": "fail" });
  assert.deepEqual(computeVerdicts(["X-001"], { checks: [{ ids: ["X-001"], ok: true }, { ids: [], ok: true }] }).verdicts, { "X-001": "pass" });
  const precondition = { ...LEDGER_C64U, result: "fail", failures: ["program did not start"] };
  expectError(withLedger([precondition], [`UCI-001\tphysical\tc64u\tledger:${precondition.ts}\t2026-12-03 c64u 1.2.1/1.50\t`]), /that run has result "fail" although no ID failed/);
  // A run in which another ID failed can still be cited for an ID that passed.
  const mixed = { ...LEDGER_C64U, assertions: ["UCI-001", "UCI-002"], verdicts: { "UCI-001": "pass", "UCI-002": "fail" }, result: "fail" };
  assert.deepEqual(messages(withLedger([mixed], [`UCI-001\tphysical\tc64u\tledger:${mixed.ts}\t2026-12-03 c64u 1.2.1/1.50\t`])), []);
});

test("HIL verdicts: an ID with both a check and a notApplicable record in one run is flagged (review cycle 4, ultimate F2 class)", () => {
  const both = computeVerdicts(["X-001", "X-002"], { checks: [{ ids: ["X-001"], ok: true }, { ids: ["X-002"], ok: true }], notApplicable: [{ ids: ["X-001"] }] });
  assert.deepEqual(both.conflicting, ["X-001"]);
  // The verdict of a flagged ID is not a pass: a check outweighs notApplicable only by accident of the order.
  assert.equal(both.verdicts["X-001"], "not-checked");
  assert.equal(both.verdicts["X-002"], "pass");
  assert.deepEqual(computeVerdicts(["X-001"], { checks: [{ ids: ["X-001"], ok: false }], notApplicable: [{ ids: ["X-001"] }] }).conflicting, ["X-001"]);
  assert.deepEqual(computeVerdicts(["X-001"], { checks: [{ ids: ["X-001"], ok: true }] }).conflicting, []);
});

test("HIL runner: the code provenance follows modules that device.mjs loads by repository path (review cycle 4, finding 8)", async () => {
  const { dependencyFiles } = await import("../scripts/hil/knowledge/run.mjs");
  const deps = dependencyFiles([path.join(REPO, "scripts/hil/knowledge/cases/uci-off-detection.mjs")]).map((f) => path.relative(REPO, f).split(path.sep).join("/"));
  for (const f of ["scripts/hil/knowledge/device.mjs", "src/vice/process.ts", "src/vice/viceClient.ts", "src/tools/translation/assembler.ts"]) assert.ok(deps.includes(f), `${f} in ${deps.join(", ")}`);
});

test("check: a historical file has served no; emulator targets need evidence; a test: code needs a CI-run test tagged with the ID in its file (review cycle 4, findings 11 and 12)", () => {
  const inv = (rows) => ({ path: "doc/knowledge/inventory.tsv", text: INV_HEADER + rows.join("\n") + "\n" });
  const files = { ...repo().mdFiles, "doc/plans/x.md": "> Historical record (2025-11-01); not active guidance.\n" };
  const rows = ["data/a.md\tknowledge\tresource\tpending\t", "data/b.md\tknowledge\tno\tpending\t"];
  expectError(repo({ mdFiles: files, inventory: inv([...rows, "doc/plans/x.md\tplan\tpackaged\thistorical\t"]) }), /doc\/plans\/x.md: disposition historical, but served "packaged"/);
  assert.deepEqual(messages(repo({ mdFiles: files, inventory: inv([...rows, "doc/plans/x.md\tplan\tno\thistorical\t"]) })), []);
  // DRV-015/DRV-030: a VICE observation extended to `any`.
  const emu = (targets, note = "", code = "see:test/knowledge/x.test.mjs") => withLedger([], [`UCI-001\temulator\t${targets}\t${code}\t2026-12-03\t${note}`], { fileExists: (p) => ["data/a.md", "data/b.md", "test/knowledge/x.test.mjs"].includes(p) });
  expectError(emu("any"), /target any of an emulator row (?:includes c64u, which )?has no evidence/);
  expectError(emu("vice,c64"), /target c64 of an emulator row has no evidence/);
  assert.deepEqual(messages(emu("vice")), []);
  assert.deepEqual(messages(emu("any", "any inferred from the 1541 DOS ROM that true-drive VICE runs, not measured")), []);
  // test: is read as coverage: refused for a file without a test tagged with the ID, or whose tagged tests CI does not run.
  const ctx = emu("vice", "", "test:test/knowledge/x.test.mjs");
  expectError(ctx, /UCI-001: test:test\/knowledge\/x.test.mjs names a file without a test tagged with A:UCI-001; tag a test there or cite see:/);
  const tagged = { ...ctx, testFiles: { ...ctx.testFiles, "test/knowledge/x.test.mjs": 'test("[A:UCI-001] t", f);' } };
  assert.deepEqual(messages(tagged), []);
  const skipped = { ...ctx, testFiles: { ...ctx.testFiles, "test/knowledge/x.test.mjs": 'test("[A:UCI-001] t", (t) => { t.skip(); });' } };
  expectError(skipped, /UCI-001: test:test\/knowledge\/x.test.mjs names a file whose tests tagged with A:UCI-001 CI does not run \(the test calls a bare t.skip\(\)/);
  // see: is a pointer only; the file must exist.
  assert.deepEqual(messages(emu("vice")), []);
  expectError(emu("vice", "", "see:test/knowledge/missing.test.mjs"), /file "test\/knowledge\/missing.test.mjs" does not exist/);
});

test("the CI VICE step list ignores a commented KNOWLEDGE_VICE line and steps that cannot fail (review cycle 4, finding 16)", () => {
  const step = (env, extra = "", run = "node scripts/run-tests.mjs test/b.test.mjs") => [...ciViceTestsFromWorkflow(`      - name: b\n        env:\n${env}\n${extra}        run: ${run}\n`)];
  assert.deepEqual(step('          KNOWLEDGE_VICE: "1"'), ["test/b.test.mjs"]);
  assert.deepEqual(step('          # KNOWLEDGE_VICE: "1"'), []);
  assert.deepEqual(step('          CI: "1"\n          # KNOWLEDGE_VICE: "1"'), []);
  assert.deepEqual(step('          KNOWLEDGE_VICE: "1"', "        continue-on-error: true\n"), []);
  assert.deepEqual(step('          KNOWLEDGE_VICE: "1"', "", "node scripts/run-tests.mjs test/b.test.mjs || true"), []);
  // KNOWLEDGE_VICE outside the env mapping (for example in the run text) does not count.
  assert.deepEqual([...ciViceTestsFromWorkflow('      - name: b\n        run: KNOWLEDGE_VICE: "1" node scripts/run-tests.mjs test/b.test.mjs\n')], []);
});

test("tableRows drops the header row of every table, not only of the first (review cycle 4, finding 15)", () => {
  assert.deepEqual(tableRows("| A | B |\n|---|---|\n| 1 | 2 |\n\ntext\n\n| C |\n|:--|\n| 3 |"), [["1", "2"], ["3"]]);
});

// ---------- review cycle 5 (infra) ----------
test("ledger code blobs count only when reachable from HEAD, not when merely present in the object store (review cycle 5, M1)", () => {
  // A squash merge or a depth-1 clone leaves blobs that HEAD does not reach; `git cat-file` still finds a dangling blob.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "knowledge-reach-"));
  try {
    const g = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();
    g("init", "-q");
    fs.writeFileSync(path.join(dir, "a.txt"), "committed\n");
    g("add", "a.txt");
    g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
    const kept = g("rev-parse", "HEAD:a.txt");
    fs.writeFileSync(path.join(dir, "b.txt"), "only in the object store\n");
    const dangling = g("hash-object", "-w", "b.txt");
    assert.equal(g("cat-file", "-t", dangling), "blob", "the object store holds the blob");
    assert.deepEqual([...gitMissingObjects([kept, dangling], dir)], [dangling]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("check: `any` stands for every concrete target in source, physical and test rows (review cycle 5, M3)", () => {
  const vice = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | abc |\n| `VICE` | vice | y |");
  const row = (method, ev, note = "", checked = "2026-12-03") => repo({ sourcesText: vice, registry: reg([`UCI-001\t${method}\tany\t${ev}\t${checked}\t${note}`]), testFiles: { "test/x.test.mjs": 'test("[A:UCI-001] t", f);' } });
  // SID-026: VICE reSID source alone does not show what a C64, a C64U or a U64 does.
  expectError(row("source", "src:VICE:src/resid/sid.cc:205-310"), /target any has no evidence: any stands for c64, c64u, u64, u64e2, u2, vice/);
  assert.deepEqual(messages(row("source", "src:VICE:src/resid/sid.cc:205-310", "any inferred from the reSID model in VICE, not measured")), []);
  // Review cycle 6, M3 and m5: a source row needs a src: or git: code, and its `any` includes c64u whatever ref: codes it has.
  expectError(row("source", "ref:PRG:p.1"), /method source needs a src: or git: code/);
  expectError(row("source", "src:VICE:src/resid/sid.cc:205-310 ; ref:PRG:p.1"), /target any includes c64u, which has no evidence/);
  assert.deepEqual(messages(row("source", "src:VICE:src/resid/sid.cc:205-310 ; ref:PRG:p.1", "c64u inferred from the SID chip, not measured")), []);
  // A test row of `any` includes c64u, which a ROM or a publication does not cover.
  expectError(row("test", "ref:PRG:p.1"), /target any includes c64u, which has no evidence/);
  assert.deepEqual(messages(row("test", "ref:PRG:p.1", "c64u inferred from the C64 ROM, not measured")), []);
  assert.deepEqual(messages(row("test", "ref:PRG:p.1", "any inferred from the file format, not measured")), []);
  // A physical row of `any` measured on one device.
  const phys = withLedger([LEDGER_C64U], [`UCI-001\tphysical\tany\tledger:${LEDGER_C64U.ts}\t2026-12-03 c64u 1.2.1/1.50\t`]);
  expectError(phys, /target any has no evidence/);
});

test("check: ledger code provenance names the case and the runner, matches its revision and its case's IDs (review cycle 5, M4)", () => {
  // The review's forged row: README.md as the only code, a case that does not exist.
  assert.match(codeProvenanceProblem({ ts: "t", case: "hil:knowledge/does-not-exist", code: { "README.md": "a".repeat(40) } }), /does not name scripts\/hil\/knowledge\/cases\/does-not-exist.mjs, scripts\/hil\/knowledge\/run.mjs, scripts\/hil\/knowledge\/verdicts.mjs/);
  assert.match(codeProvenanceProblem({ ts: "t", code: CODE }), /names no case/);
  assert.equal(codeProvenanceProblem({ ts: "t", ...PROV, assertions: ["UCI-001"] }, { mismatch: [], caseIds: ["UCI-001"] }), "");
  assert.match(codeProvenanceProblem({ ts: "t", ...PROV, dirty: false, revision: "abc1234" }, { mismatch: ["scripts/hil/knowledge/run.mjs"], caseIds: null }), /dirty false, but its blob of scripts\/hil\/knowledge\/run.mjs is not the one at revision abc1234/);
  assert.match(codeProvenanceProblem({ ts: "t", ...PROV, assertions: ["UCI-001", "UCI-002"] }, { mismatch: [], caseIds: ["UCI-001"] }), /assertions of that ledger row differ/);
  const forged = withLedger([{ ...LEDGER_C64U, case: "hil:knowledge/does-not-exist", code: { "README.md": "a".repeat(40) } }], [`UCI-001\tphysical\tc64u\tledger:${LEDGER_C64U.ts}\t2026-12-03 c64u 1.2.1/1.50\t`]);
  expectError(forged, /the code of that ledger row does not name/);
  // ledgerCodeFacts reads the repository: the blobs of HEAD and the IDs of the case file at its blob.
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
  const blob = (f) => execFileSync("git", ["rev-parse", `HEAD:${f}`], { cwd: REPO, encoding: "utf8" }).trim();
  const caseText = execFileSync("git", ["show", "HEAD:scripts/hil/knowledge/cases/uci-basics.mjs"], { cwd: REPO, encoding: "utf8" });
  const ids = caseAssertionIds(caseText);
  const code = Object.fromEntries(["scripts/hil/knowledge/cases/uci-basics.mjs", "scripts/hil/knowledge/run.mjs", "scripts/hil/knowledge/verdicts.mjs"].map((f) => [f, blob(f)]));
  const real = { ts: "r", case: "hil:knowledge/uci-basics", code, revision: head, dirty: false, assertions: ids };
  const facts = ledgerCodeFacts([real, { ...real, ts: "w", code: { ...code, "scripts/hil/knowledge/run.mjs": blob("README.md") } }]);
  assert.deepEqual(facts.get("r"), { mismatch: [], caseIds: ids });
  assert.equal(codeProvenanceProblem(real, facts.get("r")), "");
  assert.deepEqual(facts.get("w").mismatch, ["scripts/hil/knowledge/run.mjs"]);
  assert.match(codeProvenanceProblem({ ...real, assertions: [...ids, "UCI-999"] }, facts.get("r")), /differ from those of scripts\/hil\/knowledge\/cases\/uci-basics.mjs/);
});

test("HIL runner: a timed-out case ends the run, so it cannot disturb a later case (review cycle 5, M5)", async () => {
  const { runTarget } = await import("../scripts/hil/knowledge/run.mjs");
  const outRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "knowledge-run-"));
  const ran = [];
  const backend = { info: { product: "VICE x64sc", firmware_version: "3.10" }, async snapshot() { return {}; }, async close() {} };
  const hang = { name: "hang", assertions: ["X-001"], timeoutMs: 30, run: (ctx) => { ran.push("hang"); ctx.check("X-001 ok", true, "", ["X-001"]); return new Promise(() => {}); } };
  const later = { name: "later", assertions: ["X-002"], run: async (ctx) => { ran.push("later"); ctx.check("X-002 ok", true, "", ["X-002"]); } };
  const log = console.log, err = console.error;
  console.log = () => {}; console.error = () => {};
  try {
    const failed = await runTarget("vice", [hang, later], { ledger: false, repeat: 2 }, { backend, outRoot });
    assert.deepEqual(ran, ["hang"], "neither the repetition nor the next case ran");
    assert.ok(failed >= 1);
    const row = JSON.parse(fs.readFileSync(path.join(fs.readdirSync(path.join(outRoot, "vice")).map((d) => path.join(outRoot, "vice", d))[0], "hang-1", "ledger-row.json"), "utf8"));
    assert.equal(row.result, "error");
    assert.equal(row.verdicts["X-001"], "not-checked");
  } finally { console.log = log; console.error = err; fs.rmSync(outRoot, { recursive: true, force: true }); }
});

test("BRIDGE src: ranges are read in the working tree, in CI too (review cycle 5, M6)", () => {
  const env = process.env.KNOWLEDGE_SOURCES;
  delete process.env.KNOWLEDGE_SOURCES;
  try {
    const read = localSourceReader("");
    assert.equal(read("BRIDGE", "src/testing/inputTape.ts"), fs.readFileSync(path.join(REPO, "src/testing/inputTape.ts"), "utf8"));
    assert.equal(read("BRIDGE", "src/testing/missing.ts"), null);
    const rows = [{ file: "doc/knowledge/assertions/gdev.tsv", row: { id: "GDEV-587", method: "test", evidence: "src:BRIDGE:src/testing/inputTape.ts:11-47", _line: 2 } }];
    const lines = read("BRIDGE", "src/testing/inputTape.ts").split("\n").length - 1;
    assert.match(checkSourceRanges(rows, read)[0]?.message ?? "", new RegExp(`lines 11-47 are not a range inside src/testing/inputTape.ts \\(${lines} lines in BRIDGE\\)`));
    rows[0].row.evidence = `src:BRIDGE:src/testing/inputTape.ts:11-${lines}`;
    assert.deepEqual(checkSourceRanges(rows, read), []);
  } finally { if (env === undefined) delete process.env.KNOWLEDGE_SOURCES; else process.env.KNOWLEDGE_SOURCES = env; }
});

test("ledger: a git_commit_hash recorded at run time cannot be rewritten in place (review cycle 5, m1)", () => {
  const base = [{ ts: "a", verdicts: { "X-001": "pass" }, git_commit_hash: "3811a3e2" }];
  assert.deepEqual(ledgerAppendOnly(base, [{ ...base[0], git_commit_hash: "ea0ec5432", git_commit_hash_source: "corrected" }]), ["row 1 (ts a): field git_commit_hash cannot be corrected in place (only an empty git_commit_hash, and assertions on a row without verdicts); append a new row that names this one"]);
  for (const empty of [{ ts: "a", verdicts: { "X-001": "pass" } }, { ts: "a", verdicts: { "X-001": "pass" }, git_commit_hash: "" }]) {
    assert.deepEqual(ledgerAppendOnly([empty], [{ ...empty, git_commit_hash: "3811a3e2", git_commit_hash_source: "reported by /v1/info in the same session" }]), []);
  }
});

test("check: version labels and the core in checked match the cited ledger rows of that target (review cycle 5, m2)", () => {
  const src = SOURCES.replace("| `c64u@1.2.1` | C64U | release, `git_commit_hash` `3811a3e2` |", "| `c64u@1.2.1` | C64U | release, `git_commit_hash` `3811a3e2` |\n| `c64u@1.1.0` | C64U | release |");
  const row = (targets, checked) => withLedger([LEDGER_C64U], [`UCI-001\tphysical\t${targets}\tledger:${LEDGER_C64U.ts}\t${checked}\t`], { sourcesText: src });
  assert.deepEqual(messages(row("c64u@1.2.1", "2026-12-03 c64u 1.2.1/1.50")), []);
  expectError(row("c64u", "2026-12-03 c64u 1.1.0/1.50"), /checked names c64u firmware 1.1.0 core 1.50, but no cited ledger row of c64u recorded that firmware and core \(1.2.1\/1.50\)/);
  expectError(row("c64u", "2026-12-03 c64u 1.2.1/1.49"), /checked names c64u firmware 1.2.1 core 1.49/);
  expectError(row("c64u@1.1.0", "2026-12-03 c64u 1.2.1/1.50"), /targets names c64u firmware 1.1.0, but no cited ledger row/);
  // u64@master names a line of development, not a reported version.
  const u64 = withLedger([LEDGER_U64], [`UCI-001\tphysical\tu64@master\tledger:${LEDGER_U64.ts}\t2026-12-03 u64 ea0ec543/1.50\t`], { sourcesText: SOURCES.replace("| `u64@3.15a` | U64 | release |", "| `u64@3.15a` | U64 | release |\n| `u64@master` | U64 | master |") });
  assert.deepEqual(messages(u64), []);
});

test("HIL runner: the code provenance includes data files a case reads by a repository path literal (review cycle 5, m3)", async () => {
  const { dependencyFiles } = await import("../scripts/hil/knowledge/run.mjs");
  const deps = dependencyFiles([path.join(REPO, "scripts/hil/knowledge/cases/vic-cia-hw.mjs")]).map((f) => path.relative(REPO, f).split(path.sep).join("/"));
  assert.ok(deps.includes("test/fixtures/knowledge/vic-io/vice-3.10-vic-cia.json"), deps.join(", "));
});

test("HIL runner: the code provenance records code, not the data files that code reads, so an appended ledger row does not make the next run dirty", async () => {
  const { dependencyFiles } = await import("../scripts/hil/knowledge/run.mjs");
  const rel = (files) => files.map((f) => path.relative(REPO, f).split(path.sep).join("/"));
  // run.mjs imports scripts/knowledge.mjs, which reads evidence/ledger.jsonl, doc/knowledge/inventory.tsv and the CI workflow
  // by repository path literals. Those are data of the checker, not code of the case run.
  const deps = rel(dependencyFiles([path.join(REPO, "scripts/hil/knowledge/cases/detection.mjs"), path.join(REPO, "scripts/hil/knowledge/run.mjs"), path.join(REPO, "src/tools/translation/assembler.ts")]));
  assert.ok(deps.includes("scripts/knowledge.mjs"), deps.join(", "));
  for (const f of ["evidence/ledger.jsonl", "doc/knowledge/inventory.tsv", ".github/workflows/build-and-test.yaml"]) assert.ok(!deps.includes(f), `${f} is not code: ${deps.join(", ")}`);
  assert.deepEqual(deps.filter((f) => !/\.(mjs|js|cjs|ts)$/.test(f)), []);
  // A module outside the case files that reads a data file by a path literal records only its code.
  const dir = fs.mkdtempSync(path.join(REPO, ".scratch-deps-"));
  try {
    const relDir = path.relative(REPO, dir).split(path.sep).join("/");
    fs.writeFileSync(path.join(dir, "data.json"), "{}");
    fs.writeFileSync(path.join(dir, "a.mjs"), `const x = path.join(REPO, "${relDir}/data.json");\nconst y = path.join(REPO, "${relDir}/m.mjs");`);
    fs.writeFileSync(path.join(dir, "m.mjs"), "");
    assert.deepEqual(rel(dependencyFiles([path.join(dir, "a.mjs")])).map((f) => path.basename(f)), ["a.mjs", "m.mjs"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HIL builds: whether a device build contains a 1541ultimate commit, from the clone, else the case's list, else unknown", async () => {
  const { buildContains } = await import("../scripts/hil/knowledge/builds.mjs");
  // Fake clone: commits a (bb4d0eddc), b (contains a), c (does not contain a). Exit status 0 = yes, 1 = no.
  const commits = new Set(["bb4d0eddc", "bbbbbbbbb", "ccccccccc"]);
  const git = (repo, args) => {
    if (args[0] === "cat-file") return commits.has(args[2].replace("^{commit}", "")) ? 0 : 128;
    if (args[0] === "merge-base") return args[3] === "bbbbbbbbb" ? 0 : 1;
    return 128;
  };
  assert.equal(buildContains("bbbbbbbbb", "bb4d0eddc", { git, repo: "/r" }).contains, true);
  assert.equal(buildContains("ccccccccc", "bb4d0eddc", { git, repo: "/r" }).contains, false);
  // A build the clone does not hold: the list decides, by prefix in either direction; without an entry it is unknown.
  assert.equal(buildContains("ea0ec5432", "bb4d0eddc", { git, repo: "/r", known: { ea0ec543: false } }).contains, false);
  assert.equal(buildContains("bc1e47f85", "bb4d0eddc", { git, repo: "/r", known: { bc1e47f854c8: true } }).contains, true);
  assert.equal(buildContains("3811a3e2", "bb4d0eddc", { git, repo: "/r", known: { ea0ec543: false } }).contains, null);
  assert.equal(buildContains("", "bb4d0eddc", { git, repo: "/r" }).contains, null);
  assert.match(buildContains(undefined, "bb4d0eddc", { git, repo: "/r" }).how, /reports no git_commit_hash/);
});

test("check: a note names only cited ledger rows, or marks an older row as not cited (review cycle 5, m4)", () => {
  const older = { ...LEDGER_C64U, ts: "2026-12-02T10:00:00.000Z" };
  const row = (note) => withLedger([LEDGER_C64U, older], [`UCI-001\tphysical\tc64u\tledger:${LEDGER_C64U.ts}\t2026-12-03 c64u 1.2.1/1.50\t${note}`]);
  expectError(row("C64U 1.2.1 measured by HIL x 2026-12-02T10:00:00.000Z"), /the note names ledger row\(s\) 2026-12-02T10:00:00.000Z, which the evidence does not cite/);
  assert.deepEqual(messages(row("C64U 1.2.1 measured by HIL x 2026-12-03T17:10:00Z")), []);
  assert.deepEqual(messages(row("earlier run 2026-12-02T10:00:00.000Z (history, not cited)")), []);
});

test("scanTestSource and the workflow parser: describe titles, option variables, early returns and docker env (review cycle 5, m7)", () => {
  // A describe title does not count: its tests may be skipped.
  assert.deepEqual(scanTestSource('describe("[A:UCI-001] group", () => {\n  test.skip("t", fn);\n});'), []);
  // Options passed as a variable can hold skip: true.
  assert.deepEqual(scanTestSource('const opts = { skip: true };\ntest("[A:UCI-001] t", opts, fn);\ntest("[A:UCI-002] u", fn);').map((x) => x.id), ["UCI-002"]);
  // An early return without a gate helper passes without the oracle; with gateRom it fails under KNOWLEDGE_VICE=1.
  const early = scanTestSource('knowledgeTest(["UCI-001"], "t", () => {\n  const dir = findRomDir();\n  if (!dir) return;\n});\nknowledgeTest(["UCI-002"], "u", (t) => {\n  const file = gateRom(t);\n  if (!file) return;\n});');
  assert.deepEqual(early.map((x) => [x.id, Boolean(x.skips)]), [["UCI-001", true], ["UCI-002", false]]);
  // A quote inside a regular expression literal does not end the test body early (basicVice.test.mjs: /\?UNDEF'D/).
  const regex = scanTestSource('knowledgeTest(["UCI-001"], "t", () => {\n  assert.match(x, /UNDEF\'D/);\n});\nafter(() => {\n  if (!s) return;\n});');
  assert.deepEqual(regex.map((x) => [x.id, Boolean(x.skips)]), [["UCI-001", false]]);
  // docker run without -e KNOWLEDGE_VICE: the experiments run in auto mode inside the container and skip.
  const step = (run) => [...ciViceTestsFromWorkflow(`      - name: b\n        env:\n          KNOWLEDGE_VICE: "1"\n        run: ${run}\n`)];
  assert.deepEqual(step('docker run --rm -e CI "$IMAGE" node scripts/run-tests.mjs test/b.test.mjs'), []);
  assert.deepEqual(step('docker run --rm -e CI -e KNOWLEDGE_VICE "$IMAGE" node scripts/run-tests.mjs test/b.test.mjs'), ["test/b.test.mjs"]);
  assert.deepEqual(step('docker run --rm --env KNOWLEDGE_VICE=1 "$IMAGE" node scripts/run-tests.mjs test/b.test.mjs'), ["test/b.test.mjs"]);
});

test("knowledgeVice: the required VICE version comes from sources.md, and another version fails under KNOWLEDGE_VICE=1 (review cycle 5, m8)", () => {
  const env = process.env.KNOWLEDGE_VICE_MIN;
  delete process.env.KNOWLEDGE_VICE_MIN;
  try {
    assert.equal(requiredViceVersion(), "3.11");
    assert.equal(requiredViceVersion("| `VICE` | VICE 3.12 release source, `vice-3.12.tar.gz` | SHA-256 `x` |"), "3.12");
    assert.throws(() => requiredViceVersion("| `VICE` | an emulator | x |"), /no `VICE` row that names a release/);
    assert.match(viceVersionProblem({ version: "3.10", binary: "x64sc" }, "require"), /VICE 3\.10; the registry names VICE 3\.11/);
    assert.equal(viceVersionProblem({ version: "3.11.0.0", binary: "x64sc" }, "require"), "");
    assert.equal(viceVersionProblem({ version: "3.10", binary: "x64sc" }, "auto"), "");
  } finally { if (env !== undefined) process.env.KNOWLEDGE_VICE_MIN = env; }
});

test("check: `any` in a source row is treated as the explicit list, so c64u needs an observation or a note (review cycle 6, M3)", () => {
  const vice = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | abc |\n| `VICE` | vice | y |");
  const row = (targets, ev, note = "") => repo({ sourcesText: vice, registry: reg([`UCI-001\tsource\t${targets}\t${ev}\t2026-12-03\t${note}`]) });
  // The review's three rows: the explicit list failed, `any` with the same ref: passed, and so did `any` with an unrelated rom: code.
  expectError(row("c64,c64u,u64,u64e2,u2,vice", "src:VICE:a.c:1 ; ref:PRG:p.158"), /target c64u has no evidence/);
  expectError(row("any", "src:VICE:a.c:1 ; ref:PRG:p.158"), /target any includes c64u, which has no evidence/);
  expectError(row("any", "src:VICE:a.c:1 ; rom:KERNAL-03:$FFD2"), /target any includes c64u, which has no evidence/);
  // Either inference note covers it; an observation of c64u does too.
  assert.deepEqual(messages(row("any", "src:VICE:a.c:1 ; ref:PRG:p.158", "c64u inferred from the C64 hardware, not measured")), []);
  assert.deepEqual(messages(row("any", "src:VICE:a.c:1", "any inferred from the file format, not measured")), []);
  assert.deepEqual(messages(row("any", "src:VICE:a.c:1 ; ref:PRG:p.158 ; issue:7@c64u")), []);
});

test("check: the method names the kind of evidence: reference a ref:, source a src: or git:, rom a rom: code (review cycle 6, m5)", () => {
  const row = (method, ev, targets = "u64") => repo({ registry: reg([`UCI-001\t${method}\t${targets}\t${ev}\t2026-12-03\t`]) });
  expectError(row("reference", "legacy:2026-12-03"), /method reference needs a ref:/);
  expectError(row("reference", "rom:KERNAL-03:$FF48"), /method reference needs a ref:/);
  assert.deepEqual(messages(row("reference", "ref:PRG:p.1")), []);
  expectError(row("source", "ref:PRG:p.1 ; issue:238"), /method source needs a src: or git: code/);
  assert.deepEqual(messages(row("source", "git:1541U:abcdef1")), []);
  expectError(row("rom", "ref:PRG:p.1", "c64"), /method rom needs a rom:/);
  assert.deepEqual(messages(row("rom", "rom:KERNAL-03:$FF48", "c64")), []);
});

test("check: a plain legacy:<date> covers the checked target only when a record of that target exists (review cycle 6, m6)", () => {
  const u64e2 = "UCI-001\tphysical\tu64e2\tlegacy:2026-11-29\t2026-11-29 u64e2 3.15a\t";
  const sources = SOURCES.replace("| `u64@3.15a` | U64 | release |", "| `u64@3.15a` | U64 | release |\n| `u64e2@3.15a` | U64E2 | release |");
  // The review's row: no U64E2 was ever recorded, yet the label and the date in the row covered it.
  expectError(withLedger([], [u64e2], { sourcesText: sources }), /target u64e2 has no evidence/);
  // A recorded device (a result file or a ledger row of that target, of any date) is covered.
  assert.deepEqual(messages(withLedger([], [u64e2], { sourcesText: sources, deviceRecords: new Set(["u64e2@2026-10-01"]) })), []);
  assert.deepEqual(messages(withLedger([{ ...LEDGER_U64, product: "Ultimate 64-II", ts: "2026-10-01T10:00:00Z" }], [u64e2], { sourcesText: sources, deviceRecords: new Set() })), []);
});

test("check and status: a failed run with the same code and build as a cited pass row is named in the note (review cycle 6, M2)", () => {
  const pass = { ...LEDGER_C64U, ts: "2026-12-04T11:55:00Z" };
  const fail = { ...LEDGER_C64U, ts: "2026-12-04T11:51:00Z", verdicts: { "UCI-001": "fail" }, result: "fail" };
  const row = (note = "", rows = [pass, fail]) => withLedger(rows, [`UCI-001\tphysical\tc64u@1.2.1\tledger:${pass.ts}\t2026-12-04 c64u 1.2.1/1.50\t${note}`]);
  // The review's case: the earlier failure of identical code on the identical build was not reported by check or status.
  expectError(row(), /ledger row 2026-12-04T11:51:00Z \(c64u, hil:knowledge\/x\) failed for UCI-001 with the same code and build as the cited pass row 2026-12-04T11:55:00Z/);
  const ctx = row();
  assert.ok(computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-04" }).stale.flatMap((x) => x.reasons).some((r) => /^run 2026-12-04T11:51:00Z .* same code and build/.test(r)));
  // Named in the note with its cause: accepted by the check; status keeps listing it (review cycle 7, finding 1).
  const named = row(`failed run ${fail.ts} (not cited): the scratch directory was missing`);
  assert.deepEqual(messages(named), []);
  assert.deepEqual(computeStatus(named, runCheck(named).model, { today: "2026-12-04" }).stale.flatMap((x) => x.reasons).map((r) => /the note names it/.test(r)), [true]);
  // Other code, another build or another target is not the same run.
  assert.deepEqual(messages(row("", [pass, { ...fail, code: { ...CODE, "scripts/hil/knowledge/run.mjs": "5".repeat(40) } }])), []);
  assert.deepEqual(messages(row("", [pass, { ...fail, git_commit_hash: "aaaaaaaa" }])), []);
  assert.deepEqual(messages(row("", [pass, { ...fail, product: "Ultimate 64 Elite" }])), []);
});

test("status: a failing run counts only on a build that the target label names; a run named in the note is not listed (review cycle 6, m10)", () => {
  const reasons = (ctx) => computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-04" }).stale.flatMap((x) => x.reasons);
  const u2pass = { ...LEDGER_U64, product: "Ultimate II+L", firmware: "3.15a", git_commit_hash: "bc1e47f85", ts: "2026-12-04T11:49:00Z" };
  const u64fail = { ...LEDGER_U64, ts: "2026-12-04T11:07:00Z", verdicts: { "UCI-001": "fail" }, result: "fail", code: { ...CODE, "scripts/hil/knowledge/cases/x.mjs": "6".repeat(40) } };
  const sources = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | `8094c1661e492b82603607576c771bbf354ca039` |") + "\n| `u64@master` | U64 | master |\n| `u2@bc1e47f8` | U2 | build |";
  const row = (targets, note = "") => withLedger([u2pass, u64fail], [`UCI-001\tphysical\t${targets}\tledger:${u2pass.ts} ; src:1541U:a.cc:1\t2026-12-04 u2 3.15a\t${note}`], { sourcesText: sources });
  // NET-065: targets u64@master,u2@bc1e47f8; the failing U64 run is of build ea0ec5432, which is not master.
  assert.ok(!reasons(row("u64@master,u2@bc1e47f8")).some((r) => /newer run fails/.test(r)), JSON.stringify(reasons(row("u64@master,u2@bc1e47f8"))));
  // The same run counts for an unlabelled u64 target and for the label of its build.
  assert.ok(reasons(row("u64,u2@bc1e47f8")).some((r) => /^newer run fails: 2026-12-04T11:07:00Z \(u64/.test(r)));
  assert.ok(reasons(row("u64@ea0ec543,u2@bc1e47f8")).some((r) => /^newer run fails: 2026-12-04T11:07:00Z \(u64/.test(r)));
  // A run that the note names is not listed.
  assert.ok(!reasons(row("u64,u2@bc1e47f8", "ledger row 2026-12-04T11:07:00Z (history, not cited) failed an earlier check")).some((r) => /newer run fails/.test(r)));
});

test("check: checked is not older than a cited ledger row (of the checked target for a physical row) (review cycle 6, m11)", () => {
  const newer = { ...LEDGER_C64U, ts: "2026-12-04T11:42:00Z" };
  expectError(withLedger([newer], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${newer.ts}\t2026-12-03 c64u 1.2.1/1.50\t`]), /checked 2026-12-03 is older than the cited ledger row 2026-12-04T11:42:00Z of c64u/);
  assert.deepEqual(messages(withLedger([newer], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${newer.ts}\t2026-12-04 c64u 1.2.1/1.50\t`])), []);
  expectError(withLedger([newer], [`UCI-001\tsource\tc64u\tsrc:1541U:a.cc:1 ; ledger:${newer.ts}\t2026-12-03\t`]), /checked 2026-12-03 is older than the cited ledger row 2026-12-04T11:42:00Z;/);
  // A newer row of another target does not date the checked target of a physical row.
  const u64 = { ...LEDGER_U64, ts: "2026-12-04T12:00:00Z" };
  assert.deepEqual(messages(withLedger([LEDGER_C64U, u64], [`UCI-001\tphysical\tc64u@1.2.1,u64\tledger:${LEDGER_C64U.ts} ; ledger:${u64.ts}\t2026-12-03 c64u 1.2.1/1.50\t`])), []);
});

test("check: git:<commit>..<ref> codes are checked for existence and containment in the local clone (review cycle 6, m9)", () => {
  const rows = [{ file: "doc/knowledge/assertions/uci.tsv", row: { id: "UCI-001", method: "physical", evidence: "git:1541U:aaaaaaa..v3.15a ; git:1541U:bbbbbbb ; git:VICE:ccccccc", _line: 2 } }];
  const facts = { aaaaaaa: { "v3.15a": false }, bbbbbbb: null };
  const contains = (source, commit, ref) => (source === "VICE" ? undefined : facts[commit] === null ? `commit ${commit} does not exist in ${source}` : ref ? facts[commit][ref] : true);
  assert.deepEqual(checkGitCodes(rows, contains).map((e) => e.message), [
    'UCI-001: evidence "git:1541U:aaaaaaa..v3.15a": commit aaaaaaa is not contained in v3.15a (1541U)',
    'UCI-001: evidence "git:1541U:bbbbbbb": commit bbbbbbb does not exist in 1541U',
  ]);
  facts.aaaaaaa["v3.15a"] = true; facts.bbbbbbb = {};
  assert.deepEqual(checkGitCodes(rows, contains), []);
  // Against the real clone, where present: e041c0c46 is not in v3.15a, 8596576fc is.
  const real = localGitContains();
  if (real === undefined) return assert.ok(true, "no local 1541ultimate clone; the in-memory cases above cover the check");
  assert.equal(real("1541U", "e041c0c46", "v3.15a"), false);
  assert.equal(real("1541U", "8596576fc", "v3.15a"), true);
  assert.match(String(real("1541U", "0000000", undefined)), /does not exist/);
});

test("the CI VICE step list ignores a skipped job or step and a job that may fail (review cycle 6, m7)", () => {
  const workflow = fs.readFileSync(path.join(REPO, ".github/workflows/build-and-test.yaml"), "utf8");
  const n = (y) => ciViceTestsFromWorkflow(y).size;
  // The list joins the VICE steps of all jobs. The conditions are tested on the knowledge-vice job alone.
  const tools = "  tools-vice:\n";
  assert.ok(workflow.includes(tools));
  const yaml = workflow.slice(0, workflow.indexOf(tools));
  assert.ok(n(yaml) >= 13);
  assert.ok(n(workflow) > n(yaml));
  assert.equal(n(workflow.replace(tools, `${tools}    if: false\n`)), n(yaml));
  const job = "  knowledge-vice:\n", step = "      - name: Run knowledge VICE experiments\n";
  assert.ok(yaml.includes(job) && yaml.includes(step));
  assert.equal(n(yaml.replace(job, `${job}    if: false\n`)), 0);
  assert.equal(n(yaml.replace(job, `${job}    if: github.event_name == 'push'\n`)), 0);
  assert.equal(n(yaml.replace(job, `${job}    continue-on-error: true\n`)), 0);
  assert.equal(n(yaml.replace(step, `${step}        if: false\n`)), 0);
  // Always-true conditions keep the list.
  assert.equal(n(yaml.replace(job, `${job}    if: \${{ always() }}\n`)), n(yaml));
  assert.equal(n(yaml.replace(step, `${step}        if: success()\n`)), n(yaml));
  assert.equal(n(yaml.replace(job, `${job}    continue-on-error: false\n`)), n(yaml));
});

// ---------- review cycle 7, infra ----------
test("status: a flip named in the note stays listed, and a cited pass of a case file other than HEAD's is listed (review cycle 7, finding 1)", () => {
  const pass = { ...LEDGER_C64U, ts: "2026-12-04T11:55:00Z" };
  const fail = { ...LEDGER_C64U, ts: "2026-12-04T11:51:00Z", verdicts: { "UCI-001": "fail" }, result: "fail" };
  const row = (note, over = {}) => withLedger([pass, fail], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${pass.ts}\t2026-12-04 c64u 1.2.1/1.50\t${note}`], over);
  const reasons = (ctx) => computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-04" }).stale.flatMap((x) => x.reasons);
  // The note satisfies the check, but the cited pass ran the code that failed (SMP-033, UCI-059 were absent from status).
  const named = row(`failed run ${fail.ts} (not cited): two devices answered`);
  assert.deepEqual(messages(named), []);
  assert.ok(reasons(named).some((r) => /^run 2026-12-04T11:51:00Z .* the note names it, but the cited pass ran the code that failed/.test(r)), JSON.stringify(reasons(named)));
  // A pass of other code (the fixed case) ends the listing.
  const fixed = { ...pass, code: { ...CODE, "scripts/hil/knowledge/cases/x.mjs": "7".repeat(40) } };
  const after = withLedger([fixed, fail], [`UCI-001\tphysical\tc64u@1.2.1\tledger:${fixed.ts}\t2026-12-04 c64u 1.2.1/1.50\tfailed run ${fail.ts} (not cited): two devices answered`]);
  assert.deepEqual(reasons(after), []);
  // The case file at HEAD differs from the blob that the cited pass ran.
  const head = (blob) => new Map([["scripts/hil/knowledge/cases/x.mjs", blob]]);
  assert.ok(reasons({ ...after, hilCaseBlobs: head("8".repeat(40)) }).some((r) => /^cited pass 2026-12-04T11:55:00Z \(c64u, hil:knowledge\/x\) ran scripts\/hil\/knowledge\/cases\/x\.mjs at blob 77777777, HEAD has 88888888/.test(r)));
  assert.deepEqual(reasons({ ...after, hilCaseBlobs: head("7".repeat(40)) }), []);
});

test("check: legacy:<date>@<ts> names only a row without a citable verdict for the ID; status lists a c64u observed only in an issue (review cycle 7, finding 2)", () => {
  const legacy = (lrow, id = "UCI-001", targets = "c64u@1.2.1") => withLedger([lrow], [`${id}\tphysical\t${targets}\tlegacy:2026-12-03@${lrow.ts}\t2026-12-03 c64u 1.2.1/1.50\t`], id === "UCI-001" ? {} : { mdFiles: { "data/a.md": `Fact one. <!-- A:${id} -->\nSee c64://ultimate/uci and [b](b.md).\n`, "data/b.md": "b\n" } });
  // The probe of the review: a failed, configuration-changed run passed as evidence of a physical c64u row.
  expectError(legacy({ ...LEDGER_C64U, verdicts: { "UCI-001": "fail" }, result: "fail", configDiffers: ["x"] }), /the verdict of that ledger row for UCI-001 is "fail", so it records no observation/);
  expectError(legacy({ ...LEDGER_C64U, verdicts: { "UCI-001": "fail" }, result: "fail" }, "UCI-001b"), /the verdict of that ledger row for UCI-001 is "fail"/);
  expectError(legacy({ ...LEDGER_C64U, verdicts: undefined, configDiffers: ["x"] }), /the configuration differed after that run/);
  expectError(legacy({ ...LEDGER_C64U, verdicts: undefined, result: "error" }), /that run ended with an error/);
  // A citable pass is cited as ledger:.
  expectError(legacy(LEDGER_C64U), /has a citable pass verdict for UCI-001; cite it as ledger:2026-12-03T17:10:00Z/);
  // A row without verdicts, the case the form is for, is accepted.
  assert.deepEqual(messages(legacy({ ...LEDGER_C64U, verdicts: undefined })), []);
  // Status: a source row whose only c64u observation is an issue report.
  const ctx = repo({ registry: reg(["UCI-001\tsource\tu64,c64u\tsrc:1541U:a.cc:1 ; issue:7@c64u\t2026-12-03\t"]) });
  assert.deepEqual(messages(ctx), []);
  assert.deepEqual(computeStatus(ctx, runCheck(ctx).model, { today: "2026-12-04" }).stale.flatMap((x) => x.reasons), ["c64u is observed only in an issue report (an issue report is not a ledger row); re-measure and record a ledger row"]);
});

test("check: a version label in checked does not stand for a recorded development build (review cycle 7, finding 3)", () => {
  const sources = SOURCES.replace("| `c64u@1.2.1` | C64U | release, `git_commit_hash` `3811a3e2` |", "| `c64u@1.2.1` | C64U | release, `git_commit_hash` `3811a3e2` |") + "\n| `u2@3.15a` | U2 | release, not measured |\n| `u2@bc1e47f8` | U2 | build |";
  const u2 = { ...LEDGER_U64, product: "Ultimate II+L", firmware: "3.15a", git_commit_hash: "bc1e47f85", core: undefined, ts: "2026-12-04T11:55:02Z" };
  const row = (checked, lrow = u2, targets = "u2@bc1e47f8") => withLedger([lrow], [`UCI-001\tphysical\t${targets}\tledger:${lrow.ts}\t${checked}\t`], { sourcesText: sources });
  // SMP-033, NET-065, REST-135: the release label for a measurement of build bc1e47f85.
  expectError(row("2026-12-04 u2 3.15a"), /checked names u2 firmware 3.15a, a version string, but the cited ledger row\(s\) of u2 recorded build bc1e47f85/);
  assert.deepEqual(messages(row("2026-12-04 u2 bc1e47f8")), []);
  // A release label whose registered commit is the recorded build is accepted.
  assert.deepEqual(messages(row("2026-12-03 c64u 1.2.1/1.50", LEDGER_C64U, "c64u@1.2.1")), []);
  expectError(row("2026-12-03 c64u 1.2.1/1.50", { ...LEDGER_C64U, git_commit_hash: "deadbeef" }, "c64u@1.2.1"), /checked names c64u firmware 1\.2\.1, a version string/);
});

test("scanTestSource: every early-return form and an optional oracle are not CI protection; gate helpers need the VICE step (review cycle 7, finding 4)", () => {
  const skips = (body) => scanTestSource(`knowledgeTest(["UCI-001"], "t", async (t) => {\n${body}\n});`).map((x) => Boolean(x.skips));
  // The three forms of the review, and the original one.
  assert.deepEqual(skips("const dir = findRomDir();\nif (!dir) { return; }\nassert.ok(read(dir));"), [true]);
  assert.deepEqual(skips("const dir = findRomDir();\nif (dir === undefined) return;\nassert.ok(read(dir));"), [true]);
  assert.deepEqual(skips("const dir = findRomDir();\nif (dir == null) { return }\nassert.ok(read(dir));"), [true]);
  assert.deepEqual(skips("const dir = findRomDir();\nconst rom = dir ? read(dir) : null;\nassert.ok(doc);\nif (rom) {\n  assert.equal(rom[0], 1);\n}"), [true]);
  assert.deepEqual(skips("const ok = fs.existsSync(p);\nif (ok && x) {\n  assert.ok(1);\n}"), [true]);
  // A gate helper fails under KNOWLEDGE_VICE=1, so these count, but only in a file of the VICE step.
  assert.deepEqual(skips("const dir = findRomDir();\nif (!dir) return skipOrFail(t, \"no ROM\");\nassert.ok(read(dir));"), [false]);
  assert.deepEqual(skips("const file = gateRom(t);\nif (!file) { return; }\nconst rom = file ? read(file) : null;\nif (rom) assert.ok(rom);"), [false]);
  // A conditional unrelated to an oracle lookup is not flagged.
  assert.deepEqual(skips("const header = process.env.X ? path.join(a, b) : null;\nif (header) assert.ok(1);\nassert.ok(fixture);"), [false]);
  const gated = 'knowledgeTest(["UCI-001"], "t", (t) => {\n  const file = gateRom(t);\n  if (!file) return;\n  assert.ok(file);\n});\n';
  const ref = (ci) => runCheck(repo({ testFiles: { "test/knowledge/rom.test.mjs": gated }, ciViceTests: new Set(ci) })).model.testRefs.get("UCI-001")[0];
  assert.match(ref([]).notCi, /calls gateRom or skipOrFail, which skip outside KNOWLEDGE_VICE=1, and the CI VICE step does not run its file/);
  assert.equal(ref(["test/knowledge/rom.test.mjs"]).ci, true);
});

test("the CI VICE step list: `|| :`, `; true`, `; exit 0`, a later command and an echoed path (review cycle 7, finding 5)", () => {
  const step = (run) => `jobs:\n  v:\n    steps:\n      - name: Run\n        env:\n          KNOWLEDGE_VICE: "1"\n        run: ${run}\n`;
  const list = (run) => [...ciViceTestsFromWorkflow(step(run))];
  assert.deepEqual(list("node scripts/run-tests.mjs test/a.test.mjs"), ["test/a.test.mjs"]);
  assert.deepEqual(list("node scripts/run-tests.mjs test/a.test.mjs || :"), []);
  assert.deepEqual(list("node scripts/run-tests.mjs test/a.test.mjs; exit 0"), []);
  assert.deepEqual(list("node scripts/run-tests.mjs test/a.test.mjs; true"), []);
  assert.deepEqual(list("sh -c 'node scripts/run-tests.mjs test/a.test.mjs; echo done'"), []);
  assert.deepEqual(list("node scripts/run-tests.mjs test/a.test.mjs | tee log"), []);
  assert.deepEqual(list("echo test/b.test.mjs && node scripts/run-tests.mjs test/a.test.mjs && echo ok"), ["test/a.test.mjs"]);
  assert.deepEqual(list("sh -c 'x && node scripts/run-tests.mjs test/a.test.mjs test/c.test.mjs'"), ["test/a.test.mjs", "test/c.test.mjs"]);
});

test("check: a cited vice row ran the VICE release that sources.md registers (review cycle 7, finding 7)", () => {
  const sources = SOURCES.replace("| `1541U` | fw | abc |", "| `1541U` | fw | abc |\n| `VICE` | VICE 3.10 release source, `vice-3.10.tar.gz` | y |");
  const row = (fw) => { const v = { ...LEDGER_VICE, firmware: fw }; return withLedger([v], [`UCI-001\temulator\tvice\tledger:${v.ts}\t2026-12-03\t`], { sourcesText: sources }); };
  assert.deepEqual(messages(row("3.10.0.0")), []);
  expectError(row("3.9.0.0"), /the cited vice ledger row 2026-12-03T17:20:00Z ran VICE 3\.9\.0\.0, not the VICE 3\.10 that sources\.md registers/);
  expectError(row(undefined), /ran VICE \(version not recorded\)/);
});

test("check: a git failure while reading the ledger code is reported, not skipped (review cycle 7, finding 8)", () => {
  assert.equal(gitMissingObjects(["a".repeat(40)], os.tmpdir()), undefined);
  expectError(repo({ gitErrors: ["git rev-list --objects HEAD failed"] }), /^evidence\/ledger\.jsonl:1: git rev-list --objects HEAD failed/);
});

test("ledger: rows whose code is not in the head tree are reported for a squash merge (review cycle 7, finding 10)", () => {
  const base = [{ ts: "a" }];
  const head = [...base, { ts: "b", code: { "x.mjs": "1".repeat(40), "y.mjs": "2".repeat(40) } }, { ts: "c", code: { "x.mjs": "3".repeat(40) } }];
  assert.deepEqual(squashUnsafeRows(base, head, new Set(["2".repeat(40), "3".repeat(40)])), [{ ts: "b", files: ["x.mjs"] }]);
  assert.deepEqual(squashUnsafeRows(base, head, new Set(["1".repeat(40), "2".repeat(40), "3".repeat(40)])), []);
});

test("check: a rom: or ref: code covers neither c64u nor any in physical and emulator rows (review cycle 7, finding 11)", () => {
  const row = (method, targets, ev, note = "") => withLedger([LEDGER_VICE], [`UCI-001\t${method}\t${targets}\t${ev}\t${method === "physical" ? "2026-12-03 c64u 1.2.1/1.50" : "2026-12-03"}\t${note}`]);
  expectError(row("physical", "c64u", "ref:PRG:p.1 ; legacy:2026-11-01"), /target c64u has no evidence: a rom: or ref: code does not show what the C64U does/);
  expectError(row("physical", "any", "ref:PRG:p.1 ; legacy:2026-11-01"), /target any includes c64u, which has no evidence/);
  assert.deepEqual(messages(row("physical", "c64u", "ref:PRG:p.1 ; legacy:2026-11-01", "c64u inferred from the C64 hardware, not measured")), []);
  expectError(row("emulator", "vice,c64u", `ledger:${LEDGER_VICE.ts} ; ref:PRG:p.1`), /target c64u of an emulator row has no evidence/);
  expectError(row("emulator", "vice,any", `ledger:${LEDGER_VICE.ts} ; ref:PRG:p.1`), /target any of an emulator row includes c64u/);
  assert.deepEqual(messages(row("emulator", "vice,any", `ledger:${LEDGER_VICE.ts} ; ref:PRG:p.1`, "any inferred from the C64 hardware, not measured")), []);
});

test("check: an untracked Markdown file is reported, not scanned (review cycle 7, finding 12)", () => {
  expectError(repo({ untrackedMd: ["data/new.md"] }), /^data\/new\.md:1: not tracked by git, so CI does not check it/);
});

test("the CI VICE step counts commands only when their effective gate is enabled", () => {
  const files = (run) => [...ciViceTestsFromWorkflow(`      - name: Run\n        env:\n          KNOWLEDGE_VICE: "1"\n        run: ${run}\n`)];
  const run = "node scripts/run-tests.mjs test/a.test.mjs";
  for (const command of [
    `echo '${run}'`,
    `KNOWLEDGE_VICE=0 ${run}`,
    `KNOWLEDGE_VICE="0" sh -c '${run}'`,
    `export KNOWLEDGE_VICE=0 && ${run}`,
    `unset KNOWLEDGE_VICE && ${run}`,
    `docker run -e KNOWLEDGE_VICE -e KNOWLEDGE_VICE=0 "$IMAGE" sh -c '${run}'`,
    `docker run -e KNOWLEDGE_VICE "$IMAGE" sh -c 'KNOWLEDGE_VICE=0 ${run}'`,
    `sh -c '${run}' || echo ignored`,
    `echo "a && ${run}"`,
  ]) assert.deepEqual(files(command), [], command);
  assert.deepEqual(files(`echo "literal || true" && ${run}`), ["test/a.test.mjs"]);
  assert.deepEqual(files(`KNOWLEDGE_VICE=0 docker run --env=KNOWLEDGE_VICE=1 "$IMAGE" sh -c '${run}'`), ["test/a.test.mjs"]);
  assert.deepEqual(files(`docker run -v "$GITHUB_WORKSPACE:/w" -w /w -e KNOWLEDGE_VICE "$IMAGE" sh -c 'VICE_AVAILABLE=1 ${run}'`), ["test/a.test.mjs"]);
});

test("scanTestSource: a bare return at a line break can pass without the oracle", () => {
  const code = 'test("[A:UCI-001] ROM", () => {\nconst p = findRomDir();\nif (!p) return\nassert.ok(read(p));\n});';
  assert.equal(scanTestSource(code)[0]?.skips, true);
  const gated = code.replace("findRomDir()", "gateRom(t)");
  assert.equal(Boolean(scanTestSource(gated)[0]?.skips), false);
  assert.equal(scanTestSource(gated)[0]?.gated, true);
});

test("scanTestSource: optional oracle bindings follow their enclosing scope", () => {
  const scan = (code) => scanTestSource(code).map(({ id, skips }) => [id, Boolean(skips)]);
  assert.deepEqual(scan(`
    const p = findRomDir();
    test("[A:UCI-001] ROM", () => { if (p) assert.ok(read(p)); });
    test("[A:UCI-002] fixture", () => { const p = requiredFixture(); if (p) assert.ok(p); });
    describe("ROMs", () => {
      const rom = p ? read(p) : null;
      test("[A:UCI-003] KERNAL", () => { if (rom) assert.equal(rom[0], 1); });
    });
    test("[A:UCI-004] fixture", () => { const rom = requiredFixture(); if (rom) assert.ok(rom); });
  `), [["UCI-001", true], ["UCI-002", false], ["UCI-003", true], ["UCI-004", false]]);
});

test("check: both citation forms reject a failed whole-case precondition", () => {
  const failed = { ...LEDGER_C64U, result: "fail", code: undefined };
  const row = (r, citation) => withLedger([r], [`UCI-001\tphysical\tc64u\t${citation}\t2026-12-03 c64u 1.2.1/1.50\t`]);
  const legacy = `legacy:2026-12-03@${failed.ts}`;
  expectError(row(failed, `ledger:${failed.ts}`), /a check without an ID \(a precondition\) failed/);
  expectError(row(failed, legacy), /a check without an ID \(a precondition\) failed/);
  const mixed = { ...failed, assertions: ["UCI-001", "UCI-002"], verdicts: { "UCI-001": "pass", "UCI-002": "fail" } };
  assert.deepEqual(messages(row(mixed, legacy)), []);
});

test("check: the release version, commit and core in checked must match one cited row", () => {
  const release = { ...LEDGER_C64U, core: "1.49" };
  const development = { ...LEDGER_C64U, ts: "2026-12-03T17:11:00Z", git_commit_hash: "deadbeef" };
  const row = (checked, rows) => withLedger(rows, [`UCI-001\tphysical\tc64u@1.2.1\t${rows.map((r) => `ledger:${r.ts}`).join(" ; ")}\t2026-12-03 c64u ${checked}\t`]);
  expectError(row("1.2.1/1.50", [release, development]), /checked names c64u firmware 1\.2\.1 core 1\.50.*no cited ledger row.*release commit/);
  assert.deepEqual(messages(row("1.2.1/1.49", [release, development])), []);
});

test("check: a U2 measurement and an explicit C64U inference cover a physical row", () => {
  const u2 = { ...LEDGER_U64, product: "Ultimate II+L", git_commit_hash: "bc1e47f85", core: undefined };
  const row = (note) => withLedger([u2], [`UCI-001\tphysical\tu2,c64u\tledger:${u2.ts}\t2026-12-03 u2 bc1e47f8\t${note}`], {
    sourcesText: SOURCES + "\n| `u2@bc1e47f8` | U2 | build |",
  });
  assert.deepEqual(messages(row("c64u inferred from the shared REST contract, not measured")), []);
  expectError(row(""), /target c64u has no evidence/);
});
