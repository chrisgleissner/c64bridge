import { defineToolModule } from "./types.js";
import { objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";

import type { StopOutcome, StreamInterface, StreamKind } from "../streamLink.js";
import { linkResult, soundStreamProperties, streamOptionsOf, videoStreamProperties } from "./streamArgs.js";

const streamIdentifierSchema = stringSchema({
  description: "Stream type to control (video/audio/debug).",
  enum: ["video", "audio", "debug"],
});

const streamStartArgsSchema = objectSchema({
  description: "Arguments for starting an Ultimate streaming session.",
  properties: {
    stream: streamIdentifierSchema,
    target: stringSchema({
      description: "UDP stream destination: IPv4 address or hostname, optional :port (1-65535), e.g. 192.168.1.10:11000. Sent unencrypted.",
      minLength: 1,
    }),
    ...soundStreamProperties,
    ...videoStreamProperties,
  },
  required: ["stream", "target"],
  additionalProperties: false,
});

const streamStopArgsSchema = objectSchema({
  description: "Arguments for stopping an Ultimate streaming session.",
  properties: {
    stream: streamIdentifierSchema,
    interface: optionalSchema(stringSchema({
      description: "Default: both.",
      enum: ["ethernet", "wifi"],
    })),
    target: optionalSchema(stringSchema({ description: "Receiver of a stream that another program started and the user wants to end; without it only streams of this server end.", minLength: 1 })),
  },
  required: ["stream"],
  additionalProperties: false,
});

const INTERFACE_NAMES: Record<StreamInterface, string> = { ethernet: "Ethernet", wifi: "Wi-Fi" };

const STREAM_TARGET_FORMS = "an IPv4 address or hostname with an optional :port (1-65535), e.g. 192.168.1.10, 192.168.1.10:11000 or pc.local:11000";
const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function validateStreamTarget(target: string): void {
  const fail = (): never => {
    throw new ToolValidationError(
      `Invalid parameter 'target' (${JSON.stringify(target)}): expected ${STREAM_TARGET_FORMS}.`,
      { path: "target" },
    );
  };
  const parts = target.split(":");
  if (parts.length > 2) fail();
  const [host, port] = parts;
  if (port !== undefined) {
    if (!/^\d{1,5}$/.test(port)) fail();
    const n = Number(port);
    if (n < 1 || n > 65535) fail();
  }
  if (!host || host.length > 253) fail();
  const labels = host.split(".");
  if (!labels.every((label) => HOST_LABEL.test(label))) fail();
  if (/^[\d.]+$/.test(host)) {
    // Numeric-only: must be a proper dotted IPv4 address.
    const octets = labels;
    if (octets.length !== 4 || !octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255)) fail();
  }
}

function toRecord(details: unknown): Record<string, unknown> | undefined {
  if (details && typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return undefined;
}

function withFailureReason(message: string, details: unknown): string {
  const record = toRecord(details);
  const body = toRecord(record?.data) ?? toRecord(record?.response) ?? record;
  const errors = body?.errors;
  const reason = Array.isArray(errors) && errors.length > 0
    ? errors.map(String).join("; ")
    : record?.message ?? record?.reason ?? (typeof details === "string" ? details : undefined);
  return typeof reason === "string" && reason.length > 0 ? `${message}: ${reason}` : message;
}

/** What became of the stream on one interface. */
function stopSentence(stream: string, outcome: StopOutcome): string {
  const over = `The ${stream} stream over ${INTERFACE_NAMES[outcome.interface]}`;
  const to = outcome.receiver ? ` to ${outcome.receiver}` : "";
  switch (outcome.result) {
    case "left":
      return `${over} goes to ${outcome.receiver}, and C64 Bridge did not start it, so it was left running. If the user wants to end it, repeat with target "${outcome.receiver}".`;
    case "failed":
      return `${over}${to} could not be stopped: ${outcome.reason}.`;
    case "stopped":
      if (outcome.running === false) return `${over}${to} was not running${outcome.own ? " any more" : ""}.`;
      if (outcome.own) return `${over}${to} was stopped.`;
      return outcome.receiver ? `${over} went to ${outcome.receiver} and was stopped.` : `Stream ${stream} stop requested.`;
  }
}

export const streamingModule = defineToolModule({
  domain: "streaming",
  summary: "Long-running or streaming workflows such as audio capture or SID playback monitoring.",
  resources: [
    "c64://sound/sid/spec",
    "c64://guide/index",
  ],
  prompts: ["sid-music"],
  defaultLifecycle: "stream",
  defaultTags: ["stream", "monitoring"],
  supportedPlatforms: ["c64u"] as const,
  workflowHints: [
    "Use streaming tools for long-running capture or monitoring workflows such as audio verification.",
    "Clarify that streams keep running until stopped so the user can manage resources.",
  ],
  tools: [
    {
      name: "stream_start",
      description: "Start an Ultimate streaming session (video/audio/debug) sending an unencrypted UDP stream from the device to an IPv4 address or hostname with an optional :port. See c64://guide/index for usage notes.",
      summary: "Validates stream arguments and forwards the request to firmware, returning status metadata.",
      inputSchema: streamStartArgsSchema.jsonSchema,
      tags: ["stream", "start"],
      prerequisites: [],
      examples: [
        { name: "Start audio", description: "Send audio to the receiving host 192.168.1.10:11001", arguments: { stream: "audio", target: "192.168.1.10:11001" } },
      ],
      workflowHints: [
        "Use when the user wants to begin audio/video capture; restate the destination target so they know where to listen.",
        "Remind them to stop the stream after gathering enough data.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = streamStartArgsSchema.parse(args ?? {});
          validateStreamTarget(parsed.target);
          ctx.logger.info("Starting Ultimate stream", {
            stream: parsed.stream,
            target: parsed.target,
          });

          const result = await ctx.client.streamStart(parsed.stream as StreamKind, parsed.target, streamOptionsOf(parsed));
          if (!result.success) {
            throw new ToolExecutionError(withFailureReason("C64 backend reported failure while starting stream", result.details), {
              details: toRecord(result.details),
            });
          }

          const { link } = result;
          const over = link ? ` over ${INTERFACE_NAMES[link.interface]} (${link.format})` : "";
          return textResult([`Stream ${parsed.stream} started toward ${parsed.target}${over}.`, ...(link?.notes ?? [])].join(" "), {
            success: true,
            stream: parsed.stream,
            target: parsed.target,
            ...(link ? linkResult(link) : {}),
            ...(link && link.notes.length > 0 ? { warnings: link.notes } : {}),
            details: toRecord(result.details) ?? null,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "stream_stop",
      description: "Stop an Ultimate streaming session (video/audio/debug).",
      summary: "Requests the firmware to stop the specified stream and returns completion metadata.",
      inputSchema: streamStopArgsSchema.jsonSchema,
      tags: ["stream", "stop"],
      prerequisites: ["stream_start"],
      examples: [
        { name: "Stop audio", description: "Stop audio stream", arguments: { stream: "audio" } },
      ],
      workflowHints: [
        "Call after a monitoring session to release resources; confirm whether the firmware acknowledged the stop.",
      ],
      async execute(args, ctx) {
        try {
          const parsed = streamStopArgsSchema.parse(args ?? {});
          if (parsed.target !== undefined) validateStreamTarget(parsed.target as string);
          ctx.logger.info("Stopping Ultimate stream", {
            stream: parsed.stream,
          });

          const result = await ctx.client.streamStop(parsed.stream as StreamKind, parsed.interface as StreamInterface | undefined, parsed.target as string | undefined);
          const { outcomes = [], warnings = [] } = result;
          const sentences = outcomes.map((outcome) => stopSentence(parsed.stream as string, outcome));
          if (!result.success) {
            const message = withFailureReason("C64 backend reported failure while stopping stream", result.details);
            throw new ToolExecutionError(sentences.length > 0 ? [...sentences, ...warnings].join(" ") : message, { details: toRecord(result.details) });
          }

          return textResult(`${sentences.length > 0 ? sentences.join(" ") : result.outcomes ? `No ${parsed.stream} stream${parsed.target ? ` toward ${parsed.target}` : ""} runs.` : `Stream ${parsed.stream} stop requested.`}${warnings.map((text) => ` ${text}`).join("")}`, {
            success: true,
            stream: parsed.stream,
            ...(outcomes.length > 0 ? { interfaces: outcomes.filter((outcome) => outcome.result === "stopped").map((outcome) => outcome.interface) } : {}),
            ...(outcomes.some((outcome) => outcome.result === "left") ? { left: outcomes.filter((outcome) => outcome.result === "left").map(({ interface: link, receiver }) => ({ interface: link, receiver })) } : {}),
            ...(warnings.length > 0 ? { warnings } : {}),
            details: toRecord(result.details) ?? null,
          });
        } catch (error) {
          if (error instanceof ToolError) {
            return toolErrorResult(error);
          }
          return unknownErrorResult(error);
        }
      },
    },
  ],
});
