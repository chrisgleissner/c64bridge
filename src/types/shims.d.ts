declare module "pitchfinder" { const x: any; export default x; }
declare module "meyda" { const x: any; export default x; }
declare module "naudiodon" { const x: any; export = x; }
declare module "omggif" {
  export class GifReader {
    constructor(buffer: Uint8Array);
    readonly width: number;
    readonly height: number;
    numFrames(): number;
    frameInfo(frame: number): { x: number; y: number; width: number; height: number; disposal: number };
    decodeAndBlitFrameRGBA(frame: number, pixels: Uint8Array): void;
  }
  export class GifWriter {
    constructor(buffer: Uint8Array, width: number, height: number, options?: { palette?: number[] | null; loop?: number | null; background?: number });
    addFrame(x: number, y: number, width: number, height: number, indexedPixels: Uint8Array | number[], options?: { palette?: number[] | null; delay?: number; disposal?: number; transparent?: number | null }): number;
    end(): number;
  }
}
