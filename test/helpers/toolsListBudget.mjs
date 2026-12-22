import { readFileSync } from "node:fs";

export const TOOLS_LIST_TOTAL_LIMIT = 96_000;
export const OPERATION_BYTE_LIMIT = 450;
/** Growth allowed for a tool's remainder over its recorded baseline (one normal shared property). */
export const REMAINDER_SLACK = 450;
/** Limit for the remainder of a tool that is not in the baseline. */
export const NEW_TOOL_REMAINDER_LIMIT = 900;
export const BASELINE_URL = new URL("../fixtures/tools-list-operation-bytes.json", import.meta.url);

export function readBaseline() {
  return JSON.parse(readFileSync(BASELINE_URL, "utf8"));
}

/** The operations of a line: "- op(...)" or, for similar rare operations, "- op, op(...)", which share the bytes of the line. */
const namesOf = (line) => line.slice(2).split(/[(:]/)[0].split(/, | \[/);

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value));

/**
 * Measures a tools/list result against the registry descriptors.
 * operations: bytes one operation adds (its description line, its op enum entry and the flattened
 *   properties that no other operation of the tool uses).
 * tools: remainder per tool = whole listed tool minus the attributed operation bytes. It covers
 *   properties shared by several operations, the tool description, title, annotations and _meta.
 *   A tool without operations (c64_batch) is measured as a whole.
 * problems: structural errors (missing description line, newline in an operation description).
 */
export function measureListing(listedTools, registeredTools) {
  const operations = {};
  const tools = {};
  const problems = [];
  for (const listed of listedTools) {
    const registered = registeredTools.find(({ name }) => name === listed.name);
    const ops = registered?.inputSchema?.["x-c64bridge-operations"] ?? [];
    const users = new Map();
    for (const operation of ops) {
      for (const key of [...operation.required, ...operation.optional]) {
        users.set(key, [...(users.get(key) ?? []), operation.op]);
      }
    }
    const lines = `${listed.description ?? ""}\n${listed.inputSchema?.description ?? ""}`
      .split("\n")
      .filter((line) => line.startsWith("- "));
    let attributed = 0;
    for (const operation of ops) {
      const id = `${listed.name}.${operation.op}`;
      if (/[\r\n]/.test(operation.description ?? "")) problems.push(`${id} description contains a newline`);
      const line = lines.find((entry) => namesOf(entry).includes(operation.op));
      if (line === undefined) {
        problems.push(`${id} has no description line in tools/list`);
        continue;
      }
      let bytes = Math.ceil(bytesOf(line) / namesOf(line).length) + bytesOf(operation.op) + 1;
      for (const [key, owners] of users) {
        if (owners.length === 1 && owners[0] === operation.op) {
          bytes += bytesOf(key) + bytesOf(listed.inputSchema.properties[key] ?? {}) + 2;
        }
      }
      operations[id] = bytes;
      attributed += bytes;
    }
    tools[listed.name] = bytesOf(listed) - attributed;
  }
  return { operations, tools, problems };
}

/** Violations of the budget; baseline = { operations, tools }. */
export function budgetViolations({ operations, tools, problems }, baseline) {
  const violations = [...problems];
  for (const [key, bytes] of Object.entries(operations)) {
    const recorded = key in baseline.operations;
    const allowed = recorded ? baseline.operations[key] : OPERATION_BYTE_LIMIT;
    if (bytes > allowed) violations.push(`${key} is ${bytes} bytes, limit ${allowed} (${recorded ? "recorded baseline" : "new operation"})`);
  }
  for (const [key, bytes] of Object.entries(tools)) {
    const recorded = key in baseline.tools;
    const allowed = recorded ? baseline.tools[key] + REMAINDER_SLACK : NEW_TOOL_REMAINDER_LIMIT;
    if (bytes > allowed) violations.push(`${key} remainder is ${bytes} bytes, limit ${allowed} (${recorded ? "baseline + slack" : "new tool"})`);
  }
  for (const key of Object.keys(baseline.operations)) {
    if (!(key in operations)) violations.push(`baseline operation ${key} has no live operation; remove it`);
  }
  for (const key of Object.keys(baseline.tools)) {
    if (!(key in tools)) violations.push(`baseline tool ${key} has no live tool; remove it`);
  }
  return violations;
}
