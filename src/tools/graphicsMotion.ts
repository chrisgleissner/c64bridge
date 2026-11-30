// c64_graphics analyze_motion (roadmap T12 part 2). The analysis itself is pure and lives in src/testing/motion.ts.
import path from "node:path";
import { arraySchema, booleanSchema, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import { cancelledResult, type ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { readHostFile } from "../hostPaths.js";
import { loadRgbaImage } from "../assets/model.js";
import { SEQUENCE_MANIFEST, type SequenceManifest } from "../assets/sequence.js";
import { MotionAnalyzer, rgbaToPaletteFrame, type SpriteRegion } from "../testing/motion.js";

const analyzeMotionArgs = objectSchema({
  description: "Analyse capture_sequence frames.",
  properties: {
    op: literalSchema("analyze_motion"),
    sequenceDir: stringSchema(),
    sprites: optionalSchema(arraySchema(arraySchema(numberSchema({ integer: true, minimum: 0 }), { minItems: 5, maxItems: 5 }), { maxItems: 32, description: "[x,y,w,h,color]" })),
    scroll: optionalSchema(booleanSchema()),
    detail: optionalSchema(booleanSchema()),
  },
  required: ["op", "sequenceDir"],
  additionalProperties: false,
});

const LIST_LIMIT = 100;
const limited = <T>(list: readonly T[]) => (list.length > LIST_LIMIT ? { total: list.length, first: list.slice(0, LIST_LIMIT) } : list);

function guard(run: () => Promise<ToolRunResult>): Promise<ToolRunResult> {
  return run().catch((error: unknown) => (error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error)));
}

export const graphicsMotionOperations: GroupedOperationConfig[] = [
  {
    op: "analyze_motion",
    schema: analyzeMotionArgs.jsonSchema,
    handler: (rawArgs, ctx) => guard(async () => {
      const args = analyzeMotionArgs.parse(rawArgs);
      let manifest: SequenceManifest;
      try {
        manifest = JSON.parse((await readHostFile(path.join(args.sequenceDir, SEQUENCE_MANIFEST), { maxBytes: 4 * 1024 * 1024 })).toString("utf8")) as SequenceManifest;
      } catch (error) {
        if (error instanceof ToolError) throw error;
        throw new ToolValidationError(`sequenceDir has no readable ${SEQUENCE_MANIFEST}; run capture_sequence first.`, { path: "$.sequenceDir" });
      }
      if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.some((f) => typeof f !== "string" || f !== path.basename(f))) {
        throw new ToolValidationError(`${SEQUENCE_MANIFEST} is not a version 1 capture_sequence manifest.`, { path: "$.sequenceDir" });
      }
      const sprites: SpriteRegion[] | undefined = args.sprites?.map(([x, y, width, height, color], i) => {
        if (width! < 1 || height! < 1 || color! > 15) throw new ToolValidationError("A sprite is [x, y, width, height, color] with width and height of at least 1 and a colour of 0 to 15.", { path: `$.sprites[${i}]` });
        return { x: x!, y: y!, width: width!, height: height!, color: color! };
      });
      const analyzer = new MotionAnalyzer({ ...(sprites ? { sprites } : {}), scroll: args.scroll === true, streamGaps: manifest.streamGaps ?? [] });
      let done = 0;
      for (const file of manifest.files) {
        if (ctx.signal?.aborted) return cancelledResult("analyze_motion was cancelled.");
        const image = await loadRgbaImage(path.join(args.sequenceDir, file), "sequenceDir");
        analyzer.push(rgbaToPaletteFrame(image.width, image.height, image.data));
        done += 1;
        ctx.reportProgress?.(done, manifest.files.length, "frames analysed");
      }
      const r = analyzer.finish();
      const detail = args.detail === true;
      const missing = manifest.framesMissingInStream;
      const warnings: string[] = [];
      if (missing === null) warnings.push("VICE frames carry no frame number, so frames lost in a stream cannot be told from frames the program dropped.");
      if (manifest.incompleteFrames?.length) warnings.push(`${manifest.incompleteFrames.length} frame(s) were incomplete in the capture.`);
      const payload = {
        frames: r.frames, width: r.width, height: r.height,
        // Frames that never reached the capture (stream loss), kept apart from what the program itself did.
        lostInStream: { framesMissingInStream: missing, gaps: manifest.streamGaps ?? [] },
        programDuplicateFrames: limited(r.duplicateFrames),
        changedPixels: { min: r.changedPixels.min, max: r.changedPixels.max, mean: r.changedPixels.mean, ...(detail ? { perFrame: r.changedPixels.perFrame } : {}) },
        ...(r.scroll ? {
          scroll: {
            vector: r.scroll.vector, judderFrames: limited(r.scroll.judderFrames), unmatchedFrames: limited(r.scroll.unmatchedFrames),
            ...(detail ? { perFrame: r.scroll.perFrame } : {}),
          },
          tearing: limited(r.tearing ?? []),
        } : {}),
        ...(r.sprites ? { sprites: r.sprites.map((s) => ({ name: s.name, visibleFrames: s.visibleFrames, percent: s.percent, toggles: s.toggles, hiddenFrames: limited(s.hiddenFrames), ...(detail ? { visible: s.visible } : {}) })) } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
      return jsonResult(payload, { success: true, frames: r.frames });
    }),
  },
];
