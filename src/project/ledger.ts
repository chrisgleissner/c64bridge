import fs from "node:fs";
import path from "node:path";
import { LEDGER_FILE } from "./manifest.js";

export interface LedgerBuild {
  ok: boolean;
  tools: Array<{ name: string; version: string }>;
  prgPath?: string;
  prgBytes?: number;
  errors: number;
  /** Segment name to bytes used, of this build. */
  used?: Record<string, number>;
}

/** Content of `project.json`: the build ledger and the milestone state that later operations fill in. */
export interface Ledger {
  schemaVersion: 1;
  name: string;
  milestone?: string;
  passingTests: string[];
  openDefects: string[];
  lastBuild?: LedgerBuild;
  /** Segment usage of the last successful build: the reference for the change report of the next one. */
  baseline?: Record<string, number>;
}

export function emptyLedger(name: string): Ledger {
  return { schemaVersion: 1, name, passingTests: [], openDefects: [] };
}

export function readLedger(dir: string): Ledger | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, LEDGER_FILE), "utf8")) as Ledger;
    return value && value.schemaVersion === 1 ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Writes through a temporary file and a rename, so that a reader never sees a partial ledger. */
export function writeLedger(dir: string, ledger: Ledger): void {
  const target = path.join(dir, LEDGER_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(ledger, null, 2)}\n`);
  fs.renameSync(temp, target);
}
