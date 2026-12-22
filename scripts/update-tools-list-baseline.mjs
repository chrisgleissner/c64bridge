#!/usr/bin/env node
// Records new operations and tools in test/fixtures/tools-list-operation-bytes.json after `npm run build`.
// Never raises an existing entry and refuses to record a new operation over the per-operation limit
// or a new tool over its remainder limit. Removes entries that have no live operation or tool.
import { writeFileSync } from "node:fs";
import { toolRegistry } from "../dist/tools/registry/index.js";
import { publishedInputSchema, publishedToolDescription, publishedToolMeta } from "../dist/tools/types.js";
import {
  BASELINE_URL, NEW_TOOL_REMAINDER_LIMIT, OPERATION_BYTE_LIMIT, measureListing, readBaseline,
} from "../test/helpers/toolsListBudget.mjs";

delete process.env.C64BRIDGE_VERBOSE_SCHEMA;
const registered = toolRegistry.list();
const listed = registered.map((tool) => ({
  name: tool.name,
  title: tool.metadata.summary,
  description: publishedToolDescription(tool),
  inputSchema: publishedInputSchema(tool.inputSchema, { tool: tool.name }),
  ...(tool.annotations ? { annotations: tool.annotations } : {}),
  _meta: publishedToolMeta(tool.metadata),
}));
const measured = measureListing(listed, registered);
const baseline = readBaseline();
const next = { operations: {}, tools: {} };
const refused = [...measured.problems];
for (const [key, bytes] of Object.entries(measured.operations)) {
  if (key in baseline.operations) next.operations[key] = Math.min(bytes, baseline.operations[key]);
  else if (bytes > OPERATION_BYTE_LIMIT) refused.push(`${key} is ${bytes} bytes, over ${OPERATION_BYTE_LIMIT}; shorten it`);
  else next.operations[key] = bytes;
}
for (const [key, bytes] of Object.entries(measured.tools)) {
  if (key in baseline.tools) next.tools[key] = Math.min(bytes, baseline.tools[key]);
  else if (bytes > NEW_TOOL_REMAINDER_LIMIT) refused.push(`${key} remainder is ${bytes} bytes, over ${NEW_TOOL_REMAINDER_LIMIT}`);
  else next.tools[key] = bytes;
}
if (refused.length > 0) {
  console.error(refused.join("\n"));
  process.exit(1);
}
writeFileSync(BASELINE_URL, `${JSON.stringify(next, null, 2)}\n`);
console.log(`baseline: ${Object.keys(next.operations).length} operations, ${Object.keys(next.tools).length} tools`);
