/**
 * Checkpoint conditions. VICE gives all operators the same precedence (`A == 0 && X >= 3` means
 * `((A == 0) && X) >= 3`), reads bare numbers as hexadecimal and does not know the program's labels.
 * The expression is therefore parsed here and sent with full parentheses and `$` numbers.
 */
import { ToolValidationError } from "../tools/errors.js";

export const CONDITION_SYNTAX = "registers A X Y SP PC FL RL (raster line) CY (cycle in line); numbers $1F, 0x1F, %101, decimal; labels (their address); @label, @$D020 or @ram:label (the byte there; banks cpu ram rom io cart); + - * / & | == != < <= > >= && || and ( )";

const REGISTERS = new Set(["A", "X", "Y", "SP", "PC", "FL", "RL", "CY"]);
const BANKS = new Set(["cpu", "ram", "rom", "io", "cart", "default"]);
const PRECEDENCE: ReadonlyArray<ReadonlySet<string>> = [
  new Set(["||"]), new Set(["&&"]), new Set(["==", "!=", "<", "<=", ">", ">="]), new Set(["|"]), new Set(["&"]), new Set(["+", "-"]), new Set(["*", "/"]),
];
const TOKEN = /\s*(?:(\$[0-9a-f]+|0x[0-9a-f]+|%[01]+|\d+(?![\w.]))|(@)(?:([a-z]+):)?|(\.?[a-z_][\w.]*)|(\|\||&&|[=!<>]=|[-+*/&|<>()]))/iy;

interface Token {
  readonly kind: "number" | "memory" | "name" | "operator" | "end";
  readonly text: string;
}

function tokenize(source: string, fail: (why: string) => never): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  const text = source.trimEnd();
  while (TOKEN.lastIndex < text.length) {
    const from = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match) fail(`"${text.slice(from).trim().slice(0, 20)}" is not understood`);
    const [, number, memory, bank, name, operator] = match!;
    if (number) tokens.push({ kind: "number", text: number });
    else if (memory) tokens.push({ kind: "memory", text: (bank ?? "cpu").toLowerCase() });
    else if (name) tokens.push({ kind: "name", text: name });
    else tokens.push({ kind: "operator", text: operator! });
  }
  tokens.push({ kind: "end", text: "" });
  return tokens;
}

/** The VICE form of a condition. `resolve` gives the address of a label, or undefined. */
export function translateCondition(source: string, resolve: (name: string) => number | undefined, path = "$.expression"): string {
  const fail = (why: string): never => {
    throw new ToolValidationError(`Condition "${source}": ${why}. Accepted: ${CONDITION_SYNTAX}.`, { path });
  };
  const tokens = tokenize(source, fail);
  let position = 0;
  const peek = () => tokens[position]!;
  const hex = (value: number) => {
    if (value > 0xffff) fail(`${value} does not fit in 16 bits`);
    return `$${value.toString(16).toUpperCase().padStart(value > 0xff ? 4 : 2, "0")}`;
  };
  const operand = (): string => {
    const token = tokens[position++]!;
    if (token.kind === "number") {
      const { text } = token;
      return hex(text.startsWith("$") ? parseInt(text.slice(1), 16) : /^0x/i.test(text) ? parseInt(text.slice(2), 16) : text.startsWith("%") ? parseInt(text.slice(1), 2) : parseInt(text, 10));
    }
    if (token.kind === "memory") {
      if (!BANKS.has(token.text)) fail(`unknown bank "${token.text}"`);
      return `@${token.text}:(${operand()})`;
    }
    if (token.kind === "name") {
      const upper = token.text.toUpperCase();
      if (REGISTERS.has(upper)) return upper;
      const address = resolve(token.text) ?? (token.text.startsWith(".") ? resolve(token.text.slice(1)) : undefined);
      return address === undefined ? fail(`"${token.text}" is neither a register nor a loaded label`) : hex(address);
    }
    if (token.text === "(") {
      const inner = expression(0);
      if (tokens[position++]!.text !== ")") fail("a closing parenthesis is missing");
      return inner;
    }
    return fail(token.kind === "end" ? "it ends where a value is expected" : `a value is expected before "${token.text}"`);
  };
  const expression = (level: number): string => {
    if (level === PRECEDENCE.length) return operand();
    let left = expression(level + 1);
    while (peek().kind === "operator" && PRECEDENCE[level]!.has(peek().text)) {
      const operator = tokens[position++]!.text;
      left = `(${left} ${operator} ${expression(level + 1)})`;
    }
    return left;
  };
  const result = expression(0);
  if (peek().kind !== "end") fail(`"${peek().text}" is not expected there`);
  // The monitor command adds one pair of parentheses itself.
  const text = /^\(.*\)$/.test(result) ? result.slice(1, -1) : result;
  if (text.length > 255) fail("the translated expression is longer than 255 bytes");
  return text;
}
