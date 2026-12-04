import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readGitFile } from "../scripts/knowledge.mjs";

// The ledger on main passed 1 MiB in 1.7.0; `knowledge ledger --base` must read a base ledger of any size.
test("readGitFile reads a committed file larger than 1 MiB", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-ledgerbase-"));
  try {
    const run = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    run("init", "-q");
    fs.mkdirSync(path.join(dir, "evidence"));
    const line = JSON.stringify({ case: "x", pad: "y".repeat(200) }) + "\n";
    const text = line.repeat(Math.ceil((3 << 20) / line.length));
    fs.writeFileSync(path.join(dir, "evidence", "ledger.jsonl"), text);
    run("add", "evidence/ledger.jsonl");
    run("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "ledger");
    assert.equal(readGitFile("HEAD", "evidence/ledger.jsonl", dir), text);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
