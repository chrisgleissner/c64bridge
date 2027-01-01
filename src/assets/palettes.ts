// Palettes in which C64 pictures are commonly drawn. The converters expect the colours of VIC_PALETTE; a picture drawn
// in another known palette is translated by colour index, because the nearest colour of VIC_PALETTE is often another one.
import { VICE_DEFAULT_PALETTE, type Rgb } from "../vicConvert.js";


const hexPalette = (values: string): readonly Rgb[] => values.split(" ").map((value) => {
  const rgb = parseInt(value, 16);
  return [rgb >> 16, (rgb >> 8) & 0xff, rgb & 0xff] as const;
});

/**
 * Colour index 0 to 15 of each palette. Values: the .vpl files of the same name in VICE 3.10; `ultimate64` is
 * default_colors in software/u64/u64_config.cc of the 1541ultimate firmware; `vice-default` is what x64sc 3.10
 * shows without a palette file.
 */
export const KNOWN_PALETTES: Readonly<Record<string, readonly Rgb[]>> = {
  "vice-default": VICE_DEFAULT_PALETTE,
  "pepto-pal": hexPalette("000000 ffffff 68372b 70a4b2 6f3d86 588d43 352879 b8c76f 6f4f25 433900 9a6759 444444 6c6c6c 9ad284 6c5eb5 959595"),
  colodore: hexPalette("000000 ffffff 96282e 5bd6ce 9f2dad 41b936 2724c4 eff347 9f4815 5e3500 da5f66 474747 787878 91ff84 6864ff aeaeae"),
  godot: hexPalette("000000 ffffff 880000 aaffee cc44cc 00cc55 0000aa eeee77 dd8855 664400 fe7777 333333 777777 aaff66 0088ff bbbbbb"),
  vice: hexPalette("000000 fdfefc be1a24 30e6c6 b41ae2 1fd21e 211bae dff60a b84104 6a3304 fe4a57 424540 70746f 59fe59 5f53fe a4a7a2"),
  pixcen: hexPalette("000000 ffffff 894036 7abfc7 8a46ae 68a941 3e31a2 d0dc71 905f25 5c4700 bb776d 555555 808080 acea88 7c70da ababab"),
  ptoing: hexPalette("000000 ffffff 8c3e34 7abfc7 8d47b3 68a941 3e31a2 d0dc71 905f25 574200 bb776d 545454 808080 acea88 7c70da ababab"),
  "community-colors": hexPalette("000000 ffffff af2a29 62d8cc b03fb6 4ac64a 3739c4 e4ed4e b6591c 683808 ea746c 4d4d4d 848484 a6fa9e 707ce6 b6b6b5"),
  lemon64: hexPalette("000000 ffffff 8b3e42 7cd3cd 9746a0 5cb254 3c39a9 e3e76e 945731 593c07 cd777c 505050 838383 aff8a6 7f7df4 bababa"),
  ultimate64: hexPalette("000000 f7f7f7 8d2f34 6ad4cd 9835a4 4cb442 2c29b1 efef5d 984e20 5b3800 d1676d 4a4a4a 7b7b7b 9fef93 6d6aef b2b2b2"),
  rgb: hexPalette("000000 ffffff ff0000 00ffff ff00ff 00ff00 0000ff ffff00 ff8000 804000 ff8080 404040 808080 80ff80 8080ff c0c0c0"),
};

/** Palettes are compared with this tolerance per channel, because tools round some values differently. */
const CHANNEL_TOLERANCE = 1;
const OPAQUE_ALPHA = 128;
/** A picture with more distinct colours than this is not drawn in a palette; its colours are not listed one by one. */
const MAX_LISTED_SOURCE_COLORS = 64;
const MAX_LISTED_CHANGES = 8;

export interface SourceColors {
  /** Name of the palette the picture was translated from, when it is not `target` itself. */
  readonly sourcePalette?: string;
  readonly warnings: readonly string[];
}

const indexIn = (palette: readonly Rgb[], [r, g, b]: Rgb, tolerance: number): number => palette.findIndex((entry) =>
  Math.abs(entry[0] - r) <= tolerance && Math.abs(entry[1] - g) <= tolerance && Math.abs(entry[2] - b) <= tolerance);

function nearestIndex(palette: readonly Rgb[], [r, g, b]: Rgb): number {
  const distances = palette.map((entry) => (entry[0] - r) ** 2 + (entry[1] - g) ** 2 + (entry[2] - b) ** 2);
  return distances.indexOf(Math.min(...distances));
}

/**
 * Looks at the opaque colours of an RGBA picture before it is reduced to `target`. When all of them belong to one known
 * palette, the pixels are changed in place to the colours of `target` with the same index. Otherwise the warning names
 * the colours that are not in `target` and the nearest colour each one becomes. Palettes that fit but disagree about
 * the index of a colour are not used.
 */
export function translateSourceColors(rgba: Uint8Array, target: readonly Rgb[]): SourceColors {
  const counts = new Map<number, number>();
  let opaque = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! < OPAQUE_ALPHA) continue;
    opaque += 1;
    const key = (rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rgbOf = (key: number): Rgb => [key >> 16, (key >> 8) & 0xff, key & 0xff];
  const foreign = [...counts.keys()].filter((key) => indexIn(target, rgbOf(key), 0) < 0);
  if (foreign.length === 0) return { warnings: [] };
  const foreignPixels = foreign.reduce((sum, key) => sum + counts.get(key)!, 0);
  if (counts.size > MAX_LISTED_SOURCE_COLORS) {
    return { warnings: [`The picture has ${counts.size} colours; ${foreignPixels} of its ${opaque} opaque pixels are not exact colours of the palette in c64://graphics/vic/spec and were reduced to it.`] };
  }

  const keys = [...counts.keys()];
  const fits = Object.entries(KNOWN_PALETTES)
    .map(([name, palette]) => ({ name, indexes: keys.map((key) => indexIn(palette, rgbOf(key), CHANNEL_TOLERANCE)) }))
    .filter((fit) => !fit.indexes.includes(-1));
  if (fits.length > 0 && fits.every((fit) => fit.indexes.every((index, i) => index === fits[0]!.indexes[i]))) {
    const translated = new Map(keys.map((key, i) => [key, target[fits[0]!.indexes[i]!]!]));
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3]! < OPAQUE_ALPHA) continue;
      rgba.set(translated.get((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!)!, i);
    }
    return { sourcePalette: fits[0]!.name, warnings: [] };
  }

  foreign.sort((a, b) => counts.get(b)! - counts.get(a)! || a - b);
  const listed = foreign.slice(0, MAX_LISTED_CHANGES)
    .map((key) => `#${key.toString(16).toUpperCase().padStart(6, "0")} -> ${nearestIndex(target, rgbOf(key))} (${counts.get(key)} pixels)`);
  const more = foreign.length > MAX_LISTED_CHANGES ? ` and ${foreign.length - MAX_LISTED_CHANGES} more` : "";
  return {
    warnings: [`${foreignPixels} of ${opaque} opaque pixels are not exact colours of the palette in c64://graphics/vic/spec and became the nearest colour index: ${listed.join(", ")}${more}. Draw with the exact RGB values to choose the index.`],
  };
}
