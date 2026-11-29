import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildFacts, loadToolOps } from "../lib/facts.mjs";

test("tool operation facts come from the lists shot's tools.json", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-facts-tools-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "tools.json");

  assert.throws(() => loadToolOps(directory), /missing tools\.json/);
  fs.writeFileSync(file, "");
  assert.throws(() => loadToolOps(directory), /empty tools\.json/);
  fs.writeFileSync(file, "[]\n");
  assert.throws(() => loadToolOps(directory), /empty tools\.json/);

  const tools = [
    { name: "c64_memory", description: "Memory access", ops: ["read", "write"] },
    { name: "c64_select_backend", description: "Choose a backend", ops: [] },
  ];
  fs.writeFileSync(file, `${JSON.stringify(tools)}\n`);
  assert.deepEqual(loadToolOps(directory), tools);
});

test("fact derivation uses tools.json and fails when it is absent or empty", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-facts-shot-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const records = [{ ch: "proc", name: "server", version: "test" }];
  const pair = (id, fields, names = []) => {
    records.push({ ch: "mcp", kind: "request", id, ...fields, raw: JSON.stringify({ params: {} }), bytes: 1 });
    records.push({ ch: "mcp", kind: "response", id, names, raw: JSON.stringify({ result: { content: [{ type: "text", text: "VICE 3.9" }] } }), bytes: 1, latencyMs: 1 });
  };
  pair(1, { method: "tools/list" }, ["c64_memory"]);
  pair(2, { method: "resources/list" }, ["c64://memory/map"]);
  pair(3, { method: "prompts/list" }, ["hello"]);
  pair(4, { call: 1, method: "tools/call" });
  pair(5, { call: 2, method: "tools/call" });
  fs.writeFileSync(path.join(directory, "trace.jsonl"), records.map((record) => JSON.stringify(record)).join("\n"));
  fs.writeFileSync(path.join(directory, "shot.json"), JSON.stringify({ frames: 0, presets: [] }));
  const shots = Object.fromEntries(["lists", "hello", "card", "bugfix", "game", "debug", "midi", "preset"].map((name) => [name, directory]));
  const readme = [
    "exposes **1 tools**, **1 resources**, and **1 prompts**",
    "| [Claude Code] | `C64_MODE=vice claude` |",
    "| [Codex CLI] | `C64_MODE=vice codex` |",
    "| [GitHub Copilot CLI] | `C64_MODE=vice copilot` |",
  ].join("\n");
  const args = { shots, readme, license: "GPL", pulseGuard: { build: { prgBytes: 1, programBytes: 1, effects: ["hit"] }, labels: {}, scoreText: "songs: [song]\neffects: {hit: 1}" } };
  const file = path.join(directory, "tools.json");
  assert.throws(() => buildFacts(args), /missing tools\.json/);
  fs.writeFileSync(file, "[]");
  assert.throws(() => buildFacts(args), /empty tools\.json/);
  const tools = [{ name: "c64_memory", description: "Memory access", ops: ["read", "write"] }];
  fs.writeFileSync(file, JSON.stringify(tools));
  assert.deepEqual(buildFacts(args).toolOps, tools);
});
