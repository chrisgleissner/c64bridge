// A tile sheet of an image generator as a picture that convertTiles stores exactly: every tile is scaled to the tile
// size, and paper, the two shared colours and one colour per character are chosen over all tiles together.
import { ToolValidationError } from "../tools/errors.js";
import { PALETTE_LAB, groupColors, lab, loadTiles, readPictures, type Lab, type RgbaImage } from "./generatedImage.js";
import { type IndexedImage } from "./model.js";

export interface TileSheetOptions {
  /** Tiles expected. */
  readonly frames?: number;
  readonly tileWidth?: number;
  readonly tileHeight?: number;
  readonly mode?: "hires" | "multicolor";
  readonly colorMode?: "char" | "tile";
  readonly background?: number;
  readonly sharedColors?: readonly [number, number];
}

export interface TileSheet {
  /** The tiles as they stand in the sheet, without gaps, in colours that the characters can hold. */
  readonly image: IndexedImage;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly mode: "hires" | "multicolor";
  readonly background: number;
  readonly sharedColors?: readonly [number, number];
  readonly report: Record<string, unknown>;
}

/** Lightness carries the texture of a tile, hue tells grass from water; grey stone must not turn into a colour. */
const distance = (a: Lab, b: Lab): number => {
  const from = Math.hypot(a[1], a[2]);
  const to = Math.hypot(b[1], b[2]);
  const saturation = (from - to) ** 2;
  const hue = Math.max(0, (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 - saturation);
  return (a[0] - b[0]) ** 2 + 2 * saturation + 5 * hue + (Math.abs(from - to) > 0.06 && (from < 0.035 || (to < 0.035 && a[0] > 0.4)) ? 0.08 : 0);
};

/** A colour cell: its main colours (or see-through) and how many of its pixels show each. */
type Cell = ReadonlyArray<readonly [number, number]>;

/** How much it costs that two shades of a cell become one colour, against showing a colour wrongly. */
const MERGED = 2;
/** Lightness differences (squared) below this are one shade. */
const SAME_SHADE = 0.012;

export function tileSheet(source: RgbaImage, options: TileSheetOptions = {}): TileSheet {
  const tileWidth = options.tileWidth ?? 16;
  const tileHeight = options.tileHeight ?? 16;
  for (const [key, value] of [["tileWidth", tileWidth], ["tileHeight", tileHeight]] as const) {
    if (value < 8 || value > 64 || value % 8 !== 0) throw new ToolValidationError(`${key} must be a multiple of 8 from 8 to 64.`, { path: `$.${key}` });
  }
  const mode = options.mode ?? "multicolor";
  const multicolor = mode === "multicolor";
  if (options.sharedColors && !multicolor) throw new ToolValidationError("sharedColors ($D022 and $D023) needs mode multicolor.", { path: "$.sharedColors" });
  const { solid, boxes, columns, rows, pixelSize, warnings } = loadTiles(source, options.frames);
  const { width, height, data } = source;
  const colorAt = (p: number): Lab => lab(data[p * 4]!, data[p * 4 + 1]!, data[p * 4 + 2]!);

  // The main colours of each tile on its own: the shades of its texture would be lost among those of all tiles.
  // They are taken from the middle of the target pixels only, because mixed edge colours would take their places.
  const across = multicolor ? tileWidth / 2 : tileWidth;
  const points = [0.35, 0.5, 0.65];
  const colors: Lab[] = [];
  const found = boxes.map((box) => {
    const stepX = (box.x1 - box.x0) / across;
    const stepY = (box.y1 - box.y0) / tileHeight;
    const sample: Lab[] = [];
    for (let at = 0; at < across * tileHeight; at += 1) {
      for (const dy of points) {
        for (const dx of points) {
          const x = Math.floor(box.x0 + ((at % across) + dx) * stepX);
          const y = Math.floor(box.y0 + (Math.floor(at / across) + dy) * stepY);
          if (x >= 0 && y >= 0 && x < width && y < height && solid[y * width + x]) sample.push(colorAt(y * width + x));
        }
      }
    }
    const offset = colors.length;
    if (!sample.length) return { offset, closest: undefined };
    const { centres, closest } = groupColors(sample);
    // The palette is coarse, so light and dark are pulled apart: mortar, shadows and edges stay darker than the surface.
    colors.push(...centres.map(([l, a, b]): Lab => [Math.max(0, Math.min(1, 0.52 + (l - 0.52) * 1.4)), a, b]));
    return { offset, closest };
  });
  if (!colors.length) throw new ToolValidationError("The tiles are empty: the whole picture is background.", { path: "$.inputPath" });
  const clear = colors.length;
  // See-through pixels show the paper; black behind a ladder or a fence reads best.
  colors.push(PALETTE_LAB[0]!);

  // Every tile at its size, one main colour (or see-through) per pixel; a multicolor pixel is two wide.
  const tiles = boxes.map((box, t) => Int16Array.from({ length: across * tileHeight }, (_, at) => {
    const { offset, closest } = found[t]!;
    const stepX = (box.x1 - box.x0) / across;
    const stepY = (box.y1 - box.y0) / tileHeight;
    const left = box.x0 + (at % across) * stepX;
    const top = box.y0 + Math.floor(at / across) * stepY;
    const votes = new Map<number, number>();
    const vote = (index: number, weight: number): void => { votes.set(index, (votes.get(index) ?? 0) + weight); };
    // The middle of the area: soft edges between drawn pixels and towards the gaps stay out.
    const stride = Math.max(1, Math.floor(stepY / 8));
    for (let y = Math.floor(top + stepY * 0.15); y < top + stepY * 0.85; y += stride) {
      for (let x = Math.floor(left + stepX * 0.15); x < left + stepX * 0.85; x += stride) {
        const p = y * width + x;
        if (!closest || x < 0 || y < 0 || x >= width || y >= height || !solid[p]) { vote(clear, 1); continue; }
        const index = offset + closest(colorAt(p));
        // Thin dark lines (mortar, plank edges) would lose against the surface around them.
        vote(index, colors[index]![0] < 0.4 ? 1.5 : 1);
      }
    }
    return [...votes].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [clear, 0])[0];
  }));

  const cols = tileWidth / 8;
  const perTile = cols * (tileHeight / 8);
  const cellWidth = across / cols;
  const cellOf = (at: number): number => Math.floor(at / across / 8) * cols + Math.floor((at % across) / cellWidth);
  // The colour RAM value belongs to a character, or to a whole tile with colorMode "tile".
  const groups = options.colorMode === "tile" ? 1 : perTile;
  const cells: Cell[] = tiles.flatMap((tile) => {
    const out = Array.from({ length: groups }, () => new Map<number, number>());
    tile.forEach((index, at) => { const cell = out[groups === 1 ? 0 : cellOf(at)]!; cell.set(index, (cell.get(index) ?? 0) + 1); });
    return out.map((cell) => [...cell]);
  });
  const costs = colors.map((color) => PALETTE_LAB.map((entry) => distance(color, entry)));
  // Behind a ladder any dark paper does: it costs nothing there and is then free for mortar and shadows.
  costs[clear] = costs[clear]!.map((value, color) => (PALETTE_LAB[color]![0] < 0.4 ? 0 : value));

  /** Error of a cell shown with these colours: wrong colours, and shades that become one and flatten the texture. */
  const cost = (cell: Cell, allowed: readonly number[], paper: number): number => {
    let sum = 0;
    const shown: number[] = [];
    for (let i = 0; i < cell.length; i += 1) {
      const [index, count] = cell[i]!;
      let best = index === clear ? paper : allowed[0]!;
      if (index !== clear) for (const color of allowed) if (costs[index]![color]! < costs[index]![best]!) best = color;
      sum += count * costs[index]![best]!;
      for (let j = 0; j < i; j += 1) {
        const other = cell[j]!;
        if (shown[j] !== best || index === clear || other[0] === clear) continue;
        const merged = colors[index]![0] - colors[other[0]]![0];
        sum += (MERGED * count * other[1] * Math.max(0, merged * merged - SAME_SHADE)) / (count + other[1]);
      }
      shown.push(best);
    }
    return sum;
  };

  const all = Array.from({ length: 16 }, (_, color) => color);
  // In multicolor text a character has its own colour 0 to 7.
  const owns = multicolor ? all.slice(0, 8) : all;
  const papers = options.background !== undefined ? [options.background] : all;
  let best = { total: Infinity, paper: 0, shared: undefined as [number, number] | undefined, own: [] as number[] };
  for (const paper of papers) {
    const pairs: Array<[number, number] | undefined> = !multicolor ? [undefined]
      : options.sharedColors ? [[options.sharedColors[0], options.sharedColors[1]]]
        : all.flatMap((a) => all.filter((b) => b > a && a !== paper && b !== paper).map((b): [number, number] => [a, b]));
    for (const shared of pairs) {
      const common = [paper, ...(shared ?? [])];
      let total = 0;
      const own: number[] = [];
      for (const cell of cells) {
        let least = Infinity;
        let chosen = 0;
        for (const color of owns) {
          const value = cost(cell, [...common, color], paper);
          if (value < least) { least = value; chosen = color; }
        }
        total += least;
        own.push(chosen);
        if (total >= best.total) break;
      }
      if (total < best.total) best = { total, paper, shared, own };
    }
  }

  const { paper, shared, own } = best;
  const image = new Int8Array(columns * tileWidth * rows * tileHeight).fill(paper);
  tiles.forEach((tile, t) => {
    tile.forEach((index, at) => {
      const allowed = [paper, ...(shared ?? []), own[t * groups + (groups === 1 ? 0 : cellOf(at))]!];
      const color = index === clear ? paper : allowed.reduce((a, b) => (costs[index]![b]! < costs[index]![a]! ? b : a));
      const x = (t % columns) * tileWidth + (at % across) * (multicolor ? 2 : 1);
      const y = (Math.floor(t / columns) * tileHeight + Math.floor(at / across)) * columns * tileWidth;
      image[y + x] = color;
      if (multicolor) image[y + x + 1] = color;
    });
  });
  const drawn = pixelSize ? Math.round((boxes[0]!.x1 - boxes[0]!.x0) / pixelSize) : undefined;
  const notes = [...warnings];
  if (drawn && drawn > tileWidth * 1.25) notes.push(`A tile is drawn ${drawn} pixels wide and was reduced to ${tileWidth}; ask for ${tileWidth} x ${tileHeight} drawn pixels for sharper tiles.`);
  return {
    image: { width: columns * tileWidth, height: rows * tileHeight, pixels: image },
    tileWidth, tileHeight, mode, background: paper, ...(shared ? { sharedColors: shared } : {}),
    report: { layout: `${boxes.length} tiles, ${columns} x ${rows}, ${tileWidth} x ${tileHeight} each`, ...(pixelSize ? { pixelSize } : {}), ...(notes.length ? { notes } : {}) },
  };
}


export interface TileArgs extends TileSheetOptions {
  readonly inputPath?: string;
  readonly fit?: string;
  readonly anim?: string;
  readonly svg?: string;
  readonly pixels?: string;
}

/** The sheet of the file that convert_tiles names, for the calls with frames or fit; `file` must not be overwritten. */
export async function loadTileSheet(args: TileArgs): Promise<TileSheet & { readonly file: string }> {
  if (args.inputPath === undefined || args.svg !== undefined || args.pixels !== undefined) {
    throw new ToolValidationError("fit and frames are for a picture from an image generator: give it as inputPath.", { path: "$.inputPath" });
  }
  if (args.anim !== undefined) throw new ToolValidationError("anim belongs to pixel text; a picture from an image generator gives still tiles.", { path: "$.anim" });
  const { images, files } = await readPictures([args.inputPath]);
  if (images.length !== 1) throw new ToolValidationError("A tile sheet is one picture.", { path: "$.inputPath" });
  return { ...tileSheet(images[0]!, args), file: files[0]! };
}
