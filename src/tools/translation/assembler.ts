/**
 * The assembler of the `6502-toolkit` package with additions that are made in the source text before it is assembled:
 * `<>` and `><` mean "not equal" (ca65, 64tass and ACME; the toolkit reads `a <> b` as `a < (>b)`), the anonymous labels
 * `+` and `-` of 64tass and ACME, and from 64tass `.null`, `.weak` ... `.endweak`, `.virtual` ... `.endv` with variables, `?` for
 * memory without a value, and `.cpu` for the 6502. Line numbers stay the same, and the texts of the results are those of the original source.
 * What else a source for 64tass needs is left to 64tass itself; see `src/tools/sourceAssembly.ts`.
 */
import {
  AssemblyError,
  assembleWithDiagnostics as toolkitDiagnostics,
  assemblyToPrgDetailed as toolkitDetailed,
  type AssembleOptions,
  type AssembleWithDiagnosticsOptions,
  type AssemblyResult,
  type AssemblyDiagnostic,
  type DiagnosticsResult,
  type ListingEntry,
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
const LABEL = "[A-Za-z_][\\w.]*";
const VIRTUAL_OPEN = new RegExp(`^\\s*(?:${LABEL}:?\\s+)?\\.virtual\\b(.*)$`, "i");
const VIRTUAL_CLOSE = /^\s*\.(?:endv|endvirtual)\s*$/i;
/** A line with nothing but a name, a directive, or both. */
const NAMED_DIRECTIVE = new RegExp(`^(\\s*)(?:(${LABEL}):?(?=\\s|$))?\\s*(?:\\.(\\w+)\\b\\s*(.*?))?\\s*$`);
/** Bytes per value of the data directives. */
const VALUE_BYTES = new Map(Object.entries({ byte: 1, char: 1, word: 2, sint: 2, addr: 2, rta: 2, long: 3, lint: 3, dword: 4, dint: 4 }));
const ONLY_UNKNOWN = /^\?(?:\s*,\s*\?)*$/;
const FILL_UNKNOWN = /^(.+?)\s*,\s*\?$/;
const RESERVED_DATA = new RegExp(`^(\\s*(?:${LABEL}:?\\s+)?)\\.(\\w+)(\\s+)(\\S.*?)(\\s*)$`);
const OWN_CPU = /^\s*\.cpu\s+["'](?:6502i?|6510|default)["']\s*$/i;
/** In a source that uses `?`, a fill or an alignment without a value reserves memory as well. */
const WITHOUT_VALUE = new RegExp(`^\\s*(?:${LABEL}:?\\s+)?\\.(?:fill|align|res)\\s+[^,]+$`, "i");

const CONDITIONAL_ERROR = /^\s*\.(cerror|cwarn)\s+(.*)$/i;
/** `(+)` where a value stands is the next anonymous label. */
const LABEL_VALUE = /\((\++|-+)\)/g;
/** Here the parentheses are those of an indirect address. */
const BEHIND_INSTRUCTION = /^\s*(?:[A-Za-z_.][\w.]*:?\s+)?[A-Za-z]{3}\s+$/;
/** The number of a SYS line: `format("%d", start)`. */
const DECIMAL_TEXT = /\bformat\(\s*"%d"\s*,\s*([A-Za-z_][\w.]*)\s*\)/gi;

/** Position of the first comma that separates two values, or the length of the text. */
function firstComma(bare: string): number {
  let depth = 0;
  for (let index = 0; index < bare.length; index += 1) {
    if (bare[index] === "(") depth += 1;
    else if (bare[index] === ")") depth -= 1;
    else if (bare[index] === "," && depth === 0) return index;
  }
  return bare.length;
}

const COMPARISON = /^(?:==|!=|<>|><|<=|>=|<(?!<)|>(?!>))/;
/** Operators and signs that separate values without being a comparison, and those that are part of a value. */
const LOGICAL = /^(?:&&|\|\||[,?:=])/;
const INNER = /^(?:<<|>>|[-+*\/%~!#])/;

interface BitOperand { readonly from: number; readonly to: number; readonly bit: string; readonly comparison: string; readonly text: string }

/**
 * Operands of comparisons with a bit operator that is not in parentheses, such as `* & $ff != 0`. 64tass applies the bit operator
 * first, this assembler the comparison. `bare` is an expression with blanked strings.
 */
function bitOperands(bare: string, offset = 0): BitOperand[] {
  const found: BitOperand[] = [];
  const parts: Array<{ from: number; to: number; bit: string; end: string }> = [];
  let from = 0;
  let bit = "";
  let isValue = false;
  const close = (to: number, end: string) => { parts.push({ from, to, bit, end }); from = to + end.length; bit = ""; isValue = false; };
  for (let index = 0; index < bare.length;) {
    const rest = bare.slice(index);
    if (/^[([]/.test(rest)) {
      let depth = 0;
      let to = index;
      do { if (/[([]/.test(bare[to]!)) depth += 1; else if (/[)\]]/.test(bare[to]!)) depth -= 1; to += 1; } while (depth > 0 && to < bare.length);
      found.push(...bitOperands(bare.slice(index + 1, to - 1), offset + index + 1));
      isValue = true;
      index = to;
      continue;
    }
    const logical = LOGICAL.exec(rest)?.[0];
    const comparison = isValue ? COMPARISON.exec(rest)?.[0] : undefined;
    const end = comparison ?? (/^==/.test(rest) ? undefined : logical);
    if (end !== undefined) { close(index, end); index += end.length; continue; }
    if (isValue && /^[&|^]/.test(rest)) { bit ||= rest[0]!; isValue = false; index += 1; continue; }
    const inner = INNER.exec(rest)?.[0];
    if (inner && (isValue || inner !== "*")) { isValue = false; index += inner.length; continue; }
    // A name, a number, `*` as the program counter, or a sign in front of a value such as < and >.
    const word = /^(?:[\w.$@]+|\*)/.exec(rest)?.[0];
    if (word) isValue = true;
    index += word?.length ?? 1;
  }
  close(bare.length, "");
  parts.forEach((part, index) => {
    if (part.bit === "") return;
    const isLeft = COMPARISON.test(part.end);
    const before = parts[index - 1];
    if (!isLeft && !(before && COMPARISON.test(before.end))) return;
    const [first, last] = isLeft ? [part, parts[index + 1]!] : [before!, part];
    const blank = bare.slice(part.from, part.to);
    found.push({
      from: offset + part.from + blank.length - blank.trimStart().length, to: offset + part.from + blank.trimEnd().length,
      bit: part.bit, comparison: isLeft ? part.end : before!.end, text: bare.slice(first.from, last.to).trim(),
    });
  });
  return found;
}

/** The expression with parentheses around such operands, so that it has the meaning of 64tass. */
function inTassOrder(code: string, bare: string): string {
  const signs = bitOperands(bare).flatMap(({ from, to }) => [{ at: from, sign: "(" }, { at: to, sign: ")" }]).sort((a, b) => b.at - a.at || (a.sign === "(" ? -1 : 1));
  return signs.reduce((text, { at, sign }) => text.slice(0, at) + sign + text.slice(at), code);
}

/** The operands of a line: behind the label, and behind the instruction, the directive or the `=`. */
const OPERANDS = new RegExp(`^(\\s*(?:${LABEL}\\s*=(?!=)|(?:${LABEL}:?\\s+)?(?:\\.\\w+|[a-z]{3})\\s))(.*)$`, "i");

/** The expression with `address` in place of `*` as the program counter. */
function withCounter(expression: string, address: string): string {
  return expression.replace(new RegExp(PROGRAM_COUNTER, "g"), (found) => `${found.slice(0, -1)}(${address})`);
}

/** The number of values that a list of numbers and names has, or undefined for anything that can stand for several bytes. */
const valueCount = (values: string): number | undefined => (values === "" || /["'()[\]{}]/.test(values) ? undefined : values.split(",").length);

/** The size of the memory that a directive of a `.virtual` block takes, as an expression. */
function reservedSize(directive: string, values: string): string | undefined {
  const name = directive.toLowerCase();
  const width = VALUE_BYTES.get(name);
  if (width !== undefined) { const count = valueCount(values); return count === undefined ? undefined : String(width * count); }
  if (name !== "fill" && name !== "res" && name !== "ds") return undefined;
  const count = values.split(",")[0]!.trim();
  return count === "" || count === "?" || /["'(]/.test(count) !== /["'()]/.test(values) ? undefined : count;
}

/** A block directive of ACME that is refused, and the lines that fail only because of it: the closing brace and `+name` calls of a macro. */
const REFUSED_BLOCK = /^\s*!\w+.*\{\s*$/;
const REFUSED_MACRO = /^\s*!macro\b/i;
const MACRO_CALL = /^\s*(?:[A-Za-z_.][\w.]*:?\s+)?\+[A-Za-z_]/;

const RESERVED_WARNING = ".res space next to the emitted bytes adds";

const SUPPORTED_LIST = /; supported: \.org.*?(?= \(a local label| \(lines |$)/s;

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

/** How many macro and repeat bodies are open behind a line. */
function depthAfter(depth: number, bare: string): number {
  if (BLOCK_CLOSE.test(bare)) return Math.max(0, depth - 1);
  return BLOCK_OPEN.test(bare) ? depth + 1 : depth;
}

/** Rewrites the sources of one assembly and turns the texts of its results back into those of the original. */
class SourceRewriter {
  private count = 0;
  private readonly labels = new Map<string, { sign: string; line: number }>();
  /** Changed lines by `file:line`; a file that is included twice has two versions of a line. */
  private readonly changed = new Map<string, Array<{ from: string; to: string }>>();

  /** Names of a `.virtual` block. They are written as `name = address`, and they are places all the same. */
  private readonly places = new Set<string>();
  /** Reasons for the `.virtual` blocks that stay as they are, by `file:line`. */
  private readonly refused = new Map<string, string>();
  /** Conditions of the source that must be 0, under the name of the equate that holds the value. */
  private readonly conditions = new Map<string, AssemblyDiagnostic>();
  private readonly decimals: Array<{ name: string; check: AssemblyDiagnostic }> = [];
  /** The source uses `?` or `.virtual`, so memory without a value at an end of the program is no part of the PRG, as in 64tass. */
  unknownMemory = false;

  /** Expressions that assemblers read differently, by `file:line`; a file can be read more than once. */
  readonly unclear = new Map<string, AssemblyDiagnostic>();

  /** Names defined with `=`, with the text of their value. */
  private readonly equates = new Map<string, string>();

  rewrite(source: string, file: string): string {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    let depth = 0;
    const result = this.weakDefinitions(this.anonymousLabels(this.virtualBlocks(lines, file))).map((line, index) => {
      const original = lines[index]!;
      depth = depthAfter(depth, splitLine(original).bare);
      const rewritten = this.rewriteLine(depth > 0 ? line : this.condition(line, file, index + 1, original), file, index + 1, original);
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

  /** Writes `.cerror condition, message` as an equate, whose value is read after the assembly. */
  private condition(line: string, file: string, number: number, original: string): string {
    const { code, bare } = splitLine(line);
    const found = CONDITIONAL_ERROR.exec(bare);
    if (!found) return line;
    const from = bare.length - found[2]!.length;
    const comma = from + firstComma(found[2]!);
    const said = code.slice(comma + 1).trim();
    const message = `${original.trim().split(/\s/)[0]}: ${/^"[^"]*"$/.test(said) ? said.slice(1, -1) : said || code.slice(from, comma).trim()}`;
    // Only 64tass has these directives.
    return this.checked(inTassOrder(code.slice(from, comma), bare.slice(from, comma)), { severity: found[1]!.toLowerCase() === "cerror" ? "error" : "warning", message, file, line: number, text: original });
  }

  private checked(condition: string, check: AssemblyDiagnostic): string {
    const name = `cond__${(this.count += 1)}`;
    this.conditions.set(name, check);
    return `${name} = (${condition})`;
  }

  /** What the conditions of the source found, by the values of the symbols. */
  failedConditions(symbols: ReadonlyMap<string, number> = new Map()): AssemblyDiagnostic[] {
    const failed = [...this.conditions].filter(([name]) => (symbols.get(name) ?? 0) !== 0).map(([, check]) => check);
    const isLong = (value: number | undefined) => value !== undefined && (value < 1000 || value > 9999);
    return [...failed, ...this.decimals.filter(({ name }) => isLong(symbols.get(name))).map(({ check }) => check)];
  }

  /** Writes the variables of `.virtual address` ... `.endv` as `name = address + offset`. */
  private virtualBlocks(lines: readonly string[], file: string): string[] {
    const bares = lines.map((line) => splitLine(line).bare);
    if (!bares.some((bare) => VIRTUAL_OPEN.test(bare))) return [...lines];
    const out = [...lines];
    for (let open = 0; open < lines.length; open += 1) {
      const opening = VIRTUAL_OPEN.exec(bares[open]!);
      if (!opening) continue;
      this.unknownMemory = true;
      const length = bares.slice(open).findIndex((bare) => VIRTUAL_CLOSE.test(bare));
      const block = length < 0 ? { reason: ".virtual has no .endv" } : this.variables(lines.slice(open + 1, open + length), bares.slice(open + 1, open + length), `(${opening[1]!.trim() || "*"})`, open + 2);
      // The lines of a block that stays give no errors of their own.
      for (let line = open + 1; line < (length < 0 ? lines.length : open + length + 1); line += 1) out[line] = "";
      if ("reason" in block) this.refused.set(`${file}:${open + 1}`, block.reason);
      else {
        out[open] = "";
        block.definitions.forEach((definition, index) => { out[open + 1 + index] = definition; });
      }
      open = length < 0 ? lines.length : open + length;
    }
    return out;
  }

  private variables(lines: readonly string[], bares: readonly string[], base: string, firstLine: number): { definitions: string[] } | { reason: string } {
    const definitions: string[] = [];
    const names: string[] = [];
    let known = 0;
    let sizes = "";
    for (const [index, bare] of bares.entries()) {
      const counter = `${base}+${known}${sizes}`;
      if (EQUATE.test(bare)) { definitions.push(withCounter(bare, counter)); continue; }
      if (CONDITIONAL_ERROR.test(bare)) {
        const from = bare.length - CONDITIONAL_ERROR.exec(bare)![2]!.length;
        const { code } = splitLine(lines[index]!);
        const comma = from + firstComma(bare.slice(from));
        definitions.push(bare.slice(0, from) + withCounter(bare.slice(from, comma), counter) + code.slice(comma));
        continue;
      }
      const [, indent = "", name, directive, values = ""] = NAMED_DIRECTIVE.exec(bare) ?? ["", "", undefined, undefined];
      const isInstruction = indent !== "" && directive === undefined && /^[a-z]{3}$/i.test(name ?? "");
      const size = directive === undefined ? "0" : reservedSize(directive, values);
      if ((bare.trim() !== "" && name === undefined && directive === undefined) || isInstruction || size === undefined) {
        return { reason: `.virtual with "${bare.trim()}" in line ${firstLine + index} is not supported: write only variables into it, such as "name .byte ?", ".word ?" or ".fill n"` };
      }
      definitions.push(name === undefined ? "" : `${name} = ${counter}`);
      if (name !== undefined) names.push(name);
      if (/^\d+$/.test(size)) known += Number(size); else sizes += `+(${size})`;
    }
    for (const name of names) this.places.add(name);
    return { definitions };
  }

  /** `format("%d", start)` as the four digits of the number. `failedConditions` reports a number that has fewer or more. */
  private decimalTexts(code: string, file: string, line: number, original: string): string {
    return code.replace(DECIMAL_TEXT, (written, name: string) => {
      this.decimals.push({ name, check: { severity: "error", message: `${written} is supported for numbers of four digits only; write the digits as text`, file, line, text: original } });
      return ["1000", "100", "10", "1"].map((unit, index) => (index === 0 ? `48+${name}/1000` : `48+${name}/${unit}-${name}/${unit}0*10`)).join(", ");
    });
  }

  /** `.byte ?`, `.word ?, ?` and `.fill n, ?` as `.res`. */
  private reserved(code: string, bare: string): string {
    const data = bare.includes("?") ? RESERVED_DATA.exec(code) : null;
    if (!data) return code;
    const [, label = "", directive = "", gap = "", values = "", end = ""] = data;
    const width = VALUE_BYTES.get(directive.toLowerCase());
    const size = width !== undefined && ONLY_UNKNOWN.test(values) ? String(width * values.split(",").length)
      : directive.toLowerCase() === "fill" ? FILL_UNKNOWN.exec(values)?.[1] : undefined;
    if (size === undefined) return code;
    this.unknownMemory = true;
    return `${label}.res${gap}${size}${end}`;
  }

  /** The program without the memory that has no value at its two ends. */
  trimmed(prg: Uint8Array, listing: readonly ListingEntry[]): Uint8Array {
    if (!this.unknownMemory || prg.length <= 2) return prg;
    const written = listing.filter((entry) => entry.byteCount > 0 && !WITHOUT_VALUE.test(splitLine(this.original(entry.file, entry.line, entry.text)).code));
    if (written.length === 0) return new Uint8Array(0);
    const load = prg[0]! | (prg[1]! << 8);
    const start = written.reduce((low, { address }) => Math.min(low, address), 0x10000);
    const end = written.reduce((high, { address, byteCount }) => Math.max(high, address + byteCount), 0);
    return Uint8Array.from([start & 0xff, start >> 8, ...prg.subarray(2 + start - load, 2 + end - load)]);
  }

  /** Without the warning about reserved memory that the program does not contain. */
  warnings(warnings: readonly string[]): string[] {
    return warnings.filter((warning) => !(this.unknownMemory && warning.includes(RESERVED_WARNING)));
  }

  private rewriteLine(line: string, file: string, number: number, original: string): string {
    const { code: written, bare, comment } = splitLine(line);
    if (OWN_CPU.test(written)) return comment;
    const [, , operands] = OPERANDS.exec(splitLine(original).bare) ?? [];
    const [unclear] = operands === undefined || CONDITIONAL_ERROR.test(original) ? [] : bitOperands(operands);
    if (unclear) {
      const message = `assemblers read "${unclear.text}" differently: here ${unclear.comparison} comes before ${unclear.bit}, in 64tass ${unclear.bit} comes before ${unclear.comparison}. Write parentheses`;
      this.unclear.set(`${file}:${number}`, { severity: "warning", file, line: number, message, text: original });
    }
    const code = this.reserved(written, bare);
    const equate = EQUATE.exec(bare);
    if (equate) this.equates.set((equate[1] ?? equate[2])!, equate[3]!);
    let text = code;
    for (const match of bare.matchAll(/<>|></g)) text = `${text.slice(0, match.index)}!=${text.slice(match.index + 2)}`;
    const terminated = /\.null\b/i.test(bare) ? NULL_TEXT.exec(text) : null;
    if (terminated) text = `${terminated[1]}.text${terminated[2]}, 0${terminated[3]}`;
    return this.decimalTexts(text, file, number, original) + comment;
  }

  /**
   * Gives every anonymous label outside a macro or repeat body a name and puts the names into the branches and jumps to it.
   * In 64tass `--` is the second `-` before; in ACME it is a label written `--`, which a source shows by defining one.
   * A reference that needs a label from another file, or from beyond an include, stays as it is and is an error.
   */
  private anonymousLabels(lines: readonly string[]): string[] {
    const parts = lines.map(splitLine);
    if (!parts.some(({ bare }) => DEFINITION.test(bare))) return [...lines];
    const values = (code: string, bare: string, line: number) => [...bare.matchAll(LABEL_VALUE)].reverse().reduce((text, { index, 0: written, 1: signs }) => {
      const name = find(line, signs!);
      if (!name) return text;
      const isMode = BEHIND_INSTRUCTION.test(bare.slice(0, index));
      return text.slice(0, index) + (isMode ? `(${name})` : name) + text.slice(index + written.length);
    }, code);
    const prefix = parts.some(({ bare }) => LOCAL_LABEL.test(bare)) ? "." : "";
    const definitions: Array<{ line: number; signs: string; name: string }> = [];
    const includes: number[] = [];
    const inBlock: boolean[] = [];
    let depth = 0;
    for (const [line, { bare }] of parts.entries()) {
      depth = depthAfter(depth, bare);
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
    return parts.map(({ code: written, bare, comment }, line) => {
      if (inBlock[line]) return lines[line]!;
      const name = names.get(line);
      const code = values(written, bare, line);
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
      .replace("name = value ;", "name = value ; .weak defaults .endweak ; .virtual address, variables, .endv ;")
      .replace(".res/.ds ;", ".res/.ds, .byte ? ;")
      .replace(/(unsupported directive \.(?:enc|scrcode));(.*?)(?: \(a local label needs a trailing ":"\))?$/s, `$1 (${SCREEN_CODES});$2`);
  }

  refusal(file: string, line: number): string | undefined { return this.refused.get(`${file}:${line}`); }

  isCondition(name: string): boolean { return this.conditions.has(name); }

  isGenerated(name: string): boolean { return this.labels.has(name) || this.conditions.has(name); }

  error(error: AssemblyError): AssemblyError {
    const { location } = error;
    const where: SourceLocation = { ...location, text: this.original(location.file, location.line, location.text) };
    const result = new AssemblyError(this.refusal(location.file, location.line) ?? this.message(error.detail), where);
    if (error.suggestions) result.suggestions = error.suggestions;
    result.fatal = error.fatal;
    return result;
  }

  /** A value made of numbers and other constants only; one that contains a label or `*` is a place in the program. */
  private isConstant(name: string, seen: readonly string[] = []): boolean {
    const value = this.equates.get(name);
    if (value === undefined || this.places.has(name) || seen.includes(name) || PROGRAM_COUNTER.test(value)) return false;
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
  let result: AssemblyResult;
  try {
    result = toolkitDetailed(text, prepared);
  } catch (error) {
    throw error instanceof AssemblyError ? rewriter.error(error) : error;
  }
  const conditions = rewriter.failedConditions(result.symbols);
  const failed = conditions.find(({ severity }) => severity === "error");
  if (failed) throw new AssemblyError(failed.message, failed);
  const warnings = [
    ...[...conditions, ...rewriter.unclear.values()].map(({ file, line, message }) => `${file}:${line}: ${message}`),
    ...mergeLooseLabels(rewriter.warnings(result.warnings).map((warning) => rewriter.message(warning))),
  ];
  const prg = rewriter.unknownMemory ? rewriter.trimmed(result.prg, toolkitDiagnostics(text, prepared).listing) : result.prg;
  return { ...result, prg, symbols: rewriter.symbols(result.symbols), warnings };
}

export function assemblyToPrg(source: string, options?: AssembleOptions): Uint8Array {
  return assemblyToPrgDetailed(source, options).prg;
}

/** The lines of diagnostics, with the file where it is not that of the first one. */
function linesOf(diagnostics: ReadonlyArray<{ readonly file: string; readonly line: number }>, most = 20): string {
  const lines = diagnostics.slice(0, most).map(({ file, line }) => (file === diagnostics[0]!.file ? `${line}` : `${file}:${line}`));
  return `lines ${lines.join(", ")}${diagnostics.length > most ? ", ..." : ""}`;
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

/** Features of other assemblers that sources use often, by the code of the line, with what to write instead. */
const FEATURES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\.(?:s?function|endf|endfunction|return)\b/i, "write a macro, or the values themselves"],
  [/\.(?:b?for|b?while|next|endfor|endwhile|breakc?|continuec?)\b/i, "repeat with .rept n ... .endrept, which has no counter, or write the lines out"],
  [/:=|\.\.=|\.var\b/i, "a name has one value: name = value"],
  [/\.(?:block|bend|endblock|proc|pend|endproc|namespace|endnamespace|endn)\b/i, "give every label a name of its own"],
  [/\.(?:d?struct|d?union|ends|endstruct|endu|endunion)\b/i, "define each field with name = address, or in .virtual address ... .endv"],
  [/\.(?:cerror|cwarn|error|warn)\b/i, "leave the check out"],
  [/\.(?:logical|here|endlogical)\b/i, "assemble the part that runs elsewhere as a source of its own"],
  [/^\s*(?:[A-Za-z_]\w*:?\s+)?g(?:eq|ne|cc|cs|pl|mi|vc|vs|lt|ge)\s/i, "write the branch, for example bne for gne, or jmp"],
  [/\bformat\s*\(/i, 'write the text itself, for example .text "2061"'],
  [/\?/, "put ? into a line of its own, such as .byte ? or .fill n, ?"],
  [/\.(?:encode|cdef|tdef|edef)\b/i, SCREEN_CODES],
  [/\[/, "write the values with .byte or .word"],
];
const FEATURE_NAME = /\.\.=|:=|\.[a-z]\w*|\bg[a-z]{2}\b|format|\?|\[/i;
/** The end of a block, which is no use of its own. */
const FEATURE_END = /\.(?:next|end\w*|bend|pend|ends|here)\b/i;
/** Errors that a missing feature causes in other lines: names that it would have defined, and the ends of its blocks. */
const CONSEQUENCE = /^Undefined symbol|calls a macro that is not defined|without a matching|^Unknown instruction|already defined|^Duplicate/i;

/** Directives of 64tass that this assembler refuses with its general message. */
const TASS_DIRECTIVE = /^unsupported directive \.(?:enc|char|sint|addr|rta|long|lint|dword|dint|ptext|shiftl?|d?section|send|page|endp|switch|case|default|endswitch|comment|endc|seed|option|proff|pron|hidemac|showmac|alignblk|alignind|alignpageind)\b/;

/** Whether an assembly failed because the source uses features of 64tass that this assembler lacks. */
export function lacksFeature(diagnostics: ReadonlyArray<{ readonly severity: string; readonly message: string }>): boolean {
  return diagnostics.some(({ severity, message }) => severity === "error" && (/^\S.* is not supported here; |^\.virtual /.test(message) || TASS_DIRECTIVE.test(message)));
}

/** The result of an assembly for the operations that take a source, from whichever assembler accepted it. */
export interface AssembledSource extends DiagnosticsResult {
  readonly assembler: "builtin" | "64tass";
  /** Which assembler was used and how, or what is missing, in one sentence. */
  readonly note?: string;
}

/** The feature that a line needs and the assembler lacks. */
function missingFeature(code: string): { feature: string; instead: string } | undefined {
  for (const [pattern, instead] of FEATURES) {
    const found = pattern.exec(code)?.[0];
    if (found) return { feature: FEATURE_NAME.exec(found)?.[0] ?? found.trim(), instead };
  }
  return undefined;
}

/** 64tass gives a name that begins with an underscore a new meaning behind each label; here it is one name. */
const LOCAL_TWICE = /^Symbol "_\w*" changed value/;
const LOCAL_ERROR = /^Symbol "_\w*" changed value|^Branch target out of range/;
const FOREIGN_FEATURES = 3;
/** Lines that one error names. */
const MOST_LINES = 5;

const LEFT_OUT = /; \d+ other errors? that can follow from this (?:is|are) left out/;

interface Problem { readonly severity: string; readonly file: string; readonly line: number; readonly message: string; readonly text: string }

/** One error for each missing feature and for each mistake that several lines share, and none for what follows from a missing feature. */
function mergeErrors<T extends Problem>(diagnostics: readonly T[], refused: (diagnostic: T) => boolean): T[] {
  const groups = new Map<string, { first: T; lines: T[]; feature: boolean }>();
  let last: { first: T } | undefined;
  const isLocalTwice = diagnostics.some(({ severity, message }) => severity === "error" && LOCAL_TWICE.test(message));
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity !== "error") continue;
    const { bare } = splitLine(diagnostic.text);
    const isOwn = refused(diagnostic) || (CONSEQUENCE.test(diagnostic.message) && !diagnostic.message.startsWith("Unknown instruction")) || /^\s*!/.test(bare);
    const missing = isOwn ? undefined : isLocalTwice && LOCAL_ERROR.test(diagnostic.message)
      ? { feature: "A local label that begins with _", instead: "give every label a name of its own" } : missingFeature(bare);
    const message = missing ? `${missing.feature} is not supported here; ${missing.instead}` : diagnostic.message;
    const key = missing ? missing.instead : message;
    const group = groups.get(key) ?? { first: { ...diagnostic, message }, lines: [], feature: missing !== undefined || refused(diagnostic) };
    if (group.lines.length === 0 || !missing || !FEATURE_END.test(bare)) group.lines.push(diagnostic);
    groups.set(key, group);
    if (group.feature) last = group;
  }
  const all = [...groups.values()];
  // With so many missing features the source is written for another assembler, and every other error can come from that.
  const isForeign = all.filter(({ feature }) => feature).length >= FOREIGN_FEATURES;
  const leftOut = last ? all.filter(({ first, feature }) => !feature && (isForeign ? !first.message.startsWith("unsupported directive") : CONSEQUENCE.test(first.message))) : [];
  const shown = new Map(all.filter((group) => !leftOut.includes(group)).map((group) => {
    const lines = group.lines.length > 1 ? ` (${linesOf(group.lines, MOST_LINES)})` : "";
    const note = group === last && leftOut.length > 0 ? `; ${leftOut.length} other ${leftOut.length === 1 ? "error" : "errors"} that can follow from this ${leftOut.length === 1 ? "is" : "are"} left out` : "";
    return [group.lines[0]!, { ...group.first, message: `${group.first.message}${lines}${note}` }];
  }));
  return diagnostics.flatMap((diagnostic) => (diagnostic.severity !== "error" ? [diagnostic] : shown.get(diagnostic) ?? []));
}

const DEFAULT_MAX_ERRORS = 50;
/** Errors that are collected before those with one cause are put together. */
const COLLECTED_ERRORS = 500;

/** Assembles and collects all errors. The list of supported directives is only in the first message that needs it. */
export function assembleWithDiagnostics(source: string, options?: AssembleWithDiagnosticsOptions): DiagnosticsResult {
  const { rewriter, text, options: prepared } = prepare(source, options);
  const maxErrors = options?.maxErrors ?? DEFAULT_MAX_ERRORS;
  const result = toolkitDiagnostics(text, { ...prepared, maxErrors: Math.max(maxErrors, COLLECTED_ERRORS) });
  const refused = result.diagnostics.filter(({ message, text: line }) => message.startsWith("unsupported directive") && REFUSED_BLOCK.test(line));
  const refusedMacro = refused.some(({ text: line }) => REFUSED_MACRO.test(line));
  const causes = result.diagnostics.filter((diagnostic) => {
    const line = splitLine(rewriter.original(diagnostic.file, diagnostic.line, diagnostic.text)).code;
    return !(diagnostic.severity === "error" && ((refused.length > 0 && line.trim() === "}") || (refusedMacro && MACRO_CALL.test(line))));
  });
  const diagnostics = causes.map((diagnostic) => {
    const message = (diagnostic.severity === "error" ? rewriter.refusal(diagnostic.file, diagnostic.line) : undefined) ?? rewriter.message(diagnostic.message);
    return { ...diagnostic, message, text: rewriter.original(diagnostic.file, diagnostic.line, diagnostic.text) };
  });
  // The addresses of a program with errors are not those of the program.
  const conditions = result.ok ? rewriter.failedConditions(result.symbols) : [];
  const ok = result.ok && !conditions.some(({ severity }) => severity === "error");
  const merged = [...conditions, ...rewriter.unclear.values(), ...mergeErrors(withoutLostIfs(diagnostics), ({ file, line }) => rewriter.refusal(file, line) !== undefined)];
  let listed = false;
  const once = merged.map((diagnostic) => {
    if (!SUPPORTED_LIST.test(diagnostic.message)) return diagnostic;
    if (!listed && !diagnostic.message.includes(SCREEN_CODES)) { listed = true; return diagnostic; }
    return { ...diagnostic, message: diagnostic.message.replace(SUPPORTED_LIST, "") };
  });
  const surplus = new Set(once.filter(({ severity }) => severity === "error").slice(maxErrors));
  // A missing feature leaves names unused, and the warnings about them would hide it.
  const isForeign = once.some(({ message }) => LEFT_OUT.test(message));
  const shown = once.filter((diagnostic) => !surplus.has(diagnostic) && !(isForeign && diagnostic.severity === "warning") && !(rewriter.unknownMemory && diagnostic.message.includes(RESERVED_WARNING)));
  return {
    ...result,
    ok,
    truncated: result.truncated || surplus.size > 0,
    prg: ok && result.prg ? rewriter.trimmed(result.prg, result.listing) : undefined,
    diagnostics: mergeLateZeroPage(mergePageCrossings(shown)),
    ...(result.symbols ? { symbols: rewriter.symbols(result.symbols) } : {}),
    listing: !ok ? [] : result.listing.filter(({ labels, byteCount }) => byteCount > 0 || !labels?.some((label) => rewriter.isCondition(label))).map((entry) => ({
      ...entry,
      text: rewriter.original(entry.file, entry.line, entry.text),
      // A name with a leading dot is a local label for the cycle analysis, which does not begin a new routine.
      ...(entry.labels ? { labels: entry.labels.map((label) => (rewriter.isGenerated(label) ? ".anonymous" : label)) } : {}),
    })),
  };
}
