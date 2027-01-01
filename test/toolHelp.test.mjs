// tools/list leaves out rare arguments and operations; c64://help/<tool>#<op> has all of them, and an error names it.
import test from "#test/runner";
import assert from "#test/assert";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { operationsOf, readUnlistedArguments, toolHelp } from "../src/tools/toolHelp.js";
import { publishedInputSchema, publishedToolDescription } from "../src/tools/types.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { listedOperations } from "./helpers/listingLines.mjs";

const tool = (name) => toolRegistry.list().find((entry) => entry.name === name);
const context = { client: { getActiveBackendType: () => "vice" }, rag: {}, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} };
const call = async (name, args) => toCallToolResult(await toolRegistry.invoke(name, args, context).catch((error) => unknownErrorResult(error))).content[0].text;

knowledgeTest(["TOOL-997"], "an operation whose line hides an argument says so with ..., and the help names every argument with its type", () => {
  for (const entry of toolRegistry.list()) {
    const lines = listedOperations(publishedToolDescription(entry));
    for (const { op, required, optional } of operationsOf(entry)) {
      const listed = lines.find((line) => line.op === op);
      assert.ok(listed, `${entry.name}.${op} is listed`);
      const { text: line, parameters: shown } = listed;
      const complete = [...required, ...optional].every((name) => shown.includes(name) || shown.includes(`${name}?`));
      const several = listed.shared > 1; // a line for several operations has ... if one of them hides an argument
      if (!complete || !several) assert.equal(shown.includes("..."), !complete, `${entry.name}.${op}: ${line}`);
      for (const name of shown.filter((text) => text !== "...")) assert.ok(name.endsWith("?") ? optional.includes(name.slice(0, -1)) : required.includes(name), `${entry.name}.${op}: ${name}`);
      const help = toolHelp(entry, op);
      for (const name of required) assert.match(help, new RegExp(`^- ${name} \\(required\\): \\S`, "m"), `${entry.name}.${op}`);
      for (const name of optional) assert.match(help, new RegExp(`^- ${name}: \\S`, "m"), `${entry.name}.${op}`);
      assert.ok(help.length <= 4000, `${entry.name}.${op}: ${help.length}`);
    }
  }
});

test("the published schema has the listed parameters whose values the line does not show; the line of similar operations is shared", () => {
  const schemaOf = (name) => publishedInputSchema(tool(name).inputSchema, { tool: name, verbose: false });
  const { properties } = schemaOf("c64_memory");
  // values, a text, or needed by a usual operation
  assert.deepEqual([properties.format.enum, typeof properties.bank.description, properties.timeoutMs], [["hex", "dump"], "string", { type: "integer" }]);
  assert.ok(!("length" in properties), "an optional number without a text is only in the line");
  assert.deepEqual(properties.op, { type: "string" });
  assert.deepEqual(Object.keys(schemaOf("c64_batch").properties), ["commands", "stopOnError"]);
  const graphics = schemaOf("c64_graphics").properties;
  // Offered for glyphs only, in the line of convert_font: rows of pixels made sprites dearer and worse.
  assert.ok(!("pixels" in graphics));
  assert.match(graphics.svg.description, /<animate>/);
  assert.ok(!("goldenPath" in graphics) && !("cellWidth" in graphics) && !("maxWidth" in graphics));
  assert.match(publishedToolDescription(tool("c64_graphics")), /^- convert_font, convert_tiles, convert_upic\(\.\.\.\): Charset: style, glyphs as pixels "A:\\n\.\.11"; tiles, map: as convert_sprites; <g class=sprite>: sprites on them\. Upic\.$/m);
  // The complete schema is still there for a client that asks for it.
  assert.ok(publishedInputSchema(tool("c64_memory").inputSchema, { tool: "c64_memory", verbose: true }).properties.op.enum.includes("wait_until"));
});

test("the help of an operation has types, limits, defaults, texts, backends and an example", () => {
  const help = toolHelp(tool("c64_program"), "batch_run,load_prg");
  assert.match(help, /^# c64_program\n\n## batch_run\nRun multiple PRG\/CRT programs with post-run assertions\.\nBackends: c64u, u2, vice\.\n- programs \(required\): array of \{path: string, assertions\?: array of \{type: "screen_contains" \| /);
  assert.match(help, /, at most 64 entries\. \{path, assertions: \[\{type: screen_contains, pattern: text\}/);
  assert.match(help, /^- durationMs: integer 1-600000, default 2000\. /m);
  assert.match(help, /\n\n## load_prg\n/);
  assert.match(toolHelp(tool("c64_debug"), "create_checkpoint"), /^- label: string, at most 64 characters\. /m);
  assert.match(toolHelp(tool("c64_graphics"), "convert_sprites"), /^- cellWidth: integer\. Pixels of one picture in the sheet, up to 192; default: the size of the drawing, or 24\.$/m);
  assert.match(toolHelp(tool("c64_memory"), "wait_until"), /^Example: \{"op":"wait_until"/m);
  // an unknown name returns the help of the tool
  assert.match(toolHelp(tool("c64_memory"), "nope"), /^## read\n[^]*^## find_variable\n/m);
  assert.match(toolHelp(tool("c64_batch")), /^# c64_batch\n[^]*commands: array of /m);
});

knowledgeTest(["TOOL-997"], "an error about a missing or unknown argument names the help of the operation", async () => {
  assert.match(await call("c64_graphics", { op: "convert_upic", inputPath: "a.png", outputDir: "out" }), /^Missing required property name; .* All arguments: c64:\/\/help\/c64_graphics#convert_upic$/m);
  assert.match(await call("c64_memory", { op: "read", adress: "$0400" }), /did you mean "address"\?.* All arguments: c64:\/\/help\/c64_memory#read/);
  assert.doesNotMatch(await call("c64_memory", { op: "read", address: "$0400", length: 99999 }), /c64:\/\/help/);
});

knowledgeTest(["TOOL-997"], "an argument without a listed type is read as the type that the operation expects", () => {
  const read = (name, args) => readUnlistedArguments(tool(name), args);
  assert.deepEqual(read("c64_memory", { op: "search_memory", startAddress: "$0800", maxResults: "20", includeIo: "true" }), { op: "search_memory", startAddress: "$0800", maxResults: 20, includeIo: true });
  assert.deepEqual(read("c64_graphics", { op: "convert_sprites", name: "7", cellWidth: "24", sharedColors: "[1, 2]", overlay: "true" }), { op: "convert_sprites", name: "7", cellWidth: 24, sharedColors: [1, 2], overlay: true });
  assert.deepEqual(read("c64_debug", { op: "set_registers", writes: '[{"name":"A","value":1}]' }).writes, [{ name: "A", value: 1 }]);
  // a wrong text stays as it is, so the validator names the correct form; a listed argument is not read
  assert.deepEqual(read("c64_graphics", { op: "convert_sprites", cellWidth: "wide", cellHeight: "1.5" }), { op: "convert_sprites", cellWidth: "wide", cellHeight: "1.5" });
  assert.deepEqual(read("c64_memory", { op: "wait_for_text", timeoutMs: "16", other: "1" }), { op: "wait_for_text", timeoutMs: "16", other: "1" });
  assert.deepEqual([read("c64_memory", undefined), read("c64_memory", { op: "nope", a: "1" })], [undefined, { op: "nope", a: "1" }]);
});

test("no argument in the help is without a type", () => {
  const without = toolRegistry.list().flatMap((entry) => toolHelp(entry).split("\n").filter((line) => line.includes("any value")).map((line) => `${entry.name} ${line}`));
  assert.deepEqual(without, []);
  const scenario = toolHelp(tool("c64_test"), "run_scenario");
  assert.match(scenario, /^- mode: "auto" \| "exact" \| "tolerance"/m);
  assert.match(scenario, /tapeAddress\?: integer 1024-53247/);
  assert.match(toolHelp(tool("c64_test"), "unit"), /^- entry \(required\): string or integer/m);
});
