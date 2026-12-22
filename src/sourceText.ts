/** Recognises a BASIC, assembly or C source in place of machine code. */
import path from "node:path";

const BASIC_FILE = /\.bas$/i;
const ASSEMBLY_FILE = /\.(?:asm|s|a|a65|s65)$/i;
const C_FILE = /\.(?:c|h|cpp)$/i;
const OTHER_SOURCE = /\.inc$/i;
/** A file without the name of a source is a source only when it has at least this many characters and nothing but ASCII text. */
const MIN_TEXT_BYTES = 16;
/** Bytes at the start of a file that decide. */
export const SOURCE_PROBE_BYTES = 256;

/** Whether a source text is only the name of a source file, which belongs into another argument. */
export const isSourceFileName = (text: string): boolean => /^\S+\.(?:bas|asm|s|a|a65|s65|inc)$/i.test(text.trim());

const isText = (bytes: Uint8Array, last: number): boolean => bytes.every((byte) => (byte >= 0x20 && byte !== 0x7f && byte <= last) || byte === 9 || byte === 10 || byte === 13);

/** "basic" or "assembly" when the name says so and the bytes are text; a tokenized program may have the name of a source. */
export function sourceKind(file: string, bytes: Uint8Array): "basic" | "assembly" | undefined {
  const kind = BASIC_FILE.test(file) ? "basic" : ASSEMBLY_FILE.test(file) ? "assembly" : undefined;
  return kind && isText(bytes.subarray(0, SOURCE_PROBE_BYTES), 0xff) ? kind : undefined;
}

/** What to do with a file that is source text and not machine code, or undefined when it is not text. `start` holds its first bytes. */
export function sourceAdvice(file: string, start: Uint8Array): string | undefined {
  const bytes = start.subarray(0, SOURCE_PROBE_BYTES);
  const named = BASIC_FILE.test(file) || ASSEMBLY_FILE.test(file) || C_FILE.test(file) || OTHER_SOURCE.test(file);
  if (bytes.length === 0 || !(named ? isText(bytes, 0xff) : bytes.length >= MIN_TEXT_BYTES && isText(bytes, 0x7e))) return undefined;
  if (C_FILE.test(file)) return "Build it with c64_project.";
  const basic = BASIC_FILE.test(file) || (!ASSEMBLY_FILE.test(file) && /^\s*\d+\s*[A-Z?]/i.test(Buffer.from(bytes).toString("latin1")));
  return `Run it with c64_program ${basic ? "upload_run_basic" : "upload_run_asm"} with this path, or write it to a .prg or .d64 file with c64_disk build_image${path.extname(file) ? "" : ` (file name ending in ${basic ? ".bas" : ".asm"})`}.`;
}
