// The lint rules against the assembly listings of the served documents and skills: a listing that a document recommends has no
// finding, so an agent that lints it is not told to change it.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assembleWithDiagnostics } from "../src/tools/translation/assembler.js";
import { lintListing } from "../src/testing/lint/index.js";
import { assembleWithTass } from "../src/testing/lint/tass.js";
import { blockWith, codeBlocks, have64tass, readDoc, repoRoot } from "./knowledge/gdevSupport.mjs";

/** Lints a listing. A name that it leaves to the reader (`jsr play`) gets an address, and code without one starts at $0810. */
function lintFragment(text) {
  const source = `${/^\s*(?:\*\s*=|\.org\b)/m.test(text) ? "" : "* = $0810\n"}${text}\n`;
  const names = new Set();
  for (;;) {
    const complete = source + [...names].map((name, index) => `${name} = ${0x20 + index}\n`).join("");
    // The skill for sound includes a file that c64_sidwave writes.
    const built = assembleWithDiagnostics(complete, { resolveInclude: () => "" });
    const missing = built.diagnostics.flatMap(({ message }) => [...message.matchAll(/[Uu]ndefined symbol:? "?([A-Za-z_.][\w.]*)/g)]).map((match) => match[1]).filter((name) => !names.has(name));
    if (missing.length === 0) {
      return built.ok ? lintListing(built, { sourceLines: (_file, line) => complete.split("\n")[line - 1] }) : { error: built.diagnostics.find(({ severity }) => severity === "error").message };
    }
    for (const name of missing) names.add(name);
  }
}

const listings = ["data", ".github/skills"].flatMap((root) => fs.readdirSync(path.join(repoRoot, root), { recursive: true })
  .map((name) => path.join(root, name)).filter((name) => /\.(?:md|asm)$/.test(name)).sort()
  .flatMap((file) => {
    const text = fs.readFileSync(path.join(repoRoot, file), "utf8");
    return file.endsWith(".asm") ? [{ file, line: 1, lang: "asm", text }] : codeBlocks(text).filter(({ lang }) => lang === "asm" || lang === "").map((block) => ({ file, ...block }));
  }));

test("the assembly listings of the documents and skills have no lint finding", () => {
  const findings = [], failed = [], handlers = new Set();
  let checked = 0;
  for (const { file, line, lang, text } of listings) {
    const result = lintFragment(text);
    // A block without a language can also be a table or a command.
    if (result.error) { if (lang === "asm") failed.push(`${file}:${line}: ${result.error}`); continue; }
    checked += 1;
    for (const name of result.handlers) handlers.add(name);
    for (const finding of result.findings) findings.push(`${file}:${line + finding.line - 1} ${finding.rule}: ${finding.message}`);
  }
  assert.deepEqual(findings, []);
  assert.deepEqual(failed, [], "every asm block is checked");
  assert.ok(checked >= 40, `${checked} listings`);
  for (const name of ["irq_top", "irq1", "irq2", "split", "frame_irq"]) assert.ok(handlers.has(name), `${name} is recognised as a handler`);
});

test("the stable raster listing has no finding with 64tass either", { skip: !have64tass }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-lintdoc-"));
  try {
    const file = path.join(dir, "main.asm");
    fs.writeFileSync(file, `* = $0810\n${blockWith(readDoc("techniques.md"), "irq2:   txs")}\n`);
    const built = await assembleWithTass(file, undefined, dir);
    assert.equal(built.ok, true, JSON.stringify(built));
    const result = lintListing(built.input);
    assert.deepEqual([...result.handlers].sort(), ["irq1", "irq2"]);
    assert.deepEqual(result.findings, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
