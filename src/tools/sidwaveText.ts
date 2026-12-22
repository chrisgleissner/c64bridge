/** Shorter forms of SIDWave results for the text a client gets (ResultWireText.shown). The structured data stays complete. */
import { isPlainRecord } from "../mcp/resultText.js";

type DataRecord = Record<string, unknown>;

/** Longer texts of a change are cut to the part that differs. */
const WHOLE_TEXT_CHARS = 120;
/** Characters kept on both sides of the part that differs. */
const CONTEXT_CHARS = 20;

/** An analysis without the texts that describe each method, and without the runs when every bar is a run of its own. */
export function shownAnalysis(data: DataRecord): DataRecord {
  const shown = withoutMethods(data) as DataRecord;
  if (isPlainRecord(shown.form) && Array.isArray(shown.form.runs) && shown.form.runs.every((run) => isPlainRecord(run) && run.bars === 1)) {
    const { runs: _runs, ...form } = shown.form;
    shown.form = form; // barLabels states the same
  }
  return shown;
}

function withoutMethods(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutMethods);
  if (!isPlainRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "method").map(([key, entry]) => [key, withoutMethods(entry)]));
}

/** A change of a score: of long texts, such as the grooves of a voice, only the part that differs. */
export function shownChange<T extends { before?: unknown; after?: unknown; summary?: unknown }>(change: T): DataRecord {
  const { summary: _summary, ...rest } = change; // "<path> changed"
  const { before, after } = change;
  if (typeof before !== "string" || typeof after !== "string" || Math.max(before.length, after.length) <= WHOLE_TEXT_CHARS) return rest;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const cut = (text: string): string => {
    const start = Math.max(0, head - CONTEXT_CHARS);
    const end = Math.min(text.length, text.length - tail + CONTEXT_CHARS);
    return `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`;
  };
  return { ...rest, before: cut(before), after: cut(after) };
}

/** The contract of a game build with its addresses as `$1000`: the caller writes them into assembler source. */
export function shownContract(contract: DataRecord): DataRecord {
  return Object.fromEntries(Object.entries(contract).map(([key, value]) =>
    [key, ["entryPoints", "memory", "zeroPage", "sidRegisters"].includes(key) ? withHexAddresses(value, key === "zeroPage" ? 2 : 4) : value]));
}

function withHexAddresses(value: unknown, digits: number): unknown {
  if (Array.isArray(value)) return value.map((entry) => withHexAddresses(entry, digits));
  if (!isPlainRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, typeof entry === "number" && key !== "bytes" ? `$${entry.toString(16).toUpperCase().padStart(digits, "0")}` : withHexAddresses(entry, digits)]));
}
