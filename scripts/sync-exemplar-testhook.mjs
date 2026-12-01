#!/usr/bin/env node
// Writes data/gamedev/exemplar/src/testhook.asm from the include block of data/gamedev/test-hook.md,
// so the exemplar always carries the canonical test hook. `--check` exits 1 when the file differs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TEST_HOOK_DOC = path.join(root, "data", "gamedev", "test-hook.md");
export const EXEMPLAR_TEST_HOOK = path.join(root, "data", "gamedev", "exemplar", "src", "testhook.asm");

/** The asm block under "## Include (testhook.asm)", with a trailing newline. */
export function testHookInclude(markdown) {
  const match = /^## Include \(testhook\.asm\)\s*\n+```asm\n([\s\S]*?)\n```/m.exec(markdown);
  if (!match) throw new Error("data/gamedev/test-hook.md has no ```asm block under \"## Include (testhook.asm)\".");
  return `${match[1]}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const expected = testHookInclude(fs.readFileSync(TEST_HOOK_DOC, "utf8"));
  const current = fs.existsSync(EXEMPLAR_TEST_HOOK) ? fs.readFileSync(EXEMPLAR_TEST_HOOK, "utf8") : "";
  if (process.argv.includes("--check")) {
    if (current !== expected) {
      console.error("data/gamedev/exemplar/src/testhook.asm differs from data/gamedev/test-hook.md; run node scripts/sync-exemplar-testhook.mjs.");
      process.exit(1);
    }
  } else if (current !== expected) {
    fs.writeFileSync(EXEMPLAR_TEST_HOOK, expected);
    console.log("wrote data/gamedev/exemplar/src/testhook.asm");
  }
}
