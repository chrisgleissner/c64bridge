import type { ToolRunResult } from "../tools/types.js";

/** Strings at least this long that the message contains are not repeated after it. */
const PAYLOAD_CHARS = 16;
/** Shorter strings are left out only when the message holds them as a whole word. */
const WORD_CHARS = 4;
/** Values longer than this go on lines of their own instead of into a comma-separated list. */
const LIST_ITEM_CHARS = 60;
/** Largest list and record written inside one row. */
const MAX_INLINE_LIST = 16;
const MAX_INLINE_KEYS = 6;
/** Rows from which a table states a value that all rows share in its header. */
const MIN_ROWS_FOR_COMMON = 4;
/** Error details that the message states as limits (see describeLimits in tools/errors.ts). */
const LIMIT_KEYS = new Set([
  "message", "allowed", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "example", "received", "pattern",
]);

type DataRecord = Record<string, unknown>;

export function isPlainRecord(value: unknown): value is DataRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const isScalar = (value: unknown): boolean => value === null || typeof value !== "object";
const isMultiline = (value: unknown): value is string => typeof value === "string" && value.includes("\n");
const entriesOf = (record: DataRecord): Array<[string, unknown]> =>
  Object.entries(record).filter(([key, value]) => value !== undefined && !(key === "value" && repeatsHex(record)));

/** A register or byte listed as `value` and `hex` states one number twice. */
function repeatsHex({ value, hex }: DataRecord): boolean {
  return typeof value === "number" && typeof hex === "string" && Number.parseInt(hex.replace(/^(\$|0x)/, ""), 16) === value;
}

/** One value on a line of its own. */
function scalarText(value: unknown): string {
  if (typeof value !== "string") return String(value);
  return value === "" || value !== value.trim() || /[\r\n\t]/.test(value) ? JSON.stringify(value) : value;
}

/** One value inside `key=value` pairs. */
const cellText = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(cellText).join(",")}]`;
  if (isPlainRecord(value)) return `{${pairs(value)}}`;
  return typeof value === "string" && /[\s=|,\]}]/.test(value) ? JSON.stringify(value) : scalarText(value);
};

const isCell = (value: unknown): boolean => isScalar(value) && !isMultiline(value);

/** A record that fits on one line: scalars, short scalar lists and small records of scalars. */
const isFlat = (value: unknown): value is DataRecord =>
  isPlainRecord(value) && entriesOf(value).every(([, entry]) =>
    isCell(entry)
    || (Array.isArray(entry) && entry.length <= MAX_INLINE_LIST && entry.every(isCell))
    || (isPlainRecord(entry) && entriesOf(entry).length <= MAX_INLINE_KEYS && entriesOf(entry).every(([, item]) => isCell(item))));

const pairs = (record: DataRecord): string => entriesOf(record).map(([key, value]) => `${key}=${cellText(value)}`).join(" ");

/** Rows with the same keys become a table, so the keys are written once. */
function tableLines(rows: readonly DataRecord[]): { header: string; lines: string[] } | undefined {
  if (rows.length < 2) return undefined;
  const allKeys = [...new Set(rows.flatMap((row) => entriesOf(row).map(([key]) => key)))];
  const filled = rows.reduce((sum, row) => sum + entriesOf(row).length, 0);
  if (allKeys.length === 0 || filled < rows.length * allKeys.length * 0.75) return undefined;
  // A value that every row of a longer table repeats is stated once.
  const same = rows.length >= MIN_ROWS_FOR_COMMON
    ? allKeys.filter((key) => rows.every((row) => row[key] !== undefined && cellText(row[key]) === cellText(rows[0]![key])))
    : [];
  const keys = same.length < allKeys.length ? allKeys.filter((key) => !same.includes(key)) : allKeys;
  const common = keys.length < allKeys.length ? `; in every row: ${pairs(Object.fromEntries(same.map((key) => [key, rows[0]![key]])))}` : "";
  const cells = rows.map((row) => keys.map((key) => {
    const value = row[key];
    if (value === undefined) return "-";
    return typeof value === "string" && !value.includes("|") ? scalarText(value) : cellText(value);
  }));
  const separator = cells.some((row) => row.some((cell) => /\s/.test(cell))) ? " | " : " ";
  return { header: `${keys.join(separator)}${common}`, lines: cells.map((row) => row.join(separator)) };
}

const indent = (lines: readonly string[]): string[] => lines.map((line) => `  ${line}`);

function arrayLines(key: string, items: readonly unknown[]): string[] {
  if (items.length === 0) return [`${key}: none`];
  if (items.every(isScalar)) {
    const texts = items.map(scalarText);
    return texts.some((text) => text.length > LIST_ITEM_CHARS || /[,;]|: /.test(text))
      ? [`${key}:`, ...texts.map((text) => `- ${text}`)]
      : [`${key}: ${texts.join(", ")}`];
  }
  if (items.every(isFlat)) {
    const table = tableLines(items as DataRecord[]);
    return table ? [`${key} (${table.header}):`, ...indent(table.lines)] : [`${key}:`, ...items.map((item) => `- ${pairs(item as DataRecord)}`)];
  }
  return [`${key}:`, ...items.flatMap((item) => {
    const lines = isPlainRecord(item) ? recordLines(item) : [Array.isArray(item) ? JSON.stringify(item) : scalarText(item)];
    return lines.map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`));
  })];
}

/** A 40x25 text screen with only the used rows, each after its row number. */
export function screenText(screen: string): string {
  const rows = screen.split("\n").map((row, index) => [index, row.trimEnd()] as const).filter(([, row]) => row !== "");
  return rows.length === 0 ? "screen: blank" : ["screen (row|text, blank rows left out):", ...rows.map(([index, row]) => `${index}|${row}`)].join("\n");
}

function valueLines(key: string, value: unknown): string[] {
  if (key === "screen" && isMultiline(value)) return screenText(value).split("\n");
  if (isMultiline(value)) return [`${key}:`, ...value.split("\n")];
  if (isScalar(value)) return [`${key}: ${scalarText(value)}`];
  if (Array.isArray(value)) return arrayLines(key, value);
  const record = value as DataRecord;
  if (entriesOf(record).length === 0) return [`${key}: none`];
  return isFlat(record) ? [`${key}: ${pairs(record)}`] : [`${key}:`, ...indent(recordLines(record))];
}

/** Values with line breaks come last, so that the lines of a listing do not hide the keys after it. */
function recordLines(record: DataRecord): string[] {
  const entries = entriesOf(record);
  return [...entries.filter(([, value]) => !isMultiline(value)), ...entries.filter(([, value]) => isMultiline(value))]
    .flatMap(([key, value]) => valueLines(key, value));
}

/** Structured data as plain lines: `key: value`, a table for a list of similar records, a block for text with line breaks. */
export function renderData(data: unknown): string {
  if (isPlainRecord(data)) return recordLines(data).join("\n");
  if (Array.isArray(data)) return arrayLines("items", data).join("\n");
  return String(data);
}

const sameValue = (a: unknown, b: unknown): boolean => {
  const normal = (value: unknown) => (typeof value === "string" ? value.replace(/^\$/, "").toUpperCase() : JSON.stringify(value));
  return normal(a) === normal(b);
};

/** Lifts `details` to the top level without the values that are already there. */
function liftDetails(data: DataRecord): DataRecord {
  const { details, ...rest } = data;
  if (details === undefined || details === null) return rest;
  if (!isPlainRecord(details)) return data;
  const own = Object.values(rest);
  const lifted = Object.entries(details).filter(([key, value]) =>
    !(key in rest && sameValue(rest[key], value)) && !own.some((entry) => typeof value === "string" && value.length >= WORD_CHARS && sameValue(entry, value)));
  return { ...rest, ...Object.fromEntries(lifted.map(([key, value]) => [key in rest ? `details.${key}` : key, value])) };
}

function containsWord(text: string, word: string): boolean {
  const inWord = (char: string | undefined) => char !== undefined && /[\w$]/.test(char);
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (!inWord(text[at - 1]) && !inWord(text[at + word.length])) return true;
  }
  return false;
}

function countStrings(value: unknown, counts: Map<string, number>): void {
  if (typeof value === "string") counts.set(value, (counts.get(value) ?? 0) + 1);
  else if (Array.isArray(value)) value.forEach((entry) => countStrings(entry, counts));
  else if (isPlainRecord(value)) Object.values(value).forEach((entry) => countStrings(entry, counts));
}

/**
 * The data without the strings the message already holds. A short string that occurs under several keys stays,
 * because the message cannot tell which of them it names. Numbers, booleans and nested records always stay.
 */
function withoutStated(data: DataRecord, message: string): DataRecord {
  const counts = new Map<string, number>();
  countStrings(data, counts);
  const stated = (value: unknown): boolean => {
    if (typeof value !== "string") return false;
    if (value.length >= PAYLOAD_CHARS) return message.includes(value);
    return value.length >= WORD_CHARS && counts.get(value) === 1 && containsWord(message, value);
  };
  return Object.fromEntries(Object.entries(data).filter(([, value]) =>
    !stated(value) && !(Array.isArray(value) && value.length > 0 && value.every(stated))));
}

/** The details of an error that its message does not state, for example the screen of a program that failed. */
function errorDetails(data: DataRecord): DataRecord {
  const error = data.error;
  const details = isPlainRecord(error) && isPlainRecord(error.details) ? error.details : {};
  return Object.fromEntries(Object.entries(details).filter(([key, value]) => !LIMIT_KEYS.has(key) && value !== null && value !== undefined));
}

/** Whether a text is the JSON form of the data, as jsonResult writes it. */
function isJsonOf(text: string, data: unknown): boolean {
  if (!/^[[{]/.test(text)) return false;
  const json = JSON.stringify(data);
  if (text === json) return true;
  try { return JSON.stringify(JSON.parse(text)) === json; } catch { return false; }
}

/**
 * The first text block as the client gets it. MCP clients pass either the text or the structured data to the
 * model, so the text states every fact, each one once: the tool's message, then the data the message does not hold.
 * `wire` of the result adjusts this: `text` replaces the message, `covers` names data keys that the text states and
 * `shown` holds shorter forms of data keys.
 */
export function resultText(result: ToolRunResult): string {
  const first = result.content.find((block) => block.type === "text");
  const own = first?.type === "text" ? first.text : "";
  const data = result.structuredContent?.data;
  if (data === undefined || data === own) return result.wire?.text ?? own;
  const message = result.wire?.text ?? (isJsonOf(own, data) ? "" : own);
  if (!isPlainRecord(data)) return message || renderData(data);

  const covered = new Set(result.wire?.covers ?? []);
  const failed = result.isError === true;
  const facts = Object.fromEntries(Object.entries(liftDetails({ ...data, ...result.wire?.shown })).filter(([key, value]) =>
    !covered.has(key) && !(message !== "" && (key === "message" || (key === "error" && failed))) && !(key === "success" && (value === true || failed))));
  // The firmware answers every REST call with a list of errors; an empty one says what the message says.
  if (!failed && Array.isArray(facts.errors) && facts.errors.length === 0) delete facts.errors;
  if (failed && message !== "") {
    for (const [key, value] of Object.entries(errorDetails(data))) if (!(key in facts) && !covered.has(key)) facts[key] = value;
  }
  const body = renderData(message === "" ? facts : withoutStated(facts, message));
  if (message === "" || body === "") return message || body || (failed ? "The call failed." : "Done.");
  return `${message}\n${body}`;
}

/** All text of a result, for a result that is quoted inside another one (a batch command, a finished task). */
export function allResultText(result: ToolRunResult): string {
  const texts = result.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
  return [resultText(result), ...texts.slice(1)].join("\n");
}
