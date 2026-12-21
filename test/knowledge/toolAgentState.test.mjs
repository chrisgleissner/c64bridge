// doc/agent-state-spec.md: files, identity, limits and status mapping of persisted interval tasks.
// Oracle: the specification text (documented values and formats); the implementation is under test.
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { metaModule } from "../../src/tools/meta/index.js";
import { MIN_INTERVAL_MS, MAX_INTERVAL_MS, MAX_ITERATIONS_LIMIT, MAX_RUNNING_TASKS } from "../../src/tools/meta/background.js";
import { toLegacyStatus, fromLegacyStatus } from "../../src/tasks/engine.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bgSource = fs.readFileSync(path.join(root, "src", "tools", "meta", "background.ts"), "utf8");
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const srcNumber = (name) => {
  const m = new RegExp(`const ${name} = ([0-9_ *]+);`).exec(bgSource);
  assert.ok(m, name);
  return Function(`return (${m[1].replace(/_/g, "")})`)();
};

async function withState(fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-agent-state-")));
  const saved = { file: process.env.C64_TASK_STATE_FILE, dir: process.env.C64BRIDGE_STATE_DIR };
  process.env.C64_TASK_STATE_FILE = path.join(dir, "tasks.json");
  delete process.env.C64BRIDGE_STATE_DIR;
  try { return await fn(dir); } finally {
    if (saved.file === undefined) delete process.env.C64_TASK_STATE_FILE; else process.env.C64_TASK_STATE_FILE = saved.file;
    if (saved.dir !== undefined) process.env.C64BRIDGE_STATE_DIR = saved.dir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const ctx = { client: { async readMemory() { return { success: true, data: "$00" }; } }, logger };
const call = (name, args) => metaModule.invoke(name, args, ctx);
async function waitFinished(name) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const tasks = (await call("list_background_tasks", {})).structuredContent?.data?.tasks ?? [];
    const task = tasks.find((t) => t.name === name);
    if (task && task.status !== "running") return task;
    assert.ok(Date.now() < deadline, "task did not finish");
    await new Promise((r) => setTimeout(r, 20));
  }
}

knowledgeTest(["TOOL-784", "TOOL-785", "TOOL-786", "TOOL-787", "TOOL-808"], "interval task limits match the specification", () => {
  assert.equal(MIN_INTERVAL_MS, 100);
  assert.equal(MAX_INTERVAL_MS, 86_400_000);
  assert.equal(MAX_ITERATIONS_LIMIT, 100_000);
  assert.equal(MAX_RUNNING_TASKS, 16);
  assert.equal(srcNumber("MAX_FINISHED_TASKS"), 200);
  assert.equal(srcNumber("MAX_LOG_BYTES"), 256 * 1024);
});

knowledgeTest(["TOOL-800b"], "a stored result has room for a 40x25 screen in which JSON escapes every character", () => {
  const limit = srcNumber("MAX_STORED_RESULT_CHARS");
  assert.equal(limit, 2100);
  const screen = Array(25).fill('"'.repeat(40)).join("\n");
  assert.ok(JSON.stringify(screen).length <= limit);
});

knowledgeTest(["TOOL-810"], "the engine states map to the registry status strings of the specification", () => {
  assert.deepEqual(["working", "completed", "failed", "cancelled"].map(toLegacyStatus), ["running", "completed", "error", "stopped"]);
  assert.deepEqual(["running", "completed", "error", "stopped"].map(fromLegacyStatus), ["working", "completed", "failed", "cancelled"]);
});

knowledgeTest(["TOOL-777", "TOOL-778", "TOOL-779", "TOOL-780", "TOOL-782", "TOOL-789", "TOOL-792", "TOOL-793", "TOOL-796", "TOOL-797", "TOOL-801", "TOOL-803", "TOOL-806", "TOOL-807", "TOOL-808", "TOOL-809"],
  "a finished interval task leaves the documented files, identity and fields; delete_task removes its folder", async () => {
    await withState(async (dir) => {
      const started = await call("start_background_task", { name: "spec check", operation: "read", arguments: { address: "$0400", length: 1 }, intervalMs: 100, maxIterations: 2 });
      assert.equal(started.metadata?.success, true);
      const finished = await waitFinished("spec check");
      assert.equal(finished.status, "completed");
      // The listing reports the terminal state from memory; the files follow asynchronously, so wait for them.
      let registry;
      let entry;
      for (const deadline = Date.now() + 5000; ; await new Promise((r) => setTimeout(r, 20))) {
        registry = JSON.parse(fs.readFileSync(path.join(dir, "tasks.json"), "utf8"));
        entry = registry.tasks.find((t) => t.name === "spec check");
        const folderDone = entry && fs.existsSync(path.join(dir, entry.folder, "result.json"))
          && JSON.parse(fs.readFileSync(path.join(dir, entry.folder, "result.json"), "utf8")).status === "completed"
          && JSON.parse(fs.readFileSync(path.join(dir, entry.folder, "task.json"), "utf8")).status === "completed";
        if (entry?.status === "completed" && folderDone) break;
        assert.ok(Date.now() < deadline, "persisted state did not reach completed");
      }
      assert.deepEqual(Object.keys(registry), ["tasks"]);
      assert.match(entry.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_1_spec check$/);
      assert.equal(entry.type, "background");
      assert.equal(entry.folder, `tasks/background/${entry.id}`);
      assert.equal(entry.status, "completed");
      assert.equal(entry.iterations, 2);
      for (const field of ["startedAt", "updatedAt", "stoppedAt"]) {
        assert.match(entry[field], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, field);
        assert.equal(new Date(entry[field]).toISOString(), entry[field]);
      }
      assert.equal(entry.ownerPid, process.pid);
      assert.equal(typeof entry.ownerSession, "string");
      const folder = path.join(dir, entry.folder);
      assert.deepEqual(fs.readdirSync(folder).sort(), ["log.txt", "result.json", "task.json"]);
      const taskJson = JSON.parse(fs.readFileSync(path.join(folder, "task.json"), "utf8"));
      assert.equal(taskJson.resultPath, `${entry.folder}/result.json`);
      assert.equal(taskJson.id, entry.id);
      const resultJson = JSON.parse(fs.readFileSync(path.join(folder, "result.json"), "utf8"));
      assert.deepEqual(Object.keys(resultJson).sort(), ["created", "id", "iterations", "lastError", "lastResult", "name", "status", "type", "updatedAt"]);
      assert.equal(resultJson.type, "task");
      assert.equal(resultJson.name, "read");
      assert.match(fs.readFileSync(path.join(folder, "log.txt"), "utf8"), /^\[\d{4}-\d{2}-\d{2}T[^\]]+\] /);
      const deleted = await call("delete_background_task", { name: "spec check" });
      assert.equal(deleted.metadata?.success, true);
      assert.equal(fs.existsSync(folder), false);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "tasks.json"), "utf8")).tasks.some((t) => t.name === "spec check"), false);
    });
  });

knowledgeTest(["TOOL-780", "TOOL-784", "TOOL-785", "TOOL-781"], "names and bounds outside the specification are rejected (negative cases)", async () => {
  await withState(async () => {
    for (const name of [".hidden", " lead", "-dash", "a/b", ""]) {
      const result = await call("start_background_task", { name, operation: "read", arguments: { address: "$0400", length: 1 }, intervalMs: 100, maxIterations: 1 }).catch((e) => ({ isError: true, e }));
      assert.ok(result.isError || result.metadata?.success === false, `name ${JSON.stringify(name)} must be rejected`);
    }
    for (const args of [{ intervalMs: 99 }, { intervalMs: 86_400_001 }, { maxIterations: 0 }, { maxIterations: 100_001 }]) {
      const result = await call("start_background_task", { name: "bounds", operation: "read", arguments: { address: "$0400", length: 1 }, ...args }).catch((e) => ({ isError: true, e }));
      assert.ok(result.isError || result.metadata?.success === false, JSON.stringify(args));
    }
    const slow = await call("start_background_task", { name: "dup", operation: "read", arguments: { address: "$0400", length: 1 }, intervalMs: 5000 });
    assert.equal(slow.metadata?.success, true);
    const again = await call("start_background_task", { name: "dup", operation: "read", arguments: { address: "$0400", length: 1 }, intervalMs: 5000 });
    assert.ok(again.isError || again.metadata?.success === false, "a running name cannot be started twice");
    await call("stop_background_task", { name: "dup" });
  });
});
