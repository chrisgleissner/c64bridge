// c64_sound offline converter (roadmap F5): WAV to Ultimate Audio sampler data. No backend is used.
import { addressNumberSchema, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { PROPERTIES } from "./sidsourceShared.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { readHostFile } from "../hostPaths.js";
import { validateAssetName, writeOutputFiles } from "../assets/output.js";
import { MAX_ASSET_FILE_BYTES } from "../assets/model.js";
import { parseWav } from "../assets/wav.js";
import { convertSample, sampleInclude } from "../assets/sampler.js";

type Args = { inputPath: string; outputDir: string; name: string; overwrite?: boolean; sampleRate?: number; bits?: number; channels?: string; reuOffset?: number; platform?: string };

const convertSampleArgs = objectSchema<Record<string, unknown>>({
  description: "WAV to sampler PCM. Offline.",
  properties: {
    op: literalSchema("convert_sample"),
    inputPath: PROPERTIES.inputPath,
    outputDir: PROPERTIES.outputDir,
    name: PROPERTIES.name,
    overwrite: PROPERTIES.overwrite,
    sampleRate: optionalSchema(numberSchema({ integer: true })),
    bits: optionalSchema(numberSchema({ integer: true })),
    channels: optionalSchema(stringSchema({ enum: ["mono", "stereo"] })),
    reuOffset: optionalSchema(addressNumberSchema()),
    platform: optionalSchema(stringSchema({ enum: ["u64", "c64u"] })),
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
        const args = convertSampleArgs.parse(rawArgs) as unknown as Args;
        const name = validateAssetName(args.name);
        if (args.bits !== undefined && args.bits !== 8 && args.bits !== 16) throw new ToolValidationError("bits must be 8 or 16.", { path: "$.bits" });
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(args.inputPath)) throw new ToolValidationError("inputPath must be a local file path; URLs are not fetched.", { path: "$.inputPath" });
        const audio = parseWav(await readHostFile(args.inputPath, { maxBytes: MAX_ASSET_FILE_BYTES }));
        const result = convertSample(audio, {
          rate: args.sampleRate ?? 22007, bits: args.bits ?? 8, channels: args.channels === "stereo" ? "stereo" : "mono", reuOffset: args.reuOffset ?? 0,
          platform: args.platform === "c64u" ? "c64u" : "u64",
        });
        const files = writeOutputFiles(args.outputDir, [
          { name: `${name}.pcm`, data: result.pcm },
          { name: `${name}.inc`, data: sampleInclude(name, result) },
        ], { overwrite: args.overwrite, inputs: [args.inputPath], keep: true });
        return jsonResult({
          divider: result.divider, rate: result.rate, expectedRate: result.expectedRate, platform: result.platform, sourceRate: result.sourceRate, sourceChannels: result.sourceChannels,
          bits: result.bits, channels: result.channels, frames: result.frames, length: result.length,
          control: result.control, startAddress: result.startAddress,
          ...(result.startAddressB !== undefined ? { startAddressB: result.startAddressB } : {}), files, verifiedOnHardware: false,
          ...(result.warnings.length ? { warnings: result.warnings } : {}),
        }, { success: true, length: result.length });
      } catch (error) {
        return error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error);
      }
    },
  },
];
