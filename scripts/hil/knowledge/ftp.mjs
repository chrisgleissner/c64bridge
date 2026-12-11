// FTP helpers for knowledge cases that need scratch files on the device's storage (curl, every call bounded to 15 s).
import { execFileSync } from "node:child_process";

export const SCRATCH_DIR = "_kc-scratch";

export function ftp(host, args, { allowFail = false } = {}) {
  try { return execFileSync("curl", ["-s", "-m", "15", ...args], { maxBuffer: 1 << 24 }); }
  catch (e) { if (allowFail) return null; throw new Error(`curl ${args.join(" ")}: ${e.message.split("\n")[0]}`); }
}
export const ftpQuote = (host, cmd) => ftp(host, [`ftp://${host}/`, "-Q", cmd, "--list-only", "-o", "/dev/null"], { allowFail: true }) !== null;
export const ftpGet = (host, p) => ftp(host, [`ftp://${host}${p}`], { allowFail: true });
export const ftpList = (host, p) => ftp(host, [`ftp://${host}${p}`, "--list-only"], { allowFail: true });

const listing = (host, root) => String(ftpList(host, `${root}/${SCRATCH_DIR}/`) ?? "").split(/\r?\n/).filter(Boolean);

/**
 * Creates /<root>/_kc-scratch, or reuses one left by an interrupted run. Returns false if the storage is not writable,
 * else the names already in the folder (files that an earlier run could not delete).
 */
export function makeScratch(host, root) {
  if (ftpQuote(host, `MKD ${root}/${SCRATCH_DIR}`)) return [];
  return ftpList(host, `${root}/${SCRATCH_DIR}/`) !== null ? listing(host, root) : false;
}

/**
 * Deletes the given files and the scratch folder. Returns the names this run left behind (empty when clean); names in
 * `leftover` (from makeScratch) are not counted.
 */
export function removeScratch(host, root, files, leftover = []) {
  for (const f of files) ftpQuote(host, `DELE ${root}/${SCRATCH_DIR}/${f}`);
  if (ftpQuote(host, `RMD ${root}/${SCRATCH_DIR}`)) return [];
  return listing(host, root).filter((n) => !leftover.includes(n));
}

/** Uploads the host file `local` to `remote` (a device path) with curl; the transfer is bounded to 60 s. Returns true on success. */
export function ftpPut(host, remote, local) {
  try { execFileSync("curl", ["-s", "-m", "60", "-T", local, `ftp://${host}${remote}`], { maxBuffer: 1 << 24 }); return true; } catch { return false; }
}
