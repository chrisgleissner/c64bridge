import { clearViceSymbols } from "./translation/symbolRegistry.js";
import { Buffer } from "node:buffer";
import path from "node:path";
import { createPetsciiArt, PETSCII_DONE_ADDRESS, PETSCII_DONE_VALUE, type Bitmap } from "../petsciiArt.js";
import { displayedPixels, importImageAsVicBitmap, screenPicture, VIC_PALETTE, type PreparedVicBitmap, type PictureMode, type VicScreenPalette } from "../vicBitmap.js";
import { buildViewerPrg } from "../assets/viewerPrg.js";
import { perceptualError, targetPicture, VICE_DEFAULT_PALETTE, type DitherMode } from "../vicConvert.js";
import { KNOWN_PALETTES } from "../assets/palettes.js";
import { parsePixels, pickDrawing, sheetOf, type Drawing } from "../assets/drawing.js";
import { buildPetsciiPrg, convertPetscii, petsciiPixels, type PetsciiScreen } from "../assets/petsciiScreen.js";
import { parseCharSheet } from "../assets/petsciiAnimation.js";
import { isPetsciiAnimation, runPetsciiAnimation } from "./graphicsPetscii.js";
import { drawingProperties } from "./graphicsConvert.js";
import { shownClashes } from "../assets/clash.js";
import { encodeIndexedPng } from "../assets/framePng.js";
import { encodeBitmapFile, type BitmapFileFormat } from "../assets/bitmapFiles.js";
import { checkOutputTargets, writeOutputFiles } from "../assets/output.js";
import { resolveHostPath } from "../hostPaths.js";
import {
  defineToolModule,
  OPERATION_DISCRIMINATOR,
  type OperationHandlerMap,
  type OperationMap,
  type ToolExecutionContext,
  type ToolRunResult,
} from "./types.js";
import {
  addressNumberSchema,
  booleanSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
  type Schema,
} from "./schema.js";
import { jsonResult, textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";

interface SpriteArgs extends Record<string, unknown> {
  sprite: Uint8Array;
  index: number;
  x: number;
  y: number;
  color: number;
  multicolour: boolean;
  dataAddress?: number;
}

interface PetsciiImageArgs extends Record<string, unknown> {
  prompt?: string;
  text?: string;
  maxWidth?: number;
  maxHeight?: number;
  borderColor?: number;
  backgroundColor?: number;
  foregroundColor?: number;
  dryRun: boolean;
  bitmap?: Bitmap;
  svg?: string;
  pixels?: string;
  mirror?: string;
  chars?: string;
  imagePath?: string;
  outputPath?: string;
  overwrite?: boolean;
  preview?: boolean;
}

interface GenerateBitmapArgs extends Record<string, unknown> {
  imagePath?: string;
  svg?: string;
  pixels?: string;
  mirror?: string;
  preview?: boolean;
  format?: PictureMode | "auto";
  bitmapAddress?: number;
  screenAddress?: number;
  borderColor?: number;
  backgroundColor?: number;
  preserveAspect: boolean;
  outputPath?: string;
  fileFormat?: string;
  display: boolean;
  dither?: string;
  overwrite?: boolean;
  palette?: string;
}

function toRecord(details: unknown): Record<string, unknown> | undefined {
  if (details && typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Register values as `$3B`, the form in which the VIC-II documents state them. */
const hexRegisters = (registers: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(
  Object.entries(registers).map(([name, value]) => [name, typeof value === "number" ? `$${value.toString(16).toUpperCase().padStart(2, "0")}` : value]),
);

/** The text of a result with the registers of its details in hex. */
function shownRegisters(details: unknown): { shown?: Record<string, unknown> } {
  return isRecord(details) && isRecord(details.registers) ? { shown: { details: { ...details, registers: hexRegisters(details.registers) } } } : {};
}

function normaliseFailure(details: unknown): Record<string, unknown> | undefined {
  if (details === undefined || details === null) {
    return undefined;
  }
  if (typeof details === "object") {
    return details as Record<string, unknown>;
  }
  return { value: details };
}

function decodeSpriteString(value: string, path: string): Uint8Array {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ToolValidationError("Sprite string must not be empty", { path });
  }

  const collapsed = trimmed.replace(/\s+/g, "");
  const base64Pattern = /^(?:[A-Za-z0-9+\/_-]{4})*(?:[A-Za-z0-9+\/_-]{2}(?:==)?|[A-Za-z0-9+\/_-]{3}=)?$/;

  if (collapsed.length % 4 === 0 && base64Pattern.test(collapsed)) {
    try {
      const decoded = Buffer.from(collapsed.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      if (decoded.length === 63) {
        return Uint8Array.from(decoded);
      }
    } catch {
      // Fallback to hex parsing below
    }
  }

  const withoutPrefix = collapsed.startsWith("$") ? collapsed.slice(1) : collapsed;
  const cleaned = withoutPrefix.replace(/[^0-9A-Fa-f]/g, "");
  if (cleaned.length !== 63 * 2) {
    throw new ToolValidationError("Sprite hex string must contain exactly 126 hex characters", { path });
  }
  try {
    return Uint8Array.from(Buffer.from(cleaned, "hex"));
  } catch (error) {
    throw new ToolValidationError("Unable to parse sprite hex string", { path, cause: error });
  }
}

function parseAddressValue(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const normalised = trimmed.startsWith("$") ? `0x${trimmed.slice(1)}` : trimmed;
  const parsed = Number(normalised);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xFFFF) {
    return null;
  }
  return parsed;
}

const addressSchema: Schema<number> = {
  jsonSchema: {
    description: "C64 address (integer or hex string like $2000).",
    type: ["integer", "string"],
  },
  parse(value: unknown, path?: string): number {
    const resolvedPath = path ?? "$";
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xFFFF) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = parseAddressValue(value);
      if (parsed !== null) {
        return parsed;
      }
    }
    throw new ToolValidationError("Address must be an integer or hex string within $0000-$FFFF", { path: resolvedPath });
  },
};

const spriteBytesSchema: Schema<Uint8Array> = {
  jsonSchema: {
    description: "63-byte sprite definition provided as base64/hex string or array of bytes.",
    type: ["string", "array"],
    items: {
      type: "integer",
      minimum: 0,
      maximum: 255,
    },
    minItems: 63,
    maxItems: 63,
  },
  parse(value: unknown, path?: string): Uint8Array {
    const resolvedPath = path ?? "$";
    if (typeof value === "string") {
      return decodeSpriteString(value, resolvedPath);
    }
    if (Array.isArray(value)) {
      if (value.length !== 63) {
        throw new ToolValidationError("Sprite byte array must contain exactly 63 entries", { path: resolvedPath });
      }
      const bytes = new Uint8Array(63);
      for (let i = 0; i < value.length; i += 1) {
        const item = value[i];
        if (typeof item !== "number" || !Number.isFinite(item)) {
          throw new ToolValidationError("Sprite byte array must contain numbers", { path: `${resolvedPath}[${i}]` });
        }
        if (item < 0 || item > 255) {
          throw new ToolValidationError("Sprite byte values must be between 0 and 255", {
            path: `${resolvedPath}[${i}]`,
            details: { value: item },
          });
        }
        bytes[i] = item & 0xff;
      }
      return bytes;
    }
    throw new ToolValidationError("Sprite must be provided as a string or 63-byte array", { path: resolvedPath });
  },
};

const spriteArgsSchema = objectSchema<SpriteArgs>({
  description: "Display a single sprite by writing supplied sprite data into RAM and patching the relevant VIC-II registers.",
  properties: {
    sprite: spriteBytesSchema,
    index: numberSchema({
      description: "Sprite index (0-7) to configure in screen memory.",
      integer: true,
      minimum: 0,
      maximum: 7,
      default: 0,
    }),
    x: numberSchema({
      description: "Sprite X position (0-511).",
      integer: true,
      minimum: 0,
      maximum: 511,
      default: 100,
    }),
    y: numberSchema({
      description: "Sprite Y position (0-255).",
      integer: true,
      minimum: 0,
      maximum: 255,
      default: 100,
    }),
    color: numberSchema({
      description: "Sprite colour index (0-15).",
      integer: true,
      minimum: 0,
      maximum: 15,
      default: 1,
    }),
    multicolour: booleanSchema({
      description: "Enable multicolour mode for the sprite.",
      default: false,
    }),
    dataAddress: optionalSchema(addressNumberSchema({
      description: "Where to write the 64-byte block (multiple of 64, inside the current VIC bank); default is chosen clear of screen, charset and bitmap.",
      minimum: 0,
      maximum: 0xFFC0,
    })),
  },
  required: ["sprite"],
  additionalProperties: false,
});

const bitmapSchema: Schema<Bitmap> = {
  jsonSchema: {
    description: "Explicit bitmap definition for PETSCII rendering.",
    type: "object",
    properties: {
      width: { type: "integer", minimum: 1, maximum: 320 },
      height: { type: "integer", minimum: 1, maximum: 200 },
      pixels: {
        type: "array",
        items: { type: "integer", minimum: 0, maximum: 1 },
      },
    },
    required: ["width", "height", "pixels"],
    additionalProperties: false,
  },
  parse(value: unknown, path?: string): Bitmap {
    const resolvedPath = path ?? "$";
    if (!value || typeof value !== "object") {
      throw new ToolValidationError("Bitmap definition must be an object", { path: resolvedPath });
    }
    const input = value as Record<string, unknown>;
    const width = Number(input.width);
    const height = Number(input.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      throw new ToolValidationError("Bitmap width and height must be numbers", { path: resolvedPath });
    }
    if (width <= 0 || height <= 0 || width > 320 || height > 200) {
      throw new ToolValidationError("Bitmap dimensions must be within 1..320 x 1..200", { path: resolvedPath, details: { width, height } });
    }
    const pixels = input.pixels;
    if (!Array.isArray(pixels)) {
      throw new ToolValidationError("Bitmap pixels must be an array", { path: `${resolvedPath}.pixels` });
    }
    if (pixels.length !== width * height) {
      throw new ToolValidationError("Bitmap pixel array length must equal width*height", {
        path: `${resolvedPath}.pixels`,
        details: { expected: width * height, received: pixels.length },
      });
    }
    const out = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i += 1) {
      const valueAt = pixels[i];
      if (typeof valueAt !== "number" || !Number.isFinite(valueAt)) {
        throw new ToolValidationError("Bitmap pixels must be numeric", { path: `${resolvedPath}.pixels[${i}]` });
      }
      out[i] = valueAt > 0 ? 1 : 0;
    }
    return { width, height, pixels: out };
  },
};

const petsciiImageArgsSchema = objectSchema<PetsciiImageArgs>({
  description: "PETSCII art from a drawing (svg, pixels, chars, imagePath), text, a prompt, or bitmap data.",
  properties: {
    svg: drawingProperties.svg,
    pixels: drawingProperties.pixels,
    mirror: drawingProperties.mirror,
    chars: optionalSchema(stringSchema({ description: 'Rows of PETSCII characters (blocks, lines, suits), "|colours" ends a row. "name:" frames and "anim walk: a b @6" animate, as in pixels.', minLength: 1 })),
    imagePath: optionalSchema(stringSchema({ description: "Picture, .svg or pixel .txt file of the drawing.", minLength: 1 })),
    outputPath: optionalSchema(stringSchema({ description: "For a drawing: .prg that shows the screen, or .bin of 1000 screen codes and 1000 colours. An animation also writes .inc, .bin and .png." })),
    overwrite: optionalSchema(booleanSchema()),
    preview: optionalSchema(booleanSchema({ description: "For a drawing: return a 320x200 PNG. Default: true." })),
    prompt: optionalSchema(stringSchema({
      description: "Natural language prompt for the PETSCII art.",
      minLength: 1,
    })),
    text: optionalSchema(stringSchema({
      description: "Exact PETSCII text (overrides prompt).",
      minLength: 1,
    })),
    maxWidth: optionalSchema(numberSchema({
      description: "Maximum bitmap width in pixels (1-320).",
      integer: true,
      minimum: 1,
      maximum: 320,
    })),
    maxHeight: optionalSchema(numberSchema({
      description: "Maximum bitmap height in pixels (1-200).",
      integer: true,
      minimum: 1,
      maximum: 200,
    })),
    borderColor: optionalSchema(numberSchema({
      description: "Border colour index (0-15).",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
    backgroundColor: optionalSchema(numberSchema({
      description: "Background colour index (0-15).",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
    foregroundColor: optionalSchema(numberSchema({
      description: "Foreground colour index (0-15).",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
    dryRun: booleanSchema({
      description: "When true, skip uploading the generated BASIC program to the C64.",
      default: false,
    }),
    bitmap: optionalSchema(bitmapSchema),
  },
  additionalProperties: false,
});

const renderPetsciiScreenArgsSchema = objectSchema<{
  text: string;
  borderColor?: number;
  backgroundColor?: number;
}>({
  description: "Arguments for rendering PETSCII text on the main screen.",
  properties: {
    text: stringSchema({
      description: "The PETSCII text to print after clearing the screen.",
      minLength: 1,
    }),
    borderColor: optionalSchema(numberSchema({
      description: "Border colour index (0-15).",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
    backgroundColor: optionalSchema(numberSchema({
      description: "Background colour index (0-15).",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
  },
  required: ["text"],
  additionalProperties: false,
});

const vicBitmapModeSchema: Schema<PictureMode | "auto"> = {
  jsonSchema: {
    description: "auto (default): smallest error. fli/afli: colours per line, CPU busy.",
    type: "string",
    enum: ["auto", "hires", "multicolor", "fli", "afli"],
    default: "auto",
  },
  parse(value: unknown, path?: string): PictureMode | "auto" {
    if (value === undefined) return "auto";
    if (value === "auto" || value === "hires" || value === "multicolor" || value === "fli" || value === "afli") {
      return value;
    }
    throw new ToolValidationError("Bitmap format must be auto, hires, multicolor, fli or afli", { path: path ?? "$" });
  },
};

const generateBitmapArgsSchema = objectSchema<GenerateBitmapArgs>({
  description: "Convert any picture to a VIC-II bitmap with the best colours per 8x8 cell (smallest perceptual error) and show it.",
  properties: {
    imagePath: optionalSchema(stringSchema({
      description: "Filesystem path of the source picture: PNG, JPEG, BMP, GIF, TIFF, other Jimp formats, or SVG. Give this or svg.",
      minLength: 1,
    })),
    svg: drawingProperties.svg,
    pixels: drawingProperties.pixels,
    mirror: drawingProperties.mirror,
    preview: optionalSchema(booleanSchema({ description: "Return a 320x200 PNG of the converted picture. Default: true for SVG and pixels, else false." })),
    format: optionalSchema(vicBitmapModeSchema, "auto"),
    bitmapAddress: optionalSchema(addressSchema, 0x2000),
    screenAddress: optionalSchema(addressSchema, 0x0400),
    borderColor: optionalSchema(numberSchema({
      description: "Border colour index (0-15); default backgroundColor, else 0.",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
    backgroundColor: optionalSchema(numberSchema({
      description: "Colour index of padding and transparency (default 0) and multicolor background (default: the best; 0 with format multicolor).",
      integer: true,
      minimum: 0,
      maximum: 15,
    })),
    preserveAspect: booleanSchema({
      description: "Keep the image aspect ratio, padding with the background colour.",
      default: true,
    }),
    outputPath: optionalSchema(stringSchema({ description: "Also write a .prg (runnable viewer), .koa (multicolor) or .art (hires) file." })),
    fileFormat: optionalSchema(stringSchema({ enum: ["prg", "koala", "artstudio"], description: "Default: from outputPath, else format." })),
    display: booleanSchema({ description: "false: write the file only, no backend.", default: true }),
    dither: optionalSchema(stringSchema({ enum: ["none", "ordered", "diffusion"], description: "Default: diffusion above 16 colours, else none; none with format hires or multicolor." })),
    palette: optionalSchema(stringSchema({ enum: ["vice", "ultimate64"], description: "Screen colours to match: x64sc default, or the Ultimate firmware default. Default: of the active backend." })),
    overwrite: optionalSchema(booleanSchema()),
  },
  required: [],
  additionalProperties: false,
});

type OperationlessArgs<T extends Record<string, unknown>> = Omit<T, typeof OPERATION_DISCRIMINATOR>;

function stripOperationDiscriminator<T extends Record<string, unknown>>(
  value: T,
): OperationlessArgs<T> {
  const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = value;
  return rest as OperationlessArgs<T>;
}

async function executeGenerateSprite(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    // A model that gives a name here wants a drawing, which convert_sprites makes.
    const given = (rawArgs ?? {}) as Record<string, unknown>, wanted = given.svg ?? given.name;
    if (given.sprite === undefined && typeof wanted === "string") throw new ToolValidationError(`render_sprite shows 63 bytes that you have; a drawing by name or svg is {op:"convert_sprites", svg:${JSON.stringify(wanted.slice(0, 60))}, outputDir, name}`, { path: "$.sprite" });
    const parsed = spriteArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Rendering sprite", {
      index: parsed.index,
      x: parsed.x,
      y: parsed.y,
      color: parsed.color,
      multicolour: parsed.multicolour,
    });

    const result = await ctx.client.generateAndRunSpritePrg({
      spriteBytes: parsed.sprite,
      spriteIndex: parsed.index,
      x: parsed.x,
      y: parsed.y,
      color: parsed.color,
      multicolour: parsed.multicolour,
      ...(parsed.dataAddress !== undefined ? { dataAddress: parsed.dataAddress } : {}),
    });

    if (!result.success) {
      throw new ToolExecutionError("C64 backend reported failure while rendering sprite", {
        details: normaliseFailure(result.details),
      });
    }

    return textResult("Sprite rendered successfully.", {
      success: true,
      index: parsed.index,
      x: parsed.x,
      y: parsed.y,
      color: parsed.color,
      multicolour: parsed.multicolour,
      spriteByteLength: parsed.sprite.length,
      details: toRecord(result.details) ?? null,
    }, shownRegisters(result.details));
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return toolErrorResult(new ToolExecutionError("Unable to render sprite", {
      details: normaliseFailure(error instanceof Error ? { message: error.message } : error),
    }));
  }
}

const PETSCII_DRAW_TIMEOUT_MS = 30_000;
const PETSCII_DRAW_POLL_MS = 50;
/** The generated BASIC loop needs 15.2 ms per code (1820 jiffies for 2000 codes in x64sc); the limit allows for a slow host. */
const PETSCII_DRAW_MS_PER_CODE = 30;

/** Time limit for a picture of `codes` PETSCII codes, the RVS ON and RVS OFF codes included. */
export function petsciiDrawTimeoutMs(codes: number): number {
  return Math.max(PETSCII_DRAW_TIMEOUT_MS, 10_000 + codes * PETSCII_DRAW_MS_PER_CODE);
}
const PETSCII_MAX_READ_FAILURES = 3;
/** BASIC's current line number (CURLIN, low byte first); the high byte is $FF in immediate mode. */
const CURLIN_ADDRESS = "$0039";

function petsciiDoneAddress(): string {
  return `$${PETSCII_DONE_ADDRESS.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Refuses to wait for a drawing program on a VICE whose CPU is held (c64_system pause or a stop). */
async function assertPetsciiCpuRunning(ctx: ToolExecutionContext): Promise<void> {
  if (ctx.platform?.id !== "vice" || typeof ctx.client.viceWaitForStop !== "function") return;
  let held = false;
  try {
    const state = await ctx.client.viceWaitForStop(0);
    held = state.session && state.stopped;
  } catch {
    held = false;
  }
  if (held) {
    throw new ToolExecutionError("The VICE CPU is paused or stopped, so the PETSCII program cannot draw. Resume it first (c64_system resume or c64_debug continue_execution).");
  }
}

/**
 * Clears the completion marker that the generated PETSCII program sets after its last character.
 * A stale marker from an earlier render is safe to clear only because run_prg/injectPrg reset the
 * machine before they start the new program, so nothing from the old program still runs and sets it.
 */
async function clearPetsciiDrawMarker(ctx: ToolExecutionContext): Promise<void> {
  await assertPetsciiCpuRunning(ctx);
  const cleared = await ctx.client.writeMemory(petsciiDoneAddress(), "00");
  if (!cleared.success) {
    throw new ToolExecutionError("Unable to prepare the PETSCII completion marker", { details: normaliseFailure(cleared.details) });
  }
}

async function readByteAt(ctx: ToolExecutionContext, address: string, length = "1"): Promise<number[] | undefined> {
  try {
    const read = await ctx.client.readMemory(address, length);
    if (!read.success || typeof read.data !== "string") return undefined;
    const hex = read.data.replace(/^\$/, "");
    const bytes: number[] = [];
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    return bytes.length === Number(length) && bytes.every(Number.isFinite) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns once the PETSCII program has drawn the whole picture, which it signals by setting the
 * marker byte as its last step before waiting for a key. Fails after a bounded timeout, after
 * three consecutive failed reads, when the VICE CPU is held, or when BASIC returns to immediate
 * mode (CURLIN high byte $FF) after the program had been seen running, which means it ended in an
 * error before the marker.
 */
async function waitForPetsciiDrawn(ctx: ToolExecutionContext, timeoutMs = PETSCII_DRAW_TIMEOUT_MS): Promise<number> {
  const started = Date.now();
  let failures = 0;
  let seenRunning = false;
  for (;;) {
    const marker = await readByteAt(ctx, petsciiDoneAddress());
    if (marker === undefined) {
      failures += 1;
      if (failures >= PETSCII_MAX_READ_FAILURES) {
        throw new ToolExecutionError(`Unable to read the PETSCII completion marker (${failures} consecutive read failures)`, {
          details: { marker: petsciiDoneAddress(), failures },
        });
      }
    } else {
      failures = 0;
      if (marker[0] === PETSCII_DONE_VALUE) return Date.now() - started;
      const curlin = await readByteAt(ctx, CURLIN_ADDRESS, "2");
      if (curlin !== undefined) {
        if (curlin[1]! < 0xff) seenRunning = true;
        else if (seenRunning) {
          throw new ToolExecutionError("The PETSCII program stopped before it finished drawing (BASIC is back in immediate mode, probably after an error)", {
            details: { marker: petsciiDoneAddress() },
          });
        }
      }
      await assertPetsciiCpuRunning(ctx);
    }
    if (Date.now() - started >= timeoutMs) {
      throw new ToolExecutionError(`The PETSCII program did not finish drawing within ${timeoutMs} ms`, {
        details: { timeoutMs, marker: petsciiDoneAddress() },
      });
    }
    await new Promise((resolve) => setTimeout(resolve, PETSCII_DRAW_POLL_MS));
  }
}

async function executeRenderPetscii(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = renderPetsciiScreenArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Rendering PETSCII screen", {
      textLength: parsed.text.length,
      borderColor: parsed.borderColor,
      backgroundColor: parsed.backgroundColor,
    });

    await clearPetsciiDrawMarker(ctx);
    const result = await ctx.client.renderPetsciiScreenAndRun(parsed);
    if (result.success) clearViceSymbols(); // labels belong to one program
    if (!result.success) {
      throw new ToolExecutionError("C64 backend reported failure while rendering PETSCII text", {
        details: normaliseFailure(result.details),
      });
    }
    await waitForPetsciiDrawn(ctx);

    return textResult("PETSCII screen rendered. The program stays running, waiting for a key; keys typed next end it instead of reaching READY.", {
      success: true,
      textLength: parsed.text.length,
      borderColor: parsed.borderColor ?? null,
      backgroundColor: parsed.backgroundColor ?? null,
      details: toRecord(result.details) ?? null,
    }, shownRegisters(result.details));
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return toolErrorResult(new ToolExecutionError("Unable to render PETSCII screen", {
      details: normaliseFailure(error instanceof Error ? { message: error.message } : error),
    }));
  }
}

const MAX_LISTED_CLASHES = 48;
/** Time within which the screen has to show the picture; a frame takes 20 ms at normal speed. */
const SCREEN_CHECK_MS = 600;
const FLI_SCREEN_CHECK_MS = 8000;

/** Whether the text window that VICE draws equals the converted picture; undefined when it cannot be read. */
async function screenShows(ctx: ToolExecutionContext, expected: Uint8Array, fli: boolean): Promise<boolean | undefined> {
  // An FLI picture appears once its program has been loaded and started.
  const end = Date.now() + (fli ? FLI_SCREEN_CHECK_MS : SCREEN_CHECK_MS);
  try {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { frames } = await ctx.client.captureFrames({ count: 1, area: "inner", signal: ctx.signal });
      const frame = frames[0];
      if (!frame || frame.width !== 320 || frame.height !== 200) return undefined;
      if (frame.pixels.every((value, i) => (value & 0x0f) === expected[i])) return true;
      if (Date.now() >= end) return false;
    }
  } catch {
    return undefined;
  }
}

/** One picture out of pixel text; in multicolor up to 160 characters a row, each two pixels wide. */
function pixelPicture(text: string, mirror: string | undefined, multicolor: boolean): { width: number; height: number; pixels: Int8Array } {
  const blocks = parsePixels(text, { mirror, maxWidth: 320, maxHeight: 200 });
  if (blocks.length > 1) throw new ToolValidationError(`pixels holds ${blocks.length} cells, and a screen is one picture: write no empty line and no heading inside it.`, { path: "$.pixels" });
  return sheetOf(blocks, multicolor && blocks[0]!.width <= 160 ? 2 : 1);
}

const DRAWING_HIDES = Object.fromEntries([
  "palette", "imagePath", "sourceWidth", "sourceHeight", "logicalWidth", "logicalHeight", "displayWidth", "displayHeight", "borderColor",
  "bitmapAddress", "screenAddress", "colorRamAddress", "bank", "registers", "bitmapBytes", "screenBytes", "colorRamBytes", "cpu", "cursorHold",
].map((key) => [key, undefined]));

/** The screen palette of a call, as render_bitmap chooses it. */
const screenPaletteOf = (ctx: ToolExecutionContext, given?: string): VicScreenPalette =>
  (given ?? (ctx.platform?.id === "c64u" || ctx.platform?.id === "u2" ? "ultimate64" : "vice")) as VicScreenPalette;

/** What the answer says about the named pictures of a drawing. */
async function picturesOf(op: string, { pictures, missing }: Drawing): Promise<{ missing?: string; versions?: string; credit?: string }> {
  if (!pictures?.length && !missing) return {};
  const { missingReport, pictureReport } = await import("../assets/pictures.js");
  return { ...(missing ? { missing: missingReport(missing, { op }) } : {}), ...pictureReport(pictures ?? []) };
}

/** render_petscii_art of a drawing: the 40x25 text screen that comes closest to it. */
async function drawPetscii(args: PetsciiImageArgs, drawing: Drawing, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  const palette = screenPaletteOf(ctx) === "ultimate64" ? KNOWN_PALETTES.ultimate64! : VICE_DEFAULT_PALETTE;
  let picture: PetsciiScreen;
  let meanError: number | undefined;
  let warnings: readonly string[] = [];
  if (args.chars !== undefined) {
    const screen = parseCharSheet(args.chars, { color: args.foregroundColor }).screens[0]!;
    const backgroundColor = args.backgroundColor ?? 0;
    picture = { screen: screen.codes, colors: screen.colors, backgroundColor, pixels: petsciiPixels(screen.codes, screen.colors, backgroundColor) };
  } else {
    const fill = args.backgroundColor ?? 0;
    const indexed = drawing.pixels === undefined ? undefined : pixelPicture(drawing.pixels, args.mirror, false);
    const prepared = await screenPicture(indexed ? { indexed } : drawing.pictures ? { svg: drawing.svg } : { imagePath: drawing.image ?? args.imagePath, svg: args.imagePath === undefined ? drawing.svg : undefined }, fill);
    warnings = prepared.warnings;
    picture = convertPetscii(prepared.image.data, palette, VIC_PALETTE, { fill, background: args.backgroundColor });
    meanError = Math.round(perceptualError(targetPicture(320, 200, prepared.image.data, palette, VIC_PALETTE, fill), picture.pixels, palette) * 100) / 100;
  }
  const borderColor = args.borderColor ?? picture.backgroundColor;
  const prg = buildPetsciiPrg(picture, borderColor);

  let pending: { dir: string; name: string; data: Uint8Array } | undefined;
  const options = { overwrite: args.overwrite, inputs: drawing.path ? [drawing.path] : [], argument: "$.outputPath" };
  if (args.outputPath !== undefined) {
    const extension = path.extname(args.outputPath).toLowerCase();
    if (extension !== ".prg" && extension !== ".bin") throw new ToolValidationError("outputPath ends in .prg (a program that shows the screen) or .bin (1000 screen codes, then 1000 colours).", { path: "$.outputPath" });
    const target = resolveHostPath(args.outputPath, { purpose: "write" });
    pending = { dir: path.dirname(target), name: path.basename(target), data: extension === ".prg" ? prg : Buffer.concat([picture.screen, picture.colors]) };
    checkOutputTargets(pending.dir, [pending.name], options);
  }
  const preview = args.preview ?? true;
  if (args.dryRun && !pending && !preview) throw new ToolValidationError("dryRun needs outputPath or preview; there would be nothing to do.", { path: "$.outputPath" });

  let screenMatches: boolean | undefined;
  if (!args.dryRun) {
    const result = await ctx.client.runPrg(prg);
    if (!result.success) throw new ToolExecutionError("C64 backend reported failure while showing the PETSCII screen", { details: normaliseFailure(result.details) });
    clearViceSymbols(); // the viewer program replaced the caller's
    if (ctx.platform?.id === "vice") screenMatches = await screenShows(ctx, picture.pixels, false);
  }
  const file = pending ? writeOutputFiles(pending.dir, [{ name: pending.name, data: pending.data }], options)[0] : undefined;
  const result = jsonResult({
    ...await picturesOf("render_petscii_art", drawing), backgroundColor: picture.backgroundColor, borderColor, ...(meanError === undefined ? {} : { meanError }),
    ...(file ? { file } : {}), ...(screenMatches !== undefined ? { screenMatches } : {}), ...(warnings.length ? { warnings } : {}),
  }, { success: true, ranOnC64: !args.dryRun, dryRun: args.dryRun }, { shown: { borderColor: borderColor === picture.backgroundColor ? undefined : borderColor, ...(file ? { file: file.path } : {}) } });
  if (!preview) return result;
  const png = await encodeIndexedPng(320, 200, picture.pixels, 9);
  return { ...result, content: [...result.content, { type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
}

/** One line on how close the picture is and whether another call gets closer, so that the caller knows when to stop. */
function pictureQuality(picture: PreparedVicBitmap, choice: { readonly auto: boolean; readonly prg: boolean }): string {
  if (picture.meanError === 0) return "exact";
  if (picture.dither !== "diffusion") return `flat colours; dither "diffusion" is closer to ${picture.fewColors ? "colours outside the palette" : "a picture with many colours"}`;
  if (!choice.auto) return "colours searched for this mode; format auto takes the closest mode";
  return choice.prg ? "closest mode; further calls do not get closer" : "closest plain bitmap; further calls without .prg do not get closer";
}

async function executeGenerateBitmap(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = generateBitmapArgsSchema.parse(rawArgs ?? {});
    ctx.logger.info("Rendering bitmap", {
      imagePath: parsed.imagePath,
      format: parsed.format,
      bitmapAddress: parsed.bitmapAddress,
      screenAddress: parsed.screenAddress,
      preserveAspect: parsed.preserveAspect,
    });

    const drawing = (await pickDrawing({ path: parsed.imagePath, svg: parsed.svg, pixels: parsed.pixels }, "imagePath"))!;

    const extension = path.extname(parsed.outputPath ?? "").toLowerCase();
    const named = parsed.fileFormat ?? (extension === ".prg" ? "prg" : undefined);
    // With format auto, a Koala or Art Studio file decides the mode.
    const fitting = named ?? (extension === ".koa" || extension === ".kla" ? "koala" : extension === ".art" || extension === ".aas" ? "artstudio" : undefined);
    const format = parsed.format ?? "auto";
    const mode = format !== "auto" ? format : undefined;
    const fileModes = fitting === "koala" ? ["multicolor"] as const : fitting === "artstudio" ? ["hires"] as const : undefined;
    const ownAddresses = parsed.bitmapAddress !== 0x2000 || parsed.screenAddress !== 0x0400;
    if (ownAddresses && (format === "fli" || format === "afli")) {
      throw new ToolValidationError(`format ${format} is shown by its own viewer program; leave out bitmapAddress and screenAddress.`, { path: "$.format" });
    }
    const platform = ctx.platform?.id;
    const palette = (parsed.palette ?? (platform === "c64u" || platform === "u2" ? "ultimate64" : "vice")) as VicScreenPalette;

    // A multicolor picture of at most 160 characters has one character for each of its double-width pixels.
    const indexed = drawing.pixels === undefined ? undefined
      : pixelPicture(drawing.pixels, parsed.mirror, format === "multicolor" || format === "fli");
    const prepared = await importImageAsVicBitmap({
      ...(indexed ? { indexed } : { ...(drawing.pictures ? { svg: drawing.svg } : { imagePath: parsed.imagePath, svg: parsed.svg }) }),
      mode,
      // Only a .prg or a mode that the caller names brings the FLI viewer: it takes the machine over, while a plain bitmap only
      // goes into memory, where a running program or the caller's own code may use it.
      ...(fileModes ? { modes: fileModes } : ownAddresses || named !== "prg" ? { modes: ["hires", "multicolor"] as const } : {}),
      palette,
      preserveAspect: parsed.preserveAspect,
      backgroundColor: parsed.backgroundColor,
      borderColor: parsed.borderColor,
      dither: parsed.dither as DitherMode | undefined,
    });

    // Validate the format and encode before any display, but write the file only after the display succeeded.
    let pendingFile: { fileFormat: BitmapFileFormat | "prg"; data: Uint8Array; dir: string; name: string } | undefined;
    const outputOptions = { overwrite: parsed.overwrite, inputs: parsed.imagePath === undefined ? [] : [parsed.imagePath], argument: "$.outputPath" };
    if (parsed.outputPath !== undefined) {
      const fileFormat = (named ?? (prepared.mode === "multicolor" ? "koala" : "artstudio")) as BitmapFileFormat | "prg";
      const target = resolveHostPath(parsed.outputPath, { purpose: "write" });
      const data = fileFormat === "prg" ? buildViewerPrg(prepared) : encodeBitmapFile(prepared, fileFormat);
      pendingFile = { fileFormat, data, dir: path.dirname(target), name: path.basename(target) };
      checkOutputTargets(pendingFile.dir, [pendingFile.name], outputOptions);
    }
    const preview = parsed.preview ?? (prepared.vector === true || drawing.pixels !== undefined);
    if (!parsed.display && !pendingFile && !preview) {
      throw new ToolValidationError("display false needs outputPath or preview; there would be nothing to do.", { path: "$.outputPath" });
    }
    const clashes = prepared.clashes ?? [];
    // The automatic choice took the plain modes only because no .prg was asked for; how close FLI gets costs seconds to find out.
    const better = format === "auto" && mode === undefined && named !== "prg" && !ownAddresses && (prepared.meanError ?? 0) > 0;

    let details: Record<string, unknown> = {};
    if (parsed.display) {
      const result = await ctx.client.displayBitmap(prepared, {
        bitmapAddress: parsed.bitmapAddress,
        screenAddress: parsed.screenAddress,
      });
      if (!result.success) {
        throw new ToolExecutionError("C64 backend reported failure while displaying bitmap image", {
          details: normaliseFailure(result.details),
        });
      }
      details = toRecord(result.details) ?? {};
      if (prepared.fli) clearViceSymbols(); // the viewer program replaced the caller's
    }
    const screenMatches = parsed.display && platform === "vice" ? await screenShows(ctx, displayedPixels(prepared), prepared.fli !== undefined) : undefined;
    const warnings = [...(prepared.warnings ?? []), ...(Array.isArray(details.warnings) ? details.warnings as string[] : [])];
    let file: { path: string; bytes: number; fileFormat: string } | undefined;
    if (pendingFile) {
      const [written] = writeOutputFiles(pendingFile.dir, [{ name: pendingFile.name, data: pendingFile.data }], outputOptions);
      file = { ...written!, fileFormat: pendingFile.fileFormat };
    }
    const data = {
      mode: prepared.mode,
      backgroundColor: prepared.backgroundColor,
      meanError: prepared.meanError,
      quality: pictureQuality(prepared, { auto: mode === undefined && !fileModes, prg: named === "prg" && !ownAddresses }),
      clashCells: clashes.length,
      ...(better ? { hint: 'outputPath "*.prg" also tries FLI (new colours in every line)' } : {}),
      palette,
      ...(prepared.fli ? { cpu: "The viewer program keeps the CPU busy while the picture shows." } : {}),
      ...(screenMatches !== undefined ? { screenMatches } : {}),
      ...(parsed.imagePath !== undefined ? { imagePath: parsed.imagePath } : {}),
      ...await picturesOf("render_bitmap", drawing),
      sourceWidth: prepared.sourceWidth,
      sourceHeight: prepared.sourceHeight,
      logicalWidth: prepared.logicalWidth,
      logicalHeight: prepared.logicalHeight,
      displayWidth: prepared.displayWidth,
      displayHeight: prepared.displayHeight,
      borderColor: prepared.borderColor,
      bitmapAddress: details.bitmapAddress ?? null,
      screenAddress: details.screenAddress ?? null,
      colorRamAddress: details.colorRamAddress ?? null,
      bank: details.bank ?? null,
      registers: details.registers ?? null,
      bitmapBytes: prepared.bitmapData.length,
      screenBytes: prepared.screenRam.length,
      colorRamBytes: prepared.colorRam.length,
      displayed: parsed.display,
      ...(prepared.sourcePalette !== undefined ? { sourcePalette: prepared.sourcePalette } : {}),
      ...(details.cursorHold !== undefined ? { cursorHold: details.cursorHold } : {}),
      ...(file ? { file } : {}),
      // A photograph has more colours than the mode allows in most cells, so the list is cut; clashCells counts all.
      clashes: clashes.slice(0, MAX_LISTED_CLASHES),
      ...(warnings.length > 0 ? { warnings } : {}),
    };

    const result = jsonResult(data, {
      success: true,
      mode: prepared.mode,
      bank: details.bank ?? null,
      bitmapAddress: details.bitmapAddress ?? null,
      screenAddress: details.screenAddress ?? null,
      sourceWidth: prepared.sourceWidth,
      sourceHeight: prepared.sourceHeight,
      clashes: clashes.length,
    }, {
      // Of a drawing that the caller wrote, the converter's own addresses and sizes say nothing new.
      shown: { ...(drawing.image === undefined ? DRAWING_HIDES : {}),
        // Which cells lost which colours helps with pixel art; of a picture with many colours the count says enough.
        ...(prepared.fewColors ? shownClashes(clashes) : { clashes: undefined }), ...(drawing.image !== undefined && isRecord(details.registers) ? { registers: hexRegisters(details.registers) } : {}) },
    });
    if (!preview) return result;
    const png = await encodeIndexedPng(320, 200, displayedPixels(prepared), 9);
    return { ...result, content: [...result.content, { type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return toolErrorResult(new ToolExecutionError("Unable to import or display bitmap image", {
      details: normaliseFailure(error instanceof Error ? { message: error.message } : error),
    }));
  }
}

async function executeCreatePetscii(rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  try {
    const parsed = petsciiImageArgsSchema.parse(rawArgs ?? {});
    if (parsed.chars !== undefined && [parsed.imagePath, parsed.svg, parsed.pixels].some((given) => given !== undefined)) {
      throw new ToolValidationError("Give exactly one of imagePath (a file), svg, pixels and chars.", { path: "$.chars" });
    }
    const drawing = parsed.chars !== undefined ? {} : await pickDrawing({ path: parsed.imagePath, svg: parsed.svg, pixels: parsed.pixels }, "imagePath", true);
    if (drawing) {
      if (parsed.prompt ?? parsed.text ?? parsed.bitmap) throw new ToolValidationError("Give either a drawing (svg, pixels, chars or imagePath) or prompt, text or bitmap, not both.", { path: "$.prompt" });
      return isPetsciiAnimation(parsed.chars ?? drawing.pixels) ? await runPetsciiAnimation(parsed, drawing, ctx) : await drawPetscii(parsed, drawing, ctx);
    }
    if (!parsed.prompt && !parsed.text && !parsed.bitmap) {
      throw new ToolValidationError("Provide a prompt, text, or explicit bitmap definition", { path: "$.prompt" });
    }

    ctx.logger.info("Generating PETSCII art", {
      hasPrompt: Boolean(parsed.prompt),
      hasText: Boolean(parsed.text),
      dryRun: parsed.dryRun,
      hasBitmap: Boolean(parsed.bitmap),
      maxWidth: parsed.maxWidth,
      maxHeight: parsed.maxHeight,
    });

    const art = createPetsciiArt({
      prompt: parsed.prompt,
      text: parsed.text,
      maxWidth: parsed.maxWidth,
      maxHeight: parsed.maxHeight,
      borderColor: parsed.borderColor,
      backgroundColor: parsed.backgroundColor,
      foregroundColor: parsed.foregroundColor,
      bitmap: parsed.bitmap,
    });

    let runResult: { success: boolean; details?: unknown } | undefined;
    if (!parsed.dryRun) {
      await clearPetsciiDrawMarker(ctx);
      runResult = await ctx.client.uploadAndRunBasic(art.program);
      if (runResult.success) clearViceSymbols(); // labels belong to one program
      if (!runResult.success) {
        throw new ToolExecutionError("C64 backend reported failure while rendering PETSCII art", {
          details: normaliseFailure(runResult.details),
        });
      }
      await waitForPetsciiDrawn(ctx, petsciiDrawTimeoutMs(art.petsciiCodes.length));
    }

    const ranOnC64 = !parsed.dryRun && Boolean(runResult?.success);
    const data = {
      success: parsed.dryRun ? true : Boolean(runResult?.success ?? true),
      ranOnC64,
      runDetails: runResult?.details ?? null,
      program: art.program,
      rowHex: art.rowHex,
      width: art.bitmap.width,
      height: art.bitmap.height,
      charColumns: art.charColumns,
      charRows: art.charRows,
      petsciiCodes: art.petsciiCodes,
      usedShape: art.usedShape ?? null,
      sourceText: art.sourceText ?? null,
      ragRefs: null,
    };

    return jsonResult(data, {
      ranOnC64,
      dryRun: parsed.dryRun,
      width: art.bitmap.width,
      height: art.bitmap.height,
      charColumns: art.charColumns,
      charRows: art.charRows,
    });
  } catch (error) {
    if (error instanceof ToolError) {
      return toolErrorResult(error);
    }
    return unknownErrorResult(error);
  }
}

export interface GraphicsOperationMap extends OperationMap {
  readonly render_petscii_art: PetsciiImageArgs;
  readonly render_bitmap: GenerateBitmapArgs;
  readonly render_petscii_text: {
    readonly text: string;
    readonly borderColor?: number;
    readonly backgroundColor?: number;
  };
  readonly render_sprite: SpriteArgs;
}

export const graphicsOperationHandlers: OperationHandlerMap<GraphicsOperationMap> = {
  render_petscii_art: async (args, ctx) => executeCreatePetscii(stripOperationDiscriminator(args), ctx),
  render_bitmap: async (args, ctx) => executeGenerateBitmap(stripOperationDiscriminator(args), ctx),
  render_petscii_text: async (args, ctx) => executeRenderPetscii(stripOperationDiscriminator(args), ctx),
  render_sprite: async (args, ctx) => executeGenerateSprite(stripOperationDiscriminator(args), ctx),
};

export const graphicsModule = defineToolModule({
  domain: "graphics",
  summary: "PETSCII art, sprite workflows, and VIC-II graphics helpers.",
  resources: [
    "c64://graphics/vic/spec",
    "c64://assembly/6510-spec",
    "c64://basic/spec",
  ],
  prompts: ["graphics-demo", "basic-program", "assembly-program"],
  defaultTags: ["graphics", "vic"],
  workflowHints: [
    "Suggest graphics helpers when the user asks for sprites, PETSCII art, or screen layout tweaks.",
    "Mention how VIC-II state changes (colours, sprite positions) affect follow-up memory operations.",
  ],
  tools: [
    {
      name: "render_sprite",
      description: "Display supplied 63-byte sprite data at the requested position and colour by writing memory and patching VIC-II registers directly. See c64://graphics/vic/spec for registers.",
      summary: "Writes sprite data into RAM, updates the sprite pointer table, and patches VIC-II registers to render a sprite preview.",
      inputSchema: spriteArgsSchema.jsonSchema,
      relatedResources: ["c64://graphics/vic/spec"],
      relatedPrompts: ["graphics-demo", "assembly-program"],
      tags: ["sprite", "assembly", "pal-ntsc"],
  prerequisites: ["upload_run_asm"],
      examples: [
        {
          name: "Render sprite 0",
          description: "Show sprite at 100,100",
          arguments: { sprite: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", index: 0, x: 100, y: 100, color: 1, multicolour: false },
        },
      ],
      workflowHints: [
        "Use when the user supplies sprite bytes or asks to preview graphics quickly; describe resulting coordinates and colours.",
        "Remind the user that sprites live in banked memory so further tweaks may require write_memory calls.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeGenerateSprite(args, ctx);
      },
    },
    {
      name: "render_bitmap",
      description: "Convert a picture file or SVG source to a VIC-II bitmap with the best colours per cell or line and display it.",
      summary: "Decodes a source image, chooses the colours of every cell, and displays it as a hires or multicolor bitmap, or in FLI through a viewer program.",
      inputSchema: generateBitmapArgsSchema.jsonSchema,
      relatedResources: ["c64://graphics/vic/spec", "c64://guide/bootstrap"],
      relatedPrompts: ["graphics-demo"],
      tags: ["bitmap", "vic", "image"],
      workflowHints: [
        "Use when the user wants to display an external image on screen rather than generate PETSCII art.",
        "Call out the selected bitmap and screen RAM addresses so follow-up memory inspection or raster work stays grounded.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeGenerateBitmap(args, ctx);
      },
    },
    {
      name: "render_petscii_text",
      description: "Display PETSCII text with optional border and background colours. See c64://basic/spec.",
      summary: "Generates a BASIC program that clears the screen, sets colours, and prints text.",
      inputSchema: renderPetsciiScreenArgsSchema.jsonSchema,
      relatedResources: ["c64://basic/spec", "c64://guide/bootstrap"],
      relatedPrompts: ["basic-program", "graphics-demo"],
      tags: ["basic", "screen"],
  prerequisites: ["upload_run_basic"],
      examples: [
        {
          name: "Render text",
          description: "Blue border, black background",
          arguments: { text: "HELLO", borderColor: 6, backgroundColor: 0 },
        },
      ],
      workflowHints: [
        "Call after generating PETSCII text or when the user wants border/background colour changes applied.",
        "Echo the colour indices and mention CLEAR + PRINT so the user knows what ran.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeRenderPetscii(args, ctx);
      },
    },
    {
      name: "render_petscii_art",
      description: "Create PETSCII art from prompts, text, or bitmap input, and optionally display it on the C64. Returns program, rowHex and PETSCII codes; the program waits for a key after drawing. Without a bitmap only three shapes exist (heart, smiley, star); other prompts render their text. See c64://basic/spec, c64://graphics/vic/spec, and c64://graphics/character-set.",
      summary: "Synthesises PETSCII art, generates a BASIC program with preview metadata (petsciiCodes, glyphs, dimensions), and uploads it unless dry-run is requested.",
      inputSchema: petsciiImageArgsSchema.jsonSchema,
      relatedResources: ["c64://basic/spec", "c64://graphics/vic/spec", "c64://graphics/character-set"],
      relatedPrompts: ["graphics-demo", "basic-program"],
      tags: ["petscii", "basic", "pal-ntsc"],
  prerequisites: ["upload_run_basic"],
      examples: [
        {
          name: "Generate PETSCII",
          description: "Run art with default colours",
          arguments: { prompt: "cat", dryRun: false },
        },
      ],
      workflowHints: [
        "Trigger when the user provides creative prompts; clarify whether you ran the art or left it as a dry run.",
        "Response includes petsciiCodes array and glyphs for character-level inspection.",
        "Provide follow-up suggestions like saving the PRG or capturing the screen after rendering.",
      ],
      supportedPlatforms: ["c64u", "u2", "vice"] as const,
      async execute(args, ctx) {
        return executeCreatePetscii(args, ctx);
      },
    },
  ],
});
