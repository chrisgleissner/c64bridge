import { rangeOverlapsIo } from "./ioRange.js";
import { readHostFile } from "./hostPaths.js";
import { ToolValidationError } from "./tools/errors.js";
import {
  convertCells,
  perceptualError,
  targetPicture,
  VICE_DEFAULT_PALETTE,
  type DitherMode,
  type Rgb,
  type TargetPicture,
} from "./vicConvert.js";
import { convertFli, type FliData, type FliMode } from "./vicFli.js";
import { KNOWN_PALETTES, translateSourceColors } from "./assets/palettes.js";
import type { ClashEntry } from "./assets/clash.js";
import type { ResizeStrategy } from "jimp";


export type VicBitmapMode = "hires" | "multicolor";
/** All modes of the converter: the two plain bitmaps, and the FLI modes that only the viewer program can show. */
export type PictureMode = VicBitmapMode | FliMode;

/** An FLI mode replaces a plain one only when it lowers the mean error by more than this: it keeps the CPU busy. */
const FLI_MIN_GAIN = 0.1;

const ALL_MODES: readonly PictureMode[] = ["hires", "multicolor", "afli", "fli"];
/**
 * The modes that are tried for a dithered picture. Hires shows nothing that afli cannot show, and fli, whose left columns
 * have one colour per line, was farther from the source than afli in every picture that was measured.
 */
const DITHERED_MODES: readonly PictureMode[] = ["multicolor", "afli"];

/** The screen for which the colours are chosen: the default colours of x64sc, or those of the Ultimate 64. */
export type VicScreenPalette = "vice" | "ultimate64";

const SCREEN_PALETTES: Readonly<Record<VicScreenPalette, readonly Rgb[]>> = {
  vice: VICE_DEFAULT_PALETTE,
  ultimate64: KNOWN_PALETTES.ultimate64!,
};

export interface RgbaImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface BitmapImportOptions {
  /** A picture file, SVG included. */
  readonly imagePath?: string;
  /** SVG source, instead of imagePath. */
  readonly svg?: string;
  /** Colour indexes, -1 for transparent, instead of a file. */
  readonly indexed?: { readonly width: number; readonly height: number; readonly pixels: Int8Array };
  /** Without it, the modes of `modes` are converted and the one with the smallest error is taken. */
  readonly mode?: PictureMode;
  /** Candidates without `mode`; default all four. */
  readonly modes?: readonly PictureMode[];
  readonly palette?: VicScreenPalette;
  readonly preserveAspect?: boolean;
  readonly backgroundColor?: number;
  readonly borderColor?: number;
  readonly dither?: DitherMode;
}

export interface PreparedVicBitmap {
  readonly mode: PictureMode;
  /** Set for the FLI modes; screenRam is then unused. */
  readonly fli?: FliData;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly backgroundColor: number;
  readonly borderColor: number;
  readonly bitmapData: Uint8Array;
  readonly screenRam: Uint8Array;
  readonly colorRam: Uint8Array;
  /** Cells that needed more colours than the mode allows; x and y are in 320x200 display pixels. */
  readonly clashes?: readonly ClashEntry[];
  /** Known palette whose colours were translated by index; absent when the source uses VIC_PALETTE or no known palette. */
  readonly sourcePalette?: string;
  readonly warnings?: readonly string[];
  /** The source has at most 16 colours: pixel art, line art or a flat drawing. */
  readonly fewColors?: boolean;
  /** The source was SVG. */
  readonly vector?: boolean;
  /** The dithering that was used. */
  readonly dither?: DitherMode;
  /** Mean perceptual error against the source (see perceptualError); set by importImageAsVicBitmap. */
  readonly meanError?: number;
}

export interface VicBitmapMemoryLayout {
  readonly bank: number;
  readonly bankBase: number;
  readonly bitmapAddress: number;
  readonly screenAddress: number;
  readonly colorRamAddress: number;
  readonly d018: number;
}

export interface VicBitmapRegisters {
  readonly dd00: number;
  readonly d011: number;
  readonly d016: number;
  readonly d018: number;
  readonly d020: number;
  readonly d021: number;
}

interface JimpBitmapLike {
  readonly bitmap: {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array | Buffer;
  };
  clone(): JimpBitmapLike;
  resize(options: { w: number; h: number; mode?: ResizeStrategy }): JimpBitmapLike;
  composite(source: JimpBitmapLike, x: number, y: number): JimpBitmapLike;
}

const VIC_BANK_SIZE = 0x4000;
const BITMAP_BYTE_LENGTH = 8000;
const SCREEN_RAM_BYTE_LENGTH = 1000;
const COLOR_RAM_BYTE_LENGTH = 1000;
const COLOR_RAM_ADDRESS = 0xD800;
const CHAR_ROM_SHADOW_OFFSET = 0x1000;
const CHAR_ROM_SHADOW_LENGTH = 0x1000;

export const VIC_PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0x00, 0x00, 0x00],
  [0xFF, 0xFF, 0xFF],
  [0x81, 0x33, 0x38],
  [0x75, 0xCE, 0xC8],
  [0x8E, 0x3C, 0x97],
  [0x56, 0xAC, 0x4D],
  [0x2E, 0x2C, 0x9B],
  [0xED, 0xF1, 0x71],
  [0x8E, 0x50, 0x29],
  [0x55, 0x38, 0x00],
  [0xC4, 0x6C, 0x71],
  [0x4A, 0x4A, 0x4A],
  [0x7B, 0x7B, 0x7B],
  [0xA9, 0xFF, 0x9F],
  [0x70, 0x6D, 0xEB],
  [0xB2, 0xB2, 0xB2],
];

const MAX_IMPORT_IMAGE_DIMENSION = 4096;
const PNG_SIGNATURE = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

function assertImageDimensions(width: number, height: number): void {
  if (width > MAX_IMPORT_IMAGE_DIMENSION || height > MAX_IMPORT_IMAGE_DIMENSION) {
    throw new ToolValidationError(
      `Image is ${width} x ${height} pixels; the limit is ${MAX_IMPORT_IMAGE_DIMENSION} x ${MAX_IMPORT_IMAGE_DIMENSION}.`,
    );
  }
}

/**
 * Width and height declared in the file header, read before any decoder allocates the pixel
 * buffer. Formats: PNG (IHDR), GIF (logical screen descriptor), BMP (BITMAPINFOHEADER), JPEG (first SOF marker).
 */
export function peekImageDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (buffer.length >= 24 && PNG_SIGNATURE.every((byte, index) => buffer[index] === byte)) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length >= 10 && buffer.toString("latin1", 0, 3) === "GIF") {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (buffer.length >= 26 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    const headerSize = buffer.readUInt32LE(14);
    if (headerSize === 12) return { width: buffer.readUInt16LE(18), height: buffer.readUInt16LE(20) };
    return { width: Math.abs(buffer.readInt32LE(18)), height: Math.abs(buffer.readInt32LE(22)) };
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      const marker = buffer[offset + 1]!;
      if (marker === 0xff) { offset += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (offset + 9 > buffer.length) return undefined;
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      offset += 2 + buffer.readUInt16BE(offset + 2);
    }
  }
  return undefined;
}

/** The decoded picture; SVG, given as source or as a file, is drawn at the size that it has on the screen. */
async function readPicture(options: BitmapImportOptions, fill: number): Promise<{ image: JimpBitmapLike; svgWarnings?: string[] }> {
  let svg = options.svg;
  let buffer: Buffer | undefined;
  if (svg === undefined && !options.indexed) {
    const imagePath = options.imagePath!;
    // The path is confined and read as a regular file; Jimp.read would fetch http(s) values and read any path.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(imagePath)) {
      throw new ToolValidationError("imagePath must be a local file path; URLs are not fetched.");
    }
    buffer = await readHostFile(imagePath);
    // No pixel format begins with "<".
    if (/\.svg$/i.test(imagePath) || /^(?:\uFEFF)?\s*</.test(buffer.toString("utf8", 0, 256))) svg = buffer.toString("utf8");
  }
  const header = buffer && svg === undefined ? peekImageDimensions(buffer) : undefined;
  if (header) {
    assertImageDimensions(header.width, header.height);
  }
  const { Jimp } = await import("jimp");
  if (options.indexed) {
    const { width, height, pixels } = options.indexed;
    const image = new Jimp({ width, height });
    image.bitmap.data.fill(0);
    pixels.forEach((color, p) => { if (color >= 0) image.bitmap.data.set([...VIC_PALETTE[color]!, 255], p * 4); });
    return { image: image as unknown as JimpBitmapLike };
  }
  if (svg === undefined) {
    const image = await Jimp.fromBuffer(buffer!);
    assertImageDimensions(image.bitmap.width, image.bitmap.height);
    return { image };
  }
  const { rasteriseSvg } = await import("./svgPicture.js");
  const raster = await rasteriseSvg(svg, { background: VIC_PALETTE[fill]!, preserveAspect: options.preserveAspect !== false });
  const image = new Jimp({ width: raster.width, height: raster.height });
  image.bitmap.data.set(raster.data);
  return { image: image as unknown as JimpBitmapLike, svgWarnings: raster.warnings };
}

/** The picture of a file, SVG or colour indexes as it fills a 320x200 screen. */
export async function screenPicture(options: BitmapImportOptions, fill: number): Promise<{ image: RgbaImageData; warnings: readonly string[] }> {
  const { image, svgWarnings } = await readPicture(options, fill);
  const canvas = await renderImageToLogicalCanvas(image, { width: 320, height: 200, preserveAspect: options.preserveAspect !== false, backgroundColor: fill });
  return { image: canvas, warnings: svgWarnings ?? [] };
}

export async function importImageAsVicBitmap(options: BitmapImportOptions): Promise<PreparedVicBitmap> {
  // The colour of transparent pixels and of the bars which preserveAspect leaves.
  const fill = normaliseColorIndex(options.backgroundColor ?? 0);
  const { image, svgWarnings } = await readPicture(options, fill);
  // A caller that names one of the plain modes for a pixel image gets what that call always gave: no dither, background 0.
  const plain = (options.mode === "hires" || options.mode === "multicolor") && !options.indexed && svgWarnings === undefined;
  const given = options.backgroundColor === undefined && !plain ? undefined : fill;
  const colors = translateSourceColors(image.bitmap.data, VIC_PALETTE);
  const sourceWidth = image.bitmap.width;
  const sourceHeight = image.bitmap.height;
  const borderColor = normaliseColorIndex(options.borderColor ?? fill);
  const palette = SCREEN_PALETTES[options.palette ?? "vice"];
  // Pixel art is not dithered; a picture with many colours is.
  const fewColors = hasFewColors(image.bitmap.data);
  const dither = options.dither ?? (plain || fewColors ? "none" : "diffusion");
  const canvas = async (width: number): Promise<RgbaImageData> => renderImageToLogicalCanvas(image, {
    width,
    height: 200,
    preserveAspect: options.preserveAspect !== false,
    backgroundColor: fill,
    // A multicolour pixel is two hires pixels wide, so the 160x200 canvas shows as 320x200.
    pixelWidthRatio: width === 160 ? 2 : 1,
  });
  const square = await canvas(320);
  const reference = targetPicture(320, 200, square.data, palette, VIC_PALETTE, fill);

  const modes: readonly PictureMode[] = options.mode ? [options.mode] : options.modes ?? (dither === "diffusion" ? DITHERED_MODES : ALL_MODES);
  let best: { prepared: PreparedVicBitmap; rgba: RgbaImageData; meanError: number } | undefined;
  for (const mode of modes) {
    const rgba = mode === "hires" || mode === "afli" ? square : await canvas(160);
    const prepared = mode === "hires" || mode === "multicolor"
      ? convertRgbaToVicBitmap(rgba, { mode, backgroundColor: given, fillColor: fill, borderColor, dither, palette })
      : convertRgbaToFli(rgba, { mode, fillColor: fill, borderColor, dither, palette });
    const meanError = perceptualError(reference, displayedPixels(prepared), palette);
    const gain = prepared.fli && best && !best.prepared.fli ? FLI_MIN_GAIN : 1e-9;
    if (!best || meanError < best.meanError - gain) best = { prepared, rgba, meanError };
  }
  const { prepared, rgba, meanError } = best!;

  const warnings = [...svgWarnings ?? [], ...colors.warnings.map((warning) => warning.replace(/ became the nearest colour index: .*$/, " were matched cell by cell. Draw with the exact RGB values to choose the index."))];
  const hiddenPixels = opaquePixelsLikeTransparent(image.bitmap.data, fill);
  if (hiddenPixels > 0) {
    warnings.push(`Transparent pixels became backgroundColor ${fill}, which ${hiddenPixels} opaque pixel(s) of the picture also have, so these cannot be told apart. Pass another backgroundColor.`);
  }
  if (prepared.mode === "multicolor" && options.preserveAspect !== false && sourceWidth === 160 && sourceHeight === 200) {
    warnings.push("The 160x200 picture was treated as square pixels and scaled to half the width of the screen. Pass preserveAspect: false if its pixels are multicolor pixels.");
  }
  const clashCells = prepared.clashes?.length ?? 0;
  if (prepared.mode === "multicolor" && given !== undefined && dither === "none" && clashCells > 0) {
    const free = convertRgbaToVicBitmap(rgba, { mode: "multicolor", fillColor: fill, dither, palette });
    if (free.clashes!.length < clashCells) {
      warnings.push(`With backgroundColor ${free.backgroundColor} ${free.clashes!.length} cell(s) of this picture clash instead of ${clashCells}.`);
    }
  }

  return {
    ...prepared,
    sourceWidth,
    sourceHeight,
    meanError: Math.round(meanError * 100) / 100,
    fewColors,
    dither,
    ...(svgWarnings ? { vector: true } : {}),
    ...(colors.sourcePalette !== undefined ? { sourcePalette: colors.sourcePalette } : {}),
    warnings,
  };
}

/** The FLI form of a picture; multicolor FLI takes a 160x200 image, hires FLI 320x200. */
function convertRgbaToFli(
  image: RgbaImageData,
  options: { readonly mode: FliMode; readonly fillColor: number; readonly borderColor: number; readonly dither: DitherMode; readonly palette: readonly Rgb[] },
): PreparedVicBitmap {
  const picture = targetPicture(image.width, image.height, image.data, options.palette, VIC_PALETTE, options.fillColor);
  const { bitmapData, colorRam, screens, lineColors, sprite, strip } = convertFli(picture, options.palette, options.dither).data;
  return {
    mode: options.mode,
    sourceWidth: image.width,
    sourceHeight: 200,
    logicalWidth: image.width,
    logicalHeight: 200,
    displayWidth: 320,
    displayHeight: 200,
    backgroundColor: options.fillColor,
    borderColor: options.borderColor,
    bitmapData,
    screenRam: screens.slice(0, 1000),
    colorRam,
    fli: { screens, lineColors, sprite, ...(strip ? { strip } : {}) },
    clashes: [], // every line of a cell has its own colours
  };
}

/** One colour index per pixel of the 320x200 screen that the converted data shows. */
export function displayedPixels(picture: PreparedVicBitmap): Uint8Array {
  const out = new Uint8Array(320 * 200);
  for (let p = 0; p < out.length; p += 1) {
    const x = p % 320, y = Math.floor(p / 320);
    const cell = Math.floor(y / 8) * 40 + (x >> 3);
    const byte = picture.bitmapData[cell * 8 + (y & 7)]!;
    const fli = picture.fli;
    // In FLI the screen colours of the lines from 196 on are those of line 196, and the left columns show one colour
    // or the pixels of two sprites.
    const screen = fli ? fli.screens[(Math.min(y, 196) & 7) * 1000 + cell]! : picture.screenRam[cell]!;
    if (fli && x < 24) {
      out[p] = fli.strip ? fli.strip.pixels[y * 24 + x]! : fli.lineColors[y]!;
    } else if (picture.mode === "hires" || picture.mode === "afli") {
      out[p] = (byte >> (7 - (x & 7))) & 1 ? screen >> 4 : screen & 0x0f;
    } else {
      const background = fli ? fli.lineColors[y]! : picture.backgroundColor;
      out[p] = [background, screen >> 4, screen & 0x0f, picture.colorRam[cell]! & 0x0f][(byte >> (6 - (x & 6))) & 3]!;
    }
  }
  return out;
}

export function convertRgbaToVicBitmap(
  image: RgbaImageData,
  options: {
    readonly mode: VicBitmapMode;
    /** Multicolor background; without it the best one is chosen. Also the colour of transparent pixels, else fillColor. */
    readonly backgroundColor?: number;
    readonly fillColor?: number;
    readonly borderColor?: number;
    readonly dither?: DitherMode;
    readonly palette?: readonly Rgb[];
  },
): PreparedVicBitmap {
  if (image.width <= 0 || image.height <= 0) {
    throw new Error("Bitmap image must have positive dimensions");
  }
  if (image.data.length !== image.width * image.height * 4) {
    throw new Error("RGBA image buffer length must equal width * height * 4");
  }
  const multicolor = options.mode === "multicolor";
  if (image.width !== (multicolor ? 160 : 320) || image.height !== 200) {
    throw new Error(multicolor ? "Multicolor bitmap conversion requires a 160x200 logical image" : "Hi-res bitmap conversion requires a 320x200 logical image");
  }

  const fill = normaliseColorIndex(options.fillColor ?? options.backgroundColor ?? 0);
  const given = options.backgroundColor === undefined ? undefined : normaliseColorIndex(options.backgroundColor);
  const palette = options.palette ?? VIC_PALETTE;
  const picture = targetPicture(image.width, image.height, image.data, palette, VIC_PALETTE, fill);
  const converted = convertCells(picture, palette, options.dither ?? "none", given);
  // In hires mode no pixel shows $D021, so the reported colour is that of the bars.
  const backgroundColor = multicolor ? converted.background : fill;
  return packBitmap(picture, palette, converted.pixels, options.mode, backgroundColor, normaliseColorIndex(options.borderColor ?? fill));
}

export function resolveVicBitmapMemoryLayout(
  bitmapAddress = 0x2000,
  screenAddress = 0x0400,
): VicBitmapMemoryLayout {
  validateAddress(bitmapAddress, BITMAP_BYTE_LENGTH, "bitmapAddress");
  validateAddress(screenAddress, SCREEN_RAM_BYTE_LENGTH, "screenAddress");

  const bank = Math.floor(bitmapAddress / VIC_BANK_SIZE);
  const bankBase = bank * VIC_BANK_SIZE;
  if (Math.floor(screenAddress / VIC_BANK_SIZE) !== bank) {
    throw new Error("Bitmap RAM and screen RAM must be within the same 16 KB VIC bank");
  }

  const bitmapOffset = bitmapAddress - bankBase;
  const screenOffset = screenAddress - bankBase;
  if (bitmapOffset !== 0x0000 && bitmapOffset !== 0x2000) {
    throw new Error("Bitmap RAM must be aligned to $0000 or $2000 within the selected VIC bank");
  }
  if (screenOffset % 0x0400 !== 0) {
    throw new Error("Screen RAM must be aligned to a 1 KB boundary within the selected VIC bank");
  }
  if (screenOffset > 0x3C00) {
    throw new Error("Screen RAM must fit entirely inside the selected VIC bank");
  }
  if (rangesOverlap(bitmapAddress, BITMAP_BYTE_LENGTH, screenAddress, SCREEN_RAM_BYTE_LENGTH)) {
    throw new Error("Bitmap RAM and screen RAM must not overlap");
  }
  if (rangeOverlapsIo(bitmapAddress, BITMAP_BYTE_LENGTH)) {
    throw new Error("Bitmap RAM must not overlap the I/O area $D000-$DFFF");
  }
  if (rangeOverlapsIo(screenAddress, SCREEN_RAM_BYTE_LENGTH)) {
    throw new Error("Screen RAM must not overlap the I/O area $D000-$DFFF");
  }
  // In banks 0 and 2 the VIC reads the character ROM, not RAM, at bank offsets $1000-$1FFF.
  if (bank === 0 || bank === 2) {
    const shadowStart = bankBase + CHAR_ROM_SHADOW_OFFSET;
    const shadowRange = `$${formatHex(shadowStart)}-$${formatHex(shadowStart + CHAR_ROM_SHADOW_LENGTH - 1)}`;
    if (rangesOverlap(bitmapOffset, BITMAP_BYTE_LENGTH, CHAR_ROM_SHADOW_OFFSET, CHAR_ROM_SHADOW_LENGTH)) {
      throw new Error(`Bitmap RAM must not overlap the character ROM shadow at ${shadowRange} in VIC bank ${bank}`);
    }
    if (rangesOverlap(screenOffset, SCREEN_RAM_BYTE_LENGTH, CHAR_ROM_SHADOW_OFFSET, CHAR_ROM_SHADOW_LENGTH)) {
      throw new Error(`Screen RAM must not overlap the character ROM shadow at ${shadowRange} in VIC bank ${bank}`);
    }
  }

  const screenNibble = ((screenOffset / 0x0400) & 0x0F) << 4;
  const bitmapBit = bitmapOffset === 0x2000 ? 0x08 : 0x00;
  return {
    bank,
    bankBase,
    bitmapAddress,
    screenAddress,
    colorRamAddress: COLOR_RAM_ADDRESS,
    d018: screenNibble | bitmapBit,
  };
}

export function buildVicBitmapRegisters(
  layout: VicBitmapMemoryLayout,
  options: {
    readonly mode: VicBitmapMode;
    readonly backgroundColor?: number;
    readonly borderColor?: number;
    readonly currentDd00?: number;
  },
): VicBitmapRegisters {
  const backgroundColor = normaliseColorIndex(options.backgroundColor ?? 0);
  const borderColor = normaliseColorIndex(options.borderColor ?? backgroundColor);
  const bankBits = (~layout.bank) & 0x03;
  return {
    dd00: ((options.currentDd00 ?? 0) & 0xFC) | bankBits,
    d011: 0x3B,
    d016: options.mode === "multicolor" ? 0x18 : 0x08,
    d018: layout.d018,
    d020: borderColor,
    d021: backgroundColor,
  };
}

/** Pictures with at most this many distinct colours are pixel art or line art; photographs have far more. */
const PIXEL_ART_MAX_COLORS = 16;

/**
 * Resizes a copy of the image. Pixel art that is enlarged keeps its exact pixels (nearest neighbour), because the
 * default interpolation would put blended colours between them; everything else uses the default interpolation.
 */
async function resizeImage(image: JimpBitmapLike, width: number, height: number): Promise<JimpBitmapLike> {
  const enlarges = width >= image.bitmap.width && height >= image.bitmap.height;
  if (!enlarges || !hasFewColors(image.bitmap.data)) return image.clone().resize({ w: width, h: height });
  const { ResizeStrategy } = await import("jimp");
  return image.clone().resize({ w: width, h: height, mode: ResizeStrategy.NEAREST_NEIGHBOR });
}

function hasFewColors(rgba: Uint8Array | Buffer): boolean {
  const colors = new Set<number>();
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3]!;
    colors.add(alpha === 0 ? 0 : (rgba[i]! * 0x1000000) + (rgba[i + 1]! << 16) + (rgba[i + 2]! << 8) + alpha);
    if (colors.size > PIXEL_ART_MAX_COLORS) return false;
  }
  return true;
}

async function renderImageToLogicalCanvas(
  image: JimpBitmapLike,
  options: { readonly width: number; readonly height: number; readonly preserveAspect: boolean; readonly backgroundColor: number; readonly pixelWidthRatio?: number },
): Promise<RgbaImageData> {
  const background = paletteColorToJimp(normaliseColorIndex(options.backgroundColor));
  if (!options.preserveAspect) {
    const stretched = await resizeImage(image, options.width, options.height);
    return {
      width: stretched.bitmap.width,
      height: stretched.bitmap.height,
      data: Uint8Array.from(stretched.bitmap.data),
    };
  }

  const ratio = options.pixelWidthRatio ?? 1;
  const scale = Math.min((options.width * ratio) / image.bitmap.width, options.height / image.bitmap.height);
  const renderWidth = Math.min(options.width, Math.max(1, Math.round((image.bitmap.width * scale) / ratio)));
  const renderHeight = Math.max(1, Math.round(image.bitmap.height * scale));
  const resized = await resizeImage(image, renderWidth, renderHeight);
  const { Jimp } = await import("jimp");
  const canvas = new Jimp({ width: options.width, height: options.height, color: background });
  const offsetX = Math.floor((options.width - renderWidth) / 2);
  const offsetY = Math.floor((options.height - renderHeight) / 2);
  canvas.composite(resized, offsetX, offsetY);
  return {
    width: canvas.bitmap.width,
    height: canvas.bitmap.height,
    data: Uint8Array.from(canvas.bitmap.data),
  };
}

/** Opaque pixels that have the colour which the transparent pixels of the picture get; 0 when no pixel is transparent. */
function opaquePixelsLikeTransparent(rgba: Uint8Array | Buffer, transparentColor: number): number {
  const counts = new Map<number, number>();
  let transparent = false;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! < 64) {
      transparent = true;
      continue;
    }
    const key = (rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (!transparent) return 0;
  let same = 0;
  for (const [key, count] of counts) if (nearestPaletteIndex(key >> 16, (key >> 8) & 0xff, key & 0xff) === transparentColor) same += count;
  return same;
}

/** Writes the colour indices of the cells as bitmap, screen RAM and colour RAM, and lists the cells that lost colours. */
function packBitmap(
  picture: TargetPicture,
  palette: readonly Rgb[],
  pixels: Uint8Array,
  mode: VicBitmapMode,
  backgroundColor: number,
  borderColor: number,
): PreparedVicBitmap {
  const multicolor = mode === "multicolor";
  const width = picture.width;
  const cellWidth = width / 40;
  const wanted = nearestColors(picture, palette);
  const bitmapData = new Uint8Array(BITMAP_BYTE_LENGTH);
  const screenRam = new Uint8Array(SCREEN_RAM_BYTE_LENGTH);
  const colorRam = new Uint8Array(COLOR_RAM_BYTE_LENGTH);
  const clashes: ClashEntry[] = [];
  for (let cell = 0; cell < 1000; cell += 1) {
    const startX = (cell % 40) * cellWidth;
    const startY = Math.floor(cell / 40) * 8;
    const used = colorsByCount(pixels, width, startX, startY, cellWidth);
    // The colours in the order of their use; a slot that the cell does not need repeats a colour that it has.
    const slots = multicolor ? used.filter((color) => color !== backgroundColor) : used;
    while (slots.length < (multicolor ? 3 : 2)) slots.push(multicolor ? backgroundColor : slots[0]!);
    const colors = multicolor ? [backgroundColor, ...slots] : slots;
    screenRam[cell] = multicolor ? (colors[1]! << 4) | colors[2]! : (colors[1]! << 4) | colors[0]!;
    colorRam[cell] = multicolor ? colors[3]! : backgroundColor;
    recordClash(clashes, wanted, width, startX, startY, cellWidth, 8, multicolor ? 2 : 1, cell, colors);
    for (let row = 0; row < 8; row += 1) {
      let byte = 0;
      for (let col = 0; col < cellWidth; col += 1) {
        const code = colors.indexOf(pixels[(startY + row) * width + startX + col]!);
        byte = (byte << (8 / cellWidth)) | code;
      }
      bitmapData[cell * 8 + row] = byte;
    }
  }
  return {
    mode,
    sourceWidth: width,
    sourceHeight: 200,
    logicalWidth: width,
    logicalHeight: 200,
    displayWidth: 320,
    displayHeight: 200,
    backgroundColor,
    borderColor,
    bitmapData,
    screenRam,
    colorRam,
    clashes,
  };
}

/** The palette colour nearest to each pixel, which a picture without colour limits would show. */
function nearestColors(picture: TargetPicture, palette: readonly Rgb[]): Uint8Array {
  const flat = new Uint8Array(16 * 4);
  palette.forEach(([r, g, b], i) => flat.set([r, g, b, 255], i * 4));
  const colors = targetPicture(16, 1, flat, palette, [], 0).lab;
  return Uint8Array.from(picture.exact, (exact, p) => {
    if (exact >= 0) return exact;
    let best = 0;
    let least = Infinity;
    for (let c = 0; c < 16; c += 1) {
      const distance = (picture.lab[p * 3]! - colors[c * 3]!) ** 2 + (picture.lab[p * 3 + 1]! - colors[c * 3 + 1]!) ** 2
        + (picture.lab[p * 3 + 2]! - colors[c * 3 + 2]!) ** 2;
      if (distance < least) { least = distance; best = c; }
    }
    return best;
  });
}

function colorsByCount(pixels: Uint8Array, stride: number, startX: number, startY: number, width: number): number[] {
  const counts = new Uint32Array(16);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < width; x += 1) counts[pixels[(startY + y) * stride + startX + x]!] += 1;
  }
  return Array.from({ length: 16 }, (_, color) => color)
    .filter((color) => counts[color]! > 0)
    .sort((left, right) => counts[right]! - counts[left]! || left - right);
}

/** Adds a clash entry when the cell holds a colour outside `allowed`. x scale converts logical to display pixels. */
function recordClash(
  clashes: ClashEntry[],
  quantized: Uint8Array,
  stride: number,
  startX: number,
  startY: number,
  width: number,
  height: number,
  scaleX: number,
  index: number,
  allowed: readonly number[],
): void {
  const counts = new Uint32Array(16);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) counts[quantized[((startY + y) * stride) + startX + x] ?? 0] += 1;
  }
  const found = Array.from({ length: 16 }, (_, color) => color).filter((color) => counts[color] > 0)
    .sort((left, right) => counts[right] - counts[left] || left - right);
  const outside = found.filter((color) => !allowed.includes(color));
  if (outside.length === 0) return;
  clashes.push({
    x: startX * scaleX,
    y: startY,
    width: width * scaleX,
    height,
    index,
    colors: found,
    kept: found.filter((color) => allowed.includes(color)),
    replacedPixels: outside.reduce((sum, color) => sum + counts[color]!, 0),
  });
}

function nearestPaletteIndex(red: number, green: number, blue: number): number {
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < VIC_PALETTE.length; index += 1) {
    const [candidateRed, candidateGreen, candidateBlue] = VIC_PALETTE[index];
    const distance = squaredDistance(red, green, blue, candidateRed, candidateGreen, candidateBlue);
    if (distance < bestDistance) {
      bestIndex = index;
      bestDistance = distance;
    }
  }
  return bestIndex;
}

function squaredDistance(
  leftRed: number,
  leftGreen: number,
  leftBlue: number,
  rightRed: number,
  rightGreen: number,
  rightBlue: number,
): number {
  const red = leftRed - rightRed;
  const green = leftGreen - rightGreen;
  const blue = leftBlue - rightBlue;
  return (red * red) + (green * green) + (blue * blue);
}

function paletteColorToJimp(index: number): number {
  const [red, green, blue] = VIC_PALETTE[index] ?? VIC_PALETTE[0];
  // Multiply: `red << 24` is negative for red >= 0x80 and Jimp rejects negative colours.
  return (red * 0x1000000) + (green << 16) + (blue << 8) + 0xFF;
}

function normaliseColorIndex(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 15) {
    throw new Error(`VIC colour indices must be integers between 0 and 15 (received ${value})`);
  }
  return value;
}

function validateAddress(address: number, length: number, label: string): void {
  if (!Number.isInteger(address) || address < 0 || address > 0xFFFF) {
    throw new Error(`${label} must be an integer address within $0000-$FFFF`);
  }
  if (address + length - 1 > 0xFFFF) {
    throw new Error(`${label} range must fit within 64 KB address space`);
  }
}

function formatHex(value: number): string {
  return value.toString(16).toUpperCase().padStart(4, "0");
}

function rangesOverlap(leftStart: number, leftLength: number, rightStart: number, rightLength: number): boolean {
  const leftEnd = leftStart + leftLength - 1;
  const rightEnd = rightStart + rightLength - 1;
  return leftStart <= rightEnd && rightStart <= leftEnd;
}
