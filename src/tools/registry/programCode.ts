import { ToolError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { runWithCode, type CodeArgs } from "../programCode.js";
import { booleanSchema, listed, literalSchema, objectSchema, optionalSchema, stringSchema } from "../schema.js";
import { withStartLock } from "../startLock.js";
import { disk, hostPath, orInText } from "./programCheck.js";
import type { GroupedOperationConfig } from "./utils.js";

const schema = objectSchema({
  description: "Test a C64 program with JavaScript of your own. The JavaScript runs on this computer, not on the C64: it lets the program on VICE go on frame by frame, reads its memory, screen and picture, moves the joystick, and returns what it found. For crashes and hangs alone, run_and_check needs no code.",
  properties: {
    op: literalSchema("run_js"),
    code: stringSchema({ minLength: 1, maxLength: 256 * 1024 }),
    program: listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string" }),
    path: listed(optionalSchema(hostPath), { type: "string" }, { type: "string" }),
    symbolsFile: listed(optionalSchema(hostPath), { type: "string" }, { type: "string" }),
    compare: listed(optionalSchema(stringSchema({ minLength: 1 })), { type: "string" }),
    disk: listed(orInText(optionalSchema(disk)), { type: ["string", "object"] }),
    bothStandards: listed(optionalSchema(booleanSchema()), { type: "boolean" }),
  },
  required: ["op", "code"],
  additionalProperties: false,
});

/** For any program with the labels `x` and `score` and a text on the screen. */
export const CODE_EXAMPLE = {
  op: "run_js", path: "new.asm", compare: "old.asm",
  code: `run(500, () => screen().includes("PRESS FIRE"));
joy2("fire"); run(5); joy2("");
run(300, () => {
  joy2(peek("x") < 100 ? "right" : "left");
  if (frame % 50 == 0) log("x", peek("x"), "score", word("score"));
});
at("irq", cpu => log("line", cpu.line, "cycle", cpu.cycle));
run(2);
shot("end");
return row(51).length;`,
};

export const runJsOperation: GroupedOperationConfig = {
  op: "run_js",
  schema: schema.jsonSchema,
  handler: async (rawArgs, ctx) => {
    try {
      const args = schema.parse(rawArgs) as CodeArgs;
      return await withStartLock(ctx.client, ctx.signal, () => runWithCode(args, ctx));
    } catch (error) {
      return error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error);
    }
  },
};
