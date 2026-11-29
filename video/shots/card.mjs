// Shot `card` (SCRIPT.md, SPEC.md section 5.6): the Bridge Card is assembled and run through the server, the palette
// is derived from one stopped frame, and 900 frames are stepped.
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { assemblyToPrgDetailed } from "6502-toolkit/assembler";
import { CROP, memoryBytes } from "../lib/step.mjs";

const SOURCE = "video/productions/bridge_card/bridge_card.asm";
const FRAMES = 900;
const DISTINCT_FRAMES = 200;
/** The eight pixel lines of text row 18 in the cropped picture; the text window starts 35 lines below its top. */
const SCROLLER = { first: 35 + 18 * 8, lines: 8 };

/** A non-interlaced 8 bit PNG as { width, height, channels, data, palette? }. */
export function decodePng(png) {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  const idat = [];
  let header;
  let palette;
  for (let at = 8; at + 12 <= png.length; at += 12 + png.readUInt32BE(at)) {
    const type = png.toString("ascii", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
    if (type === "IHDR") header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colour: data[9], interlace: data[12] };
    else if (type === "PLTE") palette = Buffer.from(data);
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  const channels = { 2: 3, 3: 1, 6: 4 }[header?.colour];
  if (!channels || header.depth !== 8 || header.interlace !== 0) throw new Error(`unsupported PNG: ${JSON.stringify(header)}`);
  const { width, height } = header;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== height * (stride + 1)) throw new Error(`PNG holds ${raw.length} bytes, expected ${height * (stride + 1)}`);
  const data = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error(`unknown PNG filter ${filter}`);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? data[y * stride + x - channels] : 0;
      const up = y > 0 ? data[(y - 1) * stride + x] : 0;
      const corner = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
      let predicted = [0, left, up, (left + up) >> 1, 0][filter];
      if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      data[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predicted) & 0xff;
    }
  }
  return { width, height, channels, data, palette };
}

/** The 16 RGB triples that turn the palette indices of `indices` into the pixels of the PNG of the same frame. */
export function derivePalette(indices, image) {
  if (image.channels < 3 || indices.length !== image.width * image.height) throw new Error("the PNG and the raw frame differ in size or format");
  const palette = [];
  for (let i = 0; i < indices.length; i += 1) {
    const index = indices[i];
    if (index > 15) throw new Error(`pixel index ${index} is outside the 16 colours`);
    const rgb = [...image.data.subarray(i * image.channels, i * image.channels + 3)];
    palette[index] ??= rgb;
    if (rgb.some((value, c) => value !== palette[index][c])) throw new Error(`index ${index} has two colours: the two captures show different pictures`);
  }
  const mapped = Object.keys(palette).length;
  if (mapped !== 16) throw new Error(`only ${mapped} of 16 palette indices are mapped`);
  if (new Set(palette.map(String)).size !== 16) throw new Error("two palette indices have the same colour");
  return palette;
}

export default {
  name: "card",
  async run(shot) {
    const program = fs.readFileSync(path.join(shot.repoRoot, SOURCE), "utf8");
    const size = assemblyToPrgDetailed(program).prg.length;
    if (size >= 1024) throw new Error(`the Bridge Card assembles to ${size} bytes, not under 1 KiB`);
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });

    await shot.call(1, "c64_program", { op: "upload_run_asm", program, verify: false });
    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "MCP SERVER FOR VICE", timeoutMs: 10000 });
    const screen = await shot.call(2, "c64_memory", { op: "read_screen" });
    if (!screen.text.includes("MCP SERVER FOR VICE")) throw new Error(`the screen does not show MCP SERVER FOR VICE:\n${screen.text}`);
    const vector = memoryBytes(await shot.call(3, "c64_memory", { op: "read", address: "$0314", length: 2 }));
    const address = `$${vector.readUInt16LE(0).toString(16).toUpperCase().padStart(4, "0")}`;
    await shot.call(4, "c64_debug", { op: "create_checkpoint", address, label: "frame interrupt" });

    // Palette: the same stopped frame as a PNG and as palette indices.
    const stop = await shot.tool("c64_debug", { op: "wait_for_state", timeoutMs: 3000, pollMs: 10 });
    if (stop.data?.matched !== true) throw new Error(`the checkpoint at ${address} did not stop the CPU: ${stop.text}`);
    const rendered = await shot.call(5, "c64_graphics", { op: "capture_frame", count: 1, format: "png" });
    const image = rendered.result.content.find((entry) => entry.type === "image");
    if (!image) throw new Error("capture_frame returned no PNG image");
    const raw = (await shot.tool("c64_graphics", { op: "capture_frame", count: 1, includePixels: true })).data.frames[0];
    const palette = derivePalette(Buffer.from(raw.pixels.data, "base64"), decodePng(Buffer.from(image.data, "base64")));
    shot.writePalette(palette);

    shot.mark("card");
    await shot.step({ count: FRAMES });

    const rows = new Set();
    for (let frame = 0; frame < DISTINCT_FRAMES; frame += 1) {
      const picture = decodePng(fs.readFileSync(path.join(shot.shotDir, "frames", `${String(frame).padStart(6, "0")}.png`)));
      rows.add(picture.data.subarray(SCROLLER.first * CROP.width, (SCROLLER.first + SCROLLER.lines) * CROP.width).toString("base64"));
    }
    if (rows.size !== DISTINCT_FRAMES) throw new Error(`the scroller row takes only ${rows.size} different pictures in ${DISTINCT_FRAMES} frames`);
    if (shot.writer.count !== FRAMES) throw new Error(`${shot.writer.count} frames were captured instead of ${FRAMES}`);
  },
};
