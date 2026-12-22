// c64_graphics asset converters (roadmap T3): offline operations that read an image and write game data files.
import { Buffer } from "node:buffer";
import { arraySchema, literalSchema, numberSchema, objectSchema, optionalSchema, booleanSchema, stringSchema, type Schema } from "./schema.js";
import { jsonResult } from "./responses.js";
import { ToolError, ToolValidationError, toolErrorResult, unknownErrorResult } from "./errors.js";
import type { ToolRunResult } from "./types.js";
import type { GroupedOperationConfig } from "./registry/utils.js";
import { loadIndexedImage, type LoadedImage } from "../assets/model.js";
import { indexedToPng, validateAssetName, writeOutputFiles, type OutputFile } from "../assets/output.js";
import { shownClashes } from "../assets/clash.js";
import { importEditorFile } from "../assets/editorImport.js";
import { writeSpd, writeSpm } from "../assets/spriteFormats.js";
import { writeCtm } from "../assets/charPad.js";
import { convertSprites, type ConvertSpritesResult, spriteSetBin, spriteSetInclude, spriteSetPreview } from "../assets/sprites.js";
import { MAX_CHARS, convertTiles, type ConvertTilesResult, tileColorBin, tileDataBin, tileMapBin, tilesInclude, tilesPreview } from "../assets/tiles.js";
import { convertUpic, upicFile, upicInclude, upicPreview } from "../assets/upic.js";
import { DEFAULT_INTENSITY, convertLed, ledInclude, parseColor, type LedEffect } from "../assets/led.js";
import { charsetInclude, charsetPreview, convertFont } from "../assets/font.js";

const inputPath = stringSchema({ description: "Source file." });
const outputDir = stringSchema({});
const assetName = stringSchema({ description: "File and label name." });
const color = numberSchema({ integer: true });
const colorIndex = (value: readonly number[] | undefined): void => {
  if (value && value.length !== 2) throw new ToolValidationError("sharedColors needs exactly two colour indexes.", { path: "$.sharedColors" });
  if (value?.some((entry) => entry < 0 || entry > 15)) throw new ToolValidationError("sharedColors must be colour indexes 0 to 15.", { path: "$.sharedColors" });
};
/** The paper colour, a number or its digits; "transparent" only where `transparent` is set. */
function paperSchema(transparent: boolean): Schema<string> {
  const range = `background must be a colour index 0 to 15${transparent ? ' or "transparent"' : ""}.`;
  return {
    jsonSchema: { type: ["string", "integer"], description: transparent ? "0-15 or transparent." : "0-15." },
    parse: (value, path) => {
      if ((transparent && value === "transparent") || (/^\d{1,2}$/.test(String(value)) && Number(value) <= 15)) return String(value);
      throw new ToolValidationError(range, { path });
    },
  };
}
const cellLimit = (value: number | undefined, key: string, max: number): void => {
  if (value !== undefined && (value < 1 || value > max)) throw new ToolValidationError(`${key} must be 1 to ${max}.`, { path: `$.${key}` });
};

const overwrite = optionalSchema(booleanSchema());
const editor = optionalSchema(stringSchema({ enum: ["spd", "spm", "ctm"] }));
const convertSpritesArgs = objectSchema({
  description: "Sprite sheet to files.",
  properties: {
    op: literalSchema("convert_sprites"),
    inputPath, outputDir, name: assetName, overwrite,
    mode: stringSchema({ enum: ["hires", "multicolor"] }),
    cellWidth: optionalSchema(numberSchema({ integer: true })),
    cellHeight: optionalSchema(numberSchema({ integer: true })),
    sharedColors: optionalSchema(arraySchema(color, {})),
    overlay: optionalSchema(booleanSchema()),
    editor,
  },
  required: ["op", "inputPath", "outputDir", "name", "mode"],
  additionalProperties: false,
});

const convertFontArgs = objectSchema({
  description: "8x8 glyph image to charset, screen-code order. Offline.",
  properties: {
    op: literalSchema("convert_font"), inputPath, outputDir, name: assetName, overwrite,
    background: optionalSchema(paperSchema(true)),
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
  description: "Image to charset, tiles, map.",
  properties: {
    op: literalSchema("convert_tiles"), inputPath, outputDir, name: assetName, overwrite,
    colorMode: stringSchema({ enum: ["char", "tile"], description: "Ink per char or tile." }),
    tileWidth: optionalSchema(numberSchema({ integer: true, description: "Multiple of 8." })),
    tileHeight: optionalSchema(numberSchema({ integer: true })),
    mode: optionalSchema(stringSchema({ enum: ["hires", "multicolor"] })),
    background: optionalSchema(paperSchema(false)),
    sharedColors: optionalSchema(arraySchema(color, {})),
    editor,
  },
  required: ["op", "inputPath", "outputDir", "name", "colorMode"],
  additionalProperties: false,
});

const importArgs = objectSchema({
  description: "Editor file to the asset files, offline: SpritePad .spd v1, Spritemate .spm, CharPad .ctm v5 hires, Tiled .tmx 1.x, Petmate v1-3, Koala, Art Studio. Maps and screens give a PNG. Checked against public format docs and Spritemate, not against files from the editors.",
  properties: {
    op: literalSchema("import"), inputPath, outputDir, name: assetName, overwrite,
  },
  required: ["op", "inputPath", "outputDir", "name"],
  additionalProperties: false,
});

function spriteFiles(name: string, result: ConvertSpritesResult, editor?: string): OutputFile[] {
  return [
    { name: `${name}.bin`, data: spriteSetBin(result.set) },
    { name: `${name}.inc`, data: spriteSetInclude(name, result) },
    { name: `${name}.png`, data: spriteSetPreview(result) },
    ...(editor === "spd" ? [{ name: `${name}.spd`, data: writeSpd(result.set) }] : []),
    ...(editor === "spm" ? [{ name: `${name}.spm`, data: writeSpm(result.set) }] : []),
  ];
}

function tileFiles(name: string, result: ConvertTilesResult, editor?: string): { files: OutputFile[]; warnings: string[] } {
  const { set } = result;
  const ctm = editor === "ctm" ? writeCtm(set) : undefined;
  return {
    files: [
      { name: `${name}.chr`, data: set.charset.bytes },
      { name: `${name}.tiles`, data: tileDataBin(set) },
      { name: `${name}.col`, data: tileColorBin(set) },
      { name: `${name}.map`, data: tileMapBin(set) },
      { name: `${name}.inc`, data: tilesInclude(name, result) },
      { name: `${name}.png`, data: tilesPreview(set) },
      ...(ctm ? [{ name: `${name}.ctm`, data: ctm.data }] : []),
    ],
    warnings: ctm?.warnings ?? [],
  };
}

/** `sourcePalette` and `warnings` of a result: what the converter reports, after what happened to the source colours. */
function colorReport(image: LoadedImage, ...warnings: ReadonlyArray<readonly string[]>): Record<string, unknown> {
  const all = [...image.colors.warnings, ...warnings.flat()];
  return {
    ...(image.colors.sourcePalette !== undefined ? { sourcePalette: image.colors.sourcePalette } : {}),
    ...(all.length ? { warnings: all } : {}),
  };
}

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
      if (args.editor === "ctm") throw new ToolValidationError("editor for convert_sprites is spd or spm.", { path: "$.editor" });
      const image = await loadIndexedImage(args.inputPath);
      const result = convertSprites({
        image, mode: args.mode === "multicolor" ? "multicolor" : "hires",
        cellWidth: args.cellWidth, cellHeight: args.cellHeight,
        sharedColors: args.sharedColors ? [args.sharedColors[0]!, args.sharedColors[1]!] : undefined,
        overlay: args.overlay,
      });
      const files = writeOutputFiles(args.outputDir, spriteFiles(name, result, args.editor), { overwrite: args.overwrite, inputs: [args.inputPath] });
      const data = {
        mode: args.mode, frames: result.frames, sprites: result.set.sprites.length,
        spritesPerFrame: result.spritesPerFrame, sharedColors: result.set.shared,
        ...(result.outlineColor !== undefined ? { outlineColor: result.outlineColor } : {}),
        files, clashes: result.clashes, ...colorReport(image, result.warnings),
      };
      return jsonResult(data, { success: true, sprites: data.sprites, clashes: result.clashes.length }, { shown: shownClashes(result.clashes) });
    }),
  },
  {
    op: "convert_font",
    schema: convertFontArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = convertFontArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const background = args.background === undefined || args.background === "transparent" ? args.background : Number(args.background);
      const image = await loadIndexedImage(args.inputPath);
      const result = convertFont(image, { background });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.bin`, data: result.charset.bytes },
        { name: `${name}.inc`, data: charsetInclude(name, result.charset) },
        { name: `${name}.png`, data: Buffer.from(charsetPreview(result.charset)) },
      ], { overwrite: args.overwrite, inputs: [args.inputPath] });
      const data = {
        glyphs: result.charset.glyphs, columns: result.columns, rows: result.rows, background: result.background,
        files, clashes: result.clashes, ...colorReport(image, result.warnings),
      };
      return jsonResult(data, { success: true, glyphs: data.glyphs, clashes: result.clashes.length }, { shown: shownClashes(result.clashes) });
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
      const image = await loadIndexedImage(args.inputPath);
      const result = convertUpic(image, { background });
      const files = writeOutputFiles(args.outputDir, [
        { name: `${name}.upic`, data: upicFile(name, result) },
        { name: `${name}.bin`, data: result.bitmap },
        { name: `${name}.pal`, data: result.palette },
        { name: `${name}.inc`, data: upicInclude(name, result) },
        { name: `${name}.png`, data: upicPreview(result) },
      ], { overwrite: args.overwrite, inputs: [args.inputPath] });
      return jsonResult({
        width: result.width, height: result.height, background: result.background, files, verifiedOnHardware: false,
        ...colorReport(image, result.warnings),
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
      if (args.editor !== undefined && args.editor !== "ctm") throw new ToolValidationError("editor for convert_tiles is ctm.", { path: "$.editor" });
      const multicolor = args.mode === "multicolor";
      const { sharedColors } = args;
      colorIndex(sharedColors);
      const background = args.background === undefined ? undefined : Number(args.background);
      const image = await loadIndexedImage(args.inputPath);
      const result = convertTiles(image, {
        tileWidth: args.tileWidth, tileHeight: args.tileHeight, colorMode: args.colorMode === "tile" ? "tile" : "char",
        mode: multicolor ? "multicolor" : "hires", background, sharedColors: sharedColors ? [sharedColors[0]!, sharedColors[1]!] : undefined,
      });
      const { set } = result;
      const built = tileFiles(name, result, args.editor);
      const files = writeOutputFiles(args.outputDir, built.files, { overwrite: args.overwrite, inputs: [args.inputPath] });
      const data = {
        charsUsed: result.charsUsed, charsMax: result.charsMax, tiles: set.tiles.length,
        tileWidth: set.tileWidth, tileHeight: set.tileHeight, mapColumns: set.mapColumns, mapRows: set.mapRows,
        background: set.background, ...(set.shared ? { sharedColors: set.shared } : {}), mapEntryBytes: set.tiles.length > 256 ? 2 : 1,
        files, clashes: result.clashes, ...colorReport(image, result.warnings, built.warnings),
      };
      return jsonResult(data, { success: true, charsUsed: data.charsUsed, tiles: data.tiles, clashes: result.clashes.length }, { shown: shownClashes(result.clashes) });
    }),
  },
  {
    op: "import",
    schema: importArgs.jsonSchema,
    handler: (rawArgs) => guard(async () => {
      const args = importArgs.parse(rawArgs);
      const name = validateAssetName(args.name);
      const asset = await importEditorFile(args.inputPath);
      if (asset.kind === "sprites") {
        const count = asset.set.sprites.length;
        const paired = asset.set.sprites.some((sprite) => sprite.layer !== "single");
        const frames = paired ? count / 2 : count;
        const columns = Math.min(frames, 8);
        const result: ConvertSpritesResult = {
          set: asset.set, columns, rows: Math.ceil(frames / columns), frames, spritesPerFrame: paired ? 2 : 1,
          clashes: [], warnings: asset.warnings,
        };
        const files = writeOutputFiles(args.outputDir, spriteFiles(name, result), { overwrite: args.overwrite, inputs: [args.inputPath] });
        return jsonResult({ format: asset.format, kind: "sprites", sprites: count, frames, sharedColors: asset.set.shared, files, ...(asset.warnings.length ? { warnings: asset.warnings } : {}) }, { success: true, kind: "sprites", sprites: count });
      }
      if (asset.kind === "tiles") {
        const result: ConvertTilesResult = { set: asset.set, charsUsed: asset.set.charset.glyphs, charsMax: MAX_CHARS, clashes: [], warnings: asset.warnings };
        const files = writeOutputFiles(args.outputDir, tileFiles(name, result).files, { overwrite: args.overwrite, inputs: [args.inputPath] });
        return jsonResult({
          format: asset.format, kind: "tiles", charsUsed: result.charsUsed, tiles: asset.set.tiles.length,
          tileWidth: asset.set.tileWidth, tileHeight: asset.set.tileHeight, mapColumns: asset.set.mapColumns, mapRows: asset.set.mapRows,
          background: asset.set.background, colorMode: asset.set.colorMode, files, ...(asset.warnings.length ? { warnings: asset.warnings } : {}),
        }, { success: true, kind: "tiles", tiles: asset.set.tiles.length });
      }
      const files = writeOutputFiles(args.outputDir, [{ name: `${name}.png`, data: indexedToPng(asset.image) }], { overwrite: args.overwrite, inputs: [args.inputPath, ...(asset.files ?? [])] });
      return jsonResult({
        format: asset.format, kind: "image", width: asset.image.width, height: asset.image.height,
        next: "Convert the PNG with convert_sprites, convert_tiles or convert_font.", files, ...(asset.warnings.length ? { warnings: asset.warnings } : {}),
      }, { success: true, kind: "image" });
    }),
  },
];
