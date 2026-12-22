// A document is read whole or by section: c64_rag links, the reading plans and skills name sections as #fragments.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDocumentSections, WHOLE_DOCUMENT_CHARS } from "../src/rag/documentSections.js";
import { listKnowledgeResources, readKnowledgeResource } from "../src/rag/knowledgeIndex.js";
import { listedDescription, RESOURCE_LISTING_TEXT } from "../src/rag/resourceListing.js";
import { listSkillResources, readSkillResource } from "../src/mcp/skills.js";
import { PLATFORM_RESOURCE_URI } from "../src/rag/resourceUris.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = [
  "# Title", "", "Opening line.", "", "More opening.", "", "## 1. First part", "one", "", "```", "# not a heading", "## 9. nor this", "```", "",
  "### Detail", "deep", "", "## 2. Second `part` (long name)", "two", "", "## Third {#third-id}", "three",
].join("\n");

test("a fragment returns the section with the title, the opening paragraph and the names of the other sections", () => {
  const expected = [
    "# Title", "Opening line.", "> Sections left out (read one with #name, all without #): 1. First part; Third.",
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
  assert.ok(text.includes("left out (read one with #name, all without #): 2. Second part (long name)."));
  assert.ok(text.indexOf("## 1. First part") < text.indexOf("## Third"));
  assert.equal(text.match(/### Detail/g).length, 1);
});

test("the document title names its opening, and an unknown name returns the whole document with a note", () => {
  assert.equal(readDocumentSections(DOC, "Title").text, "# Title\n\nOpening line.\n\nMore opening.\n\n> Sections left out (read one with #name, all without #): 1. First part; 2. Second part (long name); Third.");
  for (const name of ["nope", "1,nope", "%E0%A4%A", "9"]) {
    const result = readDocumentSections(DOC, name);
    assert.equal(result.found, false, name);
    assert.ok(result.text.startsWith("> This document has no section ") && result.text.endsWith(DOC));
  }
});

test("an unknown name in a large document returns its opening and the names of its sections", () => {
  const large = `${DOC}\n${"x".repeat(WHOLE_DOCUMENT_CHARS)}`;
  const { text, found } = readDocumentSections(large, "nope");
  assert.equal(found, false);
  assert.equal(text, "> This document has no section \"nope\". It has 16 KB, so here are its opening and its sections (read one with #name, all without #): 1. First part; 2. Second part (long name); Third.\n\n# Title\n\nOpening line.\n\nMore opening.");
  assert.ok(readDocumentSections(large, "2").found);
  // without sections to choose from the whole text is the answer
  const plain = "word ".repeat(WHOLE_DOCUMENT_CHARS / 4);
  assert.ok(readDocumentSections(plain, "nope").text.endsWith(plain));
});

test("every section link that c64_rag returns for a served document resolves", () => {
  const byPath = new Map(listKnowledgeResources().filter((resource) => resource.relativePath).map((resource) => [resource.relativePath, resource.uri]));
  let checked = 0;
  for (const file of fs.readdirSync(path.join(root, "data")).filter((name) => /^embeddings_.*\.json$/.test(name))) {
    for (const { origin = "" } of JSON.parse(fs.readFileSync(path.join(root, "data", file), "utf8")).records ?? []) {
      const [source, ...fragment] = origin.split("#");
      if (fragment.length === 0 || !byPath.has(source)) continue;
      const { text } = readKnowledgeResource(byPath.get(source), root);
      assert.ok(readDocumentSections(text, fragment.join("#")).found, origin);
      checked += 1;
    }
  }
  assert.ok(checked > 200, `${checked} links`);
});

test("the resource list states each document briefly and names the size of a large one", () => {
  const known = new Set([...listKnowledgeResources().map(({ uri }) => uri), ...listSkillResources().map(({ uri }) => uri), PLATFORM_RESOURCE_URI]);
  for (const [uri, text] of Object.entries(RESOURCE_LISTING_TEXT)) {
    assert.ok(known.has(uri), uri);
    assert.ok(text.length <= 160, `${uri}: ${text.length}`);
  }
  for (const uri of known) if (!uri.startsWith("c64://sound/examples/")) assert.ok(uri in RESOURCE_LISTING_TEXT, `${uri} has no short text`);
  assert.equal(listedDescription("c64://x", "Long text.", 48_600), "Long text. 49 KB.");
  assert.equal(listedDescription("c64://x", "Long text.", 19_999), "Long text.");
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
    const read = name ? readDocumentSections(text, name).text : text;
    const characters = JSON.stringify({ contents: [{ uri, mimeType: "text/markdown", text: read }] }).length;
    if (characters > 48_000) tooLong.push(`${uri}: ${characters} characters`);
  }
  assert.deepEqual(tooLong, []);
});
