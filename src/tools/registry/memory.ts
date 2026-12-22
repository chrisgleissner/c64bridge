import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
} from "../types.js";
import {
  memoryModule,
  memoryOperationHandlers as groupedMemoryHandlers,
  listBasicArgsSchema,
  disassembleArgsSchema,
  copyMemoryArgsSchema,
  fillMemoryArgsSchema,
  searchMemoryArgsSchema,
  compareMemoryArgsSchema,
  saveMemoryArgsSchema,
} from "../memory.js";
import { executeFindVariable, findVariableArgsSchema } from "../findVariable.js";
import { metaModule } from "../meta/index.js";
import { executeWaitUntil, waitUntilArgsJsonSchema, WAIT_UNTIL_DESCRIPTION } from "../../monitor/waitUntil.js";
import {
  buildDescriptorIndex,
  ensureDescriptor,
  extendSchemaWithOp,
  createOperationHandlers,
  invokeModuleTool,
  type GroupedOperationConfig,
  type GenericOperationMap,
} from "./utils.js";

const memoryDescriptorIndex = buildDescriptorIndex(memoryModule);
const metaDescriptorIndex = buildDescriptorIndex(metaModule);

const memoryOperations: GroupedOperationConfig[] = [
  {
    op: "read",
    schema: extendSchemaWithOp(
      "read",
      ensureDescriptor(memoryDescriptorIndex, "read").inputSchema,
      { description: "Read a range of bytes with address metadata." },
    ),
    handler: groupedMemoryHandlers.read,
  },
  {
    op: "write",
    schema: extendSchemaWithOp(
      "write",
      ensureDescriptor(memoryDescriptorIndex, "write").inputSchema,
      { description: "Write hex bytes into RAM." },
    ),
    handler: groupedMemoryHandlers.write,
  },
  {
    op: "read_screen",
    schema: extendSchemaWithOp(
      "read_screen",
      ensureDescriptor(memoryDescriptorIndex, "read_screen").inputSchema,
      { description: "Return the 40x25 text screen as ASCII." },
    ),
    handler: groupedMemoryHandlers.read_screen,
  },
  {
    op: "wait_for_text",
    schema: extendSchemaWithOp(
      "wait_for_text",
      ensureDescriptor(metaDescriptorIndex, "wait_for_screen_text").inputSchema,
      { description: "Poll the screen for a substring or regex." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "wait_for_screen_text", rawArgs, ctx),
  },
  {
    op: "wait_until",
    schema: extendSchemaWithOp("wait_until", waitUntilArgsJsonSchema, { description: WAIT_UNTIL_DESCRIPTION }),
    handler: async (rawArgs, ctx) => executeWaitUntil(rawArgs, ctx),
  },
  {
    op: "list_basic",
    schema: extendSchemaWithOp(
      "list_basic",
      listBasicArgsSchema.jsonSchema,
      { description: "List the BASIC program in memory as text." },
    ),
    handler: groupedMemoryHandlers.list_basic,
  },
  {
    op: "disassemble",
    schema: extendSchemaWithOp(
      "disassemble",
      disassembleArgsSchema.jsonSchema,
      { description: "Disassemble memory into 6502/6510 instructions, with loaded labels." },
    ),
    handler: groupedMemoryHandlers.disassemble,
  },
  {
    op: "copy_memory",
    schema: extendSchemaWithOp(
      "copy_memory",
      copyMemoryArgsSchema.jsonSchema,
      { description: "Copy a RAM region to another address." },
    ),
    handler: groupedMemoryHandlers.copy_memory,
  },
  {
    op: "fill_memory",
    schema: extendSchemaWithOp(
      "fill_memory",
      fillMemoryArgsSchema.jsonSchema,
      { description: "Fill a memory range with a repeating byte pattern." },
    ),
    handler: groupedMemoryHandlers.fill_memory,
  },
  {
    op: "search_memory",
    schema: extendSchemaWithOp(
      "search_memory",
      searchMemoryArgsSchema.jsonSchema,
      { description: "Search a memory range for a byte pattern." },
    ),
    handler: groupedMemoryHandlers.search_memory,
  },
  {
    op: "compare_memory",
    schema: extendSchemaWithOp(
      "compare_memory",
      compareMemoryArgsSchema.jsonSchema,
      { description: "Compare two memory regions and report differences." },
    ),
    handler: groupedMemoryHandlers.compare_memory,
  },
  {
    op: "save_memory",
    schema: extendSchemaWithOp(
      "save_memory",
      saveMemoryArgsSchema.jsonSchema,
      { description: "Dump a memory range to a local file (optional PRG header)." },
    ),
    handler: groupedMemoryHandlers.save_memory,
  },
  {
    op: "find_variable",
    schema: extendSchemaWithOp("find_variable", findVariableArgsSchema.jsonSchema, { description: findVariableArgsSchema.jsonSchema.description! }),
    handler: executeFindVariable,
  },
];

const memoryOperationHandlers = createOperationHandlers(memoryOperations);

export const memoryModuleGroup = defineToolModule({
  domain: "memory",
  summary: "Grouped memory, screen, and polling operations.",
  supportedPlatforms: ["c64u", "u2", "vice"],
  resources: ["c64://guide/bootstrap", "c64://basic/spec", "c64://assembly/6510-spec"],
  prompts: ["memory-debug", "basic-program", "assembly-program"],
  defaultTags: ["memory", "debug"],
  workflowHints: [
    "Pair memory operations with documentation snippets so addresses and symbols stay meaningful to the user.",
    "Confirm intent before mutating RAM and explain how the change affects the running program.",
  ],
  tools: [
    {
      name: "c64_memory",
      description: "Grouped entry point for memory I/O, screen reads, and screen polling.",
      summary: "Reads or writes RAM, captures the screen, or waits for text matches in one tool.",
      inputSchema: discriminatedUnionSchema({
        description: "Memory operations.",
        variants: memoryOperations.map((operation) => operation.schema),
      }),
      operationEffects: {
        read: "read", write: "write", read_screen: "read", wait_for_text: "read", wait_until: "read", list_basic: "read", disassemble: "read",
        copy_memory: "write", fill_memory: "write", search_memory: "read", compare_memory: "read",
        save_memory: "write", find_variable: "read",
      },
      tags: ["memory", "screen", "grouped"],
      examples: [
        {
          name: "Read colour RAM",
          description: "Read 16 bytes starting at $D800",
          arguments: { op: "read", address: "$D800", length: 16 },
        },
        {
          name: "Wait for READY prompt",
          description: "Poll until the READY. prompt appears",
          arguments: { op: "wait_for_text", pattern: "READY." },
        },
        {
          name: "Wait for a memory value",
          description: "Wait up to 10 s until the byte at $C000 is $01",
          arguments: { op: "wait_until", condition: { type: "equals", address: "$C000", bytes: "01" }, timeoutMs: 10000 },
        },
        {
          name: "Disassemble entry point",
          description: "Disassemble 20 instructions starting at $0810",
          arguments: { op: "disassemble", address: "$0810", instructionCount: 20 },
        },
        {
          name: "Copy screen RAM",
          description: "Copy 1000 bytes of screen RAM to a scratch area",
          arguments: { op: "copy_memory", source: "$0400", dest: "$C000", length: 1000 },
        },
        {
          name: "Clear screen RAM",
          description: "Fill screen RAM with space character ($20)",
          arguments: { op: "fill_memory", address: "$0400", length: 1000, pattern: "20" },
        },
        {
          name: "Search for RTS",
          description: "Find RTS ($60) instructions in BASIC ROM",
          arguments: { op: "search_memory", startAddress: "$A000", endAddress: "$BFFF", pattern: "60" },
        },
        {
          name: "Compare two buffers",
          description: "Check whether two 256-byte regions differ",
          arguments: { op: "compare_memory", address1: "$C000", address2: "$C100", length: 256 },
        },
        {
          name: "Find the lives counter",
          description: "Begin a search, lose a life in the game, then call again with test lower",
          arguments: { op: "find_variable", test: "start" },
        },
        {
          name: "Save PRG dump",
          description: "Save $0801-$CFFF as a PRG file",
          arguments: { op: "save_memory", startAddress: "$0801", endAddress: "$CFFF", filePath: "/tmp/dump.prg" },
        },
      ],
      execute: createOperationDispatcher<GenericOperationMap>(
        "c64_memory",
        memoryOperationHandlers,
      ),
    },
  ],
});
