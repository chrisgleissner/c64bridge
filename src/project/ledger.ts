import fs from "node:fs";
import path from "node:path";
import { ToolValidationError } from "../tools/errors.js";
import { writeFileAtomic } from "./files.js";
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

/** The ledger, or undefined when there is none. A file that exists but is not a valid ledger is an error: it is never replaced. */
export function readLedger(dir: string): Ledger | undefined {
  const file = path.join(dir, LEDGER_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ToolValidationError(`${LEDGER_FILE} cannot be read: ${error instanceof Error ? error.message : String(error)}`, { path: file });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ToolValidationError(`${LEDGER_FILE} is not valid JSON. Fix or remove it; the tool does not overwrite it.`, { path: file });
  }
  const ledger = value as Partial<Ledger> | null;
  if (!ledger || typeof ledger !== "object" || ledger.schemaVersion !== 1 || !Array.isArray(ledger.passingTests) || !Array.isArray(ledger.openDefects)) {
    throw new ToolValidationError(`${LEDGER_FILE} is not a version 1 ledger. Fix or remove it; the tool does not overwrite it.`, { path: file });
  }
  return ledger as Ledger;
}

export function writeLedger(dir: string, ledger: Ledger): void {
  writeFileAtomic(path.join(dir, LEDGER_FILE), `${JSON.stringify(ledger, null, 2)}\n`);
}
