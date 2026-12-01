import fs from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve("test/tmp/meta");
await fs.mkdir(ROOT, { recursive: true });

export function createLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

export function tmpPath(subdir, name) {
  const dir = path.join(ROOT, subdir);
  return { dir, file: path.join(dir, name) };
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
 * a program run starts; `events` (optional) records "clear", "run", "drawn" and "read" in order.
 */
export function withPetsciiMarker(client, { delayMs = 0, events = [] } = {}) {
  let marker = 0;
  const wrapped = { ...client };
  for (const name of ["renderPetsciiScreenAndRun", "uploadAndRunBasic"]) {
    if (typeof client[name] !== "function") continue;
    wrapped[name] = async (...args) => {
      events.push("run");
      const result = await client[name](...args);
      setTimeout(() => { marker = 0xaa; events.push("drawn"); }, delayMs).unref?.();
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
    assert(address === "$033C" && length === "1", `unexpected read ${address} ${length}`);
    events.push("read");
    return { success: true, data: `$${marker.toString(16).toUpperCase().padStart(2, "0")}` };
  };
  return wrapped;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
