// Pure image comparison for compare_frames (roadmap T12): golden image against a frame, with an optional mask and
// a per-channel tolerance. No file or device access; callers decode the images.

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** Row-major RGBA, four bytes per pixel. */
  readonly data: Uint8Array;
}

export interface BoundingBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CompareResult {
  readonly pass: boolean;
  readonly width: number;
  readonly height: number;
  /** Pixels that were compared (image size minus masked pixels). */
  readonly comparedPixels: number;
  readonly maskedPixels: number;
  /** Compared pixels where at least one of R, G, B differs by more than the tolerance. */
  readonly changedPixels: number;
  /** Largest R, G or B difference over the compared pixels. */
  readonly maxDelta: number;
  /** Smallest rectangle that holds every changed pixel; absent when nothing changed. */
  readonly boundingBox?: BoundingBox;
}

export interface SizeMismatch {
  readonly pass: false;
  /** The frame differs in size from the golden image. */
  readonly sizeMismatch?: { readonly golden: [number, number]; readonly frame: [number, number] };
  /** The mask differs in size from the golden image. */
  readonly maskSizeMismatch?: { readonly golden: [number, number]; readonly mask: [number, number] };
}

/** True where a mask pixel excludes the position: opaque with a brightness of 128 or more (white). */
export function isMaskedPixel(mask: RgbaImage, index: number): boolean {
  const o = index * 4;
  if (mask.data[o + 3]! < 128) return false;
  return 0.299 * mask.data[o]! + 0.587 * mask.data[o + 1]! + 0.114 * mask.data[o + 2]! >= 128;
}

/**
 * Compares two images of equal size. A pixel is changed when its R, G or B differs by more than `tolerance`
 * (0 to 255, default 0); alpha is ignored. Masked pixels are neither compared nor counted as changed.
 * The result passes when no compared pixel changed. Images of different size, or a mask of different size, give a SizeMismatch.
 */
export function compareImages(golden: RgbaImage, frame: RgbaImage, options: { mask?: RgbaImage; tolerance?: number } = {}): CompareResult | SizeMismatch {
  const tolerance = options.tolerance ?? 0;
  if (golden.width !== frame.width || golden.height !== frame.height) {
    return { pass: false, sizeMismatch: { golden: [golden.width, golden.height], frame: [frame.width, frame.height] } };
  }
  const { mask } = options;
  if (mask && (mask.width !== golden.width || mask.height !== golden.height)) {
    return { pass: false, maskSizeMismatch: { golden: [golden.width, golden.height], mask: [mask.width, mask.height] } };
  }
  const { width, height } = golden;
  let masked = 0;
  let changed = 0;
  let maxDelta = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (mask && isMaskedPixel(mask, index)) {
        masked += 1;
        continue;
      }
      const o = index * 4;
      const delta = Math.max(
        Math.abs(golden.data[o]! - frame.data[o]!),
        Math.abs(golden.data[o + 1]! - frame.data[o + 1]!),
        Math.abs(golden.data[o + 2]! - frame.data[o + 2]!),
      );
      if (delta > maxDelta) maxDelta = delta;
      if (delta > tolerance) {
        changed += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    pass: changed === 0,
    width,
    height,
    comparedPixels: width * height - masked,
    maskedPixels: masked,
    changedPixels: changed,
    maxDelta,
    ...(changed > 0 ? { boundingBox: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } } : {}),
  };
}
