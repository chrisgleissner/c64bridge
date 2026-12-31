import { ScenarioValidationError } from "../../testing/scenario.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { CHECK_FRAMES, checkProgram, MOST_CHECK_FRAMES, type CheckArgs } from "../programReview.js";
import { DISK_STATES } from "../programCases.js";
import { arraySchema, booleanSchema, listed, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "../schema.js";
import { withStartLock } from "../startLock.js";
import type { JsonSchema } from "../types.js";
import type { GroupedOperationConfig } from "./utils.js";

/** For the help: the types without the limits of the parts, which would hide what the argument is. */
function types(schema: JsonSchema): JsonSchema {
  const { maxLength: _length, minimum: _least, maximum: _most, items, properties, ...rest } = schema;
  return {
    ...rest, ...(items && !Array.isArray(items) ? { items: types(items as JsonSchema) } : {}),
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([name, property]) => [name, types(property)])) } : {}),
  };
}

const frame = numberSchema({ integer: true, minimum: 0, maximum: MOST_CHECK_FRAMES });
/** `"fire left"` or `["fire", "left"]`; the names are checked with the script. */
const joystick: Schema<string | readonly string[]> = {
  jsonSchema: { type: ["string", "array"] },
  parse: (value, path = "$") => Array.isArray(value) ? arraySchema(stringSchema({ maxLength: 8 }), { maxItems: 5 }).parse(value, path) : stringSchema({ maxLength: 40 }).parse(value, path),
};
const text = stringSchema({ minLength: 1, maxLength: 200 });
const long = stringSchema({ minLength: 1, maxLength: 2000 });
export const hostPath = stringSchema({ minLength: 1, maxLength: 4096 });
const either = <T>(schema: Schema<T>): Schema<T | string> => ({ jsonSchema: { type: ["string", "object"] }, parse: (value, path = "$") => typeof value === "string" ? hostPath.parse(value, path) : schema.parse(value, path) });
/** Some clients send an object or a list as text when the tool list does not name what is in the argument. */
const partsInText = (value: unknown): unknown => {
  if (typeof value !== "string" || !/^\s*[{[]/.test(value)) return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
};
const file = either(objectSchema({
  properties: {
    path: optionalSchema(hostPath), name: optionalSchema(stringSchema({ minLength: 1, maxLength: 16 })), type: optionalSchema(stringSchema({ enum: ["prg", "seq", "usr"] })),
    text: optionalSchema(stringSchema({ minLength: 1, maxLength: 200_000 })), hex: optionalSchema(stringSchema({ minLength: 2, maxLength: 200_000 })),
  },
  additionalProperties: false,
}));
export const disk = either(objectSchema({
  properties: {
    image: optionalSchema(hostPath), files: optionalSchema(arraySchema(file, { maxItems: 144 })), from: optionalSchema(text),
    state: optionalSchema(stringSchema({ enum: DISK_STATES })), free: optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 664 })),
  },
  additionalProperties: false,
}));
const step = objectSchema({
  properties: {
    at: optionalSchema(frame), after: optionalSchema(frame), waitFor: optionalSchema(text),
    joy1: optionalSchema(joystick), joy2: optionalSchema(joystick), hold: optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: MOST_CHECK_FRAMES })), key: optionalSchema(text), type: optionalSchema(long), disk: optionalSchema(disk), within: optionalSchema(frame), shot: optionalSchema(stringSchema({ minLength: 1, maxLength: 40 })),
    expect: optionalSchema(objectSchema({ properties: {}, additionalProperties: true })),
  },
  additionalProperties: false,
});

const rule = objectSchema({
  properties: {
    if: optionalSchema(stringSchema({ minLength: 1, maxLength: 400 })), joy1: optionalSchema(joystick), joy2: optionalSchema(joystick), key: optionalSchema(text),
    shot: optionalSchema(stringSchema({ minLength: 1, maxLength: 40 })), set: optionalSchema(objectSchema({ properties: {}, additionalProperties: true })), end: optionalSchema(booleanSchema()),
  },
  additionalProperties: false,
});

const oneCase = objectSchema({
  properties: {
    name: optionalSchema(stringSchema({ minLength: 1, maxLength: 60 })), script: listed(optionalSchema(arraySchema(step, { maxItems: 100 })), { type: "array" }), disk: optionalSchema(disk),
    expectFiles: optionalSchema(objectSchema({ properties: {}, additionalProperties: true })), standard: optionalSchema(stringSchema({ enum: ["pal", "ntsc"] })),
  },
  additionalProperties: false,
});

export const orInText = <T>(schema: Schema<T>): Schema<T> => ({ jsonSchema: schema.jsonSchema, parse: (value, path) => schema.parse(partsInText(value), path) });
/**
 * run_prg takes location and verify, and models pass them here too. location "host" and verify true are what run_and_check and
 * run_js do anyway, so they are accepted; any other value is refused as an unknown property.
 */
export const asForRunPrg = <T>(schema: Schema<T>): Schema<T> => ({
  jsonSchema: schema.jsonSchema,
  parse: (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return schema.parse(value, path);
    const args = Object.entries(value).filter(([key, given]) => !(key === "location" && given === "host") && !(key === "verify" && given === true));
    return schema.parse(Object.fromEntries(args), path);
  },
});
const steps = optionalSchema(arraySchema(step, { maxItems: 100 }));
const cases = optionalSchema(arraySchema(oneCase, { minItems: 1, maxItems: 40 }));
const rules = optionalSchema(arraySchema(rule, { maxItems: 60 }));

const schema = asForRunPrg(objectSchema({
  description: `Build, start and check a program on VICE: plays script, runs frames (default ${CHECK_FRAMES}), reports what became of it, faults and measurements by line, plus an image.`,
  properties: {
    op: literalSchema("run_and_check"),
    program: listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string" }),
    path: listed(optionalSchema(hostPath), { type: "string" }, { type: "string" }),
    symbolsFile: listed(optionalSchema(hostPath), { type: "string" }, { type: "string" }),
    frames: listed(optionalSchema(numberSchema({ integer: true, minimum: 50, maximum: MOST_CHECK_FRAMES })), { type: "integer" }),
    script: listed(orInText(steps), { type: "array" }, types(steps.jsonSchema)),
    cases: listed(orInText(cases), { type: "array" }, types(cases.jsonSchema)),
    disk: listed(orInText(optionalSchema(disk)), { type: ["string", "object"] }),
    pilot: listed(orInText(rules), { type: "array" }, types(rules.jsonSchema)),
    watch: listed(optionalSchema(arraySchema(stringSchema({ minLength: 1, maxLength: 400 }), { maxItems: 20 })), { type: "array" }, { type: "array", maxItems: 20, items: { type: "string" } }),
    zoom: listed(optionalSchema(arraySchema(numberSchema({ integer: true, minimum: 0, maximum: 1000 }), { minItems: 4, maxItems: 4 })), { type: "array" }),
    bothStandards: listed(optionalSchema(booleanSchema()), { type: "boolean" }),
  },
  required: ["op"],
  additionalProperties: false,
}));

/** Plays test/fixtures/pilot/bee.asm: a title, a bee on joystick 2, flowers for 10 points and a wasp. */
export const PILOT_EXAMPLE = {
  op: "run_and_check", path: "bee.asm", bothStandards: true,
  pilot: [
    { if: "state == 0 && frame % 20 < 5", joy2: "fire" },
    { if: "abs(waspx-beex) < 24 && abs(waspy-beey) < 30", joy2: "up" },
    { if: "beex < flowerx-2", joy2: "right" }, { if: "beex > flowerx+2", joy2: "left" },
    { if: "beey < flowery-2", joy2: "down" }, { if: "beey > flowery+2", joy2: "up" },
    { if: "word(score) >= 30", shot: "30 points" },
    { if: "state == 2", shot: "level 2", set: { lives: 1 } },
    { if: "state == 3", end: true },
  ],
  watch: ["word(score)", "lives", "xs[flower & 7]"],
};

/** Plays test/fixtures/cases/notes.asm: a menu, typed notes and a file. */
export const CASES_EXAMPLE = {
  op: "run_and_check", path: "notes.asm",
  cases: [
    { name: "save", script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: "BACH" } },
    { name: "load", disk: { from: "save" }, script: [{ waitFor: "4 LOAD" }, { type: "42" }, { waitFor: "1 NOTES" }, { expect: { text: "BACH", count: 1 } }] },
  ],
};

export const runAndCheckOperation: GroupedOperationConfig = {
  op: "run_and_check",
  schema: schema.jsonSchema,
  handler: async (rawArgs, ctx) => {
    try {
      const args = schema.parse(rawArgs) as CheckArgs;
      return await withStartLock(ctx.client, ctx.signal, () => checkProgram(args, ctx));
    } catch (error) {
      if (error instanceof ScenarioValidationError) return toolErrorResult(new ToolValidationError(error.message, { path: error.path }));
      return error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error);
    }
  },
};
