// c64_sound offline converter (roadmap F5): WAV to Ultimate Audio sampler data. No backend is used.
import { literalSchema, numberSchema, objectSchema, optionalSchema, booleanSchema, stringSchema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { readHostFile } from "../hostPaths.js";
import { validateAssetName, writeOutputFiles } from "../assets/output.js";
import { MAX_ASSET_FILE_BYTES } from "../assets/model.js";
import { parseWav } from "../assets/wav.js";
import { convertSample, sampleInclude } from "../assets/sampler.js";

const convertSampleArgs = objectSchema({
  description: "WAV to Ultimate Audio sampler PCM (.pcm, .inc). Offline.",
  properties: {
    op: literalSchema("convert_sample"),
    inputPath: stringSchema({ description: "WAV file." }),
    outputDir: stringSchema({ description: "Output directory (created)." }),
    name: stringSchema({ description: "File base name and label prefix." }),
    overwrite: optionalSchema(booleanSchema()),
    rate: optionalSchema(numberSchema({ integer: true, minimum: 96, maximum: 96000 }), 22007),
    bits: optionalSchema(numberSchema({ integer: true }), 8),
    channels: optionalSchema(stringSchema({ enum: ["mono", "stereo"] }), "mono"),
    reuOffset: optionalSchema(numberSchema({ integer: true, minimum: 0 }), 0),
  },
  required: ["op", "inputPath", "outputDir", "name"],
  additionalProperties: false,
});

export const soundConvertOperations: GroupedOperationConfig[] = [
  {
    op: "convert_sample",
    schema: convertSampleArgs.jsonSchema,
    handler: async (rawArgs) => {
      try {
        const args = convertSampleArgs.parse(rawArgs);
        const name = validateAssetName(args.name);
        if (args.bits !== 8 && args.bits !== 16) throw new ToolValidationError("bits must be 8 or 16.", { path: "$.bits" });
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(args.inputPath)) throw new ToolValidationError("inputPath must be a local file path; URLs are not fetched.", { path: "$.inputPath" });
        const audio = parseWav(await readHostFile(args.inputPath, { maxBytes: MAX_ASSET_FILE_BYTES }));
        const result = convertSample(audio, {
          rate: args.rate ?? 22007, bits: args.bits, channels: args.channels === "stereo" ? "stereo" : "mono", reuOffset: args.reuOffset ?? 0,
        });
        const files = writeOutputFiles(args.outputDir, [
          { name: `${name}.pcm`, data: result.pcm },
          { name: `${name}.inc`, data: sampleInclude(name, result) },
        ], { overwrite: args.overwrite });
        return jsonResult({
          divider: result.divider, rate: result.rate, sourceRate: result.sourceRate, sourceChannels: result.sourceChannels,
          bits: result.bits, channels: result.channels, frames: result.frames, length: result.length,
          control: result.control, startAddress: result.startAddress, files,
          ...(result.warnings.length ? { warnings: result.warnings } : {}),
        }, { success: true, length: result.length });
      } catch (error) {
        return error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error);
      }
    },
  },
];
