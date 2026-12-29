// Locates the `sidsource` package: the package installed in node_modules, or the directory in SIDSOURCE_DIR (a built
// checkout's `sidsource` folder).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function sidsourceDir() {
  if (process.env.SIDSOURCE_DIR) return path.resolve(process.env.SIDSOURCE_DIR);
  const entry = createRequire(import.meta.url).resolve("sidsource/package.json");
  return path.dirname(entry);
}

export async function loadSidSource() {
  const dir = sidsourceDir();
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const index = await import(pathToFileURL(path.join(dir, "dist", "index.js")).href);
  // 6502-toolkit is a dependency of sidsource: resolve it from there.
  const assemblerPath = createRequire(path.join(dir, "package.json")).resolve("6502-toolkit/assembler");
  const { assemblyToPrgDetailed } = await import(pathToFileURL(assemblerPath).href);
  return { dir, version: manifest.version, parseSidSource: index.parseSidSource, compileSidSource: index.compileSidSource, assemblyToPrgDetailed };
}

/** Runs the sidsource command line tool and returns its standard output. */
export function sidsourceCli(args, options = {}) {
  const dir = sidsourceDir();
  return execFileSync(process.execPath, [path.join(dir, "bin", "sidsource.js"), ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...options });
}

export const showcaseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Where render.mjs, verify.mjs and record.mjs write: SHOWCASE_DIR, or the ignored folder out/ of this example. */
export const outputDir = path.resolve(process.env.SHOWCASE_DIR ?? path.join(showcaseDir, "out"));
