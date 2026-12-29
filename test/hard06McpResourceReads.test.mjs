import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "./helpers/knowledge.mjs";
import { registerHarnessSuite, withSharedMcpClient } from "./helpers/mcpTestHarness.mjs";
import { ListResourcesResultSchema, ListResourceTemplatesResultSchema, ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHarnessSuite("hard06-mcp-resource-reads");

knowledgeTest(["TOOL-131"], "resources/templates/list names the families that are read by name, and each template gives a readable URI", async () => {
  await withSharedMcpClient(async ({ client }) => {
    const { resourceTemplates } = await client.request({ method: "resources/templates/list", params: {} }, ListResourceTemplatesResultSchema);
    const examples = { "c64://help/{tool}": "c64_memory", "c64://skills/{name}": "sid-music", "c64://sound/examples/{name}": "funk_bass" };
    assert.deepEqual(resourceTemplates.map(({ uriTemplate }) => uriTemplate), Object.keys(examples));
    for (const { uriTemplate, name } of resourceTemplates) {
      assert.ok(name.length > 0);
      const uri = uriTemplate.replace(/\{\w+\}/, examples[uriTemplate]);
      const { contents } = await client.request({ method: "resources/read", params: { uri } }, ReadResourceResultSchema);
      assert.ok(contents[0].text.length > 100, uri);
    }
  });
});

knowledgeTest(["TOOL-669e", "TOOL-669f"], "a resource link with a #fragment (as c64_rag returns) reads that section", async () => {
  await withSharedMcpClient(async ({ client }) => {
    const read = async (uri) => (await client.request({ method: "resources/read", params: { uri } }, ReadResourceResultSchema)).contents[0];
    const plain = await read("c64://gamedev/genres-action");
    const section = await read("c64://gamedev/genres-action#2");
    assert.equal(section.uri, "c64://gamedev/genres-action#2");
    assert.ok(section.text.startsWith(plain.text.split("\n")[0]));
    assert.match(section.text, /^> Other sections .*1\. Single-screen arcade and maze; 3\. Shoot/m);
    assert.match(section.text, /^## 2\. Platformer/m);
    assert.equal(/^## 3\./m.test(section.text), false);
    assert.ok(plain.text.length <= 4000, `${plain.text.length} characters`);
    assert.match(plain.text, /^> The document has \d+\.\d KB\. Read a section with #number or #name, several with commas, all with #all\. Sections: 1\. Single-screen arcade and maze \(\d/m);
    assert.ok((await read("c64://gamedev/genres-action#all")).text.includes(section.text.slice(section.text.indexOf("## 2. "))));
    const unknown = await read("c64://memory/map#no-such-section");
    assert.match(unknown.text, /^> This document has no section "no-such-section"/);
    assert.ok(unknown.text.endsWith((await read("c64://memory/map")).text));
    const large = await read("c64://sound/sidsource/spec#1");
    assert.ok(large.text.length < 4200, `${large.text.length} characters`);
    const names = /Sections: (.*)\.$/m.exec(large.text)[1].split("; ").map((name) => name.replace(/ \([\d.]+ KB\)$/, ""));
    assert.ok(names.length > 5);
    assert.match((await read(`c64://sound/sidsource/spec#${encodeURIComponent(names[2])}`)).text, /^> \d+ other sections; the URI without # lists them\.$/m);
    assert.match((await read("c64://skills/memory-debug#Validation")).text, /^> Other sections/m);
    // A skill starts with its first steps; a source answers with lines.
    assert.match((await read("c64://skills/game-development")).text, /^## Intent/);
    assert.equal((await read("c64://gamedev/exemplar/src/main.asm#2-3")).text.split("\n").length, 2);
  });
});

knowledgeTest(["TOOL-997"], "c64://help/<tool> answers with the arguments of a tool, and #<op> with the ones of an operation", async () => {
  await withSharedMcpClient(async ({ client }) => {
    const read = async (uri) => (await client.request({ method: "resources/read", params: { uri } }, ReadResourceResultSchema)).contents[0];
    const one = await read("c64://help/c64_memory#wait_until");
    assert.deepEqual([one.uri, one.mimeType], ["c64://help/c64_memory#wait_until", "text/markdown"]);
    assert.match(one.text, /^# c64_memory\n/);
    assert.match(one.text, /^- condition \(required\): /m);
    assert.doesNotMatch(one.text, /^## read$/m);
    const two = (await read("c64://help/c64_graphics#convert_font,convert_tiles")).text;
    assert.deepEqual(two.match(/^## .*/gm), ["## convert_font", "## convert_tiles"]);
    const whole = (await read("c64://help/c64_sidsource")).text;
    assert.ok(whole.length <= 4000, `${whole.length} characters`);
    assert.match(whole, /sid_edit/);
    await assert.rejects(read("c64://help/nope"), (error) => error.code === -32602);
  });
});

knowledgeTest(["TOOL-132"], "the resource list has at most 6,000 characters, with every document only when a client asks for it", async () => {
  await withSharedMcpClient(async ({ client }) => {
    const { resources } = await client.request({ method: "resources/list", params: {} }, ListResourcesResultSchema);
    assert.ok(JSON.stringify(resources).length <= 6_000, `${JSON.stringify(resources).length} characters`);
    assert.ok(resources.some(({ uri }) => uri === "c64://sound/examples"));
    assert.ok(!resources.some(({ uri }) => uri.startsWith("c64://sound/examples/")));
    const example = await client.request({ method: "resources/read", params: { uri: "c64://sound/examples/funk_bass" } }, ReadResourceResultSchema);
    assert.match(example.contents[0].text, /^sidsource:/m);
    assert.ok(example.contents[0].text.length <= 4000);
  });
});

test("PACKAGE-8 the entry point enables the compile cache and the prompt registry is built lazily", () => {
  const entry = fs.readFileSync(path.join(repoRoot, "src", "index.ts"), "utf8");
  assert.match(entry, /enableCompileCache\?\.\(\)/);
  assert.ok(entry.indexOf("enableCompileCache") < entry.indexOf('import("./mcp-server.js")'), "cache before the server modules load");
  const server = fs.readFileSync(path.join(repoRoot, "src", "mcp-server.ts"), "utf8");
  assert.equal(/const promptRegistry = createPromptRegistry\(\)/.test(server), false);
});
