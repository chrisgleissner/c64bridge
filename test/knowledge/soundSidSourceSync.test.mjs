// data/sound/sidsource.md is generated from node_modules/sidsource/data/sound/sidsource.md and the c64bridge
// additions in scripts/sidsource-spec-mcp.md. The canonical source of its hardware claims is the sidsource project.
// This test shows that the generated file differs from the package file only by the additions, the schema URL and the
// example links, so that no c64bridge edit of the package text survives unnoticed. test/sidsourceDataSync.test.mjs
// compares the whole generated file with a fresh composition (npm run build writes it).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { composeSpec, listSyncedFiles } from "../../scripts/sync-sidsource-data.mjs";
import { read, root } from "./soundOracles.mjs";

const pkgVersion = JSON.parse(read("node_modules/sidsource/package.json")).version;
const packageSpec = read("node_modules/sidsource/data/sound/sidsource.md");
const generated = read("data/sound/sidsource.md");
const addendum = read("scripts/sidsource-spec-mcp.md");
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

test("the sidsource package is the version that sources.md pins", () => {
  const pinned = /\| `SIDSOURCE` \|[^\n]*\| (\d+\.\d+\.\d+) \|/.exec(read("doc/knowledge/sources.md"))?.[1];
  assert.ok(pinned, "sources.md pins a sidsource version");
  assert.equal(pkgVersion, pinned, "after a sidsource update, re-anchor the src:SIDSOURCE line ranges and update the pin");
});

test("data/sound/sidsource.md is the package specification plus the additions, the c64bridge schema URL and the example links", () => {
  assert.equal(withoutAdditions(generated, blocks()), composeSpec(packageSpec, "", examples));
  const bare = composeSpec(packageSpec, "", examples);
  const a = bare.split("\n"), b = packageSpec.split("\n");
  assert.equal(a.length, b.length, "no line is added or removed apart from the additions");
  const changed = a.map((line, i) => [line, b[i]]).filter(([x, y]) => x !== y);
  for (const [x, y] of changed) {
    assert.ok(x.includes("raw.githubusercontent.com/chrisgleissner/c64bridge") || /\[`[a-z0-9_]+`\]\(c64:\/\/sound\/examples\//.test(x)
      || x.includes("of the sidsource repository") || x.includes("of the sidsource package") || x.includes("(c64://sound/sidsource/quick)")
      || x.includes("The two examples that name") || x.includes("the server resolves sample paths from its working directory"), `unexpected change: ${y}`);
  }
});

test("data/sound/sidsource-quick.md is the package quick card with one changed link", () => {
  const packageQuick = read("node_modules/sidsource/data/sound/sidsource-quick.md");
  const quick = read("data/sound/sidsource-quick.md");
  assert.equal(quick, packageQuick.replace("[sidsource.md](sidsource.md)", "[sidsource specification](c64://sound/sidsource/spec)"));
  assert.notEqual(quick, packageQuick);
});

test("a c64bridge edit of the package text would be detected", () => {
  const edited = generated.replace("SIDSource", "SIDSOURCE");
  assert.notEqual(edited, generated);
  assert.notEqual(withoutAdditions(edited, blocks()), composeSpec(packageSpec, "", examples));
});

test("the sync is enforced: the build script writes it and a test compares it", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.match(pkg.scripts.build, /^node scripts\/sync-sidsource-data\.mjs && /);
  assert.match(read("test/sidsourceDataSync.test.mjs"), /assert\.deepEqual\(findDrift\(\), \[\]/);
  assert.ok(fs.existsSync(path.join(root, "scripts/sync-sidsource-data.mjs")));
});
