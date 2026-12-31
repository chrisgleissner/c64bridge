import test from "#test/runner";
import assert from "#test/assert";
import { instructionsFor } from "../src/clientInstructions.js";
import { operationsOf } from "../src/tools/toolHelp.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { connect, startServer } from "./helpers/modernClient.mjs";

// Codex puts the instructions in front of the description of each tool, and shows only their first line in its list of servers.
// Codex 0.180.0 speaks the protocol of 2026-07-28: its name comes with server/discover, not with initialize.
for (const transport of ["stdio", "http"]) {
  for (const era of ["legacy", "modern"]) {
    test(`[${transport}, ${era}] Codex gets short instructions, every other client the full ones`, async (t) => {
      const instructions = async (clientName) => {
        const client = await connect(await startServer(t, { transport }), { era, clientName });
        return (era === "legacy" ? client.initializeResult : await client.ok("server/discover")).instructions;
      };
      const short = await instructions("codex-mcp-client");
      assert.ok(short.length < 450, `${short.length} characters`);
      assert.match(await instructions("claude-code"), /^c64bridge controls a Commodore 64\./);
    });
  }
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
