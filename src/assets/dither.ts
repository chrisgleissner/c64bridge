// Dithering for the VIC-II palette (roadmap T3, render_bitmap `dither`). The input is an RGBA canvas that is already
// at the logical resolution of the bitmap mode; the output is one palette index per pixel. Both methods are
// deterministic: they use no random numbers and a fixed scan order.
export type DitherMode = "none" | "ordered" | "diffusion";

type Palette = ReadonlyArray<readonly [number, number, number]>;

// 4 x 4 Bayer threshold matrix.
const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

/** Strength of the ordered pattern, in colour levels: thresholds span -ORDERED_SPREAD/2 .. +ORDERED_SPREAD/2. */
const ORDERED_SPREAD = 64;

function nearest(palette: Palette, r: number, g: number, b: number): number {
  let best = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < palette.length; index += 1) {
    const [pr, pg, pb] = palette[index]!;
    const distance = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

const clamp = (value: number): number => Math.max(0, Math.min(255, value));

/**
 * Maps every pixel to the nearest palette colour after applying `ordered` (Bayer threshold offset) or `diffusion`
 * (Floyd-Steinberg error diffusion, left to right, top to bottom). Pixels with alpha below 64 become `transparent`
 * and do not take part in error diffusion.
 */
export function quantizeDithered(
  width: number,
  height: number,
  data: Uint8Array,
  palette: Palette,
  mode: Exclude<DitherMode, "none">,
  transparent: number,
): Uint8Array {
  const out = new Uint8Array(width * height);
  // Working copy of the colour channels, so diffusion can carry fractional error.
  const work = new Float64Array(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    work[i * 3] = data[i * 4] ?? 0;
    work[i * 3 + 1] = data[i * 4 + 1] ?? 0;
    work[i * 3 + 2] = data[i * 4 + 2] ?? 0;
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if ((data[i * 4 + 3] ?? 0xff) < 64) {
        out[i] = transparent;
        continue;
      }
      // A pixel that is exactly a palette colour (for example aspect-ratio padding) is kept and spreads no error.
      const exact = palette.findIndex(([pr, pg, pb]) => pr === data[i * 4] && pg === data[i * 4 + 1] && pb === data[i * 4 + 2]);
      if (exact >= 0) {
        out[i] = exact;
        continue;
      }
      // Clamped to the colour range, so the error stays bounded in out-of-gamut regions.
      let r = clamp(work[i * 3]!);
      let g = clamp(work[i * 3 + 1]!);
      let b = clamp(work[i * 3 + 2]!);
      if (mode === "ordered") {
        const offset = ((BAYER4[y & 3]![x & 3]! + 0.5) / 16 - 0.5) * ORDERED_SPREAD;
        r += offset;
        g += offset;
        b += offset;
      }
      r = clamp(r);
      g = clamp(g);
      b = clamp(b);
      const index = nearest(palette, r, g, b);
      out[i] = index;
      if (mode === "diffusion") {
        const [pr, pg, pb] = palette[index]!;
        const error = [r - pr, g - pg, b - pb];
        const spread = (dx: number, dy: number, weight: number): void => {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= width || ny >= height) return;
          const target = (ny * width + nx) * 3;
          for (let c = 0; c < 3; c += 1) work[target + c]! += error[c]! * weight;
        };
        spread(1, 0, 7 / 16);
        spread(-1, 1, 3 / 16);
        spread(0, 1, 5 / 16);
        spread(1, 1, 1 / 16);
      }
    }
  }
  return out;
}
