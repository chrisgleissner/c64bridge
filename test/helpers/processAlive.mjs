import fs from "node:fs";

/**
 * True while the process runs. A process that has ended stays as a zombie until its parent collects it, and signal 0 still
 * reaches it. When its parent has ended too, PID 1 is the parent, and PID 1 of a container without an init collects nothing.
 */
export function processAlive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z /s.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return !fs.existsSync("/proc/self/stat"); }
}
