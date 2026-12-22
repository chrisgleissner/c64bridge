// The resource table of data/gamedev/index.md gives agents the size of each resource for token budgeting. The
// numbers must stay close to the size of the text the server actually serves (markers removed).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readKnowledgeResource } from "../../src/rag/knowledgeIndex.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const index = fs.readFileSync(path.join(ROOT, "data/gamedev/index.md"), "utf8");
const section = index.split("## Resource table")[1].split("\n## ")[0];

test("resource table sizes of the gamedev index are within 5 percent of the served text", () => {
  let checked = 0;
  const seen = new Set();
  for (const line of section.split("\n").filter((l) => l.startsWith("| `c64://"))) {
    const cells = line.split("|").map((c) => c.trim());
    const uris = [...cells[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const sizes = cells[3].split(",").map((n) => Number(n.trim()));
    assert.equal(uris.length, sizes.length, line);
    uris.forEach((uri, i) => {
      const full = uri.startsWith("...") ? uris[0].replace(/\/[^/]*$/, "") + uri.slice(3) : uri;
      const text = readKnowledgeResource(full, ROOT)?.text;
      assert.ok(text, `resource ${full} exists`);
      const actual = Buffer.byteLength(text, "utf8") / 1000;
      assert.ok(Math.abs(sizes[i] - actual) <= actual * 0.05 + 0.1, `${full}: table ${sizes[i]} KB, served ${actual.toFixed(1)} KB`);
      checked += 1;
      seen.add(full);
    });
  }
  assert.ok(checked >= 31, `checked ${checked} sizes`);
  // Every gamedev resource has a row here (the genre rows once sat in the task finder, where no size was checked).
  for (const name of ["index", "architecture", "techniques", "toolchain", "references", "tools", "crash-record", "test-hook", "workflow", "exemplar", "genres", "genres-action", "genres-world"]) {
    assert.ok(seen.has(`c64://gamedev/${name}`), `c64://gamedev/${name} in the resource table`);
  }
});
