import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs/promises";
import { toolRegistry } from "../src/tools/registry/index.js";
import { setPlatform } from "../src/platform.js";
import { createLogger, tmpPath } from "./meta/helpers.mjs";

// The release gate runs one harness process per device group in parallel. Every MCP server process shares the task
// registry, and list_tasks includes the tasks of other live processes. A HIL task case that uses a fixed name therefore
// sees the task of the same name that another group's case started (failure of 2026-12-04: delete_task succeeded, then
// list_tasks still contained "hil-del", owned by the other process). The cases must use names that are unique per process.

function foreignTask(name, ownerPid) {
  return {
    ownerPid, ownerSession: "other-harness-group",
    id: `other-harness-group_1_${name}`, name, type: "background", operation: "read_screen", args: {},
    intervalMs: 300, maxIterations: 2, iterations: 2, status: "completed",
    startedAt: new Date(Date.now() - 2000).toISOString(), updatedAt: new Date().toISOString(), stoppedAt: new Date().toISOString(),
    lastError: null, lastResult: null, nextRunAt: null, folder: `tasks/background/other-harness-group_1_${name}`,
  };
}

test("the HIL task cases pass while another harness process holds finished tasks of the same base names", async () => {
  const previous = process.env.C64_TASK_STATE_FILE;
  const { file, dir } = tmpPath("hil-task-cases", "tasks.json");
  await fs.mkdir(dir, { recursive: true });
  // process.ppid is a live process other than this one, as the other gate group's MCP server is.
  const otherPid = process.ppid;
  const names = ["hil-read", "hil-list", "hil-stop", "hil-del", "hil-all1", "hil-all2"];
  await fs.writeFile(file, JSON.stringify({ tasks: [
    ...names.map((n) => foreignTask(n, otherPid)),
    ...names.map((n) => foreignTask(`${n}-u64-${otherPid}`, otherPid)),
  ] }, null, 2));
  process.env.C64_TASK_STATE_FILE = file;
  const toolCtx = {
    client: {
      async readScreen() { return "READY."; },
      async readMemory() { return { success: true, data: "00" }; },
    },
    rag: {}, logger: createLogger(), platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform,
  };
  const ctx = {
    backend: "c64u",
    async must(tool, args) {
      const res = await toolRegistry.invoke(tool, args, toolCtx);
      const text = (res.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      if (res.isError) throw new Error(`${tool}.${args.op} failed: ${text.slice(0, 300)}`);
      let data = res.structuredContent;
      if (data === undefined) { try { data = JSON.parse(text); } catch { /* plain text */ } }
      if (data && typeof data === "object" && data.type === "json" && "data" in data) data = data.data;
      return { ok: true, text, val: data ?? text };
    },
  };
  try {
    const { default: cases } = await import("../scripts/hil/cases/01-memory.mjs");
    for (const key of ["c64_system.delete_task", "c64_system.list_tasks", "c64_system.stop_task", "c64_system.stop_all_tasks"]) {
      await cases[key].run(ctx);
    }
  } finally {
    if (previous === undefined) delete process.env.C64_TASK_STATE_FILE; else process.env.C64_TASK_STATE_FILE = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
