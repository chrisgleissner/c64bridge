import { Buffer } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import {
  defineToolModule,
  OPERATION_DISCRIMINATOR,
  type OperationHandlerMap,
  type OperationMap,
  type ToolExecutionContext,
  type ToolRunResult,
} from "./types.js";
import { addressSchema, booleanSchema, numberSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { jsonResult, textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";
import { screenText } from "../mcp/resultText.js";
import { disassemble, formatDisassembly, opcodeMetadata } from "./translation/disassembler.js";
import { getSymbolAddress, getViceSymbolNames, getViceSymbols } from "./translation/symbolRegistry.js";
import { resolveAddressSymbol } from "../knowledge.js";
import { stripHexByteSeparators } from "./hex.js";
import { resolveHostPath } from "../hostPaths.js";
import { refuseExistingFiles, storeArtifact } from "./hostOutput.js";
import { petsciiToAscii } from "../petscii.js";
import { acquireOwnedPause, resumeWarning } from "./pauseGuard.js";
import { listBasicProgram } from "./translation/basicDetokenizer.js";
import { assertAddressRange, assertNotBareHex, parseNumericLiteral } from "../numericArg.js";
import { IO_RANGE_END, IO_RANGE_START, rangeOverlapsIo } from "../ioRange.js";

function toRecord(details: unknown): Record<string, unknown> | undefined {
  if (details && typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return undefined;
}

function normaliseFailure(details: unknown): Record<string, unknown> | undefined {
  if (details === undefined || details === null) {
    return undefined;
  }
  if (typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return { value: details };
}

interface HexParseResult {
  readonly bytes: Uint8Array;
  readonly canonical: string;
}

function cleanHex(input: string): string {
  return stripHexByteSeparators(input).toUpperCase();
}

function parseHexInternal(value: string, path: string): HexParseResult {
  const cleaned = cleanHex(value);
  if (cleaned.length % 2 !== 0) {
    throw new ToolValidationError("Hex string must have an even number of characters", {
      path,
      details: { value },
    });
  }

  if (cleaned.length === 0) {
    return { bytes: new Uint8Array(), canonical: "$" };
  }

  if (!/^[0-9A-F]+$/.test(cleaned)) {
    throw new ToolValidationError("Hex string contains non-hexadecimal characters", {
      path,
      details: { value },
    });
  }

  const bytes = Uint8Array.from(Buffer.from(cleaned, "hex"));
  return { bytes, canonical: `$${cleaned}` };
}

function parseUserHex(value: string, path: string): HexParseResult {
  return parseHexInternal(value, path);
}

function parseFirmwareHex(value: unknown, stage: string): HexParseResult {
  if (typeof value !== "string") {
    throw new ToolExecutionError(`Firmware returned invalid ${stage} hex data`, {
      details: { value },
    });
  }

  try {
    return parseHexInternal(value, stage);
  } catch (error) {
    if (error instanceof ToolValidationError) {
      throw new ToolExecutionError(`Firmware returned malformed ${stage} hex data`, {
        details: { value },
      });
    }
    throw error;
  }
}

function formatByte(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(2, "0")}`;
}

function resolveAddressLabel(details: Record<string, unknown>, fallback: string): string {
  if (typeof details.address === "number") {
    return `$${details.address.toString(16).toUpperCase().padStart(4, "0")}`;
  }

  if (typeof details.address === "string" && details.address.length > 0) {
    return details.address.startsWith("$")
      ? details.address
      : `$${details.address.toUpperCase()}`;
  }

  return fallback.startsWith("$") ? fallback : `$${fallback}`;
}

function resolveLength(details: Record<string, unknown>): number | undefined {
  return typeof details.length === "number" ? details.length : undefined;
}

function supportsMachinePause(ctx: { platform?: { id?: string } }): boolean {
  const platformId = ctx.platform?.id;
  return platformId !== "vice";
}

export const __memoryHelpersForTests = {
  toRecord,
  normaliseFailure,
  cleanHex,
  parseUserHex,
  parseFirmwareHex,
  formatByte,
  resolveAddressLabel,
  resolveLength,
  supportsMachinePause,
  stripOperationDiscriminator,
};

/** The address syntax accepted by parseAddressArg, for parameter descriptions. */
export const ADDRESS_FORMS = "$HHHH, 0xHHHH, decimal, a loaded program label or documented name (screen, CHROUT), optionally +n or -n";

const readScreenArgsSchema = objectSchema<Record<string, never>>({
  description: "No arguments are required for reading the current screen contents.",
  properties: {},
  additionalProperties: false,
});

/** The VICE bank to read instead of what the CPU sees; one definition, so tools/list publishes it once per tool. */
export const bankSchema = optionalSchema(stringSchema({ description: "VICE: bank to read, for example ram (below ROM and I/O) or io. Default: what the CPU sees." }));

const readMemoryArgsSchema = objectSchema({
  description: "Parameters for reading a block of memory from the C64.",
  properties: {
    address: addressSchema({ description: `Start address: ${ADDRESS_FORMS}.` }),
    length: numberSchema({
      description: "Bytes to read (default 256).",
      integer: true,
      minimum: 1,
      maximum: 4096,
      default: 256,
    }),
    format: optionalSchema(stringSchema({
      description: "hex (default) or dump (16 bytes per line, PETSCII).",
      enum: ["hex", "dump"],
      default: "hex",
    }), "hex"),
    bank: bankSchema,
  },
  required: ["address"],
  additionalProperties: false,
});

const writeMemoryArgsSchema = objectSchema({
  description: "Parameters for writing hexadecimal bytes into C64 memory.",
  properties: {
    address: addressSchema({ description: `Destination address: ${ADDRESS_FORMS}.` }),
    bytes: stringSchema({
      description: "Hex bytes to write, like $AABBCC or AA BB CC.",
      minLength: 2,
      pattern: /^[\s_0-9A-Fa-f$]+$/,
    }),
    verify: booleanSchema({
      description: "Read before and after to verify.",
      default: false,
    }),
    expected: optionalSchema(stringSchema({
      description: "Hex data expected before the write.",
      minLength: 2,
      pattern: /^[\s_0-9A-Fa-f$]+$/,
    })),
    mask: optionalSchema(stringSchema({
      description: "Verification mask (hex); only set bits are compared.",
      minLength: 2,
      pattern: /^[\s_0-9A-Fa-f$]+$/,
    })),
    abortOnMismatch: booleanSchema({
      description: "Abort the write on pre-write mismatch.",
      default: true,
    }),
  },
  required: ["address", "bytes"],
  additionalProperties: false,
});

type OperationlessArgs<T extends Record<string, unknown>> = Omit<T, typeof OPERATION_DISCRIMINATOR>;

function stripOperationDiscriminator<T extends Record<string, unknown>>(
  value: T,
): OperationlessArgs<T> {
  const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = value;
  return rest as OperationlessArgs<T>;
}

async function executeReadScreen(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    readScreenArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Reading C64 screen contents");

    const client = ctx.client as typeof ctx.client & { readScreenDetailed?: () => Promise<{ text: string; baseAddress: number; charset: "upper" | "lower"; bitmap?: true; reverse?: string }> };
    const detailed = typeof client.readScreenDetailed === "function" ? await client.readScreenDetailed() : undefined;
    const screen = detailed ? detailed.text : await ctx.client.readScreen();

    return textResult(`Current screen contents:\n${screen}`, {
      success: true,
      screen,
      length: screen.length,
      ...(detailed
        ? {
            screenBase: `$${detailed.baseAddress.toString(16).toUpperCase().padStart(4, "0")}`,
            charset: detailed.charset,
            ...(detailed.bitmap ? { mode: "bitmap at the time of the read: unless a raster split shows text, these characters are not visible and may be the colours of the bitmap" } : {}),
            ...(detailed.reverse ? { reverse: detailed.reverse } : {}),
          }
        : {}),
    }, { text: screenText(screen), covers: ["screen", "length"] });
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
}

const listBasicArgsSchema = objectSchema({
  description: "List the BASIC program currently in memory. Reads the start ($2B/$2C) and end ($2D/$2E) pointers and detokenises the program text.",
  properties: {},
  additionalProperties: false,
});

async function readRange(ctx: ToolExecutionContext, start: number, length: number, facade?: unknown): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < length; offset += 4096) {
    const count = Math.min(4096, length - offset);
    const address = `$${(start + offset).toString(16).toUpperCase().padStart(4, "0")}`;
    const result = await ctx.client.readMemory(address, String(count), facade as any);
    if (!result.success) {
      throw new ToolExecutionError("C64 backend reported failure while reading memory", { details: normaliseFailure(result.details) });
    }
    const bytes = parseFirmwareHex(result.data, "BASIC program read").bytes;
    if (bytes.length !== count) {
      throw new ToolExecutionError("Memory read returned an unexpected number of bytes", { details: { address, expected: count, received: bytes.length } });
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

/** BASIC text lives below the BASIC ROM at $A000, so a longer program range cannot be real. */
const MAX_BASIC_PROGRAM_BYTES = 0xa000;

async function executeListBasic(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    listBasicArgsSchema.parse(rawArgs ?? {});
    // The pointers and the program are read under one owned pause so the program cannot change between the two reads.
    const canPause = supportsMachinePause(ctx);
    const owned = await acquireOwnedPause(ctx.client, canPause);
    if (canPause && !owned.result.success) {
      throw new ToolExecutionError("C64 backend reported failure while pausing", { details: normaliseFailure(owned.result.details) });
    }
    let image: Uint8Array;
    let start: number;
    let end: number;
    let resumeFailure: { success: boolean; details?: unknown } | undefined;
    try {
      const pointers = await readRange(ctx, 0x002b, 4, owned.facade);
      start = pointers[0]! | (pointers[1]! << 8);
      end = pointers[2]! | (pointers[3]! << 8);
      if (end - start > MAX_BASIC_PROGRAM_BYTES) {
        // Checked before the image read so a garbage pointer does not cost many paused REST reads.
        const fmtPointer = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
        throw new ToolExecutionError("BASIC end pointer is implausible", { details: { start: fmtPointer(start), end: fmtPointer(end) } });
      }
      image = end <= start ? new Uint8Array() : await readRange(ctx, start, end - start, owned.facade);
    } finally {
      if (canPause) {
        const released = await owned.release();
        if (!released.success) {
          resumeFailure = released;
          ctx.logger.warn("C64 resume reported failure after BASIC listing", { details: released.details });
        }
      }
    }
    const warnings = resumeFailure ? [resumeWarning(resumeFailure.details)] : undefined;
    const fmt = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
    if (end <= start) {
      return jsonResult({ start: fmt(start), end: fmt(end), lines: [], listing: "", ...(warnings ? { warnings } : {}) }, { success: true, lineCount: 0 });
    }
    const { lines, corrupt } = listBasicProgram(image, start);
    const listing = lines.map((line) => `${line.number} ${line.text}`).join("\n");
    const allWarnings = [...(warnings ?? []), ...(corrupt ? [corrupt.message] : [])];
    return jsonResult(
      { start: fmt(start), end: fmt(end), lines, listing, ...(corrupt ? { corrupt: true } : {}), ...(allWarnings.length ? { warnings: allWarnings } : {}) },
      { success: true, lineCount: lines.length },
      { covers: ["lines"] },
    );
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}

/** 16 bytes per line: `$ADDR: HH HH ... |text|`. Bytes with no printable PETSCII glyph show as `.`. */
export function formatHexDump(start: number, bytes: Uint8Array): string[] {
  const lines: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const row = bytes.subarray(offset, offset + 16);
    const hex = Array.from(row, (b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ").padEnd(16 * 3 - 1, " ");
    const text = Array.from(row, (b) => {
      if (b === 0x20 || b === 0xa0) return " ";
      const ch = petsciiToAscii(Uint8Array.of(b));
      return ch.length === 1 && ch > " " && ch <= "~" ? ch : ".";
    }).join("");
    const address = ((start + offset) & 0xffff).toString(16).toUpperCase().padStart(4, "0");
    lines.push(`$${address}: ${hex}  |${text}|`);
  }
  return lines;
}

export async function readNamedBank(ctx: ToolExecutionContext, start: number, length: number, bank: string): Promise<{ bytes: Uint8Array; bank: string; bankId: number }> {
  if ((await ctx.client.getBackendType()) !== "vice") {
    throw new ToolValidationError("bank is only supported on the VICE backend; Ultimate hardware has no selectable memory banks.", { path: "$.bank" });
  }
  try {
    return await ctx.client.readMemoryBank(start, length, bank);
  } catch (error) {
    if (error instanceof Error && /^Unknown VICE memory bank/.test(error.message)) {
      throw new ToolValidationError(error.message, { path: "$.bank" });
    }
    throw error;
  }
}

/** The ROM the CPU reads inside a range on VICE with the current $01, as a note that names the bank of the RAM below it. */
export async function visibleRomNote(ctx: ToolExecutionContext, ranges: ReadonlyArray<readonly [start: number, length: number]>): Promise<string | undefined> {
  const covers = (from: number, to: number) => ranges.some(([start, length]) => start <= to && start + length - 1 >= from);
  const basic = covers(0xa000, 0xbfff);
  const kernal = covers(0xe000, 0xffff);
  if (ctx.platform?.id !== "vice" || (!basic && !kernal)) return undefined;
  // The value the CPU reads at $01 includes the pull-ups of input lines, so it is the configuration in force.
  const port = (await ctx.client.readMemoryRaw(0x0001, 1))[0] ?? 0;
  const roms = [...(basic && (port & 3) === 3 ? ["BASIC ROM ($A000-$BFFF)"] : []), ...(kernal && (port & 2) !== 0 ? ["KERNAL ROM ($E000-$FFFF)"] : [])];
  return roms.length === 0 ? undefined : `The CPU sees ${roms.join(" and ")} here, so these bytes are ROM; pass bank: "ram" for the RAM below it.`;
}

/**
 * Reads ranges for the operations that take `bank`: the named VICE bank, or what the CPU reads, with a note when that
 * is ROM. A range operation is mostly after data that the program wrote, which lies in the RAM below the ROM.
 */
async function readForRangeOperation(
  ctx: ToolExecutionContext,
  ranges: ReadonlyArray<readonly [start: number, length: number]>,
  bank: string | undefined,
): Promise<{ regions: Uint8Array[]; view: { bank?: string; note?: string } }> {
  const regions: Uint8Array[] = [];
  if (bank !== undefined) {
    let name = bank;
    for (const [start, length] of ranges) {
      const read = await readNamedBank(ctx, start, length, bank);
      regions.push(read.bytes);
      name = read.bank;
    }
    return { regions, view: { bank: name } };
  }
  for (const [start, length] of ranges) regions.push(await ctx.client.readMemoryRaw(start, length));
  const note = await visibleRomNote(ctx, ranges);
  return { regions, view: note ? { note } : {} };
}

const noteText = (view: { note?: string }): string => (view.note ? ` ${view.note}` : "");

async function executeReadMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = readMemoryArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Reading C64 memory", { address: parsed.address, length: parsed.length });

    // Validate before any device call so a bad address is a validation error.
    const readStart = parseAddressArg(parsed.address, "$.address");
    // The default length stops at $FFFF; an explicit length must fit.
    const lengthGiven = typeof rawArgs === "object" && rawArgs !== null && (rawArgs as Record<string, unknown>).length !== undefined;
    const readLength = lengthGiven ? parsed.length ?? 256 : Math.min(parsed.length ?? 256, 0x10000 - readStart);
    assertAddressRange(readStart, readLength, "$.length");

    let result: { success: boolean; data?: string; details?: unknown };
    if (parsed.bank !== undefined) {
      const banked = await readNamedBank(ctx, readStart, readLength, parsed.bank);
      result = {
        success: true,
        data: `$${Buffer.from(banked.bytes).toString("hex").toUpperCase()}`,
        details: { address: fmtAddr(readStart), length: banked.bytes.length, bank: banked.bank, bankId: banked.bankId },
      };
    } else {
      result = await ctx.client.readMemory(fmtAddr(readStart), String(readLength));
    }
    if (!result.success) {
      throw new ToolExecutionError("C64 backend reported failure while reading memory", {
        details: normaliseFailure(result.details),
      });
    }

    const detailRecord = toRecord(result.details) ?? {};
    const resolvedAddress = resolveAddressLabel(detailRecord, fmtAddr(readStart));
    const resolvedLength = resolveLength(detailRecord) ?? readLength;
    const dumpLines = parsed.format === "dump" && typeof result.data === "string"
      ? formatHexDump(readStart, parseFirmwareHex(result.data, "memory read").bytes)
      : undefined;
    const data = {
      success: true,
      address: resolvedAddress,
      length: resolvedLength,
      hexData: result.data ?? null,
      ...(dumpLines ? { dump: dumpLines } : {}),
      details: detailRecord,
    };
    const wire = { covers: ["length", "hexData", "dump"] };

    // Many clients show only the text content, so it carries the bytes too.
    const hexSummary = dumpLines
      ? `\n${dumpLines.join("\n")}`
      : typeof result.data === "string" && result.data.length > 0 ? `\n${result.data}` : "";
    const base = textResult(`Read ${resolvedLength} bytes starting at ${resolvedAddress}.${hexSummary}`, data);
    return {
      ...base,
      wire,
      structuredContent: {
        type: "json",
        data,
      },
    };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
}

/** Whether a range lies where ROM can cover RAM but no I/O can: $8000-$BFFF (cartridge, BASIC) or $E000-$FFFF (KERNAL). */
function canHoldRomOnly(start: number, length: number): boolean {
  const end = start + length - 1;
  return (start >= 0x8000 && end <= 0xbfff) || (start >= 0xe000 && end <= 0xffff);
}

/** The caller has the bytes that it wrote; more than these are not repeated in the text. */
const SHOWN_WRITE_BYTES = 16;

async function executeWriteMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = writeMemoryArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Writing C64 memory", { address: parsed.address, bytesLength: parsed.bytes.length });

    const writeInfo = parseUserHex(parsed.bytes, "$.bytes");
    const expectedInfo = parsed.expected ? parseUserHex(parsed.expected, "$.expected") : undefined;
    const maskInfo = parsed.mask ? parseUserHex(parsed.mask, "$.mask") : undefined;
    const shouldVerify = parsed.verify || Boolean(expectedInfo) || Boolean(maskInfo);
    const writeStart = parseAddressArg(parsed.address, "$.address");
    const writeAddress = fmtAddr(writeStart);
    assertAddressRange(writeStart, writeInfo.bytes.length, "$.bytes");

    if (!shouldVerify) {
      const result = await ctx.client.writeMemory(writeAddress, writeInfo.canonical);
      if (!result.success) {
        throw new ToolExecutionError("C64 backend reported failure while writing memory", {
          details: normaliseFailure(result.details),
        });
      }

      const detailRecord = toRecord(result.details) ?? {};
      const resolvedAddress = resolveAddressLabel(detailRecord, writeAddress);
      const resolvedLength = resolveLength(detailRecord) ?? writeInfo.bytes.length;

      return textResult(`Wrote ${resolvedLength} byte${resolvedLength === 1 ? "" : "s"} starting at ${resolvedAddress}.`, {
        success: true,
        address: resolvedAddress,
        length: resolvedLength,
        bytes: writeInfo.canonical,
        details: detailRecord,
      }, { covers: ["length", ...(resolvedLength > SHOWN_WRITE_BYTES ? ["bytes"] : [])] });
    }

    const pinnedFacade = ctx.client.pinFacade ? await ctx.client.pinFacade() : undefined; // Pin for this whole pause/read/write/resume sequence so a concurrent select_backend can't retarget it (HARD01-016).
    const canPause = supportsMachinePause(ctx);
    let paused = false;
    try {
      if (canPause) {
        const pauseResult = ctx.client.acquirePause ? await ctx.client.acquirePause(pinnedFacade) : await ctx.client.pause(pinnedFacade);
        if (!pauseResult.success) {
          throw new ToolExecutionError("C64 backend reported failure while pausing", {
            details: normaliseFailure(pauseResult.details),
          });
        }
        paused = true;
      }

      const expectedBytes = expectedInfo?.bytes ?? new Uint8Array();
      const maskBytes = maskInfo?.bytes;
      const readLength = Math.max(1, Math.max(writeInfo.bytes.length, expectedBytes.length));

      // A write under ROM reaches the RAM, so on VICE both reads look there. Elsewhere, and on an Ultimate, they use the CPU's view.
      const view = ctx.platform?.id === "vice" && canHoldRomOnly(writeStart, readLength) ? "ram" as const : undefined;
      const preRead = await ctx.client.readMemory(writeAddress, String(readLength), pinnedFacade, view);
      if (!preRead.success) {
        throw new ToolExecutionError("C64 backend reported failure while reading memory", {
          details: normaliseFailure(preRead.details),
        });
      }

      const preInfo = parseFirmwareHex(preRead.data ?? "$", "pre-read");

      const preMismatches: Array<{ offset: number; expected: string; actual: string; mask?: string }> = [];
      if (expectedBytes.length > 0) {
        for (let i = 0; i < expectedBytes.length; i += 1) {
          const actual = preInfo.bytes[i] ?? 0x00;
          const expected = expectedBytes[i] ?? 0x00;
          const mask = maskBytes ? maskBytes[i] ?? 0xFF : 0xFF;

          if ((actual & mask) !== (expected & mask)) {
            preMismatches.push({
              offset: i,
              expected: formatByte(expected),
              actual: formatByte(actual),
              ...(maskBytes ? { mask: formatByte(mask) } : {}),
            });
          }
        }

        if (preMismatches.length > 0 && parsed.abortOnMismatch !== false) {
          throw new ToolExecutionError("Verification failed before write", {
            details: { mismatches: preMismatches, address: writeAddress },
          });
        }
      }

      const writeResult = await ctx.client.writeMemory(writeAddress, writeInfo.canonical, pinnedFacade);
      if (!writeResult.success) {
        throw new ToolExecutionError("C64 backend reported failure while writing memory", {
          details: normaliseFailure(writeResult.details),
        });
      }

      const postRead = await ctx.client.readMemory(writeAddress, String(Math.max(1, writeInfo.bytes.length)), pinnedFacade, view);
      if (!postRead.success) {
        throw new ToolExecutionError("C64 backend reported failure while reading back memory", {
          details: normaliseFailure(postRead.details),
        });
      }

      const postInfo = parseFirmwareHex(postRead.data ?? "$", "post-read");

      const diffs: Array<{ offset: number; before: string; after: string; expected: string }> = [];
      for (let i = 0; i < writeInfo.bytes.length; i += 1) {
        const before = preInfo.bytes[i] ?? 0x00;
        const after = postInfo.bytes[i] ?? 0x00;
        const expected = writeInfo.bytes[i] ?? 0x00;
        const postMask = maskBytes ? maskBytes[i] ?? 0xFF : 0xFF;

        if ((after & postMask) !== (expected & postMask)) {
          diffs.push({
            offset: i,
            before: formatByte(before),
            after: formatByte(after),
            expected: formatByte(expected),
          });
        }
      }

      if (diffs.length > 0) {
        throw new ToolExecutionError("Post-write verification failed", {
          details: { address: writeAddress, diffs },
        });
      }

      const detailRecord = toRecord(writeResult.details) ?? {};
      const resolvedAddress = resolveAddressLabel(detailRecord, writeAddress);
      const resolvedLength = resolveLength(detailRecord) ?? writeInfo.bytes.length;

      const verificationMetadata: Record<string, unknown> = {
        written: writeInfo.canonical,
        preRead: preInfo.canonical,
        postRead: postInfo.canonical,
        readLength,
      };

      if (expectedInfo) {
        verificationMetadata.expected = expectedInfo.canonical;
      }

      if (maskInfo) {
        verificationMetadata.mask = maskInfo.canonical;
      }

      if (preMismatches.length > 0) {
        verificationMetadata.preReadMismatches = preMismatches;
      }

      if (paused) { // A failed resume here leaves the machine paused: a recoverable operation failure, not a log.
        const resumeResult = ctx.client.releasePause ? await ctx.client.releasePause(pinnedFacade) : await ctx.client.resume(pinnedFacade);
        paused = false; // released once, whatever the outcome: the finally block must not release again
        if (!resumeResult.success) {
          throw new ToolExecutionError("Write completed but the machine could not be resumed", {
            details: {
              machinePaused: true,
              resume: normaliseFailure(resumeResult.details),
              recovery: "Call c64_system with op 'resume' before further machine operations.",
              verification: verificationMetadata,
            },
          });
        }
        paused = false;
      }
      return textResult(`Wrote ${resolvedLength} byte${resolvedLength === 1 ? "" : "s"} starting at ${resolvedAddress} (verified).`, {
        success: true,
        address: resolvedAddress,
        length: resolvedLength,
        bytes: writeInfo.canonical,
        details: detailRecord,
        verified: true,
        verification: verificationMetadata,
        paused,
      }, { covers: ["length", "verified", ...(resolvedLength > SHOWN_WRITE_BYTES ? ["bytes"] : [])] });
    } finally {
      if (paused) {
        try {
          const resumeResult = ctx.client.releasePause ? await ctx.client.releasePause(pinnedFacade) : await ctx.client.resume(pinnedFacade);
          if (!resumeResult.success) {
            ctx.logger.warn("C64 resume reported failure after write", {
              details: normaliseFailure(resumeResult.details),
            });
          }
        } catch (resumeError) {
          ctx.logger.warn("Failed to resume C64 after write", {
            error: resumeError instanceof Error ? {
              name: resumeError.name,
              message: resumeError.message,
            } : { value: resumeError },
          });
        }
      }
    }
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
}

const disassembleArgsSchema = objectSchema({
  description: "Parameters for disassembling a block of C64 memory into 6502/6510 instructions (all backends; loaded labels annotate the listing).",
  properties: {
    address: addressSchema({ description: `Start address: ${ADDRESS_FORMS}.` }),
    length: numberSchema({
      description: "Number of bytes to read and disassemble (default 64, cut at $FFFF when not given).",
      integer: true,
      minimum: 1,
      maximum: 4096,
      default: 64,
    }),
    instructionCount: optionalSchema(numberSchema({
      description: "Stop after this many instructions; replaces length.",
      integer: true,
      minimum: 1,
      maximum: 512,
    })),
    bank: bankSchema,
  },
  required: ["address"],
  additionalProperties: false,
});

/** One line per instruction without padding, as the model gets it: `C000 A900 LDA #$00`. */
function compactDisassembly(lines: ReturnType<typeof disassemble>): string {
  const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, "0");
  return lines.flatMap((line) => [
    ...(line.label ? [`${line.label}:`] : []),
    `${hex(line.address, 4)} ${line.bytes.map((byte) => hex(byte, 2)).join("")} ${line.mnemonic}${line.undocumented ? "*" : ""}${line.operand ? ` ${line.operand}` : ""}${line.operandLabel ? ` ;${line.operandLabel}` : ""}`,
  ]).join("\n");
}

async function executeDisassemble(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = disassembleArgsSchema.parse(rawArgs ?? {});
    const address = parseAddressArg(parsed.address, "$.address");
    // An instruction is at most 3 bytes, so 3 x instructionCount bytes always
    // cover the requested instructions; clamp at the end of the address space.
    const lengthGiven = typeof rawArgs === "object" && rawArgs !== null && (rawArgs as Record<string, unknown>).length !== undefined;
    const length = parsed.instructionCount !== undefined
      ? Math.min(3 * parsed.instructionCount, 0x10000 - address)
      : lengthGiven ? parsed.length ?? 64 : Math.min(parsed.length ?? 64, 0x10000 - address);
    ctx.logger.info("Disassembling memory", { address: parsed.address, length });

    validateRangeWithinAddressSpace(address, length, "$.address");

    const read = async (from: number, count: number) => (parsed.bank === undefined
      ? ctx.client.readMemoryRaw(from, count)
      : (await readNamedBank(ctx, from, count, parsed.bank)).bytes);
    let bytes = await read(address, length);
    const symbols = getViceSymbols();
    let lines = disassemble(bytes, address, parsed.instructionCount, symbols);
    // A length that ends inside an instruction: only its missing bytes are read as well, because a read can change an I/O register.
    const cut = lines[lines.length - 1];
    const missing = cut?.mnemonic === ".byte" ? opcodeMetadata(cut.bytes[0]!).size - cut.bytes.length : 0;
    if (missing > 0 && address + bytes.length + missing <= 0x10000) {
      bytes = Uint8Array.from([...bytes, ...await read(address + bytes.length, missing)]);
      lines = disassemble(bytes, address, parsed.instructionCount, symbols);
    }
    const text = formatDisassembly(lines);

    const addrHex = `$${address.toString(16).toUpperCase().padStart(4, "0")}`;
    const legend = lines.some((line) => line.undocumented) ? "\n\n* = undocumented opcode" : "";
    return textResult(`Disassembly of ${lines.length} instructions starting at ${addrHex}:\n\n${text}${legend}`, {
      success: true,
      address: addrHex,
      bytesRead: bytes.length,
      instructionCount: lines.length,
      lines: lines.map((line) => ({
        address: `$${line.address.toString(16).toUpperCase().padStart(4, "0")}`,
        bytes: line.bytes.map((value) => value.toString(16).toUpperCase().padStart(2, "0")),
        ...(line.label ? { label: line.label } : {}),
        ...(line.operandLabel ? { operandLabel: line.operandLabel } : {}),
        mnemonic: line.mnemonic,
        operand: line.operand,
        undocumented: line.undocumented,
      })),
    }, {
      text: `${lines.length} instructions (address, bytes, instruction):\n${compactDisassembly(lines)}${legend.trimStart() ? `\n${legend.trim()}` : ""}`,
      covers: ["address", "instructionCount", "bytesRead", "lines"],
    });
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
}

// ---------------------------------------------------------------------------
// Shared address-parsing helper
// ---------------------------------------------------------------------------
/**
 * Resolves an address argument: a numeric literal ($C000, 0xC000, 49152), a loaded program label,
 * a documented system name (screen, CHROUT, ...), or a name followed by +n or -n, where n is a
 * numeric literal (loop+3, sprite_data+$40). Shared by c64_memory and c64_debug.
 */
export function parseAddressArg(raw: string, fieldPath: string): number {
  const trimmed = raw.trim();
  let addr = parseNumericLiteral(trimmed, fieldPath);
  if (addr === undefined) {
    const expression = /^(.+?)\s*([+-])\s*([^+-]+)$/.exec(trimmed);
    let name = trimmed;
    let offset = 0;
    if (expression && !/^[+-]/.test(trimmed)) {
      const literal = parseNumericLiteral(expression[3]!.trim(), fieldPath);
      if (literal === undefined) {
        throw new ToolValidationError(`Invalid offset in ${trimmed}: write a number such as 3, $10 or 0x10 after the ${expression[2]}`, { path: fieldPath });
      }
      name = expression[1]!.trim();
      if (expression[2] === "-" && parseNumericLiteral(name, fieldPath) !== undefined) {
        throw new ToolValidationError(`${trimmed} looks like a range. Pass its start here, and its size as length or its end as endAddress.`, { path: fieldPath });
      }
      offset = expression[2] === "-" ? -literal : literal;
    }
    // Bare hex stays an error, so a label cannot shadow a numeric form. Then
    // loaded program symbols, then the documented system symbols.
    assertNotBareHex(name, fieldPath);
    const resolved = getSymbolAddress(name) ?? resolveAddressSymbol(name);
    if (resolved === undefined) {
      throw new ToolValidationError(unknownSymbolMessage(name), { path: fieldPath });
    }
    addr = resolved + offset;
    if (addr < 0 || addr > 0xffff) {
      throw new ToolValidationError(`${trimmed} is ${addr < 0 ? "below $0000" : "above $FFFF"}`, { path: fieldPath });
    }
  }
  assertAddressRange(addr, undefined, fieldPath);
  return addr;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** Names the closest loaded labels, so a typo can be corrected without listing every label. */
function unknownSymbolMessage(name: string): string {
  const loaded = [...getViceSymbolNames().keys()];
  if (loaded.length === 0) {
    return `Unknown address or symbol: ${name}; no such symbol is loaded. No program labels are loaded (upload_run_asm, or run_prg/load_prg with symbolsFile, load them). Documented names such as screen or CHROUT also work.`;
  }
  const wanted = name.toLowerCase();
  const closest = loaded
    .map((label) => ({ label, distance: label.toLowerCase().includes(wanted) || wanted.includes(label.toLowerCase()) ? 0 : editDistance(wanted, label.toLowerCase()) }))
    .sort((a, b) => a.distance - b.distance || a.label.localeCompare(b.label))
    .slice(0, 5)
    .map((entry) => entry.label);
  return `Unknown address or symbol: ${name}; no such symbol is loaded. ${loaded.length} label(s) are loaded, the closest are: ${closest.join(", ")}.`;
}

function fmtAddr(addr: number): string {
  return `$${addr.toString(16).toUpperCase().padStart(4, "0")}`;
}

function validateRangeWithinAddressSpace(start: number, length: number, fieldPath: string): void {
  const end = start + length - 1;
  if (end > 0xffff) {
    throw new ToolValidationError(
      `${fieldPath} range exceeds address space; ${fmtAddr(start)} + ${length} bytes would pass $FFFF.`,
      { path: fieldPath },
    );
  }
}


// On Ultimate hardware a read of $D000-$DFFF reaches the I/O chips, and reading the CIA interrupt
// control registers ($DC0D, $DD0D) clears pending interrupts of the running program. Range
// operations therefore leave that area out unless includeIo is set. VICE reads without side effects.
const includeIoSchema = optionalSchema(booleanSchema({
  description: "Ultimate: also read $D000-$DFFF; reading I/O can clear CIA interrupts. No effect on VICE.",
  default: false,
}));

function ioReadsGuarded(ctx: ToolExecutionContext, includeIo: boolean | undefined): boolean {
  return ctx.platform?.id !== "vice" && includeIo !== true;
}

function refuseIoRange(ctx: ToolExecutionContext, includeIo: boolean | undefined, start: number, length: number, fieldPath: string): void {
  if (ioReadsGuarded(ctx, includeIo) && rangeOverlapsIo(start, length)) {
    throw new ToolValidationError(
      `${fmtAddr(start)}-${fmtAddr(start + length - 1)} overlaps the I/O area $D000-$DFFF; on Ultimate hardware reading it can clear pending CIA interrupts. Pass includeIo: true to read it anyway, or choose a range outside it.`,
      { path: fieldPath },
    );
  }
}

// ---------------------------------------------------------------------------
// copy_memory
// ---------------------------------------------------------------------------
const copyMemoryArgsSchema = objectSchema({
  description: "Copy a region of RAM from one address to another.",
  properties: {
    source: addressSchema({ description: "Source start address, in the same forms as address." }),
    dest: addressSchema({ description: "Destination start address, in the same forms as source." }),
    length: numberSchema({ description: "Number of bytes to copy (1–16384).", integer: true, minimum: 1, maximum: 16384 }),
    includeIo: includeIoSchema,
    bank: bankSchema,
  },
  required: ["source", "dest", "length"],
  additionalProperties: false,
});

async function executeCopyMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = copyMemoryArgsSchema.parse(rawArgs ?? {});
    const src = parseAddressArg(parsed.source, "$.source");
    const dst = parseAddressArg(parsed.dest, "$.dest");
    const len = parsed.length;
    validateRangeWithinAddressSpace(src, len, "$.source");
    validateRangeWithinAddressSpace(dst, len, "$.dest");
    refuseIoRange(ctx, parsed.includeIo, src, len, "$.source");
    ctx.logger.info("Copying memory", { src: fmtAddr(src), dst: fmtAddr(dst), len });
    const { regions: [region], view } = await readForRangeOperation(ctx, [[src, len]], parsed.bank);
    const bytes = region!;
    await ctx.client.writeMemoryRaw(dst, bytes);
    return textResult(`Copied ${bytes.length} bytes from ${fmtAddr(src)} to ${fmtAddr(dst)}.${noteText(view)}`, {
      success: true, source: fmtAddr(src), dest: fmtAddr(dst), bytesCopied: bytes.length, ...view,
    }, { covers: ["bytesCopied"] });
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}

// ---------------------------------------------------------------------------
// fill_memory
// ---------------------------------------------------------------------------
const fillMemoryArgsSchema = objectSchema({
  description: "Fill a memory region with a repeating byte pattern.",
  properties: {
    address: addressSchema({ description: `Start address: ${ADDRESS_FORMS}.` }),
    length: numberSchema({ description: "Number of bytes to fill (1–16384).", integer: true, minimum: 1, maximum: 16384 }),
    pattern: stringSchema({
      description: "Hex bytes to repeat, e.g. 'FF' or 'AA 55'. Space-separated or run together.",
      minLength: 2,
      pattern: /^[\s_0-9A-Fa-f$]+$/,
    }),
  },
  required: ["address", "length", "pattern"],
  additionalProperties: false,
});

async function executeFillMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = fillMemoryArgsSchema.parse(rawArgs ?? {});
    const addr = parseAddressArg(parsed.address, "$.address");
    validateRangeWithinAddressSpace(addr, parsed.length, "$.address");
    const { bytes: patternBytes } = parseUserHex(parsed.pattern, "$.pattern");
    if (patternBytes.length === 0) throw new ToolValidationError("Pattern must not be empty", { path: "$.pattern" });
    const buf = new Uint8Array(parsed.length);
    for (let i = 0; i < parsed.length; i++) buf[i] = patternBytes[i % patternBytes.length]!;
    await ctx.client.writeMemoryRaw(addr, buf);
    ctx.logger.info("Filled memory", { address: fmtAddr(addr), length: parsed.length, pattern: parsed.pattern });
    return textResult(`Filled ${parsed.length} bytes at ${fmtAddr(addr)} with pattern ${parsed.pattern.trim()}.`, {
      success: true, address: fmtAddr(addr), length: parsed.length, pattern: parsed.pattern.trim(),
    }, { covers: ["length", "pattern"] });
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}

// ---------------------------------------------------------------------------
// search_memory
// ---------------------------------------------------------------------------
const searchMemoryArgsSchema = objectSchema({
  description: "Search for a byte pattern within a memory range.",
  properties: {
    startAddress: addressSchema({ description: "Start of the search range, in the same forms as address." }),
    endAddress: addressSchema({ description: "End of the search range (inclusive), in the same forms as startAddress." }),
    pattern: stringSchema({
      description: "Hex bytes to find, e.g. 'A9 00' for LDA #$00.",
      minLength: 2,
      pattern: /^[\s_0-9A-Fa-f$]+$/,
    }),
    maxResults: optionalSchema(numberSchema({ description: "Max matches (default 10).", integer: true, minimum: 1, maximum: 100, default: 10 })),
    includeIo: includeIoSchema,
    bank: bankSchema,
  },
  required: ["startAddress", "endAddress", "pattern"],
  additionalProperties: false,
});

async function executeSearchMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = searchMemoryArgsSchema.parse(rawArgs ?? {});
    const start = parseAddressArg(parsed.startAddress, "$.startAddress");
    const end = parseAddressArg(parsed.endAddress, "$.endAddress");
    if (end < start) throw new ToolValidationError("endAddress must be ≥ startAddress", { path: "$.endAddress" });
    const { bytes: needle } = parseUserHex(parsed.pattern, "$.pattern");
    if (needle.length === 0) throw new ToolValidationError("Pattern must not be empty", { path: "$.pattern" });
    const maxResults = parsed.maxResults ?? 10;
    const len = end - start + 1;
    ctx.logger.info("Searching memory", { start: fmtAddr(start), end: fmtAddr(end), pattern: parsed.pattern });
    // On Ultimate hardware $D000-$DFFF is skipped unless includeIo is set; no match spans the gap.
    const skipIo = ioReadsGuarded(ctx, parsed.includeIo) && rangeOverlapsIo(start, len);
    const segments: Array<[number, number]> = skipIo
      ? ([[start, Math.min(end, IO_RANGE_START - 1)], [Math.max(start, IO_RANGE_END + 1), end]] as Array<[number, number]>).filter(([a, b]) => a <= b)
      : [[start, end]];
    const matches: string[] = [];
    // The whole range is already read, so counting past maxResults costs no device call.
    let totalMatches = 0;
    const { regions, view } = await readForRangeOperation(ctx, segments.map(([a, b]) => [a, b - a + 1] as const), parsed.bank);
    for (const [index, [segmentStart]] of segments.entries()) {
      const haystack = regions[index]!;
      outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) {
          if (haystack[i + j] !== needle[j]) continue outer;
        }
        totalMatches += 1;
        if (matches.length < maxResults) matches.push(fmtAddr(segmentStart + i));
      }
    }
    const truncated = totalMatches > matches.length;
    return jsonResult(
      { found: matches.length, totalMatches, truncated, matches, pattern: parsed.pattern.trim(), range: { start: fmtAddr(start), end: fmtAddr(end) }, ...view, ...(skipIo ? { skippedIo: "$D000-$DFFF", note: "The I/O area was not searched (Ultimate hardware); pass includeIo: true to include it." } : {}) },
      { success: true, found: matches.length, totalMatches, truncated },
    );
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}

// ---------------------------------------------------------------------------
// compare_memory
// ---------------------------------------------------------------------------
const compareMemoryArgsSchema = objectSchema({
  description: "Compare two memory regions and report differing bytes.",
  properties: {
    address1: addressSchema({ description: "First region start address, in the same forms as address." }),
    address2: addressSchema({ description: "Second region start address, in the same forms as address1." }),
    length: numberSchema({ description: "Number of bytes to compare (1–16384).", integer: true, minimum: 1, maximum: 16384 }),
    maxDiffs: optionalSchema(numberSchema({ description: "Max differences (default 10).", integer: true, minimum: 1, maximum: 200, default: 10 })),
    includeIo: includeIoSchema,
    bank: bankSchema,
  },
  required: ["address1", "address2", "length"],
  additionalProperties: false,
});

async function executeCompareMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = compareMemoryArgsSchema.parse(rawArgs ?? {});
    const a1 = parseAddressArg(parsed.address1, "$.address1");
    const a2 = parseAddressArg(parsed.address2, "$.address2");
    const len = parsed.length;
    const maxDiffs = parsed.maxDiffs ?? 10;
    validateRangeWithinAddressSpace(a1, len, "$.address1");
    validateRangeWithinAddressSpace(a2, len, "$.address2");
    refuseIoRange(ctx, parsed.includeIo, a1, len, "$.address1");
    refuseIoRange(ctx, parsed.includeIo, a2, len, "$.address2");
    ctx.logger.info("Comparing memory regions", { a1: fmtAddr(a1), a2: fmtAddr(a2), len });
    const { regions, view } = await readForRangeOperation(ctx, [[a1, len], [a2, len]], parsed.bank);
    const [r1, r2] = [regions[0]!, regions[1]!];
    type Diff = { offset: number; address1: string; address2: string; value1: string; value2: string };
    const diffs: Diff[] = [];
    let totalDiffs = 0;
    for (let i = 0; i < len; i++) {
      if (r1[i] !== r2[i]) {
        totalDiffs += 1;
        if (diffs.length >= maxDiffs) continue;
        diffs.push({
          offset: i,
          address1: fmtAddr(a1 + i),
          address2: fmtAddr(a2 + i),
          value1: formatByte(r1[i] ?? 0),
          value2: formatByte(r2[i] ?? 0),
        });
      }
    }
    const identical = totalDiffs === 0;
    const truncated = totalDiffs > diffs.length;
    return jsonResult(
      { identical, diffCount: totalDiffs, returnedDiffs: diffs.length, truncated, diffs, region1: fmtAddr(a1), region2: fmtAddr(a2), length: len, ...view },
      { success: true, identical, diffCount: totalDiffs, truncated },
    );
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}

// ---------------------------------------------------------------------------
// save_memory
// ---------------------------------------------------------------------------
const saveMemoryArgsSchema = objectSchema({
  description: "Dump a memory region to a local file, optionally with a PRG load-address header.",
  properties: {
    startAddress: addressSchema({ description: "Start address of the region to save, in the same forms as address." }),
    endAddress: addressSchema({ description: "End address (inclusive), in the same forms as startAddress." }),
    filePath: stringSchema({ description: "Output file path.", minLength: 1 }),
    overwrite: optionalSchema(booleanSchema({ description: "Replace an existing file.", default: false })),
    asPrg: optionalSchema(booleanSchema({ description: "Prepend a 2-byte load address (PRG). Default true.", default: true })),
    includeIo: includeIoSchema,
    bank: bankSchema,
  },
  required: ["startAddress", "endAddress", "filePath"],
  additionalProperties: false,
});

async function executeSaveMemory(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = saveMemoryArgsSchema.parse(rawArgs ?? {});
    const start = parseAddressArg(parsed.startAddress, "$.startAddress");
    const end = parseAddressArg(parsed.endAddress, "$.endAddress");
    if (end < start) throw new ToolValidationError("endAddress must be ≥ startAddress", { path: "$.endAddress" });
    const asPrg = parsed.asPrg !== false;
    const len = end - start + 1;
    refuseIoRange(ctx, parsed.includeIo, start, len, "$.startAddress");
    const resolvedPath = resolveHostPath(parsed.filePath, { purpose: "write" });
    refuseExistingFiles([resolvedPath], parsed.overwrite === true, "$.filePath");
    ctx.logger.info("Saving memory to file", { start: fmtAddr(start), end: fmtAddr(end), filePath: resolvedPath, asPrg });
    const { regions: [region], view } = await readForRangeOperation(ctx, [[start, len]], parsed.bank);
    const bytes = region!;
    const header = asPrg ? Buffer.from([start & 0xff, (start >> 8) & 0xff]) : Buffer.alloc(0);
    await storeArtifact(resolvedPath, Buffer.concat([header, Buffer.from(bytes)]), parsed.overwrite === true, "$.filePath");
    const fileSize = bytes.length + header.length;
    return textResult(
      `Saved ${bytes.length} bytes (${fmtAddr(start)}–${fmtAddr(end)}) to ${resolvedPath}${asPrg ? " (PRG, with load address header)" : ""}.${noteText(view)}`,
      { success: true, filePath: resolvedPath, bytesRead: bytes.length, fileSize, asPrg, startAddress: fmtAddr(start), endAddress: fmtAddr(end), ...view },
      { covers: ["bytesRead"] },
    );
  } catch (error) {
    if (error instanceof ToolError) return toolErrorResult(error);
    return unknownErrorResult(error);
  }
}

export interface MemoryOperationMap extends OperationMap {
  readonly read: { readonly address: string; readonly length?: number; readonly bank?: string };
  readonly write: {
    readonly address: string; readonly bytes: string; readonly verify?: boolean;
    readonly expected?: string; readonly mask?: string; readonly abortOnMismatch?: boolean;
  };
  readonly read_screen: Record<string, never>;
  readonly list_basic: Record<string, never>;
  readonly disassemble: { readonly address: string; readonly length?: number; readonly instructionCount?: number; readonly bank?: string };
  readonly copy_memory: { readonly source: string; readonly dest: string; readonly length: number; readonly includeIo?: boolean; readonly bank?: string };
  readonly fill_memory: { readonly address: string; readonly length: number; readonly pattern: string };
  readonly search_memory: { readonly startAddress: string; readonly endAddress: string; readonly pattern: string; readonly maxResults?: number; readonly includeIo?: boolean; readonly bank?: string };
  readonly compare_memory: { readonly address1: string; readonly address2: string; readonly length: number; readonly maxDiffs?: number; readonly includeIo?: boolean; readonly bank?: string };
  readonly save_memory: { readonly startAddress: string; readonly endAddress: string; readonly filePath: string; readonly overwrite?: boolean; readonly asPrg?: boolean; readonly includeIo?: boolean; readonly bank?: string };
}

export const memoryOperationHandlers: OperationHandlerMap<MemoryOperationMap> = {
  read: async (args, ctx) => executeReadMemory(stripOperationDiscriminator(args), ctx),
  write: async (args, ctx) => executeWriteMemory(stripOperationDiscriminator(args), ctx),
  read_screen: async (args, ctx) => executeReadScreen(stripOperationDiscriminator(args), ctx),
  list_basic: async (args, ctx) => executeListBasic(stripOperationDiscriminator(args), ctx),
  disassemble: async (args, ctx) => executeDisassemble(stripOperationDiscriminator(args), ctx),
  copy_memory: async (args, ctx) => executeCopyMemory(stripOperationDiscriminator(args), ctx),
  fill_memory: async (args, ctx) => executeFillMemory(stripOperationDiscriminator(args), ctx),
  search_memory: async (args, ctx) => executeSearchMemory(stripOperationDiscriminator(args), ctx),
  compare_memory: async (args, ctx) => executeCompareMemory(stripOperationDiscriminator(args), ctx),
  save_memory: async (args, ctx) => executeSaveMemory(stripOperationDiscriminator(args), ctx),
};

export {
  listBasicArgsSchema,
  disassembleArgsSchema,
  copyMemoryArgsSchema,
  fillMemoryArgsSchema,
  searchMemoryArgsSchema,
  compareMemoryArgsSchema,
  saveMemoryArgsSchema,
};

export const memoryModule = defineToolModule({
  domain: "memory",
  summary: "Screen, main memory, and low-level inspection utilities.",
  supportedPlatforms: ["c64u", "u2", "vice"] as const,
  resources: [
    "c64://guide/bootstrap",
    "c64://basic/spec",
    "c64://assembly/6510-spec",
  ],
  prompts: ["memory-debug", "basic-program", "assembly-program"],
  defaultTags: ["memory", "debug"],
  workflowHints: [
    "Pair memory operations with documentation snippets so addresses and symbols stay meaningful to the user.",
    "Confirm intent before mutating RAM and explain how the change affects the running program.",
  ],
  tools: [
    {
      name: "read_screen",
      description: "Read the current text screen (40x25) and return its ASCII representation. For PETSCII details, see c64://basic/spec.",
      summary: "Fetches screen RAM, converts from PETSCII, and returns the printable output.",
      inputSchema: readScreenArgsSchema.jsonSchema,
      relatedResources: ["c64://guide/bootstrap", "c64://basic/spec"],
      relatedPrompts: ["memory-debug", "basic-program", "assembly-program"],
      tags: ["screen", "memory"],
      prerequisites: [],
      examples: [
        {
          name: "Capture screen",
          description: "Read current 40x25 text",
          arguments: {},
        },
      ],
      workflowHints: [
        "Call after running a program when the user asks to see what is on screen; echo the captured text back to them.",
      ],
      async execute(args, ctx) {
        return executeReadScreen(args, ctx);
      },
    },
    {
      name: "read",
      description: "Read a range of bytes from main memory and return the data as hexadecimal. Consult c64://assembly/6510-spec and docs index.",
      summary: "Resolves symbols, reads memory, and returns a hex dump with addressing metadata.",
      inputSchema: readMemoryArgsSchema.jsonSchema,
      relatedResources: ["c64://guide/bootstrap", "c64://assembly/6510-spec", "c64://guide/index"],
      relatedPrompts: ["memory-debug", "assembly-program"],
      tags: ["memory", "hex"],
      prerequisites: [],
      examples: [
        {
          name: "Read screen memory",
          description: "Read 8 bytes at $0400",
          arguments: { address: "$0400", length: 8 },
        },
      ],
      workflowHints: [
        "Resolve symbol names before calling so you can explain the chosen address in the response.",
        "Keep reads at or below 4096 bytes; split larger requests into multiple calls if needed.",
      ],
      async execute(args, ctx) {
        return executeReadMemory(args, ctx);
      },
    },
    {
      name: "write",
      description: "Write a hexadecimal byte sequence into main memory at the specified address. See c64://guide/bootstrap for safety rules.",
      summary: "Resolves symbols, validates hex data, and writes bytes to RAM.",
      inputSchema: writeMemoryArgsSchema.jsonSchema,
      relatedResources: ["c64://guide/bootstrap", "c64://assembly/6510-spec", "c64://guide/index"],
      relatedPrompts: ["memory-debug", "assembly-program"],
      tags: ["memory", "hex", "write"],
        prerequisites: ["read"],
      examples: [
        {
          name: "Write to screen",
          description: "Write $AA55 at $0400",
          arguments: { address: "$0400", bytes: "$AA55" },
        },
      ],
      workflowHints: [
        "Double-check with the user before writing memory and describe the exact bytes you applied.",
        "Consider reading the region first so they can compare before and after states.",
      ],
      async execute(args, ctx) {
        return executeWriteMemory(args, ctx);
      },
    },
  ],
});
