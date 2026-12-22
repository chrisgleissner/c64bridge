// Editor format import (roadmap T16): detects the format of an editor file and reads it into the T3 data model.
import path from "node:path";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { ToolValidationError } from "../tools/errors.js";
import { MAX_ASSET_FILE_BYTES, type IndexedImage, type SpriteSet, type TileSet } from "./model.js";
import { ARTSTUDIO_LOAD_ADDRESS, KOALA_LOAD_ADDRESS, bitmapToIndexed, decodeBitmapFile, type BitmapFileFormat } from "./bitmapFiles.js";
import { readSpd, readSpm } from "./spriteFormats.js";
import { readCtm } from "./charPad.js";
import { readPetmate, readTmx } from "./mapFormats.js";

export const IMPORT_FORMATS = ["spd", "spm", "ctm", "tmx", "petmate", "koala", "artstudio"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export type ImportedAsset =
  | { readonly kind: "sprites"; readonly format: ImportFormat; readonly set: SpriteSet; readonly warnings: string[] }
  | { readonly kind: "tiles"; readonly format: ImportFormat; readonly set: TileSet; readonly warnings: string[] }
  | { readonly kind: "image"; readonly format: ImportFormat; readonly image: IndexedImage; readonly warnings: string[]; /** Further files that were read. */ readonly files?: string[] };

const BY_EXTENSION: Record<string, ImportFormat> = {
  ".spd": "spd", ".spm": "spm", ".ctm": "ctm", ".tmx": "tmx", ".petmate": "petmate",
  ".koa": "koala", ".kla": "koala", ".art": "artstudio", ".aas": "artstudio",
};

export function detectFormat(inputPath: string, data: Uint8Array): ImportFormat {
  const byName = BY_EXTENSION[path.extname(inputPath).toLowerCase()];
  if (byName) return byName;
  const head = String.fromCharCode(...data.subarray(0, 3));
  if (head === "SPD") return "spd";
  if (head === "CTM") return "ctm";
  const loadAddress = (data[0] ?? 0) | ((data[1] ?? 0) << 8);
  if (data.length === 10003 && loadAddress === KOALA_LOAD_ADDRESS) return "koala";
  if ((data.length === 9009 || data.length === 9002) && loadAddress === ARTSTUDIO_LOAD_ADDRESS) return "artstudio";
  const text = Buffer.from(data.subarray(0, 512)).toString("utf8").trimStart();
  if (text.startsWith("<")) return "tmx";
  if (text.startsWith("{") && text.includes("framebufs")) return "petmate";
  if (text.startsWith("{")) return "spm";
  throw new ToolValidationError(`The format of ${path.basename(inputPath)} is not recognised; Supported: ${IMPORT_FORMATS.join(", ")}.`, { path: "$.inputPath" });
}

export async function importEditorFile(inputPath: string, format?: ImportFormat): Promise<ImportedAsset> {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(inputPath)) {
    throw new ToolValidationError("inputPath must be a local file path; URLs are not fetched.", { path: "$.inputPath" });
  }
  // Resolved once, because a map names its tileset files relative to its own directory ("~" is expanded here).
  const file = resolveHostPath(inputPath, { purpose: "read" });
  const data = await readHostFile(file, { maxBytes: MAX_ASSET_FILE_BYTES });
  const chosen = format ?? detectFormat(inputPath, data);
  const text = (): string => Buffer.from(data).toString("utf8");
  switch (chosen) {
    case "spd": return { kind: "sprites", format: chosen, ...readSpd(data) };
    case "spm": return { kind: "sprites", format: chosen, ...readSpm(text()) };
    case "ctm": return { kind: "tiles", format: chosen, ...readCtm(data) };
    case "tmx": return { kind: "image", format: chosen, ...(await readTmx(text(), file)) };
    case "petmate": return { kind: "image", format: chosen, ...readPetmate(text()) };
    case "koala":
    case "artstudio": {
      const bitmapFormat: BitmapFileFormat = chosen;
      return { kind: "image", format: chosen, image: bitmapToIndexed(decodeBitmapFile(data, bitmapFormat)), warnings: [] };
    }
  }
}
