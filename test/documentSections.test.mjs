// A document is read whole or by section: c64_rag links, the reading plans and skills name sections as #fragments.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDocument, readDocumentSections, readFileParts, WHOLE_DOCUMENT_CHARS, WHOLE_SECTION_CHARS } from "../src/rag/documentSections.js";
import { listKnowledgeResources, readKnowledgeResource } from "../src/rag/knowledgeIndex.js";
import { listedResource, namedByEntry, RESOURCE_ENTRIES } from "../src/rag/resourceListing.js";
import { listSkillResources, readSkillResource } from "../src/mcp/skills.js";
import { PLATFORM_RESOURCE_URI } from "../src/rag/resourceUris.js";
import { HELP_URI_PREFIX, toolHelp } from "../src/tools/toolHelp.js";
import { toolRegistry } from "../src/tools/registry/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = [
  "# Title", "", "Opening line.", "", "More opening.", "", "## 1. First part", "one", "", "```", "# not a heading", "## 9. nor this", "```", "",
  "### Detail", "deep", "", "## 2. Second `part` (long name)", "two", "", "## Third {#third-id}", "three",
].join("\n");

test("a fragment returns the section with the title, the opening paragraph and the names of the other sections", () => {
  const expected = [
    "# Title", "Opening line.", "> Other sections (read one with #name, all with #all): 1. First part; Third.",
    "## 2. Second `part` (long name)\ntwo",
  ].join("\n\n");
  for (const name of ["2", "2. Second `part` (long name)", "2-second-part-long-name", "second-part", "Second%20part", "second part (long name)"]) {
    assert.deepEqual(readDocumentSections(DOC, name), { text: expected, found: true }, name);
  }
  const first = readDocumentSections(DOC, "1").text;
  assert.ok(first.includes("# not a heading") && first.includes("### Detail\ndeep") && !first.includes("two"));
  assert.ok(readDocumentSections(DOC, "detail").text.endsWith("\n\n### Detail\ndeep"));
  assert.ok(readDocumentSections(DOC, "third-id").text.endsWith("three"));
});

test("several sections are named by commas and appear once, in document order", () => {
  const { text } = readDocumentSections(DOC, "third-id,1,detail");
  assert.ok(text.includes("Other sections (read one with #name, all with #all): 2. Second part (long name)."));
  assert.ok(text.indexOf("## 1. First part") < text.indexOf("## Third"));
  assert.equal(text.match(/### Detail/g).length, 1);
});

test("the document title names its opening, and an unknown name returns the whole document with a note", () => {
  assert.equal(readDocumentSections(DOC, "Title").text, "# Title\n\nOpening line.\n\nMore opening.\n\n> Other sections (read one with #name, all with #all): 1. First part; 2. Second part (long name); Third.");
  for (const name of ["nope", "1,nope", "%E0%A4%A", "9"]) {
    const result = readDocumentSections(DOC, name);
    assert.equal(result.found, false, name);
    assert.ok(result.text.startsWith("> This document has no section ") && result.text.endsWith(DOC));
  }
});

test("a long document answers with its opening and the names and sizes of its sections, and #all returns it", () => {
  const large = `${DOC}\n${"x".repeat(9000)}`;
  const outline = "# Title\n\nOpening line.\n\nMore opening.\n\n> The document has 9.2 KB. Read a section with #number or #name, several with commas, all with #all. "
    + "Sections: 1. First part (0.1 KB); 2. Second part (long name) (0.0 KB); Third (9.0 KB).";
  assert.deepEqual(readDocument(large, undefined), { text: outline, found: true });
  assert.deepEqual(readDocumentSections(large, "nope"), { text: `> This document has no section "nope".\n\n${outline}`, found: false });
  assert.deepEqual(readDocument(large, "all"), { text: large, found: true });
  assert.ok(readDocument(large, "2").found);
  assert.deepEqual(readDocument(DOC, undefined), { text: DOC, found: true });
  // without sections to choose from the whole text is the answer
  const plain = "word ".repeat(WHOLE_DOCUMENT_CHARS / 4);
  assert.equal(readDocument(plain, undefined).text, plain);
  assert.ok(readDocumentSections(plain, "nope").text.endsWith(plain));
});

test("a skill and a document that is little longer than an answer start with the sections that fit", () => {
  const text = ["# Title", "", ...["One", "Two", "Three"].flatMap((name) => [`## ${name}`, `${name} `.repeat(400)])].join("\n");
  const shown = readDocument(text, undefined).text;
  assert.ok(shown.length <= WHOLE_DOCUMENT_CHARS && shown.includes("## One\nOne") && shown.includes("## Two\nTwo") && !shown.includes("## Three"));
  assert.match(shown, /> The document has 5\.6 KB\. .* Not shown here: Three \(2\.4 KB\)\.$/);
  assert.equal(readDocument(text, undefined, false).text.includes("## One"), false);
});

test("a long section with subsections names them, and one without them comes whole", () => {
  const long = "x ".repeat(WHOLE_SECTION_CHARS / 4);
  const text = `# Title\n\n## Big\nintro\n### Left\n${long}\n### Right\n${long}\n## Flat\n${long}${long}${long}\n`;
  assert.match(readDocumentSections(text, "big").text, /## Big\nintro\n\n> This section has 8\.0 KB\. Read its parts with #name: Left \(4\.0 KB\); Right \(4\.0 KB\)\.$/);
  assert.match(readDocumentSections(text, "left").text, /### Left\nx x/);
  assert.ok(readDocumentSections(text, "flat").text.length > 12_000);
});

test("a section read does not repeat a long list of the other sections", () => {
  const text = `# Title\n\n${Array.from({ length: 40 }, (_, index) => `## Section with a long name ${index}\ntext\n`).join("")}`;
  assert.match(readDocumentSections(text, "section-with-a-long-name-7").text, /^# Title\n\n> 39 other sections; the URI without # lists them\.\n\n## Section with a long name 7\ntext$/);
});

test("a long source or score answers with its first lines, and lines or YAML blocks can be named", () => {
  const score = ["# Song", "title: \"A\"", "instruments:", ...Array.from({ length: 300 }, (_, index) => `  i${index}: {waveform: "pulse"}`), "patterns:", "  a: [C4]", "  b: [D4]", ""].join("\n");
  const { text, found } = readFileParts(score, undefined, true);
  assert.equal(found, true);
  assert.ok(text.length <= WHOLE_DOCUMENT_CHARS && text.length > WHOLE_DOCUMENT_CHARS - 100, `${text.length}`);
  assert.match(text, /^# The file has 307 lines and \d+\.\d KB\. Read lines with #120-160, blocks with #instruments \(lines 3-303\), #patterns \(lines 304-307\), everything with #all\.\n\n# Song\ntitle: "A"\n/);
  assert.deepEqual(readFileParts(score, "patterns", true), { text: "patterns:\n  a: [C4]\n  b: [D4]\n", found: true });
  assert.deepEqual(readFileParts(score, "2,305-306", true), { text: "title: \"A\"\n  a: [C4]\n  b: [D4]", found: true });
  assert.equal(readFileParts(score, "all", true).text, score);
  assert.match(readFileParts(score, "drums", true).text, /^# This file has no part "drums"\. The file has/);
  assert.deepEqual(readFileParts("lda #1\nrts", undefined, false), { text: "lda #1\nrts", found: true });
  assert.match(readFileParts("lda #1\nrts", "9", false).text, /^; This file has no part "9"\. .*\n\nlda #1\nrts$/);
  assert.ok(readFileParts("x".repeat(9000), undefined, false).text.length <= WHOLE_DOCUMENT_CHARS);
});

test("a document or skill read without a fragment has at most 4,000 characters, unless it has no sections", () => {
  const long = [];
  for (const { uri } of [...listKnowledgeResources(), ...listSkillResources()]) {
    const { text, mimeType } = served(uri);
    const read = mimeType === "text/markdown" ? readDocument(text, undefined, uri.startsWith("c64://skills/") || undefined) : readFileParts(text, undefined, true);
    if (read.text.length > 4000) long.push(`${uri}: ${read.text.length}`);
  }
  assert.deepEqual(long, []);
});

test("every section link that c64_rag returns for a served document resolves", () => {
  const byPath = new Map(listKnowledgeResources().filter((resource) => resource.relativePath).map((resource) => [resource.relativePath, resource.uri]));
  const texts = new Map([...byPath].map(([source, uri]) => [source, readKnowledgeResource(uri, root).text]));
  const checked = new Set();
  for (const file of fs.readdirSync(path.join(root, "data")).filter((name) => /^embeddings_.*\.json$/.test(name))) {
    for (const { origin = "" } of JSON.parse(fs.readFileSync(path.join(root, "data", file), "utf8")).records ?? []) {
      const [source, ...fragment] = origin.split("#");
      if (fragment.length === 0 || !texts.has(source) || checked.has(origin)) continue;
      assert.ok(readDocumentSections(texts.get(source), fragment.join("#")).found, origin);
      checked.add(origin);
    }
  }
  assert.ok(checked.size > 200, `${checked.size} links`);
});

test("the resource list states each document briefly and names the size of a large one", () => {
  const known = new Set([...listKnowledgeResources().map(({ uri }) => uri), PLATFORM_RESOURCE_URI, "c64://skills"]);
  const uris = Object.keys(RESOURCE_ENTRIES);
  for (const uri of uris) {
    const { name, description } = listedResource(uri);
    assert.ok(known.has(uri), uri);
    assert.ok(name.length <= 20 && description.length <= 125, `${uri}: ${name.length}, ${description.length}`);
  }
  // Each document has an entry of its own or is named by exactly one other entry.
  const named = [...uris, ...uris.flatMap(namedByEntry)];
  assert.deepEqual(named.toSorted(), [...known].filter((uri) => !uri.startsWith("c64://sound/examples/")).sort());
  assert.equal(listedResource("c64://ultimate/reu", 48_600).description, "Registers, DMA, preload. 49 KB.");
  assert.equal(listedResource("c64://ultimate/reu", 19_999).description, "Registers, DMA, preload.");
  assert.equal(listedResource("c64://io/spec", 20_000).description, "All chips. 20 KB. Also c64://io/{cia/spec}.");
});

test("the index of the example scores names every score, because the resource list does not", () => {
  const { text } = readKnowledgeResource("c64://sound/examples", root);
  const scores = listKnowledgeResources().filter(({ uri }) => uri.startsWith("c64://sound/examples/"));
  assert.ok(scores.length > 10);
  for (const { uri } of scores) assert.ok(text.includes(uri), uri);
});

/** Every c64:// URI, with its #sections, that the served documents and skills name. */
function namedUris() {
  const files = ["data", ".github/skills"].flatMap((dir) =>
    fs.readdirSync(path.join(root, dir), { recursive: true }).filter((name) => name.endsWith(".md")).map((name) => path.join(dir, name)));
  return files.flatMap((file) => [...fs.readFileSync(path.join(root, file), "utf8").matchAll(/c64:\/\/[\w./-]*\w(?:#[\w,-]*\w)?/g)].map(([uri]) => ({ file, uri })));
}

const served = (uri) => readKnowledgeResource(uri, root) ?? readSkillResource(uri);

test("every section that a served document or a skill names exists", () => {
  const links = namedUris().filter(({ uri }) => uri.includes("#"));
  assert.ok(links.length > 25, `${links.length} links`);
  for (const { file, uri } of links) {
    const [document, name] = uri.split("#");
    if (document.startsWith(HELP_URI_PREFIX)) { // the help of an operation
      const tool = toolRegistry.list().find((entry) => entry.name === document.slice(HELP_URI_PREFIX.length));
      assert.ok(tool && toolHelp(tool, name).includes(`\n## ${name}\n`), `${file}: ${uri}`);
      continue;
    }
    assert.ok(readDocumentSections(served(document).text, name).found, `${file}: ${uri}`);
  }
});

// Claude Code shows only a preview of a resource result above about 50,000 characters.
test("a resource that a skill or a reading plan tells the model to read arrives whole", () => {
  const readers = /^\.github\/skills\/|^data\/gamedev\/(index|workflow)\.md$/;
  const named = new Set(namedUris().filter(({ file }) => readers.test(file)).map(({ uri }) => uri));
  assert.ok(named.size > 40);
  const tooLong = [];
  for (const uri of named) {
    const [document, name] = uri.split("#");
    const text = served(document)?.text;
    if (text === undefined) continue; // c64://platform/status and placeholders such as c64://ultimate/*
    const read = readDocument(text, name).text;
    const characters = JSON.stringify({ contents: [{ uri, mimeType: "text/markdown", text: read }] }).length;
    if (characters > 48_000) tooLong.push(`${uri}: ${characters} characters`);
  }
  assert.deepEqual(tooLong, []);
});
