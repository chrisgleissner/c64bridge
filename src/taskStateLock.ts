import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export function processIsAlive(pid: unknown): boolean {
  if (!Number.isSafeInteger(pid) || Number(pid) <= 0) return false;
  try { process.kill(Number(pid), 0); return true; }
  catch (error: any) { return error?.code === "EPERM"; }
}

type Claim = { key: string; choosing: boolean; ticket: number };

/** Claims currently held by this server, including on hosts without procfs. */
const heldKeys = new Set<string>();

async function readProcFile(path: string): Promise<string | undefined> {
  try { return await fs.readFile(path, "utf8"); }
  catch (error: any) {
    if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error?.code)) return undefined;
    throw error;
  }
}

let bootId: Promise<string | undefined> | undefined;

async function processIdentity(pid: number): Promise<string | undefined> {
  if (process.platform !== "linux") return undefined;
  bootId ??= readProcFile("/proc/sys/kernel/random/boot_id").then((value) => value?.trim());
  const boot = await bootId;
  if (!boot) return undefined;
  const stat = await readProcFile(`/proc/${pid}/stat`);
  // The executable name can contain spaces and closing parentheses. Field 22
  // (start time in clock ticks since boot) follows the last closing parenthesis.
  const start = stat?.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  if (!start || !/^\d+$/.test(start)) return undefined;
  return `${boot}:${start}`;
}

/** Filesystem bakery lock for servers sharing a local PID namespace.
 * Publishing "choosing" before reading tickets prevents simultaneous entrants.
 * Only a dead owner or a proven different process can lose its claim. When
 * identity is unavailable, an ambiguous foreign claim remains until its PID
 * exits, so a suspended writer can safely resume its read/merge/write.
 */
export async function withTaskStateLock<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const directory = `${file}.lock`;
  await fs.mkdir(dirname(file), { recursive: true });
  await fs.mkdir(directory, { recursive: true });
  const key = `${process.pid}_${randomUUID()}.json`;
  const claimPath = join(directory, key);
  const temporary = `${claimPath}.tmp`;
  const identity = await processIdentity(process.pid);
  heldKeys.add(key);
  async function publish(choosing: boolean, ticket: number): Promise<void> {
    await fs.writeFile(temporary, JSON.stringify({ choosing, ticket, identity }));
    await fs.rename(temporary, claimPath);
  }
  async function claims(): Promise<Claim[]> {
    const entries = await fs.readdir(directory);
    const result: Claim[] = [];
    for (const entry of entries) {
      const match = /^(\d+)_[a-f0-9-]+\.json$/.exec(entry);
      if (!match || entry === key) continue;
      const pid = Number(match[1]);
      const path = join(directory, entry);
      if (!processIsAlive(pid)) {
        await fs.rm(path, { force: true });
        continue;
      }
      try {
        const data = JSON.parse(await fs.readFile(path, "utf8"));
        const current = typeof data.identity === "string" ? await processIdentity(pid) : undefined;
        const replaced = current !== undefined && current !== data.identity;
        const oldLocalClaim = current === undefined && pid === process.pid && !heldKeys.has(entry);
        if (replaced || oldLocalClaim) {
          // Claim names are unique to an attempt, even when the PID is reused.
          await fs.rm(path, { force: true });
          continue;
        }
        result.push({ key: entry, choosing: data.choosing !== false, ticket: Number.isSafeInteger(data.ticket) && data.ticket > 0 ? data.ticket : 0 });
      } catch (error: any) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    return result;
  }
  try {
    await publish(true, 0);
    const ticket = 1 + Math.max(0, ...(await claims()).map((claim) => claim.ticket));
    await publish(false, ticket);
    const deadline = Date.now() + 10_000;
    for (;;) {
      const contenders = await claims();
      if (!contenders.some((claim) => claim.choosing || claim.ticket < ticket || (claim.ticket === ticket && claim.key < key))) break;
      if (Date.now() > deadline) throw new Error("Timed out waiting for background task state lock");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return await operation();
  } finally {
    await fs.rm(temporary, { force: true });
    await fs.rm(claimPath, { force: true });
    heldKeys.delete(key);
  }
}
