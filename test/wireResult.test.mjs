import test from "#test/runner";
import assert from "#test/assert";
import { jsonResult } from "../src/tools/responses.ts";
import { memoryModule } from "../src/tools/memory.js";
import { toCallToolResult } from "../src/mcp/callToolResult.ts";

const HEX = "$" + "AB".repeat(1024);
const logger = { debug() {}, info() {}, warn() {}, error() {} };

test("WIRE-001 a memory read sends its hex payload once", async () => {
  const client = {
    async readMemory() { return { success: true, data: HEX, details: { address: "0400", length: 1024 } }; },
    async pinFacade() { return { type: "mock" }; },
  };
  const result = await memoryModule.invoke("read", { address: "$0400", length: 1024 }, { client, logger });
  const wire = toCallToolResult(result);
  assert.equal("metadata" in wire, false, "metadata is not an MCP result field and must not be sent");
  assert.equal("structuredContent" in wire, false);
  assert.equal(wire.content[0].text, `Read 1024 bytes starting at $0400.\n${HEX}`);
});

test("WIRE-002 a json result becomes plain lines without its metadata", () => {
  const data = { items: [1, 2, 3], note: HEX };
  const result = jsonResult(data, { success: true });
  assert.equal(result.content[0].text, JSON.stringify(data), "the in-process result keeps compact JSON");
  assert.deepEqual(toCallToolResult(result), { content: [{ type: "text", text: `items: 1, 2, 3\nnote: ${HEX}` }] });
});
