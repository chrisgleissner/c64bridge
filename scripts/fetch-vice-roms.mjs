#!/usr/bin/env node
// Downloads the C64 ROM images that the VICE experiments of test/knowledge need and installs them into the VICE data
// directory. The Debian and Ubuntu x64sc packages ship without ROM images, so x64sc cannot start there otherwise.
//
//   node scripts/fetch-vice-roms.mjs [--dest <dir>] [--check]
//
// Each image comes from the pinned commit of the VICE svn mirror and is accepted only when its SHA-256 equals the hash
// registered in the ROM table of doc/knowledge/sources.md. Nothing is written unless every image matches.
// --dest      directory that receives C64/ and DRIVES/ (default: the system file directory of the x64sc on PATH,
//             as x64sc reports it with -verbose, else /usr/share/vice)
// --check     only report whether the images are installed with the registered hashes (exit 1 when not)
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MIRROR_COMMIT = "90b1524c3bed7ac7775e6a604d2da7533248228a";
const RAW = `https://raw.githubusercontent.com/VICE-Team/svn-mirror/${MIRROR_COMMIT}/vice/data`;

/** Register code in doc/knowledge/sources.md -> path below the VICE data directory. */
export const ROM_FILES = Object.freeze({
  BASIC: "C64/basic-901226-01.bin",
  "KERNAL-03": "C64/kernal-901227-03.bin",
  "KERNAL-02": "C64/kernal-901227-02.bin",
  CHARGEN: "C64/chargen-901225-01.bin",
  DOS1541: "DRIVES/dos1541-325302-01+901229-05.bin",
});

export const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** [{ code, file, sha256 }] for the images of ROM_FILES, from the "ROM images" table of the source register. */
export function registeredRoms(sourcesPath = path.join(root, "doc/knowledge/sources.md")) {
  const text = fs.readFileSync(sourcesPath, "utf8");
  const section = text.split(/^## ROM images$/m)[1]?.split(/^## /m)[0] ?? "";
  const hashes = new Map();
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    const code = /^`([^`]+)`$/.exec(cells[1] ?? "")?.[1];
    const hash = /`([0-9a-f]{64})`/.exec(cells[3] ?? "")?.[1];
    if (code && hash) hashes.set(code, hash);
  }
  return Object.entries(ROM_FILES).map(([code, file]) => {
    const hash = hashes.get(code);
    if (!hash) throw new Error(`doc/knowledge/sources.md has no SHA-256 for ROM code ${code}`);
    return { code, file, sha256: hash };
  });
}

/** The system file directory that the given x64sc reports (-verbose), or null when it cannot be run or does not say. */
export function viceReportedDirectory(binary) {
  const env = { ...process.env };
  delete env.DISPLAY; // -console needs no display
  const run = spawnSync(binary, ["-console", "-default", "+sound", "-warp", "-limitcycles", "1000", "-verbose"], { encoding: "utf8", timeout: 60_000, env, stdio: ["ignore", "pipe", "pipe"] });
  if (run.error) return null;
  const output = `${run.stdout}\n${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, ""); // VICE colours its messages
  return /Main: VICE system file directory: '([^']+)'/.exec(output)?.[1] ?? null;
}

/** First line of the check: which registered images are in `dir`, and whether their hashes match. */
export function inspectInstalled(dir, roms = registeredRoms()) {
  return roms.map((rom) => {
    const file = path.join(dir, rom.file);
    if (!fs.existsSync(file)) return { ...rom, path: file, state: "missing" };
    return { ...rom, path: file, state: sha256(fs.readFileSync(file)) === rom.sha256 ? "ok" : "wrong-hash" };
  });
}

async function download(rom) {
  const url = `${RAW}/${rom.file.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main(argv) {
  let dest;
  let check = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dest") dest = argv[++i];
    else if (argv[i] === "--check") check = true;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (argv.includes("--dest") && !dest) throw new Error("--dest needs a directory");
  if (!dest) {
    const binary = process.env.VICE_BINARY || "x64sc";
    dest = viceReportedDirectory(binary) ?? "/usr/share/vice";
    console.log(`VICE data directory: ${dest}`);
  }
  const roms = registeredRoms();
  const installed = inspectInstalled(dest, roms);
  if (check) {
    for (const r of installed) console.log(`${r.state.padEnd(10)} ${r.path}`);
    process.exit(installed.every((r) => r.state === "ok") ? 0 : 1);
  }
  const fetched = [];
  for (const rom of roms) {
    const current = installed.find((r) => r.code === rom.code);
    if (current?.state === "ok") { console.log(`present ${rom.file}`); continue; }
    const bytes = await download(rom);
    const actual = sha256(bytes);
    if (actual !== rom.sha256) throw new Error(`${rom.file}: SHA-256 ${actual} differs from the registered ${rom.sha256}; nothing was installed`);
    fetched.push({ rom, bytes });
  }
  for (const { rom, bytes } of fetched) {
    const target = path.join(dest, rom.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    console.log(`installed ${target} (${bytes.length} bytes, SHA-256 verified)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`fetch-vice-roms: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
}
