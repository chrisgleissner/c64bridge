import test from "#test/runner";
import assert from "#test/assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripAssertionMarkers } from "../src/assertionMarkers.ts";
import { listKnowledgeResources, readKnowledgeResource } from "../src/rag/knowledgeIndex.ts";
import { readSkillBytes } from "../src/mcp/skills.ts";
import { chunkMarkdownSections } from "../src/rag/indexer.ts";

test("stripAssertionMarkers removes the marker and one preceding space only", () => {
  assert.equal(stripAssertionMarkers("| `$DF1D` | ID | <!-- A:UCI-004 -->\n"), "| `$DF1D` | ID |\n");
  assert.equal(stripAssertionMarkers("Bit 3 set. <!-- A:UCI-011 A:UCI-012b -->"), "Bit 3 set.");
  assert.equal(stripAssertionMarkers("a  <!--A:CPU-001-->b"), "a b");
});

test("stripAssertionMarkers keeps other HTML comments and malformed markers", () => {
  const text = "x <!-- Source: data/a.md#h -->\ny <!-- TODO A:UCI-004 -->\nz <!-- A:uci-1 -->\n";
  assert.equal(stripAssertionMarkers(text), text);
});

test("a served knowledge resource comes out without markers and otherwise byte-identical", () => {
  const def = listKnowledgeResources().find((r) => r.relativePath);
  const root = mkdtempSync(join(tmpdir(), "markers-"));
  try {
    const original = "# Title\n\nFact one. <!-- A:UCI-011 -->\n<!-- keep me -->\n| a | b | <!-- A:UCI-012 A:UCI-013 -->\n";
    mkdirSync(dirname(join(root, def.relativePath)), { recursive: true });
    writeFileSync(join(root, def.relativePath), original);
    const served = readKnowledgeResource(def.uri, root);
    assert.equal(served.text, "# Title\n\nFact one.\n<!-- keep me -->\n| a | b |\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a served skill comes out without markers and otherwise byte-identical", () => {
  const root = mkdtempSync(join(tmpdir(), "markers-skill-"));
  try {
    const dir = join(root, ".github", "skills", "demo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: demo\ndescription: Use when testing.\n---\n\nStep one. <!-- A:TOOL-001 -->\n<!-- note -->\n");
    const expected = "---\nname: demo\ndescription: Use when testing.\n---\n\nStep one.\n<!-- note -->\n";
    const bytes = readSkillBytes("skill://demo/SKILL.md", { root });
    assert.equal(new TextDecoder().decode(bytes.bytes), expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("indexer chunks of stripped text contain no markers and keep other comments", () => {
  const text = stripAssertionMarkers("# H\n\nA fact. <!-- A:UCI-011 -->\n<!-- keep -->\nMore.\n");
  const chunks = chunkMarkdownSections(text, "data/x.md");
  assert.ok(chunks.length > 0);
  assert.ok(chunks.every((c) => !c.text.includes("A:UCI-011")));
  assert.ok(chunks.some((c) => c.text.includes("<!-- keep -->")));
});
