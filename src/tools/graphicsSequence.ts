// c64_graphics capture_sequence and compare_frames (roadmap T12 part 1). Pure logic lives in src/assets.
import { Buffer } from "node:buffer";
import { booleanSchema, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import { cancelledResult, type ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { loadRgbaImage } from "../assets/model.js";
import { checkOutputTargets, encodePng, writeOutputFiles, type OutputFile } from "../assets/output.js";
import { compareImages, type RgbaImage } from "../assets/frameCompare.js";
import { assembleGif, gifFrame } from "../assets/gif.js";
import {
  SEQUENCE_MANIFEST, SEQUENCE_MAX_FRAMES, composeContactSheet, contactSheetThumbWidth, frameFileName, indexedToRgba,
  streamGaps, thumbnail, type SequenceManifest,
} from "../assets/sequence.js";

const BATCH = 32;
/** A frame is 1/50 s on PAL; GIF delays count hundredths of a second. */
const GIF_DELAY = 2;

const captureSequenceArgs = objectSchema({
  description: "Capture frames to numbered PNGs. Task-capable.",
  properties: {
    op: literalSchema("capture_sequence"),
    frames: numberSchema({ integer: true, minimum: 1, maximum: SEQUENCE_MAX_FRAMES }),
    outputDir: stringSchema(),
    contactSheet: optionalSchema(booleanSchema()),
    gif: optionalSchema(booleanSchema()),
    overwrite: optionalSchema(booleanSchema()),
  },
  required: ["op", "frames", "outputDir"],
  additionalProperties: false,
});

const compareFramesArgs = objectSchema({
  description: "Compare frame with golden image.",
  properties: {
    op: literalSchema("compare_frames"),
    goldenPath: stringSchema(),
    framePath: optionalSchema(stringSchema()),
    capture: optionalSchema(booleanSchema()),
    maskPath: optionalSchema(stringSchema({ description: "White ignored." })),
    tolerance: optionalSchema(numberSchema({ integer: true, minimum: 0, maximum: 255 })),
  },
  required: ["op", "goldenPath"],
  additionalProperties: false,
});

function guard(run: () => Promise<ToolRunResult>): Promise<ToolRunResult> {
  return run().catch((error: unknown) => (error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error)));
}

export const graphicsSequenceOperations: GroupedOperationConfig[] = [
  {
    op: "capture_sequence",
    schema: captureSequenceArgs.jsonSchema,
    handler: (rawArgs, ctx) => guard(async () => {
      const args = captureSequenceArgs.parse(rawArgs);
      const total = args.frames as number;
      // Refuse existing outputs before the capture starts. Frame files left from a longer earlier capture are not removed.
      const names = [
        ...Array.from({ length: total }, (_, i) => frameFileName(i)), SEQUENCE_MANIFEST,
        ...(args.contactSheet ? ["contact_sheet.png"] : []), ...(args.gif ? ["sequence.gif"] : []),
      ];
      const { dir } = checkOutputTargets(args.outputDir, names, { overwrite: args.overwrite });

      const files: OutputFile[] = [];
      const thumbs: RgbaImage[] = [];
      const gifFrames: Buffer[] = [];
      const numbers: Array<number | null> = [];
      const incomplete: number[] = [];
      const warnings = new Set<string>();
      let width = 0;
      let height = 0;
      let backend: "c64u" | "vice" = "vice";
      let source: string | undefined;
      const client = ctx.client as typeof ctx.client & { prepareVideoCapture?: (o?: { keepAliveMs?: number }) => Promise<void>; releaseVideoCapture?: () => Promise<void> };
      const keepAliveMs = 2_000;
      const hardware = ctx.platform.id === "c64u" && typeof client.prepareVideoCapture === "function";
      if (hardware) await client.prepareVideoCapture!({ keepAliveMs });
      try {
        while (numbers.length < total) {
          if (ctx.signal?.aborted) return cancelledResult("capture_sequence was cancelled; no file was written.");
          const batch = Math.min(BATCH, total - numbers.length);
          const capture = await client.captureFrames({ count: batch, includeBorder: true, ...(hardware ? { reuseSession: true, keepAliveMs } : {}) });
          backend = capture.backend;
          source = capture.source;
          for (const warning of capture.warnings ?? []) warnings.add(warning);
          if (capture.frames.length === 0) throw new ToolValidationError("The capture returned no frame.", { path: "$.frames" });
          for (const frame of capture.frames) {
            if (numbers.length >= total) break;
            if (frame.bitsPerPixel > 8 || frame.pixels.length < frame.width * frame.height) {
              throw new ToolValidationError("capture_sequence needs indexed frames with one byte per pixel.", { path: "$.op", details: { bitsPerPixel: frame.bitsPerPixel } });
            }
            if (width === 0) { width = frame.width; height = frame.height; }
            else if (frame.width !== width || frame.height !== height) {
              throw new ToolValidationError(`The frame size changed during the capture (${width}x${height} to ${frame.width}x${frame.height}).`, { path: "$.op" });
            }
            const index = numbers.length;
            const rgba = indexedToRgba(frame.pixels, width, height);
            files.push({ name: frameFileName(index), data: encodePng(width, height, rgba) });
            if (args.contactSheet) {
              const tw = contactSheetThumbWidth(total);
              thumbs.push(thumbnail({ width, height, data: rgba }, tw, Math.max(1, Math.round((tw * height) / width))));
            }
            if (args.gif) gifFrames.push(gifFrame(width, height, frame.pixels, GIF_DELAY));
            if (!frame.complete) incomplete.push(index);
            numbers.push(frame.frameNumber);
          }
          ctx.reportProgress?.(numbers.length, total, "frames captured");
        }
      } finally {
        if (hardware) await client.releaseVideoCapture?.().catch(() => undefined);
      }

      const loss = streamGaps(numbers);
      const manifest: SequenceManifest = {
        version: 1, backend, ...(source ? { source } : {}), width, height, frameCount: total,
        files: files.map((file) => file.name), frameNumbers: numbers,
        framesMissingInStream: loss.missing, streamGaps: loss.gaps, incompleteFrames: incomplete,
        ...(args.contactSheet ? { contactSheet: "contact_sheet.png" } : {}), ...(args.gif ? { gif: "sequence.gif" } : {}),
      };
      const extra: OutputFile[] = [{ name: SEQUENCE_MANIFEST, data: `${JSON.stringify(manifest, null, 2)}\n` }];
      if (args.contactSheet) {
        const sheet = composeContactSheet(thumbs);
        extra.push({ name: "contact_sheet.png", data: encodePng(sheet.width, sheet.height, sheet.data) });
      }
      if (args.gif) extra.push({ name: "sequence.gif", data: assembleGif(width, height, gifFrames) });
      if (ctx.signal?.aborted) return cancelledResult("capture_sequence was cancelled; no file was written.");
      writeOutputFiles(args.outputDir, [...files, ...extra], { overwrite: args.overwrite });
      if (loss.missing) warnings.add(`${loss.missing} video frame number(s) were skipped between captured frames: lost in the stream, or in the gap between two capture batches of ${BATCH} frames.`);
      if (incomplete.length > 0) warnings.add(`${incomplete.length} frame(s) are incomplete; missing pixels are drawn black.`);
      return jsonResult(
        {
          backend, ...(source ? { source } : {}), outputDir: dir,
          frames: total, width, height, manifest: SEQUENCE_MANIFEST,
          ...(args.contactSheet ? { contactSheet: "contact_sheet.png" } : {}), ...(args.gif ? { gif: "sequence.gif" } : {}),
          framesMissingInStream: loss.missing, incompleteFrames: incomplete.length,
          ...(warnings.size > 0 ? { warnings: [...warnings] } : {}),
        },
        { success: true, backend, frames: total },
      );
    }),
  },
  {
    op: "compare_frames",
    schema: compareFramesArgs.jsonSchema,
    handler: (rawArgs, ctx) => guard(async () => {
      const args = compareFramesArgs.parse(rawArgs);
      if (args.capture === true === (args.framePath !== undefined)) {
        throw new ToolValidationError("Give exactly one of framePath and capture: true.", { path: "$.framePath" });
      }
      const golden = await loadRgbaImage(args.goldenPath, "goldenPath");
      let frame: RgbaImage;
      let captured: { backend: string; source?: string } | undefined;
      if (args.capture === true) {
        const capture = await ctx.client.captureFrames({ count: 1, includeBorder: true });
        const first = capture.frames[0];
        if (!first || first.bitsPerPixel > 8 || first.pixels.length < first.width * first.height) {
          throw new ToolValidationError("The capture returned no indexed frame.", { path: "$.capture" });
        }
        frame = { width: first.width, height: first.height, data: indexedToRgba(first.pixels, first.width, first.height) };
        captured = { backend: capture.backend, ...(capture.source ? { source: capture.source } : {}) };
      } else {
        frame = await loadRgbaImage(args.framePath!, "framePath");
      }
      const mask = args.maskPath ? await loadRgbaImage(args.maskPath, "maskPath") : undefined;
      const result = compareImages(golden, frame, { mask, tolerance: args.tolerance });
      return jsonResult({ ...result, ...(captured ? { captured } : {}) }, { success: true, pass: result.pass });
    }),
  },
];

