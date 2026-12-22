// The listing of a tool is sent with every request of a client. Claude Code cuts a description at 4,096
// characters, and Codex drops every description inside an input schema above 5,000 bytes.
import { readFileSync } from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { LISTING_TEXT } from "../src/tools/listingText.js";
import { publishedInputSchema, publishedToolDescription, publishedToolMeta } from "../src/tools/types.js";
import { parseTimeline } from "../src/testing/scenario.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const DESCRIPTION_LIMIT = 4096;
const SCHEMA_LIMIT = 5000;
const LISTING_LIMIT = 42_000;
/** The tools of a usual session. Measured: a schema has about 2 characters per token, so this is about 5,500 tokens. */
const CORE_TOOLS = ["c64_program", "c64_memory", "c64_debug", "c64_graphics"];
const CORE_LIMIT = 11_000;

const tools = toolRegistry.list().map((tool) => ({
  tool,
  operations: tool.inputSchema?.["x-c64bridge-operations"] ?? [],
  description: publishedToolDescription(tool),
  schema: publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false }),
}));
const typesOf = (schema) => [schema.type ?? []].flat();

test("every tool listing fits the limits of the clients, and all together stay below 42,000 bytes", () => {
  let total = 0;
  for (const { tool, description, schema } of tools) {
    const schemaBytes = Buffer.byteLength(JSON.stringify(schema));
    total += tool.name.length + Buffer.byteLength(description) + schemaBytes;

    assert.ok(description.length <= DESCRIPTION_LIMIT, `${tool.name} description: ${description.length}`);
    assert.ok(schemaBytes <= SCHEMA_LIMIT, `${tool.name} schema: ${schemaBytes}`);
  }
  assert.ok(total <= LISTING_LIMIT, `listing: ${total} bytes`);
  const core = tools.filter(({ tool }) => CORE_TOOLS.includes(tool.name))
    .reduce((sum, { tool, description, schema }) => sum + JSON.stringify({ name: tool.name, description, parameters: schema }).length, 0);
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
    for (const param of Object.keys(text.params ?? {})) assert.ok(param in entry.schema.properties, `${name}.${param} has a text but is not listed`);
    for (const op of (text.rare ?? []).flat()) assert.ok(ops.includes(op), `${name}.${op}`);
    for (const entryName of (text.unlisted ?? []).filter((param) => param.includes("."))) {
      const [op, param] = entryName.split(".");
      assert.ok(entry.operations.find((operation) => operation.op === op)?.optional.includes(param), `${name}.${entryName}`);
    }
    for (const param of general) {
      assert.ok(entry.operations.every(({ required }) => !required.includes(param)), `${name} hides the required parameter ${param}`);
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
      if (typesOf(full).length > 0) for (const type of typesOf(property)) assert.ok(typesOf(full).includes(type), `${id} type ${type}`);
      if (full.enum && property.enum) assert.deepEqual(property.enum, full.enum, id);
      if (full.enum) assert.ok(property.enum, `${id} lost its values`);
    }
  }
});

test("the listing states the forms of a call that its names do not show", () => {
  const schemaOf = (name) => tools.find(({ tool }) => tool.name === name);
  const property = (name, key) => schemaOf(name).schema.properties[key]?.description ?? "";
  assert.match(schemaOf("c64_debug").description, /trace\(address.*several: "irq1,irq2"/);
  assert.match(schemaOf("c64_debug").description, /delete_checkpoint\(id\): id 0: all/);
  assert.match(schemaOf("c64_sound").description, /audition_sfx\(.*includeScore\?\).*score/);
  assert.match(property("c64_program", "path"), /for a source \(instead of program\)/);
  assert.match(property("c64_test", "frameClock"), /counter/);
  assert.match(property("c64_memory", "condition"), /comparison: c64:\/\/help\/c64_memory#wait_until$/);
  assert.match(property("c64_program", "listing"), /label, line, line-line or \$C020, with commas/);
  assert.match(property("c64_graphics", "region"), /width, height/);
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
  assert.deepEqual(step.assert.map((entry) => Object.keys(entry)[0]), ["memory", "screenText", "sprite"]);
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
  assert.match(description.split("\n")[0], / \[vice\]$/);
  assert.match(description, /^- diagnose\(.*\) \[all backends\]: /m);
  assert.match(description, /^- profile_border\(.*\) \[c64u, vice\]: /m);
});
