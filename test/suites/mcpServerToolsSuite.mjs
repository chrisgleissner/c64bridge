import test from "#test/runner";
import assert from "#test/assert";
import { ListToolsResultSchema, ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { publishedInputSchema, publishedToolDescription } from "../../src/tools/types.js";
import { LISTING_TEXT } from "../../src/tools/listingText.js";
import { listedOperations } from "../helpers/listingLines.mjs";
import {
  TOOLS_LIST_TOTAL_LIMIT, budgetViolations, measureListing, readBaseline,
} from "../helpers/toolsListBudget.mjs";

function stripUndefinedDeep(value) {
  if (Array.isArray(value)) {
    return value.map(stripUndefinedDeep);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entryValue]) => entryValue !== undefined)
      .map(([entryKey, entryValue]) => [entryKey, stripUndefinedDeep(entryValue)]),
  );
}

export function registerMcpServerToolsTests(withSharedMcpClient) {
  test("MCP server exposes tool descriptors from registry", async () => {
    await withSharedMcpClient(async ({ client }) => {
      const listResult = await client.request(
        { method: "tools/list", params: {} },
        ListToolsResultSchema,
      );

      assert.ok(Array.isArray(listResult.tools), "tools should be an array");

      const registryDescriptors = toolRegistry.list();
      assert.equal(
        listResult.tools.length,
        registryDescriptors.length,
        "ListTools should mirror registry tool count",
      );

      const listedByName = new Map(listResult.tools.map((tool) => [tool.name, tool]));

      for (const descriptor of registryDescriptors) {
        const listed = listedByName.get(descriptor.name);
        const metadata = listed?._meta;
        assert.ok(listed, `tool ${descriptor.name} should be returned`);
        assert.equal(listed.description, publishedToolDescription(descriptor), "description should be the published form of the registry text");
        if (descriptor.inputSchema) {
          assert.deepEqual(
            stripUndefinedDeep(listed.inputSchema),
            stripUndefinedDeep(publishedInputSchema(descriptor.inputSchema, { verbose: false, tool: descriptor.name })),
            "input schema should match the published form of the registry schema",
          );
        } else {
          assert.ok(
            listed.inputSchema === undefined || listed.inputSchema === null,
            "input schema should be absent when registry omits it",
          );
        }

        assert.ok(metadata, "tool metadata should exist");
        assert.equal(metadata.domain, descriptor.metadata.domain);
        assert.equal(metadata.lifecycle, descriptor.metadata.lifecycle);
        assert.deepEqual(metadata.platforms, descriptor.metadata.platforms);
        assert.deepEqual(metadata.operationEffects, descriptor.metadata.operationEffects);
        assert.equal(metadata.effect, descriptor.metadata.effect);
        if (!process.env.C64BRIDGE_VERBOSE_SCHEMA) {
          for (const key of ["summary", "examples", "workflowHints", "resources", "prompts", "tags", "prerequisites"]) {
            assert.ok(!(key in metadata), `${descriptor.name} should not publish _meta.${key} unless C64BRIDGE_VERBOSE_SCHEMA=1`);
          }
        }
      }
    });
  });

  test("tools/list stays below 96 KB and omits the duplicated per-op schemas", async () => {
    await withSharedMcpClient(async ({ client }) => {
      const listResult = await client.request(
        { method: "tools/list", params: {} },
        ListToolsResultSchema,
      );
      const bytes = Buffer.byteLength(JSON.stringify(listResult));
      // 76,686 bytes before the game-development operations; the limit leaves room for them.
      assert.ok(bytes < TOOLS_LIST_TOTAL_LIMIT, `tools/list is ${bytes} bytes`);
      const { contents: [help] } = await client.request({ method: "resources/read", params: { uri: "c64://help/c64_sound#play_preset" } }, ReadResourceResultSchema);
      for (const name of ["chiptune_drive", "stereo_echo", "wall_of_sid"]) {
        assert.ok(help.text.includes(`"${name}"`), `the help of play_preset has ${name}`);
      }
      for (const tool of listResult.tools) {
        assert.ok(
          !("x-c64bridge-operations" in (tool.inputSchema ?? {})),
          `${tool.name} should not publish x-c64bridge-operations`,
        );
      }
    });
  });

  test("each operation and each tool remainder stays within its recorded baseline or the new-entry limit", async () => {
    const verbose = process.env.C64BRIDGE_VERBOSE_SCHEMA;
    delete process.env.C64BRIDGE_VERBOSE_SCHEMA;
    try {
      await withSharedMcpClient(async ({ client }) => {
        const listResult = await client.request({ method: "tools/list", params: {} }, ListToolsResultSchema);
        assert.ok(
          listResult.tools.every((tool) => !("x-c64bridge-operations" in (tool.inputSchema ?? {}))),
          "the shared server must run without C64BRIDGE_VERBOSE_SCHEMA so the default listing is measured",
        );
        const measured = measureListing(listResult.tools, toolRegistry.list());
        assert.deepEqual(budgetViolations(measured, readBaseline()), []);
      });
    } finally {
      if (verbose !== undefined) process.env.C64BRIDGE_VERBOSE_SCHEMA = verbose;
    }
  });

  test("tools/list publishes annotations derived from the operation effects", async () => {
    await withSharedMcpClient(async ({ client }) => {
      const listResult = await client.request(
        { method: "tools/list", params: {} },
        ListToolsResultSchema,
      );
      const listed = new Map(listResult.tools.map((tool) => [tool.name, tool]));
      assert.deepEqual(listed.get("c64_rag").annotations, {
        readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false,
      });
      assert.equal(listed.get("c64_system").annotations.destructiveHint, true);
      assert.equal(listed.get("c64_system").annotations.readOnlyHint, false);
      assert.equal(listed.get("c64_memory").annotations.destructiveHint, true);
      assert.match(listed.get("c64_system").description, /\n- poweroff \[c64u, vice\] \[destructive\]: /);
      for (const descriptor of toolRegistry.list()) {
        assert.deepEqual(listed.get(descriptor.name).annotations, descriptor.annotations, descriptor.name);
      }
    });
  });

  test("published grouped tool descriptions state required parameters per op", async () => {
    await withSharedMcpClient(async ({ client }) => {
      const listResult = await client.request(
        { method: "tools/list", params: {} },
        ListToolsResultSchema,
      );
      const listed = new Map(listResult.tools.map((tool) => [tool.name, tool]));
      let checked = 0;
      for (const descriptor of toolRegistry.list()) {
        const operations = descriptor.inputSchema?.["x-c64bridge-operations"];
        if (!operations) continue;
        const text = listed.get(descriptor.name).description;
        const rare = (LISTING_TEXT[descriptor.name]?.rare ?? []).flat();
        const entries = listedOperations(text);
        for (const operation of operations) {
          const lines = entries.filter(({ op }) => op === operation.op);
          assert.equal(lines.length, 1, `${descriptor.name} should list ${operation.op} once`);
          // a required argument is in the line, except in the line of rare operations, which ends with "..."
          const listed = lines[0].parameters;
          const missing = operation.required.filter((name) => !listed.includes(name));
          assert.ok(missing.length === 0 || rare.includes(operation.op) && listed.includes("..."), `${lines[0].text} lacks ${missing.join(", ")}`);
          checked += 1;
        }
      }
      assert.ok(checked > 50, `checked ${checked} operations`);
    });
  });
}
