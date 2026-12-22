import fs from "node:fs";
import path from "node:path";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { isSourceFileName } from "../sourceText.js";
import { refuseOtherThanPrg } from "../vice/cartridge.js";
import { assembleSource } from "./sourceAssembly.js";
import { assemblyToPrgDetailed, AssemblyError, prgEntryAddress, type DiagnosticsResult, type ListingEntry } from "./translation/assembler.js";
import { basicToPrgDetailed } from "./translation/basicTokenizer.js";
import {
  defineToolModule,
  OPERATION_DISCRIMINATOR,
  type OperationHandlerMap,
  type OperationMap,
  type ToolExecutionContext,
  type ToolRunResult,
} from "./types.js";
import { booleanSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "./schema.js";
import { answerListing } from "./asmListing.js";
import { textResult } from "./responses.js";
import {
  ToolExecutionError,
  ToolError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";
import { checkAsmProgramLoaded, pollForProgramOutcome, ONLY_READY, prepareStart, wasRestarted, type AsmPollResult, type BasicPollResult, type StartProbe } from "./pollValidator.js";
import { withStartLock } from "./startLock.js";
import { getPlatformStatus } from "../platform.js";
import { rangeWarnings } from "../prgRange.js";
import { cancelGeneratedSidPlayback } from "./audio.js";
import { hookInRom, projectOfPrg } from "../project/build.js";
import { cachedRegisterMetadata } from "../device.js";
import { jamText, nearestSymbol, readJam } from "../testing/crashDiagnosis.js";
import { clearViceSymbols, constantsOf, getViceSymbols, setProgramImage, setProgramSegments, setViceSymbols, parseSymbolFile, SYMBOL_FILE_FORMATS } from "./translation/symbolRegistry.js";

/** More labels than this are counted and not listed: the list costs kilobytes in every upload, and tools take the names. */
const MAX_LISTED_SYMBOLS = 40;

function extractFailureDetails(details: unknown): Record<string, unknown> | undefined {
  if (details === undefined || details === null) {
    return undefined;
  }
  if (typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return { value: details };
}

function toRecord(details: unknown): Record<string, unknown> | undefined {
  if (details === undefined || details === null) {
    return undefined;
  }
  if (typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return { value: details };
}

const BASIC_MAX_LINE = 63999;

const prgPathDescription = "Path to the PRG file: Ultimate path such as //USB0/demo.prg on c64u/u2 (or a host path with location host); host path on VICE.";
const crtPathDescription = "CRT image: Ultimate path on c64u/u2, host path on VICE or with location host.";

type OperationlessArgs<T extends Record<string, unknown>> = Omit<T, typeof OPERATION_DISCRIMINATOR>;

function stripOperationDiscriminator<T extends Record<string, unknown>>(
  value: T,
): OperationlessArgs<T> {
  const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = value;
  return rest as OperationlessArgs<T>;
}

export interface ProgramOperationMap extends OperationMap {
  readonly load_prg: {
    readonly path: string;
  };
  readonly run_prg: {
    readonly path: string;
    readonly verify?: boolean;
  };
  readonly run_crt: {
    readonly path: string;
  };
  readonly upload_run_basic: {
    readonly program: string;
    readonly verify?: boolean;
  };
  readonly upload_run_asm: {
    readonly program: string;
    readonly verify?: boolean;
  };
}

type BasicRuntimeError = {
  readonly line: number;
  readonly type?: string;
  readonly raw: string;
};

type BasicAutoFixChange = {
  readonly line: number;
  readonly notes: readonly string[];
  /** The program line as submitted and as rewritten. */
  readonly before: string;
  readonly after: string;
};

type BasicAutoFixResult = {
  readonly program: string;
  readonly changes: readonly BasicAutoFixChange[];
};

type StructuredRuntimeError = {
  readonly line: number;
  readonly type?: string;
  readonly text: string;
};

function parseBasicRuntimeErrors(screen: string): readonly BasicRuntimeError[] {
  const errors: BasicRuntimeError[] = [];
  const seen = new Set<number>();
  const rows = screen.replace(/\r\n?/g, "\n").split("\n");

  for (const row of rows) {
    if (!row || !row.toUpperCase().includes("ERROR IN")) {
      continue;
    }

    const match = /ERROR\s+IN\s+(\d{1,5})/i.exec(row);
    if (!match) {
      continue;
    }

    const lineNumber = Number.parseInt(match[1] ?? "", 10);
    if (!Number.isInteger(lineNumber) || lineNumber < 1 || lineNumber > BASIC_MAX_LINE) {
      continue;
    }
    if (seen.has(lineNumber)) {
      continue;
    }
    seen.add(lineNumber);

    // The apostrophe covers UNDEF'D STATEMENT, REDIM'D ARRAY and UNDEF'D FUNCTION.
    const typeMatch = /\?([A-Z' ?]+?)\s+ERROR\s+IN/i.exec(row.toUpperCase());
    const type = typeMatch?.[1]?.trim().replace(/\s+/g, " ") || undefined;

    errors.push({
      line: lineNumber,
      type,
      raw: row.trim(),
    });
  }

  return errors;
}

/** The text of a numbered line; of two lines with one number the program holds the last. */
function basicSourceLine(program: string, line: number): string | undefined {
  return program.split(/\r\n?|\n/).filter((text) => Number.parseInt(/^\s*(\d+)/.exec(text)?.[1] ?? "", 10) === line).pop()?.trim();
}

function attemptAutoFixBasicProgram(
  program: string,
  errors: readonly BasicRuntimeError[],
): BasicAutoFixResult | undefined {
  if (errors.length === 0) {
    return undefined;
  }

  const normalized = program.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const indexByLine = new Map<number, number>();

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (!rawLine) {
      continue;
    }
    const match = /^\s*(\d+)\s*(.*)$/u.exec(rawLine);
    if (!match) {
      continue;
    }
    const lineNumber = Number.parseInt(match[1] ?? "", 10);
    if (!Number.isInteger(lineNumber)) {
      continue;
    }
    if (!indexByLine.has(lineNumber)) {
      indexByLine.set(lineNumber, index);
    }
  }

  const changes: BasicAutoFixChange[] = [];

  for (const error of errors) {
    const index = indexByLine.get(error.line);
    if (index === undefined) {
      continue;
    }

    const rawLine = lines[index] ?? "";
    const match = /^\s*(\d+)\s*(.*)$/u.exec(rawLine);
    if (!match) {
      continue;
    }

    const lineNumber = Number.parseInt(match[1] ?? "", 10);
    let content = match[2] ?? "";
    const notes: string[] = [];

    const quoteAdjusted = content.replace(/""/g, "");
    const quoteCount = (quoteAdjusted.match(/"/g) ?? []).length;
    if (quoteCount % 2 !== 0) {
      content = `${content}"`;
      notes.push('appended missing closing quote (")');
    }

    const sanitized = stripRemarks(stripStrings(content));
    const openParens = (sanitized.match(/\(/g) ?? []).length;
    const closeParens = (sanitized.match(/\)/g) ?? []).length;
    if (openParens > closeParens) {
      const deficit = openParens - closeParens;
      content = `${content}${")".repeat(deficit)}`;
      notes.push(`appended ${deficit} closing parenthesis${deficit > 1 ? "es" : ""}`);
    }

    if (notes.length > 0) {
      const updated = content.length > 0 ? `${lineNumber} ${content}` : `${lineNumber}`;
      const before = rawLine.trim();
      lines[index] = updated;
      changes.push({
        line: lineNumber,
        notes,
        before,
        after: updated,
      });
    }
  }

  if (changes.length === 0) {
    return undefined;
  }

  return {
    program: lines.join("\n"),
    changes,
  };
}

function stripStrings(content: string): string {
  let result = "";
  let inString = false;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]!;
    if (char === '"') {
      if (inString && content[index + 1] === '"') {
        index += 1;
        continue;
      }
      inString = !inString;
      continue;
    }

    if (!inString) {
      result += char;
    }
  }

  return result;
}

function stripRemarks(content: string): string {
  const upper = content.toUpperCase();
  const remIndex = upper.search(/(^|:)\s*REM\b/);
  if (remIndex >= 0) {
    return content.slice(0, remIndex);
  }
  return content;
}

function normalizeRuntimeErrors(errors: readonly BasicRuntimeError[]): readonly StructuredRuntimeError[] {
  return errors.map((error) => ({
    line: error.line,
    ...(error.type ? { type: error.type } : {}),
    text: error.raw,
  }));
}

export const __programRunnerHelpersForTests = {
  extractFailureDetails,
  toRecord,
  stripOperationDiscriminator,
  parseBasicRuntimeErrors,
  attemptAutoFixBasicProgram,
  normalizeRuntimeErrors,
};

function structuredExecutionError(
  message: string,
  data: Record<string, unknown>,
): ToolRunResult {
  return {
    content: [
      {
        type: "text",
        text: message,
      },
    ],
    metadata: {
      error: {
        kind: "execution",
        details: data,
      },
    },
    structuredContent: {
      type: "json",
      data,
    },
    isError: true,
  };
}

/** The error for a BASIC outcome that is a failure, or that could not be decided. */
function basicVerificationError(subject: string, outcome: BasicPollResult, ctx: ToolExecutionContext): ToolRunResult {
  const located = {
    ...(outcome.message ? { message: outcome.message } : {}),
    ...(outcome.line !== undefined ? { line: outcome.line } : {}),
  };
  ctx.logger.warn("BASIC verification detected error", located);
  return toolErrorResult(new ToolExecutionError(outcome.undecided ? `${subject} verification was not conclusive` : `${subject} verification failed`, {
    details: { ...located, ...(outcome.undecided ? { undecided: true } : {}), ...(outcome.screen ? { screen: outcome.screen } : {}) },
  }));
}

const hexAddress = (address: number): string => `$${address.toString(16).toUpperCase().padStart(4, "0")}`;

/** The error for the outcome of a machine-code program, or undefined when the program was seen to run. */
function asmVerificationError(subject: string, outcome: AsmPollResult, ctx: ToolExecutionContext): ToolRunResult | undefined {
  const { status, reason, loadCheck, load } = outcome;
  if (status === "ok") return undefined;
  ctx.logger.warn("ASM execution was not verified", { status, reason });
  const screen = outcome.screen !== undefined ? { screen: outcome.screen } : {};
  if (status === "not_loaded") {
    return toolErrorResult(new ToolExecutionError(
      `${subject} was not loaded: ${reason}. The backend reported success, but most of the bytes read back differ from the program (a program that overwrites itself also looks like this).`,
      { details: { reason, ...(load ? { loadAddress: load.address, expected: load.expected, found: load.found } : {}) } },
    ));
  }
  if (status === "not_started") return toolErrorResult(new ToolExecutionError(`${subject} was not started: ${reason}`, { details: { reason, started: false } }));
  if (status === "error") return toolErrorResult(new ToolExecutionError(`${subject} was loaded, but ${reason}`, { details: { reason, loadCheck, ...screen } }));
  return toolErrorResult(new ToolExecutionError(
    reason === ONLY_READY
      ? `${subject} was loaded, but its execution could not be verified: ${reason}`
      : `${subject} was loaded, but no screen change was observed, so its execution could not be verified. This is not a sign of a crash: a program that changes only colours, sound or its own memory looks the same. Read one of its variables or take a screenshot to decide`,
    { details: { reason, undecided: true, loadCheck, execution: "unconfirmed", ...screen } },
  ));
}

interface CpuHalt { jammed: boolean; note: string; fields: Record<string, unknown> }

/**
 * VICE: whether the CPU is held after a start, by a checkpoint that stayed set or by a JAM opcode. The JAM is read from the
 * opcode at the PC, because VICE reports it only when the user has set the resource JAMAction to 0.
 */
async function cpuHalt(ctx: ToolExecutionContext): Promise<CpuHalt | undefined> {
  if (ctx.platform?.id !== "vice" || typeof ctx.client.viceWaitForStop !== "function") return undefined;
  try {
    const state = await ctx.client.viceWaitForStop(0);
    const ids = state.checkpointIds ?? [];
    if (!state.stopped || state.jammed) {
      const jam = typeof ctx.client.viceInspect !== "function" ? undefined
        : await ctx.client.viceInspect(async (monitor) => readJam(monitor, await cachedRegisterMetadata(monitor, 0)));
      if (jam || state.jammed) {
        const symbols = getViceSymbols();
        const symbol = jam && nearestSymbol(jam.pc, symbols);
        return {
          jammed: true,
          note: `it crashed: ${jam ? jamText(jam, symbols) : "the CPU executed a JAM opcode."} c64_debug diagnose shows the instructions before it`,
          fields: { jammed: true, ...(jam ? { pc: hexAddress(jam.pc) } : {}), ...(symbol ? { symbol } : {}) },
        };
      }
      if (!state.stopped) return undefined;
    }
    const why = ids.length > 0 ? `checkpoint ${ids.join(", ")} stopped the CPU` : "the debugger stopped the CPU";
    return {
      jammed: false,
      note: `${why}, so the program does not go on by itself. Inspect it with c64_debug and resume it with c64_debug continue_execution`,
      fields: { stopped: true, ...(ids.length > 0 ? { checkpointIds: ids } : {}) },
    };
  } catch (error) {
    ctx.logger.debug("Unable to read the CPU state", toRecord(error));
    return undefined;
  }
}

function jamError(subject: string, halt: CpuHalt): ToolRunResult {
  return toolErrorResult(new ToolExecutionError(`${subject} was started, but ${halt.note}`, { details: halt.fields }));
}

/** Says that a running program had already changed some of the bytes that were compared. */
function modifiedNote(outcome: Pick<AsmPollResult, "modified"> | undefined): string {
  const modified = outcome?.modified;
  return modified ? ` ${modified.differing} of ${modified.compared} compared bytes at ${hexAddress(modified.address)} differ from the program file, as when a program changes its own data.` : "";
}

const uploadBasicArgsSchema = objectSchema({
  description: "Arguments for uploading and running a BASIC program.",
  properties: {
    program: optionalSchema(stringSchema({
      description: "Commodore BASIC v2 program source to upload and run.",
      minLength: 1,
    })),
    path: optionalSchema(stringSchema({ description: "Instead of program: source text file on the host.", minLength: 1 })),
    verify: booleanSchema({
      description: "Poll the screen until the program ends, shows a BASIC error (with its line) or the poll window (C64BRIDGE_POLL_MAX_MS, default 2 s) ends. Without verify nothing is observed.",
      default: false,
    }),
    autoFix: optionalSchema(booleanSchema({
      description: "With verify:true, a BASIC error caused by a missing closing quote or parenthesis is fixed in the failing line and the program rerun (rewritten lines reported). Set false for programs with side effects.",
      default: true,
    })),
  },
  additionalProperties: false,
});

const listingItemsSchema = stringSchema({ minLength: 1, maxLength: 400 });

/** `true`, or the parts to return as text; a client that sends every value as text sends "true". */
const listingSchema: Schema<boolean | string> = {
  jsonSchema: {
    type: ["boolean", "string"],
    description: "Write PRG, labels and listing (address, bytes, cycles per line) to files and return their paths; a text such as \"drawscore,120-140,$C020\" also returns the lines of these labels, source lines or addresses.",
  },
  parse: (value, at) => {
    if (typeof value === "boolean") return value;
    const items = listingItemsSchema.parse(value, at);
    return items === "true" ? true : items === "false" ? false : items;
  },
};

const uploadAsmArgsSchema = objectSchema({
  description: "Arguments for uploading and running a 6502/6510 assembly program.",
  properties: {
    program: optionalSchema(stringSchema({
      description: "Assembly source that will be assembled to a PRG and executed.",
      minLength: 1,
    })),
    path: optionalSchema(stringSchema({ description: "Instead of program: source text file on the host.", minLength: 1 })),
    verify: booleanSchema({
      description: "Poll the screen for evidence of execution (up to C64BRIDGE_POLL_MAX_MS, default 2 s); a program that changes nothing on screen and does not return to BASIC is an error. Without verify nothing is polled and execution is reported as \"unconfirmed\". The bytes at the load address must match the assembled program either way.",
      default: false,
    }),
    listing: optionalSchema(listingSchema),
  },
  additionalProperties: false,
});

const symbolsFileSchema = optionalSchema(stringSchema({
  description: "Label file (VICE .vs, 64tass, ACME or KickAssembler); labels annotate disassembly and are accepted where c64_memory and c64_debug take an address.",
  minLength: 1,
}));

const prgFileProperties = {
    path: stringSchema({
      description: prgPathDescription,
      minLength: 1,
    }),
    location: optionalSchema(stringSchema({
      description: "auto (default): Ultimate device path on c64u/u2, host path on VICE. host: read the file from the host and upload it (Ultimate). device: Ultimate path only.",
      enum: ["auto", "host", "device"],
    })),
    symbolsFile: symbolsFileSchema,
};

const prgFileArgsSchema = objectSchema({
  description: "Arguments for loading a PRG file.",
  properties: prgFileProperties,
  required: ["path"],
  additionalProperties: false,
});

const runPrgProperties = {
    ...prgFileProperties,
    verify: booleanSchema({
      description: "Poll the screen until the program ends, shows a BASIC error (with its line) or output, or the poll window (C64BRIDGE_POLL_MAX_MS, default 2 s) ends. An error with undecided:true means that the evidence does not show whether it ran. Without verify nothing is observed.",
      default: false,
    }),
};

const runPrgArgsSchema = objectSchema({
  description: "Arguments for running a PRG file.",
  properties: runPrgProperties,
  required: ["path"],
  additionalProperties: false,
});

/** The arguments of run_prg in c64_program, which also takes a machine profile. */
const runPrgWithMachineSchema = objectSchema({
  properties: { ...runPrgProperties, machine: optionalSchema(objectSchema({ properties: {}, additionalProperties: true })) },
  required: ["path"],
  additionalProperties: false,
});

const crtFileArgsSchema = objectSchema({
  description: "Arguments for running a CRT image.",
  properties: {
    path: stringSchema({
      description: crtPathDescription,
      minLength: 1,
    }),
    location: optionalSchema(stringSchema({
      description: "device (default): Ultimate path. host: read the file from the host and upload it.",
      enum: ["device", "host"],
    })),
    symbolsFile: symbolsFileSchema,
  },
  required: ["path"],
  additionalProperties: false,
});

/** One program start at a time, from the start to the end of its verification. */
const locked = (run: (rawArgs: unknown, ctx: ToolExecutionContext) => Promise<ToolRunResult>) =>
  async (rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
    try {
      return await withStartLock(ctx.client, ctx.signal, () => run(rawArgs, ctx));
    } catch (error) {
      return error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error);
    }
  };

/** Remarks on a BASIC source that runs, but not as its text reads. */
export function sourceNotes(replacedLines: readonly number[], mixedCaseLines: readonly number[]): { note: string; fields: Record<string, unknown> } {
  const mixed = mixedCaseLines.length > 0
    ? `Line(s) ${mixedCaseLines.join(", ")}: a string has letters in both cases, but both are stored as unshifted PETSCII and look the same. For a capital in the lower-case character set write its code, for example {$c8} for H.`
    : undefined;
  return {
    note: (replacedLines.length > 0
      ? ` Line number(s) ${replacedLines.join(", ")} appear more than once in the source; the later text replaced the earlier text, as when typing a line again.`
      : "") + (mixed ? ` Warning: ${mixed}` : ""),
    fields: { ...(replacedLines.length > 0 ? { replacedLines } : {}), ...(mixed ? { warnings: [mixed] } : {}) },
  };
}

/** Refuses the name of a file where source text is expected; the assembler would report its name as an instruction. */
export function refuseFileName(source: string, argument: string): void {
  if (isSourceFileName(source)) throw new ToolValidationError(`${source.trim()} is a file name, not source text; pass it as path.`, { path: argument });
}

/** The source of upload_run_basic and upload_run_asm: the text itself, or the text of a host file with the file's real path. */
export async function readProgramSource(parsed: { program?: string; path?: string }): Promise<{ text: string; fileName?: string }> {
  if ((parsed.program === undefined) === (parsed.path === undefined)) {
    throw new ToolValidationError("Pass exactly one of program (source text) and path (source file on the host).", { path: "$.program" });
  }
  if (parsed.program !== undefined) {
    refuseFileName(parsed.program, "$.program");
    return { text: parsed.program };
  }
  const fileName = resolveHostPath(parsed.path!, { purpose: "read", maxBytes: MAX_ASM_INCLUDE_BYTES });
  const text = (await readHostFile(fileName, { maxBytes: MAX_ASM_INCLUDE_BYTES })).toString("utf8").replace(/^\uFEFF/, "");
  if (text.includes("\0")) throw new ToolValidationError(`${parsed.path} is a binary file, not source text; start a PRG with run_prg.`, { path: "$.path" });
  if (text.trim() === "") throw new ToolValidationError(`${parsed.path} is empty.`, { path: "$.path" });
  return { text, fileName };
}

const executeUploadRunBasic = locked(async (rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
  try {
    const parsed = uploadBasicArgsSchema.parse(rawArgs ?? {});
    const shouldVerify = parsed.verify === true;
    const originalProgram = (await readProgramSource(parsed)).text;
    ctx.logger.info("Uploading BASIC program", {
      sourceLength: originalProgram.length,
      ...(shouldVerify ? { verify: true } : {}),
    });

    // Compute PRG locally to expose structured metadata
    let activeProgram = originalProgram;
    const tokenized = basicToPrgDetailed(activeProgram);
    let prg = tokenized.prg;
    let replacedLines = tokenized.replacedLines;
    let machineCode = tokenized.callsMachineCode;
    let mixedCaseLines = tokenized.mixedCaseLines;
    let entryAddress = prg.readUInt16LE(0);

    let probe: StartProbe = {};
    const runBasic = async (source: string) => {
      if (shouldVerify) probe = await prepareStart(ctx.client, ctx.logger, ctx.platform?.id);
      const started = await ctx.client.uploadAndRunBasic(source);
      if (started.success) clearViceSymbols(); // labels belong to one program
      return started;
    };

    const readScreenSafely = async (what: string): Promise<string | undefined> => {
      try {
        return await ctx.client.readScreen();
      } catch (screenError) {
        ctx.logger.warn(`Unable to read screen ${what}`, toRecord(screenError));
        return undefined;
      }
    };

    // Polls the outcome of one run. The screen before the run is used only when it is not known whether the machine
    // was restarted.
    const pollRun = async (programPrg: Buffer, before: string | undefined, startDetails: unknown): Promise<BasicPollResult> => {
      const polled = await pollForProgramOutcome(
        "BASIC", ctx.client, ctx.logger, undefined, { address: programPrg.readUInt16LE(0), bytes: programPrg.subarray(2) }, before,
        { restarted: await wasRestarted(ctx.client, ctx.logger, probe, startDetails), machineCode },
      ) as BasicPollResult;
      // The program ran, and a BASIC program may end like this on purpose, so this is no failure but an open question.
      return polled.undecided && polled.message === ONLY_READY ? { ...polled, status: "ok", finished: true } : polled;
    };

    const verifyError = (error: unknown) => {
      ctx.logger.warn("BASIC verification failed", toRecord(error));
      return toolErrorResult(new ToolExecutionError("Failed to verify BASIC program execution", { details: toRecord(error) ?? undefined }));
    };

    if (!shouldVerify) {
      // RUN was only just typed, so the screen would still show the state before the run: it is not read.
      const result = await runBasic(activeProgram);
      if (!result.success) {
        throw new ToolExecutionError("C64 backend reported failure while running BASIC program", {
          details: extractFailureDetails(result.details),
        });
      }
      const addresses = prgAddresses(prg);
      const source = sourceNotes(replacedLines, mixedCaseLines);
      const halt = await cpuHalt(ctx);
      if (halt?.jammed) return jamError("BASIC program", halt);
      const observation = halt ? `But ${halt.note}` : "Its outcome was not observed; pass verify:true to poll the screen for BASIC errors (auto-fix applies there)";
      const message = `BASIC program uploaded and started (RUN typed); it occupies ${addresses.load}-${addresses.end}. ${observation}.${source.note}`;
      const fields = { entryAddress, addresses, prgSize: prg.length, ...source.fields, ...halt?.fields };
      const base = textResult(message, { success: true, ...fields, details: result.details ?? null }, { covers: START_COVERS });
      return { ...base, structuredContent: { type: "json", data: { kind: "upload_run_basic" as const, format: "prg" as const, ...fields, resources: ["c64://basic/spec", "c64://guide/bootstrap"] } } };
    }

    const screenBeforeRun = await readScreenSafely("before BASIC execution");
    const result = await runBasic(activeProgram);
    if (!result.success) {
      throw new ToolExecutionError("C64 backend reported failure while running BASIC program", {
        details: extractFailureDetails(result.details),
      });
    }

    let outcome: BasicPollResult;
    try {
      outcome = await pollRun(prg, screenBeforeRun, result.details);
    } catch (pollError) {
      return verifyError(pollError);
    }

    /** A stopped CPU explains why a program neither ended nor showed anything; only a JAM is a fault of the program. */
    const haltedResult = async (o: BasicPollResult): Promise<ToolRunResult | undefined> => {
      if (o.line !== undefined) return undefined;
      const halt = await cpuHalt(ctx);
      if (halt?.jammed) return jamError("BASIC program", halt);
      if (!halt || (o.status === "ok" && o.finished !== false && !o.undecided)) return undefined;
      const addresses = prgAddresses(prg);
      const fields = { entryAddress, addresses, prgSize: prg.length, ...halt.fields, verified: false };
      const base = textResult(`BASIC program uploaded and started; ${halt.note}. Program at ${addresses.load}-${addresses.end}.`, { success: true, ...fields, details: result.details ?? null }, { covers: START_COVERS });
      return { ...base, structuredContent: { type: "json", data: { kind: "upload_run_basic" as const, format: "prg" as const, ...fields } } };
    };
    const halted = await haltedResult(outcome);
    if (halted) return halted;

    const lineErrorOf = (o: BasicPollResult): BasicRuntimeError[] =>
      o.status === "error" && o.line !== undefined
        ? [{ line: o.line, ...(o.message ? { type: o.message } : {}), raw: o.text ?? `?${o.message ?? ""} ERROR IN ${o.line}` }]
        : [];
    const verificationFailed = (o: BasicPollResult) => basicVerificationError("BASIC program", o, ctx);

    let screenOutput = outcome.screen;
    // No BASIC error, but no READY. prompt either: the program was still running when the poll ended (D3).
    let runningAfterMs = outcome.status === "ok" && outcome.finished === false ? outcome.observedMs ?? 0 : undefined;
    let openQuestion = outcome.status === "ok" && outcome.undecided === true;
    let autoFixInfo:
      | {
          readonly changes: readonly BasicAutoFixChange[];
          readonly originalErrors: readonly BasicRuntimeError[];
        }
      | undefined;

    if (outcome.status === "error") {
      const errors = lineErrorOf(outcome);
      if (errors.length === 0) return verificationFailed(outcome);
      ctx.logger.warn("Detected BASIC runtime errors", { errors: errors.map((error) => ({ line: error.line, type: error.type })) });

      const normalizedErrors = normalizeRuntimeErrors(errors);
      const errorFields = { message: outcome.message, line: outcome.line };
      // The client has the program; only the failing line is worth its bytes.
      const failingLine = basicSourceLine(originalProgram, errors[0]!.line);
      const failingSource = failingLine === undefined ? {} : { source: failingLine };
      const fixAttempt = parsed.autoFix === false ? undefined : attemptAutoFixBasicProgram(activeProgram, errors);
      if (!fixAttempt) {
        const data = {
          kind: "basic_runtime_error" as const,
          ...errorFields,
          ...failingSource,
          errors: normalizedErrors,
          ...(screenOutput ? { screen: screenOutput } : {}),
          autoFix: {
            attempted: false,
            ...(parsed.autoFix === false ? { disabled: true } : {}),
          },
        };
        const where = `${errors[0]!.raw}`;
        return structuredExecutionError(
          parsed.autoFix === false
            ? `Detected BASIC runtime errors after execution (${where}). Auto-fix is disabled (autoFix:false), so the program was not rewritten or run again.`
            : `Detected BASIC runtime errors after execution (${where}).`,
          data,
        );
      }

      ctx.logger.info("Attempting BASIC auto-fix", {
        changes: fixAttempt.changes.map((change) => ({ line: change.line, notes: change.notes })),
      });

      const retryBefore = await readScreenSafely("before the BASIC auto-fix run");
      const retryResult = await runBasic(fixAttempt.program);
      if (!retryResult.success) {
        const data = {
          kind: "basic_runtime_error" as const,
          ...errorFields,
          ...failingSource,
          errors: normalizedErrors,
          ...(screenOutput ? { screen: screenOutput } : {}),
          autoFix: {
            attempted: true,
            changes: fixAttempt.changes,
            programSource: fixAttempt.program,
            failure: {
              reason: "firmware_failure",
              details: extractFailureDetails(retryResult.details),
            },
          },
        };
        return structuredExecutionError("Auto-fix failed due to firmware error while re-running BASIC program.", data);
      }

      const retryTokenized = basicToPrgDetailed(fixAttempt.program);
      const retryPrg = retryTokenized.prg;
      machineCode = retryTokenized.callsMachineCode;
      let retryOutcome: BasicPollResult;
      try {
        retryOutcome = await pollRun(retryPrg, retryBefore, retryResult.details);
      } catch (pollError) {
        return verifyError(pollError);
      }
      const remainingErrors = lineErrorOf(retryOutcome);
      if (remainingErrors.length > 0) {
        const data = {
          kind: "basic_runtime_error" as const,
          ...errorFields,
          ...failingSource,
          errors: normalizedErrors,
          ...(screenOutput ? { screen: screenOutput } : {}),
          autoFix: {
            attempted: true,
            changes: fixAttempt.changes,
            programSource: fixAttempt.program,
            resultingErrors: normalizeRuntimeErrors(remainingErrors),
            ...(retryOutcome.screen ? { screen: retryOutcome.screen } : {}),
          },
        };
        return structuredExecutionError(`BASIC program still reports errors after auto-fix attempt (${remainingErrors[0]!.raw}).`, data);
      }
      const retryHalt = await cpuHalt(ctx);
      if (retryHalt?.jammed) return jamError("BASIC program", retryHalt);
      if (retryOutcome.status === "error") return verificationFailed(retryOutcome);

      activeProgram = fixAttempt.program;
      prg = retryPrg;
      replacedLines = retryTokenized.replacedLines;
      mixedCaseLines = retryTokenized.mixedCaseLines;
      openQuestion = retryOutcome.undecided === true;
      entryAddress = prg.readUInt16LE(0);
      screenOutput = retryOutcome.screen;
      runningAfterMs = retryOutcome.finished === false ? retryOutcome.observedMs ?? 0 : undefined;
      autoFixInfo = { changes: fixAttempt.changes, originalErrors: errors };
    }

    const changedLines = autoFixInfo
      ? autoFixInfo.changes.map((change) => `line ${change.line}: "${change.before}" -> "${change.after}"`).join("; ")
      : "";
    const stillRunning = runningAfterMs !== undefined;
    const runningNote = `no BASIC error appeared, but no READY. prompt was observed within ${runningAfterMs} ms, so the program was still running when the check ended`;
    const openNote = `${ONLY_READY}. The machine code that the program calls must end with RTS; print a line after SYS to tell the two apart`;
    const message = autoFixInfo
      ? `Detected BASIC errors on execution; applied auto-fix and ran the program a second time (changed lines: ${changedLines}). `
        + (stillRunning ? `In the second run ${runningNote}.` : openQuestion ? `The second run was not verified: ${openNote}.` : "The second run was verified without a BASIC error.")
      : stillRunning
        ? `BASIC program uploaded and started; ${runningNote}.`
        : openQuestion
        ? `BASIC program uploaded and started, but not verified: ${openNote}.`
        : "BASIC program uploaded and executed successfully (verified).";
    const runningFields = stillRunning ? { running: true, observedMs: runningAfterMs } : openQuestion ? { undecided: true } : {};
    const addresses = prgAddresses(prg);

    const autoFixFields = autoFixInfo
      ? {
          autoFix: {
            applied: true,
            changes: autoFixInfo.changes,
            originalErrors: autoFixInfo.originalErrors,
            programSource: activeProgram,
          },
        }
      : {};
    const source = sourceNotes(replacedLines, mixedCaseLines);
    const metadata = {
      success: true,
      entryAddress,
      addresses,
      prgSize: prg.length,
      details: result.details ?? null,
      ...(screenOutput ? { screen: screenOutput } : {}),
      ...autoFixFields,
      ...source.fields,
      ...runningFields,
      verified: !stillRunning && !openQuestion,
    };

    const data = {
      kind: "upload_run_basic" as const,
      format: "prg" as const,
      entryAddress,
      addresses,
      prgSize: prg.length,
      resources: ["c64://basic/spec", "c64://guide/bootstrap"],
      ...(screenOutput ? { screen: screenOutput } : {}),
      ...autoFixFields,
      ...source.fields,
      ...runningFields,
      verified: !stillRunning && !openQuestion,
    };

    const base = textResult(`${message} Program at ${addresses.load}-${addresses.end}.${source.note}`, metadata, { covers: START_COVERS });
    return { ...base, structuredContent: { type: "json", data } };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
});

/** Largest file an `.include` or `.incbin` may read (a C64 program cannot use more than 64 KiB of data). */
const MAX_ASM_INCLUDE_BYTES = 1024 * 1024;

/**
 * Reads a file for `.include`/`.incbin` with the same confinement, hidden-path and size rules as
 * readHostFile. The assembler calls its resolvers synchronously, so the read is synchronous too.
 * A relative path is taken relative to the including file when that is a real file, else to the working directory.
 */
function readAssemblerHostFile(requested: string, fromFile: string): Buffer {
  const base = path.isAbsolute(fromFile) ? path.dirname(fromFile) : process.cwd();
  const real = resolveHostPath(path.resolve(base, requested), { purpose: "read", maxBytes: MAX_ASM_INCLUDE_BYTES });
  const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new ToolValidationError(`Host path is not a regular file: ${real}`, { path: real });
    if (stat.size > MAX_ASM_INCLUDE_BYTES) {
      throw new ToolValidationError(`Host file is too large to read: ${real} is ${stat.size} bytes, limit is ${MAX_ASM_INCLUDE_BYTES} bytes.`, { path: real });
    }
    const out = Buffer.allocUnsafe(stat.size);
    let total = 0;
    while (total < out.length) {
      const n = fs.readSync(fd, out, total, out.length - total, null);
      if (n === 0) break;
      total += n;
    }
    return out.subarray(0, total);
  } finally {
    fs.closeSync(fd);
  }
}

/** Resolvers that let assembly source use `.include`/`.incbin` (`!source`/`!binary`) with files inside the allowed host directories. */
export const assemblerHostResolvers = {
  resolveInclude: (requested: string, fromFile: string) => {
    const base = path.isAbsolute(fromFile) ? path.dirname(fromFile) : process.cwd();
    const real = resolveHostPath(path.resolve(base, requested), { purpose: "read", maxBytes: MAX_ASM_INCLUDE_BYTES });
    return { contents: readAssemblerHostFile(requested, fromFile).toString("utf8"), fileName: real };
  },
  resolveIncbin: (requested: string, fromFile: string) => readAssemblerHostFile(requested, fromFile),
};

const LISTING_MAX_ENTRIES = 2000;

/** Errors and warnings of one assembly, for a failed result (all errors, not just the first). */
export function diagnosticsDetails(result: Pick<DiagnosticsResult, "diagnostics" | "truncated">): Record<string, unknown> {
  const first = result.diagnostics.find((diagnostic) => diagnostic.severity === "error") ?? result.diagnostics[0];
  return {
    ...(first ? { file: first.file, line: first.line, message: first.message } : {}),
    errors: result.diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
    diagnostics: result.diagnostics.map((d) => ({
      severity: d.severity, file: d.file, line: d.line, message: d.message, text: d.text,
      ...(d.context ? { context: d.context } : {}),
      ...(d.suggestion ? { suggestion: d.suggestion } : {}),
    })),
    ...(result.truncated ? { truncated: true } : {}),
  };
}

const MAX_REPORTED_DIAGNOSTICS = 20;
const STATED_DIAGNOSTICS = ["file", "line", "errors", "diagnostics", "truncated"] as const;

const diagnosticLine = (d: DiagnosticsResult["diagnostics"][number]): string =>
  `${d.file}${d.line > 0 ? `:${d.line}` : ""}: ${d.severity === "warning" ? "warning: " : ""}${d.message}`
  + `${d.suggestion ? ` (did you mean ${d.suggestion}?)` : ""}${d.context ? ` [in ${d.context}]` : ""}${d.severity === "error" && d.text.trim() ? `: ${d.text.trim()}` : ""}`;

/** The error for a failed assembly. Its message lists every error, one per line, so that one attempt shows them all. */
export function assemblyFailure(result: Pick<DiagnosticsResult, "diagnostics" | "truncated"> & { readonly note?: string }, options: { path?: string } = {}): ToolValidationError {
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  const warnings = result.diagnostics.filter((diagnostic) => diagnostic.severity !== "error");
  const shown = [...errors, ...warnings].slice(0, MAX_REPORTED_DIAGNOSTICS).map(diagnosticLine);
  const hidden = result.diagnostics.length - shown.length;
  const count = `${errors.length}${result.truncated ? " or more" : ""} error${errors.length === 1 && !result.truncated ? "" : "s"}`;
  return new ToolValidationError(
    `Assembly failed with ${count}:\n${shown.join("\n")}${hidden > 0 ? `\n${hidden} more not shown.` : ""}${result.truncated ? "\nThe assembler stopped early; there can be further errors." : ""}${result.note ? `\n${result.note}` : ""}`,
    { details: diagnosticsDetails(result), stated: STATED_DIAGNOSTICS, ...(options.path ? { path: options.path } : {}) },
  );
}

/** Listing rows of the structured data: one per source line with a label or output. */
function listingRows(listing: readonly ListingEntry[]) {
  return listing.slice(0, LISTING_MAX_ENTRIES).map((entry) => ({
    file: entry.file,
    line: entry.line,
    address: hex4(entry.address),
    bytes: entry.bytes.map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ") + (entry.byteCount > entry.bytes.length ? " ..." : ""),
    ...(entry.cycles !== undefined ? { cycles: entry.cycles } : {}),
    ...(entry.maxCycles !== undefined && entry.maxCycles !== entry.cycles ? { maxCycles: entry.maxCycles } : {}),
    text: entry.text.trim(),
  }));
}

/** Data of a program start that its message states, or that names no fact about the start. */
const START_COVERS = [
  "kind", "format", "resources", "entryAddress", "loadAddress", "addresses", "replacedLines", "verified", "symbolsLoaded", "labels", "labelsTruncated",
] as const;

const executeUploadRunAsm = locked(async (rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
  try {
    const parsed = uploadAsmArgsSchema.parse(rawArgs ?? {});
    const shouldVerify = parsed.verify === true;
    const { text: program, fileName } = await readProgramSource(parsed);
    ctx.logger.info("Uploading assembly program", {
      sourceLength: program.length,
      ...(shouldVerify ? { verify: true } : {}),
    });

    // Assemble locally to expose structured metadata and capture symbols
    // The collecting pass reports every error, with suggestions, and the listing; the throwing pass builds the result.
    const diagnosed = await assembleSource(program, { ...(fileName ? { fileName } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}) });
    if (!diagnosed.ok) {
      return toolErrorResult(assemblyFailure(diagnosed));
    }
    const asmResult = diagnosed.assembler === "builtin" ? assemblyToPrgDetailed(program, { ...assemblerHostResolvers, ...(fileName ? { fileName } : {}) }) : {
      prg: diagnosed.prg!, entryAddress: diagnosed.entryAddress!, symbols: diagnosed.symbols!, segments: [],
      warnings: diagnosed.diagnostics.map(({ file, line, message }) => `${file}:${line}: ${message}`),
    };
    const prg = Buffer.from(asmResult.prg);
    const entryAddress = asmResult.entryAddress;

    const loadAddress = prg.length >= 2 ? prg.readUInt16LE(0) : 0;
    const programEnd = loadAddress + Math.max(0, prg.length - 2); // exclusive
    let baselineScreen: string | undefined;
    if (shouldVerify) {
      try { baselineScreen = await ctx.client.readScreen(); }
      catch (error) { ctx.logger.debug("Unable to capture pre-run ASM screen baseline", { error }); }
    }
    const probe = shouldVerify ? await prepareStart(ctx.client, ctx.logger, ctx.platform?.id) : {};
    const expected = { address: loadAddress, bytes: prg.subarray(2) };
    // The memory holds the new program from the moment it is loaded, also when its start fails afterwards. Its labels and
    // its image are valid from then on, and those of the program before are not.
    let loaded: Awaited<ReturnType<typeof checkAsmProgramLoaded>> | undefined;
    const register = (): void => {
      setViceSymbols(asmResult.symbols.entries());
      setProgramImage({ address: loadAddress, bytes: prg.subarray(2), entry: entryAddress });
    };
    const result = await ctx.client.uploadAndRunAsm(program, asmResult, async () => {
      const check = await checkAsmProgramLoaded(ctx.client, ctx.logger, expected);
      if (check.loadCheck !== "matched" || check.load) return; // judged again after the start, as for a client without this call
      loaded = check;
      register();
    });
    const keyboardFeed = toRecord(result.details)?.keyboard as { status?: string; pending?: number; stoppedAt?: number } | undefined;
    // A checkpoint that stops the CPU inside the loaded program means SYS reached the program: it
    // started and is held at the checkpoint. A stop anywhere else (BASIC or KERNAL while SYS was
    // typed) means it did not start.
    const stoppedAt = keyboardFeed?.status === "stopped" && typeof keyboardFeed.stoppedAt === "number" ? keyboardFeed.stoppedAt : undefined;
    const stoppedInProgram = stoppedAt !== undefined && stoppedAt >= loadAddress && stoppedAt < programEnd;
    if (!result.success && !stoppedInProgram) {
      return toolErrorResult(
        new ToolExecutionError("C64 backend reported failure while running assembly program", {
          details: extractFailureDetails(result.details),
        }),
      );
    }
    const startQueued = keyboardFeed?.status === "queued";
    if (startQueued && shouldVerify) {
      return toolErrorResult(
        new ToolExecutionError(
          "Assembly program was loaded, but the SYS command is only queued (the CPU is paused), so it has not started and its execution could not be verified",
          { details: { keyboard: keyboardFeed, started: false } },
        ),
      );
    }
    if (!loaded) register();
    const symbolEntries = [...asmResult.symbols.entries()].sort((a, b) => a[1] - b[1]);
    // fromEntries defines own properties, so a label named __proto__ is kept like any other.
    const symbolList: Record<string, string> = Object.fromEntries(
      symbolEntries.map(([name, address]) => [name, `$${address.toString(16).toUpperCase().padStart(4, "0")}`]),
    );
    const symbolFields = symbolEntries.length > 0
      ? symbolEntries.length <= MAX_LISTED_SYMBOLS ? { symbols: symbolList } : { symbolCount: symbolEntries.length, symbolNote: "Too many labels to list. Every tool takes a label name in place of an address." }
      : {};

    // Read back the program bytes (load evidence). Only verify:true polls for signs of execution.
    let verified = false;
    let execution: "confirmed" | "unconfirmed" | undefined;
    let loadCheck: string | undefined;
    let loadNote = "";
    let halt: CpuHalt | undefined;
    if (stoppedInProgram) {
      // The CPU is held at a checkpoint inside the program: that is evidence of execution, and
      // polling the screen of a stopped machine would only wait.
      execution = "confirmed";
      verified = shouldVerify;
    } else try {
      let outcome: AsmPollResult;
      if (shouldVerify) {
        const restarted = await wasRestarted(ctx.client, ctx.logger, probe, result.details);
        outcome = await pollForProgramOutcome("ASM", ctx.client, ctx.logger, undefined, expected, baselineScreen, { restarted, loaded }) as AsmPollResult;
      } else {
        const check = loaded ?? await checkAsmProgramLoaded(ctx.client, ctx.logger, expected);
        outcome = check.load
          ? { status: "not_loaded", type: "ASM", reason: `memory at ${hexAddress(check.load.address)} does not contain the assembled program`, ...check }
          : { status: "ok", type: "ASM", ...check };
      }
      const failure = asmVerificationError("Assembly program", outcome, ctx);
      halt = await cpuHalt(ctx);
      if (halt?.jammed) return jamError("Assembly program", halt);
      if (!failure) halt = undefined; // the program was seen to run before a checkpoint stopped it
      if (failure && (!halt || outcome.status === "not_loaded")) return failure;
      loadCheck = outcome.loadCheck;
      loadNote = modifiedNote(outcome);
      // Without verify only the load was checked.
      execution = shouldVerify && !halt ? "confirmed" : "unconfirmed";
      verified = shouldVerify && !halt;
    } catch (pollError) {
      ctx.logger.debug("Polling encountered an error", toRecord(pollError));
      if (shouldVerify) {
        return toolErrorResult(
          new ToolExecutionError("Failed to verify assembly program execution", {
            details: toRecord(pollError) ?? undefined,
          }),
        );
      }
    }

    const fmt = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
    const stopLabel = stoppedInProgram ? symbolEntries.find(([, address]) => address === stoppedAt)?.[0] : undefined;
    const addresses = prgAddresses(prg, entryAddress);
    const where = ` Program at ${addresses.load}-${addresses.end}, entry ${addresses.entry} (SYS ${entryAddress}).`;
    const stopFields = stoppedInProgram ? { stopped: true, stoppedAt: fmt(stoppedAt!), ...(stopLabel ? { stoppedAtLabel: stopLabel } : {}) } : { ...halt?.fields };
    const asmWarnings = asmResult.warnings;
    const placement = programEnd > loadAddress ? rangeWarnings(loadAddress, programEnd - 1) : [];
    const warningFields = asmWarnings.length + placement.length > 0 ? { warnings: [...placement, ...asmWarnings] } : {};
    const warningNote = (placement.length > 0 ? ` Warning: ${placement.join(" ")}` : "")
      + (asmWarnings.length > 0 ? ` Assembler warnings: ${asmWarnings.join(" | ")}` : "");
    const rows = parsed.listing ? listingRows(diagnosed.listing) : undefined;
    const listing = parsed.listing
      ? await answerListing({ entries: diagnosed.listing, symbols: asmResult.symbols, prg, listing: parsed.listing, ...(fileName ? { fileName } : {}) })
      : undefined;
    const data = {
      kind: "upload_run_asm" as const,
      format: "prg" as const,
      entryAddress,
      addresses,
      prgSize: prg.length,
      resources: ["c64://assembly/6510-spec", "c64://guide/bootstrap"],
      ...(loadCheck ? { loadCheck } : {}),
      ...(execution ? { execution } : {}),
      ...(keyboardFeed ? { keyboard: keyboardFeed } : {}),
      ...(shouldVerify && verified ? { verified: true } : {}),
      ...stopFields,
      ...symbolFields,
      ...warningFields,
      ...(diagnosed.diagnostics.length > 0 ? { diagnostics: diagnosticsDetails(diagnosed).diagnostics } : {}),
      ...(rows ? { listing: rows, listingFiles: listing?.files, ...(diagnosed.listing.length > LISTING_MAX_ENTRIES ? { listingTruncated: true } : {}) } : {}),
    };
    const message = stoppedInProgram
      ? `Assembly program assembled, uploaded and started; a checkpoint stopped the CPU at ${fmt(stoppedAt!)}${stopLabel ? ` (${stopLabel})` : ""} inside the program. Use c64_debug to inspect, step or continue.`
      : startQueued
      ? `Assembly program assembled, uploaded and loaded. The SYS command is queued (${keyboardFeed?.pending ?? "?"} character(s) pending) because the CPU is paused; the program starts when the machine resumes.`
      : halt
      ? `Assembly program assembled, uploaded and loaded, and the SYS command was typed; ${halt.note}.`
      : execution === "unconfirmed"
      ? "Assembly program assembled, uploaded and loaded, and the SYS command was typed. Execution was not observed (verify:false does not poll); pass verify:true to poll the screen for evidence."
      : "Assembly program assembled, uploaded, and executed successfully (verified).";
    const text = message + where + (diagnosed.note ? ` ${diagnosed.note}` : "") + loadNote + warningNote;
    const base = textResult(text, {
      success: true,
      entryAddress,
      addresses,
      prgSize: prg.length,
      details: result.details ?? null,
      ...(loadCheck ? { loadCheck } : {}),
      ...(execution ? { execution } : {}),
      ...(keyboardFeed ? { keyboard: keyboardFeed } : {}),
      ...(shouldVerify && verified ? { verified: true } : {}),
      ...stopFields,
      ...symbolFields,
      ...warningFields,
    }, {
      ...(listing ? { text: `${text}\n${listing.text}` } : {}),
      covers: [
        ...START_COVERS, "warnings", "execution", "stoppedAt", "stoppedAtLabel", "listing", "listingFiles",
        // A queued start is in the message; a drained keyboard buffer is the normal case.
        ...(keyboardFeed?.status === "drained" || startQueued ? ["keyboard"] : []),
        ...(diagnosed.diagnostics.every((d) => d.suggestion === undefined && d.context === undefined) ? ["diagnostics"] : []),
      ],
    });
    return { ...base, structuredContent: { type: "json", data } };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    if (error instanceof AssemblyError) {
      const { file, line } = error.location;
      const validationError = new ToolValidationError("Assembly failed", {
        details: {
          file,
          line,
          message: error.message,
        },
        cause: error,
      });
      return toolErrorResult(validationError);
    }
    return unknownErrorResult(error);
  }
});

async function readSymbolsFile(file: string): Promise<Map<string, number>> {
  const symbolsPath = resolveHostPath(file, { purpose: "read" });
  try {
    return parseSymbolFile((await readHostFile(symbolsPath)).toString("utf8"));
  } catch (fileError) {
    throw new ToolExecutionError(`Failed to read symbols file: ${file}`, {
      details: { message: fileError instanceof Error ? fileError.message : String(fileError) },
    });
  }
}

// Replaces the registered symbols after a successful start. Without a symbols
// file the table is cleared only when clearWithoutFile is set: run_prg starts a
// new program on every backend, while load_prg may add data to a running one.
function applySymbols(newSymbols: Map<string, number> | undefined, ctx: ToolExecutionContext, clearWithoutFile: boolean) {
  if (!newSymbols) {
    if (clearWithoutFile) clearViceSymbols();
    return { loaded: 0, note: "", fields: {} as Record<string, unknown> };
  }
  clearViceSymbols();
  setViceSymbols(newSymbols);
  const loaded = newSymbols.size;
  ctx.logger.info("Loaded symbols from file", { count: loaded });
  if (loaded === 0) {
    const warning = `symbolsFile contained no recognisable labels; accepted formats: ${SYMBOL_FILE_FORMATS}.`;
    return { loaded, note: ` Warning: ${warning}`, fields: { symbolsLoaded: 0, warnings: [warning] } as Record<string, unknown> };
  }
  // A bounded sample, places before numbers and lowest addresses first, so the next call can use a label without guessing.
  const constants = constantsOf(newSymbols);
  const sample = [...newSymbols.entries()].sort((a, b) => Number(constants.has(a[0])) - Number(constants.has(b[0])) || a[1] - b[1] || a[0].localeCompare(b[0])).slice(0, LABEL_SAMPLE_SIZE);
  const labels: Record<string, string> = Object.fromEntries(sample.map(([name, address]) => [name, hex4(address)]));
  const shown = sample.map(([name, address]) => `${name}=${hex4(address)}`).join(", ");
  return {
    loaded,
    note: ` Loaded ${loaded} debug symbol(s)${loaded > sample.length ? `; the first ${sample.length} by address` : ""}: ${shown}.`,
    fields: { symbolsLoaded: loaded, labels, ...(loaded > sample.length ? { labelsTruncated: true } : {}) } as Record<string, unknown>,
  };
}

const MAX_UPLOAD_PRG_BYTES = 65538;
const LABEL_SAMPLE_SIZE = 20;

function hex4(value: number): string {
  return `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Load range of a PRG image (two-byte load address, then the body): first and last byte. */
function prgAddresses(prg: Buffer, entry?: number): { load: string; end: string; entry?: string } {
  const load = prg.readUInt16LE(0);
  const end = Math.min(0xffff, load + Math.max(1, prg.length - 2) - 1);
  return { load: hex4(load), end: hex4(end), ...(entry !== undefined ? { entry: hex4(entry) } : {}) };
}

/** VICE reads host PRG files itself; the header is read here only to report the load range. */
async function peekHostPrg(file: string): Promise<Buffer | undefined> {
  try {
    const bytes = await readHostFile(file, { maxBytes: MAX_UPLOAD_PRG_BYTES + 1 });
    return bytes.length >= 2 && bytes.length <= MAX_UPLOAD_PRG_BYTES ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** Adds the warnings about a PRG that covers the I/O registers or lies under a ROM to the report on its labels. */
function withRangeWarning<T extends { note: string; fields: Record<string, unknown> }>(report: T, source: PrgSource): T {
  const { header, loadAddress } = source;
  const warnings = header && loadAddress !== undefined && header.length > 2 ? rangeWarnings(loadAddress, loadAddress + header.length - 3) : [];
  if (warnings.length === 0) return report;
  const others = Array.isArray(report.fields.warnings) ? report.fields.warnings as string[] : [];
  return { ...report, note: `${report.note} Warning: ${warnings.join(" ")}`, fields: { ...report.fields, warnings: [...others, ...warnings] } };
}

type PrgSource = { location: "host" | "device"; bytes?: Buffer; loadAddress?: number; header?: Buffer };

async function readPrgBytes(file: string): Promise<Buffer> {
  const bytes = await readHostFile(file, { maxBytes: MAX_UPLOAD_PRG_BYTES + 1 });
  if (bytes.length < 2 || bytes.length > MAX_UPLOAD_PRG_BYTES) {
    throw new ToolValidationError(
      `PRG file must be 2 to ${MAX_UPLOAD_PRG_BYTES} bytes (load address plus at most 64 KiB); ${file} is ${bytes.length} bytes.`,
      { path: "$.path" },
    );
  }
  return bytes;
}

// Decides where the PRG comes from. Host files are read and validated here, so
// nothing reaches the device when the path or size is unacceptable.
async function resolvePrgSource(
  parsed: { path: string; location?: string },
  ctx: ToolExecutionContext,
): Promise<PrgSource> {
  const requested = parsed.location ?? "auto";
  const isVice = ctx.platform.id === "vice";
  if (isVice || requested === "host") await refuseOtherThanPrg(parsed.path, "$.path");
  if (isVice) {
    if (requested === "device") {
      throw new ToolValidationError("location \"device\" is not available on VICE; PRG paths are host paths there.", { path: "$.location" });
    }
    const peeked = await peekHostPrg(parsed.path);
    return { location: "host", ...(peeked ? { header: peeked, loadAddress: peeked.readUInt16LE(0) } : {}) };
  }
  if (requested !== "host") return { location: "device" };
  const bytes = await readPrgBytes(parsed.path);
  return { location: "host", bytes, header: bytes, loadAddress: bytes.readUInt16LE(0) };
}

/**
 * On Ultimate hardware a path without `location` is a device path. When the device rejects it but
 * the path names a PRG on this host (inside the allowed roots), say how to upload it instead.
 */
function hostLocationHint(parsed: { path: string; location?: string }, source: PrgSource, ctx: ToolExecutionContext): string {
  if (parsed.location !== undefined || source.location !== "device" || ctx.platform.id === "vice") return "";
  try {
    const resolved = resolveHostPath(parsed.path, { purpose: "read" });
    if (!fs.statSync(resolved).isFile()) return "";
  } catch {
    return "";
  }
  return ` (${parsed.path} was used as a path on the Ultimate device, but it is a file on this host; pass location: "host" to upload it)`;
}

type SymbolSource = { symbols?: Map<string, number>; project?: Awaited<ReturnType<typeof projectOfPrg>> };

/**
 * Labels and segments that belong to the PRG: those of `symbolsFile`, and for the output of `c64_project build` the
 * segments of its manifest and, without a `symbolsFile`, its label file. Read before the program starts, so that a bad
 * file leaves the machine and the registered labels as they are.
 */
async function readProgramSymbols(parsed: { path: string; symbolsFile?: string }, source: PrgSource): Promise<SymbolSource> {
  const project = source.location === "host" ? await projectOfPrg(parsed.path) : undefined;
  const symbols = parsed.symbolsFile ? await readSymbolsFile(parsed.symbolsFile) : project?.labels;
  return { ...(symbols ? { symbols } : {}), ...(project ? { project } : {}) };
}

function registerProgramSymbols(source: SymbolSource, ctx: ToolExecutionContext, clearWithoutFile: boolean) {
  const report = applySymbols(source.symbols, ctx, clearWithoutFile);
  if (source.project) setProgramSegments(source.project.segments);
  return report;
}

/** Keeps the bytes of a PRG that was just started, so that c64_debug can start it again from them. */
function registerStartedPrg({ header }: PrgSource) {
  if (!header || header.length < 3) return;
  const load = header.readUInt16LE(0);
  const entry = prgEntryAddress(header);
  if (load === BASIC_LOAD_ADDRESS && entry === load) return; // a BASIC program without SYS
  const bytes = header.subarray(2, 2 + 0x10000 - load);
  // Packed programs and C programs use the memory of their start-up code for something else afterwards.
  if (entry >= load && entry < load + bytes.length) setProgramImage({ address: load, bytes, entry, reusesStart: true });
}

const executeLoadPrg = locked(async (rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
  try {
    const parsed = prgFileArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Loading PRG file", { path: parsed.path });

    const source = await resolvePrgSource(parsed, ctx);
    const newSymbols = await readProgramSymbols(parsed, source);

    await cancelGeneratedSidPlayback(ctx.client);
    const result = source.bytes ? await ctx.client.loadPrg(source.bytes) : await ctx.client.loadPrgFile(parsed.path);
    if (!result.success) {
      throw new ToolExecutionError(`C64 backend reported failure while loading PRG${hostLocationHint(parsed, source, ctx)}`, {
        details: extractFailureDetails(result.details),
      });
    }

    const symbolReport = withRangeWarning(registerProgramSymbols(newSymbols, ctx, false), source);
    const addresses = source.header ? prgAddresses(source.header) : undefined;
    const rangeNote = addresses ? ` Load range ${addresses.load}-${addresses.end}.` : "";

    const data = {
      kind: "load_prg" as const,
      format: "prg" as const,
      path: parsed.path,
      entryAddress: null as number | null,
      resources: ["c64://guide/bootstrap"],
      location: source.location,
      ...(source.loadAddress !== undefined ? { loadAddress: source.loadAddress } : {}),
      ...(addresses ? { addresses } : {}),
      ...symbolReport.fields,
    };
    const base = textResult(`PRG ${parsed.path} loaded into memory.${rangeNote}${symbolReport.note}`, {
      success: true,
      path: parsed.path,
      entryAddress: null,
      details: toRecord(result.details) ?? null,
      location: source.location,
      ...(source.loadAddress !== undefined ? { loadAddress: source.loadAddress } : {}),
      ...(addresses ? { addresses } : {}),
      ...symbolReport.fields,
    }, { covers: START_COVERS });
    return { ...base, structuredContent: { type: "json", data } };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
});

type PrgObservation = { note: string; fields: Record<string, unknown> };

/** Observes a PRG that was just started. A PRG at $0801 is entered with RUN; VICE enters any other with SYS, an Ultimate does not start it. */
async function observePrg(
  source: PrgSource, probe: StartProbe, startDetails: unknown, ctx: ToolExecutionContext,
): Promise<PrgObservation | { failure: ToolRunResult }> {
  const header = source.header;
  const load = source.loadAddress;
  const program = header && load !== undefined ? { address: load, bytes: header.subarray(2) } : undefined;
  const restarted = await wasRestarted(ctx.client, ctx.logger, probe, startDetails);
  if (load !== undefined && load !== BASIC_LOAD_ADDRESS) {
    const runWithoutBasic = ctx.platform.id !== "vice";
    const outcome = await pollForProgramOutcome("ASM", ctx.client, ctx.logger, undefined, program, undefined, { restarted, runWithoutBasic }) as AsmPollResult;
    if (runWithoutBasic && outcome.status === "unconfirmed") {
      return { failure: toolErrorResult(new ToolExecutionError(
        `The PRG was loaded, but it was probably not started: the Ultimate types RUN, which starts a program at $0801 and not one at ${hexAddress(load)}, and the program showed no output. Use load_prg, then type SYS with the entry address, or begin the PRG with a BASIC SYS line at $0801`,
        { details: { undecided: true, execution: "unconfirmed", loadCheck: outcome.loadCheck, ...(outcome.screen !== undefined ? { screen: outcome.screen } : {}) } },
      )) };
    }
    const failure = asmVerificationError("The PRG", outcome, ctx);
    return failure ? { failure } : { note: `it was seen to run (verified)${modifiedNote(outcome).replace(/\.$/, "").replace(/^ /, "; ")}`, fields: { verified: true, loadCheck: outcome.loadCheck } };
  }
  // The file on the device is not read, so its PRG may be machine code behind a SYS line.
  const machineCode = header === undefined || prgEntryAddress(header) !== load;
  const outcome = await pollForProgramOutcome("BASIC", ctx.client, ctx.logger, undefined, program, undefined, { restarted, machineCode }) as BasicPollResult;
  if (outcome.status === "error") return { failure: basicVerificationError("PRG", { ...outcome, message: outcome.text ?? outcome.message }, ctx) };
  const screen = outcome.screen ? { screen: outcome.screen } : {};
  if (outcome.finished === false) {
    const observedMs = outcome.observedMs ?? 0;
    return { note: `no BASIC error appeared and it was still running after ${observedMs} ms`, fields: { verified: false, running: true, observedMs, ...screen } };
  }
  if (header === undefined && await basicTextIsEmpty(ctx)) {
    return { failure: toolErrorResult(new ToolExecutionError(
      "The PRG was probably not started: RUN was typed, but there is no program at $0801, where RUN looks for it. The PRG loads at another address; use load_prg, then type SYS with its entry address",
      { details: { undecided: true, execution: "unconfirmed", ...screen } },
    )) };
  }
  return { note: "it ended at READY. without a BASIC error (verified)", fields: { verified: true, ...screen } };
}

const BASIC_LOAD_ADDRESS = 0x0801;

/** True when the first BASIC line has a zero link, as after a reset without a program at $0801. */
async function basicTextIsEmpty(ctx: ToolExecutionContext): Promise<boolean> {
  try {
    const link = await ctx.client.readMemoryRaw(BASIC_LOAD_ADDRESS, 2);
    return link.length === 2 && link[0] === 0 && link[1] === 0;
  } catch (error) {
    ctx.logger.debug("Unable to read the start of the BASIC text", { error });
    return false;
  }
}

/**
 * Checks the arguments and the host files of run_prg before a machine profile is applied, because a profile can reset the
 * machine. `args` still holds `machine`, so that the message for an unknown argument names it as well.
 */
export async function checkRunPrg(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<void> {
  const parsed = runPrgWithMachineSchema.parse(stripOperationDiscriminator(args));
  if (parsed.machine === undefined) return;
  const source = await resolvePrgSource(parsed, ctx);
  if (source.location === "host" && !source.header) await readPrgBytes(parsed.path);
  await readProgramSymbols(parsed, source);
}

const executeRunPrg = locked(async (rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
  try {
    const parsed = runPrgArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Running PRG file", { path: parsed.path });

    // Validate and parse the symbols file before touching the registered
    // symbols, and replace them only after the PRG has started. A bad path or a
    // failed run then leaves the previous symbol table as it was.
    const source = await resolvePrgSource(parsed, ctx);
    const newSymbols = await readProgramSymbols(parsed, source);

    await cancelGeneratedSidPlayback(ctx.client);
    const probe = parsed.verify === true ? await prepareStart(ctx.client, ctx.logger, ctx.platform?.id) : {};
    const result = source.bytes ? await ctx.client.runPrg(source.bytes) : await ctx.client.runPrgFile(parsed.path);
    if (!result.success) {
      throw new ToolExecutionError(`C64 backend reported failure while running PRG${hostLocationHint(parsed, source, ctx)}`, {
        details: extractFailureDetails(result.details),
      });
    }

    const symbolReport = withRangeWarning(registerProgramSymbols(newSymbols, ctx, true), source);
    registerStartedPrg(source);
    let observed: PrgObservation | undefined;
    let halt = await cpuHalt(ctx);
    if (parsed.verify === true && !halt) {
      const outcome = await observePrg(source, probe, result.details, ctx);
      const decided = !("failure" in outcome) && outcome.fields.verified === true;
      halt = await cpuHalt(ctx); // a stopped program shows no progress
      if (decided && !halt?.jammed) halt = undefined;
      if (!halt && "failure" in outcome) return outcome.failure;
      if (!("failure" in outcome)) observed = outcome;
    }
    if (halt) {
      if (halt.jammed) return jamError(`PRG ${parsed.path}`, halt);
      observed = { note: halt.note, fields: { ...(parsed.verify === true ? { verified: false } : {}), ...halt.fields } };
    }
    const addresses = source.header ? prgAddresses(source.header) : undefined;
    const rangeNote = addresses ? ` Load range ${addresses.load}-${addresses.end}.` : "";

    const data = {
      kind: "run_prg" as const,
      format: "prg" as const,
      path: parsed.path,
      entryAddress: null as number | null,
      resources: ["c64://guide/bootstrap"],
      location: source.location,
      ...(source.loadAddress !== undefined ? { loadAddress: source.loadAddress } : {}),
      ...(addresses ? { addresses } : {}),
      ...symbolReport.fields,
      ...observed?.fields,
    };
    const base = textResult(`PRG ${parsed.path} loaded and started; ${observed?.note ?? "its outcome was not observed, pass verify:true to check it"}.${rangeNote}${symbolReport.note}`, {
      success: true,
      path: parsed.path,
      entryAddress: null,
      details: toRecord(result.details) ?? null,
      location: source.location,
      ...(source.loadAddress !== undefined ? { loadAddress: source.loadAddress } : {}),
      ...(addresses ? { addresses } : {}),
      ...symbolReport.fields,
      ...observed?.fields,
    }, { covers: START_COVERS });
    return { ...base, structuredContent: { type: "json", data } };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
});

const executeRunCrt = locked(async (rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> => {
  try {
    const parsed = crtFileArgsSchema.parse(rawArgs ?? {});
    const vice = (ctx.platform?.id ?? getPlatformStatus().id) === "vice";
    const location = parsed.location === "host" || vice ? "host" : "device";
    ctx.logger.info("Running CRT file", { path: parsed.path, location });
    // A host file is read and size-checked here, so nothing reaches the device when the path is unacceptable.
    const hostBytes = location === "host" ? await readHostFile(parsed.path) : undefined;
    if (hostBytes && hostBytes.length === 0) {
      throw new ToolValidationError(`CRT file is empty: ${parsed.path}`, { path: "$.path" });
    }
    const symbols = parsed.symbolsFile ? await readSymbolsFile(parsed.symbolsFile) : undefined;
    const result = hostBytes ? await ctx.client.runCrt(hostBytes) : await ctx.client.runCrtFile(parsed.path);
    if (!result.success) {
      throw new ToolExecutionError("C64 backend reported failure while running CRT", {
        details: extractFailureDetails(result.details),
      });
    }
    const labels = applySymbols(symbols, ctx, true); // labels belong to one program
    const warning = hookInRom(symbols);

    const data = {
      kind: "run_crt" as const,
      format: "crt" as const,
      path: parsed.path,
      entryAddress: null as number | null,
      resources: ["c64://guide/bootstrap"],
      location,
    };
    const base = textResult(`CRT ${parsed.path}${hostBytes && !vice ? ` (${hostBytes.length} bytes uploaded from the host)` : ""} started.${vice ? " It stays attached until the next program start, disk mount or reset. The machine resets first: wait for its picture (wait_for_text, wait_until) before you read the screen." : ""}${labels.note}${warning ? ` ${warning}` : ""}`, {
      success: true,
      path: parsed.path,
      location,
      entryAddress: null,
      details: toRecord(result.details) ?? null,
      ...labels.fields,
    }, { covers: START_COVERS });
    return { ...base, structuredContent: { type: "json", data } };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
});

export const programOperationHandlers: OperationHandlerMap<ProgramOperationMap> = {
  load_prg: async (args, ctx) => executeLoadPrg(stripOperationDiscriminator(args), ctx),
  run_prg: async (args, ctx) => executeRunPrg(stripOperationDiscriminator(args), ctx),
  run_crt: async (args, ctx) => executeRunCrt(stripOperationDiscriminator(args), ctx),
  upload_run_basic: async (args, ctx) => executeUploadRunBasic(stripOperationDiscriminator(args), ctx),
  upload_run_asm: async (args, ctx) => executeUploadRunAsm(stripOperationDiscriminator(args), ctx),
};

export const programRunnersModule = defineToolModule({
  domain: "programs",
  summary: "Program uploaders, runners, and compilation workflows for BASIC, assembly, and PRG files.",
  resources: [
    "c64://guide/bootstrap",
    "c64://basic/spec",
    "c64://assembly/6510-spec",
  ],
  prompts: ["basic-program", "assembly-program"],
  defaultTags: ["programs", "execution"],
  workflowHints: [
    "Choose BASIC or assembly uploaders based on the language you just generated for the user.",
    "Prefer PRG or CRT runners when the user supplies an Ultimate filesystem path instead of source text.",
  ],
  tools: [
    {
      name: "upload_run_basic",
      description: "Upload a BASIC program to the C64 and execute it immediately. Refer to c64://basic/spec for syntax and device I/O.",
      summary: "Uploads Commodore BASIC v2 source and runs it via Ultimate 64 firmware.",
      inputSchema: uploadBasicArgsSchema.jsonSchema,
      relatedResources: ["c64://basic/spec", "c64://basic/pitfalls", "c64://guide/bootstrap"],
      relatedPrompts: ["basic-program"],
      tags: ["basic", "execution"],
      prerequisites: ["read_screen"],
      examples: [
        {
          name: "Hello loop",
          description: "Print HELLO in a loop",
          arguments: { program: "10 PRINT \"HELLO\"\n20 GOTO 10" },
        },
      ],
      workflowHints: [
        "Invoke right after you generate BASIC source so it runs on the C64 without extra user steps.",
        "Ensure the program includes line numbers and uppercase keywords before calling the tool.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeUploadRunBasic(args, ctx);
      },
    },
    {
      name: "upload_run_asm",
      description: "Assemble 6502/6510 source code, upload the PRG, and run it immediately. See c64://assembly/6510-spec.",
      summary: "Compiles assembly to a PRG and executes it on the C64 via Ultimate 64 firmware.",
      inputSchema: uploadAsmArgsSchema.jsonSchema,
      relatedResources: ["c64://assembly/6510-spec", "c64://guide/bootstrap"],
      relatedPrompts: ["assembly-program"],
      tags: ["assembly", "execution"],
      prerequisites: ["read_screen"],
      examples: [
        {
          name: "Set screen char",
          description: "Write 1 to $0400 then RTS",
          arguments: { program: "start: lda #$01\n sta $0400\n rts" },
        },
      ],
      workflowHints: [
        "Use when the user requests to run new 6502 code; surface any assembler diagnostics in your reply.",
        "Mention the entry routine or important addresses after execution so the user can continue debugging.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeUploadRunAsm(args, ctx);
      },
    },
    {
      name: "load_prg",
      description: "Load a PRG into C64 memory without executing it.",
      summary: "Instructs the Ultimate firmware to transfer a PRG into memory without RUN.",
      inputSchema: prgFileArgsSchema.jsonSchema,
      relatedResources: ["c64://guide/bootstrap"],
      tags: ["programs", "file"],
      prerequisites: ["drives_list"],
      examples: [
        {
          name: "Load PRG from USB",
          description: "Load without running",
          arguments: { path: "//USB0/demo.prg" },
        },
      ],
      workflowHints: [
        "Stage PRG files without running when the user wants to inspect memory first.",
        "Confirm the Ultimate filesystem path (e.g. //USB0/demo.prg) is accessible before invoking.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeLoadPrg(args, ctx);
      },
    },
    {
      name: "run_prg",
      description: "Run a PRG located on the Ultimate filesystem without uploading source.",
      summary: "Loads and executes a PRG file residing on attached storage.",
      inputSchema: runPrgArgsSchema.jsonSchema,
      relatedResources: ["c64://guide/bootstrap"],
      tags: ["programs", "execution", "file"],
      workflowHints: [
        "Call when the user provides a PRG path and expects immediate execution without compiling.",
        "Mention that firmware issues a RUN so the user knows the machine state changed.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      prerequisites: ["drives_list"],
      examples: [
        {
          name: "Run PRG from USB",
          description: "Load and RUN",
          arguments: { path: "//USB0/demo.prg" },
        },
      ],
      async execute(args, ctx) {
        return executeRunPrg(args, ctx);
      },
    },
    {
      name: "run_crt",
      description: "Run a cartridge image.",
      summary: "Starts a CRT file: from Ultimate storage or uploaded from the host, or from a host path on VICE.",
      inputSchema: crtFileArgsSchema.jsonSchema,
      relatedResources: ["c64://guide/bootstrap"],
      tags: ["programs", "cartridge"],
      workflowHints: [
        "Use for cartridge images and remind the user that the machine will reset into the CRT.",
        "Suggest capturing the screen afterwards if they need to verify the cartridge booted.",
      ],
      prerequisites: ["drives_list"],
      examples: [
        {
          name: "Start CRT",
          description: "Mount and run game.crt",
          arguments: { path: "//USB0/game.crt" },
        },
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeRunCrt(args, ctx);
      },
    },
  ],
});
