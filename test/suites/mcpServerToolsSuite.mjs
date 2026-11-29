import test from "#test/runner";
import assert from "#test/assert";
import { ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { publishedInputSchema } from "../../src/tools/types.js";
import { readFileSync, writeFileSync } from "node:fs";

export const TOOLS_LIST_TOTAL_LIMIT = 96_000;
export const OPERATION_BYTE_LIMIT = 450;
const BASELINE_URL = new URL("../fixtures/tools-list-operation-bytes.json", import.meta.url);

/**
 * Bytes one operation adds to tools/list: its line in the tool description, its entry in the
 * op enum, and the flattened properties that no other operation of the tool uses.
 * Properties shared with other operations are not attributed to any single operation.
 */
export function measureOperationBytes(listedTools) {
  const sizes = {};
  for (const listed of listedTools) {
    const registered = toolRegistry.list().find(({ name }) => name === listed.name);
    const operations = registered?.inputSchema?.["x-c64bridge-operations"] ?? [];
    const users = new Map();
    for (const operation of operations) {
      for (const key of [...operation.required, ...operation.optional]) {
        users.set(key, [...(users.get(key) ?? []), operation.op]);
      }
    }
    const lines = `${listed.description ?? ""}\n${listed.inputSchema?.description ?? ""}`.split("\n").filter((line) => line.startsWith("- "));
    for (const operation of operations) {
      const line = lines.find((entry) => entry.startsWith(`- ${operation.op}:`) || entry.startsWith(`- ${operation.op} `));
      let bytes = Buffer.byteLength(JSON.stringify(line ?? "")) + Buffer.byteLength(JSON.stringify(operation.op)) + 1;
      for (const [key, owners] of users) {
        if (owners.length === 1 && owners[0] === operation.op) {
          bytes += Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(JSON.stringify(listed.inputSchema.properties[key] ?? {})) + 2;
        }
      }
      sizes[`${listed.name}.${operation.op}`] = bytes;
    }
  }
  return sizes;
}

/**
 * Operations in the baseline may not grow. Operations missing from the baseline are new and must
 * stay within OPERATION_BYTE_LIMIT, so adding an operation needs no baseline edit.
 */
export function operationBudgetViolations(sizes, baseline) {
  const violations = [];
  for (const [key, bytes] of Object.entries(sizes)) {
    const allowed = key in baseline ? baseline[key] : OPERATION_BYTE_LIMIT;
    if (bytes > allowed) {
      violations.push(`${key} is ${bytes} bytes, limit ${allowed}${key in baseline ? " (recorded baseline)" : " (new operation)"}`);
    }
  }
  return violations;
}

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
        assert.equal(listed.description, descriptor.description, "description should match registry");
        if (descriptor.inputSchema) {
          assert.deepEqual(
            stripUndefinedDeep(listed.inputSchema),
            stripUndefinedDeep(publishedInputSchema(descriptor.inputSchema, { verbose: false })),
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
      const soundSchema = JSON.stringify(listResult.tools.find(({ name }) => name === "c64_sound").inputSchema);
      for (const name of ["chiptune_drive", "stereo_echo", "wall_of_sid"]) {
        assert.ok(soundSchema.includes(`"${name}"`), `play_preset advertises ${name}`);
      }
      for (const tool of listResult.tools) {
        assert.ok(
          !("x-c64bridge-operations" in (tool.inputSchema ?? {})),
          `${tool.name} should not publish x-c64bridge-operations`,
        );
      }
    });
  });

  test("each operation adds at most its recorded baseline, or 450 bytes when new, to tools/list", async () => {
    await withSharedMcpClient(async ({ client }) => {
      const listResult = await client.request({ method: "tools/list", params: {} }, ListToolsResultSchema);
      const sizes = measureOperationBytes(listResult.tools);
      if (process.env.UPDATE_TOOLS_LIST_BASELINE === "1") {
        const baseline = JSON.parse(readFileSync(BASELINE_URL, "utf8"));
        // Records operations missing from the baseline; never raises or removes an entry.
        for (const [key, bytes] of Object.entries(sizes)) {
          if (!(key in baseline)) baseline[key] = bytes;
        }
        writeFileSync(BASELINE_URL, `${JSON.stringify(baseline, null, 2)}\n`);
      }
      const baseline = JSON.parse(readFileSync(BASELINE_URL, "utf8"));
      assert.deepEqual(operationBudgetViolations(sizes, baseline), []);
    });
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
      assert.match(listed.get("c64_system").inputSchema.description, /\n- poweroff \[c64u, vice\] \[destructive\]: /);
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
        const text = listed.get(descriptor.name).inputSchema.description;
        for (const operation of operations) {
          const line = text.split("\n").find((entry) => entry.startsWith(`- ${operation.op} `) || entry.startsWith(`- ${operation.op}:`));
          assert.ok(line, `${descriptor.name} description should list op ${operation.op}`);
          if (operation.required.length > 0) {
            assert.ok(line.includes(`Required: ${operation.required.join(", ")}.`), `${descriptor.name}.${operation.op}: ${line}`);
          }
          for (const name of operation.optional) {
            assert.ok(line.includes(name), `${descriptor.name}.${operation.op} should name optional ${name}`);
          }
          checked += 1;
        }
      }
      assert.ok(checked > 50, `checked ${checked} operations`);
    });
  });
}
