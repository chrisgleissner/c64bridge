// Output side of the converters: name validation, deterministic file writing inside the allowed host roots,
// assembler include text in the portable subset (labels, .byte, constants) and a deterministic PNG writer.
import fs from "node:fs";
import zlib from "node:zlib";
import { Buffer } from "node:buffer";
import { resolveHostChildPath, resolveHostPath } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { VIC_PALETTE } from "../vicBitmap.js";
import { TRANSPARENT, type IndexedImage } from "./model.js";

export interface OutputFile {
  /** File name without directory, for example "hero.bin". */
  readonly name: string;
  readonly data: Uint8Array | string;
}

export interface OutputOptions {
  /** Replace existing files. */
  readonly overwrite?: boolean;
  /** Host paths that the operation reads. They are never written, with or without `overwrite`. */
  readonly inputs?: readonly string[];
}

export interface WrittenFile {
  readonly path: string;
  readonly bytes: number;
}

/** Labels in the generated include start with this name, so it must be a valid label. */
export function validateAssetName(name: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name)) {
    throw new ToolValidationError("name must start with a letter and contain only letters, digits and underscores (at most 32 characters).", { path: "$.name" });
  }
  return name;
}

/** True when both paths name one file: the same resolved path, or another spelling on a file system that ignores case. */
function sameFile(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.toLowerCase() !== b.toLowerCase()) return false;
  const [first, second] = [a, b].map((file) => fs.statSync(file, { throwIfNoEntry: false }));
  return first !== undefined && second !== undefined && first.dev === second.dev && first.ino === second.ino;
}

/**
 * Resolves `outputDir` and the target paths against the allowed host roots and refuses existing targets unless
 * `overwrite` is true. A target that is an input file is always refused. Nothing is created. Long operations call it before they start, so that a refusal does not
 * come after minutes of work.
 */
export function checkOutputTargets(outputDir: string, names: readonly string[], options: OutputOptions = {}): { dir: string; targets: string[] } {
  const dir = resolveHostPath(outputDir, { purpose: "write" });
  const targets = names.map((name) => resolveHostChildPath(dir, name));
  const input = (options.inputs ?? []).map((file) => resolveHostPath(file, { purpose: "read" })).find((file) => targets.some((target) => sameFile(file, target)));
  if (input !== undefined) {
    throw new ToolValidationError(`The output would replace the input file ${input}. Choose another output name or directory.`, { path: "$.name", details: { input } });
  }
  if (!options.overwrite) {
    const existing = targets.filter((target) => fs.existsSync(target));
    if (existing.length > 0) {
      throw new ToolValidationError(`Output file(s) already exist: ${existing.join(", ")}. Pass overwrite: true to replace them.`, { path: "$.overwrite", details: { existing } });
    }
  }
  return { dir, targets };
}

/**
 * Writes the files into `outputDir` (created when missing). The same input always produces the same bytes.
 * An existing target is refused unless `overwrite` is true; every target is checked before any file is written,
 * and each file is written under a temporary name and renamed, so a failure leaves no partial set.
 */
export function writeOutputFiles(outputDir: string, files: readonly OutputFile[], options: OutputOptions = {}): WrittenFile[] {
  const { dir, targets } = checkOutputTargets(outputDir, files.map((file) => file.name), options);
  fs.mkdirSync(dir, { recursive: true });
  const temporary: string[] = [];
  try {
    files.forEach((file, index) => {
      const data = typeof file.data === "string" ? Buffer.from(file.data, "utf8") : file.data;
      const temp = `${targets[index]}.${process.pid}.tmp`;
      temporary.push(temp);
      fs.writeFileSync(temp, data, { flag: "wx" });
    });
    temporary.forEach((temp, index) => fs.renameSync(temp, targets[index]!));
  } catch (error) {
    for (const temp of temporary) fs.rmSync(temp, { force: true });
    throw error;
  }
  return files.map((file, index) => ({ path: targets[index]!, bytes: typeof file.data === "string" ? Buffer.byteLength(file.data) : file.data.length }));
}

export function hexByte(value: number): string {
  return `$${(value & 0xff).toString(16).padStart(2, "0")}`;
}

/** `.byte` lines of at most `perLine` values, each prefixed by `indent`. */
export function byteLines(bytes: ArrayLike<number>, perLine = 8, indent = "    "): string[] {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += perLine) {
    const chunk: string[] = [];
    for (let j = i; j < Math.min(i + perLine, bytes.length); j += 1) chunk.push(hexByte(bytes[j]!));
    lines.push(`${indent}.byte ${chunk.join(",")}`);
  }
  return lines;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Encodes an RGBA PNG. Fixed filter and compression settings make the output byte-identical for equal input. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** PNG of an indexed image; each pixel is enlarged to `scaleX` by `scaleY` and transparent pixels have alpha 0. */
export function indexedToPng(image: IndexedImage, scaleX = 1, scaleY = 1): Buffer {
  const width = image.width * scaleX;
  const height = image.height * scaleY;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = image.pixels[Math.floor(y / scaleY) * image.width + Math.floor(x / scaleX)]!;
      const offset = (y * width + x) * 4;
      if (color === TRANSPARENT) continue;
      const [r, g, b] = VIC_PALETTE[color]!;
      rgba[offset] = r;
      rgba[offset + 1] = g;
      rgba[offset + 2] = b;
      rgba[offset + 3] = 255;
    }
  }
  return encodePng(width, height, rgba);
}
