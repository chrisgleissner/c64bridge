import { bmName } from "./bm-names.mjs";

const REQUEST_HEADER_LENGTH = 11;
const RESPONSE_HEADER_LENGTH = 12;

/** Parse complete VICE binary-monitor frames, retaining a trailing partial frame. */
export function parseBm(buffer, dir) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError("buffer must be a Buffer");
  if (dir !== "c2s" && dir !== "s2c") throw new Error('dir must be "c2s" or "s2c"');

  const frames = [];
  const headerLength = dir === "c2s" ? REQUEST_HEADER_LENGTH : RESPONSE_HEADER_LENGTH;
  let offset = 0;

  while (offset < buffer.length) {
    const remaining = buffer.length - offset;
    if (buffer[offset] !== 0x02 || (remaining >= 2 && buffer[offset + 1] !== 0x02)) {
      throw new Error(`invalid binary-monitor frame at offset ${offset}: expected 02 02`);
    }
    if (remaining < 2 || remaining < headerLength) break;

    const bodyLength = buffer.readUInt32LE(offset + 2);
    const frameLength = headerLength + bodyLength;
    if (remaining < frameLength) break;

    if (dir === "c2s") {
      const reqId = buffer.readUInt32LE(offset + 6);
      const cmd = buffer[offset + 10];
      frames.push({
        cmd,
        name: bmName(cmd),
        reqId,
        len: bodyLength,
        body: buffer.subarray(offset + headerLength, offset + frameLength),
      });
    } else {
      const type = buffer[offset + 6];
      const error = buffer[offset + 7];
      const reqId = buffer.readUInt32LE(offset + 8);
      frames.push({
        type,
        error,
        reqId,
        len: bodyLength,
        body: buffer.subarray(offset + headerLength, offset + frameLength),
      });
    }
    offset += frameLength;
  }

  return { frames, rest: buffer.subarray(offset) };
}
