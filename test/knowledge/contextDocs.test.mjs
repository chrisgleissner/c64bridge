// Tool, resource, skill and file names mentioned in the memory, assembly and context documents exist in this repository.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { listedOperationNames } from "../helpers/listingLines.mjs";
import { listedUris } from "../helpers/reachableResources.mjs";
import { listSkillResources } from "../../src/mcp/skills.ts";
import { listKnowledgeResources } from "../../src/rag/knowledgeIndex.ts";
import { chunkMarkdownSections } from "../../src/rag/indexer.ts";
import { resolveMusicPreset } from "../../src/tools/meta/audio.ts";
import { shouldUseXvfb, usesConsole } from "../../src/vice/process.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const tools = JSON.parse(read("mcp/tools.json")).tools;
const listed = JSON.parse(read("mcp/resources.json")).resources;
const resources = [...listedUris(listed), ...listKnowledgeResources().map(({ uri }) => uri), ...listSkillResources().map(({ uri }) => uri)];
const FILES = ["data/assembly/assembly-spec.md", "data/memory/memory-map.md", "data/memory/low-memory-map.md", "data/context/bootstrap.md", "data/context/chat.md", "data/context/fast-paths.md", "data/README.md", "data/assembly/examples/sid-file-structure.md", "data/assembly/examples/sid-overview.md"];
const tool = (name) => tools.find((t) => t.name === name);
const opsOf = (t) => JSON.stringify(t.inputSchema) + t.description;

knowledgeTest(["MEM-040", "MEM-041", "MEM-043", "MEM-045", "MEM-048", "MEM-050"], "bootstrap.md: backend names, select op, grouped tools with required op, cross_platform_greeting, upload_run_basic, read_screen and wait_for_text exist", () => {
  const select = tool("c64_select_backend");
  assert.deepEqual(select.inputSchema.properties.backend.enum, ["c64u", "u2", "vice"]);
  assert.deepEqual(listedOperationNames(select), ["select"]);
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

knowledgeTest(["MEM-107", "MEM-108"], "chunkMarkdownSections gives every chunk the origin <file>#<section title>; the provenance comment wrapper is checked in the source text only", () => {
  const chunks = chunkMarkdownSections("# Title\n\ntext\n\n## Sub\n\nmore\n", "data/sound/sid-spec.md");
  assert.deepEqual(chunks.map((c) => c.origin), ["data/sound/sid-spec.md#Title", "data/sound/sid-spec.md#Sub"]);
  // negative: a different file name or a missing section title is not accepted by the same expression
  assert.ok(!/^data\/sound\/sid-spec\.md#.+/.test(chunkMarkdownSections("text without heading\n", "data/other.md")[0]?.origin ?? "data/other.md"));
  assert.match(read("src/rag/indexer.ts"), /return `<!-- Source: \$\{origin\} -->\\n\$\{content\}`/);
});

// ROM oracle: test/fixtures/knowledge/context/petscii-rom-bytes.json (extracted from the ROM images by extract-petscii-rom.mjs).
const rom = JSON.parse(read("test/fixtures/knowledge/context/petscii-rom-bytes.json"));
const glyph = (hex) => [...Buffer.from(hex, "hex")].map((b) => [...b.toString(2).padStart(8, "0")].map((c) => (c === "1" ? "X" : ".")).join("")).join("\n");
// Glyph shapes drawn here from the known shapes of the C64 pound sign and up arrow, not derived from the document.
const POUND = ["....XX..", "...X..X.", "..XX....", ".XXXXX..", "..XX....", ".XX...X.", "XXXXXX..", "........"].join("\n");
const ARROW = ["........", "...XX...", "..XXXX..", ".XXXXXX.", "...XX...", "...XX...", "...XX...", "...XX..."].join("\n");

knowledgeTest(["MEM-075"], "KERNAL colour table has $1C at VIC colour 2 (red); CHROUT compares with $12 and stores the reverse flag", () => {
  const table = Buffer.from(rom.kernal["$E8DA"], "hex");
  const COLOURS = ["black", "white", "red"]; // VIC colour numbers 0, 1, 2
  assert.equal(COLOURS[table.indexOf(0x1c)], "red");
  assert.equal(table.indexOf(0x1c), 2);
  assert.equal(rom.kernal["$E785"], "c912d00285c7"); // CMP #$12, BNE +2, STA $C7 (reverse flag)
  assert.notEqual(table.indexOf(0x12), 2); // negative: $12 is not a colour code
  const doc = read("data/context/bootstrap.md");
  assert.match(doc, /`\$1C` sets the text colour to red, `\$12` turns reverse video on/);
});

knowledgeTest(["MEM-123", "MEM-078"], "PETSCII $5C is screen code $1C: the pound glyph in both character sets; $5E is screen code $1E: the up arrow", () => {
  const g = rom.chargen;
  assert.equal(glyph(g.screenCode1C.set1), POUND);
  assert.equal(glyph(g.screenCode1C.set2), POUND);
  assert.equal(glyph(g.screenCode1E.set1), ARROW);
  assert.notEqual(glyph(g.screenCode1E.set1), POUND); // negative: the two glyphs differ
  // PETSCII $40-$5F maps to screen codes $00-$1F (KERNAL conversion at $E716 clears bit 6 for $40-$5F); $5C - $40 = $1C
  assert.equal(0x5c - 0x40, 0x1c);
  assert.equal(0x5e - 0x40, 0x1e);
  const doc = read("data/context/bootstrap.md");
  assert.match(doc, /`\$5C` shows the pound sign and `\$5E` an up arrow/);
  assert.ok(!/there is no backslash glyph/.test(doc));
});

knowledgeTest(["MEM-124"], "CHR$(14) sets $D018 bit 1 (lower case set); POKE 53272,23 sets $D018 to $17 with bit 1 set", () => {
  const k = rom.kernal["$EC44"];
  assert.ok(k.startsWith("c90ed007ad18d00902"), "CMP #$0E, BNE, LDA $D018, ORA #$02");
  assert.ok(k.includes("c98ed00bad18d029fd8d18d0"), "CHR$(142) clears bit 1 again: AND #$FD, STA $D018");
  assert.equal(23 & 0x02, 0x02);
  assert.equal(23, 0x17);
  assert.match(read("data/context/bootstrap.md"), /`CHR\$\(14\)` or `POKE 53272,23`/);
});

knowledgeTest(["MEM-076", "MEM-077", "MEM-125"], "a BASIC string literal ends only at a quote or the end of the line; CHROUT treats $0D as RETURN", () => {
  // STRLIT at $B487: LDX #$22, STX $07, STX $08 (both terminators are the quote), then CMP $07 / CMP $08 and BEQ $00
  assert.ok(rom.basic["$B487"].startsWith("a22286078608"));
  assert.ok(rom.basic["$B487"].includes("f00cc507f004c508d0f3"), "loop ends at 0, at $07 or at $08");
  assert.ok(!rom.basic["$B487"].includes("c95c"), "no compare with a backslash ($5C)");
  assert.equal(rom.kernal["$E72A"], "c90dd0034c91e8"); // CMP #$0D, BNE, JMP $E891 (newline)
  const doc = read("data/context/bootstrap.md");
  assert.match(doc, /a string literal ends only at the closing quote or the end of the line/);
  assert.match(doc, /20 PRINT CHR\$\(92\)/);
});

knowledgeTest(["MEM-110", "MEM-111", "MEM-112", "MEM-113"], "data/README.md: embeddings files, sources.csv, rag:rebuild script and RAG variables exist", () => {
  const files = fs.readdirSync(path.join(root, "data")).filter((f) => /^embeddings_.*\.json$/.test(f));
  assert.ok(files.length >= 4);
  assert.ok(fs.existsSync(path.join(root, "src/rag/sources.csv")));
  assert.ok(JSON.parse(read("package.json")).scripts["rag:rebuild"]);
  assert.match(read("README.md"), /RAG_EMBEDDINGS_DIR/);
});

knowledgeTest(["MEM-114", "MEM-115"], "play_preset: the preset resolver returns chiptune_drive without a preset and fuer_elise for the legacy alias", () => {
  // expected keys come from fast-paths.md; the alias is spelled from its character codes as in test/meta/audio.test.mjs
  const legacyAlias = String.fromCharCode(103, 101, 114, 109, 97, 110, 95, 97, 110, 116, 104, 101, 109);
  const none = resolveMusicPreset(undefined);
  assert.equal(none.definition.key, "chiptune_drive");
  assert.equal(none.aliasUsed, false);
  assert.equal(resolveMusicPreset("fuer_elise").definition.key, "fuer_elise");
  const legacy = resolveMusicPreset(legacyAlias);
  assert.equal(legacy.definition.key, "fuer_elise");
  assert.equal(legacy.aliasUsed, true);
  assert.throws(() => resolveMusicPreset("no_such_preset"), /Unknown music preset/);
});

knowledgeTest(["TOOL-998"], "VICE runs without a window with visible=false and with no graphical session, unless DISABLE_XVFB=1; with FORCE_XVFB=1 it has a window on Xvfb", () => {
  const keys = ["CI", "DISPLAY", "WAYLAND_DISPLAY", "DISABLE_XVFB", "FORCE_XVFB", "VICE_XVFB_DISPLAY"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const reset = (env) => { for (const k of keys) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } };
  try {
    const use = (env, visible) => {
      reset(env);
      const { useXvfb } = shouldUseXvfb(visible);
      assert.equal(usesConsole(visible), useXvfb && env.FORCE_XVFB !== "1", "console mode replaces Xvfb unless FORCE_XVFB=1");
      return useXvfb;
    };
    // with a graphical session (DISPLAY set): only FORCE_XVFB=1 or visible=false take the window off the display
    assert.equal(use({ DISPLAY: ":0" }, undefined), false);
    assert.equal(use({ DISPLAY: ":0" }, true), false);
    assert.equal(use({ DISPLAY: ":0" }, false), true);
    assert.equal(use({ DISPLAY: ":0", FORCE_XVFB: "1" }, true), true);
    // DISABLE_XVFB=1 suppresses the visible=false case, but not FORCE_XVFB=1
    assert.equal(use({ DISPLAY: ":0", DISABLE_XVFB: "1" }, false), false);
    assert.equal(use({ DISPLAY: ":0", DISABLE_XVFB: "1", FORCE_XVFB: "1" }, false), true);
    // no graphical session: the same, unless DISABLE_XVFB=1
    if (process.platform === "linux") { // other platforms always count as having a graphical session
      assert.equal(use({}, undefined), true);
      assert.equal(use({ DISABLE_XVFB: "1" }, undefined), false);
    }
  } finally {
    reset(saved);
  }
  assert.match(read("src/device.ts"), /this\.visible = visibleEnv \?\? configuredBoolean\(config\.visible\) \?\? true;/); // VICE_VISIBLE, then the key `visible`
  assert.match(read("src/vice/process.ts"), /const useHeadless = options\.headless === true \|\| process\.env\.VICE_HEADLESS === "1";/);
  for (const file of ["data/context/bootstrap.md", "data/context/fast-paths.md"]) {
    const display = read(file).split("\n").find((line) => line.includes("A:TOOL-998")) ?? "";
    assert.match(display, /`VICE_HEADLESS=1` bypasses the display choice/);
    assert.match(display, /`FORCE_XVFB=1` takes precedence, even over `DISABLE_XVFB=1`/);
    assert.match(display, /`VICE_VISIBLE` environment variable overrides the profile’s `visible` setting/);
    assert.match(display, /effective visibility is false or there is no graphical session, VICE runs without a window unless `DISABLE_XVFB=1`; with `FORCE_XVFB=1` it has a window on Xvfb/);
  }
});

// Routing oracle: the "Skill Routing" list of the C64 agent, .github/agents/c64.agent.md (intent -> skill). The expected
// pairs below come from that list, not from the context documents under test.
const ROUTES = { "MEM-116": ["the fastest hello-world or smoke test", "hello-world"], "MEM-126": ["quick greetings, smoke tests", "cross-platform-demo"], "MEM-127": ["custom BASIC programs", "basic-program"], "MEM-128": ["preset playback and custom SID work", "sid-music"] };
const agentsRoutes = () => [...read(".github/agents/c64.agent.md").matchAll(/^- Use `\.github\/skills\/([a-z-]+)\/SKILL\.md` for (.+)\.$/gm)].map((m) => [m[2], m[1]]);
function skillsNamedOnIdLines(id, text) {
  const skills = new Set();
  for (const line of text.split("\n")) if (line.includes(`A:${id}`)) for (const m of line.matchAll(/\.github\/skills\/([a-z-]+)\/SKILL\.md/g)) skills.add(m[1]);
  return [...skills];
}

knowledgeTest(["MEM-116", "MEM-126", "MEM-127", "MEM-128"], "each routing assertion names exactly the skill that the C64 agent routing list assigns to its intent", () => {
  const table = agentsRoutes();
  const text = read("data/context/bootstrap.md") + "\n" + read("data/context/fast-paths.md");
  for (const [id, [intent, skill]] of Object.entries(ROUTES)) {
    assert.ok(table.some(([i, s]) => i.startsWith(intent) && s === skill), `${id}: c64.agent.md routes "${intent}" to ${skill}`);
    assert.deepEqual(skillsNamedOnIdLines(id, text), [skill], id);
    assert.ok(fs.existsSync(path.join(root, ".github/skills", skill, "SKILL.md")), skill);
  }
  // negative: the same check fails when a line names another skill for the ID
  assert.deepEqual(skillsNamedOnIdLines("MEM-128", text.replace("sid-music/SKILL.md`. <!-- A:MEM-128", "hello-world/SKILL.md`. <!-- A:MEM-128")), ["hello-world"]);
});
