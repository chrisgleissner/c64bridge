import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
} from "../types.js";
import { checkRunPrg, programRunnersModule } from "../programRunners.js";
import { metaModule } from "../meta/index.js";
import { keepMachineProfile, takeMachineArg } from "../../machineProfile.js";
import { MACHINE_ARG_SCHEMA } from "./config.js";
import { activeCheckpoints, withActiveCheckpoints } from "../debugStop.js";
import { withStartLock } from "../startLock.js";
import { lintOperation } from "./programLint.js";
import { CASES_EXAMPLE, PILOT_EXAMPLE, runAndCheckOperation } from "./programCheck.js";
import { CODE_EXAMPLE, runJsOperation } from "./programCode.js";
import {
  buildDescriptorIndex,
  ensureDescriptor,
  extendSchemaWithOp,
  createOperationHandlers,
  invokeModuleTool,
  type GroupedOperationConfig,
  type GenericOperationMap,
} from "./utils.js";

/** Models pass `location: "host"` of run_prg to operations whose path is one of this computer in any case. */
const ofThisHost = <T extends object>(args: T): T => ({ ...Object.fromEntries(Object.entries(args).filter(([name, value]) => name !== "location" || value !== "host")) as T });

/** These operations start their own program, so they go on after VICE ended on its own, and say so. */
function announcingRestart(handler: GroupedOperationConfig["handler"]): GroupedOperationConfig["handler"] {
  return async (rawArgs, ctx) => {
    const notice = await ctx.client.takeViceRestartNotice?.();
    const result = await handler(rawArgs, ctx);
    return notice ? { ...result, content: [...result.content, { type: "text" as const, text: notice }] } : result;
  };
}

const programDescriptorIndex = buildDescriptorIndex(programRunnersModule);
const metaDescriptorIndex = buildDescriptorIndex(metaModule);

const programOperations: GroupedOperationConfig[] = [
  {
    op: "load_prg",
    schema: extendSchemaWithOp(
      "load_prg",
      ensureDescriptor(programDescriptorIndex, "load_prg").inputSchema,
      { description: "Load a PRG into memory without running it (Ultimate path, host path on VICE, or location host)." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(programRunnersModule, "load_prg", rawArgs, ctx),
  },
  {
    op: "run_prg",
    schema: extendSchemaWithOp(
      "run_prg",
      ensureDescriptor(programDescriptorIndex, "run_prg").inputSchema,
      {
        description: "Run a PRG: Ultimate path on c64u/u2 (location host uploads a host file), host path on VICE. machine applies a run profile that stays until c64_config restore (restoreHandle).",
        extraProperties: { machine: MACHINE_ARG_SCHEMA },
      },
    ),
    handler: announcingRestart(async (rawArgs, ctx) => {
      // Machine profile: snapshot, apply, start; the profile stays while the program runs (restoreHandle), and is restored here only when the start fails.
      const { rest, profile } = takeMachineArg(rawArgs);
      await checkRunPrg(rawArgs, ctx);
      const run = () => invokeModuleTool(programRunnersModule, "run_prg", rest as typeof rawArgs, ctx);
      return profile ? keepMachineProfile(profile, ctx, run) : run();
    }),
  },
  {
    op: "run_crt",
    schema: extendSchemaWithOp(
      "run_crt",
      ensureDescriptor(programDescriptorIndex, "run_crt").inputSchema,
      { description: "Run a CRT cartridge image (Ultimate path; host path on VICE or with location host)." },
    ),
    handler: announcingRestart(async (rawArgs, ctx) => invokeModuleTool(programRunnersModule, "run_crt", rawArgs, ctx)),
  },
  {
    op: "upload_run_basic",
    schema: extendSchemaWithOp(
      "upload_run_basic",
      ensureDescriptor(programDescriptorIndex, "upload_run_basic").inputSchema,
      { description: "Tokenize BASIC v2 (program or host path), upload, run; verify:true reports errors with their line." },
    ),
    handler: announcingRestart(async (rawArgs, ctx) => invokeModuleTool(programRunnersModule, "upload_run_basic", ofThisHost(rawArgs), ctx)),
  },
  {
    op: "upload_run_asm",
    schema: extendSchemaWithOp(
      "upload_run_asm",
      ensureDescriptor(programDescriptorIndex, "upload_run_asm").inputSchema,
      { description: "Assemble and run 6502/6510 (program or host path; ACME, ca65, 64tass syntax; .include/.incbin read host files)." },
    ),
    handler: announcingRestart(async (rawArgs, ctx) => invokeModuleTool(programRunnersModule, "upload_run_asm", ofThisHost(rawArgs), ctx)),
  },
  {
    op: "batch_run",
    schema: extendSchemaWithOp(
      "batch_run",
      ensureDescriptor(metaDescriptorIndex, "batch_run_with_assertions").inputSchema,
      { description: "Run multiple PRG/CRT programs with post-run assertions." },
    ),
    handler: async (rawArgs, ctx) => withStartLock(ctx.client, ctx.signal, () => invokeModuleTool(metaModule, "batch_run_with_assertions", rawArgs, ctx)),
  },
  {
    op: "bundle_run",
    schema: extendSchemaWithOp(
      "bundle_run",
      ensureDescriptor(metaDescriptorIndex, "bundle_run_artifacts").inputSchema,
      { description: "Capture screen, memory and debug registers into a bundle." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "bundle_run_artifacts", rawArgs, ctx),
  },
  {
    op: "cross_platform_greeting",
    schema: extendSchemaWithOp(
      "cross_platform_greeting",
      ensureDescriptor(metaDescriptorIndex, "cross_platform_greeting").inputSchema,
      { description: "Greet on the configured backends with screenshots and verification." },
    ),
    handler: async (rawArgs, ctx) => withStartLock(ctx.client, ctx.signal, () => invokeModuleTool(metaModule, "cross_platform_greeting", rawArgs, ctx)),
  },
  lintOperation,
  { ...runAndCheckOperation, handler: announcingRestart(runAndCheckOperation.handler) },
  { ...runJsOperation, handler: announcingRestart(runJsOperation.handler) },
];

const programOperationHandlers = createOperationHandlers(programOperations);

const dispatchProgramOperation = createOperationDispatcher<GenericOperationMap>("c64_program", programOperationHandlers);

export const programModule = defineToolModule({
  domain: "programs",
  summary: "Grouped program upload, run, and orchestration workflows.",
  resources: ["c64://guide/bootstrap", "c64://basic/spec", "c64://assembly/6510-spec"],
  prompts: ["basic-program", "assembly-program"],
  defaultTags: ["programs", "execution"],
  workflowHints: [
    "Choose BASIC or assembly uploaders based on the language you just generated for the user.",
    "Prefer PRG or CRT runners when the user supplies a file path instead of source text; paths are host-local on VICE and Ultimate-visible on hardware unless location is host.",
    "For a quick visible confirmation on VICE, C64U/U64, or U2-family hardware, prefer cross_platform_greeting instead of composing manual backend switches and BASIC upload steps.",
  ],
  supportedPlatforms: ["c64u", "u2", "vice"],
  tools: [
    {
      name: "c64_program",
      description: "Grouped entry point for program upload, execution, and batch workflows.",
      summary: "Runs PRG/CRT files, uploads BASIC or ASM, and coordinates batch test flows.",
      inputSchema: discriminatedUnionSchema({
        description: "Program operations.",
        variants: programOperations.map((operation) => operation.schema),
      }),
      operationEffects: {
        load_prg: "write", run_prg: "write", run_crt: "write", upload_run_basic: "write",
        upload_run_asm: "write", batch_run: "write", bundle_run: "write", cross_platform_greeting: "write", lint: "read", run_and_check: "write", run_js: "write",
      },
      operationPlatforms: { run_and_check: ["vice"], run_js: ["vice"] },
      tags: ["programs", "execution", "grouped"],
      operationToolNames: {
        load_prg: "load_prg",
        run_crt: "run_crt",
        bundle_run: "bundle_run_artifacts",
        cross_platform_greeting: "cross_platform_greeting",
      },
      examples: [
        {
          name: "Run PRG from storage",
          description: "Load and execute a PRG in one call",
          arguments: { op: "run_prg", path: "//USB0/demo.prg" },
        },
        {
          name: "Upload BASIC source",
          description: "Send inline BASIC to the C64 and run it",
          arguments: { op: "upload_run_basic", program: "10 PRINT \"HELLO\"\n20 GOTO 10" },
        },
        {
          name: "Show greeting on both backends",
          description: "Render a platform-specific greeting on VICE and C64U with screenshot verification",
          arguments: { op: "cross_platform_greeting" },
        },
        {
          name: "Play a game with rules",
          description: "Fly to the flowers, avoid the wasp, and take pictures of two moments, on PAL and NTSC",
          arguments: PILOT_EXAMPLE,
        },
        {
          name: "Play several cases",
          description: "Type into a program with a menu, save its file and load it after a restart",
          arguments: CASES_EXAMPLE,
        },
        {
          name: "Run with your own test code",
          description: "Press fire, follow a value and compare two versions of a program",
          arguments: CODE_EXAMPLE,
        },
      ],
      execute: async (args, ctx) => {
        const result = await dispatchProgramOperation(args, ctx);
        const op = (args as { op?: unknown } | undefined)?.op;
        return result.isError || op === "lint" || ctx.platform.id !== "vice" ? result : withActiveCheckpoints(result, await activeCheckpoints(ctx));
      },
    },
  ],
});
