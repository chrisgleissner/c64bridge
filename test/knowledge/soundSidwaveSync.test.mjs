// data/sound/sidwave.md is generated from node_modules/sidwave/data/sound/sidwave.md (sidwave 0.13.0) and the c64bridge
// additions in scripts/sidwave-spec-mcp.md. The canonical source of its hardware claims is the sidwave project.
// This test shows that the generated file differs from the package file only by the additions, the schema URL and the
// example links, so that no c64bridge edit of the package text survives unnoticed. test/sidwaveDataSync.test.mjs
// compares the whole generated file with a fresh composition (npm run build writes it).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { composeSpec, listSyncedFiles } from "../../scripts/sync-sidwave-data.mjs";
import { read, root } from "./soundOracles.mjs";

const pkgVersion = JSON.parse(read("node_modules/sidwave/package.json")).version;
const packageSpec = read("node_modules/sidwave/data/sound/sidwave.md");
const generated = read("data/sound/sidwave.md");
const addendum = read("scripts/sidwave-spec-mcp.md");
const examples = listSyncedFiles().filter((f) => f.startsWith("examples/")).map((f) => path.basename(f, ".yaml"));

/** The additions of the addendum, as the sync script inserts them. */
const blocks = () => addendum.split(/^<!-- after: (.+?) -->$/m).slice(1).reduce((acc, part, i, all) => (i % 2 === 0 ? [...acc, { heading: part, text: all[i + 1].trim() }] : acc), []);

/** The generated text with the additions taken out again. */
export function withoutAdditions(text, additions) {
  let out = text;
  for (const { text: block } of additions) {
    assert.equal(out.split(`\n\n${block}`).length - 1, 1, `block "${block.slice(0, 40)}" occurs once`);
    out = out.replace(`\n\n${block}`, "");
  }
  return out;
}

test("the sidwave package is the version that sources.md pins", () => {
  const pinned = /\| `SIDWAVE` \|[^\n]*\| (\d+\.\d+\.\d+) \|/.exec(read("doc/knowledge/sources.md"))?.[1];
  assert.ok(pinned, "sources.md pins a sidwave version");
  assert.equal(pkgVersion, pinned, "after a sidwave update, re-anchor the src:SIDWAVE line ranges and update the pin");
});

test("data/sound/sidwave.md is the package specification plus the additions, the c64bridge schema URL and the example links", () => {
  assert.equal(withoutAdditions(generated, blocks()), composeSpec(packageSpec, "", examples));
  const bare = composeSpec(packageSpec, "", examples);
  const a = bare.split("\n"), b = packageSpec.split("\n");
  assert.equal(a.length, b.length, "no line is added or removed apart from the additions");
  const changed = a.map((line, i) => [line, b[i]]).filter(([x, y]) => x !== y);
  for (const [x, y] of changed) {
    assert.ok(x.includes("raw.githubusercontent.com/chrisgleissner/c64bridge") || /\[`[a-z0-9_]+`\]\(c64:\/\/sound\/examples\//.test(x)
      || x.includes("of the sidwave repository") || x.includes("of the sidwave package") || x.includes("(c64://sound/sidwave/quick)")
      || x.includes("The two examples that name") || x.includes("the server resolves sample paths from its working directory"), `unexpected change: ${y}`);
  }
});

test("data/sound/sidwave-quick.md is the package quick card with one changed link", () => {
  const packageQuick = read("node_modules/sidwave/data/sound/sidwave-quick.md");
  const quick = read("data/sound/sidwave-quick.md");
  assert.equal(quick, packageQuick.replace("[sidwave.md](sidwave.md)", "[sidwave specification](c64://sound/sidwave/spec)"));
  assert.notEqual(quick, packageQuick);
});

test("a c64bridge edit of the package text would be detected", () => {
  const edited = generated.replace("SIDWave", "SIDWAVE");
  assert.notEqual(edited, generated);
  assert.notEqual(withoutAdditions(edited, blocks()), composeSpec(packageSpec, "", examples));
});

test("the sync is enforced: the build script writes it and a test compares it", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts.build, /^node scripts\/sync-sidwave-data\.mjs && /);
  assert.match(read("test/sidwaveDataSync.test.mjs"), /assert\.deepEqual\(findDrift\(\), \[\]/);
  assert.ok(fs.existsSync(path.join(root, "scripts/sync-sidwave-data.mjs")));
});
