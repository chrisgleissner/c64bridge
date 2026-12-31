/** The input script and the expectations of a checked run. */
import { formatWord } from "../crashDiagnosis.js";
import { joystickByte, ScenarioValidationError, type JoyDirection } from "../scenario.js";
import { parseNumericLiteral } from "../../numericArg.js";
import { isCiaTimer } from "../../vice/ciaRead.js";
import { typedKeys, type TypedKey } from "../../tools/keyText.js";
import { parseExpression, type Expression } from "./expression.js";
import { labelAddress } from "./labels.js";
import { usedBits } from "./registers.js";
import { KEY_COUNT } from "./replay.js";

/** Another disk for the drive, ready to be written to a file. */
export interface DiskImage { readonly name: string; readonly bytes: Uint8Array; readonly extension: string; /** The write protection of a disk that a step inserts. */ readonly protected?: boolean }
export const DISK_ACTIONS = ["remove", "insert", "protect", "unprotect", "off", "on"] as const;
/** What happens to the drive or its disk; `insert` puts the disk of the run back. */
export type DiskAction = typeof DISK_ACTIONS[number] | DiskImage;

export interface ScriptStep {
  readonly at?: number;
  readonly after?: number;
  readonly waitFor?: string;
  readonly joy1?: string | readonly string[];
  readonly joy2?: string | readonly string[];
  readonly hold?: number;
  readonly key?: string;
  readonly type?: string;
  readonly within?: number;
  readonly disk?: DiskAction;
  readonly shot?: string;
  readonly expect?: Readonly<Record<string, unknown>>;
}

/** A test of the memory: the bytes must be equal, or a value must hold the relation. `value` comes from an expression such as word(score). */
interface MemoryTest {
  readonly name: string;
  readonly address?: number;
  readonly bytes?: readonly number[];
  readonly relation?: string;
  readonly wanted?: number;
  readonly value?: Expression;
}

interface Step {
  readonly at?: number;
  /** Frames after the start of the step before; without it the step waits until the input before has ended. */
  readonly after?: number;
  readonly waitFor?: string;
  readonly joy?: ReadonlyArray<{ readonly port: 1 | 2; readonly mask: number }>;
  readonly hold: number;
  readonly key?: string;
  /** Keys that are given one at a time, each when the program asks for it. */
  readonly typed?: readonly TypedKey[];
  readonly within?: number;
  readonly disk?: DiskAction;
  readonly shot?: string;
  readonly texts: readonly string[];
  readonly noTexts: readonly string[];
  readonly tests: readonly MemoryTest[];
  /** What the step does, in a few words. */
  readonly label: string;
}

export interface Input {
  readonly label: string;
  readonly joy?: Step["joy"];
  readonly hold: number;
  readonly key?: string;
  readonly disk?: DiskAction;
  readonly shot?: string;
  /** One of many keys: no picture for it. */
  readonly quiet?: boolean;
}

/** The machine at the moment of an expectation. */
export interface ScriptView {
  text(): string;
  byte(address: number): number;
  /** The program has looked for a key since it took the last one. */
  asksForKey(): boolean;
  /** The lower-case character set is shown, where capitals are typed with SHIFT. */
  lowerCase(): boolean;
}

const DIRECTIONS = new Set(["up", "down", "left", "right", "fire"]);
/** Frames that a joystick direction is held: a game that reads it once per frame, or every second one, sees it. */
export const HOLD = 6;
/** Frames from a change of the disk to the next step: a 1541 needs about two seconds to notice another disk, a person takes longer. */
export const DISK_SETTLE = 120;
/** Frames between two inputs of a joystick, so that a program sees the release. */
const RELEASED = 2;
/** Frames that a step waits at most until a program has taken the keys of the step before; it may read $CB and leave them. */
const KEYS_TAKEN = 50;
const RELATION = /^(<=|>=|!=|<|>|=)\s*(.+)$/;
const fail = (path: string, message: string): never => { throw new ScenarioValidationError(`${path}: ${message}`, path); };

function directions(value: string | readonly string[], path: string): JoyDirection[] {
  const names = (typeof value === "string" ? value.split(/[\s,+]+/) : value).map((name) => name.toLowerCase()).filter((name) => name !== "" && name !== "none");
  for (const name of names) if (!DIRECTIONS.has(name)) fail(path, `"${name}" is not up, down, left, right or fire.`);
  return names as JoyDirection[];
}

const words = (value: unknown, path: string): string[] => value === undefined ? []
  : (Array.isArray(value) ? value : [value]).map((text) => typeof text === "string" ? text : fail(path, "must be a string or a list of strings."));

/** What the port gives for `"fire left"` or `["fire", "left"]`. */
export const joystickMask = (value: string | readonly string[], path: string): number => joystickByte(directions(value, path));

/** `word(score)`, `@$D020` and `lives[1]` are values as in a pilot; anything else is a label or an address. */
const VALUE = /^(?:(?:word|byte|abs)\s*\(|@)|\[/i;

function memoryTest(name: string, value: unknown, symbols: ReadonlyMap<string, number>, path: string): MemoryTest {
  const number = (text: unknown): number => {
    const parsed = typeof text === "number" ? text : typeof text === "string" ? parseNumericLiteral(text, path) : undefined;
    if (parsed === undefined || !Number.isInteger(parsed) || parsed < 0 || parsed > 0xffff) return fail(path, `${JSON.stringify(text)} is not a number from 0 to 65535.`);
    return parsed;
  };
  const relation = typeof value === "string" ? RELATION.exec(value.trim()) : null;
  if (VALUE.test(name) && !symbols.has(name)) {
    if (Array.isArray(value)) return fail(path, "a list of bytes needs a label or an address, not a value.");
    return { name, value: parseExpression(name, symbols, path), relation: relation?.[1] ?? "=", wanted: number(relation ? relation[2]! : value) };
  }
  const address = labelAddress(name, symbols, path);
  if (Array.isArray(value)) return { name, address, bytes: value.map(number).map((byte) => byte > 0xff ? fail(path, "each byte must be at most 255.") : byte) };
  if (relation) return { name, address, relation: relation[1]!, wanted: number(relation[2]!) };
  const wanted = number(value);
  return { name, address, bytes: wanted > 0xff ? [wanted & 0xff, wanted >> 8] : [wanted] };
}

/** With `keysWait` a `key` is given when the program asks for it, as each key of `type` is. */
export function parseScript(steps: readonly ScriptStep[], symbols: ReadonlyMap<string, number>, { keysWait = false, at: base = "$.script" } = {}): Step[] {
  let last = 0;
  return steps.map((step, index) => {
    const path = `${base}[${index}]`;
    if (step.at !== undefined && (step.after !== undefined || step.waitFor !== undefined)) fail(path, "use at alone, or after, waitFor or both.");
    if (step.at !== undefined) {
      if (step.at < last) fail(`${path}.at`, `frame ${step.at} comes before frame ${last} of an earlier step.`);
      last = step.at;
    }
    const { text, noText, ...bytes } = step.expect ?? {};
    if (step.key !== undefined && step.type !== undefined) fail(path, "use one of key and type.");
    const keys = step.type !== undefined ? typedKeys(step.type, `${path}.type`) : step.key !== undefined ? typedKeys(step.key, `${path}.key`) : [];
    const wait = step.type !== undefined || (keysWait && keys.length > 0);
    const joy = ([1, 2] as const).flatMap((port) => {
      const value = port === 1 ? step.joy1 : step.joy2;
      return value === undefined ? [] : [{ port, mask: joystickMask(value, `${path}.joy${port}`) }];
    });
    const names = [step.joy1, step.joy2].filter((value) => value !== undefined).map((value) => typeof value === "string" ? value : value!.join("+"));
    return {
      ...(step.at === undefined ? {} : { at: step.at }), ...(step.after === undefined ? {} : { after: step.after }), ...(step.waitFor === undefined ? {} : { waitFor: step.waitFor }),
      ...(joy.length > 0 ? { joy } : {}), hold: step.hold ?? HOLD, ...(wait ? { typed: keys } : keys.length > 0 ? { key: keys.map(({ code }) => String.fromCharCode(code)).join("") } : {}),
      ...(step.within === undefined ? {} : { within: step.within }), ...(step.disk === undefined ? {} : { disk: step.disk }), ...(step.shot === undefined ? {} : { shot: step.shot }),
      texts: words(text, `${path}.expect.text`), noTexts: words(noText, `${path}.expect.noText`),
      tests: Object.entries(bytes).map(([name, value]) => memoryTest(name, value, symbols, `${path}.expect.${name}`)),
      label: [
        ...names, ...(step.key === undefined ? [] : [`key ${JSON.stringify(step.key)}`]), ...(step.type === undefined ? [] : [`type ${JSON.stringify(step.type)}`]),
        ...(step.disk === undefined ? [] : [typeof step.disk === "string" ? `disk ${step.disk}` : `insert ${step.disk.name}`]), ...(step.shot === undefined ? [] : [step.shot]),
      ].join(", "),
    };
  });
}

const hex = (value: number) => `$${value.toString(16).toUpperCase().padStart(value > 0xff ? 4 : 2, "0")}`;
/** Upper case and single spaces: a caller names a text without the exact blanks between two words. */
const normal = (text: string) => text.toUpperCase().replace(/\s+/g, " ");
/** Whether the screen shows a text, also one that goes on at the start of the next row without a blank. */
export function shows(screen: string, text: string): boolean {
  const wanted = normal(text);
  return normal(screen).includes(wanted) || normal(screen.split("\n").map((row) => row.padEnd(40)).join("")).includes(wanted);
}

function holds(relation: string, observed: number, wanted: number): boolean {
  switch (relation) {
    case "<": return observed < wanted;
    case ">": return observed > wanted;
    case "<=": return observed <= wanted;
    case ">=": return observed >= wanted;
    case "!=": return observed !== wanted;
    default: return observed === wanted;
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
  /** The step of the first failure. */
  failedAt: string | undefined;
  readonly inputs: Input[] = [];
  /** Steps whose waitFor did not wait: its text was on the screen before the input that should lead to it. */
  readonly early: number[] = [];
  expectations = 0;
  /** The screen before the last input, until a waitFor has looked at it. */
  private before: string | undefined;
  private index = 0;
  private from = 0;
  /** When the input of the step before is over: its joystick is released. */
  private ended = 0;
  /** The program has not taken the keys of the step before; no step waits longer than to this frame. */
  private keysUntil: number | undefined;
  /** The keys of this step that the program has, and the frame of the last one. */
  private typing: { given: number; since: number } | undefined;

  /** `patience`: frames that a waitFor may take. `screens`: a message about a missing text says what is shown. */
  constructor(private readonly steps: readonly Step[], private readonly patience: number, private readonly screens = true) {}

  /** Something that the program does lets the script go on, not a frame. */
  get waiting(): boolean {
    const step = this.steps[this.index];
    return this.typing !== undefined || step?.waitFor !== undefined || (step !== undefined && this.keysUntil !== undefined && this.follows(step));
  }
  /** An expectation that is still to come asks for a timer or a control register of a CIA. */
  get readsTimers(): boolean {
    return this.steps.slice(this.index).some(({ tests }) => tests.some(({ address = 0, bytes, wanted = 0, value }) => {
      const ranges = value ? value.reads : [{ from: address, to: address + (bytes ? bytes.length : wanted > 0xff ? 2 : 1) - 1 }];
      return ranges.some(({ from, to }) => { for (let at = from; at <= to; at += 1) if (isCiaTimer(at)) return true; return false; });
    }));
  }
  /** Keys are given one by one. */
  get types(): boolean { return this.typing !== undefined; }
  /** What the present step waits for or does: `step 3 (waitFor "SAVED")`. */
  get place(): string {
    const step = this.steps[Math.min(this.index, this.steps.length - 1)];
    const what = step?.waitFor === undefined ? step?.label ?? "" : `waitFor ${JSON.stringify(step.waitFor)}`;
    return `step ${Math.min(this.index + 1, this.steps.length)}${what === "" ? "" : ` (${what.length > 50 ? `${what.slice(0, 47)}...` : what})`}`;
  }
  /** The script still waits for a part of `text`, or asks for it on the screen. */
  awaits(text: string): boolean { return this.steps.slice(this.index).some(({ waitFor, texts }) => [...waitFor === undefined ? [] : [waitFor], ...texts].some((wanted) => shows(text, wanted))); }
  /** The present step, counted from 1. */
  get step(): number { return this.index + 1; }
  get done(): boolean { return this.index >= this.steps.length; }
  /** Frame at which the next step is due, or undefined when it waits for a text or there is none. */
  get next(): number | undefined {
    const step = this.steps[this.index];
    return !step || this.waiting ? undefined : this.due(step);
  }
  get remaining(): number { return this.steps.length - this.index; }

  /** The step says nothing about its time. */
  private follows(step: Step): boolean { return step.at === undefined && step.after === undefined && step.waitFor === undefined; }
  private due(step: Step): number { return step.at ?? (this.follows(step) ? Math.max(this.from, this.ended + (step.joy && this.ended > this.from ? RELEASED : 0), this.keysUntil ?? 0) : this.from + (step.after ?? 0)); }

  frame(frame: number, view: ScriptView): void {
    if (frame < this.from) return;
    if (this.keysUntil !== undefined && this.inputs.length === 0 && view.byte(KEY_COUNT) === 0) this.keysUntil = undefined;
    for (let step = this.steps[this.index]; step; step = this.steps[this.index]) {
      if (!this.typing) {
        if (step.waitFor !== undefined) {
          // A text that is still there from before does not count until `after` frames have passed.
          const from = this.from + (step.after ?? 0);
          if (frame < from) return;
          if (!shows(view.text(), step.waitFor)) {
            const patience = step.within ?? this.patience;
            if (frame - from < patience) return;
            this.fail(`The text "${step.waitFor}" did not appear within ${patience} frames (frame ${frame})${this.instead(view)}.`);
          } else if (frame === this.from && this.before !== undefined && shows(this.before, step.waitFor)) this.early.push(this.index + 1);
          this.before = undefined;
        } else if (frame < this.due(step)) return;
        this.judge(step, frame, view);
        const { joy, key, disk, shot } = step;
        if (joy || key !== undefined || step.typed) this.before = view.text();
        if (joy || key !== undefined || disk !== undefined || shot !== undefined) this.inputs.push({ label: step.label, hold: step.hold, ...(joy ? { joy } : {}), ...(key === undefined ? {} : { key }), ...(disk === undefined ? {} : { disk }), ...(shot === undefined ? {} : { shot }) });
        if (step.typed) this.typing = { given: 0, since: frame };
      }
      if (this.typing && !this.type(step.typed!, frame, view)) return;
      this.typing = undefined;
      this.index += 1;
      this.from = frame + (step.disk === undefined ? 0 : DISK_SETTLE);
      this.ended = frame + (step.joy ? step.hold : 0);
      this.keysUntil = step.key === undefined ? undefined : frame + KEYS_TAKEN;
      if (this.from > frame) return;
    }
  }

  /**
   * The program has ended at the prompt and its screen stays as it is: a step that only waits for a text on it, and may look at
   * the memory, needs no more frames.
   */
  settle(frame: number, view: ScriptView): void {
    for (let step = this.steps[this.index]; step?.waitFor !== undefined && !this.typing; step = this.steps[this.index]) {
      const { joy, key, typed, disk, shot, waitFor } = step;
      if (joy || key !== undefined || typed || disk !== undefined || shot !== undefined || !shows(view.text(), waitFor)) return;
      this.judge(step, frame, view);
      this.index += 1;
      this.from = frame;
    }
  }

  private fail(text: string): void {
    this.failedAt ??= this.place;
    this.failures.push(text);
  }

  private instead(view: ScriptView): string { return this.screens ? `; ${shown(view.text())}` : ""; }

  /** Gives the next key when the program asks for one, so that none is lost while it works. True when it has taken the last. */
  private type(keys: readonly TypedKey[], frame: number, view: ScriptView): boolean {
    const typing = this.typing!;
    const key = keys[typing.given];
    // The run may go on for some frames before it gives a key to the machine.
    if (this.inputs.length > 0) return false;
    if (key ? view.asksForKey() : view.byte(KEY_COUNT) === 0) {
      if (!key) return true;
      this.inputs.push({ label: `key ${key.name}`, hold: 0, quiet: true, key: String.fromCharCode(key.shifted !== undefined && view.lowerCase() ? key.shifted : key.code) });
      typing.given += 1;
      typing.since = frame;
    } else if (frame - typing.since >= (this.steps[this.index]!.within ?? this.patience)) {
      const place = key ? typing.given + 1 : typing.given;
      this.fail(`Frame ${frame}: the program did not take key ${place} of ${keys.length} (${keys[place - 1]!.name}) from the KERNAL's buffer within ${frame - typing.since} frames; keys cannot reach a program that reads $DC01 or $CB itself${this.instead(view)}.`);
      return true;
    }
    return false;
  }

  private judge(step: Step, frame: number, view: ScriptView): void {
    this.expectations += step.tests.length + step.texts.length + step.noTexts.length;
    for (const text of step.texts) if (!shows(view.text(), text)) this.fail(`Frame ${frame}: the text "${text}" is not on the screen${this.instead(view)}.`);
    for (const text of step.noTexts) if (shows(view.text(), text)) this.fail(`Frame ${frame}: the text "${text}" is on the screen.`);
    for (const { name, address = 0, bytes, relation = "=", wanted = 0, value } of step.tests) {
      const place = value ? name : /^[$\d]/.test(name) ? formatWord(address) : `${name} (${formatWord(address)})`;
      const byte = (offset: number) => view.byte((address + offset) & 0xffff) & usedBits((address + offset) & 0xffff);
      if (bytes) {
        const observed = bytes.map((_, offset) => byte(offset));
        if (observed.some((seen, offset) => seen !== (bytes[offset]! & usedBits(address + offset)))) this.fail(`Frame ${frame}: ${place} is ${observed.map(hex).join(" ")}, expected ${bytes.map(hex).join(" ")}.`);
        continue;
      }
      // A number that no byte can have is meant for a word.
      const observed = value ? value.value({ frame, byte: (at) => view.byte(at) }) : wanted > 0xff ? byte(0) + 256 * byte(1) : byte(0);
      const same = relation === "=" || relation === "!=";
      const limit = !value && same && wanted <= 0xff ? wanted & usedBits(address) : wanted;
      if (!holds(relation, observed, limit)) this.fail(`Frame ${frame}: ${place} is ${hex(observed)}, expected ${relation === "=" ? "" : `${relation} `}${hex(wanted)}.`);
    }
  }
}
