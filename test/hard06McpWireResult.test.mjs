import test from "#test/runner";
import assert from "#test/assert";
import { toCallToolResult } from "../src/mcp/callToolResult.ts";

import { clearRegisteredSecrets, registerSecret, redactResultValue } from "../src/redact.ts";
import { jsonResult, textResult } from "../src/tools/responses.ts";

function withSecret(secret, fn) {
  clearRegisteredSecrets();
  const original = process.stderr.write;
  process.stderr.write = () => true;
  try { registerSecret(secret); } finally { process.stderr.write = original; }
  try { return fn(); } finally { clearRegisteredSecrets(); }
}

function occurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

test("MCP-5 / WORKFLOW-3 a text result carries its data after the message", () => {
  const wire = toCallToolResult(textResult("Program loaded.", { success: true, address: "$0801", endAddress: "$0820", labels: { start: "$0810" } }));
  assert.equal(wire.content[0].text, "Program loaded.\naddress: $0801\nendAddress: $0820\nlabels: start=$0810");
  assert.equal("structuredContent" in wire, false, "clients that prefer structured content would drop the text");
});

test("MCP-5 a text result whose message already shows the data is not extended", () => {
  const hex = "$" + "A9".repeat(64);
  const wire = toCallToolResult(textResult(`Read 64 bytes starting at $C000.\n${hex}`, { success: true, hexData: hex }));
  assert.equal(wire.content[0].text, `Read 64 bytes starting at $C000.\n${hex}`);
  assert.equal(toCallToolResult(textResult("Done.", { success: true })).content[0].text, "Done.");
});

test("MCP-5 with C64BRIDGE_MAX_RESULT_CHARS=0 a large payload is sent once and never replaced by a note", () => {
  const complete = { C64BRIDGE_MAX_RESULT_CHARS: "0" };
  const pixels = "QUJD".repeat(8 * 1024);
  const wire = toCallToolResult(jsonResult({ count: 1, frames: [{ width: 384, pixels: { encoding: "base64", data: pixels } }] }, { success: true }), complete);
  assert.equal(occurrences(JSON.stringify(wire), pixels), 1, "payload is sent exactly once");
  assert.match(wire.content[0].text, /width=384/);

  const hex = "$" + "AB".repeat(16 * 1024);
  const read = toCallToolResult(textResult(`Read bytes.\n${hex}`, { success: true, hexData: hex, address: "$0400" }), complete);
  assert.equal(occurrences(JSON.stringify(read), hex), 1);
  assert.match(read.content[0].text, /\naddress: \$0400$/);
  assert.equal(/sent once/.test(JSON.stringify([wire, read])), false);
});

test("MCP-5 C64BRIDGE_STRUCTURED_CONTENT=1 adds the complete structured data", () => {
  const pixels = "QUJD".repeat(8 * 1024);
  process.env.C64BRIDGE_STRUCTURED_CONTENT = "1";
  try {
    const wire = toCallToolResult(jsonResult({ pixels }, { success: true, frames: 1 }));
    assert.deepEqual(wire.structuredContent, { type: "json", data: { pixels } });
    assert.deepEqual(wire.metadata, { success: true, frames: 1 });
    const own = { content: [{ type: "text", text: "Started; not observed." }], structuredContent: { type: "json", data: { entry: 2064 } } };
    assert.deepEqual(toCallToolResult(own).structuredContent.data, { message: "Started; not observed.", entry: 2064 });
  } finally { delete process.env.C64BRIDGE_STRUCTURED_CONTENT; }
});

test("MCP-5 an image result has text and image blocks only", () => {
  const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
  const shot = jsonResult({ backend: "vice", frames: [{ width: 504, height: 312 }] }, { success: true });
  const wire = toCallToolResult({ ...shot, content: [...shot.content, image] });
  assert.deepEqual(Object.keys(wire), ["content"]);
  assert.deepEqual(wire.content, [{ type: "text", text: "backend: vice\nframes:\n- width=504 height=312" }, image]);
  assert.deepEqual(toCallToolResult({ content: [image] }).content, [image]);
});

test("MCP-7 a failed batch keeps the hex of its successful commands with a short password", () => {
  withSecret("1234", () => {
    const summary = { failed: 1, results: [{ success: true, result: { hexData: "$A9123400" } }, { success: false, error: "password 1234 rejected" }] };
    const wire = toCallToolResult({ ...jsonResult(summary, { success: false }), isError: true });
    assert.match(wire.content[0].text, /\$A9123400/);
    assert.equal(JSON.stringify(wire).includes("password 1234"), false, "error messages are still redacted");
  });
});

test("MCP-7 text that a tool supplies for the client is redacted", () => {
  withSecret("hunter2hunter2", () => {
    const wire = toCallToolResult({ ...jsonResult({ a: 1 }), wire: { text: "key hunter2hunter2", covers: ["a"] } });
    assert.equal(wire.content[0].text, "key ***");
  });
});

test("MCP-7 nested data below a payload key is not redacted", () => {
  withSecret("abc", () => {
    const out = redactResultValue({ pixels: { data: "QQ+abc/QQ" }, samples: { data: "QQ+abc/QQ" }, note: "x abc y" });
    assert.equal(out.pixels.data, "QQ+abc/QQ");
    assert.equal(out.samples.data, "QQ+abc/QQ");
    assert.equal(out.note, "x *** y");
  });
});
