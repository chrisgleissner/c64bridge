// Whether the firmware build of a device contains a 1541ultimate commit, for claims that hold only from that commit on
// (doc/knowledge/conventions.md section 6). The version string does not identify a build; /v1/info `git_commit_hash` does.
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

/** The local 1541ultimate clone: FIRMWARE_REPO, else ~/dev/c64/1541ultimate (as localSourceReader in scripts/knowledge.mjs). */
export const firmwareRepo = () => process.env.FIRMWARE_REPO ?? path.join(os.homedir(), "dev/c64/1541ultimate");

const runGit = (repo, args) => spawnSync("git", ["-C", repo, ...args], { stdio: "ignore" }).status;

/**
 * { contains: true | false | null, how }. Decided by `git merge-base --is-ancestor <commit> <deviceHash>` in the clone when
 * the clone holds both commits; otherwise by `known` ({ "<build hash prefix>": boolean }, a list the case keeps, each entry
 * once decided in the clone); otherwise null (not decidable: no hash, a build whose source is not public, no clone).
 * `git(repo, args)` returns the exit status (tests pass a fake).
 */
export function buildContains(deviceHash, commit, { known = {}, repo = firmwareRepo(), git = runGit } = {}) {
  const hash = String(deviceHash ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(hash)) return { contains: null, how: `the device reports no git_commit_hash ("${deviceHash ?? ""}")` };
  const has = (rev) => git(repo, ["cat-file", "-e", `${rev}^{commit}`]) === 0;
  if (has(hash) && has(commit)) {
    const s = git(repo, ["merge-base", "--is-ancestor", commit, hash]);
    if (s === 0) return { contains: true, how: `build ${hash} contains ${commit} (merge-base in the local 1541ultimate clone)` };
    if (s === 1) return { contains: false, how: `build ${hash} does not contain ${commit} (merge-base in the local 1541ultimate clone)` };
  }
  const k = Object.keys(known).find((x) => hash.startsWith(x.toLowerCase()) || x.toLowerCase().startsWith(hash));
  if (k !== undefined) return { contains: Boolean(known[k]), how: `build ${hash} ${known[k] ? "contains" : "does not contain"} ${commit} (list in the case)` };
  return { contains: null, how: `build ${hash} is neither in the local 1541ultimate clone nor in the list of the case, so whether it contains ${commit} is not known` };
}
