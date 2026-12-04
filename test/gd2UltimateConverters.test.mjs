import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Jimp } from "jimp";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { graphicsModuleGroup } from "../src/tools/registry/graphics.js";
import { soundModuleGroup } from "../src/tools/registry/sound.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ctx = { client: undefined, logger: { debug() {}, info() {}, warn() {}, error() {} }, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform: () => ({ id: "c64u" }) };
const call = async (group, tool, args) => {
  const result = await group.invoke(tool, args, ctx);
  return { result, data: result.isError ? undefined : JSON.parse(result.content[0].text) };
};
const sound = (args) => call(soundModuleGroup, "c64_sound", args);
const graphics = (args) => call(graphicsModuleGroup, "c64_graphics", args);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-ultimate-"));
const rgba = (index) => (((VIC_PALETTE[index][0] << 24) | (VIC_PALETTE[index][1] << 16) | (VIC_PALETTE[index][2] << 8) | 0xff) >>> 0);

/** A RIFF/WAVE file with a PCM or float format chunk. `frames` is an array of arrays (one value per channel). */
function wav({ rate, bits, channels, frames, format = 1, extensible = false }) {
  const bytes = bits / 8;
  const data = Buffer.alloc(frames.length * channels * bytes);
  let offset = 0;
  for (const frame of frames) {
    for (const value of frame) {
      if (format === 3) data.writeFloatLE(value, offset);
      else if (bits === 8) data[offset] = value;
      else if (bits === 16) data.writeInt16LE(value, offset);
      else data.writeIntLE(value, offset, 3);
      offset += bytes;
    }
  }
  const fmt = Buffer.alloc(extensible ? 40 : 16);
  fmt.writeUInt16LE(extensible ? 0xfffe : format, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * bytes, 8);
  fmt.writeUInt16LE(channels * bytes, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extensible) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(bits, 18);
    fmt.writeUInt16LE(format, 24);
  }
  const chunk = (id, body) => Buffer.concat([Buffer.from(id, "latin1"), (() => { const b = Buffer.alloc(4); b.writeUInt32LE(body.length); return b; })(), body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  const body = Buffer.concat([Buffer.from("WAVE", "latin1"), chunk("LIST", Buffer.from("junk!")), chunk("fmt ", fmt), chunk("data", data)]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from("RIFF", "latin1"), size, body]);
}

const text = (file) => fs.readFileSync(file, "utf8");
const base = (name) => (file) => path.join(name, file);

// convert_sample ---------------------------------------------------------------------------------

test("convert_sample 16-bit mono at the sampler rate: 8-bit signed PCM, golden bytes and register values", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "in.wav"), wav({ rate: 22026, bits: 16, channels: 1, frames: [0, 16384, 32767, -32768, -16384, 1, -1, 256].map((v) => [v]) }));
  const { data } = await sound({ op: "convert_sample", inputPath: path.join(dir, "in.wav"), outputDir: path.join(dir, "out"), name: "beep" });
  assert.equal(data.divider, 282, "U64 compensation: 8-bit period is divider + 1.75 ticks");
  assert.equal(data.rate, 22026);
  assert.equal(data.expectedRate, 22026.4);
  assert.equal(data.platform, "u64");
  assert.equal(data.verifiedOnHardware, false);
  assert.equal(data.bits, 8);
  assert.equal(data.channels, 1);
  assert.equal(data.length, 8);
  assert.equal(data.control, 0x01);
  assert.equal(data.startAddress, 0x1000000);
  assert.deepEqual(data.files.map((f) => path.basename(f.path)), ["beep.pcm", "beep.inc"]);
  assert.deepEqual([...fs.readFileSync(path.join(dir, "out", "beep.pcm"))], [0, 64, 127, 128, 192, 0, 0, 1]);
  const inc = text(path.join(dir, "out", "beep.inc"));
  assert.match(inc, /beep_divider_hi = \$01\nbeep_divider_lo = \$1a\n/);
  assert.match(inc, /beep_length_hi = \$00\nbeep_length_mid = \$00\nbeep_length_lo = \$08\n/);
  assert.match(inc, /beep_start_top = \$01\nbeep_start_hi = \$00\nbeep_start_mid = \$00\nbeep_start_lo = \$00\n/);
  assert.match(inc, /beep_control = \$01\n/);
});

test("convert_sample 16-bit stereo: little-endian interleaved PCM, control byte with 16-bit and interleave bits", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "in.wav"), wav({ rate: 22046, bits: 16, channels: 2, frames: [[1000, -1000], [-2, 3]] }));
  const { data } = await sound({ op: "convert_sample", inputPath: path.join(dir, "in.wav"), outputDir: path.join(dir, "out"), name: "st", bits: 16, channels: "stereo", reuOffset: 0x100, sampleRate: 22045 });
  assert.equal(data.control, 0x01 | 0x10 | 0x40);
  assert.equal(data.length, 8);
  assert.equal(data.divider, 281, "16-bit fetch takes two unprescaled ticks: period divider + 2.5");
  assert.equal(data.startAddress, 0x1000100);
  assert.equal(data.startAddressB, 0x1000102, "voice B starts one 16-bit sample later");
  assert.deepEqual([...fs.readFileSync(path.join(dir, "out", "st.pcm"))], [0xe8, 0x03, 0x18, 0xfc, 0xfe, 0xff, 0x03, 0x00]);
  const inc = text(path.join(dir, "out", "st.inc"));
  assert.match(inc, /st_a_start_top = \$01\nst_a_start_hi = \$00\nst_a_start_mid = \$01\nst_a_start_lo = \$00\n/);
  assert.match(inc, /st_b_start_top = \$01\nst_b_start_hi = \$00\nst_b_start_mid = \$01\nst_b_start_lo = \$02\n/);
  assert.match(inc, /st_pan_l = \$00\nst_pan_r = \$0f\n/);
  assert.match(inc, /st_length_lo = \$08\n/, "both voices play the whole interleaved buffer");
  assert.equal(/st_start_/.test(inc), false);
});

test("convert_sample resamples linearly to the divider rate and mixes stereo to mono", async () => {
  const dir = tmp();
  // 44053 Hz source, about 22026 Hz target (divider 282 on the U64): every second frame survives; a ramp stays a ramp.
  const frames = Array.from({ length: 9 }, (_, i) => [i * 3600, i * 3600]);
  fs.writeFileSync(path.join(dir, "in.wav"), wav({ rate: 44053, bits: 16, channels: 2, frames }));
  const { data } = await sound({ op: "convert_sample", inputPath: path.join(dir, "in.wav"), outputDir: path.join(dir, "out"), name: "ramp" });
  assert.equal(data.sourceRate, 44053);
  assert.equal(data.length, 4);
  assert.deepEqual([...fs.readFileSync(path.join(dir, "out", "ramp.pcm"))], [0, 28, 56, 84]);
});

test("convert_sample accepts 8-bit unsigned, 24-bit, float and WAVE_FORMAT_EXTENSIBLE input", async () => {
  const dir = tmp();
  const cases = [
    ["u8", wav({ rate: 22026, bits: 8, channels: 1, frames: [[128], [255], [0], [192]] }), [0, 127, 128, 64]],
    ["pcm24", wav({ rate: 22026, bits: 24, channels: 1, frames: [[0], [4194304], [-8388608]] }), [0, 64, 128]],
    ["f32", wav({ rate: 22026, bits: 32, channels: 1, format: 3, frames: [[0], [0.5], [-1], [2]] }), [0, 64, 128, 127]],
    ["ext", wav({ rate: 22026, bits: 16, channels: 1, extensible: true, frames: [[16384], [-16384]] }), [64, 192]],
  ];
  for (const [name, bytes, expected] of cases) {
    fs.writeFileSync(path.join(dir, `${name}.wav`), bytes);
    await sound({ op: "convert_sample", inputPath: path.join(dir, `${name}.wav`), outputDir: path.join(dir, "out"), name });
    assert.deepEqual([...fs.readFileSync(path.join(dir, "out", `${name}.pcm`))], expected, name);
  }
});

test("convert_sample output is deterministic and existing files are refused without overwrite", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "in.wav"), wav({ rate: 11025, bits: 16, channels: 1, frames: Array.from({ length: 64 }, (_, i) => [Math.round(Math.sin(i / 5) * 20000)]) }));
  const args = { op: "convert_sample", inputPath: path.join(dir, "in.wav"), outputDir: path.join(dir, "out"), name: "sine", sampleRate: 10909 };
  const first = await sound(args);
  assert.equal(first.data.divider, 571, "round(6250000 / 10909 - 1.75)");
  const before = fs.readFileSync(path.join(dir, "out", "sine.pcm"));
  const again = await sound(args);
  assert.equal(again.result.isError, true);
  assert.match(again.result.content[0].text, /overwrite/);
  await sound({ ...args, overwrite: true });
  assert.deepEqual(fs.readFileSync(path.join(dir, "out", "sine.pcm")), before);
});

test("convert_sample rejects a file that is not a WAV, a compressed WAV and a name that is not a label", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "a.wav"), Buffer.from("not a wave file at all"));
  fs.writeFileSync(path.join(dir, "adpcm.wav"), wav({ rate: 22026, bits: 16, channels: 1, format: 2, frames: [[0]] }));
  fs.writeFileSync(path.join(dir, "ok.wav"), wav({ rate: 22026, bits: 16, channels: 1, frames: [[0]] }));
  const out = path.join(dir, "out");
  const notWav = await sound({ op: "convert_sample", inputPath: path.join(dir, "a.wav"), outputDir: out, name: "x" });
  assert.match(notWav.result.content[0].text, /WAV/);
  const adpcm = await sound({ op: "convert_sample", inputPath: path.join(dir, "adpcm.wav"), outputDir: out, name: "x" });
  assert.match(adpcm.result.content[0].text, /PCM or float/);
  const bad = await sound({ op: "convert_sample", inputPath: path.join(dir, "ok.wav"), outputDir: out, name: "1x" });
  assert.equal(bad.result.isError, true);
  const bits = await sound({ op: "convert_sample", inputPath: path.join(dir, "ok.wav"), outputDir: out, name: "x", bits: 12 });
  assert.equal(bits.result.isError, true);
  assert.equal(fs.existsSync(out), false, "no output directory after a refused call");
});

test("convert_sample compensates the divider per platform and reports the expected rate", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "in.wav"), wav({ rate: 22007, bits: 16, channels: 1, frames: Array.from({ length: 16 }, (_, i) => [i * 100]) }));
  const base = { op: "convert_sample", inputPath: path.join(dir, "in.wav"), bits: 16, sampleRate: 22045 };
  const u64 = await sound({ ...base, outputDir: path.join(dir, "a"), name: "a" });
  const c64u = await sound({ ...base, outputDir: path.join(dir, "b"), name: "b", platform: "c64u" });
  assert.equal(u64.data.divider, 281, "283.504 ticks - 1 - 2 x 0.75");
  assert.equal(c64u.data.divider, 282, "283.504 ticks - 1 - 2 x 0.5 rounds up");
  assert.equal(c64u.data.platform, "c64u");
  assert.equal(u64.data.expectedRate, Math.round((6250000 / 283.5) * 10) / 10);
  assert.equal(c64u.data.expectedRate, Math.round((6250000 / 284) * 10) / 10, "C64U 16-bit period divider + 2 (issue 265)");
  // The C64U fetch-tick factor 1/2 is measured (issue 265), so neither platform warns that the divider is unverified.
  assert.equal((c64u.data.warnings ?? []).some((w) => /prescale|not verified/i.test(w)), false);
  assert.equal((u64.data.warnings ?? []).some((w) => /prescale|not verified/i.test(w)), false);
  const bad = await sound({ ...base, outputDir: path.join(dir, "c"), name: "c", sampleRate: 50 });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /sampleRate/);
});

test("convert_sample refuses NaN and Infinity samples, warns about a truncated data chunk and counts real clipping only", async () => {
  const dir = tmp();
  const out = path.join(dir, "out");
  const run = (name) => sound({ op: "convert_sample", inputPath: path.join(dir, `${name}.wav`), outputDir: out, name });
  fs.writeFileSync(path.join(dir, "nan.wav"), wav({ rate: 22026, bits: 32, channels: 1, format: 3, frames: [[0], [Number.NaN]] }));
  fs.writeFileSync(path.join(dir, "inf.wav"), wav({ rate: 22026, bits: 32, channels: 1, format: 3, frames: [[0], [Number.POSITIVE_INFINITY]] }));
  for (const name of ["nan", "inf"]) {
    const result = await run(name);
    assert.equal(result.result.isError, true, name);
    assert.match(result.result.content[0].text, /NaN|Infinity|finite/);
  }
  const full = wav({ rate: 22026, bits: 16, channels: 1, frames: [[32767], [-32768], [0]] });
  fs.writeFileSync(path.join(dir, "full.wav"), full);
  const fullResult = await run("full");
  assert.equal(fullResult.data.warnings, undefined, "rounding a full-scale sample up is not clipping");
  fs.writeFileSync(path.join(dir, "loud.wav"), wav({ rate: 22026, bits: 32, channels: 1, format: 3, frames: [[0], [1.5], [-2]] }));
  const loud = await sound({ op: "convert_sample", inputPath: path.join(dir, "loud.wav"), outputDir: out, name: "loud" });
  assert.ok(loud.data.warnings.some((w) => /2 sample\(s\) were clipped/.test(w)));
  const cut = Buffer.from(full);
  cut.writeUInt32LE(100, cut.indexOf("data") + 4);
  fs.writeFileSync(path.join(dir, "cut.wav"), cut);
  const truncated = await run("cut");
  assert.ok(truncated.data.warnings.some((w) => /truncated/.test(w)), "data chunk claims more bytes than the file holds");
  const streamed = Buffer.from(full);
  streamed.writeUInt32LE(0xffffffff, streamed.indexOf("data") + 4);
  fs.writeFileSync(path.join(dir, "streamed.wav"), streamed);
  const unknown = await run("streamed");
  assert.equal(unknown.data.frames, 3);
  assert.equal(unknown.data.warnings, undefined, "a data size of 0xFFFFFFFF means unknown length, not truncation");
});

// convert_upic -----------------------------------------------------------------------------------

async function writeImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x000000ff });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.setPixelColor(rgba(pixel(x, y)), x, y);
  await image.write(file);
}
const upicPixel = (x, y) => (x * 3 + y * 5 + (x >> 2)) % 16;

test("convert_upic: 384x256 image becomes column-major nibbles, a 48-byte palette and a .upic v1.3 file", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "pic.png"), 384, 256, upicPixel);
  const { data } = await graphics({ op: "convert_upic", inputPath: path.join(dir, "pic.png"), outputDir: path.join(dir, "out"), name: "pic" });
  assert.equal(data.width, 384);
  assert.equal(data.height, 256);
  assert.deepEqual(data.files.map((f) => path.basename(f.path)), ["pic.upic", "pic.bin", "pic.pal", "pic.inc", "pic.png"]);
  const bin = fs.readFileSync(path.join(dir, "out", "pic.bin"));
  assert.equal(bin.length, 49152);
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [2, 0], [383, 255], [382, 255], [101, 77], [200, 3]]) {
    const byte = bin[(x >> 1) * 256 + y];
    assert.equal(x & 1 ? byte >> 4 : byte & 15, upicPixel(x, y), `pixel ${x},${y}`);
  }
  const pal = fs.readFileSync(path.join(dir, "out", "pic.pal"));
  assert.equal(pal.length, 48);
  assert.deepEqual([...pal.subarray(0, 3)], VIC_PALETTE[0]);
  assert.deepEqual([...pal.subarray(45, 48)], VIC_PALETTE[15]);
  const upic = fs.readFileSync(path.join(dir, "out", "pic.upic"));
  assert.equal(upic.length, 0x100 + 49152);
  assert.equal(upic.subarray(0, 7).toString("latin1"), "Upic1.3");
  assert.equal(upic[7], 0xae);
  assert.deepEqual([...upic.subarray(0xd0, 0x100)], [...pal]);
  // Header fields of Upic v1.3: four 16-bit values, single-byte options and time stamp zero, four 40-character text lines.
  assert.deepEqual([upic.readUInt16LE(8), upic.readUInt16LE(10), upic.readUInt16LE(12), upic.readUInt16LE(14)], [384, 256, 16, 49152]);
  assert.deepEqual([...upic.subarray(0x10, 0x30)], new Array(32).fill(0));
  assert.equal(upic.subarray(0x30, 0xd0).toString("latin1"), `pic${" ".repeat(37)}${" ".repeat(120)}`);
  assert.equal(data.verifiedOnHardware, false);
  assert.deepEqual([...upic.subarray(0x100)], [...bin]);
});

test("convert_upic pads a smaller image with the background colour and refuses a larger one", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "small.png"), 10, 3, (x, y) => (x + y) % 16);
  const { data } = await graphics({ op: "convert_upic", inputPath: path.join(dir, "small.png"), outputDir: path.join(dir, "out"), name: "small", padColor: 6 });
  assert.equal(data.width, 10);
  assert.equal(data.height, 3);
  const bin = fs.readFileSync(path.join(dir, "out", "small.bin"));
  assert.equal(bin[0], 0 | (1 << 4));
  assert.equal(bin[4 * 256 + 2], 10 | (11 << 4), "column 4, row 2: pixels 8 and 9 are inside the image");
  assert.equal(bin[5 * 256 + 2], 6 | (6 << 4), "column 5 starts at pixel 10, right of the image");
  assert.equal(bin[3 * 256 + 3], 6 | (6 << 4), "row below the image is background");
  assert.equal(bin[100 * 256], 6 | (6 << 4), "column right of the image is background");
  await writeImage(path.join(dir, "big.png"), 385, 10, () => 1);
  const big = await graphics({ op: "convert_upic", inputPath: path.join(dir, "big.png"), outputDir: path.join(dir, "out2"), name: "big" });
  assert.equal(big.result.isError, true);
  assert.match(big.result.content[0].text, /384/);
});

test("convert_upic include holds the palette and, for small pictures, the compact column data", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "small.png"), 4, 2, (x, y) => x + y * 4);
  await graphics({ op: "convert_upic", inputPath: path.join(dir, "small.png"), outputDir: path.join(dir, "out"), name: "tiny" });
  const inc = text(path.join(dir, "out", "tiny.inc"));
  assert.match(inc, /tiny_width = 4\ntiny_height = 2\n/);
  assert.match(inc, /tiny_palette:\n    \.byte \$00,\$00,\$00,/);
  // Two columns of two rows: column 0 = pixels (0,y),(1,y); column 1 = pixels (2,y),(3,y).
  assert.match(inc, /tiny_bitmap:\n    \.byte \$10,\$54,\$32,\$76\n/);
});

// convert_led ------------------------------------------------------------------------------------

test("convert_led keyboard fixed colour: 71 LEDs in G,R,B order, latch values in the include", async () => {
  const dir = tmp();
  const { data } = await graphics({ op: "convert_led", outputDir: path.join(dir, "out"), name: "kb", target: "keyboard", effect: "fixed", colors: ["#ff8000"] });
  assert.equal(data.leds, 71);
  assert.equal(data.frames, 1);
  assert.equal(data.frameBytes, 213);
  assert.equal(data.window, 0xd300);
  assert.equal(data.verifiedOnHardware, false);
  const bin = fs.readFileSync(path.join(dir, "out", "kb.bin"));
  assert.equal(bin.length, 213);
  assert.deepEqual([...bin.subarray(0, 6)], [0x80, 0xff, 0x00, 0x80, 0xff, 0x00]);
  const inc = text(path.join(dir, "out", "kb.inc"));
  assert.match(inc, /kb_window = \$d300\nkb_leds = 71\nkb_frames = 1\nkb_frame_bytes = 213\nkb_intensity = \$30\n/);
  assert.match(inc, /not verified on hardware/);
  assert.match(inc, /window\+\$FD/, "the include tells the program to write the start-offset register before the latch");
});

test("convert_led case light chase: 84 LEDs in R,G,B order, one lit LED per frame", async () => {
  const dir = tmp();
  const { data } = await graphics({ op: "convert_led", outputDir: path.join(dir, "out"), name: "case", target: "case", effect: "chase", colors: ["#0000ff"], frames: 4 });
  assert.equal(data.window, 0xd200);
  assert.equal(data.frameBytes, 252);
  const bin = fs.readFileSync(path.join(dir, "out", "case.bin"));
  assert.equal(bin.length, 4 * 252);
  for (let frame = 0; frame < 4; frame += 1) {
    const lit = frame * 21;
    const record = bin.subarray(frame * 252, (frame + 1) * 252);
    for (let led = 0; led < 84; led += 1) {
      assert.deepEqual([...record.subarray(led * 3, led * 3 + 3)], led === lit ? [0, 0, 255] : [0, 0, 0], `frame ${frame} led ${led}`);
    }
  }
});

test("convert_led rainbow and gradient are deterministic; unknown effects and bad colours are refused", async () => {
  const dir = tmp();
  const rainbow = { op: "convert_led", outputDir: path.join(dir, "r"), name: "rb", target: "case", effect: "rainbow", frames: 8 };
  await graphics(rainbow);
  const bin = fs.readFileSync(path.join(dir, "r", "rb.bin"));
  assert.deepEqual([...bin.subarray(0, 3)], [255, 0, 0], "LED 0 of frame 0 is hue 0 = red");
  await graphics({ ...rainbow, outputDir: path.join(dir, "r2") });
  assert.deepEqual(fs.readFileSync(path.join(dir, "r2", "rb.bin")), bin);
  await graphics({ op: "convert_led", outputDir: path.join(dir, "g"), name: "gr", target: "case", effect: "gradient", colors: ["#000000", "#ffffff"] });
  const gradient = fs.readFileSync(path.join(dir, "g", "gr.bin"));
  assert.deepEqual([...gradient.subarray(0, 3)], [0, 0, 0]);
  assert.deepEqual([...gradient.subarray(83 * 3, 84 * 3)], [255, 255, 255]);
  const badColor = await graphics({ op: "convert_led", outputDir: path.join(dir, "x"), name: "x", target: "case", effect: "fixed", colors: ["red"] });
  assert.equal(badColor.result.isError, true);
  const pulse = await graphics({ op: "convert_led", outputDir: path.join(dir, "p"), name: "p", target: "case", effect: "pulse", colors: ["#ffffff"], frames: 1 });
  assert.equal(pulse.result.isError, true, "a pulse needs more than one frame");
  const noColor = await graphics({ op: "convert_led", outputDir: path.join(dir, "x"), name: "x", target: "case", effect: "chase" });
  assert.equal(noColor.result.isError, true);
});

// Fixture programs --------------------------------------------------------------------------------

/** Converts with the operation and checks that the fixture contains the generated include text verbatim, then assembles it. */
function assemble(file) {
  const source = text(path.join(root, "test/fixtures/gd2/ultimate", file));
  const result = assemblyToPrgDetailed(source);
  assert.ok(result.prg.length > 2, `${file} assembles`);
  return { source, prg: result.prg };
}

test("fixture sampler.asm embeds the convert_sample output and assembles", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "in.wav"), wav({ rate: 22026, bits: 16, channels: 2, frames: Array.from({ length: 64 }, (_, i) => [Math.round(Math.sin(i / 4) * 30000), Math.round(Math.cos(i / 4) * 30000)]) }));
  await sound({ op: "convert_sample", inputPath: path.join(dir, "in.wav"), outputDir: path.join(dir, "out"), name: "snd", channels: "stereo" });
  const { source } = assemble("sampler.asm");
  assert.ok(source.includes(text(path.join(dir, "out", "snd.inc"))), "fixture holds the include verbatim");
  const pcm = fs.readFileSync(path.join(dir, "out", "snd.pcm"));
  const rows = [];
  for (let i = 0; i < pcm.length; i += 16) rows.push(`    .byte ${[...pcm.subarray(i, i + 16)].map((b) => `$${b.toString(16).padStart(2, "0")}`).join(",")}`);
  assert.ok(source.includes(`snd_pcm:\n${rows.join("\n")}\n`), "fixture holds the PCM bytes");
});

test("fixture led.asm embeds the convert_led output and assembles", async () => {
  const dir = tmp();
  await graphics({ op: "convert_led", outputDir: path.join(dir, "out"), name: "led", target: "keyboard", effect: "chase", colors: ["#00ff00"], frames: 2 });
  const { source } = assemble("led.asm");
  assert.ok(source.includes(text(path.join(dir, "out", "led.inc"))), "fixture holds the include verbatim");
  const offset = source.indexOf("sta led_window+$fd");
  const latch = source.indexOf("sta led_window+$ff");
  assert.ok(offset > 0 && latch > offset, "the start offset is stored before the latch");
});

test("fixture upic.asm embeds the convert_upic include and assembles", async () => {
  const dir = tmp();
  await writeImage(path.join(dir, "pic.png"), 16, 4, (x, y) => (x + y * 2) % 16);
  await graphics({ op: "convert_upic", inputPath: path.join(dir, "pic.png"), outputDir: path.join(dir, "out"), name: "pic" });
  const { source } = assemble("upic.asm");
  assert.ok(source.includes(text(path.join(dir, "out", "pic.inc"))), "fixture holds the include verbatim");
});
