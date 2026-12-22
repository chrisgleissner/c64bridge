/*
 * Whether VICE recognises a file as a disk image (diskimage/fsimage-probe.c of VICE 3.10). Autostart treats any other file
 * as a program: it makes a temporary disk for it and reports success.
 */
import { promises as fs } from "node:fs";
import path from "node:path";

const withErrorBytes = (sectors: number): number[] => [sectors * 256, sectors * 257];

const D64_SIZES = Array.from({ length: 8 }, (_, i) => withErrorBytes(683 + i * 17)).flat(); // 35 to 42 tracks
const D71_SIZES = withErrorBytes(1366);
/** 80 to 83 tracks. */
export const D81_SIZES: ReadonlySet<number> = new Set(Array.from({ length: 4 }, (_, i) => withErrorBytes((80 + i) * 40)).flat());

const SECTOR_IMAGE_SIZES = new Set([...D64_SIZES, 176_640 /* D67 */, ...D71_SIZES, ...D81_SIZES]);
const SIGNATURES = ["GCR-1541", "GCR-1571", "P64-1541", "\x43\x15\x41\x64"];
const CHECKED = /\.(d64|d71|d81|g64|g71)$/i;

/** Throws when a D64, D71, D81, G64 or G71 file is not a disk image. VICE goes by the content, so the extension may differ. */
export async function assertDiskImageFile(imagePath: string): Promise<void> {
  if (!CHECKED.test(imagePath)) return;
  const handle = await fs.open(imagePath, "r");
  try {
    const { size } = await handle.stat();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8), 0, 8, 0);
    const head = buffer.toString("latin1", 0, bytesRead);
    if (SECTOR_IMAGE_SIZES.has(size) || SIGNATURES.some((signature) => head.startsWith(signature))) return;
    const expected = /\.g/i.test(path.extname(imagePath))
      ? "it does not start with GCR-1541 or GCR-1571"
      : `a D64 has ${D64_SIZES[0]} bytes, a D71 ${D71_SIZES[0]} and a D81 819200, or one of the known sizes with more tracks or error bytes`;
    throw new Error(`Not a disk image, so nothing was mounted: ${imagePath} has ${size} bytes; ${expected}. A build that stopped early leaves such a file`);
  } finally {
    await handle.close();
  }
}
