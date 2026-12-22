/** c64_memory find_variable: narrows memory down to the bytes that behave as the caller observed over several rounds. */
import { rangeOverlapsIo } from "../ioRange.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import { parseAddressArg } from "./memory.js";
import { jsonResult } from "./responses.js";
import { addressSchema, literalSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { getViceSymbol } from "./translation/symbolRegistry.js";
import type { ToolExecutionContext, ToolRunResult } from "./types.js";

interface Search {
  readonly platform: string | undefined;
  readonly start: number;
  /** Values of the last round. */
  bytes: Uint8Array;
  /** Offsets that matched every round so far. */
  candidates: number[];
  rounds: number;
}

const FIRST = 0x0002;
const LAST = 0xcfff;
const SHOWN = 16;

const TESTS: Readonly<Record<string, (now: number, before: number) => boolean>> = {
  equal: (now, before) => now === before,
  changed: (now, before) => now !== before,
  higher: (now, before) => now > before,
  lower: (now, before) => now < before,
};

export const findVariableArgsSchema = objectSchema({
  description: "Find where a program keeps a value: start, let it change, then narrow the candidates down round by round.",
  properties: {
    op: optionalSchema(literalSchema("find_variable")),
    test: stringSchema({ description: "start, then per round: equal, changed, higher, lower (against the last round) or the exact value (3, $03).", minLength: 1 }),
    startAddress: optionalSchema(addressSchema()),
    endAddress: optionalSchema(addressSchema()),
  },
  required: ["test"],
  additionalProperties: false,
});

/** One search per machine connection. */
const searches = new WeakMap<object, Search>();

const hex = (value: number, digits: number) => `$${value.toString(16).toUpperCase().padStart(digits, "0")}`;

function parseValue(test: string): number | undefined {
  const match = /^(?:(?:\$|0x)([0-9a-f]{1,2})|(\d{1,3}))$/i.exec(test);
  const value = match ? (match[1] ? Number.parseInt(match[1], 16) : Number(match[2])) : undefined;
  return value !== undefined && value <= 0xff ? value : undefined;
}

export async function executeFindVariable(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const args = findVariableArgsSchema.parse(rawArgs ?? {});
    const test = args.test.trim().toLowerCase();
    const value = parseValue(test);
    if (test !== "start" && value === undefined && !Object.keys(TESTS).includes(test)) {
      throw new ToolValidationError("test must be start, equal, changed, higher, lower or a byte value such as 3 or $03", { path: "$.test" });
    }
    const platform = ctx.platform?.id;
    const known = searches.get(ctx.client);
    let search = known?.platform === platform ? known : undefined;
    const ranged = args.startAddress !== undefined || args.endAddress !== undefined;
    if (test === "start" || (!search && value !== undefined)) {
      const start = args.startAddress === undefined ? FIRST : parseAddressArg(args.startAddress, "$.startAddress");
      const end = args.endAddress === undefined ? Math.max(start, LAST) : parseAddressArg(args.endAddress, "$.endAddress");
      if (end < start) throw new ToolValidationError("endAddress must be >= startAddress", { path: "$.endAddress" });
      if (rangeOverlapsIo(start, end - start + 1)) {
        throw new ToolValidationError("The range overlaps the I/O area $D000-$DFFF, whose registers change by themselves; choose a range outside it.", { path: "$.endAddress" });
      }
      const bytes = await ctx.client.readMemoryRaw(start, end - start + 1);
      search = { platform, start, bytes, candidates: Array.from(bytes.keys()), rounds: 0 };
      if (value !== undefined) search.candidates = search.candidates.filter((offset) => bytes[offset] === value);
      searches.set(ctx.client, search);
      return report(search, undefined);
    }
    if (!search) throw new ToolValidationError('No search is running on this machine. Begin with test "start" or with the value that the variable has now.', { path: "$.test" });
    if (ranged) throw new ToolValidationError('The range is fixed when a search begins; use test "start" for another one.', { path: "$.startAddress" });
    const before = search.bytes;
    const bytes = await ctx.client.readMemoryRaw(search.start, before.length);
    const matches = value !== undefined ? (now: number) => now === value : TESTS[test]!;
    search.candidates = search.candidates.filter((offset) => matches(bytes[offset]!, before[offset]!));
    search.bytes = bytes;
    search.rounds += 1;
    return report(search, before);
  } catch (error) {
    return error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error);
  }
}

function report(search: Search, before: Uint8Array | undefined): ToolRunResult {
  const { candidates, bytes, start, rounds } = search;
  const named = (offset: number) => getViceSymbol(start + offset);
  // A list of thousands of addresses says nothing; labels of the program come first.
  const shown = candidates.length > 256 ? [] : [...candidates].sort((x, y) => Number(named(y) !== undefined) - Number(named(x) !== undefined) || x - y).slice(0, SHOWN);
  const list = shown.map((offset) => {
    const label = named(offset);
    const old = before && before[offset] !== bytes[offset] ? `${hex(before[offset]!, 2)}->` : "";
    return `${label ? `${label} ` : ""}${hex(start + offset, 4)}=${old}${hex(bytes[offset]!, 2)}`;
  });
  const next = candidates.length === 0
    ? 'No byte fits all rounds. Begin again with test "start"; the value may be stored in another form (BCD, screen code, counted from 0).'
    : candidates.length > SHOWN
      ? "Let the value change, or let time pass without a change (equal), and call again."
      : 'c64_debug trace with one of these addresses names the code that writes it (VICE).';
  return jsonResult({ candidates: candidates.length, rounds, ...(list.length ? { list } : {}), next }, { success: true, candidates: candidates.length, rounds });
}
