#!/usr/bin/env node
/**
 * The SIDSOURCE specification, quick card, JSON schema and example scores live in the sidsource package (node_modules/sidsource/data/sound). The public
 * paths data/sound/sidsource.md, data/sound/sidsource-quick.md, data/sound/sidsource.schema.json and data/sound/examples/*.yaml (resources, RAG index,
 * schema URL in editors) are generated from those files. The examples are copies; the schema is a copy with the c64bridge URL as its $id. The specification is
 * composed from the package file and the c64bridge additions in scripts/sidsource-spec-mcp.md. The quick card is the
 * package file with its link to the specification replaced by the resource URI.
 *
 *   node scripts/sync-sidsource-data.mjs          write the generated files
 *   node scripts/sync-sidsource-data.mjs --check  list differences and exit 1 when there are any
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(root, "node_modules/sidsource/data/sound");
const TARGET = path.join(root, "data/sound");
const ADDENDUM = path.join(root, "scripts/sidsource-spec-mcp.md");

/** The schema URL the package specification names, and the public URL c64bridge has published since 1.x. */
const PACKAGE_SCHEMA_URL = "https://raw.githubusercontent.com/chrisgleissner/sidsource/main/sidsource/data/sound/sidsource.schema.json";
const SCHEMA_URL = "https://raw.githubusercontent.com/chrisgleissner/c64bridge/refs/heads/main/data/sound/sidsource.schema.json";
const EXAMPLES_HEADING = "## Playable examples";
/** Documents that the specification links as ../../doc/<name> and that exist in the sidsource repository only. */
const SIDSOURCE_REPOSITORY_DOCS = ["ultimate-sampler.md", "authoring.md"];
/** Files in the sidsource package (not in c64bridge) that the specification links as [<path>](<relative link>). */
const SIDSOURCE_PACKAGE_FILES = [{ path: "data/compose/profiles.md", link: "../compose/profiles.md" }];
/** The sample file of two examples is in the sidsource package only, and the server resolves the paths of a score's samples itself. */
const SAMPLE_FILES = "The two examples that name\n`samples/click.u8` need a sample file of yours there (unsigned 8-bit, 8,000 Hz); the server resolves sample paths from its working directory.";
const SPEC_URI = "c64://sound/sidsource/spec";
const QUICK_URI = "c64://sound/sidsource/quick";

/** Relative paths (posix) of the generated files. */
export function listSyncedFiles(source = SOURCE) {
  const files = ["sidsource.md", "sidsource-quick.md", "sidsource.schema.json"];
  const examples = path.join(source, "examples");
  if (fs.existsSync(examples)) {
    for (const name of fs.readdirSync(examples).sort()) if (name.endsWith(".yaml")) files.push(`examples/${name}`);
  }
  return files;
}

/** The `<!-- after: <heading> -->` blocks of the addendum; text before the first marker is ignored. */
function parseAddendum(addendum) {
  const parts = addendum.split(/^<!-- after: (.+?) -->$/m);
  const blocks = [];
  for (let i = 1; i < parts.length; i += 2) blocks.push({ heading: parts[i], text: parts[i + 1].trim() });
  return blocks;
}

/**
 * The c64bridge specification: each addendum block is inserted below its heading, the schema URL is replaced by the
 * c64bridge URL, links to documents that only the sidsource repository has become a plain reference, and example names
 * in the examples section become c64://sound/examples links. Throws when a heading does not occur exactly once, so
 * that a renamed section cannot silently drop guidance.
 */
export function composeSpec(spec, addendum, examples = []) {
  let linked = spec.replaceAll(PACKAGE_SCHEMA_URL, SCHEMA_URL);
  linked = linked.replaceAll("[game player](../../doc/game.md)", "`doc/game.md` of the sidsource repository");
  for (const name of SIDSOURCE_REPOSITORY_DOCS) linked = linked.replaceAll(`[doc/${name}](../../doc/${name})`, `\`doc/${name}\` of the sidsource repository`);
  for (const { path: file, link } of SIDSOURCE_PACKAGE_FILES) linked = linked.replaceAll(`[${file}](${link})`, `\`${file}\` of the sidsource package`);
  linked = linked.replace(/Sample files are\s+resolved relative to this document \(`samples\/click\.u8` is shipped next to it\)\./, SAMPLE_FILES);
  linked = linked.replaceAll("[sidsource-quick.md](sidsource-quick.md)", `[the quick card](${QUICK_URI})`);
  const lines = linked.split("\n");
  // The example names are linked before the additions are inserted, so that the additions stay as written.
  const start = lines.indexOf(EXAMPLES_HEADING);
  for (let i = start + 1; start >= 0 && i < lines.length && !lines[i].startsWith("## "); i += 1) {
    lines[i] = lines[i].replace(/(?<!\[)`([a-z0-9_]+)`(?!\]\()/g, (match, name) =>
      examples.includes(name) ? `[\`${name}\`](c64://sound/examples/${name})` : match);
  }
  for (const { heading, text } of parseAddendum(addendum)) {
    const matches = lines.flatMap((line, index) => (line === heading ? [index] : []));
    if (matches.length !== 1) {
      throw new Error(`scripts/sidsource-spec-mcp.md: the heading "${heading}" occurs ${matches.length} times in the sidsource specification; expected once`);
    }
    lines.splice(matches[0] + 1, 0, "", ...text.split("\n"));
  }
  return lines.join("\n");
}

/** The quick card links to the full specification; in c64bridge the specification is a resource. */
export function composeQuick(quick) {
  return quick.replaceAll("[sidsource.md](sidsource.md)", `[sidsource specification](${SPEC_URI})`);
}

/** The content a generated file must have. */
function generated(rel, source, addendum) {
  const content = fs.readFileSync(path.join(source, rel));
  if (rel === "sidsource-quick.md") return Buffer.from(composeQuick(content.toString("utf8")));
  if (rel === "sidsource.schema.json") return Buffer.from(content.toString("utf8").replaceAll(PACKAGE_SCHEMA_URL, SCHEMA_URL));
  if (rel !== "sidsource.md") return content;
  const examples = listSyncedFiles(source).filter((file) => file.startsWith("examples/")).map((file) => path.basename(file, ".yaml"));
  return Buffer.from(composeSpec(content.toString("utf8"), fs.readFileSync(addendum, "utf8"), examples));
}

/** Generated files that are missing or differ from their sources, and generated example copies without a source. */
export function findDrift(source = SOURCE, target = TARGET, addendum = ADDENDUM) {
  const drift = [];
  const wanted = listSyncedFiles(source);
  for (const rel of wanted) {
    const to = path.join(target, rel);
    if (!fs.existsSync(to)) drift.push(`${rel}: missing`);
    else if (!generated(rel, source, addendum).equals(fs.readFileSync(to))) drift.push(`${rel}: differs`);
  }
  const targetExamples = path.join(target, "examples");
  if (fs.existsSync(targetExamples)) {
    for (const name of fs.readdirSync(targetExamples)) {
      if (name.endsWith(".yaml") && !wanted.includes(`examples/${name}`)) drift.push(`examples/${name}: no source in the package`);
    }
  }
  return drift;
}

export function syncData(source = SOURCE, target = TARGET, addendum = ADDENDUM) {
  for (const rel of listSyncedFiles(source)) {
    fs.mkdirSync(path.dirname(path.join(target, rel)), { recursive: true });
    fs.writeFileSync(path.join(target, rel), generated(rel, source, addendum));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const drift = findDrift();
    if (drift.length) {
      console.error(`Generated SIDSOURCE data differs from the sidsource package (node_modules/sidsource/data/sound) and scripts/sidsource-spec-mcp.md:\n  ${drift.join("\n  ")}\nRun: node scripts/sync-sidsource-data.mjs`);
      process.exit(1);
    }
  } else {
    syncData();
  }
}
