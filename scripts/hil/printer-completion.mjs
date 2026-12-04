import { sleep } from "./lib.mjs";

const FIRST_READ_MS = 3_000;
const LABEL_READ_MS = 8_000;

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

export async function waitForPrinterJob(c, label, { wait = sleep } = {}) {
  // One screen read at 3 s decides the result, as before the diagnostics were added: every read is a DMA access
  // that stops the C64 while the IEC side keeps running, so polling could itself disturb the job. A job that is
  // not complete then gets one more read only to label the phase it is in; it fails either way.
  await wait(FIRST_READ_MS);
  const read = async () => (await c.must("c64_memory", { op: "read_screen" })).val.screen;
  const first = await read();
  const state = printerJobState(first);
  if (state === "complete") return;
  if (state !== "BASIC error") await wait(LABEL_READ_MS - FIRST_READ_MS);
  const later = state === "BASIC error" ? first : await read();
  const laterState = printerJobState(later);
  const phase = laterState === state ? state : `${state} at 3 s; ${laterState} at ${LABEL_READ_MS / 1000} s`;
  throw new Error(`${label}: ${phase}\n${later}`);
}
