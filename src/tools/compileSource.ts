/** Compiles one BASIC or assembly source file of this host with the tokenizer and assembler of upload_run_basic and upload_run_asm. */
import path from "node:path";
import { sourceKind } from "../sourceText.js";
import { ToolValidationError } from "./errors.js";
import { assembleSource } from "./sourceAssembly.js";
import { assemblyFailure, readProgramSource, sourceNotes } from "./programRunners.js";
import { prgEntryAddress } from "./translation/assembler.js";
import { basicToPrgDetailed } from "./translation/basicTokenizer.js";

export interface CompiledSource {
  readonly prg: Buffer;
  readonly warnings: readonly string[];
  /** Assembly: address of the first instruction. */
  readonly entry?: number;
  /** Address for SYS, when RUN does not start the program. */
  readonly sys?: number;
}

const BASIC_START = 0x0801;

/** The PRG of a source file, or undefined when the file is no source that these two compile. `bytes` is its content. */
export async function compileSource(file: string, bytes: Uint8Array, signal?: AbortSignal): Promise<CompiledSource | undefined> {
  const kind = sourceKind(file, bytes);
  if (!kind) return undefined;
  const { text, fileName } = await readProgramSource({ path: file });
  const name = path.basename(file);
  if (kind === "basic") {
    const { prg, replacedLines, mixedCaseLines } = basic(name, text);
    const note = sourceNotes(replacedLines, mixedCaseLines).note.trim();
    return { prg, warnings: note ? [`${name}: ${note}`] : [] };
  }
  const result = await assembleSource(text, { fileName: fileName!, ...(signal ? { signal } : {}) });
  if (!result.ok || !result.prg) throw assemblyFailure(result);
  const prg = Buffer.from(result.prg);
  const entry = result.entryAddress!;
  const startsWithRun = prg.readUInt16LE(0) === BASIC_START && prgEntryAddress(prg) !== BASIC_START;
  return {
    prg,
    warnings: [
      ...(result.note ? [`${name}: ${result.note}`] : []),
      ...result.diagnostics.map(({ file: at, line, message }) => `${path.basename(at)}:${line}: ${message}`),
    ],
    entry,
    ...(startsWithRun ? {} : { sys: entry }),
  };
}

/** The tokenizer names the line; with several sources in one call the message also needs the file. */
function basic(name: string, text: string): ReturnType<typeof basicToPrgDetailed> {
  try {
    return basicToPrgDetailed(text);
  } catch (error) {
    if (!(error instanceof ToolValidationError)) throw error;
    throw new ToolValidationError(`${name}: ${error.message}`, { path: "$.files", ...(error.details ? { details: error.details } : {}), cause: error });
  }
}
