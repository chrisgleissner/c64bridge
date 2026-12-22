import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";

const root = path.resolve(import.meta.dirname);

test("the assert helper has every function that the tests call, on Node and Bun", () => {
  const missing = new Set();
  for (const file of readdirSync(root, { recursive: true }).filter((name) => /\.test\.mjs$/.test(name))) {
    const text = readFileSync(path.join(root, file), "utf8");
    if (!/import assert from ["']#test\/assert["']/.test(text)) continue;
    for (const [, name] of text.matchAll(/(?<![\w.])assert\.([a-zA-Z]+)\(/g)) if (typeof assert[name] !== "function") missing.add(`${file}: ${name}`);
  }
  assert.deepEqual([...missing], []);
});

test("doesNotMatch and notDeepEqual fail for equal values", () => {
  assert.doesNotMatch("READY.", /ERROR/);
  assert.throws(() => assert.doesNotMatch("?SYNTAX ERROR", /ERROR/));
  assert.notDeepEqual([1, 2], [1, 3]);
  assert.throws(() => assert.notDeepEqual([1, 2], [1, 2]));
});
