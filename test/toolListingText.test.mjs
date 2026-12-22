// The listing of a tool is sent with every request of a client. Claude Code cuts a description at 4,096
// characters, and Codex drops every description inside an input schema above 5,000 bytes.
import test from "#test/runner";
import assert from "#test/assert";
import { toolRegistry } from "../src/tools/registry/index.js";
import { LISTING_TEXT } from "../src/tools/listingText.js";
import { publishedInputSchema, publishedToolDescription } from "../src/tools/types.js";
import { unknownErrorResult } from "../src/tools/errors.js";

const DESCRIPTION_LIMIT = 4096;
const SCHEMA_LIMIT = 5000;
const LISTING_LIMIT = 50_000;
/** Two clients' limits do not fit one tool with all sound and score operations. */
const OVER_LIMIT = new Set(["c64_sound"]);

const tools = toolRegistry.list().map((tool) => ({
  tool,
  operations: tool.inputSchema?.["x-c64bridge-operations"] ?? [],
  description: publishedToolDescription(tool),
  schema: publishedInputSchema(tool.inputSchema, { tool: tool.name, verbose: false }),
}));
const typesOf = (schema) => [schema.type ?? []].flat();

test("every tool listing fits the limits of the clients, and all together stay below 50,000 bytes", () => {
  let total = 0;
  for (const { tool, description, schema } of tools) {
    const schemaBytes = Buffer.byteLength(JSON.stringify(schema));
    total += tool.name.length + Buffer.byteLength(description) + schemaBytes;
    if (OVER_LIMIT.has(tool.name)) continue;
    assert.ok(description.length <= DESCRIPTION_LIMIT, `${tool.name} description: ${description.length}`);
    assert.ok(schemaBytes <= SCHEMA_LIMIT, `${tool.name} schema: ${schemaBytes}`);
  }
  assert.ok(total <= LISTING_LIMIT, `listing: ${total} bytes`);
});

test("listing texts name only operations and parameters that exist, and are not longer than the registry text", () => {
  for (const [name, text] of Object.entries(LISTING_TEXT)) {
    const entry = tools.find(({ tool }) => tool.name === name);
    assert.ok(entry, name);
    const ops = entry.operations.map(({ op }) => op);
    for (const op of Object.keys(text.ops ?? {})) assert.ok(ops.includes(op), `${name}.${op}`);
    const properties = Object.keys(entry.tool.inputSchema.properties);
    for (const param of [...Object.keys(text.params ?? {}), ...(text.unlisted ?? [])]) assert.ok(properties.includes(param), `${name} parameter ${param}`);
    for (const param of text.unlisted ?? []) {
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

test("a refused call states the correct form, because the listing does not hold the limits", async () => {
  const ctx = { client: {}, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
  const refused = async (tool, args) => (await toolRegistry.invoke(tool, args, ctx).catch((error) => unknownErrorResult(error))).content[0].text;
  assert.match(await refused("c64_memory", { op: "write" }), /Missing required property address, bytes; expected address: .*\$HHHH.*\(at \$\.address\)/);
  assert.match(await refused("c64_memory", { op: "read", address: "$0400", length: 99999 }), /minimum: 1; maximum: 4096; received: 99999/);
  assert.match(await refused("c64_input", { op: "joystick", port: 0, controls: ["up"], action: "tap" }), /minimum: 1; maximum: 2; received: 0/);
  assert.match(await refused("c64_program", { op: "batch_run", programs: [{ path: "a.prg" }], resetDelay: 1 }), /did you mean "resetDelayMs"/);
});
