import test from "#test/runner";
import assert from "#test/assert";
import { allResultText, renderData, resultText } from "../src/mcp/resultText.ts";
import { ToolExecutionError, ToolValidationError, toolErrorResult } from "../src/tools/errors.ts";
import { jsonResult, textResult } from "../src/tools/responses.ts";

test("scalars, lists, records and tables take one line each", () => {
  assert.equal(renderData({
    met: true, text: "two words", empty: "", none: null, missing: undefined, matches: ["$A3B7", "$A3CA"], left: [],
    range: { start: "$A000", end: "$BFFF" },
    diffs: [{ offset: 0, value: "$94" }, { offset: 1, value: "$E3" }],
  }), [
    "met: true", "text: two words", 'empty: ""', "none: null", "matches: $A3B7, $A3CA", "left: none",
    "range: start=$A000 end=$BFFF", "diffs (offset value):", "  0 $94", "  1 $E3",
  ].join("\n"));
});

test("cells that contain spaces are separated by bars, and a missing cell is a dash", () => {
  assert.equal(renderData({ rows: [{ a: 1, b: "x y", c: 2, d: 3 }, { a: 2, b: "z", c: 4 }] }), "rows (a | b | c | d):\n  1 | x y | 2 | 3\n  2 | z | 4 | -");
});

test("rows with different keys are written as pairs, and values with separators are quoted", () => {
  assert.equal(renderData({ rows: [{ a: 1 }, { b: "x y", c: [1, 2], d: { e: "f" } }] }), 'rows:\n- a=1\n- b="x y" c=[1,2] d={e=f}');
});

test("list items that contain separators get a line each, and nested records are indented", () => {
  assert.equal(renderData({ by: ["51x INC frames; in IRQ", "b"], links: ["c64://a/b", "c64://c"] }), "by:\n- 51x INC frames; in IRQ\n- b\nlinks: c64://a/b, c64://c");
  assert.equal(
    renderData({ map: { segments: [{ name: "code", parts: [{ a: 1 }] }], free: 3 }, points: [[1, 2], [3, 4]] }),
    "map:\n  segments:\n  - name: code\n    parts:\n    - a=1\n  free: 3\npoints:\n- [1,2]\n- [3,4]",
  );
});

test("text with line breaks follows the other keys unchanged", () => {
  assert.equal(renderData({ listing: "10 PRINT\n  20 END", start: "$0801" }), "start: $0801\nlisting:\n10 PRINT\n  20 END");
});

test("a register given as number and hex is stated once", () => {
  assert.equal(renderData({ registers: [{ name: "PC", value: 2105, hex: "$0839" }, { name: "A", value: 0, hex: "$00" }] }), "registers (name hex):\n  PC $0839\n  A $00");
});

test("data that is not a record is rendered too", () => {
  assert.equal(renderData([1, 2]), "items: 1, 2");
  assert.equal(renderData(5), "5");
  assert.equal(resultText(jsonResult([{ a: 1 }])), "items:\n- a=1");
  assert.equal(resultText(jsonResult("plain")), "plain");
  assert.equal(resultText({ content: [{ type: "text", text: "only" }] }), "only");
  assert.equal(resultText(jsonResult({ success: true })), "Done.");
  assert.equal(resultText({ ...jsonResult({ success: false }), isError: true }), "The call failed.");
});

test("a value the message states is not repeated, but one that could belong to two keys is", () => {
  assert.equal(resultText(textResult("Mounted game.d64 on drive8.", { success: true, image: "game.d64", drive: "drive8", mode: "readonly" })),
    "Mounted game.d64 on drive8.\nmode: readonly");
  assert.equal(resultText(textResult("Copied from $0400.", { source: "$0400", dest: "$0400" })), "Copied from $0400.\nsource: $0400\ndest: $0400");
  assert.equal(resultText(textResult("Entry $0810.", { symbols: { start: "$0810" } })), "Entry $0810.\nsymbols: start=$0810", "a label keeps its address");
});

test("details are stated beside the other data, without the values that are already there", () => {
  assert.equal(resultText(textResult("Wrote.", { success: true, address: "$C000", details: { address: "C000", bytes: "$A9", ok: true } })), "Wrote.\naddress: $C000\nbytes: $A9\nok: true");
  assert.equal(resultText(textResult("Wrote.", { mode: "a", details: { mode: "b" } })), "Wrote.\nmode: a\ndetails.mode: b");
  assert.equal(resultText(textResult("Wrote.", { details: null })), "Wrote.");
  assert.equal(resultText(textResult("Wrote.", { details: "raw" })), "Wrote.\ndetails: raw");
});

test("a success flag that contradicts the message stays", () => {
  assert.equal(resultText(textResult("Queued.", { success: false, pending: 1 })), "Queued.\nsuccess: false\npending: 1");
});

test("a tool can replace the text and name the keys it covers", () => {
  const result = jsonResult({ lines: [{ a: 1 }], listing: "x" }, { success: true }, { covers: ["lines"] });
  assert.equal(resultText(result), "listing: x");
  assert.equal(resultText({ ...result, wire: { text: "Own text.", covers: ["lines", "listing"] } }), "Own text.");
  assert.equal(allResultText({ ...result, content: [...result.content, { type: "text", text: "note" }] }), "listing: x\nnote");
});

test("an error states the details that its message does not name", () => {
  const failed = toolErrorResult(new ToolExecutionError("The program stopped", { code: "x", details: { reason: "jam", screen: "READY.\nRUN", loadCheck: null } }));
  assert.equal(resultText(failed), "The program stopped\nreason: jam\nscreen (row|text, blank rows left out):\n0|READY.\n1|RUN");
  const limits = toolErrorResult(new ToolValidationError("Value is above maximum", { path: "$.length", details: { maximum: 4096, received: 9000 } }));
  assert.equal(resultText(limits), "Value is above maximum (at $.length) [maximum: 4096; received: 9000]");
  const stated = toolErrorResult(new ToolValidationError("Two problems", { details: { errors: 2 }, stated: ["errors"] }));
  assert.equal(resultText(stated), "Two problems");
});

test("a table states a value that every row has once", () => {
  const rows = [1, 2, 3, 4].map((id) => ({ id, file: "/work/main.asm", on: true }));
  assert.equal(renderData({ rows }), "rows (id; in every row: file=/work/main.asm on=true):\n  1\n  2\n  3\n  4");
  assert.equal(renderData({ rows: rows.slice(0, 3) }).split("\n")[1], "  1 /work/main.asm true");
  assert.equal(renderData({ rows: rows.map(() => ({ on: true })) }).split("\n").length, 5, "rows that are all the same are counted by their lines");
});
