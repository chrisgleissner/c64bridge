// K-6: from the server instructions and the skill list alone, a reader reaches the recipe and the build tool of each kind of program.
import test from "#test/runner";
import assert from "#test/assert";
import { listSkillResources, readSkillResource } from "../src/mcp/skills.js";
import { createPromptRegistry } from "../src/prompts/registry.js";
import { listKnowledgeResources } from "../src/rag/knowledgeIndex.js";
import { toolRegistry } from "../src/tools/registry/index.js";

// mcp-server.ts starts a live server on import, which probes the configured device, unless this opt-out is set.
const previousSkipAutoStart = process.env.C64BRIDGE_SKIP_AUTO_START;
process.env.C64BRIDGE_SKIP_AUTO_START = "1";
const { SERVER_INSTRUCTIONS } = await import("../src/mcp-server.js");
if (previousSkipAutoStart === undefined) delete process.env.C64BRIDGE_SKIP_AUTO_START;
else process.env.C64BRIDGE_SKIP_AUTO_START = previousSkipAutoStart;

const SKILL = "c64://skills/assembly-program";
// kind of program: the word that a request uses, a word of the table row, the documents of that row
const KINDS = [
  ["tool", /Tool, text input/, ["c64://assembly/recipes"]],
  ["text adventure", /text adventure/, ["c64://assembly/recipes", "c64://gamedev/genres-world"]],
  ["disk utility", /disk utility/, ["c64://drive/spec"]],
  ["intro", /Demo, intro/, ["c64://gamedev/techniques"]],
  ["network client", /network client/, ["c64://ultimate/networking", "c64://ultimate/uci"]],
  ["C", /Program in C/, ["c64://gamedev/toolchain"]],
  ["cartridge", /Cartridge, D64/, ["c64://gamedev/toolchain"]],
  ["multi-part disk", /files or parts/, ["c64://gamedev/toolchain", "c64://drive/spec"]],
];

test("the skill list and the server instructions send every kind of program to the assembly skill, whose table names existing documents", () => {
  const { description } = listSkillResources().find((skill) => skill.uri === SKILL);
  assert.match(SERVER_INSTRUCTIONS, /Optional recipes: c64:\/\/skills\/<name> \(assembly-program for demos, disk programs, cartridges and C;/);
  const { text } = readSkillResource(SKILL);
  const rows = text.split("\n").filter((line) => line.startsWith("|"));
  const known = new Set(listKnowledgeResources().map((resource) => resource.uri));
  for (const [word, row, uris] of KINDS) {
    assert.ok(new RegExp(`\\b${word}\\b`).test(description), `the skill description names "${word}"`);
    const line = rows.find((candidate) => row.test(candidate));
    assert.ok(line, `a table row for "${word}"`);
    for (const uri of uris) {
      assert.ok(line.includes(uri), `${word}: ${uri}`);
      assert.ok(known.has(uri), `${uri} is served`);
    }
  }
  const tools = toolRegistry.list().map((tool) => `c64://help/${tool.name}`);
  for (const uri of text.match(/c64:\/\/[a-z0-9_/-]*[a-z0-9]/g)) assert.ok(known.has(uri) || tools.includes(uri) || uri.startsWith("c64://skills/") || uri === "c64://ultimate", uri);
  assert.match(text, /`c64_project`[^\n]*`op: "init"`[^\n]*`op: "build"`/);
});

test("the assembly prompt lists the recipe documents and the project tool", () => {
  const prompt = createPromptRegistry().resolve("assembly-program", {});
  const uris = prompt.resources.map((resource) => resource.uri);
  for (const uri of ["c64://assembly/recipes", "c64://drive/spec", "c64://gamedev/techniques", "c64://gamedev/toolchain", "c64://gamedev/tools", "c64://ultimate/networking", "c64://ultimate/uci"]) assert.ok(uris.includes(uri), uri);
  assert.ok(prompt.tools.some((tool) => tool.name === "c64_project"));
});

test("the program skills send a crash or hang to the debugger and the memory-debug skill, not to the monitor protocol", () => {
  for (const name of ["assembly-program", "basic-program"]) {
    const text = readSkillResource(`c64://skills/${name}`).text;
    assert.match(text, /crashes, hangs.*`c64_debug` with `op: "diagnose"`.*c64:\/\/skills\/memory-debug/, name);
  }
  for (const skill of listSkillResources()) {
    const text = readSkillResource(skill.uri).text;
    assert.doesNotMatch(text, /binary-monitor-spec/, `${skill.uri} names the wire protocol of the VICE monitor`);
    assert.doesNotMatch(text, /(?<![\w./:-])(?:data|\.\.)\/[\w./-]+\.md/, `${skill.uri} names a repository file`);
  }
});
