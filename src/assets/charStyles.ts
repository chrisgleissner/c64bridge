// The character ROM (upper case and graphics) as a base for a charset of one's own: a style for all of it, and single
// glyphs drawn by the caller.
import { findGlyphByBasicChar, getChargenGlyphs } from "../chargen.js";
import { ToolValidationError } from "../tools/errors.js";
import type { Block } from "./drawing.js";
import { TRANSPARENT, type Charset } from "./model.js";

type Glyph = Uint8Array;
const row = (glyph: Glyph, y: number): number => glyph[y] ?? 0;

export const CHAR_STYLES: Readonly<Record<string, (glyph: Glyph) => Glyph>> = {
  bold: (glyph) => glyph.map((bits) => bits | (bits >> 1)),
  italic: (glyph) => glyph.map((bits, y) => (y < 3 ? bits >> 1 : y < 6 ? bits : bits << 1)),
  shadow: (glyph) => glyph.map((bits, y) => bits | (row(glyph, y - 1) >> 1)),
  outline: (glyph) => glyph.map((bits, y) => ((bits << 1) | (bits >> 1) | row(glyph, y - 1) | row(glyph, y + 1)) & ~bits),
  double: (glyph) => glyph.map((bits) => bits | (bits >> 2)),
};

/** The screen code that a heading names: one character of the C64 set, or a number from 00 to 255. */
function screenCode(name: string): number {
  if (/^\d{2,3}$/.test(name) && Number(name) <= 255) return Number(name);
  const code = [...name].length === 1 ? findGlyphByBasicChar(name)?.screenCode : undefined;
  if (code === undefined) throw new ToolValidationError(`pixels heading "${name}:" names no character: write one character of the C64 set, or a screen code such as 64.`, { path: "$.pixels" });
  return code;
}

const glyphBytes = (block: Block, paper: number | undefined): Glyph => Uint8Array.from({ length: 8 }, (_, y) => {
  let byte = 0;
  for (let x = 0; x < 8; x += 1) {
    const color = block.data[y * 8 + x]!;
    if (color !== TRANSPARENT && color !== paper) byte |= 0x80 >> x;
  }
  return byte;
});

/**
 * Glyphs in the order of the drawing, from screen code 0; or, when they are headed or there is none, the 256 glyphs of
 * the character ROM in `style` with the headed ones replaced, and their reversed forms 128 codes on.
 */
export function buildCharset(blocks: readonly Block[], style: string | undefined, paper: number | undefined): Charset & { readonly changed: readonly number[] } {
  const named = blocks.filter((block) => block.name !== undefined).length;
  if (named > 0 && named < blocks.length) throw new ToolValidationError("Head every glyph of pixels with its character, or none.", { path: "$.pixels" });
  if (style !== undefined && !CHAR_STYLES[style]) throw new ToolValidationError(`style is ${Object.keys(CHAR_STYLES).join(", ")}.`, { path: "$.style" });
  if (blocks.length > 0 && named === 0) {
    if (style !== undefined) throw new ToolValidationError("style changes the C64 font: head each glyph of pixels with the character that it replaces.", { path: "$.style" });
    const bytes = new Uint8Array(blocks.length * 8);
    blocks.forEach((block, i) => bytes.set(glyphBytes(block, paper), i * 8));
    return { glyphs: blocks.length, bytes, changed: blocks.map((_, i) => i) };
  }
  const bytes = new Uint8Array(256 * 8);
  for (const glyph of getChargenGlyphs()) {
    if (glyph.screenCode >= 128) continue;
    const drawn = style ? CHAR_STYLES[style]!(glyph.bitmap) : glyph.bitmap;
    bytes.set(drawn, glyph.screenCode * 8);
    bytes.set(drawn.map((bits) => ~bits), (glyph.screenCode + 128) * 8);
  }
  const changed = blocks.map((block) => screenCode(block.name!));
  blocks.forEach((block, i) => {
    const drawn = glyphBytes(block, paper);
    bytes.set(drawn, changed[i]! * 8);
    if (changed[i]! < 128) bytes.set(drawn.map((bits) => ~bits), (changed[i]! + 128) * 8);
  });
  return { glyphs: 256, bytes, changed };
}
