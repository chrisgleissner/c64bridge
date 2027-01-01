import { Buffer } from "node:buffer";
import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
} from "../types.js";
import { graphicsModule, graphicsOperationHandlers as groupedGraphicsHandlers } from "../graphics.js";
import {
  booleanSchema,
  literalSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
} from "../schema.js";
import {
  buildDescriptorIndex,
  ensureDescriptor,
  extendSchemaWithOp,
  createOperationHandlers,
  type GroupedOperationConfig,
  type GenericOperationMap,
} from "./utils.js";
import { jsonResult } from "../responses.js";
import { graphicsConvertOperations } from "../graphicsConvert.js";
import { encodeGif } from "../../gifEncode.js";
import { defaultHostOutputDir } from "../../hostPaths.js";
import { planOutput } from "../sidsourceShared.js";
import { graphicsSequenceOperations, viceArea } from "../graphicsSequence.js";
import { graphicsMotionOperations } from "../graphicsMotion.js";
import { vicSeesCharRom } from "../../ioRange.js";
import { encodeIndexedPng } from "../../assets/framePng.js";
import type { ToolResponseContentImage } from "../types.js";
import { cancelledResult } from "../types.js";
import {
  ToolError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "../errors.js";
import { linkResult, streamLinkProperties, streamOptionsOf } from "../streamArgs.js";

const graphicsDescriptorIndex = buildDescriptorIndex(graphicsModule);

const captureFrameArgsSchema = objectSchema({
  description: "Capture frames: one with the screenshot call of the firmware, else from a running stream or one it starts (write).",
  properties: {
    op: literalSchema("capture_frame"),
    count: optionalSchema(numberSchema({
      description: "Frames.",
      integer: true,
      minimum: 1,
      maximum: 32,
      default: 1,
    }), 1),
    includePixels: optionalSchema(booleanSchema({
      description: "Raw pixels (2 MiB cap).",
      default: false,
    }), false),
    format: optionalSchema(stringSchema({
      description: "png: MCP image blocks, at most 4 frames.",
      enum: ["png"],
    })),
    encoding: optionalSchema(stringSchema({
      enum: ["base64", "hex"],
      default: "base64",
    }), "base64"),
    area: optionalSchema(stringSchema({
      description: "VICE PAL: canvas 504x312, displayed 384x272, screen 320x200 (the text window, VICE only).",
      enum: ["canvas", "displayed", "screen"],
      default: "canvas",
    }), "canvas"),
    outputPath: optionalSchema(stringSchema({ description: "Write the frame (count 1) as a PNG file." })),
    overwrite: optionalSchema(booleanSchema({})),
    ...streamLinkProperties,
  },
  required: ["op"],
  additionalProperties: false,
});

/** Largest raw pixel payload (encoded size, all frames) one capture_frame response may carry. */
export const MAX_CAPTURE_PAYLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_PNG_FRAMES = 4;

/**
 * What the PNG rendering changes silently: frameToPngContent masks every pixel
 * with 0x0f, so an index above 15 is drawn in the colour of its low four bits,
 * and the pixels of an incomplete frame are not all captured data.
 */
export function pngRenderingWarnings(frames: ReadonlyArray<{ readonly pixels: Uint8Array; readonly width: number; readonly height: number; readonly complete: boolean }>): {
  outOfPalettePixels: number;
  incompleteFrames: number;
  warnings: string[];
} {
  let outOfPalettePixels = 0;
  let incompleteFrames = 0;
  for (const frame of frames) {
    if (!frame.complete) incompleteFrames += 1;
    const count = Math.min(frame.pixels.length, frame.width * frame.height);
    for (let i = 0; i < count; i += 1) {
      if (frame.pixels[i]! > 0x0f) outOfPalettePixels += 1;
    }
  }
  const warnings: string[] = [];
  if (outOfPalettePixels > 0) {
    warnings.push(`${outOfPalettePixels} pixel(s) have a palette index above 15 and are drawn with their low four bits; the PNG colours for them are wrong.`);
  }
  if (incompleteFrames > 0) {
    warnings.push(`${incompleteFrames} frame(s) are incomplete; missing pixels are drawn as palette index 0 (black).`);
  }
  return { outOfPalettePixels, incompleteFrames, warnings };
}

/** Renders one captured frame (one palette index per byte) as a PNG image content block. */
export async function frameToPngContent(frame: {
  readonly width: number;
  readonly height: number;
  readonly bitsPerPixel: number;
  readonly pixels: Uint8Array;
}): Promise<ToolResponseContentImage> {
  const { width, height } = frame;
  if (frame.bitsPerPixel > 8 || frame.pixels.length < width * height) {
    throw new ToolValidationError("PNG output needs indexed frames with one byte per pixel; use includePixels for raw data", {
      path: "$.format",
      details: { bitsPerPixel: frame.bitsPerPixel, width, height, byteLength: frame.pixels.length },
    });
  }
  return { type: "image", data: (await encodeIndexedPng(width, height, frame.pixels, 9)).toString("base64"), mimeType: "image/png" };
}

// ---------------------------------------------------------------------------
// get_display_state helpers — VIC-II register decoding
// ---------------------------------------------------------------------------
// Read-back caveats (VIC-II, Bauer "The MOS 6567/6569 video controller (VIC-II)", register list): $D011 bit 7 reads
// as bit 8 of the live raster line, $D016 bits 6-7 and $D018 bit 0 are unused and read 1, $D020/$D021 bits 4-7 read 1.
// They are masked so `registers` shows the configuration, not noise.
function parseVicState(d011: number, d016: number, d018: number, dd00: number, d020: number, d021: number) {
  const bank = (~dd00) & 0x03; // CIA2 Port A bits 0-1 select VIC bank (inverted)
  const bankBase = bank * 0x4000;
  const bitmapMode = (d011 & 0x20) !== 0;
  const extendedColor = (d011 & 0x40) !== 0;
  const multicolor = (d016 & 0x10) !== 0;
  const screenVisible = (d011 & 0x10) !== 0;
  const vertScroll = d011 & 0x07;
  const horizScroll = d016 & 0x07;
  const columns40 = (d016 & 0x08) !== 0;
  const rows25 = (d011 & 0x08) !== 0;
  // D018 bits 4-7 = screen RAM offset (× $0400); bits 1-3 = char/bitmap pointer (× $0800)
  const screenRamOffset = ((d018 >> 4) & 0x0f) * 0x0400;
  const screenRamAddress = bankBase + screenRamOffset;
  // In bitmap mode only bit 3 selects $0000 or $2000 within the bank
  const charOrBitmapPointer = bitmapMode ? ((d018 & 0x08) ? 0x2000 : 0) : ((d018 >> 1) & 0x07) * 0x0800;
  const charOrBitmapAddress = bankBase + charOrBitmapPointer;
  const hex = (address: number): string => `$${address.toString(16).toUpperCase().padStart(4, "0")}`;
  // In banks 0 and 2 the VIC-II reads the character ROM at bank offsets $1000-$1FFF; RAM there never reaches the screen.
  const charsetInRom = !bitmapMode && vicSeesCharRom(charOrBitmapAddress);
  const romRange = `${hex(bankBase + 0x1000)}-${hex(bankBase + 0x1fff)}`;
  const warnings: string[] = [];
  let mode: string;
  if (extendedColor && (bitmapMode || multicolor)) {
    mode = "invalid";
    warnings.push("$D011 bit 6 (ECM) is set together with bitmap mode or $D016 bit 4 (MCM). The VIC-II has no such mode and shows a black display window (sprites and border stay visible); clear one of the bits.");
  } else if (bitmapMode && multicolor) mode = "multicolor_bitmap";
  else if (bitmapMode) mode = "hires_bitmap";
  else if (extendedColor) mode = "extended_color_text";
  else if (multicolor) mode = "multicolor_text";
  else mode = "standard_text";
  if (bitmapMode && vicSeesCharRom(charOrBitmapAddress + 0x1000)) {
    warnings.push(`The VIC-II reads the character ROM, not RAM, at ${romRange}, so the second half of this bitmap shows ROM data.`);
  }
  if (vicSeesCharRom(screenRamAddress)) {
    warnings.push(`The VIC-II reads the character ROM, not RAM, at ${romRange}, so the screen codes at ${hex(screenRamAddress)} come from ROM.`);
  }
  return {
    mode,
    bank,
    bankBase: hex(bankBase),
    screenRamAddress: hex(screenRamAddress),
    charOrBitmapAddress: hex(charOrBitmapAddress),
    charsetInRom,
    screenVisible,
    bitmapMode,
    extendedColor,
    multicolor,
    rows25,
    columns40,
    vertScroll,
    horizScroll,
    borderColor: d020 & 0x0f,
    backgroundColor: d021 & 0x0f,
    registers: {
      d011: `$${(d011 & 0x7f).toString(16).toUpperCase().padStart(2, "0")}`,
      d016: `$${(d016 & 0x3f).toString(16).toUpperCase().padStart(2, "0")}`,
      d018: `$${(d018 & 0xfe).toString(16).toUpperCase().padStart(2, "0")}`,
      d020: `$${(d020 & 0x0f).toString(16).toUpperCase().padStart(2, "0")}`,
      d021: `$${(d021 & 0x0f).toString(16).toUpperCase().padStart(2, "0")}`,
      dd00: `$${dd00.toString(16).toUpperCase().padStart(2, "0")}`,
    },
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

const getDisplayStateArgsSchema = objectSchema({
  description: "Read VIC-II and CIA2 registers to determine the current graphics mode and memory layout.",
  properties: {
    op: literalSchema("get_display_state"),
  },
  required: ["op"],
  additionalProperties: false,
});

/** Longest recording, fastest sampling and most frames one recording holds (about 100 KB of memory per frame). */
export const RECORD_MAX_DURATION_MS = 30_000;
export const RECORD_MAX_FPS = 25;
export const RECORD_MAX_FRAMES = 300;

const recordArgsSchema = objectSchema({
  description: "Record a GIF (max 30 s, 25 fps, 300 frames); reuses a running stream, else starts one.",
  properties: {
    op: literalSchema("record"),
    durationMs: optionalSchema(numberSchema({ integer: true, minimum: 200, maximum: RECORD_MAX_DURATION_MS, default: 5000 }), 5000),
    fps: optionalSchema(numberSchema({ integer: true, minimum: 1, maximum: RECORD_MAX_FPS, default: 10 }), 10),
    outputPath: optionalSchema(stringSchema({})),
    overwrite: optionalSchema(booleanSchema({})),
    ...streamLinkProperties,
  },
  required: ["op"],
  additionalProperties: false,
});

const graphicsOperations: GroupedOperationConfig[] = [
  {
    op: "record",
    schema: recordArgsSchema.jsonSchema,
    handler: async (rawArgs, ctx) => {
      try {
        const parsed = recordArgsSchema.parse(rawArgs);
        const durationMs = parsed.durationMs ?? 5000;
        const fps = parsed.fps ?? 10;
        // Sampling includes both end points of the interval: frames at 0, 1/fps, ... up to durationMs.
        if (Math.floor((durationMs / 1000) * fps) + 1 > RECORD_MAX_FRAMES) {
          throw new ToolValidationError(`durationMs at fps would take more than ${RECORD_MAX_FRAMES} frames (one at the start and one per frame interval); lower durationMs or fps`, {
            path: "$.durationMs",
            details: { durationMs, fps, maximumFrames: RECORD_MAX_FRAMES },
          });
        }
        // Checked before the recording starts, so a path error or an existing file costs no stream.
        const output = planOutput(
          { outputPath: parsed.outputPath, overwrite: parsed.overwrite },
          "c64-recording", ".gif", [], defaultHostOutputDir("artifacts", "recordings"),
        );
        ctx.logger.info("Recording video", { durationMs, fps });
        const recording = await ctx.client.recordVideo({
          durationMs,
          fps,
          maxFrames: RECORD_MAX_FRAMES,
          stream: streamOptionsOf(parsed),
          signal: ctx.signal,
          onProgress: (elapsed, total) => ctx.reportProgress?.(elapsed, total, "recording"),
        });
        const first = recording.frames[0]?.frame;
        if (!first) throw new ToolValidationError("No video frame was recorded");
        const usable = recording.frames.filter((entry) => entry.frame.width === first.width && entry.frame.height === first.height);
        const warnings = [...(recording.warnings ?? [])];
        if (usable.length < recording.frames.length) warnings.push(`${recording.frames.length - usable.length} frame(s) with a different size were left out.`);
        const incomplete = usable.filter((entry) => !entry.frame.complete).length;
        if (incomplete > 0) warnings.push(`${incomplete} frame(s) are incomplete; missing pixels are drawn as palette index 0 (black).`);
        const gif = encodeGif(
          usable.map((entry, index) => ({
            pixels: entry.frame.pixels,
            durationMs: index + 1 < usable.length ? usable[index + 1]!.atMs - entry.atMs : 1000 / fps,
          })),
          first.width,
          first.height,
        );
        const artifact = await output.write(gif, ctx);
        const data = {
          backend: recording.backend,
          source: recording.source,
          ...linkResult(recording),
          ...(recording.stream ? { stream: recording.stream } : {}),
          path: artifact.outputPath,
          bytes: artifact.bytes,
          sha256: artifact.sha256,
          frames: usable.length,
          width: first.width,
          height: first.height,
          requestedDurationMs: durationMs,
          recordedDurationMs: recording.durationMs,
          fps,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
        return jsonResult(data, { success: true, backend: recording.backend, path: artifact.outputPath, frames: usable.length });
      } catch (error) {
        if (ctx.signal?.aborted) return cancelledResult("Recording was cancelled by the client; no file was written.");
        if (error instanceof ToolError) return toolErrorResult(error);
        return unknownErrorResult(error);
      }
    },
  },
  {
    op: "capture_frame",
    schema: captureFrameArgsSchema.jsonSchema,
    handler: async (rawArgs, ctx) => {
      try {
        const parsed = captureFrameArgsSchema.parse(rawArgs);
        ctx.logger.info("Capturing frame buffer", {
          count: parsed.count,
          includePixels: parsed.includePixels,
          encoding: parsed.encoding,
          format: parsed.format,
        });

        if (parsed.format === "png" && (parsed.count ?? 1) > MAX_PNG_FRAMES) {
          throw new ToolValidationError(`count must be at most ${MAX_PNG_FRAMES} when format is png`, {
            path: "$.count",
            details: { count: parsed.count, maximum: MAX_PNG_FRAMES },
          });
        }

        if (parsed.outputPath !== undefined && (parsed.count ?? 1) > 1) {
          throw new ToolValidationError("outputPath takes one frame; use capture_sequence for more", { path: "$.count" });
        }
        const area = viceArea(parsed.area, ctx);
        // Checked before the capture, so a path error or an existing file costs no stream.
        const output = parsed.outputPath === undefined
          ? undefined
          : planOutput({ outputPath: parsed.outputPath, overwrite: parsed.overwrite }, "c64-frame", ".png");

        // VICE's default inner-area crop hides border effects; return its full display canvas unless the displayed area is requested.
        const capture = await ctx.client.captureFrames({ count: parsed.count, area, stream: streamOptionsOf(parsed), signal: ctx.signal });
        const includePixels = parsed.includePixels === true;
        const encoding = parsed.encoding ?? "base64";
        if (includePixels) {
          const rawBytes = capture.frames.reduce((sum, frame) => sum + frame.pixels.length, 0);
          const encodedBytes = encoding === "hex" ? rawBytes * 2 : Math.ceil(rawBytes / 3) * 4;
          if (encodedBytes > MAX_CAPTURE_PAYLOAD_BYTES) {
            throw new ToolValidationError(
              `Raw pixel response would be ${encodedBytes} bytes, above the ${MAX_CAPTURE_PAYLOAD_BYTES} byte limit; lower count or use format png`,
              { path: "$.count", details: { count: parsed.count, encodedBytes, limitBytes: MAX_CAPTURE_PAYLOAD_BYTES } },
            );
          }
        }
        const images = parsed.format === "png"
          ? await Promise.all(capture.frames.map((frame) => frameToPngContent(frame)))
          : [];
        const pngWarnings = parsed.format === "png" || output ? pngRenderingWarnings(capture.frames) : undefined;
        let file: { path: string; bytes: number } | undefined;
        if (output) {
          const first = capture.frames[0];
          if (!first) throw new ToolValidationError("No video frame was captured");
          const png = Buffer.from((await frameToPngContent(first)).data, "base64");
          const written = await output.write(png, ctx);
          file = { path: written.outputPath, bytes: written.bytes };
        }
        const frames = capture.frames.map((frame, index) => {
          const pixels = includePixels
            ? {
                encoding,
                data: encoding === "hex"
                  ? Buffer.from(frame.pixels).toString("hex")
                  : Buffer.from(frame.pixels).toString("base64"),
              }
            : undefined;

          return {
            index,
            frameNumber: frame.frameNumber,
            width: frame.width,
            height: frame.height,
            bitsPerPixel: frame.bitsPerPixel,
            byteLength: frame.pixels.length,
            complete: frame.complete,
            ...(capture.frameAgesMs?.[index] !== undefined ? { ageMs: capture.frameAgesMs[index] } : {}),
            ...(pixels ? { pixels } : {}),
          };
        });

        const result = jsonResult(
          {
            backend: capture.backend,
            ...(capture.source ? { source: capture.source } : {}),
            ...linkResult(capture),
            ...(capture.stream ? { stream: capture.stream } : {}),
            count: frames.length,
            frames,
            ...(file ? { file } : {}),
            ...(() => {
              const all = [...(capture.warnings ?? []), ...(pngWarnings?.warnings ?? [])];
              return all.length > 0 ? { warnings: all } : {};
            })(),
          },
          {
            success: true,
            backend: capture.backend,
            count: frames.length,
            includePixels,
            encoding: includePixels ? encoding : null,
            format: parsed.format ?? null,
            ...(pngWarnings ? { outOfPalettePixels: pngWarnings.outOfPalettePixels, incompleteFrames: pngWarnings.incompleteFrames } : {}),
          },
        );
        return images.length > 0 ? { ...result, content: [...result.content, ...images] } : result;
      } catch (error) {
        if (error instanceof ToolError) {
          return toolErrorResult(error);
        }
        return unknownErrorResult(error);
      }
    },
  },
  {
    op: "render_petscii_art",
    schema: extendSchemaWithOp(
      "render_petscii_art",
      ensureDescriptor(graphicsDescriptorIndex, "render_petscii_art").inputSchema,
      { description: "PETSCII art: draw or animate with chars or pixels, or from svg or imagePath as the closest 40x25 screen with preview and .prg; or from a prompt, text or bitmap." },
    ),
    handler: groupedGraphicsHandlers.render_petscii_art,
  },
  {
    op: "render_petscii_text",
    schema: extendSchemaWithOp(
      "render_petscii_text",
      ensureDescriptor(graphicsDescriptorIndex, "render_petscii_text").inputSchema,
      { description: "Display PETSCII text with optional border and background colours." },
    ),
    handler: groupedGraphicsHandlers.render_petscii_text,
  },
  {
    op: "render_sprite",
    schema: extendSchemaWithOp(
      "render_sprite",
      ensureDescriptor(graphicsDescriptorIndex, "render_sprite").inputSchema,
      { description: "Display 63-byte sprite data at a position and colour (writes memory and VIC-II registers)." },
    ),
    handler: groupedGraphicsHandlers.render_sprite,
  },
  {
    op: "render_bitmap",
    schema: extendSchemaWithOp(
      "render_bitmap",
      ensureDescriptor(graphicsDescriptorIndex, "render_bitmap").inputSchema,
      { description: "Convert a picture file (imagePath) or your own drawing (svg, pixels) to a VIC-II bitmap with the best colours per cell or line (FLI), show it; .prg output is a runnable viewer. A drawing returns a preview." },
    ),
    handler: groupedGraphicsHandlers.render_bitmap,
  },
  {
    op: "get_display_state",
    schema: getDisplayStateArgsSchema.jsonSchema,
    handler: async (_rawArgs, ctx) => {
      try {
        // Use cross-platform memory reads so the same handler works on both
        // C64U and VICE. "io" asks for the registers themselves: on VICE they
        // are readable even while the program has banked I/O out.
        const vicRegs = await ctx.client.readMemoryRaw(0xD011, 8, undefined, "io");
        const colorRegs = await ctx.client.readMemoryRaw(0xD020, 2, undefined, "io");
        const cia2 = await ctx.client.readMemoryRaw(0xDD00, 1, undefined, "io");
        const d011 = vicRegs[0] ?? 0;
        const d016 = vicRegs[5] ?? 0; // $D016 = $D011 + 5
        const d018 = vicRegs[7] ?? 0; // $D018 = $D011 + 7
        const d020 = colorRegs[0] ?? 0;
        const d021 = colorRegs[1] ?? 0;
        const dd00 = cia2[0] ?? 0x03;
        const backend = await ctx.client.getActiveBackendType();
        const state = { ...parseVicState(d011, d016, d018, dd00, d020, d021), backend };
        ctx.logger.info("Read VIC-II display state", { mode: state.mode, bank: state.bank, backend });
        return jsonResult(state, { success: true, mode: state.mode, backend });
      } catch (error) {
        if (error instanceof ToolError) return toolErrorResult(error);
        return unknownErrorResult(error);
      }
    },
  },
  ...graphicsConvertOperations,
  ...graphicsSequenceOperations,
  ...graphicsMotionOperations,
];

const graphicsOperationHandlers = createOperationHandlers(graphicsOperations);

export const graphicsModuleGroup = defineToolModule({
  domain: "graphics",
  summary: "Grouped frame capture and graphics rendering helpers.",
  resources: ["c64://graphics/vic/spec", "c64://basic/spec", "c64://assembly/6510-spec"],
  prompts: ["graphics-demo", "basic-program", "assembly-program"],
  defaultTags: ["graphics", "vic"],
  workflowHints: [
    "Use render helpers for PETSCII text, PETSCII art, sprites, and bitmaps; clarify whether PETSCII art executed or stayed a dry run.",
    "Mention sprite positions/colours so follow-up memory inspection stays grounded.",
  ],
  supportedPlatforms: ["c64u", "u2", "vice"],
  tools: [
    {
      name: "c64_graphics",
      operationPlatforms: { capture_frame: ["c64u", "vice"], record: ["c64u"], capture_sequence: ["c64u", "vice"] },
      description: "PNG screenshots (capture_frame with format png, count defaults to 1) on C64U/U64 or VICE. Convert host images to C64 asset files offline, or render PETSCII, sprites, and bitmaps.",
      summary: "Captures frames, renders PETSCII text or art, previews sprites and shows bitmaps.",
      inputSchema: discriminatedUnionSchema({
        description: "Graphics operations.",
        variants: graphicsOperations.map((operation) => operation.schema),
      }),
      operationEffects: {
        capture_frame: "read", record: "write", render_petscii_art: "write", render_petscii_text: "write",
        render_sprite: "write", render_bitmap: "write", get_display_state: "read",
        convert_sprites: "write", convert_font: "write", convert_upic: "write", convert_led: "write", convert_tiles: "write", import: "write",
        capture_sequence: "write", compare_frames: "read", analyze_motion: "read",
      },
      effectOf: (op, args) => (op === "capture_frame" && (args as { outputPath?: unknown }).outputPath !== undefined ? "write" : undefined),
      tags: ["graphics", "vic", "grouped"],
      examples: [
        {
          name: "Capture one frame",
          description: "Grab the current framebuffer from the active backend",
          arguments: { op: "capture_frame" },
        },
        {
          name: "Create PETSCII art (dry run)",
          description: "Synthesize art without uploading to the C64",
          arguments: { op: "render_petscii_art", prompt: "duck on a pond", dryRun: true },
        },
        {
          name: "Render PETSCII text",
          description: "Print HELLO with blue border",
          arguments: { op: "render_petscii_text", text: "HELLO", borderColor: 6 },
        },
        {
          name: "Display sprite",
          description: "Show sprite data at coordinates",
          arguments: { op: "render_sprite", sprite: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
        },
        {
          name: "Import bitmap image",
          description: "Convert a PNG into VIC bitmap memory and display it",
          arguments: { op: "render_bitmap", imagePath: "./artifacts/sample.png", format: "hires" },
        },
        {
          name: "Animate a sprite from SVG",
          description: "One drawing of the movement; anim sets the number of pictures",
          arguments: { op: "convert_sprites", anim: "@10fps", svg: '<svg viewBox="0 0 24 21"><circle cx="12" cy="5" r="5" fill="#fff"><animate attributeName="cy" values="5;16;5" dur="1s" repeatCount="indefinite"/></circle></svg>' },
        },
        {
          name: "Read VIC-II state",
          description: "Decode graphics mode, memory layout, and colours from VIC-II registers (cross-platform)",
          arguments: { op: "get_display_state" },
        },
      ],
      execute: createOperationDispatcher<GenericOperationMap>(
        "c64_graphics",
        graphicsOperationHandlers,
      ),
    },
  ],
});
