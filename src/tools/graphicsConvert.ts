// c64_graphics asset converters (roadmap T3): offline operations that read an image and write game data files.
import { Buffer } from "node:buffer";
import { arraySchema, literalSchema, numberSchema, objectSchema, optionalSchema, booleanSchema, stringSchema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import type { ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { loadIndexedImage } from "../assets/model.js";
import { validateAssetName, writeOutputFiles } from "../assets/output.js";
import { convertSprites, spriteSetBin, spriteSetInclude, spriteSetPreview } from "../assets/sprites.js";
import { convertUpic, upicFile, upicInclude, upicPreview } from "../assets/upic.js";
import { DEFAULT_INTENSITY, convertLed, ledInclude, parseColor, type LedEffect } from "../assets/led.js";
import { convertTiles, tileColorBin, tileDataBin, tileMapBin, tilesInclude, tilesPreview } from "../assets/tiles.js";
import { charsetInclude, charsetPreview, convertFont } from "../assets/font.js";

const inputPath = stringSchema({ description: "Source image." });
const outputDir = stringSchema({ description: "Output directory." });
const assetName = stringSchema({ description: "File base name and label prefix." });
const color = numberSchema({ integer: true });
const colorIndex = (value: readonly number[] | undefined): void => {
  if (value && value.length !== 2) throw new ToolValidationError("sharedColors needs exactly two colour indexes.", { path: "$.sharedColors" });
  if (value?.some((entry) => entry < 0 || entry > 15)) throw new ToolValidationError("sharedColors must be colour indexes 0 to 15.", { path: "$.sharedColors" });
};
const cellLimit = (value: number | undefined, key: string, max: number): void => {
  if (value !== undefined && (value < 1 || value > max)) throw new ToolValidationError(`${key} must be 1 to ${max}.`, { path: `$.${key}` });
};

const overwrite = optionalSchema(booleanSchema());
const convertSpritesArgs = objectSchema({
  description: "Sprite sheet to .bin, .inc, PNG.",
  properties: {
    op: literalSchema("convert_sprites"),
    inputPath, outputDir, name: assetName, overwrite,
    mode: stringSchema({ enum: ["hires", "multicolor"] }),
    cellWidth: optionalSchema(numberSchema({ integer: true })),
    cellHeight: optionalSchema(numberSchema({ integer: true })),
    sharedColors: optionalSchema(arraySchema(color, {})),
    overlay: optionalSchema(booleanSchema()),
  },
  required: ["op", "inputPath", "outputDir", "name", "mode"],
  additionalProperties: false,
});

const convertFontArgs = objectSchema({
  description: "8x8 glyph image to charset, screen-code order. Offline.",
  properties: {
    op: literalSchema("convert_font"), inputPath, outputDir, name: assetName, overwrite,
    background: optionalSchema(stringSchema({ description: "Paper: 0-15 or transparent." })),
  },
  required: ["op", "inputPath", "outputDir", "name"],
  additionalProperties: false,
});

const convertUpicArgs = objectSchema({
  description: "Image to Upic data. Offline.",
  properties: {
    op: literalSchema("convert_upic"), inputPath, outputDir, name: assetName, overwrite,
    padColor: optionalSchema(numberSchema({ integer: true })),
  },
  required: ["op", "inputPath", "outputDir", "name"],
  additionalProperties: false,
});

const convertLedArgs = objectSchema({
  description: "C64U LED table. Offline; unverified.",
  properties: {
    op: literalSchema("convert_led"), outputDir, name: assetName, overwrite,
    target: stringSchema({ enum: ["case", "keyboard"] }),
    effect: stringSchema({ enum: ["fixed", "gradient", "rainbow", "chase", "pulse"] }),
    colors: optionalSchema(arraySchema(stringSchema({}), {})),
    frames: optionalSchema(numberSchema({ integer: true })),
  },
  required: ["op", "outputDir", "name", "target", "effect"],
  additionalProperties: false,
});

const convertTilesArgs = objectSchema({
  description: "Image to deduplicated charset, tiles, map. Offline.",
  properties: {
    op: literalSchema("convert_tiles"), inputPath, outputDir, name: assetName, overwrite,
    colorMode: stringSchema({ enum: ["char", "tile"], description: "Ink colour per character or per tile." }),
    tileWidth: optionalSchema(numberSchema({ integer: true, description: "Multiple of 8, default 8." })),
    tileHeight: optionalSchema(numberSchema({ integer: true })),
  },
  required: ["op", "inputPath", "outputDir", "name", "colorMode"],
  additionalProperties: false,
});

function guard(run: () => Promise<ToolRunResult>): Promise<ToolRunResult> {
  return run().catch((error: unknown) => (error instanceof ToolError ? toolErrorResult(error) : unknownErrorResult(error)));
}

export const graphicsConvertOperations: GroupedOperationConfig[] = [
  {
    op: "convert_sprites",
    schema: convertSpritesArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertSpritesArgs.parse(rawArgs);
      colorIndex(args.sharedColors);
      cellLimit(args.cellWidth, "cellWidth", 96);
      cellLimit(args.cellHeight, "cellHeight", 84);
      const name = validateAssetName(args.name);
      const image = await loadIndexedImage(args.inputPath);
      const result = convertSprites({
        image, mode: args.mode === "multicolor" ? "multicolor" : "hires",
        cellWidth: args.cellWidth, cellHeight: args.cellHeight,
        sharedColors: args.sharedColors ? [args.sharedColors[0]!, args.sharedColors[1]!] : undefined,
        overlay: args.overlay,
      });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.bin`, data: spriteSetBin(result.set) },
        { name: `${name}.inc`, data: spriteSetInclude(name, result) },
        { name: `${name}.png`, data: spriteSetPreview(result) },
      ], { overwrite: args.overwrite });
      const data = {
        mode: args.mode, frames: result.frames, sprites: result.set.sprites.length,
        spritesPerFrame: result.spritesPerFrame, sharedColors: result.set.shared,
        ...(result.outlineColor !== undefined ? { outlineColor: result.outlineColor } : {}),
        files, clashes: result.clashes, ...(result.warnings.length ? { warnings: result.warnings } : {}),
      };
      return jsonResult(data, { success: true, sprites: data.sprites, clashes: result.clashes.length });
    }),
  },
  {
    op: "convert_font",
    schema: convertFontArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertFontArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const background = args.background === undefined || args.background === "transparent" ? args.background : Number(args.background);
      if (background !== undefined && background !== "transparent" && !(Number.isInteger(background) && background >= 0 && background <= 15)) {
        throw new ToolValidationError("background must be a colour index 0 to 15 or \"transparent\".", { path: "$.background" });
      }
      const result = convertFont(await loadIndexedImage(args.inputPath), { background });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.bin`, data: result.charset.bytes },
        { name: `${name}.inc`, data: charsetInclude(name, result.charset) },
        { name: `${name}.png`, data: Buffer.from(charsetPreview(result.charset)) },
      ], { overwrite: args.overwrite });
      const data = {
        glyphs: result.charset.glyphs, columns: result.columns, rows: result.rows, background: result.background,
        files, clashes: result.clashes, ...(result.warnings.length ? { warnings: result.warnings } : {}),
      };
      return jsonResult(data, { success: true, glyphs: data.glyphs, clashes: result.clashes.length });
    }),
  },
  {
    op: "convert_upic",
    schema: convertUpicArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertUpicArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const background = args.padColor ?? 0;
      if (!(Number.isInteger(background) && background >= 0 && background <= 15)) throw new ToolValidationError("padColor must be a colour index 0 to 15.", { path: "$.padColor" });
      const result = convertUpic(await loadIndexedImage(args.inputPath), { background });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.upic`, data: upicFile(name, result) },
        { name: `${name}.bin`, data: result.bitmap },
        { name: `${name}.pal`, data: result.palette },
        { name: `${name}.inc`, data: upicInclude(name, result) },
        { name: `${name}.png`, data: upicPreview(result) },
      ], { overwrite: args.overwrite });
      return jsonResult({
        width: result.width, height: result.height, background: result.background, files, verifiedOnHardware: false,
        ...(result.warnings.length ? { warnings: result.warnings } : {}),
      }, { success: true });
    }),
  },
  {
    op: "convert_led",
    schema: convertLedArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertLedArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const target = args.target === "keyboard" ? "keyboard" : "case";
      const result = convertLed({
        target, effect: args.effect as LedEffect,
        colors: (args.colors ?? []).map(parseColor), frames: args.frames ?? 1, intensity: DEFAULT_INTENSITY,
      });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.bin`, data: result.data },
        { name: `${name}.inc`, data: ledInclude(name, result, target) },
      ], { overwrite: args.overwrite });
      return jsonResult({
        target, effect: args.effect, leds: result.leds, window: result.window, frames: result.frames, frameBytes: result.frameBytes,
        intensity: result.intensity, byteOrder: result.order, files, verifiedOnHardware: false,
      }, { success: true });
    }),
  },
  {
    op: "convert_tiles",
    schema: convertTilesArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertTilesArgs.parse(rawArgs);
      cellLimit(args.tileWidth, "tileWidth", 64);
      cellLimit(args.tileHeight, "tileHeight", 64);
      const name = validateAssetName(args.name);
      const result = convertTiles(await loadIndexedImage(args.inputPath), {
        tileWidth: args.tileWidth, tileHeight: args.tileHeight, colorMode: args.colorMode === "tile" ? "tile" : "char",
      });
      const { set } = result;
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.chr`, data: set.charset.bytes },
        { name: `${name}.tiles`, data: tileDataBin(set) },
        { name: `${name}.col`, data: tileColorBin(set) },
        { name: `${name}.map`, data: tileMapBin(set) },
        { name: `${name}.inc`, data: tilesInclude(name, result) },
        { name: `${name}.png`, data: tilesPreview(set) },
      ], { overwrite: args.overwrite });
      const data = {
        charsUsed: result.charsUsed, charsMax: result.charsMax, tiles: set.tiles.length,
        tileWidth: set.tileWidth, tileHeight: set.tileHeight, mapColumns: set.mapColumns, mapRows: set.mapRows,
        background: set.background, mapEntryBytes: set.tiles.length > 256 ? 2 : 1,
        files, clashes: result.clashes, ...(result.warnings.length ? { warnings: result.warnings } : {}),
      };
      return jsonResult(data, { success: true, charsUsed: data.charsUsed, tiles: data.tiles, clashes: result.clashes.length });
    }),
  },
];
