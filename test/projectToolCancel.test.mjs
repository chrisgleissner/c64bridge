import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";
import { removeWorkDirectory, runProgram } from "../src/project/toolchain.js";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A tool that writes one file after the other and ignores a request to end. */
const WRITER = `process.on("SIGTERM", () => {}); const fs = require("node:fs"); fs.writeFileSync("pid", String(process.pid));
for (let i = 0; ; i += 1) fs.writeFileSync("file" + i % 5000, "x");`;

async function startWriter(options) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-cancel-"));
  const run = runProgram({ name: "writer", command: process.execPath, prefixArgs: ["-e", WRITER], path: process.execPath }, [], { cwd: work, ...options });
  run.catch(() => undefined);
  const started = Date.now();
  while (!fs.existsSync(path.join(work, "file10"))) {
    assert.ok(Date.now() - started < 20_000, "the writer has started");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { work, run, pid: Number(fs.readFileSync(path.join(work, "pid"), "utf8")) };
}

test("a cancelled tool has ended when runProgram rejects, so its work directory can be removed", async () => {
  const controller = new AbortController();
  const { work, run, pid } = await startWriter({ signal: controller.signal });
  controller.abort();
  const error = await run.then(() => undefined, (reason) => reason);
  const running = alive(pid);
  if (running) process.kill(pid, "SIGKILL");
  removeWorkDirectory(work);
  assert.equal(error?.name, "AbortError");
  assert.equal(running, false);
  assert.equal(fs.existsSync(work), false);
});

test("a tool that ignores the request to end is stopped at the time limit", async () => {
  const { work, run, pid } = await startWriter({ timeoutMs: 3_000 });
  const result = await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 10_000, "still running").unref())]);
  const running = alive(pid);
  if (running) process.kill(pid, "SIGKILL");
  removeWorkDirectory(work);
  assert.equal(result.timedOut, true);
  assert.equal(running, false);
});
