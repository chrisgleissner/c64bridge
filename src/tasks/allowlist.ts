// Allowlist of tool operations that can run as detached "call" tasks (contract C3).
// Pure data: no imports from the tool registry, so access.ts and the engine can read it.
import type { ToolEffect } from "../tools/access.js";
import type { LeaseMode, OperationClass } from "./resources.js";

export interface AllowlistEntry {
  readonly tool: string;
  readonly op: string;
  /** Resource class of the task, used for the lease (not the class of a foreground call). */
  readonly resourceClass: OperationClass;
  readonly lease: LeaseMode;
  /**
   * True when the operation does not follow a later backend switch (it works on a facade pinned
   * at submission or only reads). False when it reads through the active backend on every step,
   * so a backend switch would retarget it; the gate then rejects a switch while it runs.
   */
  readonly pinned: boolean;
  /** Declared effect of the operation, enforced against the access mode at start (and again by the inner invoke). */
  readonly effect: ToolEffect;
  /**
   * "honoured": the operation stops at the next step when ctx.signal aborts.
   * "bounded": it ignores the signal but is bounded by a count/timeout limit; after a cancel its
   * lease stays held until the underlying call has finished.
   */
  readonly cancellation: "honoured" | "bounded";
}

const ENTRIES: readonly AllowlistEntry[] = [
  // Implemented by a later package; reserved here so the legacy and native adapters accept the key.
  { tool: "c64_memory", op: "wait_until", resourceClass: "passive-read", lease: "observe", pinned: true, effect: "read", cancellation: "honoured" },
  { tool: "c64_memory", op: "wait_for_text", resourceClass: "passive-read", lease: "observe", pinned: false, effect: "read", cancellation: "honoured" },
  { tool: "c64_debug", op: "wait_for_state", resourceClass: "passive-read", lease: "observe", pinned: false, effect: "read", cancellation: "honoured" },
  { tool: "c64_debug", op: "profile_frame", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_sound", op: "capture_samples", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "read", cancellation: "honoured" },
  { tool: "c64_sound", op: "pipeline", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_graphics", op: "capture_frame", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "read", cancellation: "bounded" },
  { tool: "c64_graphics", op: "record", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_graphics", op: "capture_sequence", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_graphics", op: "analyze_motion", resourceClass: "host-only", lease: "none", pinned: false, effect: "read", cancellation: "honoured" },
  { tool: "c64_program", op: "batch_run", resourceClass: "program-start", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_test", op: "run_scenario", resourceClass: "program-start", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_test", op: "replay", resourceClass: "program-start", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_test", op: "record", resourceClass: "program-start", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_test", op: "fuzz", resourceClass: "program-start", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_test", op: "matrix", resourceClass: "program-start", lease: "exclusive", pinned: false, effect: "write", cancellation: "honoured" },
  { tool: "c64_program", op: "bundle_run", resourceClass: "capture", lease: "exclusive", pinned: false, effect: "write", cancellation: "bounded" },
  // Writes device storage over FTP; the lease keeps other exclusive tasks off the device while files are stored.
  { tool: "c64_disk", op: "upload", resourceClass: "configuration", lease: "exclusive", pinned: false, effect: "destructive", cancellation: "honoured" },
  // Offline SIDSource work on host files: no device access, so no lease.
  ...([["convert", "write"], ["reconstruct", "write"], ["render", "write"], ["analyze_music", "read"], ["compare", "read"]] as const)
    .map(([op, effect]): AllowlistEntry => ({ tool: "c64_sidsource", op, resourceClass: "host-only", lease: "none", pinned: false, effect, cancellation: "honoured" })),
];

const TABLE: ReadonlyMap<string, AllowlistEntry> = new Map(ENTRIES.map((entry) => [`${entry.tool}.${entry.op}`, entry]));

export function allowlistKey(tool: string, op: string): string {
  return `${tool}.${op}`;
}

export function lookupAllowlist(key: unknown): AllowlistEntry | undefined {
  // The score operations of c64_sidsource were operations of c64_sound; the old key still works.
  return typeof key === "string" ? TABLE.get(key) ?? TABLE.get(key.replace(/^c64_(?:sound|sidwave)\./, "c64_sidsource.")) : undefined;
}

export function listAllowlistKeys(): string[] {
  return [...TABLE.keys()];
}

/** True for operation names that are meant as allowlist keys ("tool.op"). */
export function looksLikeAllowlistKey(operation: unknown): operation is string {
  return typeof operation === "string" && operation.includes(".");
}
