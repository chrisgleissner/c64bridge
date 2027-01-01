// A new element of the public interface fails here until an accepted record in doc/adr covers it (doc/adr/0022).
// test/fixtures/public-interface.json lists the elements of 2026-12-31, permitted values of arguments included. It does not grow: write a record instead.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { listKnowledgeResources } from "../src/rag/knowledgeIndex.js";
import { RESOURCE_TEMPLATES } from "../src/rag/resourceListing.js";
import { listSkillResources } from "../src/mcp/skills.js";
import { createPromptRegistry } from "../src/prompts/registry.js";
import { ROOT, coveredElements, readRecordFiles } from "./helpers/adr.mjs";

const BASELINE = path.join(ROOT, "test/fixtures/public-interface.json");
const BASELINE_SHA256 = "0927b1e5927ce4e4481b23dec1342f0a61f42450e28b8e0fadecbe6ec1a8fe66";

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(full) : entry.name.endsWith(".ts") ? [full] : [];
  });
}

const DOCUMENTED_VARIABLES = () => Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "mcp.json"), "utf8")).env);

/**
 * Variables that a source reads: by name, through a constant, by destructuring, or as text with a known prefix. A read
 * whose name cannot be followed is an element of its own (`env[expression]`), so that a new one is noticed as well.
 */
function readVariables(text) {
  const names = [...text.matchAll(/\benv(?:\??\.|(?:\?\.)?\[["'`])([A-Z]\w*)|["'`]((?:C64BRIDGE|C64U?|U2|VICE|SIDPLAY(?:FP)?|RAG)_[A-Z0-9_]+)["'`]/g)].map(([, a, b]) => a ?? b);
  for (const [, expression] of text.matchAll(/\benv(?:\?\.)?\[([^"'`\]][^\]]*|`[^\]]*\$\{[^\]]*)\]/g)) {
    const values = /^\w+$/.test(expression) ? [...text.matchAll(new RegExp(`\\b${expression}\\b(?:\\s*:[^=\\n]+)?\\s*=\\s*["'\`]([^"'\`]+)["'\`]`, "g"))].map(([, value]) => value) : [];
    names.push(...(values.length > 0 ? values : [`env[${expression}]`]));
  }
  for (const [, list] of text.matchAll(/\{([^{}]*)\}(?:\s*:[^=\n]+)?\s*=\s*(?:process\.)?env\b(?!\s*[.[?])/g)) names.push(...list.split(",").map((entry) => entry.split(/[:=]/)[0].trim()).filter(Boolean));
  for (const [, name] of text.matchAll(/\b(\w+)(?:\s*:[^=\n,)]+)?\s*=\s*process\.env\b(?!\s*[.[?])/g)) if (name !== "env") names.push(`${name} = process.env`);
  return names;
}

function environmentVariables() {
  return [...DOCUMENTED_VARIABLES(), ...readVariables(sourceFiles(path.join(ROOT, "src")).map((file) => fs.readFileSync(file, "utf8")).join("\n"))];
}

/** The fields that a schema names, with the fields inside them: `steps`, `steps[].wait`. */
function schemaFields(schema, prefix = "", seen = []) {
  if (!schema || typeof schema !== "object" || seen.includes(schema)) return [];
  const inner = [...seen, schema];
  return [
    ...Object.entries(schema.properties ?? {}).flatMap(([key, value]) => [`${prefix}${key}`, ...schemaFields(value, `${prefix}${key}.`, inner)]),
    ...[schema.items].flat().flatMap((item) => schemaFields(item, `${prefix.replace(/\.$/, "")}[].`, inner)),
    ...["anyOf", "oneOf", "allOf"].flatMap((key) => (schema[key] ?? []).flatMap((option) => schemaFields(option, prefix, inner))),
    ...(schema.additionalProperties && typeof schema.additionalProperties === "object" ? schemaFields(schema.additionalProperties, `${prefix}*.`, inner) : []),
  ];
}

/** The permitted values that a schema names, each with its field: `[format, "fli"]`. */
function schemaValues(schema, field = "", seen = []) {
  if (!schema || typeof schema !== "object" || seen.includes(schema)) return [];
  const inner = [...seen, schema];
  const at = (key) => (field ? `${field}.${key}` : key);
  return [
    ...[...(schema.enum ?? []), ...(schema.const === undefined ? [] : [schema.const])].map((value) => [field, value]),
    ...Object.entries(schema.properties ?? {}).flatMap(([key, value]) => schemaValues(value, at(key), inner)),
    ...[schema.items].flat().flatMap((item) => schemaValues(item, `${field}[]`, inner)),
    ...["anyOf", "oneOf", "allOf"].flatMap((key) => (schema[key] ?? []).flatMap((option) => schemaValues(option, field, inner))),
    ...(schema.additionalProperties && typeof schema.additionalProperties === "object" ? schemaValues(schema.additionalProperties, at("*"), inner) : []),
  ];
}

function toolElements(tools) {
  // Every operation refuses arguments that it does not name; one that takes others is an element of its own.
  const args = (name, schema, keys = []) => [
    ...new Set([...keys, ...schemaFields(schema).filter((field) => field !== "op")]),
  ].map((key) => `argument ${name}(${key})`).concat(
    schemaValues(schema).filter(([field]) => field !== "op").map(([field, value]) => `value ${name}(${field})=${value}`),
  ).concat(schema?.additionalProperties === false ? [] : [`further arguments ${name}`]);
  return tools.flatMap(({ name, inputSchema }) => {
    const operations = inputSchema?.["x-c64bridge-operations"] ?? [];
    return [`tool ${name}`, ...(operations.length > 0 ? [] : args(name, inputSchema)), ...operations.flatMap((operation) => [
      `operation ${name}.${operation.op}`, ...args(`${name}.${operation.op}`, operation.inputSchema, [...operation.required, ...operation.optional]),
    ])];
  });
}

const promptElements = (prompts) => prompts.flatMap(({ descriptor, arguments: args = [] }) => [`prompt ${descriptor.name}`, ...args.flatMap(({ name, options = [] }) => [
  `argument prompt ${descriptor.name}(${name})`, ...options.map((value) => `value prompt ${descriptor.name}(${name})=${value}`),
])]);

function publicInterface() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  return [...new Set([
    ...toolElements(toolRegistry.list()),
    ...listKnowledgeResources().map(({ uri }) => `resource ${uri}`),
    ...RESOURCE_TEMPLATES.map(({ uriTemplate }) => `resource template ${uriTemplate}`),
    ...listSkillResources().map(({ uri }) => `skill ${uri}`),
    ...promptElements(createPromptRegistry().list()),
    ...environmentVariables().map((name) => `variable ${name}`),
    ...Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }).map((name) => `dependency ${name}`),
  ])].sort();
}

const uncovered = (elements, baseline, covered) => elements.filter((element) => !baseline.has(element) && !covered.has(element));

test("every element of the public interface is in the list of 2026-12-31 or covered by an accepted record", () => {
  const baseline = new Set(JSON.parse(fs.readFileSync(BASELINE, "utf8")));
  const elements = publicInterface();
  for (const kind of ["tool", "operation", "argument", "value", "resource", "resource template", "skill", "prompt", "variable", "dependency"]) {
    assert.ok(elements.some((element) => element.startsWith(`${kind} `)), `the interface has a ${kind}`);
  }
  assert.deepEqual(uncovered(elements, baseline, coveredElements(readRecordFiles())), [],
    "new interface elements need an accepted record with the line \"Covers: `<element>`\" in its section Decision (doc/adr/README.md, Write a record)");
});

test("a new tool, operation or argument is reported until it is covered", () => {
  const inputSchema = { type: "object", properties: { op: {}, path: {}, fast: { type: "array", items: { type: "object", properties: { step: {} } } } }, additionalProperties: false };
  const tools = (schema) => [{ name: "c64_x", inputSchema: { "x-c64bridge-operations": [{ op: "run", required: ["path"], optional: ["fast"], inputSchema: schema }] } }];
  const elements = toolElements(tools(inputSchema));
  assert.deepEqual(elements, ["tool c64_x", "operation c64_x.run", "argument c64_x.run(path)", "argument c64_x.run(fast)", "argument c64_x.run(fast[].step)"]);
  assert.deepEqual(toolElements(tools({ ...inputSchema, additionalProperties: true })).at(-1), "further arguments c64_x.run");
  assert.deepEqual(uncovered(elements, new Set(elements.slice(0, 3)), new Set()), ["argument c64_x.run(fast)", "argument c64_x.run(fast[].step)"]);
  assert.deepEqual(uncovered(elements, new Set(elements.slice(0, 3)), new Set(elements.slice(3))), []);
});

test("a new permitted value of an argument is reported until it is covered", () => {
  const inputSchema = (values) => ({ type: "object", properties: { op: { const: "run" }, mode: { enum: values }, list: { type: "array", items: { enum: ["a"] } } }, additionalProperties: false });
  const elements = (values) => toolElements([{ name: "c64_x", inputSchema: { "x-c64bridge-operations": [{ op: "run", required: [], optional: [], inputSchema: inputSchema(values) }] } }]);
  const baseline = new Set(elements(["old"]));
  assert.ok(baseline.has("value c64_x.run(mode)=old") && baseline.has("value c64_x.run(list[])=a"));
  assert.ok(![...baseline].some((element) => element.includes("(op)")));
  assert.deepEqual(uncovered(elements(["old", "new"]), baseline, new Set()), ["value c64_x.run(mode)=new"]);
  assert.deepEqual(uncovered(elements(["old", "new"]), baseline, new Set(["value c64_x.run(mode)=new"])), []);
});

test("a variable is found by name, through a constant, by destructuring and through another name of the environment", () => {
  assert.deepEqual(readVariables("process.env.ONE"), ["ONE"]);
  assert.deepEqual(readVariables('process.env["TWO"]'), ["TWO"]);
  assert.deepEqual(readVariables('const N = "THREE";\nprocess.env[N]'), ["THREE"]);
  assert.deepEqual(readVariables("const { FOUR, FIVE: five = 1 } = process.env;"), ["FOUR", "FIVE"]);
  assert.deepEqual(readVariables("process.env[pick(name)]"), ["env[pick(name)]"]);
  assert.deepEqual(readVariables("const all = process.env;\nall.SIX"), ["all = process.env"]);
  assert.deepEqual(readVariables('flag("VICE_SEVEN")'), ["VICE_SEVEN"]);
});

test("a new argument of a prompt is reported", () => {
  assert.deepEqual(promptElements([{ descriptor: { name: "p" }, arguments: [{ name: "a", options: ["x"] }] }]), ["prompt p", "argument prompt p(a)", "value prompt p(a)=x"]);
});

test("the list of 2026-12-31 is unchanged", () => {
  const text = fs.readFileSync(BASELINE, "utf8").replaceAll("\r\n", "\n");
  assert.equal(createHash("sha256").update(text).digest("hex"), BASELINE_SHA256,
    "do not add elements to test/fixtures/public-interface.json; only the maintainer decides on a change of this list");
});
