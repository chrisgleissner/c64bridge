import path from "node:path";
import type { ToolDescriptor, ToolExecutionContext, ToolModule, ToolRunResult } from "../types.js";
import { ToolValidationError } from "../errors.js";
import { assertAccess } from "../access.js";
import { helpCall, readCounterparts, readUnlistedArguments, withArgumentHelp } from "../toolHelp.js";
import { assertForegroundAllowed, holdBackend, noLeasesHeld } from "../../tasks/resources.js";
import { getPlatformStatus, setPlatform } from "../../platform.js";
import { programModule } from "./program.js";
import { memoryModuleGroup as memoryModule } from "./memory.js";
import { soundModuleGroup as soundModule } from "./sound.js";
import { currentToolName, sidsourceModuleGroup as sidsourceModule } from "./sidsource.js";
import { systemModuleGroup as systemModule } from "./system.js";
import { platformModuleGroup } from "./platform.js";
import { graphicsModuleGroup as graphicsModule } from "./graphics.js";
import { ragModuleGroup as ragModule } from "./rag.js";
import { diskModuleGroup as diskModule } from "./disk.js";
import { driveModuleGroup as driveModule } from "./drive.js";
import { printerModuleGroup as printerModule } from "./printer.js";
import { configModuleGroup as configModule } from "./config.js";
import { extractModule } from "./extract.js";
import { streamModule } from "./stream.js";
import { debugModuleGroup as debugModule } from "../debug.js";
import { viceModuleGroup as viceModule } from "../vice.js";
import { inputModuleGroup as inputModule } from "./input.js";
import { batchModuleGroup as batchModule } from "./batch.js";
import { testModuleGroup as testModule } from "./test.js";
import { projectModuleGroup as projectModule } from "./project.js";

interface RegisteredTool {
  readonly module: ToolModule;
  readonly descriptor: ToolDescriptor;
}

export interface ToolModuleDescriptor {
  readonly domain: string;
  readonly summary: string;
  readonly defaultTags: readonly string[];
  readonly workflowHints: readonly string[];
  readonly tools: readonly ToolDescriptor[];
}

const modules: readonly ToolModule[] = [
  programModule,
  memoryModule,
  soundModule,
  sidsourceModule,
  systemModule,
  platformModuleGroup,
  graphicsModule,
  ragModule,
  diskModule,
  driveModule,
  printerModule,
  configModule,
  extractModule,
  streamModule,
  debugModule,
  viceModule,
  inputModule,
  batchModule,
  testModule,
  projectModule,
];

const toolMap: Map<string, RegisteredTool> = new Map();

for (const module of modules) {
  for (const descriptor of module.describeTools()) {
    if (toolMap.has(descriptor.name)) {
      throw new Error(`Duplicate tool name detected while registering modules: ${descriptor.name}`);
    }
    toolMap.set(descriptor.name, { module, descriptor });
  }
}

export const toolRegistry = {
  list(): readonly ToolDescriptor[] {
    return Array.from(toolMap.values(), (entry) => entry.descriptor);
  },

  /**
   * Runs one tool call on the backend that is active when the call arrives. A nested invoke (a batch command)
   * keeps the backend of the call it belongs to.
   */
  async invoke(name: string, args: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
    if (ctx.foregroundCall) return dispatch(name, args, ctx);
    const operation = () => dispatch(name, args, { ...ctx, foregroundCall: { startedAt: performance.now() } });
    // Clients other than C64Client (test stubs) have no backend selection of their own.
    return ctx.client && "runOnSelectedBackend" in ctx.client ? ctx.client.runOnSelectedBackend(operation) : operation();
  },
};

function normalizeScoreArguments(name: string, raw: unknown): unknown {
  if ((name !== "c64_sidsource" && name !== "c64_sound") || raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const { sidwave, expectedSidwave, ...args } = raw as Record<string, unknown>;
  if (sidwave === undefined && expectedSidwave === undefined) return raw;
  return {
    ...args,
    ...(sidwave === undefined || Object.prototype.hasOwnProperty.call(args, "sidsource") ? {} : { sidsource: sidwave }),
    ...(expectedSidwave === undefined || Object.prototype.hasOwnProperty.call(args, "expectedSidSource") ? {} : { expectedSidSource: expectedSidwave }),
  };
}

/** What `render_sprite` needs to show finished bytes, and a converter does not. */
const SPRITE_DISPLAY = new Set(["sprite", "index", "x", "y", "color", "dataAddress"]);

/** `render_sprite` with a drawing is meant as `convert_sprites`: refused, a model wrote a converter of its own. */
function drawnSprite(raw: unknown): unknown {
  const args = raw as Record<string, unknown> | null | undefined;
  if (args?.op !== "render_sprite" || args.sprite || !(args.svg || args.pixels || args.inputPath)) return raw;
  return { ...Object.fromEntries(Object.entries(args).filter(([name]) => !SPRITE_DISPLAY.has(name))), op: "convert_sprites" };
}

/** `outputPath: "art/camel.png"` of a converter is outputDir "art" and name "camel". With other values of these it stays, and is refused. */
function pathAsName(raw: unknown): unknown {
  const { outputPath, ...args } = (raw ?? {}) as Record<string, unknown>;
  const file = typeof outputPath === "string" && /^convert_(?:sprites|tiles|font)$/.test(String(args.op)) ? path.parse(outputPath) : undefined;
  if (!file?.name || !/^\.(?:png|inc|bin|asm|chr)$/i.test(file.ext)) return raw;
  const outputDir = args.outputDir ?? (file.dir || "."), name = args.name ?? file.name;
  return name === file.name && path.resolve(String(outputDir)) === path.resolve(file.dir) ? { ...args, outputDir, name } : raw;
}

async function dispatch(requestedName: string, givenArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  const rawArgs = requestedName === "c64_graphics" ? pathAsName(drawnSprite(givenArgs)) : givenArgs;
  const op = getOperation(rawArgs);
  const name = currentToolName(requestedName, op);
  const args = normalizeScoreArguments(name, rawArgs);
  const enrichedCtx: ToolExecutionContext = {
    ...ctx,
    platform: ctx.platform ?? getPlatformStatus(),
    setPlatform: ctx.setPlatform ?? setPlatform,
  };

  const entry = toolMap.get(name);
  if (!entry) {
    const allowed = Array.from(toolMap.keys()).sort();
    throw new ToolValidationError(`Unknown tool: ${name}`, {
      path: "$.name",
      details: { allowed, received: name },
    });
  }

  const help = helpCall(entry.descriptor, args);
  if (help) return help;

  // Single enforcement point for C64BRIDGE_ACCESS. Batch commands and background task starts
  // also arrive here (the batch tool and c64_system start_task declare their effect per call).
  const effect = entry.module.effectOf ? entry.module.effectOf(name, args) : "destructive";
  if (effect) {
    assertAccess(name, op, effect);
  }

  // Backend selection checks leases at the point of the switch, after any playback cleanup.
  if (name !== "c64_select_backend" && !noLeasesHeld()) {
    const taskOperation = op === "start_task" ? (args as Record<string, unknown>).operation : undefined;
    const backendId = enrichedCtx.taskFacade?.type ?? await activeBackendType(enrichedCtx);
    assertForegroundAllowed({ tool: name, op, effect, backendId, taskOperation }, enrichedCtx.taskLease);
  }

  // A detached task holds its own lease.
  const release = enrichedCtx.taskLease === undefined && enrichedCtx.foregroundCall
    ? holdBackend(enrichedCtx.foregroundCall, { tool: name, op, ...(effect ? { effect } : {}) }, enrichedCtx.signal)
    : undefined;
  try {
    return await withArgumentHelp(entry.descriptor, op, () => entry.module.invoke(name, readUnlistedArguments(entry.descriptor, readCounterparts(entry.descriptor, args)), enrichedCtx), args);
  } finally {
    release?.();
  }
}

async function activeBackendType(ctx: ToolExecutionContext): Promise<string | undefined> {
  try {
    const client = ctx.client as { getActiveBackendType?: () => Promise<string> | string } | undefined;
    const type = await client?.getActiveBackendType?.();
    return typeof type === "string" ? type : undefined;
  } catch {
    return undefined;
  }
}

function getOperation(args: unknown): string | undefined {
  const op = typeof args === "object" && args !== null ? (args as Record<string, unknown>).op : undefined;
  return typeof op === "string" && op.length > 0 ? op : undefined;
}

export function describeToolModules(): readonly ToolModuleDescriptor[] {
  return modules.map((module) => ({
    domain: module.domain,
    summary: module.summary,
    defaultTags: module.defaultTags,
    workflowHints: module.workflowHints ?? [],
    tools: module.describeTools(),
  }));
}
