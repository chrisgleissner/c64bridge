import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve("test/tmp/meta");
await fs.mkdir(ROOT, { recursive: true });

export function createLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

export function tmpPath(subdir, name) {
  const dir = path.join(ROOT, subdir);
  const file = path.join(dir, name);
  // A file that an earlier run left would be refused as an existing file; a memory dump has its manifest beside it.
  for (const left of [file, `${file}.json`]) rmSync(left, { recursive: true, force: true });
  return { dir, file };
}

export async function waitForTaskCompletion(metaModule, name, ctx, { timeoutMs = 10000, pollIntervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastMatch = null;
  while (Date.now() < deadline) {
    const result = await metaModule.invoke("list_background_tasks", {}, ctx);
    const tasks = result.structuredContent?.data?.tasks ?? [];
    const match = tasks.find((task) => task.name === name);
    if (match) {
      lastMatch = match;
      if (match.status !== "running") {
        return match;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  return lastMatch;
}

/**
 * Adds the memory access that render_petscii_text and render_petscii_art use to wait for the
 * drawing program. The marker byte at $033C is cleared by writeMemory and set `delayMs` after
 * a program run starts. CURLIN ($39/$3A) reads as running ($0000) from the run until the marker
 * is set or the program "crashes" (`crashMs`: the marker is never set and CURLIN returns to
 * $FF, immediate mode). `failReads` makes every memory read fail. `events` (optional) records
 * "clear", "run", "drawn", "read" and "crashed" in order.
 */
export function withPetsciiMarker(client, { delayMs = 0, crashMs, failReads = false, events = [] } = {}) {
  let marker = 0;
  let running = false;
  const wrapped = { ...client };
  for (const name of ["renderPetsciiScreenAndRun", "uploadAndRunBasic"]) {
    if (typeof client[name] !== "function") continue;
    wrapped[name] = async (...args) => {
      events.push("run");
      const result = await client[name](...args);
      running = true;
      if (crashMs !== undefined) setTimeout(() => { running = false; events.push("crashed"); }, crashMs).unref?.();
      else setTimeout(() => { marker = 0xaa; running = false; events.push("drawn"); }, delayMs).unref?.();
      return result;
    };
  }
  wrapped.writeMemory = async (address, bytes) => {
    assert(address === "$033C" && bytes === "00", `unexpected write ${address} ${bytes}`);
    marker = 0;
    events.push("clear");
    return { success: true };
  };
  wrapped.readMemory = async (address, length) => {
    events.push("read");
    if (failReads) return { success: false };
    if (address === "$0039") {
      assert(length === "2", `unexpected CURLIN length ${length}`);
      return { success: true, data: running ? "$0000" : "$FFFF" };
    }
    assert(address === "$033C" && length === "1", `unexpected read ${address} ${length}`);
    return { success: true, data: `$${marker.toString(16).toUpperCase().padStart(2, "0")}` };
  };
  return wrapped;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
