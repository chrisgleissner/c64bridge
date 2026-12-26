// Pure helpers of capture_sequence (roadmap T12): palette conversion, contact sheet layout and frame-number loss
// accounting. analyze_motion (B8) reads the manifest written here.
import { Buffer } from "node:buffer";
import { VIC_PALETTE } from "../vicBitmap.js";
import type { RgbaImage } from "./frameCompare.js";

export const SEQUENCE_MANIFEST = "sequence.json";
export const SEQUENCE_MAX_FRAMES = 2000;

export function frameFileName(index: number): string {
  return `frame_${String(index).padStart(4, "0")}.png`;
}

export interface SequenceManifest {
  readonly version: 1;
  readonly backend: "c64u" | "vice";
  readonly source?: string;
  /** Interface that carried the stream (c64u only) and what was sent. */
  readonly interface?: "ethernet" | "wifi";
  readonly streamFormat?: string;
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  readonly files: readonly string[];
  /** Video stream frame number per captured frame; null on VICE, which has none. */
  readonly frameNumbers: ReadonlyArray<number | null>;
  /** Frame numbers skipped between consecutive captured frames (c64u only), see `streamGaps`. */
  readonly framesMissingInStream: number | null;
  readonly streamGaps: ReadonlyArray<{ readonly afterIndex: number; readonly missing: number }>;
  readonly incompleteFrames: readonly number[];
  readonly contactSheet?: string;
  readonly gif?: string;
}

/** One palette index per byte (0..15) to RGBA. Indexes above 15 use their low four bits, as capture_frame PNGs do. */
export function indexedToRgba(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const [r, g, b] = VIC_PALETTE[(pixels[i] ?? 0) & 0x0f]!;
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 0xff;
  }
  return rgba;
}

/**
 * Frame numbers are 16-bit and wrap. A step of more than one between consecutive captured frames means that many
 * frames did not reach the capture (lost in the stream, or in the gap between two capture batches).
 * A step of zero or a backwards step is not counted. VICE frames have no number (null): no accounting is possible.
 */
export function streamGaps(frameNumbers: ReadonlyArray<number | null>): { missing: number | null; gaps: Array<{ afterIndex: number; missing: number }> } {
  if (frameNumbers.some((n) => n === null)) return { missing: null, gaps: [] };
  const gaps: Array<{ afterIndex: number; missing: number }> = [];
  let missing = 0;
  for (let i = 1; i < frameNumbers.length; i += 1) {
    const step = (frameNumbers[i]! - frameNumbers[i - 1]! + 0x10000) & 0xffff;
    // A step above 0x8000 is a repeat or a reorder, not a long gap.
    if (step > 1 && step < 0x8000) {
      gaps.push({ afterIndex: i - 1, missing: step - 1 });
      missing += step - 1;
    }
  }
  return { missing, gaps };
}

/** Thumbnail of a frame of palette indexes by nearest-neighbour sampling; the result is `thumbWidth` by `thumbHeight`. */
export function thumbnail(frame: { readonly width: number; readonly height: number; readonly pixels: Uint8Array }, thumbWidth: number, thumbHeight: number): RgbaImage {
  const sampled = new Uint8Array(thumbWidth * thumbHeight);
  for (let y = 0; y < thumbHeight; y += 1) {
    const sy = Math.min(frame.height - 1, Math.floor((y * frame.height) / thumbHeight));
    for (let x = 0; x < thumbWidth; x += 1) {
      const sx = Math.min(frame.width - 1, Math.floor((x * frame.width) / thumbWidth));
      sampled[y * thumbWidth + x] = frame.pixels[sy * frame.width + sx]!;
    }
  }
  return { width: thumbWidth, height: thumbHeight, data: indexedToRgba(sampled, thumbWidth, thumbHeight) };
}

/** Grid size for `count` thumbnails: at most 10 columns, wide sheets preferred. */
export function contactSheetLayout(count: number): { columns: number; rows: number } {
  const columns = Math.max(1, Math.min(10, count));
  return { columns, rows: Math.ceil(count / columns) };
}

/** Thumbnail width used for a contact sheet: 96 pixels, 48 when the sheet would have more than 100 frames. */
export function contactSheetThumbWidth(count: number): number {
  return count > 100 ? 48 : 96;
}

/** Places thumbnails (all the same size) left to right, top to bottom on a black sheet with a 2 pixel gap. */
export function composeContactSheet(thumbs: readonly RgbaImage[]): RgbaImage {
  if (thumbs.length === 0) throw new Error("A contact sheet needs at least one frame.");
  const { columns, rows } = contactSheetLayout(thumbs.length);
  const gap = 2;
  const tw = thumbs[0]!.width;
  const th = thumbs[0]!.height;
  const width = columns * (tw + gap) + gap;
  const height = rows * (th + gap) + gap;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data[i * 4 + 3] = 0xff;
  thumbs.forEach((thumb, index) => {
    const ox = gap + (index % columns) * (tw + gap);
    const oy = gap + Math.floor(index / columns) * (th + gap);
    for (let y = 0; y < th; y += 1) {
      data.set(Buffer.from(thumb.data.buffer, thumb.data.byteOffset + y * tw * 4, tw * 4), ((oy + y) * width + ox) * 4);
    }
  });
  return { width, height, data };
}

/** Duration of a PAL frame in GIF delay units (hundredths of a second). */
export const GIF_FRAME_DELAY = 2;

/**
 * GIF delay per frame from stream frame numbers: the delay of frame i covers the step to frame i+1, so frames lost in
 * the stream keep their real time. Without numbers, or for a repeat or reorder, one frame period is used.
 */
export function gifDelays(frameNumbers: ReadonlyArray<number | null>): number[] {
  return frameNumbers.map((current, i) => {
    const next = frameNumbers[i + 1];
    if (current === null || next === null || next === undefined) return GIF_FRAME_DELAY;
    const step = (next - current + 0x10000) & 0xffff;
    return step >= 1 && step < 0x8000 ? Math.min(step * GIF_FRAME_DELAY, 0xffff) : GIF_FRAME_DELAY;
  });
}
