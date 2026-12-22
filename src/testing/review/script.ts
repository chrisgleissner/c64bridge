/** The input script and the expectations of a checked run. */
import { formatWord } from "../crashDiagnosis.js";
import { resolveAddress } from "../assertions.js";
import { joystickByte, ScenarioValidationError, type JoyDirection } from "../scenario.js";
import { parseNumericLiteral } from "../../numericArg.js";

export interface ScriptStep {
  readonly at?: number;
  readonly after?: number;
  readonly waitFor?: string;
  readonly joy1?: string | readonly string[];
  readonly joy2?: string | readonly string[];
  readonly hold?: number;
  readonly key?: string;
  readonly expect?: Readonly<Record<string, unknown>>;
}

/** A byte test: the bytes must be equal, or the one value must hold the relation. */
interface ByteTest { readonly name: string; readonly address: number; readonly bytes?: readonly number[]; readonly relation?: string; readonly value?: number }

interface Step {
  readonly at?: number;
  readonly after: number;
  readonly waitFor?: string;
  readonly joy?: ReadonlyArray<{ readonly port: 1 | 2; readonly mask: number }>;
  readonly hold: number;
  readonly key?: string;
  readonly text?: string;
  readonly noText?: string;
  readonly tests: readonly ByteTest[];
  /** What the step does, in a few words. */
  readonly label: string;
}

export type Input = { readonly label: string; readonly joy?: Step["joy"]; readonly hold: number; readonly key?: string };

/** The machine at the moment of an expectation. */
export interface ScriptView {
  text(): string;
  byte(address: number): number;
}

const DIRECTIONS = new Set(["up", "down", "left", "right", "fire"]);
/** Frames that a joystick direction is held: a game that reads it once per frame, or every second one, sees it. */
export const HOLD = 6;
const RELATION = /^(<=|>=|!=|<|>|=)\s*(.+)$/;
const fail = (path: string, message: string): never => { throw new ScenarioValidationError(`${path}: ${message}`, path); };

function directions(value: string | readonly string[], path: string): JoyDirection[] {
  const names = (typeof value === "string" ? value.split(/[\s,+]+/) : value).map((name) => name.toLowerCase()).filter((name) => name !== "" && name !== "none");
  for (const name of names) if (!DIRECTIONS.has(name)) fail(path, `"${name}" is not up, down, left, right or fire.`);
  return names as JoyDirection[];
}

/** What the port gives for `"fire left"` or `["fire", "left"]`. */
export const joystickMask = (value: string | readonly string[], path: string): number => joystickByte(directions(value, path));

function byteTest(name: string, value: unknown, symbols: ReadonlyMap<string, number>, path: string): ByteTest {
  const address = resolveAddress(name, symbols, path);
  const number = (text: unknown): number => {
    const parsed = typeof text === "number" ? text : typeof text === "string" ? parseNumericLiteral(text, path) : undefined;
    if (parsed === undefined || !Number.isInteger(parsed) || parsed < 0 || parsed > 0xffff) return fail(path, `${JSON.stringify(text)} is not a number from 0 to 65535.`);
    return parsed;
  };
  if (Array.isArray(value)) return { name, address, bytes: value.map(number).map((byte) => byte > 0xff ? fail(path, "each byte must be at most 255.") : byte) };
  const relation = typeof value === "string" ? RELATION.exec(value.trim()) : null;
  if (relation) return { name, address, relation: relation[1]!, value: number(relation[2]!) };
  const wanted = number(value);
  return { name, address, bytes: wanted > 0xff ? [wanted & 0xff, wanted >> 8] : [wanted] };
}

export function parseScript(steps: readonly ScriptStep[], symbols: ReadonlyMap<string, number>): Step[] {
  let last = 0;
  return steps.map((step, index) => {
    const path = `$.script[${index}]`;
    if ([step.at, step.after, step.waitFor].filter((value) => value !== undefined).length > 1) fail(path, "use one of at, after and waitFor.");
    if (step.at !== undefined) {
      if (step.at < last) fail(`${path}.at`, `frame ${step.at} comes before frame ${last} of an earlier step.`);
      last = step.at;
    }
    const { text, noText, ...bytes } = step.expect ?? {};
    for (const [name, value] of Object.entries({ text, noText })) if (value !== undefined && typeof value !== "string") fail(`${path}.expect.${name}`, "must be a string.");
    const joy = ([1, 2] as const).flatMap((port) => {
      const value = port === 1 ? step.joy1 : step.joy2;
      return value === undefined ? [] : [{ port, mask: joystickMask(value, `${path}.joy${port}`) }];
    });
    const words = [step.joy1, step.joy2].filter((value) => value !== undefined).map((value) => typeof value === "string" ? value : value!.join("+"));
    return {
      ...(step.at === undefined ? {} : { at: step.at }), after: step.after ?? 0, ...(step.waitFor === undefined ? {} : { waitFor: step.waitFor }),
      ...(joy.length > 0 ? { joy } : {}), hold: step.hold ?? HOLD, ...(step.key === undefined ? {} : { key: step.key }),
      ...(text === undefined ? {} : { text: text as string }), ...(noText === undefined ? {} : { noText: noText as string }),
      tests: Object.entries(bytes).map(([name, value]) => byteTest(name, value, symbols, `${path}.expect.${name}`)),
      label: [...words, ...(step.key === undefined ? [] : [`key ${JSON.stringify(step.key)}`])].join(", "),
    };
  });
}

const hex = (value: number) => `$${value.toString(16).toUpperCase().padStart(2, "0")}`;
/** Upper case and single spaces: a caller names a text without the exact blanks between two words. */
const normal = (text: string) => text.toUpperCase().replace(/\s+/g, " ");

function holds({ relation, value }: ByteTest, observed: number): boolean {
  switch (relation) {
    case "<": return observed < value!;
    case ">": return observed > value!;
    case "<=": return observed <= value!;
    case ">=": return observed >= value!;
    case "!=": return observed !== value!;
    default: return observed === value!;
  }
}

/** The first texts of the screen, for a message that a text is missing. */
function shown(text: string): string {
  const rows = text.split("\n").map((row) => row.trim().replace(/\s+/g, " ")).filter((row) => /[A-Z0-9]{2}/i.test(row));
  const all = rows.join(" / ");
  return all === "" ? "the screen shows no text" : `the screen shows "${all.length > 90 ? `${all.slice(0, 90)}...` : all}"`;
}

/** Steps through the script while the run is replayed. Expectations are judged on their frame; inputs wait for the next stop. */
export class ScriptPlayer {
  readonly failures: string[] = [];
  readonly inputs: Input[] = [];
  expectations = 0;
  private index = 0;
  private from = 0;

  /** `patience`: frames that a waitFor may take. */
  constructor(private readonly steps: readonly Step[], private readonly patience: number) {}

  get waiting(): boolean { return this.steps[this.index]?.waitFor !== undefined; }
  get done(): boolean { return this.index >= this.steps.length; }
  /** Frame at which the next step is due, or undefined when it waits for a text or there is none. */
  get next(): number | undefined {
    const step = this.steps[this.index];
    return !step || step.waitFor !== undefined ? undefined : step.at ?? this.from + step.after;
  }
  get remaining(): number { return this.steps.length - this.index; }

  frame(frame: number, view: ScriptView): void {
    for (let step = this.steps[this.index]; step; step = this.steps[this.index]) {
      if (step.waitFor !== undefined) {
        if (!normal(view.text()).includes(normal(step.waitFor))) {
          if (frame - this.from < this.patience) return;
          this.failures.push(`The text "${step.waitFor}" did not appear within ${this.patience} frames (frame ${frame}); ${shown(view.text())}.`);
        }
      } else if (frame < (step.at ?? this.from + step.after)) return;
      this.judge(step, frame, view);
      if (step.joy || step.key !== undefined) this.inputs.push({ label: step.label, hold: step.hold, ...(step.joy ? { joy: step.joy } : {}), ...(step.key === undefined ? {} : { key: step.key }) });
      this.index += 1;
      this.from = frame;
    }
  }

  private judge(step: Step, frame: number, view: ScriptView): void {
    const { failures } = this;
    this.expectations += step.tests.length + (step.text === undefined ? 0 : 1) + (step.noText === undefined ? 0 : 1);
    if (step.text !== undefined && !normal(view.text()).includes(normal(step.text))) failures.push(`Frame ${frame}: the text "${step.text}" is not on the screen; ${shown(view.text())}.`);
    if (step.noText !== undefined && normal(view.text()).includes(normal(step.noText))) failures.push(`Frame ${frame}: the text "${step.noText}" is on the screen.`);
    for (const test of step.tests) {
      const place = /^[$\d]/.test(test.name) ? formatWord(test.address) : `${test.name} (${formatWord(test.address)})`;
      if (test.bytes) {
        const observed = test.bytes.map((_, offset) => view.byte((test.address + offset) & 0xffff));
        if (observed.some((byte, offset) => byte !== test.bytes![offset])) failures.push(`Frame ${frame}: ${place} is ${observed.map(hex).join(" ")}, expected ${test.bytes.map(hex).join(" ")}.`);
      } else if (!holds(test, view.byte(test.address))) failures.push(`Frame ${frame}: ${place} is ${hex(view.byte(test.address))}, expected ${test.relation} ${hex(test.value!)}.`);
    }
  }
}
