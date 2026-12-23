/**
 * The expressions of a pilot: the operators, precedence and number formats of a checkpoint condition
 * (src/debugger/condition.ts), but evaluated here, and a label stands for the byte that it names.
 */
import { parseNumericLiteral } from "../../numericArg.js";
import { ScenarioValidationError } from "../scenario.js";
import { noLabel } from "./labels.js";
import { usedBits } from "./registers.js";

export const EXPRESSION_SYNTAX = "label (the byte there), label[index], word(label), @$D010 (the byte there), #NAME (value of a constant), frame (its number), numbers $1F %101 31, abs(x), + - * / % & | == != < <= > >= && || ! ( )";

/** Addresses `from` to `to`, both included. */
export interface Range { readonly from: number; readonly to: number }

export interface Machine {
  /** Number of the frame, counted from the start of the program. */
  readonly frame: number;
  byte(address: number): number;
}

export interface Expression {
  readonly source: string;
  /** The memory that it reads. */
  readonly reads: readonly Range[];
  /** It asks for the number of the frame, and the program has a label with the name `frame` as well. */
  readonly besideLabel?: boolean;
  value(machine: Machine): number;
}

const PRECEDENCE: ReadonlyArray<ReadonlySet<string>> = [
  new Set(["||"]), new Set(["&&"]), new Set(["==", "!=", "<", "<=", ">", ">="]), new Set(["|"]), new Set(["&"]), new Set(["+", "-"]), new Set(["*", "/", "%"]),
];
/** A binary number and the remainder both begin with %: after a value it is the operator. */
const TOKEN = /\s*(?:(\$[0-9a-f]+|0x[0-9a-f]+|\d+(?![\w.]))|(#?\.?[a-z_][\w.]*)|(\|\||&&|[=!<>]=|[-+*/&|<>()[\]@!%])|(\S))/iy;
const LONGEST = 400;

/** `used`: the bits of a register that the value is. */
type Value = ((machine: Machine) => number) & { readonly used?: number };

export function parseExpression(source: string, symbols: ReadonlyMap<string, number>, path: string): Expression {
  const fail = (why: string): never => { throw new ScenarioValidationError(`${path}: "${source}": ${why}. Accepted: ${EXPRESSION_SYNTAX}.`, path); };
  if (source.length > LONGEST) fail(`longer than ${LONGEST} characters`);
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const text = source.trimEnd();
  while (TOKEN.lastIndex < text.length) {
    const [, number, name, operator, other] = TOKEN.exec(text)!;
    if (other) fail(`"${other}" is not understood`);
    const before = tokens[tokens.length - 1];
    if (operator === "%" && (before === undefined || !/^[$#.\w)\]]/.test(before))) {
      const digits = /[01]+/y;
      digits.lastIndex = TOKEN.lastIndex;
      const binary = digits.exec(text) ?? fail("% needs binary digits here");
      TOKEN.lastIndex = digits.lastIndex;
      tokens.push(`%${binary[0]}`);
    } else tokens.push((number ?? name ?? operator)!);
  }
  let position = 0;
  const reads: Range[] = [];
  let besideLabel = false;
  const take = (expected: string) => { if (tokens[position++] !== expected) fail(`"${expected}" is missing`); };
  const number = (token: string) => /^[$%\d]/.test(token) ? parseNumericLiteral(token, path) : undefined;
  const symbol = (token: string): number => symbols.get(token) ?? symbols.get(token.replace(/^\./, "")) ?? fail(noLabel(token, symbols).replace(/\.$/, ""));

  /** `label`, `label+3`, `$D010` or `(…)`: a fixed address. */
  const address = (): number => {
    const token = tokens[position++];
    if (token === undefined) return fail("an address is missing");
    if (token === "(") {
      let sum = address();
      while (tokens[position] === "+" || tokens[position] === "-") sum += (tokens[position++] === "+" ? 1 : -1) * address();
      take(")");
      return sum;
    }
    return number(token) ?? symbol(token.replace(/^#/, ""));
  };
  /** A byte or a word at `base`, or at an index behind it; an index is a byte. */
  const memory = (base: number, index: Value | undefined, size: 1 | 2): Value => {
    const last = base + (index ? 0xff : 0) + size - 1;
    if (base < 0 || base > 0xffff) fail(`${base} is no address`);
    reads.push({ from: base, to: Math.min(0xffff, last) });
    const value: Value = (machine) => {
      const at = base + (index ? Math.trunc(index(machine)) & 0xff : 0);
      const byte = (place: number) => place > 0xffff ? 0 : machine.byte(place) & usedBits(place);
      return size === 1 ? byte(at) : byte(at) + 256 * byte(at + 1);
    };
    return size === 1 && !index && usedBits(base) !== 0xff ? Object.assign(value, { used: usedBits(base) }) : value;
  };
  const indexed = (): Value | undefined => {
    if (tokens[position] !== "[") return undefined;
    position += 1;
    const index = binary(0);
    take("]");
    return index;
  };
  const operand = (): Value => {
    const token = tokens[position++];
    if (token === undefined) return fail("it ends where a value is expected");
    const known = number(token);
    if (known !== undefined) return () => known;
    if (token === "(") { const inner = binary(0); take(")"); return inner; }
    if (token === "-") { const inner = operand(); return (machine) => -inner(machine); }
    if (token === "!") { const inner = operand(); return (machine) => (inner(machine) === 0 ? 1 : 0); }
    if (token === "@") return memory(address(), indexed(), 1);
    if (token.startsWith("#")) { const value = symbol(token.slice(1)); return () => value; }
    if (!/^[.a-z_]/i.test(token)) return fail(`a value is expected before "${token}"`);
    if (tokens[position] === "(") {
      const name = token.toLowerCase();
      position += 1;
      let result: Value;
      if (name === "abs") { const inner = binary(0); result = (machine) => Math.abs(inner(machine)); }
      else if (name === "word" || name === "byte") {
        // word(label+2) and word(label[index])
        let base = address();
        while (tokens[position] === "+" || tokens[position] === "-") base += (tokens[position++] === "+" ? 1 : -1) * address();
        result = memory(base, indexed(), name === "word" ? 2 : 1);
      } else return fail(`"${token}(" is no function`);
      take(")");
      return result;
    }
    // The word of the syntax comes first: what the rule says must not depend on the labels of the program.
    if (token.toLowerCase() === "frame") { besideLabel ||= symbols.has(token); return (machine) => machine.frame; }
    return memory(symbol(token), indexed(), 1);
  };
  const binary = (level: number): Value => {
    if (level === PRECEDENCE.length) return operand();
    let left = binary(level + 1);
    while (tokens[position] !== undefined && PRECEDENCE[level]!.has(tokens[position]!)) left = combine(tokens[position++]!, left, binary(level + 1));
    return left;
  };
  const value = binary(0);
  if (position < tokens.length) fail(`"${tokens[position]}" is not expected there`);
  return { source, reads, value, ...(besideLabel ? { besideLabel } : {}) };
}

function combine(operator: string, left: Value, right: Value): Value {
  const truth = (test: (a: number, b: number) => boolean): Value => (machine) => (test(left(machine), right(machine)) ? 1 : 0);
  // `@$D016 == $C8` holds although the unused bits are not seen.
  const used = left.used ?? right.used ?? -1;
  switch (operator) {
    case "||": return (machine) => (left(machine) !== 0 || right(machine) !== 0 ? 1 : 0);
    case "&&": return (machine) => (left(machine) !== 0 && right(machine) !== 0 ? 1 : 0);
    case "==": return truth((a, b) => (a & used) === (b & used));
    case "!=": return truth((a, b) => (a & used) !== (b & used));
    case "<": return truth((a, b) => a < b);
    case "<=": return truth((a, b) => a <= b);
    case ">": return truth((a, b) => a > b);
    case ">=": return truth((a, b) => a >= b);
    case "|": return (machine) => left(machine) | right(machine);
    case "&": return (machine) => left(machine) & right(machine);
    case "+": return (machine) => left(machine) + right(machine);
    case "-": return (machine) => left(machine) - right(machine);
    case "*": return (machine) => left(machine) * right(machine);
    // Whole numbers, as on the C64; a division by 0 gives 0.
    case "/": return (machine) => { const by = right(machine); return by === 0 ? 0 : Math.trunc(left(machine) / by); };
    default: return (machine) => { const by = right(machine); return by === 0 ? 0 : left(machine) % by; };
  }
}

/** The ranges of all expressions, with those joined that lie close together: a few longer reads cost less than many short ones. */
export function joinRanges(ranges: readonly Range[], gap = 32): Range[] {
  const joined: Array<{ from: number; to: number }> = [];
  for (const { from, to } of [...ranges].sort((left, right) => left.from - right.from)) {
    const last = joined[joined.length - 1];
    if (last && from <= last.to + gap) last.to = Math.max(last.to, to);
    else joined.push({ from, to });
  }
  return joined;
}
