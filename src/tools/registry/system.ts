import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
} from "../types.js";
import { taskOperationEffect } from "../access.js";
import { listAllowlistKeys } from "../../tasks/allowlist.js";
import { machineControlModule } from "../machineControl.js";
import { metaModule } from "../meta/index.js";
import {
  buildDescriptorIndex,
  ensureDescriptor,
  extendSchemaWithOp,
  createOperationHandlers,
  invokeModuleTool,
  type GroupedOperationConfig,
  type GenericOperationMap,
} from "./utils.js";

const machineDescriptorIndex = buildDescriptorIndex(machineControlModule);
const metaDescriptorIndex = buildDescriptorIndex(metaModule);

const systemOperations: GroupedOperationConfig[] = [
  {
    op: "pause",
    schema: extendSchemaWithOp(
      "pause",
      ensureDescriptor(machineDescriptorIndex, "pause").inputSchema,
      { description: "Pause the machine until resumed." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "pause", rawArgs, ctx),
  },
  {
    op: "resume",
    schema: extendSchemaWithOp(
      "resume",
      ensureDescriptor(machineDescriptorIndex, "resume").inputSchema,
      { description: "Resume CPU execution after a pause." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "resume", rawArgs, ctx),
  },
  {
    op: "reset",
    schema: extendSchemaWithOp(
      "reset",
      ensureDescriptor(machineDescriptorIndex, "reset_c64").inputSchema,
      { description: "Issue a soft reset without cutting power." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "reset_c64", rawArgs, ctx),
  },
  {
    op: "reboot",
    schema: extendSchemaWithOp(
      "reboot",
      ensureDescriptor(machineDescriptorIndex, "reboot_c64").inputSchema,
      { description: "Trigger a firmware reboot to recover from faults." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "reboot_c64", rawArgs, ctx),
  },
  {
    op: "poweroff",
    schema: extendSchemaWithOp(
      "poweroff",
      ensureDescriptor(machineDescriptorIndex, "poweroff").inputSchema,
      { description: "Shut down C64U/U64 or quit VICE. Power must be restored at the outlet; the machine then starts by itself only if \"Power On After Power Loss\" (U64 Specific Settings; U64-II builds such as C64 Ultimate and Ultimate 64 Elite II, default Off) is On or Last State. Ultimate 64 Elite MK1 has no such item. U2-family cartridges answer poweroff with HTTP 501." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "poweroff", rawArgs, ctx),
  },
  {
    op: "power_cycle",
    schema: extendSchemaWithOp(
      "power_cycle",
      ensureDescriptor(machineDescriptorIndex, "power_cycle").inputSchema,
      { description: "Return the backend to a fresh state. C64U/U64 Tool Menu verification needs machine:menu_screen (U64 3.15+ or supporting C64U firmware); U2-family reboots through REST." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "power_cycle", rawArgs, ctx),
  },
  {
    op: "menu",
    schema: extendSchemaWithOp(
      "menu",
      ensureDescriptor(machineDescriptorIndex, "menu_button").inputSchema,
      { description: "Toggle the Ultimate menu button." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "menu_button", rawArgs, ctx),
  },
  {
    op: "read_menu_screen",
    schema: extendSchemaWithOp(
      "read_menu_screen",
      ensureDescriptor(machineDescriptorIndex, "read_menu_screen").inputSchema,
      { description: "Read the active Ultimate menu's raw character and colour matrix through machine:menu_screen (needs firmware support; U64/U2 3.15+)." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(machineControlModule, "read_menu_screen", rawArgs, ctx),
  },
  {
    op: "start_task",
    schema: extendSchemaWithOp(
      "start_task",
      ensureDescriptor(metaDescriptorIndex, "start_background_task").inputSchema,
      { description: `Start a named interval or one-shot task. Operations that run as detached tasks: ${listAllowlistKeys().join(", ")}.` },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "start_background_task", rawArgs, ctx),
  },
  {
    op: "stop_task",
    schema: extendSchemaWithOp(
      "stop_task",
      ensureDescriptor(metaDescriptorIndex, "stop_background_task").inputSchema,
      { description: "Stop a background task." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "stop_background_task", rawArgs, ctx),
  },
  {
    op: "stop_all_tasks",
    schema: extendSchemaWithOp(
      "stop_all_tasks",
      ensureDescriptor(metaDescriptorIndex, "stop_all_background_tasks").inputSchema,
      { description: "Stop all running tasks and persist state." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "stop_all_background_tasks", rawArgs, ctx),
  },
  {
    op: "delete_task",
    schema: extendSchemaWithOp("delete_task", ensureDescriptor(metaDescriptorIndex, "delete_background_task").inputSchema,
      { description: "Delete a finished task and its artifacts; stop running tasks first." }),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "delete_background_task", rawArgs, ctx),
  },
  {
    op: "list_tasks",
    schema: extendSchemaWithOp(
      "list_tasks",
      ensureDescriptor(metaDescriptorIndex, "list_background_tasks").inputSchema,
      { description: "List background tasks with status." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "list_background_tasks", rawArgs, ctx),
  },
  {
    op: "task_result",
    schema: extendSchemaWithOp(
      "task_result",
      ensureDescriptor(metaDescriptorIndex, "get_background_task_result").inputSchema,
      { description: "Status and result of a task." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "get_background_task_result", rawArgs, ctx),
  },
  {
    op: "performance_report",
    schema: extendSchemaWithOp(
      "performance_report",
      ensureDescriptor(metaDescriptorIndex, "performance_report").inputSchema,
      { description: "Summarize diagnostics spans and tool latencies of the current or latest session." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "performance_report", rawArgs, ctx),
  },
];

const systemOperationHandlers = createOperationHandlers(systemOperations);

export const systemModuleGroup = defineToolModule({
  domain: "system",
  summary: "Grouped machine control and background task orchestration.",
  supportedPlatforms: ["c64u", "u2", "vice"],
  resources: ["c64://guide/bootstrap"],
  prompts: ["memory-debug"],
  defaultTags: ["system", "control"],
  workflowHints: [
    "Use pause/resume around invasive memory changes, and explain the impact of resets or power changes.",
    "Combine background task operations with list_tasks to monitor long-running diagnostics.",
  ],
  tools: [
    {
      name: "c64_system",
      description: "Power, reset, pause, and background tasks. Ultimate menu: toggle it, or read the visible menu's characters and colours (needs firmware support) on C64U/U64 or U2.",
      summary: "Manages machine state (pause, reset, power), the Ultimate menu, and background tasks.",
      inputSchema: discriminatedUnionSchema({
        description: "System operations.",
        variants: systemOperations.map((operation) => operation.schema),
      }),
      operationEffects: {
        pause: "write", resume: "write", reset: "write", reboot: "destructive", poweroff: "destructive",
        power_cycle: "destructive", menu: "write", read_menu_screen: "read", start_task: "write",
        stop_task: "read", stop_all_tasks: "read", delete_task: "write", list_tasks: "read", task_result: "read", performance_report: "read",
      },
      effectOf: (op, args) => (op === "start_task" ? taskOperationEffect((args as { operation?: unknown }).operation) : undefined),
      tags: ["system", "control", "grouped"],
      operationPlatforms: { poweroff: ["c64u", "vice"], menu: ["c64u", "u2"], read_menu_screen: ["c64u", "u2"] },
      operationToolNames: { poweroff: "poweroff", pause: "pause", resume: "resume", menu: "menu_button", read_menu_screen: "read_menu_screen" },
      examples: [
        {
          name: "Soft reset",
          description: "Issue a soft reset without cutting power",
          arguments: { op: "reset" },
        },
        {
          name: "Start background screen capture",
          description: "Launch a recurring read_screen task",
          arguments: {
            op: "start_task",
            name: "screen_poll",
            operation: "read_screen",
            intervalMs: 2000,
          },
        },
        {
          name: "Inspect performance trace",
          description: "Summarize the current session diagnostics for profiling",
          arguments: { op: "performance_report", scope: "current" },
        },
      ],
      execute: createOperationDispatcher<GenericOperationMap>(
        "c64_system",
        systemOperationHandlers,
      ),
    },
  ],
});
