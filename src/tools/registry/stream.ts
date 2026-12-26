import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
} from "../types.js";
import { streamingModule } from "../streaming.js";
import { jsonResult } from "../responses.js";
import { cancelledResult } from "../types.js";
import { toolErrorResult, ToolError, unknownErrorResult } from "../errors.js";
import { literalSchema, numberSchema, objectSchema, optionalSchema } from "../schema.js";
import {
  buildDescriptorIndex,
  ensureDescriptor,
  extendSchemaWithOp,
  createOperationHandlers,
  invokeModuleTool,
  type GroupedOperationConfig,
  type GenericOperationMap,
} from "./utils.js";

const streamingDescriptorIndex = buildDescriptorIndex(streamingModule);

const statusArgsSchema = objectSchema({
  description: "Whether a video stream runs on the Stream VIC to group (listens only; newest packet older than 200 ms = stopped), and every stream the device sends, where the firmware lists them.",
  properties: {
    op: literalSchema("status"),
    listenMs: optionalSchema(numberSchema({ description: "Listening time.", integer: true, minimum: 100, maximum: 2000, default: 500 }), 500),
  },
  required: ["op"],
  additionalProperties: false,
});

const streamOperations: GroupedOperationConfig[] = [
  {
    op: "status",
    schema: statusArgsSchema.jsonSchema,
    handler: async (rawArgs, ctx) => {
      try {
        const parsed = statusArgsSchema.parse(rawArgs);
        const status = await ctx.client.videoStreamStatus({ listenMs: parsed.listenMs ?? 500, signal: ctx.signal });
        return jsonResult({ backend: "c64u", ...status }, { success: true, running: status.running });
      } catch (error) {
        if (ctx.signal?.aborted) return cancelledResult("The status check was cancelled by the client.");
        if (error instanceof ToolError) return toolErrorResult(error);
        return unknownErrorResult(error);
      }
    },
  },
  {
    op: "start",
    schema: extendSchemaWithOp(
      "start",
      ensureDescriptor(streamingDescriptorIndex, "stream_start").inputSchema,
      { description: "Start an Ultimate streaming session. The device sends an unencrypted UDP stream to the target (IPv4 address or hostname, optional :port)." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(streamingModule, "stream_start", rawArgs, ctx),
  },
  {
    op: "stop",
    schema: extendSchemaWithOp(
      "stop",
      ensureDescriptor(streamingDescriptorIndex, "stream_stop").inputSchema,
      { description: "Stop an active Ultimate streaming session." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(streamingModule, "stream_stop", rawArgs, ctx),
  },
];

const streamOperationHandlers = createOperationHandlers(streamOperations);

export const streamModule = defineToolModule({
  domain: "stream",
  summary: "Grouped streaming helpers for starting and stopping Ultimate capture sessions.",
  resources: ["c64://guide/index", "c64://sound/sid/spec"],
  prompts: ["sid-music"],
  defaultTags: ["stream", "monitor"],
  workflowHints: [
    "Confirm stream targets for the user so they can connect their tooling.",
    "Remind users to stop streams when capture completes to free resources.",
  ],
  tools: [
    {
      name: "c64_stream",
      description: "Grouped entry point for starting and stopping Ultimate streaming sessions.",
      summary: "Start or stop audio/video/debug streaming in a single tool.",
      inputSchema: discriminatedUnionSchema({
        description: "Streaming operations.",
        variants: streamOperations.map((operation) => operation.schema),
      }),
      operationEffects: { start: "write", stop: "write", status: "read" },
      tags: ["stream", "monitor", "grouped"],
      examples: [
        {
          name: "Start audio stream",
          description: "Send audio to the receiving host",
          arguments: { op: "start", stream: "audio", target: "192.168.1.10:11001" },
        },
        {
          name: "Stop audio stream",
          description: "Stop streaming",
          arguments: { op: "stop", stream: "audio" },
        },
      ],
      execute: createOperationDispatcher<GenericOperationMap>(
        "c64_stream",
        streamOperationHandlers,
      ),
    },
  ],
});
