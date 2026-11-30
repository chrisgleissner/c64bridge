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
import { charsetInclude, charsetPreview, convertFont } from "../assets/font.js";

const inputPath = stringSchema({ description: "Source image (PNG, GIF, BMP, JPEG)." });
const outputDir = stringSchema({ description: "Output directory (created)." });
const assetName = stringSchema({ description: "File base name and label prefix." });
const color = numberSchema({ integer: true });
const colorIndex = (value: readonly number[] | undefined): void => {
  if (value?.some((entry) => entry < 0 || entry > 15)) throw new ToolValidationError("sharedColors must be colour indexes 0 to 15.", { path: "$.sharedColors" });
};
const cellLimit = (value: number | undefined, key: string, max: number): void => {
  if (value !== undefined && (value < 1 || value > max)) throw new ToolValidationError(`${key} must be 1 to ${max}.`, { path: `$.${key}` });
};

const convertSpritesArgs = objectSchema({
  description: "Sprite sheet to .bin, .inc, PNG.",
  properties: {
    op: literalSchema("convert_sprites"),
    inputPath, outputDir, name: assetName,
    mode: stringSchema({ enum: ["hires", "multicolor"] }),
    cellWidth: optionalSchema(numberSchema({ integer: true })),
    cellHeight: optionalSchema(numberSchema({ integer: true })),
    sharedColors: optionalSchema(arraySchema(color, { minItems: 2, maxItems: 2 })),
    overlay: optionalSchema(booleanSchema()),
  },
  required: ["op", "inputPath", "outputDir", "name", "mode"],
  additionalProperties: false,
});

const convertFontArgs = objectSchema({
  description: "8x8 glyph image to charset, screen-code order. Offline.",
  properties: { op: literalSchema("convert_font"), inputPath, outputDir, name: assetName },
  required: ["op", "inputPath", "outputDir", "name"],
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
      ]);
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
      const result = convertFont(await loadIndexedImage(args.inputPath));
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.bin`, data: result.charset.bytes },
        { name: `${name}.inc`, data: charsetInclude(name, result.charset) },
        { name: `${name}.png`, data: Buffer.from(charsetPreview(result.charset)) },
      ]);
      const data = {
        glyphs: result.charset.glyphs, columns: result.columns, rows: result.rows, background: result.background,
        files, clashes: result.clashes, ...(result.warnings.length ? { warnings: result.warnings } : {}),
      };
      return jsonResult(data, { success: true, glyphs: data.glyphs, clashes: result.clashes.length });
    }),
  },
];
