// c64_graphics analyze_motion (roadmap T12 part 2). The analysis itself is pure and lives in src/testing/motion.ts.
import path from "node:path";
import { arraySchema, booleanSchema, literalSchema, objectSchema, optionalSchema, stringSchema, type Schema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import { cancelledResult, type JsonSchema, type ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { readHostFile } from "../hostPaths.js";
import { loadRgbaImage } from "../assets/model.js";
import { SEQUENCE_MANIFEST, type SequenceManifest } from "../assets/sequence.js";
import { MotionAnalyzer, rgbaToPaletteFrame, type SpriteRegion } from "../testing/motion.js";

const MAX_FILES = 2000;
const MAX_SPRITES = 32;
const MAX_DIMENSION = 1024;
const SPRITE_MINIMUMS = [0, 0, 1, 1, 0];

/** [x, y, width, height, color] in frame pixels: width and height at least 1, color 0 to 15. */
const spriteRectSchema: Schema<readonly number[]> = {
  jsonSchema: {
    type: "array",
    prefixItems: SPRITE_MINIMUMS.map((minimum, i) => (i === 4 ? { maximum: 15 } : { minimum })),
  } as JsonSchema,
  parse(value, path = "$") {
    const ok = Array.isArray(value) && value.length === 5 && value.every((v, i) => Number.isInteger(v) && v >= SPRITE_MINIMUMS[i]! && (i !== 4 || v <= 15));
    if (!ok) throw new ToolValidationError("A sprite is [x, y, width, height, color]: integers, x and y at least 0, width and height at least 1, color 0 to 15.", { path });
    return value as number[];
  },
};

/** [x, y, width, height] in frame pixels. */
const regionSchema: Schema<readonly number[]> = {
  jsonSchema: { type: "array" } as JsonSchema,
  parse(value, path = "$") {
    const ok = Array.isArray(value) && value.length === 4 && value.every((v, i) => Number.isInteger(v) && v >= SPRITE_MINIMUMS[i]!);
    if (!ok) throw new ToolValidationError("region is [x, y, width, height]: integers, x and y at least 0, width and height at least 1.", { path });
    return value as number[];
  },
};

const analyzeMotionArgs = objectSchema({
  description: "Task-capable. Rows that change, flicker, stand still or scroll; judder, stalls, tearing, sprite visibility.",
  properties: {
    op: literalSchema("analyze_motion"),
    sequenceDir: stringSchema(),
    sprites: optionalSchema(arraySchema(spriteRectSchema)),
    scroll: optionalSchema(booleanSchema()),
    region: optionalSchema(regionSchema),
    detail: optionalSchema(booleanSchema()),
  },
  required: ["op", "sequenceDir"],
  additionalProperties: false,
});

/** Raster line of the first row. Known for the PAL canvas of VICE only: its row 50 is raster line 51, the first text line. */
const rasterLineOfRow0 = ({ backend, width, height }: SequenceManifest): number | undefined => (backend === "vice" && width === 504 && height === 312 ? 1 : undefined);

const LIST_LIMIT = 100;
const AREA_LIMIT = 20;
const limited = <T>(list: readonly T[], limit = LIST_LIMIT) => (list.length > limit ? { total: list.length, first: list.slice(0, limit) } : list);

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
      if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > MAX_FILES || !Number.isInteger(manifest.width) || !Number.isInteger(manifest.height) || manifest.width < 1 || manifest.height < 1 || manifest.width > MAX_DIMENSION || manifest.height > MAX_DIMENSION || manifest.files.some((f) => typeof f !== "string" || f !== path.basename(f))) {
        throw new ToolValidationError(`${SEQUENCE_MANIFEST} is not a version 1 capture_sequence manifest with 1 to ${MAX_FILES} files of at most ${MAX_DIMENSION}x${MAX_DIMENSION} pixels.`, { path: "$.sequenceDir" });
      }
      if (args.sprites && args.sprites.length > MAX_SPRITES) throw new ToolValidationError(`At most ${MAX_SPRITES} sprites.`, { path: "$.sprites" });
      const sprites: SpriteRegion[] | undefined = args.sprites?.map(([x, y, width, height, color]) => ({ x: x!, y: y!, width: width!, height: height!, color: color! }));
      // Pictures without frame numbers are not consecutive video frames, so a step between them is not the speed of a scroll.
      const consecutive = manifest.framesMissingInStream !== null;
      const [x, y, width, height] = args.region ?? [];
      const region = args.region ? { x: x!, y: y!, width: width!, height: height! } : undefined;
      const analyzer = new MotionAnalyzer({ ...(sprites ? { sprites } : {}), ...(region ? { region } : {}), scroll: args.scroll === true && consecutive, streamGaps: manifest.streamGaps ?? [] });
      let done = 0;
      for (const file of manifest.files) {
        if (ctx.signal?.aborted) return cancelledResult("analyze_motion was cancelled.");
        const image = await loadRgbaImage(path.join(args.sequenceDir, file), "sequenceDir");
        if (image.width !== manifest.width || image.height !== manifest.height) {
          throw new ToolValidationError(`${file} is ${image.width}x${image.height}, but ${SEQUENCE_MANIFEST} says ${manifest.width}x${manifest.height}.`, { path: "$.sequenceDir" });
        }
        analyzer.push(rgbaToPaletteFrame(image.width, image.height, image.data));
        done += 1;
        ctx.reportProgress?.(done, manifest.files.length, "frames analysed");
      }
      const r = analyzer.finish();
      const detail = args.detail === true;
      const missing = manifest.framesMissingInStream;
      const warnings: string[] = [];
      if (missing === null) {
        warnings.push("The pictures carry no frame number, so they are not known to be consecutive video frames; duplicates and changes between them can come from the capture.");
        if (args.scroll === true) warnings.push("Scroll and tearing were not measured, because they need consecutive frames. Capture the sequence again while the program runs and no debugger checkpoint is set.");
      }
      if (manifest.incompleteFrames?.length) warnings.push(`${manifest.incompleteFrames.length} frame(s) were incomplete in the capture.`);
      const firstLine = rasterLineOfRow0(manifest);
      const payload = {
        frames: r.frames, width: r.width, height: r.height,
        ...(firstLine !== undefined ? { rasterLineOfRow0: firstLine } : {}),
        still: limited(r.areas.still, AREA_LIMIT),
        changing: limited(consecutive ? r.areas.changing : r.areas.changing.map(({ rows, columns, changes }) => ({ rows, columns, changes })), AREA_LIMIT),
        // Frames that never reached the capture (stream loss), kept apart from what the program itself did.
        lostInStream: { framesMissingInStream: missing, gaps: manifest.streamGaps ?? [] },
        programDuplicateFrames: limited(r.duplicateFrames),
        changedPixels: { min: r.changedPixels.min, max: r.changedPixels.max, mean: r.changedPixels.mean, ...(detail ? { perFrame: r.changedPixels.perFrame } : {}) },
        ...(r.scroll ? {
          scroll: {
            vector: r.scroll.vector, judderFrames: limited(r.scroll.judderFrames), unmatchedFrames: limited(r.scroll.unmatchedFrames),
            ...(detail ? { perFrame: r.scroll.perFrame } : {}),
          },
          ...(r.bands?.length ? { bands: limited(r.bands) } : {}), tearing: limited(r.tearing ?? []),
        } : {}),
        ...(r.sprites ? { sprites: r.sprites.map((s) => ({ name: s.name, visibleFrames: s.visibleFrames, percent: s.percent, toggles: s.toggles, hiddenFrames: limited(s.hiddenFrames), ...(detail ? { visible: s.visible } : {}) })) } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
      return jsonResult(payload, { success: true, frames: r.frames });
    }),
  },
];
