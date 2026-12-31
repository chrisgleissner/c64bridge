import test from "#test/runner";
import assert from "#test/assert";
import { instructionsFor } from "../src/clientInstructions.js";
import { operationsOf } from "../src/tools/toolHelp.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { connect, startServer } from "./helpers/modernClient.mjs";

// Codex puts the instructions in front of the description of each tool, and shows only their first line in its list of servers.
for (const transport of ["stdio", "http"]) {
  test(`[${transport}] Codex gets short instructions, every other client the full ones`, async (t) => {
    const server = await startServer(t, { transport });
    const { initializeResult } = await connect(server, { era: "legacy", clientName: "codex-mcp-client" });
    assert.ok(initializeResult.instructions.length < 450, `${initializeResult.instructions.length} characters`);
    const other = await startServer(t, { transport });
    const full = (await connect(other, { era: "legacy", clientName: "claude-code" })).initializeResult.instructions;
    assert.match(full, /^c64bridge controls a Commodore 64\./);
  });
}

test("the short instructions name the first calls in their first line, and only tools and operations that exist", () => {
  const [first, second] = instructionsFor("codex-mcp-client", "", "vice").split("\n");
  assert.ok(first.length <= 230, String(first.length));
  assert.match(second, /c64:\/\/help\/<tool>#<op>/);
  const tools = new Map(toolRegistry.list().map((tool) => [tool.name, operationsOf(tool).map(({ op }) => op)]));
  const named = [...first.matchAll(/(c64_[a-z]+)(?: ([a-z]+_[a-z_]+|diagnose))?/g)];
  assert.equal(named.length, 4);
  for (const [, tool, op] of named) assert.ok(op ? tools.get(tool).includes(op) : tools.has(tool), `${tool} ${op}`);
  assert.ok(tools.get("c64_program").includes("run_js"));
});
