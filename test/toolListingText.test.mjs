// The listing of a tool is sent with every request of a client. Claude Code cuts a description at 4,096
// characters, and Codex drops every description inside an input schema above 5,000 bytes.
import { readFileSync } from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { LISTING_TEXT } from "../src/tools/listingText.js";
import { publishedInputSchema, publishedToolDescription, publishedToolMeta } from "../src/tools/types.js";
import { operationsOf, readUnlistedArguments, toolHelp } from "../src/tools/toolHelp.js";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { listedOperations } from "./helpers/listingLines.mjs";
import { parseTimeline } from "../src/testing/scenario.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const DESCRIPTION_LIMIT = 4096;
const SCHEMA_LIMIT = 5000;
const LISTING_LIMIT = 18_000;
/** The tools of a usual session. Measured: a schema has about 2 characters per token, so this is about 3,300 tokens. */
const CORE_TOOLS = ["c64_program", "c64_memory", "c64_debug", "c64_graphics"];
const CORE_LIMIT = 6_700;

const tools = toolRegistry.list().map((tool) => ({
  tool,
  operations: tool.inputSchema?.["x-c64bridge-operations"] ?? [],
  description: publishedToolDescription(tool),
  schema: publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false }),
}));
const typesOf = (schema) => [schema.type ?? []].flat();

knowledgeTest(["TOOL-135"], "every tool listing fits the limits of the clients, and all together have at most 18,000 characters", () => {
  let total = 0;
  const size = ({ tool, description, schema }) => JSON.stringify({ name: tool.name, description, parameters: schema }).length;
  for (const { tool, description, schema } of tools) {
    const schemaBytes = Buffer.byteLength(JSON.stringify(schema));
    total += size({ tool, description, schema });
    assert.ok(description.length <= DESCRIPTION_LIMIT, `${tool.name} description: ${description.length}`);
    assert.ok(schemaBytes <= SCHEMA_LIMIT, `${tool.name} schema: ${schemaBytes}`);
  }
  assert.ok(total <= LISTING_LIMIT, `listing: ${total} characters`);
  const core = tools.filter(({ tool }) => CORE_TOOLS.includes(tool.name))
    .reduce((sum, entry) => sum + size(entry), 0);
  assert.ok(core <= CORE_LIMIT, `the core tools: ${core} characters`);
});

test("listing texts name only operations and parameters that exist, and are not longer than the registry text", () => {
  for (const [name, text] of Object.entries(LISTING_TEXT)) {
    const entry = tools.find(({ tool }) => tool.name === name);
    assert.ok(entry, name);
    const ops = entry.operations.map(({ op }) => op);
    for (const op of Object.keys(text.ops ?? {})) assert.ok(ops.includes(op), `${name}.${op}`);
    const properties = Object.keys(entry.tool.inputSchema.properties);
    const general = (text.unlisted ?? []).filter((param) => !param.includes("."));
    for (const param of [...Object.keys(text.params ?? {}), ...Object.keys(text.help ?? {}), ...general]) assert.ok(properties.includes(param), `${name} parameter ${param}`);
    for (const [param, shown] of Object.entries(text.params ?? {})) if (shown) assert.ok(param in entry.schema.properties, `${name}.${param} has a text but is not listed`);
    for (const op of (text.rare ?? []).flat()) assert.ok(ops.includes(op), `${name}.${op}`);
    for (const explained of text.explained ?? []) {
      const param = explained.split(".")[1];
      assert.ok(text.unlisted?.includes(param) && text.description?.includes(`${param}:`), `${name}: the description must explain ${explained}`);
    }
    for (const entryName of (text.unlisted ?? []).filter((param) => param.includes("."))) {
      const [op, param] = entryName.split(".");
      assert.ok(entry.operations.find((operation) => operation.op === op)?.optional.includes(param), `${name}.${entryName}`);
    }
    for (const param of general) {
      for (const { op, required } of entry.operations.filter((operation) => operation.required.includes(param) && !(text.rare ?? []).flat().includes(operation.op))) {
        assert.ok(listedOperations(entry.description).find((line) => line.op === op).parameters.includes(param), `${name}.${op} hides ${required}`);
      }
      assert.ok(!(param in entry.schema.properties), `${name} lists ${param}`);
    }
  }
});

test("a published property accepts no type or value that the validator refuses", () => {
  for (const { tool, schema } of tools) {
    for (const [name, property] of Object.entries(schema.properties)) {
      const full = tool.inputSchema.properties[name];
      const id = `${tool.name}.${name}`;
      assert.ok(typesOf(property).length > 0 || property.enum || property.anyOf, `${id} has neither type nor values`);
      if (typesOf(property).includes("array")) assert.ok(property.items, `${id} is an array without items, which the OpenAI API refuses`);
      if (typesOf(full).length > 0) for (const type of typesOf(property)) assert.ok(typesOf(full).includes(type), `${id} type ${type}`);
      if (full.enum && property.enum) assert.deepEqual(property.enum, full.enum, id);
      // The names of the operations are in the description; a text names the usual values where the help has all of them.
      if (full.enum && name !== "op") assert.ok(property.enum || property.description || [description, toolHelp(tool)].every((text) => text.includes(name)), `${id} lost its values`);
    }
  }
});

test("the listing states the forms of a call that its names do not show", () => {
  const schemaOf = (name) => tools.find(({ tool }) => tool.name === name);
  const property = (name, key) => schemaOf(name).schema.properties[key]?.description ?? "";
  assert.match(schemaOf("c64_debug").description, /trace\(address.*several: "irq1,irq2"/);
  assert.match(toolHelp(schemaOf("c64_debug").tool, "delete_checkpoint"), /id 0: all\./);
  assert.match(schemaOf("c64_sound").description, /audition_sfx\(.*includeScore\?/);
  assert.match(property("c64_program", "path"), /for a source \(instead of program\)/);
  assert.match(property("c64_test", "frameClock"), /counter/);
  assert.match(property("c64_memory", "condition"), /more: c64:\/\/help\/c64_memory#wait_until$/);
  assert.match(property("c64_program", "listing"), /label, line, line-line or \$C020, with commas/);
  assert.match(toolHelp(schemaOf("c64_graphics").tool, "analyze_motion"), /region: .*width, height/);
  // "SCORE" in the description of c64_sidwave stands for these two arguments.
  assert.match(schemaOf("c64_sidwave").description, / SCORE: sidwave or inputPath\. op:\n/);
});

test("the shapes that c64_test lists for a timeline step and a unit case pass its validators", async () => {
  const { schema } = tools.find(({ tool }) => tool.name === "c64_test");
  const samples = { frame: 5, at: "$C000", equals: 1, text: "READY.", index: 0, a: 1, x: 2, y: 3, name: "start" };
  /** "{frame, input: {joy2: [fire]}}" as JSON: a name without a value gets a sample, a bare word is a text. */
  const example = (key) => JSON.parse(schema.properties[key].description
    .replace(/([{,]\s*)(\w+)(?=\s*[,}])/g, (_, before, name) => `${before}${name}: ${JSON.stringify(samples[name])}`)
    .replace(/([[:]\s*)([a-z]+)(?=\s*[\],}])/g, (all, before, word) => (word === "true" ? all : `${before}"${word}"`))
    .replace(/([{,]\s*)(\w+):/g, '$1"$2":'));
  const step = example("timeline");
  assert.deepEqual(step.input, { joy2: ["fire"], key: "text" });
  assert.deepEqual(step.assert.map((entry) => Object.keys(entry)[0]), ["memory", "screenText"]);
  assert.equal(parseTimeline([step], 100).length, 1);
  const testCase = example("cases");
  const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
  const source = "* = $1000\nroutine: ldx #2\n ldy #3\n sta $c000\n cmp #1\n rts\n";
  const { structuredContent } = await toolRegistry.invoke("c64_test", { op: "unit", source, entry: "routine", cases: [testCase] }, ctx);
  assert.deepEqual([structuredContent.data.passed, structuredContent.data.total], [true, 1], JSON.stringify(structuredContent.data));
});

test("a refused call states the correct form, because the listing does not hold the limits", async () => {
  const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
  const refused = async (tool, args) => (await toolRegistry.invoke(tool, args, ctx).catch((error) => unknownErrorResult(error))).content[0].text;
  assert.match(await refused("c64_memory", { op: "write" }), /Missing required property address, bytes; expected address: .*\$HHHH.*\(at \$\.address\)/);
  assert.match(await refused("c64_memory", { op: "read", address: "$0400", length: 99999 }), /minimum: 1; maximum: 4096; received: 99999/);
  assert.match(await refused("c64_input", { op: "joystick", port: 0, controls: ["up"], action: "tap" }), /minimum: 1; maximum: 2; received: 0/);
  assert.match(await refused("c64_program", { op: "batch_run", programs: [{ path: "a.prg" }], resetDelay: 1 }), /did you mean "resetDelayMs"/);
});

const typeFits = (value, type) => ({ array: Array.isArray(value), integer: Number.isInteger(value), object: value !== null && typeof value === "object" && !Array.isArray(value) }[type] ?? typeof value === type);

/** What a call lacks for its operation, by the complete schema that the server checks. */
function callProblems(tool, args) {
  const operation = operationsOf(tool).find(({ op }) => op === args.op);
  const { required, properties } = operation?.inputSchema ?? tool.inputSchema;
  return [
    ...required.filter((name) => !(name in args)).map((name) => `lacks ${name}`),
    ...Object.entries(args).flatMap(([name, value]) => {
      const property = properties[name];
      if (!property) return [`no argument ${name}`];
      if (typesOf(property).length > 0 && !typesOf(property).some((type) => typeFits(value, type))) return [`${name} is no ${property.type}`];
      return property.enum && !property.enum.includes(value) ? [`${name} is not one of ${property.enum}`] : [];
    }),
  ];
}

// test/fixtures/entry-wishes.json was written before the listing got shorter: what users ask for, and the call that does it.
test("the listing has every argument that the wishes of users need, and their calls are valid", () => {
  const wishes = JSON.parse(readFileSync(new URL("./fixtures/entry-wishes.json", import.meta.url), "utf8"));
  assert.ok(wishes.length >= 60);
  const problems = [];
  const unseen = [];
  for (const [wish, name, args] of wishes) {
    const { tool, description, schema } = tools.find((entry) => entry.tool.name === name);
    problems.push(...callProblems(tool, args).map((problem) => `${wish}: ${problem}`));
    const line = listedOperations(description).find(({ op }) => op === args.op);
    const parameters = line?.parameters ?? Object.keys(schema.properties);
    const named = (key) => parameters.includes(key) || parameters.includes(`${key}?`) || new RegExp(`\\b${key}\\b`).test(line?.purpose ?? "");
    for (const key of Object.keys(args)) if (key !== "op" && !named(key)) unseen.push(`${name}#${args.op} ${key}`);
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(unseen, []);
});

knowledgeTest(["TOOL-134"], "an argument that the listing leaves out is accepted, also as text, and a wrong call names the correction", async () => {
  const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
  const answer = async (tool, args) => toCallToolResult(await toolRegistry.invoke(tool, args, ctx).catch((error) => unknownErrorResult(error))).content[0].text;
  let hidden = 0;
  for (const { tool, schema } of tools) {
    // A client may refuse an argument that is not in the schema only if the schema says that there are no others.
    assert.notEqual(schema.additionalProperties, false, tool.name);
    for (const { op, required, optional, inputSchema } of operationsOf(tool)) {
      for (const name of [...required, ...optional].filter((key) => !(key in schema.properties))) {
        hidden += 1;
        const types = typesOf(inputSchema.properties[name]);
        if (types.length === 0 || types.includes("string")) continue;
        const value = types.includes("boolean") ? true : types.includes("integer") || types.includes("number") ? 2 : types.includes("array") ? [1] : { a: 1 };
        assert.deepEqual(readUnlistedArguments(tool, { op, [name]: JSON.stringify(value) }), { op, [name]: value }, `${tool.name}.${op} ${name}`);
      }
    }
  }
  assert.ok(hidden > 200, `${hidden} arguments`);
  // The enums and the operations that the schema no longer has are in the answer to a wrong value.
  assert.match(await answer("c64_sound", { op: "play_preset", preset: "nope" }), /chiptune_drive.*fuer_elise/);
  assert.match(await answer("c64_drive", { op: "power" }), /allowed: load_rom, power_off, power_on, reset, set_mode;/);
  assert.match(await answer("c64_disk", { op: "mount", drive: "8", image: "a.d64", readonly: true }), /attachmentMode.*c64:\/\/help\/c64_disk#mount/s);
  assert.match(await answer("c64_test", { op: "fuzz", seed: 1 }), /Missing required property program, .*c64:\/\/help\/c64_test#fuzz/s);
});

// Claude Code finds a deferred tool by the words of its name, description and search hint; other clients ignore the hint.
test("the words of a request find its tool", () => {
  const queries = JSON.parse(readFileSync(new URL("./fixtures/tool-search-queries.json", import.meta.url), "utf8"));
  const texts = tools.map(({ tool, description }) => {
    const hint = publishedToolMeta(tool.metadata, { tool: tool.name })["anthropic/searchHint"];
    assert.ok(hint, `${tool.name} has no search hint`);
    return { name: tool.name, words: new Set(`${tool.name} ${description} ${hint}`.toLowerCase().split(/[^a-z0-9]+/)) };
  });
  const filler = new Set(["a", "the", "to", "on", "from", "did", "my", "take", "up", "c64"]);
  for (const [query, expected] of queries) {

    const words = query.toLowerCase().split(" ").filter((word) => !filler.has(word));
    const scores = texts.map(({ name, words: known }) => ({ name, score: words.filter((word) => known.has(word)).length }));
    const best = Math.max(...scores.map(({ score }) => score));
    assert.ok(best > 0 && scores.find(({ name }) => name === expected).score === best, `"${query}": ${JSON.stringify(scores.filter(({ score }) => score === best))}`);
  }
});

test("an operation that runs on more backends than its tool says so", () => {
  const { description } = tools.find(({ tool }) => tool.name === "c64_debug");
  assert.match(description.split("\n")[0], / \[vice\] op:$/);
  assert.match(description, /^- diagnose\(.*\) \[all backends\]: /m);
  assert.match(description, /; profile_border\([^)]*\) \[c64u, vice\]$/m);
});
