// The text of a result has a limit: a longer one goes to a file, and the client gets its beginning, its end and the path.
import test from "#test/runner";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { limitResultText, RESULT_TEXT_LIMIT, resultLimit } from "../src/mcp/resultLimit.js";
import { fairLimit, shortenText } from "../src/mcp/shortenText.js";
import { pruneRunArtifacts } from "../src/runArtifacts.js";
import { registerSecret } from "../src/redact.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { jsonResult } from "../src/tools/responses.js";

const previous = process.env.C64BRIDGE_STATE_DIR;
const state = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-limit-"));
test.before(() => { process.env.C64BRIDGE_STATE_DIR = state; });
test.after(() => {
  if (previous === undefined) delete process.env.C64BRIDGE_STATE_DIR; else process.env.C64BRIDGE_STATE_DIR = previous;
  fs.rmSync(state, { recursive: true, force: true });
});
const fileOf = (text) => /Complete: (\/\S+?)\]$/.exec(text)?.[1];
const rows = (count) => Array.from({ length: count }, (_, index) => `row ${index} with some text`).join("\n");

knowledgeTest(["TOOL-995"], "a long text keeps its first and last lines and names the file with all of them", () => {
  assert.equal(RESULT_TEXT_LIMIT, 4000);
  const whole = rows(1000);
  const text = limitResultText(whole, "c64_memory.read");
  assert.ok(text.length <= RESULT_TEXT_LIMIT, `${text.length}`);
  assert.ok(text.length > RESULT_TEXT_LIMIT * 0.9, `${text.length}`);
  assert.match(text, /^row 0 /);
  assert.match(text, /\n\.\.\. \d+ lines left out \.\.\.\nrow \d+/);
  assert.match(text, /\nrow 999 with some text\n\[(\d+) of 1000 lines, \d+ characters in all\. Complete: /);
  assert.equal(fs.readFileSync(fileOf(text), "utf8"), whole);
  assert.match(fileOf(text), /\/runs\/results_[^/]+\/\d+-c64_memory\.read\.txt$/);
  assert.equal(limitResultText(rows(20)), rows(20));
});

test("one long value is cut, and the short lines around it stay", () => {
  const { text, shownLines, lines } = shortenText(`address: $1000\ndata: ${"A9".repeat(4000)}\nlength: 4000`, 1000);
  assert.ok(text.length <= 1000 && text.length > 900, `${text.length}`);
  assert.match(text, /^address: \$1000\ndata: (A9)+A?\.\.\. \(\+\d+ characters\)\nlength: 4000$/);
  assert.deepEqual([shownLines, lines], [3, 3]);
  const [, shown, left] = /data: (\w+)\.\.\. \(\+(\d+)/.exec(text);
  assert.equal(shown.length + Number(left), 8000);
});

test("the space of several texts goes to the long ones", () => {
  assert.equal(fairLimit([100, 200], 1000), Infinity);
  assert.equal(fairLimit([100, 5000, 5000], 1100), 500);
  assert.equal(fairLimit([], 100), Infinity);
});

knowledgeTest(["TOOL-995"], "the environment sets another limit, and 0 returns everything", () => {
  assert.equal(resultLimit({ C64BRIDGE_MAX_RESULT_CHARS: "0" }), Infinity);
  assert.equal(resultLimit({ C64BRIDGE_MAX_RESULT_CHARS: "20000" }), 20000);
  assert.equal(resultLimit({ C64BRIDGE_MAX_RESULT_CHARS: "10" }), 500);
  assert.equal(resultLimit({ C64BRIDGE_MAX_RESULT_CHARS: "many" }), RESULT_TEXT_LIMIT);
  assert.equal(limitResultText(rows(1000), "x", undefined, { C64BRIDGE_MAX_RESULT_CHARS: "0" }), rows(1000));
});

test("the structured data stays complete, and a secret is not in the file either", () => {
  registerSecret("s3cr3t-in-a-long-result");
  const data = { lines: Array.from({ length: 900 }, (_, index) => `s3cr3t-in-a-long-result ${index}`) };
  const wire = toCallToolResult(jsonResult(data), { C64BRIDGE_STRUCTURED_CONTENT: "1" }, "c64_x.y");
  assert.ok(wire.content[0].text.length <= RESULT_TEXT_LIMIT);
  assert.equal(wire.structuredContent.data.lines.length, 900);
  assert.doesNotMatch(fs.readFileSync(fileOf(wire.content[0].text), "utf8"), /s3cr3t-in-a-long-result/);
});

test("without a place for the file the text stays complete, and a deleted folder is made again", () => {
  const blocked = path.join(state, "blocked");
  fs.writeFileSync(blocked, "");
  process.env.C64BRIDGE_STATE_DIR = blocked;
  try { assert.equal(limitResultText(rows(1000)), rows(1000)); } finally { process.env.C64BRIDGE_STATE_DIR = state; }
  const first = fileOf(limitResultText(rows(1000)));
  fs.rmSync(path.dirname(first), { recursive: true });
  assert.ok(fs.existsSync(fileOf(limitResultText(rows(1000)))));
});

test("the folders of long results are pruned like other runs", async () => {
  const old = path.join(state, "runs", "results_1_old");
  fs.mkdirSync(old, { recursive: true });
  fs.utimesSync(old, new Date(0), new Date(0));
  await pruneRunArtifacts();
  assert.equal(fs.existsSync(old), false);
});

knowledgeTest(["TOOL-995"], "a batch shares its space between the commands, and every cut text names its file", async () => {
  const client = { readMemoryRaw: async (_address, length) => new Uint8Array(length).fill(0xa9), getActiveBackendType: () => "vice" };
  const ctx = { client, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
  const command = { tool: "c64_memory", args: { op: "disassemble", address: "$1000", length: 2048 } };
  const small = { tool: "c64_memory", args: { op: "disassemble", address: "$1000", length: 4 } };
  const { text } = toCallToolResult(await toolRegistry.invoke("c64_batch", { commands: [command, small, command, command] }, ctx)).content[0];
  assert.ok(text.length < 8500, `${text.length}`);
  assert.equal(text.match(/Complete: \S+-c64_memory\.disassemble\.txt\]/g).length, 3);
  assert.match(text, /\[1\] c64_memory disassemble .*\n(.*\n)*?1002 A9A9 LDA #\$A9\n/);
  assert.match(text, /\[3\] c64_memory disassemble/);
});

test("a cut does not split a character that takes two units", () => {
  for (const shift of ["", "a"]) {
    const { text } = shortenText(shift + "\u{1F600}".repeat(600), 300);
    assert.equal(text.isWellFormed?.() ?? !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text), true, text.slice(-40));
    const [, kept, left] = /^(.*)\.\.\. \(\+(\d+) characters\)$/s.exec(text);
    assert.equal(kept.length + Number(left), shift.length + 1200);
  }
});
