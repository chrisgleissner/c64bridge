// Raw GCR tracks and G64 images from the bytes of a 35-track D64.

export const SECTORS = (track) => (track < 18 ? 21 : track < 25 ? 19 : track < 31 ? 18 : 17);
const GCR = [0x0a, 0x0b, 0x12, 0x13, 0x0e, 0x0f, 0x16, 0x17, 0x09, 0x19, 0x1a, 0x1b, 0x0d, 0x1d, 0x1e, 0x15];
export const START = Array.from({ length: 36 }, (_, i) => Array.from({ length: Math.max(0, i - 1) }, (_, t) => SECTORS(t + 1)).reduce((a, b) => a + b, 0) * 256);

/** GCR of a D64 track as a 1541 writes it: sync, header, gap, sync, data block, gap; `shift` rotates it by that many bits. */
export function encodeTrack(image, track, shift = 0) {
  let bits = "";
  const put = (bytes) => { for (const b of bytes) bits += GCR[b >> 4].toString(2).padStart(5, "0") + GCR[b & 15].toString(2).padStart(5, "0"); };
  for (let sector = 0; sector < SECTORS(track); sector += 1) {
    const data = image.subarray(START[track] + sector * 256, START[track] + sector * 256 + 256);
    bits += "1".repeat(40);
    put([8, sector ^ track ^ 0x30 ^ 0x31, sector, track, 0x31, 0x30, 15, 15]);
    bits += "01010101".repeat(9) + "1".repeat(40);
    put([7, ...data, data.reduce((a, b) => a ^ b, 0), 0, 0]);
    bits += "01010101".repeat(8);
  }
  bits = bits.slice(shift) + bits.slice(0, shift);
  return Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
}

/** A G64 whose tracks are the raw bytes that the snapshot of `image` holds. */
export function g64Of(disk) {
  const header = Buffer.alloc(12 + 84 * 8);
  header.write("GCR-1541", "latin1");
  header[9] = 84;
  const tracks = [];
  let offset = header.length;
  for (let track = 1; track <= 35; track += 1) {
    const raw = encodeTrack(disk, track, 2 * track - 2);
    const size = Buffer.alloc(2);
    size.writeUInt16LE(raw.length);
    header.writeUInt32LE(offset, 12 + (2 * track - 2) * 4);
    tracks.push(size, raw);
    offset += 2 + raw.length;
  }
  return Buffer.concat([header, ...tracks]);
}
