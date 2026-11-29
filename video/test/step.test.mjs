import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { writeWav } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { FPS } from "../../examples/sidwave-showcase/lib/vice.mjs";
import { CROP, FRAME, alignSound, joystickCommands, memoryBytes, soundStart, visiblePixels } from "../lib/step.mjs";

/** Mono samples with a tone in each [from, to) range of seconds. */
function recording(seconds, tones, rate = 44100) {
  const samples = new Int16Array(Math.round(seconds * rate));
  for (const [from, to] of tones) {
    for (let i = Math.round(from * rate); i < Math.min(samples.length, Math.round(to * rate)); i += 1) samples[i] = i % 40 < 20 ? 8000 : -8000;
  }
  return { rate, channels: 1, samples };
}

test("the sound starts at the first sustained sound, not at a click", () => {
  assert.ok(Math.abs(soundStart(recording(3, [[0, 0.015], [0.5, 0.52], [1.2, 3]])) - 1.2) < 0.006);
  assert.equal(soundStart(recording(1, [[0, 0.015]])), undefined);
});

test("alignment fails when sound and frames do not last equally long", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-step-"));
  const wavFile = path.join(directory, "sound.wav");
  writeWav(wavFile, recording(1 + 100 / FPS, [[1, 4]]));
  assert.ok(Math.abs(alignSound({ wavFile, frames: 100 }).offset - 1) < 0.006);
  assert.throws(() => alignSound({ wavFile, frames: 110 }), /differ by -0\.19/);
  fs.rmSync(directory, { recursive: true });
});

test("frames are cropped to the visible picture and checked", () => {
  const pixels = Buffer.alloc(FRAME.width * FRAME.height);
  pixels[CROP.y * FRAME.width + CROP.x] = 6;
  const frame = { width: FRAME.width, height: FRAME.height, complete: true, pixels: { encoding: "base64", data: pixels.toString("base64") } };
  const visible = visiblePixels(frame);
  assert.equal(visible.length, CROP.width * CROP.height);
  assert.equal(visible[0], 6);
  assert.throws(() => visiblePixels({ ...frame, complete: false }), /incomplete/);
  assert.throws(() => visiblePixels({ ...frame, width: 384 }), /504 x 312/);
});

test("memory bytes come from a batch result or from the text of a direct call", () => {
  assert.deepEqual([...memoryBytes({ hexData: "$EA31" })], [0xea, 0x31]);
  assert.deepEqual([...memoryBytes({ text: "Read 2 bytes starting at $0314.\n$31EA" })], [0x31, 0xea]);
  assert.throws(() => memoryBytes({ text: "Read failed." }), /no bytes/);
});

test("the joystick is only touched when the held controls change", () => {
  assert.deepEqual(joystickCommands(["fire", "up"], ["up", "fire"]), []);
  assert.deepEqual(joystickCommands([], ["left"])[0].args, { op: "joystick", port: 2, controls: ["left"], action: "press" });
  assert.deepEqual(joystickCommands(["left"], [])[0].args, { op: "joystick", port: 2, controls: ["left"], action: "release" });
});
