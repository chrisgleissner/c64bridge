// Frame stepping through the server (SPEC.md section 5.1): one c64_batch per emulated frame, with a checkpoint stopping the
// CPU once per frame. Every captured frame is cropped to the visible PAL picture and written as an indexed PNG.
import fs from "node:fs";
import path from "node:path";
import { readWav, rmsDb } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { FPS } from "../../examples/sidwave-showcase/lib/vice.mjs";
import { cropPixels, encodeIndexedPng } from "./png.mjs";

/** A VICE frame as capture_frame returns it, and the visible PAL picture in it. */
export const FRAME = Object.freeze({ width: 504, height: 312 });
export const CROP = Object.freeze({ x: 104, y: 16, width: 384, height: 272 });

/** The palette indices of the visible picture of one frame of a capture_frame result. */
export function visiblePixels(frame) {
  if (frame?.width !== FRAME.width || frame.height !== FRAME.height) throw new Error(`expected a ${FRAME.width} x ${FRAME.height} frame, got ${frame?.width} x ${frame?.height}`);
  if (frame.complete === false) throw new Error("capture_frame returned an incomplete frame");
  if (frame.pixels?.encoding !== "base64") throw new Error("capture_frame returned no base64 pixels");
  const pixels = Buffer.from(frame.pixels.data, "base64");
  if (pixels.length !== FRAME.width * FRAME.height) throw new Error(`expected ${FRAME.width * FRAME.height} pixel bytes, got ${pixels.length}`);
  return cropPixels(pixels, FRAME.width, CROP.x, CROP.y, CROP.width, CROP.height);
}

export function writeFramePng(file, frame, palette) {
  fs.writeFileSync(file, encodeIndexedPng(CROP.width, CROP.height, visiblePixels(frame), palette));
}

/** Numbers the frames of a shot: `<directory>/000000.png`, ... */
export class FrameWriter {
  constructor(directory, palette) {
    this.directory = directory;
    this.palette = palette;
    this.count = 0;
    fs.mkdirSync(directory, { recursive: true });
  }

  add(frame) {
    writeFramePng(path.join(this.directory, `${String(this.count).padStart(6, "0")}.png`), frame, this.palette);
    return this.count++;
  }
}

/** The bytes in a c64_memory read result (`hexData` of a batch result, or the text of a direct call). */
export function memoryBytes(output) {
  const hex = output?.hexData ?? /\$((?:[0-9A-Fa-f]{2})+)\s*$/.exec(output?.text ?? "")?.[1];
  if (typeof hex !== "string") throw new Error("the memory read returned no bytes");
  return Buffer.from(hex.replace(/^\$/, ""), "hex");
}

async function tool(client, name, args) {
  const output = await client.callTool(name, args);
  if (output.isError) throw new Error(`${name} ${args.op ?? ""} failed: ${output.text.slice(0, 600)}`);
  return output;
}

/** The joystick calls that change the held controls. On VICE a press replaces all lines of the port. */
export function joystickCommands(held, wanted, port = 2) {
  const key = (controls) => [...controls].sort().join(",");
  if (key(held) === key(wanted)) return [];
  const release = wanted.length === 0;
  return [{ tool: "c64_input", args: { op: "joystick", port, controls: [...(release ? held : wanted)], action: release ? "release" : "press" } }];
}

/**
 * Steps `count` frames. A checkpoint that stops the CPU once per frame must exist.
 *
 * read          { address, length }: memory read in the stopped frame, before the capture
 * pilot         (bytes, frame) => controls to hold from the next frame on; may be asynchronous
 * onFrame       called with { frame, bytes } after each frame has been written
 * leaveStopped  omit the last continue_execution, so that the sound recording ends with the last frame
 */
export async function stepFrames({ client, writer, count, read, pilot, port = 2, onFrame, leaveStopped = false }) {
  let held = [];
  let wanted = [];
  for (let step = 0; step < count; step += 1) {
    const commands = [{ tool: "c64_debug", args: { op: "wait_for_state", timeoutMs: 3000, pollMs: 10 } }];
    const readAt = read ? commands.push({ tool: "c64_memory", args: { op: "read", address: read.address, length: read.length } }) - 1 : -1;
    const captureAt = commands.push({ tool: "c64_graphics", args: { op: "capture_frame", count: 1, includePixels: true } }) - 1;
    commands.push(...joystickCommands(held, wanted, port));
    held = wanted;
    if (!(leaveStopped && step === count - 1)) commands.push({ tool: "c64_debug", args: { op: "continue_execution" } });

    const output = await client.callTool("c64_batch", { commands, stopOnError: true });
    const results = output.data?.results;
    if (output.isError || !results || results.length !== commands.length) {
      const failed = results?.find((r) => !r.success);
      throw new Error(`frame step ${step} failed: ${failed ? `${failed.tool}: ${failed.error}` : output.text.slice(0, 600)}`);
    }
    const payload = (index) => (typeof results[index].result === "string" && results[index].result.startsWith("{") ? JSON.parse(results[index].result) : results[index].result);
    if (payload(0)?.matched !== true) throw new Error(`frame step ${step}: no checkpoint stopped the CPU within 3000 ms`);
    const bytes = readAt >= 0 ? memoryBytes(payload(readAt)) : undefined;
    const frame = writer.add(payload(captureAt).frames[0]);
    if (pilot) wanted = await pilot(bytes, frame);
    if (onFrame) await onFrame({ frame, bytes });
  }
  return { held };
}

/**
 * The text step of SCRIPT.md: stops `count` times at the interrupt handler in $0314 (about 60 times a second on PAL),
 * then removes the checkpoint and lets the machine run. Only for use between calls.
 */
export async function textStep({ client, writer, count }) {
  const vector = memoryBytes(await tool(client, "c64_memory", { op: "read", address: "$0314", length: 2 }));
  const address = `$${vector.readUInt16LE(0).toString(16).toUpperCase().padStart(4, "0")}`;
  const created = await tool(client, "c64_debug", { op: "create_checkpoint", address, label: "text step" });
  const id = created.data?.checkpoint?.id;
  if (id === undefined) throw new Error(`create_checkpoint returned no id: ${created.text.slice(0, 300)}`);
  await stepFrames({ client, writer, count });
  await tool(client, "c64_debug", { op: "delete_checkpoint", id });
  await tool(client, "c64_debug", { op: "continue_execution" });
}

const BLOCK = 0.005;
const SUSTAIN_BLOCKS = 50;

/**
 * The time of the first sustained sound: a 5 ms block above the threshold of `onset` in lib/audio.mjs, with at least
 * 80 % of the following 0.25 s above it too. VICE records clicks while the Open ROMs boot, long before the first
 * note, so the first loud block alone is not the start of the music.
 */
export function soundStart(wav, threshold = -45) {
  const blocks = Math.floor(wav.samples.length / wav.channels / wav.rate / BLOCK);
  const loud = Array.from({ length: blocks }, (_, i) => rmsDb(wav, i * BLOCK, (i + 1) * BLOCK) > threshold);
  const index = loud.findIndex((value, i) => value && loud.slice(i, i + SUSTAIN_BLOCKS).filter(Boolean).length >= 0.8 * SUSTAIN_BLOCKS);
  return index < 0 ? undefined : index * BLOCK;
}

/**
 * Where the first of `frames` stepped frames starts in the sound recording, when the first note starts with it.
 * Fails when the recording after that point does not last as long as the frames, within `tolerance` seconds.
 */
export function alignSound({ wavFile, frames, tolerance = 0.1 }) {
  const wav = readWav(wavFile);
  const offset = soundStart(wav);
  if (offset === undefined) throw new Error(`${wavFile} holds no sustained sound`);
  const seconds = wav.samples.length / wav.rate / wav.channels;
  const difference = seconds - offset - frames / FPS;
  if (!(Math.abs(difference) < tolerance)) {
    throw new Error(`sound and frames differ by ${difference.toFixed(3)} s (recorded ${seconds.toFixed(3)} s, offset ${offset.toFixed(3)} s, ${frames} frames)`);
  }
  return { offset: Math.round(offset * 1000) / 1000, seconds, difference };
}
