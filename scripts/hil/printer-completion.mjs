import { performance } from "node:perf_hooks";
import { sleep } from "./lib.mjs";

const WAIT_MS = 20_000;

export function printerJobState(screen) {
  const lines = screen.split("\n").map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1);
  if (lines.some((line) => /^\?[A-Z ]*ERROR\b/.test(line))) return "BASIC error";
  if (lines.includes("RUN")) {
    return last === "READY."
      ? "complete"
      : "RUN started but has not returned to READY.";
  }
  if (lines.some((line) => /^LOAD\s*"/.test(line))) {
    if (last === "READY.") return "loaded but has not started RUN";
    return lines.some((line) => line.startsWith("SEARCHING FOR "))
      ? "loading the printer program"
      : "LOAD typed but not executed";
  }
  return "waiting for the boot LOAD command";
}

export async function waitForPrinterJob(c, label) {
  // Leave the boot cartridge time to finish before the first screen read.
  const deadline = performance.now() + WAIT_MS;
  await sleep(3_000);
  for (;;) {
    const screen = (await c.must("c64_memory", { op: "read_screen" })).val.screen;
    const state = printerJobState(screen);
    if (state === "complete") return;
    if (state === "BASIC error" || performance.now() >= deadline) {
      throw new Error(`${label}: ${state}\n${screen}`);
    }
    await sleep(500);
  }
}
