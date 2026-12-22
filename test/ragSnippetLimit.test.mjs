import test from "#test/runner";
import assert from "#test/assert";
import { ragModule } from "../src/tools/rag.ts";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

test("RAGLIMIT-001 structured hits carry capped snippets and flag truncation", async () => {
  const big = "x".repeat(14000);
  const refs = Array.from({ length: 12 }, (_, i) => ({ snippet: big, origin: `AGENTS.md#${i}`, uri: "c64://guide/index", score: 1 - i / 100 }));
  const ctx = { rag: { async retrieve() { return refs; } }, logger };
  const result = await ragModule.invoke("rag_retrieve_docs", { q: "reu", k: 12 }, ctx);
  const hits = result.structuredContent.data.refs;
  assert.equal(hits.length, 12);
  const total = hits.reduce((n, h) => n + h.snippet.length, 0);
  assert.ok(total <= 6500, `total snippet characters ${total}`);
  for (const hit of hits) {
    assert.equal(hit.truncated, true);
    assert.equal(hit.snippetChars, 14000);
    assert.equal(hit.uri, "c64://guide/index");
  }
  assert.ok(JSON.stringify(result).length < 25000, `response is ${JSON.stringify(result).length} bytes`);
});

test("RAGLIMIT-002 short snippets are returned unchanged", async () => {
  const ctx = { rag: { async retrieve() { return [{ snippet: "short text", origin: "a#b", score: 0.5 }]; } }, logger };
  const result = await ragModule.invoke("rag_retrieve_basic", { q: "print hello" }, ctx);
  const hit = result.structuredContent.data.refs[0];
  assert.equal(hit.snippet, "short text");
  assert.equal(hit.truncated, undefined);
});

test("RAGLIMIT-003 a long hit is cut to the passage that holds the query terms, below its heading", async () => {
  const filler = Array.from({ length: 60 }, (_, i) => `Line ${i} says something about the disk that nobody asked for.`);
  const snippet = ["## Disk files", ...filler, "The scratch command removes a record: S0:NAME.", "Send it on channel 15."].join("\n");
  const ctx = { rag: { async retrieve() { return [{ snippet, origin: "a#b", score: 0.5 }]; } }, logger };
  const result = await ragModule.invoke("rag_retrieve_docs", { q: "scratch a record from disk" }, ctx);
  const hit = result.structuredContent.data.refs[0];
  assert.ok(hit.snippet.length <= 1200, `${hit.snippet.length}`);
  assert.ok(hit.snippet.startsWith("## Disk files\n…\n"));
  assert.match(hit.snippet, /S0:NAME/);
  assert.equal(hit.truncated, true);
  assert.match(result.content[0].text, /S0:NAME/, "the text block shows the same passage");
  const head = await ragModule.invoke("rag_retrieve_docs", { q: "disk line something" }, ctx);
  assert.ok(head.structuredContent.data.refs[0].snippet.startsWith("## Disk files\nLine 0 "), "the start of the hit wins a tie");
});
