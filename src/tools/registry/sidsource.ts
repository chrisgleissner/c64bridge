import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { renderSample, sampleWav } from "sidsource/pcm";
import { defaultHostOutputDir, resolveHostChildPath, resolveHostPath } from "../../hostPaths.js";
import { hostSidSourceReadOptions } from "../../sidsourceHost.js";
import { cancelledResult, createOperationDispatcher, defineToolModule, discriminatedUnionSchema } from "../types.js";
import { literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema } from "../schema.js";
import { ToolError, ToolValidationError, toolErrorResult } from "../errors.js";
import { jsonResult } from "../responses.js";
import { sidsourceOperationEffects, sidsourceOperations } from "../sidsourceOperations.js";
import { createOperationHandlers, type GenericOperationMap, type GroupedOperationConfig } from "./utils.js";

/** Score operations that play on the machine; they belong to c64_sound. */
export const PLAYBACK_OPS: ReadonlySet<string> = new Set(["play", "audition_sfx"]);

/** The highest rate of the method `volume_fast`; the others end at 8000 Hz. */
const MAX_SAMPLE_RATE = 10_000;

const sampleRenderArgsSchema = objectSchema({
  description: "Render a SIDSOURCE sample to WAV.",
  properties: {
    op: literalSchema("sample_render"),
    definition: optionalSchema(objectSchema({ properties: {}, additionalProperties: true })),
    rate: optionalSchema(numberSchema({ integer: true, minimum: 16, maximum: MAX_SAMPLE_RATE }), 4000),
    outputDir: optionalSchema(stringSchema({ minLength: 1 })),
  },
  required: ["op"],
});

const scoreOperations: GroupedOperationConfig[] = [
  ...sidsourceOperations.filter(({ op }) => !PLAYBACK_OPS.has(op)),
  {
    op: "sample_render",
    schema: sampleRenderArgsSchema.jsonSchema,
    handler: async (rawArgs, ctx) => {
      try {
        const { definition, rate, outputDir } = sampleRenderArgsSchema.parse(rawArgs);
        if (ctx.signal?.aborted) return cancelledResult();
        const sample = renderSample(definition ?? { kit: "kick" }, rate ?? 4000, hostSidSourceReadOptions, MAX_SAMPLE_RATE);
        const dir = outputDir ? resolveHostPath(outputDir, { purpose: "write" }) : defaultHostOutputDir("artifacts", "samples");
        await mkdir(dir, { recursive: true });
        const outputPath = resolveHostChildPath(dir, `sample-${randomUUID()}.wav`);
        await writeFile(outputPath, sampleWav(sample), { flag: "wx", signal: ctx.signal });
        return jsonResult({ outputPath, stats: sample.stats });
      } catch (error) {
        if (ctx.signal?.aborted) return cancelledResult();
        return toolErrorResult(error instanceof ToolError ? error :
          new ToolValidationError(error instanceof Error ? error.message : String(error)));
      }
    },
  },
];

const SCORE_OPS: ReadonlySet<string> = new Set(scoreOperations.map(({ op }) => op));

/**
 * The tool that runs a call. c64_sound held the score operations before c64_sidsource existed; a call with
 * the old name still works, but tools/list no longer names the operation there.
 */
export function currentToolName(name: string, op: string | undefined): string {
  return name === "c64_sidwave" || (name === "c64_sound" && op !== undefined && SCORE_OPS.has(op)) ? "c64_sidsource" : name;
}

export const sidsourceModuleGroup = defineToolModule({
  domain: "audio",
  summary: "SIDSource score operations on the host.",
  supportedPlatforms: ["c64u", "u2", "vice"],
  resources: ["c64://sound/sidsource/quick", "c64://sound/sidsource/spec", "c64://sound/sid/file-format"],
  prompts: ["sid-music"],
  defaultTags: ["sid", "audio"],
  workflowHints: [
    "Validate a score before compiling it; play it with c64_sound.",
  ],
  tools: [
    {
      name: "c64_sidsource",
      description: "Write, check, convert, compile, render and analyse SIDSource scores and other music files on the host, without playing them (playback: c64_sound).",
      summary: "Composes, validates, converts, compiles, renders and analyses music on the host.",
      inputSchema: discriminatedUnionSchema({
        description: "Score operations.",
        variants: scoreOperations.map((operation) => operation.schema),
      }),
      operationEffects: {
        ...Object.fromEntries(Object.entries(sidsourceOperationEffects).filter(([op]) => SCORE_OPS.has(op))),
        sample_render: "write",
      },
      // Verifying a preservation bundle only reads it.
      effectOf: (op, args) => (op === "preserve" && (args as { action?: unknown }).action === "verify" ? "read" : undefined),
      tags: ["sid", "audio", "grouped"],
      examples: [
        {
          name: "List formats",
          description: "See which music formats can be converted, with what each conversion loses",
          arguments: { op: "formats" },
        },
        {
          name: "Validate a score",
          description: "Check a SIDSource score before it is compiled",
          arguments: { op: "validate", sidsource: "sidsource: 1.7\nvoices:\n  - { id: 1, waveform: triangle, patterns: { main: { notes: [C4, E4, G4] } } }\ntimeline:\n  - { bars: 1, layers: { v1: main } }\n" },
        },
      ],
      execute: createOperationDispatcher<GenericOperationMap>(
        "c64_sidsource",
        createOperationHandlers(scoreOperations),
      ),
    },
  ],
});
