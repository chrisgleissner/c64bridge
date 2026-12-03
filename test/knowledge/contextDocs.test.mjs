// Tool, resource, skill and file names mentioned in the memory, assembly and context documents exist in this repository.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { chunkMarkdownSections } from "../../src/rag/indexer.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const tools = JSON.parse(read("mcp/tools.json")).tools;
const resources = JSON.parse(read("mcp/resources.json")).resources.map((r) => r.uri);
const FILES = ["data/assembly/assembly-spec.md", "data/memory/memory-map.md", "data/memory/low-memory-map.md", "data/context/bootstrap.md", "data/context/chat.md", "data/context/fast-paths.md", "data/README.md", "data/assembly/examples/sid-file-structure.md", "data/assembly/examples/sid-overview.md"];
const tool = (name) => tools.find((t) => t.name === name);
const opsOf = (t) => JSON.stringify(t.inputSchema) + t.description;

knowledgeTest(["MEM-040", "MEM-041", "MEM-043", "MEM-045", "MEM-048", "MEM-050"], "bootstrap.md: backend names, select op, grouped tools with required op, cross_platform_greeting, upload_run_basic, read_screen and wait_for_text exist", () => {
  const select = tool("c64_select_backend");
  assert.deepEqual(select.inputSchema.properties.backend.enum, ["c64u", "u2", "vice"]);
  assert.deepEqual(select.inputSchema.properties.op.enum, ["select"]);
  for (const name of ["c64_program", "c64_memory", "c64_graphics", "c64_sound", "c64_system"]) assert.ok(tool(name).inputSchema.required.includes("op"), name);
  assert.match(opsOf(tool("c64_program")), /cross_platform_greeting/);
  assert.match(opsOf(tool("c64_program")), /upload_run_basic/);
  assert.match(opsOf(tool("c64_memory")), /read_screen/);
  assert.match(opsOf(tool("c64_memory")), /wait_for_text/);
  assert.ok(resources.includes("c64://platform/status"));
  assert.equal(tool("c64_nonexistent"), undefined); // negative case: an unknown tool name is not found
});

knowledgeTest(["MEM-042", "MEM-116", "MEM-117", "MEM-043"], "every c64:// resource and every repository path named in the documents exists", () => {
  const missing = [];
  for (const f of FILES) {
    const text = read(f);
    for (const m of text.matchAll(/c64:\/\/[a-z0-9\/_-]+/g)) if (!resources.includes(m[0])) missing.push(`${f}: ${m[0]}`);
    for (const m of text.matchAll(/`((?:\.github\/skills|data|src|doc)\/[A-Za-z0-9_.\/-]+\.(?:md|ts|csv))`/g)) if (!fs.existsSync(path.join(root, m[1]))) missing.push(`${f}: ${m[1]}`);
    for (const m of text.matchAll(/`\.\.\/([a-z]+\/[a-z0-9-]+\.md)`/g)) if (!fs.existsSync(path.join(root, "data", m[1]))) missing.push(`${f}: ../${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

knowledgeTest(["MEM-107", "MEM-108"], "retrieved chunks carry a Source comment with <file>#<section title>", () => {
  const chunks = chunkMarkdownSections("# Title\n\ntext\n\n## Sub\n\nmore\n", "data/sound/sid-spec.md");
  assert.ok(chunks.length > 0);
  assert.ok(chunks.every((c) => /^data\/sound\/sid-spec\.md#.+/.test(c.origin) || /#/.test(c.origin)));
  assert.match(read("src/rag/indexer.ts"), /return `<!-- Source: \$\{origin\} -->\\n\$\{content\}`/);
});

knowledgeTest(["MEM-110", "MEM-111", "MEM-112", "MEM-113"], "data/README.md: embeddings files, sources.csv, rag:rebuild script and RAG variables exist", () => {
  const files = fs.readdirSync(path.join(root, "data")).filter((f) => /^embeddings_.*\.json$/.test(f));
  assert.ok(files.length >= 4);
  assert.ok(fs.existsSync(path.join(root, "src/rag/sources.csv")));
  assert.ok(JSON.parse(read("package.json")).scripts["rag:rebuild"]);
  assert.match(read("README.md"), /RAG_EMBEDDINGS_DIR/);
});

knowledgeTest(["MEM-114", "MEM-115"], "play_preset defaults to chiptune_drive; fuer_elise exists; a legacy alias maps to fuer_elise", () => {
  const src = read("src/tools/meta/audio.ts");
  assert.match(src, /optionalSchema\(presetSchema, "chiptune_drive"\)/);
  assert.match(src, /requestedKey === LEGACY_PRESET_ALIAS \? "fuer_elise"/);
  assert.match(src, /"fuer_elise"\] as const/);
});
