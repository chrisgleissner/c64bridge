/**
 * The assembler of the `6502-toolkit` package with additions that are made in the source text before it is assembled:
 * `<>` and `><` mean "not equal" (ca65, 64tass and ACME; the toolkit reads `a <> b` as `a < (>b)`), the anonymous labels
 * `+` and `-` of 64tass and ACME, and `.null` and `.weak` ... `.endweak` of 64tass. Line numbers stay the same, and the texts of the results are those
 * of the original source.
 */
import {
  AssemblyError,
  assembleWithDiagnostics as toolkitDiagnostics,
  assemblyToPrgDetailed as toolkitDetailed,
  type AssembleOptions,
  type AssembleWithDiagnosticsOptions,
  type AssemblyResult,
  type DiagnosticsResult,
} from "6502-toolkit/assembler";

import { SymbolTable } from "./symbolRegistry.js";

export * from "6502-toolkit/assembler";

type SourceLocation = AssemblyError["location"];

const BLOCK_OPEN = /^\s*(?:[A-Za-z_.][\w.]*:?\s+)*\.(?:macro|mac|repeat|rept)\b/i;
const BLOCK_CLOSE = /^\s*(?:[A-Za-z_.][\w.]*:\s*)*\.(?:endmacro|endmac|endm|endrepeat|endrep|endrept)\b/i;
const INCLUDE = /^\s*(?:[A-Za-z_.][\w.]*:\s*)*(?:\.?include\b|!source\b|!src\b)/i;
const LOCAL_LABEL = /^\s*\.[\w.]+:/m;
const DEFINITION = /^(\s*)(\++|-+)(?=\s|$)/;
const REFERENCE = /^((?:\S+:\s*)*\s*(?:[A-Za-z_.][\w.]*:?\s+)?[A-Za-z]{3}\s+)(\++|-+)(\s*)$/;
/** `name = value`, `name .equ value` and `.equ name, value`. */
const EQUATE = /^\s*(?:([A-Za-z_][\w.]*)\s*(?:=|\.equ\b)|\.equ\s+([A-Za-z_][\w.]*)\s*,)(.+)$/i;
/** `*` where a value stands is the program counter; behind a value it multiplies. */
const PROGRAM_COUNTER = /(?:^|[-+*\/%(<>&|^~,=!])\s*\*/;
const WEAK_OPEN = /^\s*\.weak\s*$/i;
const WEAK_CLOSE = /^\s*\.endweak\s*$/i;
const NULL_TEXT = /^((?:[A-Za-z_.][\w.]*:?\s+|\s+)*)\.null(\s+\S.*?)(\s*)$/i;

/** Answer to the screen-code directives of 64tass and ca65. */
const SCREEN_CODES = 'use !scr "text" for screen codes, in lower case for the default character set';
/** A block directive of ACME that is refused, and the lines that fail only because of it: the closing brace and `+name` calls of a macro. */
const REFUSED_BLOCK = /^\s*!\w+.*\{\s*$/;
const REFUSED_MACRO = /^\s*!macro\b/i;
const MACRO_CALL = /^\s*(?:[A-Za-z_.][\w.]*:?\s+)?\+[A-Za-z_]/;

const SUPPORTED_LIST = /; supported: \.org.*?(?= \(a local label|$)/s;

/** Splits a source line into its code and its comment, with every string blanked out in `bare`, which has the length of `code`. */
function splitLine(line: string): { code: string; bare: string; comment: string } {
  let bare = "";
  let quote: string | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote) {
      if (char === "\\" && index + 1 < line.length) { bare += "__"; index += 1; continue; }
      if (char === quote) quote = undefined;
      bare += "_";
    } else if (char === '"' || char === "'") {
      quote = char;
      bare += "_";
    } else if (char === ";" || (char === "/" && line[index + 1] === "/")) {
      return { code: line.slice(0, index), bare, comment: line.slice(index) };
    } else bare += char;
  }
  return { code: line, bare, comment: "" };
}

/** Rewrites the sources of one assembly and turns the texts of its results back into those of the original. */
class SourceRewriter {
  private count = 0;
  private readonly labels = new Map<string, { sign: string; line: number }>();
  /** Changed lines by `file:line`; a file that is included twice has two versions of a line. */
  private readonly changed = new Map<string, Array<{ from: string; to: string }>>();

  /** Names defined with `=`, with the text of their value. */
  private readonly equates = new Map<string, string>();

  rewrite(source: string, file: string): string {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    const result = this.weakDefinitions(this.anonymousLabels(lines)).map((line, index) => {
      const rewritten = this.rewriteLine(line);
      if (rewritten !== lines[index]) {
        const key = `${file}:${index + 1}`;
        this.changed.set(key, [...(this.changed.get(key) ?? []), { from: lines[index]!, to: rewritten }]);
      }
      return rewritten;
    });
    return result.join("\n");
  }

  /**
   * A definition between `.weak` and `.endweak` is a default: it is left out when the sources read so far (the whole main
   * source and the files included before) define the name with `=`. A `.weak` without its end stays and is an error.
   */
  private weakDefinitions(lines: readonly string[]): string[] {
    const out = [...lines];
    const bares = lines.map((line) => splitLine(line).bare);
    if (!bares.some((bare) => WEAK_OPEN.test(bare))) return out;
    const weak = new Set<number>();
    for (let open = bares.findIndex((bare) => WEAK_OPEN.test(bare)); open >= 0;) {
      const length = bares.slice(open).findIndex((bare) => WEAK_CLOSE.test(bare));
      if (length < 0) break;
      for (let line = open; line <= open + length; line += 1) weak.add(line);
      out[open] = "";
      out[open + length] = "";
      const next = bares.slice(open + length).findIndex((bare) => WEAK_OPEN.test(bare));
      open = next < 0 ? -1 : open + length + next;
    }
    const defined = new Set(this.equates.keys());
    for (const [line, bare] of bares.entries()) {
      const name = weak.has(line) ? undefined : EQUATE.exec(bare);
      if (name) defined.add((name[1] ?? name[2])!);
    }
    for (const line of weak) {
      const name = EQUATE.exec(bares[line]!);
      if (name && defined.has((name[1] ?? name[2])!)) out[line] = "";
    }
    return out;
  }

  private rewriteLine(line: string): string {
    const { code, bare, comment } = splitLine(line);
    const equate = EQUATE.exec(bare);
    if (equate) this.equates.set((equate[1] ?? equate[2])!, equate[3]!);
    let text = code;
    for (const match of bare.matchAll(/<>|></g)) text = `${text.slice(0, match.index)}!=${text.slice(match.index + 2)}`;
    const terminated = /\.null\b/i.test(bare) ? NULL_TEXT.exec(text) : null;
    if (terminated) text = `${terminated[1]}.text${terminated[2]}, 0${terminated[3]}`;
    return text + comment;
  }

  /**
   * Gives every anonymous label outside a macro or repeat body a name and puts the names into the branches and jumps to it.
   * In 64tass `--` is the second `-` before; in ACME it is a label written `--`, which a source shows by defining one.
   * A reference that needs a label from another file, or from beyond an include, stays as it is and is an error.
   */
  private anonymousLabels(lines: readonly string[]): string[] {
    const parts = lines.map(splitLine);
    if (!parts.some(({ bare }) => DEFINITION.test(bare))) return [...lines];
    const prefix = parts.some(({ bare }) => LOCAL_LABEL.test(bare)) ? "." : "";
    const definitions: Array<{ line: number; signs: string; name: string }> = [];
    const includes: number[] = [];
    const inBlock: boolean[] = [];
    let depth = 0;
    for (const [line, { bare }] of parts.entries()) {
      if (BLOCK_CLOSE.test(bare)) depth = Math.max(0, depth - 1);
      else if (BLOCK_OPEN.test(bare)) depth += 1;
      inBlock.push(depth > 0);
      if (depth > 0) continue;
      if (INCLUDE.test(bare)) includes.push(line);
      const signs = DEFINITION.exec(bare)?.[2];
      if (!signs) continue;
      const name = `${prefix}anon__${(this.count += 1)}`;
      definitions.push({ line, signs, name });
      this.labels.set(name, { sign: signs, line: line + 1 });
    }
    const acme = definitions.some(({ signs }) => signs.length > 1);
    const names = new Map(definitions.map(({ line, name }) => [line, name]));
    const find = (line: number, signs: string): string | undefined => {
      const back = signs[0] === "-";
      const candidates = definitions.filter((d) => (acme ? d.signs === signs : d.signs === signs[0]) && (back ? d.line <= line : d.line > line));
      const distance = acme ? 1 : signs.length;
      const found = back ? candidates[candidates.length - distance] : candidates[distance - 1];
      if (!found) return undefined;
      const [from, to] = back ? [found.line, line] : [line, found.line];
      return includes.some((include) => include > from && include < to) ? undefined : found.name;
    };
    return parts.map(({ code, comment }, line) => {
      if (inBlock[line]) return lines[line]!;
      const name = names.get(line);
      const named = name ? code.replace(DEFINITION, `$1${name}:`) : code;
      const reference = REFERENCE.exec(named);
      const target = reference && find(line, reference[2]!);
      return (target ? `${reference[1]}${target}${reference[3]}` : named) + comment;
    });
  }

  /** The original text of a line; `text` may be trimmed. */
  original(file: string, line: number, text: string): string {
    const known = this.changed.get(`${file}:${line}`);
    const exact = known?.find(({ to }) => to === text);
    return exact?.from ?? known?.find(({ to }) => to.trim() === text)?.from.trim() ?? text;
  }

  message(text: string): string {
    return text
      .replace(/"?\.?anon__\d+"?/g, (name) => {
        const label = this.labels.get(name.replace(/"/g, ""));
        return label ? `the anonymous label ${label.sign} of line ${label.line}` : name;
      })
      .replace(/Anonymous labels \(\+ and -, as in 64tass and ACME\) are not supported/, "An anonymous label (+ or -) needs its counterpart in the same file, outside macro and repeat bodies")
      .replace(".text/.ascii ;", ".text/.ascii/.null ;")
      .replace("name = value ;", "name = value ; .weak defaults .endweak ;")
      .replace(/(unsupported directive \.(?:enc|scrcode));(.*?)(?: \(a local label needs a trailing ":"\))?$/s, `$1 (${SCREEN_CODES});$2`);
  }

  isGenerated(name: string): boolean { return this.labels.has(name); }

  error(error: AssemblyError): AssemblyError {
    const { location } = error;
    const where: SourceLocation = { ...location, text: this.original(location.file, location.line, location.text) };
    const result = new AssemblyError(this.message(error.detail), where);
    if (error.suggestions) result.suggestions = error.suggestions;
    result.fatal = error.fatal;
    return result;
  }

  /** A value made of numbers and other constants only; one that contains a label or `*` is a place in the program. */
  private isConstant(name: string, seen: readonly string[] = []): boolean {
    const value = this.equates.get(name);
    if (value === undefined || seen.includes(name) || PROGRAM_COUNTER.test(value)) return false;
    const names = value.replace(/\$[0-9a-f]+|\b0x[0-9a-f]+/gi, "0").match(/[A-Za-z_][\w.]*/g) ?? [];
    return names.every((part) => /^_+$/.test(part) || this.isConstant(part, [...seen, name]));
  }

  symbols(symbols: ReadonlyMap<string, number>): SymbolTable {
    const table = new SymbolTable();
    for (const [name, address] of symbols) {
      if (this.isGenerated(name)) continue;
      table.set(name, address);
      if (this.isConstant(name)) table.constants.add(name);
    }
    return table;
  }
}

function prepare<T extends AssembleOptions>(source: string, options: T | undefined): { rewriter: SourceRewriter; text: string; options: T } {
  const rewriter = new SourceRewriter();
  const text = rewriter.rewrite(source, options?.fileName ?? "(input)");
  const include = options?.resolveInclude;
  return {
    rewriter, text,
    options: {
      ...options,
      ...(include ? {
        resolveInclude: (requested: string, from: string) => {
          const resolved = include(requested, from);
          if (typeof resolved === "string") return rewriter.rewrite(resolved, requested);
          return { ...resolved, contents: rewriter.rewrite(resolved.contents, resolved.fileName ?? requested) };
        },
      } : {}),
    } as T,
  };
}

const LOOSE_LABEL = /^(.*:\d+): "([^"]+)" in column 0 is taken as a label without a colon/;

/** The entry label and data labels are often referred to by nothing: one warning names all labels without a colon. */
function mergeLooseLabels(warnings: readonly string[]): string[] {
  const loose = warnings.filter((warning) => LOOSE_LABEL.test(warning));
  if (loose.length < 2) return [...warnings];
  const names = loose.slice(0, 20).map((warning) => { const [, at, name] = LOOSE_LABEL.exec(warning)!; return `${name} (line ${at!.slice(at!.lastIndexOf(":") + 1)})`; });
  const merged = `${loose.length} names in column 0 are taken as labels without a colon, and nothing refers to them: ${names.join(", ")}${loose.length > 20 ? ", ..." : ""}. If one is a misspelt instruction, that instruction is missing; a colon behind a name silences this`;
  return warnings.filter((warning) => warning === loose[0] || !loose.includes(warning)).map((warning) => (warning === loose[0] ? merged : warning));
}

/** Assembles and throws the first AssemblyError. */
export function assemblyToPrgDetailed(source: string, options?: AssembleOptions): AssemblyResult {
  const { rewriter, text, options: prepared } = prepare(source, options);
  try {
    const result = toolkitDetailed(text, prepared);
    return { ...result, symbols: rewriter.symbols(result.symbols), warnings: mergeLooseLabels(result.warnings.map((warning) => rewriter.message(warning))) };
  } catch (error) {
    throw error instanceof AssemblyError ? rewriter.error(error) : error;
  }
}

export function assemblyToPrg(source: string, options?: AssembleOptions): Uint8Array {
  return assemblyToPrgDetailed(source, options).prg;
}

/** The lines of diagnostics, with the file where it is not that of the first one. */
function linesOf(diagnostics: ReadonlyArray<{ readonly file: string; readonly line: number }>): string {
  const lines = diagnostics.slice(0, 20).map(({ file, line }) => (file === diagnostics[0]!.file ? `${line}` : `${file}:${line}`));
  return `lines ${lines.join(", ")}${diagnostics.length > 20 ? ", ..." : ""}`;
}

const LATE_ZERO_PAGE = /^([A-Z]{3}) operand (\$[0-9A-F]+) is in zero page but is assembled as absolute /;

/** One warning for all uses of a zero-page name that is defined after them. */
function mergeLateZeroPage<T extends { readonly file: string; readonly line: number; readonly message: string; readonly text: string }>(diagnostics: readonly T[]): T[] {
  const byName = new Map<string, T[]>();
  for (const diagnostic of diagnostics) {
    const [, mnemonic, address] = LATE_ZERO_PAGE.exec(diagnostic.message) ?? [];
    if (!mnemonic) continue;
    const name = new RegExp(`\\b${mnemonic}\\s+([A-Za-z_.][\\w.]*)`, "i").exec(diagnostic.text)?.[1] ?? address!;
    byName.set(name, [...(byName.get(name) ?? []), diagnostic]);
  }
  const merged = new Map<T, T | undefined>();
  for (const [name, uses] of byName) {
    if (uses.length === 1) continue;
    uses.forEach((use) => merged.set(use, undefined));
    merged.set(uses[0]!, { ...uses[0]!, message: `${name}: ${uses.length} zero-page operands are assembled as absolute, with 3 bytes instead of 2 and one cycle more (${linesOf(uses)}); define ${name} before its first use` });
  }
  return diagnostics.flatMap((diagnostic) => (merged.has(diagnostic) ? merged.get(diagnostic) ?? [] : [diagnostic]));
}

const PAGE_CROSSING = / crosses a page: a taken branch costs 4 cycles instead of 3$/;

/** Most sources have some branches that cross a page, and only timed code depends on them: one warning names all of them. */
function mergePageCrossings<T extends { readonly file: string; readonly line: number; readonly severity: string; readonly message: string }>(diagnostics: readonly T[]): T[] {
  const crossing = diagnostics.filter(({ severity, message }) => severity === "warning" && PAGE_CROSSING.test(message));
  const first = crossing[0];
  if (!first || crossing.length === 1) return [...diagnostics];
  const message = `${crossing.length} branches cross a page: a taken branch costs 4 cycles instead of 3, which matters in timed code only (${linesOf(crossing)})`;
  return diagnostics.filter((entry) => entry === first || !crossing.includes(entry)).map((entry) => (entry === first ? { ...entry, message } : entry));
}

const LOST_IF = /^\s*(?:[A-Za-z_.][\w.]*:\s*)*\.if(?:n?def)?\b/i;

/** An `.if` whose condition cannot be read opens no block, so its `.else` and `.endif` fail as well: these errors are left out. */
function withoutLostIfs<T extends { readonly severity: string; readonly message: string; readonly text: string }>(diagnostics: readonly T[]): T[] {
  let lost = 0;
  return diagnostics.filter(({ severity, message, text }) => {
    if (severity !== "error") return true;
    // Only a condition that cannot be parsed has these messages; after one that cannot be evaluated the block is open.
    if (LOST_IF.test(text) && /^(?:Unexpected|Expected) /.test(message)) lost += 1;
    const part = /^\.(\w+) without a matching \.if$/.exec(message)?.[1];
    if (!part || lost === 0) return true;
    if (part === "endif") lost -= 1;
    return false;
  });
}

/** Assembles and collects all errors. The list of supported directives is only in the first message that needs it. */
export function assembleWithDiagnostics(source: string, options?: AssembleWithDiagnosticsOptions): DiagnosticsResult {
  const { rewriter, text, options: prepared } = prepare(source, options);
  const result = toolkitDiagnostics(text, prepared);
  let listed = false;
  const refused = result.diagnostics.filter(({ message, text: line }) => message.startsWith("unsupported directive") && REFUSED_BLOCK.test(line));
  const refusedMacro = refused.some(({ text: line }) => REFUSED_MACRO.test(line));
  const causes = result.diagnostics.filter((diagnostic) => {
    const line = splitLine(rewriter.original(diagnostic.file, diagnostic.line, diagnostic.text)).code;
    return !(diagnostic.severity === "error" && ((refused.length > 0 && line.trim() === "}") || (refusedMacro && MACRO_CALL.test(line))));
  });
  const diagnostics = causes.map((diagnostic) => {
    let message = rewriter.message(diagnostic.message);
    if (SUPPORTED_LIST.test(message)) {
      if (listed) message = message.replace(SUPPORTED_LIST, "");
      listed = true;
    }
    return { ...diagnostic, message, text: rewriter.original(diagnostic.file, diagnostic.line, diagnostic.text) };
  });
  return {
    ...result,
    diagnostics: mergeLateZeroPage(mergePageCrossings(withoutLostIfs(diagnostics))),
    ...(result.symbols ? { symbols: rewriter.symbols(result.symbols) } : {}),
    listing: result.listing.map((entry) => ({
      ...entry,
      text: rewriter.original(entry.file, entry.line, entry.text),
      // A name with a leading dot is a local label for the cycle analysis, which does not begin a new routine.
      ...(entry.labels ? { labels: entry.labels.map((label) => (rewriter.isGenerated(label) ? ".anonymous" : label)) } : {}),
    })),
  };
}
