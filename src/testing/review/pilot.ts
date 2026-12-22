/**
 * A player that reacts: rules that are evaluated at the start of every frame. For each joystick port the first rule whose
 * condition holds decides; the other rules take pictures, write memory or end the run when their condition becomes true.
 */
import { typedKeys } from "../../tools/keyText.js";
import { ScenarioValidationError } from "../scenario.js";
import { joinRanges, parseExpression, type Expression, type Machine, type Range } from "./expression.js";
import { joystickMask } from "./script.js";
import { resolveAddress } from "../assertions.js";

export interface PilotRule {
  readonly if?: string;
  readonly joy1?: string | readonly string[];
  readonly joy2?: string | readonly string[];
  readonly key?: string;
  readonly shot?: string;
  readonly set?: Readonly<Record<string, unknown>>;
  readonly end?: boolean;
}

interface Store { readonly address: number; readonly bytes: readonly number[] }

interface Rule {
  readonly idle: boolean;
  readonly when: Expression | undefined;
  readonly joy: ReadonlyArray<{ readonly port: 1 | 2; readonly mask: number }>;
  readonly key?: string;
  readonly shot?: string;
  readonly set?: readonly Store[];
  readonly end: boolean;
}

/** What has to be done before the next frame. `joy` has only the ports that change. */
export interface PilotTurn {
  readonly joy: ReadonlyArray<{ readonly port: 1 | 2; readonly mask: number }>;
  readonly keys: readonly string[];
  readonly shots: readonly string[];
  readonly stores: readonly Store[];
  readonly end: boolean;
}

const fail = (path: string, message: string): never => { throw new ScenarioValidationError(`${path}: ${message}`, path); };

function stores(set: Readonly<Record<string, unknown>>, symbols: ReadonlyMap<string, number>, path: string): Store[] {
  return Object.entries(set).map(([name, value]) => {
    const place = `${path}.${name}`;
    const numbers = (Array.isArray(value) ? value : [value]).map((entry) => {
      const parsed = typeof entry === "number" || typeof entry === "string" ? parseExpression(String(entry), symbols, place) : fail(place, "must be a number or a list of bytes.");
      if (parsed.reads.length > 0) fail(place, "must be a number, not a place in memory.");
      const number = parsed.value({ frame: 0, byte: () => 0 });
      return Number.isInteger(number) && number >= 0 && number <= (Array.isArray(value) ? 0xff : 0xffff) ? number : fail(place, `${JSON.stringify(entry)} does not fit.`);
    });
    const address = resolveAddress(name, symbols, place);
    const bytes = numbers.length === 1 && numbers[0]! > 0xff ? [numbers[0]! & 0xff, numbers[0]! >> 8] : numbers;
    if (address + bytes.length > 0x10000) fail(place, "goes past $FFFF.");
    return { address, bytes };
  });
}

export function parsePilot(rules: readonly PilotRule[], symbols: ReadonlyMap<string, number>): Rule[] {
  return rules.map((rule, index) => {
    const path = `$.pilot[${index}]`;
    const joy = ([1, 2] as const).flatMap((port) => {
      const value = port === 1 ? rule.joy1 : rule.joy2;
      return value === undefined ? [] : [{ port, mask: joystickMask(value, `${path}.joy${port}`) }];
    });
    // A rule that only has a condition: nothing is pressed in this case.
    const idle = joy.length === 0 && rule.key === undefined && rule.shot === undefined && rule.set === undefined && !rule.end;
    if (idle && rule.if === undefined) fail(path, "needs `if` or something to do: joy1, joy2, key, shot, set or end.");
    return {
      idle, when: rule.if === undefined ? undefined : parseExpression(rule.if, symbols, `${path}.if`), joy, end: rule.end === true,
      ...(rule.key === undefined ? {} : { key: typedKeys(rule.key, `${path}.key`).map(({ code }) => String.fromCharCode(code)).join("") }), ...(rule.shot === undefined ? {} : { shot: rule.shot }),
      ...(rule.set === undefined ? {} : { set: stores(rule.set, symbols, `${path}.set`) }),
    };
  });
}

export class Pilot {
  /** The memory that the rules read. */
  readonly reads: readonly Range[];
  /** Frames in which each rule decided, or how often its condition became true. */
  private readonly used: number[];
  private readonly held: boolean[];
  private readonly sent = new Map<1 | 2, number>();
  private readonly ports: ReadonlySet<1 | 2>;

  private readonly rules: readonly Rule[];

  constructor(rules: readonly Rule[]) {
    this.reads = joinRanges(rules.flatMap(({ when }) => when?.reads ?? []));
    this.used = rules.map(() => 0);
    this.held = rules.map(() => false);
    this.ports = new Set(rules.flatMap(({ joy }) => joy.map(({ port }) => port)));
    this.rules = rules.map((rule) => rule.idle ? { ...rule, joy: [...this.ports].map((port) => ({ port, mask: 0xff })) } : rule);
  }

  /** The decision for this frame. Without `steering` the script still plays: then only the rules without an input count. */
  frame(machine: Machine, steering: boolean): PilotTurn {
    const wanted = new Map<1 | 2, number>();
    const keys: string[] = [], shots: string[] = [], writes: Store[] = [];
    let end = false;
    this.rules.forEach((rule, index) => {
      if (!steering && (rule.joy.length > 0 || rule.key !== undefined)) return;
      const holds = rule.when === undefined || rule.when.value(machine) !== 0;
      const rises = holds && !this.held[index];
      this.held[index] = holds;
      if (!holds) return;
      if (rule.joy.length > 0) {
        const free = rule.joy.filter(({ port }) => !wanted.has(port));
        for (const { port, mask } of free) wanted.set(port, mask);
        if (free.length > 0) this.used[index]! += 1;
      } else if (rises) this.used[index]! += 1;
      if (!rises) return;
      if (rule.key !== undefined) keys.push(rule.key);
      // One picture shows a state; it need not be taken each time that the state comes back.
      if (rule.shot !== undefined && this.used[index]! <= 1) shots.push(rule.shot);
      if (rule.set) writes.push(...rule.set);
      if (rule.end) end = true;
    });
    const joy = steering ? [...this.ports].flatMap((port) => {
      const mask = wanted.get(port) ?? 0xff;
      if ((this.sent.get(port) ?? 0xff) === mask) return [];
      this.sent.set(port, mask);
      return [{ port, mask }];
    }) : [];
    return { joy, keys, shots, stores: writes, end };
  }

  /** The rules that did nothing, or undefined: `4, 6 (shot boss), 15 (end)`. */
  get unused(): string | undefined {
    const never = this.rules.flatMap(({ shot, end }, index) => this.used[index]! > 0 ? [] : [`${index + 1}${shot === undefined ? end ? " (end)" : "" : ` (shot ${shot})`}`]);
    return never.length > 0 ? never.join(", ") : undefined;
  }

  /** `Pilot, frames or times that each rule was used: 212, 31, 0; never: 3 (shot level 2).` */
  summary(): string {
    return `Pilot, frames or times that each rule was used: ${this.used.join(", ")}${this.unused === undefined ? "" : `; never: ${this.unused}`}.`;
  }
}

/** The values of chosen expressions over the run. */
export class Watch {
  private readonly seen: Array<{ low: number; high: number; now: number }> = [];

  constructor(private readonly expressions: readonly Expression[]) {}

  frame(machine: Machine): void {
    this.expressions.forEach((expression, index) => {
      const now = expression.value(machine);
      const entry = this.seen[index];
      if (!entry) this.seen[index] = { low: now, high: now, now };
      else { entry.low = Math.min(entry.low, now); entry.high = Math.max(entry.high, now); entry.now = now; }
    });
  }

  /** `score 1250 (0 to 1250), lives 3` */
  summary(): string {
    return this.expressions.map(({ source }, index) => {
      const entry = this.seen[index];
      return entry ? `${source} ${entry.now}${entry.low === entry.high ? "" : ` (${entry.low} to ${entry.high})`}` : `${source} not seen`;
    }).join(", ");
  }
}
