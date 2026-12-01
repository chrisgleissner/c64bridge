// Sprite editor files (roadmap T16): SpritePad .spd and Spritemate .spm to and from the shared SpriteSet model.
// Layouts follow the published descriptions of the formats; details were cross-checked against the open source
// Spritemate project (clean-room: no code copied).
import { Buffer } from "node:buffer";
import { ToolValidationError } from "../tools/errors.js";
import type { SpriteData, SpriteSet } from "./model.js";
import { SPRITE_BYTES, SPRITE_STRIDE } from "./sprites.js";

export const SPD_VERSION = 1;
/** Multicolor colour pairs, as stored by the editors: pen 1 is the sprite colour, 2 is $D025, 3 is $D026. */
const BITS_TO_PEN = [0, 2, 1, 3] as const;
const PEN_TO_BITS = [0, 2, 1, 3] as const;
/** Background colour shown by the editors; the sprite data does not use it. */
export const EDITOR_BACKGROUND = 11;
export const SPM_VERSION = "26.07.29";

export interface ImportedSprites {
  readonly set: SpriteSet;
  readonly warnings: string[];
}

/** SpritePad .spd, version 1: "SPD", version, sprites-1, animations-1, 3 colours, 64 bytes per sprite, 4 byte animation trailer. */
export function writeSpd(set: SpriteSet): Uint8Array {
  if (set.sprites.length < 1 || set.sprites.length > 256) {
    throw new ToolValidationError(`A .spd file holds 1 to 256 sprites; this set has ${set.sprites.length}.`, { path: "$.editor" });
  }
  const out = Buffer.alloc(9 + set.sprites.length * SPRITE_STRIDE + 4);
  out.write("SPD", 0, "latin1");
  out[3] = SPD_VERSION;
  out[4] = set.sprites.length - 1;
  out[5] = 0;
  out[6] = EDITOR_BACKGROUND;
  out[7] = set.shared[0];
  out[8] = set.shared[1];
  set.sprites.forEach((sprite, index) => {
    const base = 9 + index * SPRITE_STRIDE;
    out.set(sprite.bytes, base);
    // Byte 64: bit 7 multicolor, bit 4 overlay (set on the outline sprite of an overlay pair), bits 0-3 colour.
    out[base + SPRITE_BYTES] = (sprite.multicolor ? 0x80 : 0) | (sprite.layer === "outline" ? 0x10 : 0) | (sprite.color & 0x0f);
  });
  out.set([0, 0, 1, 0], 9 + set.sprites.length * SPRITE_STRIDE);
  return out;
}

export function readSpd(data: Uint8Array): ImportedSprites {
  if (data.length < 9 || String.fromCharCode(data[0]!, data[1]!, data[2]!) !== "SPD") {
    throw new ToolValidationError("inputPath is not a SpritePad .spd file: the SPD header is missing.", { path: "$.inputPath" });
  }
  if (data[3] !== SPD_VERSION) {
    throw new ToolValidationError(`Unsupported SpritePad .spd version ${data[3]}; this server reads version ${SPD_VERSION}.`, { path: "$.inputPath", details: { version: data[3] } });
  }
  const count = data[4]! + 1;
  if (data.length < 9 + count * SPRITE_STRIDE) {
    throw new ToolValidationError(`The .spd header announces ${count} sprite(s) (${9 + count * SPRITE_STRIDE} bytes) but the file has ${data.length} bytes.`, { path: "$.inputPath" });
  }
  const shared: readonly [number, number] = [data[7]! & 0x0f, data[8]! & 0x0f];
  const warnings: string[] = [];
  const attrs = Array.from({ length: count }, (_, i) => data[9 + i * SPRITE_STRIDE + SPRITE_BYTES]!);
  const overlayBits = attrs.map((a) => (a & 0x10) !== 0);
  const paired = overlayPairs(overlayBits, attrs.map((a) => (a & 0x80) !== 0), warnings);
  const sprites: SpriteData[] = attrs.map((attr, index) => ({
    bytes: Uint8Array.from(data.subarray(9 + index * SPRITE_STRIDE, 9 + index * SPRITE_STRIDE + SPRITE_BYTES)),
    color: attr & 0x0f,
    multicolor: (attr & 0x80) !== 0,
    frame: paired ? index >> 1 : index,
    layer: paired ? (index % 2 === 0 ? "outline" : "fill") : "single",
    sourceX: 0,
    sourceY: 0,
  }));
  return { set: { sprites, shared }, warnings };
}

/**
 * True when the overlay flags mark every even sprite (hires outline) as the overlay of the odd sprite after it
 * (multicolor fill), the pair layout convert_sprites writes. Other flag patterns are ignored with a warning.
 */
function overlayPairs(overlay: readonly boolean[], multicolor: readonly boolean[], warnings: string[]): boolean {
  if (!overlay.some(Boolean)) return false;
  const paired = overlay.length % 2 === 0 && overlay.every((bit, i) => bit === (i % 2 === 0)) && multicolor.every((mc, i) => mc === (i % 2 === 1));
  if (!paired) warnings.push("Overlay flags are not an outline (hires) plus fill (multicolor) pair for every sprite; they are ignored.");
  return paired;
}

export function writeSpm(set: SpriteSet): string {
  const sprites = set.sprites.map((sprite, index) => {
    const pixels: number[][] = [];
    for (let y = 0; y < 21; y += 1) {
      const row: number[] = [];
      for (let b = 0; b < 3; b += 1) {
        const byte = sprite.bytes[y * 3 + b]!;
        if (sprite.multicolor) {
          for (let p = 0; p < 4; p += 1) {
            const pen = BITS_TO_PEN[(byte >> (6 - 2 * p)) & 3]!;
            row.push(pen, pen);
          }
        } else {
          for (let bit = 7; bit >= 0; bit -= 1) row.push((byte >> bit) & 1);
        }
      }
      pixels.push(row);
    }
    return {
      name: `sprite${index + 1}`, color: sprite.color, multicolor: sprite.multicolor,
      double_x: false, double_y: false, overlay: sprite.layer === "outline", pixels,
    };
  });
  return JSON.stringify({
    colors: { 0: EDITOR_BACKGROUND, 2: set.shared[0], 3: set.shared[1] },
    sprites, current_sprite: 0, pen: 1, version: SPM_VERSION,
  });
}

const LEGACY_PEN: Record<string, number> = { t: 0, i: 1, m1: 2, m2: 3 };

export function readSpm(text: string): ImportedSprites {
  let doc: any;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    throw new ToolValidationError(`inputPath is not a Spritemate .spm file: ${error instanceof Error ? error.message : String(error)}`, { path: "$.inputPath" });
  }
  if (doc === null || typeof doc !== "object" || !Array.isArray(doc.sprites) || typeof doc.colors !== "object" || doc.colors === null) {
    throw new ToolValidationError("inputPath is not a Spritemate .spm file: it has no colors and sprites.", { path: "$.inputPath" });
  }
  if (doc.version !== undefined && !(typeof doc.version === "string" && /^\d{2}\.\d{2}\.\d{2}$/.test(doc.version))) {
    throw new ToolValidationError(`Unsupported Spritemate .spm version ${JSON.stringify(doc.version)}; this server reads files without a version and versions in the form yy.mm.dd (written: ${SPM_VERSION}).`, { path: "$.inputPath", details: { version: doc.version } });
  }
  const color = (value: unknown, key: string): number => {
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 15) {
      throw new ToolValidationError(`Spritemate colour ${key} must be a colour index 0 to 15.`, { path: "$.inputPath" });
    }
    return value as number;
  };
  const colors = doc.colors as Record<string, unknown>;
  const shared: readonly [number, number] = [color(colors["2"] ?? colors.m1, "multicolor 1"), color(colors["3"] ?? colors.m2, "multicolor 2")];
  if (doc.sprites.length < 1 || doc.sprites.length > 256) {
    throw new ToolValidationError(`A .spm file must hold 1 to 256 sprites for import; this one has ${doc.sprites.length}.`, { path: "$.inputPath" });
  }
  const warnings: string[] = [];
  const paired = overlayPairs(doc.sprites.map((e: any) => e?.overlay === true), doc.sprites.map((e: any) => e?.multicolor === true), warnings);
  const sprites: SpriteData[] = doc.sprites.map((entry: any, index: number): SpriteData => {
    const rows = entry?.pixels;
    if (!Array.isArray(rows) || rows.length !== 21 || rows.some((r: unknown) => !Array.isArray(r) || r.length !== 24)) {
      throw new ToolValidationError(`Sprite ${index + 1} does not have 21 rows of 24 pixels.`, { path: "$.inputPath" });
    }
    const multicolor = entry.multicolor === true;
    const bytes = new Uint8Array(SPRITE_BYTES);
    rows.forEach((row: unknown[], y: number) => {
      for (let x = 0; x < 24; x += 1) {
        const raw = row[x];
        const pen = typeof raw === "string" ? LEGACY_PEN[raw] : raw;
        if (pen === undefined || !Number.isInteger(pen) || (pen as number) < 0 || (pen as number) > 3) {
          throw new ToolValidationError(`Sprite ${index + 1} has the pixel value ${JSON.stringify(raw)}; expected 0 to 3.`, { path: "$.inputPath" });
        }
        if (multicolor) {
          if (x % 2 === 0) bytes[y * 3 + (x >> 3)]! |= PEN_TO_BITS[pen as number]! << (6 - (x & 7));
        } else if (pen !== 0) {
          bytes[y * 3 + (x >> 3)]! |= 0x80 >> (x & 7);
        }
      }
    });
    if (entry.double_x === true || entry.double_y === true) warnings.push(`Sprite ${index + 1} is expanded in the editor; the expansion is a runtime register and is not imported.`);
    return { bytes, color: color(entry.color, `of sprite ${index + 1}`), multicolor, frame: paired ? index >> 1 : index, layer: paired ? (index % 2 === 0 ? "outline" : "fill") : "single", sourceX: 0, sourceY: 0 };
  });
  return { set: { sprites, shared }, warnings };
}
