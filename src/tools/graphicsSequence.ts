// c64_graphics capture_sequence and compare_frames (roadmap T12 part 1). Pure logic lives in src/assets.
import { Buffer } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { booleanSchema, literalSchema, numberSchema, objectSchema, optionalSchema, stringSchema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import { cancelledResult, type ToolExecutionContext, type ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { loadRgbaImage } from "../assets/model.js";
import { checkOutputTargets, encodePng, writeOutputFiles, type OutputFile } from "../assets/output.js";
import { encodeFrames } from "../assets/framePng.js";
import { compareImages, type RgbaImage } from "../assets/frameCompare.js";
import { assembleGif, gifFrame } from "../assets/gif.js";
import {
  SEQUENCE_MANIFEST, SEQUENCE_MAX_FRAMES, composeContactSheet, gifDelays, contactSheetThumbWidth, frameFileName, indexedToRgba,
  streamGaps, thumbnail, type SequenceManifest,
} from "../assets/sequence.js";
import type { StreamOptions } from "../streamLink.js";
import { linkResult, streamLinkProperties, streamOptionsOf } from "./streamArgs.js";


/** The crop that `area` names; screen is the 320x200 text window, which is known only for VICE. */
export function viceArea(area: string | null | undefined, ctx: ToolExecutionContext): "canvas" | "displayed" | "inner" {
  if (area !== "screen") return area === "displayed" ? "displayed" : "canvas";
  if (ctx.platform?.id !== "vice") {
    throw new ToolValidationError("area screen is only available on VICE; use the whole frame", { path: "$.area" });
  }
  return "inner";
}

const captureSequenceArgs = objectSchema({
  description: "Capture frames to numbered PNGs. Task-capable.",
  properties: {
    op: literalSchema("capture_sequence"),
    frames: numberSchema({ integer: true, minimum: 1, maximum: SEQUENCE_MAX_FRAMES }),
    outputDir: stringSchema(),
    contactSheet: optionalSchema(booleanSchema()),
    gif: optionalSchema(booleanSchema()),
    overwrite: optionalSchema(booleanSchema()),
    area: optionalSchema(stringSchema({ enum: ["canvas", "displayed", "screen"] })),
    ...streamLinkProperties,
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
      // Refuse existing outputs before the capture starts. With overwrite, stale frame files are removed after the new set is written.
      const names = [
        ...Array.from({ length: total }, (_, i) => frameFileName(i)), SEQUENCE_MANIFEST,
        ...(args.contactSheet ? ["contact_sheet.png"] : []), ...(args.gif ? ["sequence.gif"] : []),
      ];
      const stream = streamOptionsOf(args);
      const { dir } = checkOutputTargets(args.outputDir, names, { overwrite: args.overwrite, keep: true });

      const thumbs: RgbaImage[] = [];
      const gifFrames: Buffer[] = [];
      const incomplete: number[] = [];
      const warnings = new Set<string>();
      const cancelled = () => cancelledResult("capture_sequence was cancelled; no file was written.");
      const client = ctx.client as typeof ctx.client & { prepareVideoCapture?: (o?: { keepAliveMs?: number; stream?: StreamOptions }) => Promise<void>; releaseVideoCapture?: () => Promise<readonly string[] | void>; dropReleaseNotes?: () => void };
      const hardware = ctx.platform.id === "c64u" && typeof client.prepareVideoCapture === "function";
      let capture;
      let released: readonly string[] = [];
      try {
        if (hardware) await client.prepareVideoCapture!({ keepAliveMs: 2_000, stream });
        if (ctx.signal?.aborted) return cancelled();
        // One continuous capture for the whole sequence, so that gaps in the frame numbers are real stream loss.
        capture = await client.captureFrames({ count: total, area: viceArea(args.area, ctx), sequence: true, stream, signal: ctx.signal, ...(hardware ? { reuseSession: true, keepAliveMs: 2_000 } : {}) });
      } catch (error) {
        if (ctx.signal?.aborted) return cancelled();
        throw error;
      } finally {
        if (hardware) released = (await client.releaseVideoCapture?.().catch(() => undefined)) ?? [];
      }
      const backend = capture.backend;
      const source = capture.source;
      for (const warning of [...(capture.warnings ?? []), ...released]) warnings.add(warning);
      if (capture.frames.length === 0) throw new ToolValidationError("The capture returned no frame.", { path: "$.frames" });
      const captured = capture.frames.slice(0, total);
      const numbers: Array<number | null> = captured.map((frame) => frame.frameNumber);
      const delays = gifDelays(numbers);
      const width = captured[0]!.width;
      const height = captured[0]!.height;
      let index = 0;
      for (const frame of captured) {
        if (ctx.signal?.aborted) return cancelled();
        if (frame.bitsPerPixel > 8 || frame.pixels.length < frame.width * frame.height) {
          throw new ToolValidationError("capture_sequence needs indexed frames with one byte per pixel.", { path: "$.op", details: { bitsPerPixel: frame.bitsPerPixel } });
        }
        if (frame.width !== width || frame.height !== height) {
          throw new ToolValidationError(`The frame size changed during the capture (${width}x${height} to ${frame.width}x${frame.height}).`, { path: "$.op" });
        }
        if (args.contactSheet) {
          const tw = contactSheetThumbWidth(captured.length);
          thumbs.push(thumbnail(frame, tw, Math.max(1, Math.round((tw * height) / width))));
        }
        if (args.gif) gifFrames.push(gifFrame(width, height, frame.pixels, delays[index]!));
        if (!frame.complete) incomplete.push(index);
        index += 1;
      }
      const encoded = await encodeFrames(captured, (count) => {
        ctx.signal?.throwIfAborted();
        ctx.reportProgress?.(count, captured.length, "frames encoded");
      }).catch((error: unknown) => { if (ctx.signal?.aborted) return undefined; throw error; });
      if (!encoded) return cancelled();
      const files: OutputFile[] = encoded.map((data, frame) => ({ name: frameFileName(frame), data }));
      const count = captured.length;
      if (count < total) warnings.add(`Only ${count} of ${total} frames were captured.`);

      const loss = streamGaps(numbers);
      const manifest: SequenceManifest = {
        version: 1, backend, ...(source ? { source } : {}), ...linkResult(capture), width, height, frameCount: count,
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
      writeOutputFiles(args.outputDir, [...files, ...extra], { overwrite: args.overwrite, keep: true });
      // A replaced sequence must not keep frames of a longer earlier one; only files named like frames are removed.
      const stale: string[] = [];
      if (args.overwrite) {
        const keep = new Set(files.map((file) => file.name));
        for (const entry of fs.readdirSync(dir)) {
          if (/^frame_\d{4,}\.png$/.test(entry) && !keep.has(entry)) { fs.rmSync(path.join(dir, entry), { force: true }); stale.push(entry); }
        }
      }
      if (loss.missing) warnings.add(`${loss.missing} video frame number(s) were skipped between captured frames: ${capture.interface === "wifi" ? "lost over Wi-Fi or left out by the device" : "lost in the stream"}.`);
      if (incomplete.length > 0) warnings.add(`${incomplete.length} frame(s) are incomplete; missing pixels are drawn black.`);
      return jsonResult(
        {
          backend, ...(source ? { source } : {}), ...linkResult(capture), outputDir: dir,
          frames: count, width, height, manifest: SEQUENCE_MANIFEST,
          ...(args.contactSheet ? { contactSheet: "contact_sheet.png" } : {}), ...(args.gif ? { gif: "sequence.gif" } : {}),
          ...(stale.length > 0 ? { removedStaleFrames: stale.length } : {}),
          framesMissingInStream: loss.missing, incompleteFrames: incomplete.length,
          ...(warnings.size > 0 ? { warnings: [...warnings] } : {}),
        },
        { success: true, backend, frames: count },
      );
    }),
  },
  {
    op: "compare_frames",
    schema: compareFramesArgs.jsonSchema,
    handler: (rawArgs, ctx) => guard(async () => {
      const args = compareFramesArgs.parse(rawArgs);
      if (args.capture === true === (args.framePath !== undefined)) {
        throw new ToolValidationError("Give exactly one of framePath and keep: true.", { path: "$.framePath" });
      }
      const golden = await loadRgbaImage(args.goldenPath, "goldenPath");
      let frame: RgbaImage;
      let captured: { backend: string; source?: string; interface?: string; streamFormat?: string } | undefined;
      if (args.capture === true) {
        const capture = await ctx.client.captureFrames({ count: 1, includeBorder: true, signal: ctx.signal });
        const first = capture.frames[0];
        if (!first || first.bitsPerPixel > 8 || first.pixels.length < first.width * first.height) {
          throw new ToolValidationError("The capture returned no indexed frame.", { path: "$.capture" });
        }
        frame = { width: first.width, height: first.height, data: indexedToRgba(first.pixels, first.width, first.height) };
        captured = { backend: capture.backend, ...(capture.source ? { source: capture.source } : {}), ...linkResult(capture) };
      } else {
        frame = await loadRgbaImage(args.framePath!, "framePath");
      }
      const mask = args.maskPath ? await loadRgbaImage(args.maskPath, "maskPath") : undefined;
      const result = compareImages(golden, frame, { mask, tolerance: args.tolerance });
      return jsonResult({ ...result, ...(captured ? { captured } : {}) }, { success: true, pass: result.pass });
    }),
  },
];

