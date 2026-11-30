import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2", "lint");

function context() {
  return {
    client: { getAvailableBackends: () => ["vice"] },
    platform: { id: "vice", features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
  };
}
const lint = (args) => toolRegistry.invoke("c64_program", { op: "lint", ...args }, context());
const payload = (result) => result.structuredContent?.data ?? result.structuredContent ?? JSON.parse(result.content[0].text);

const fixtures = fs.readdirSync(dir).filter((name) => name.endsWith(".asm")).sort();

test("12 defective fixtures yield exactly the expected finding each", async () => {
  const defective = fixtures.filter((name) => /^\d\d-/.test(name));
  assert.equal(defective.length, 12);
  for (const name of defective) {
    const source = fs.readFileSync(path.join(dir, name), "utf8");
    const expected = /; expect: (\S+)/.exec(source)[1];
    const result = payload(await lint({ source }));
    assert.deepEqual(result.findings.map((f) => f.rule), [expected], `${name}: ${JSON.stringify(result.findings)}`);
    assert.ok(result.findings[0].line > 0 && result.findings[0].file && result.findings[0].message, name);
  }
});

test("clean fixtures yield no findings, also through path", async () => {
  for (const name of fixtures.filter((n) => n.startsWith("ok-"))) {
    const result = payload(await lint({ path: path.join(dir, name) }));
    assert.deepEqual(result.findings, [], name);
    assert.equal(result.clean, true);
  }
});

test("rules limits the checks, cycles adds blocks, bad input is rejected", async () => {
  const source = fs.readFileSync(path.join(dir, "10-sei-no-cli.asm"), "utf8");
  assert.equal(payload(await lint({ source, rules: ["rom-write"] })).count, 0);
  const withCycles = payload(await lint({ source, cycles: true }));
  assert.ok(withCycles.blocks[0].maxCycles >= withCycles.blocks[0].minCycles);
  assert.equal(payload(await lint({ source })).blocks, undefined);
  const unknown = await lint({ source, rules: ["nope"] });
  assert.equal(unknown.isError, true);
  assert.equal((await lint({})).isError, true);
  assert.equal((await lint({ source: "lda #" })).isError, true);
});
