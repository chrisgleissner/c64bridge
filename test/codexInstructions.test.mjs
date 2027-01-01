import test from "#test/runner";
import assert from "#test/assert";
import { instructionsFor } from "../src/clientInstructions.js";
import { publishedToolDescription } from "../src/tools/types.js";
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
      assert.ok(short.length < 130, `${short.length} characters`);
      assert.match(await instructions("claude-code"), /^c64bridge controls a Commodore 64\./);
    });

    // Over HTTP a client of 2025 names itself only in initialize, which another request cannot see: it gets the short schema.
    if (transport === "http" && era === "legacy") continue;
    test(`[${transport}, ${era}] the schema for Codex has every argument that the description names, as its models see only the schema`, async (t) => {
      const properties = async (clientName) => {
        const client = await connect(await startServer(t, { transport }), { era, clientName });
        const { tools } = await client.ok("tools/list");
        for (const tool of tools) assert.ok(JSON.stringify(tool.inputSchema).length < 5000, `${tool.name}: Codex drops descriptions above 5,000 bytes`);
        return Object.keys(tools.find(({ name }) => name === "c64_graphics").inputSchema.properties);
      };
      const codex = await properties("codex-mcp-client");
      for (const name of ["op", "svg", "outputDir", "name", "anim", "inputPath"]) assert.ok(codex.includes(name), name);
      assert.ok(!(await properties("claude-code")).includes("outputDir"), "other clients read the description");
    });
  }
}

test("the short instructions are one line, and a search of Codex for a subject finds only the tools for it", () => {
  const text = instructionsFor("codex-mcp-client", "", "vice");
  assert.ok(!text.includes("\n"), "the list of servers shows one line");
  assert.match(text, /c64:\/\/help\/<tool>#<op>/);
  const listed = new Map(toolRegistry.list().map((tool) => [tool.name, publishedToolDescription(tool)]));
  for (const [subject, tool] of [[/sprite/i, "c64_graphics"], [/petscii/i, "c64_graphics"], [/crash/i, "c64_debug"], [/song|music|sid\b/i, "c64_sound"], [/run_js/, "c64_program"]]) {
    assert.doesNotMatch(text, subject);
    const found = toolRegistry.list().filter(({ name }) => subject.test(listed.get(name))).map(({ name }) => name);
    assert.ok(found.includes(tool) && found.length <= 8, `${subject}: ${found}`);
  }
});

test("the short instructions show a filter that loads one tool, and name only tools that exist", () => {
  const text = instructionsFor("codex-mcp-client", "", "vice");
  const filter = /ALL_TOOLS\.filter\((t=>\/\w+\/\.test\(t\.name\))\)/.exec(text);
  const ALL_TOOLS = toolRegistry.list().map(({ name }) => ({ name: `mcp__c64bridge__${name}`, description: text }));
  assert.deepEqual(ALL_TOOLS.filter(new Function(`return ${filter[1]}`)()).map(({ name }) => name), ["mcp__c64bridge__c64_graphics"]);
  for (const [, name] of text.matchAll(/ (_\w+)/g)) assert.ok(ALL_TOOLS.some((tool) => tool.name === `mcp__c64bridge__c64${name}`), name);
});
