// What the graphics operations leave on the screen: the converted data against the pixels that VICE draws, and the
// memory writes that keep the BASIC cursor out of a bitmap.
import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { C64Client } from "../src/c64Client.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { writeSynthetic } from "./helpers/syntheticPictures.mjs";

const picture = (mode) => ({
  mode, bitmapData: new Uint8Array(8000), screenRam: new Uint8Array(1000), colorRam: new Uint8Array(1000), backgroundColor: 0, borderColor: 0,
});

/** A client on 64 KB of memory; `set` places bytes. The order of the writes is kept. */
function memoryClient(set) {
  const memory = new Uint8Array(0x10000);
  const place = (address, bytes) => memory.set(bytes, address);
  place(0x0288, [0x04]);
  place(0x0314, [0x31, 0xEA]);
  for (const [address, bytes] of Object.entries(set)) place(Number(address), bytes);
  const order = [];
  const client = new C64Client("http://127.0.0.1:1");
  client.facadePromise = Promise.resolve({
    type: "vice",
    async readMemory(address, length) { return memory.slice(address, address + length); },
    async writeMemoryBlocks(blocks) { for (const block of blocks) { order.push(block.address); place(block.address, block.bytes); } },
  });
  return { client, memory, order };
}
const vectorOf = (memory) => memory[0x0314] | (memory[0x0315] << 8);

test("[A:TOOL-941] render_bitmap at the READY prompt puts a handler in front of the KERNAL interrupt that switches the cursor off in bitmap mode", async () => {
  const { client, memory, order } = memoryClient({ 0x00CC: [0] });
  const first = await client.displayBitmap(picture("multicolor"));
  assert.equal(first.success, true, JSON.stringify(first.details));
  assert.match(first.details.cursorHold, /\$0314/);
  assert.equal(vectorOf(memory), 0x02A7);
  // LDA $D011 / AND #$20 / BEQ over the store / STA $CC / JMP $EA31
  assert.equal(Buffer.from(memory.slice(0x02A7, 0x02B3)).toString("hex"), "ad11d02920f00285cc4c31ea");
  for (const cells of [0x0400, 0xD800]) assert.ok(order.indexOf(cells) > order.indexOf(0x0314) && order.indexOf(cells) > order.indexOf(0xD011), "colour cells are written after the cursor is held");
  // A second picture finds the handler in place and does not chain it to itself.
  order.length = 0;
  const second = await client.displayBitmap(picture("hires"));
  assert.match(second.details.cursorHold, /\$0314/);
  assert.ok(!order.includes(0x0314) && vectorOf(memory) === 0x02A7);
});

test("render_bitmap leaves the interrupt vector alone when the cursor is off or cannot reach the picture", async () => {
  const running = memoryClient({ 0x00CC: [1] });
  const elsewhere = memoryClient({ 0x00CC: [0] });
  const results = [
    await running.client.displayBitmap(picture("multicolor")),
    await elsewhere.client.displayBitmap(picture("hires"), { bitmapAddress: 0x6000, screenAddress: 0x4400 }),
  ];
  for (const result of results) {
    assert.equal(result.details.cursorHold, undefined);
    assert.equal(result.details.warnings, undefined);
  }
  assert.equal(vectorOf(running.memory), 0xEA31);
  assert.equal(vectorOf(elsewhere.memory), 0xEA31);
});

test("[A:TOOL-941] render_bitmap warns instead of overwriting an interrupt vector or memory that is in use", async () => {
  for (const set of [{ 0x0314: [0x00, 0xC0] }, { 0x02A8: [0x42] }]) {
    const { client, memory, order } = memoryClient({ 0x00CC: [0], ...set });
    const result = await client.displayBitmap(picture("hires"));
    assert.equal(result.success, true);
    assert.match(result.details.warnings.join(" "), /cursor/i);
    assert.ok(!order.includes(0x02A7) && !order.includes(0x0314));
    assert.equal(memory[0x02A8], set[0x02A8]?.[0] ?? 0);
  }
});

const rgba = (index) => ((VIC_PALETTE[index][0] * 0x1000000) + (VIC_PALETTE[index][1] << 16) + (VIC_PALETTE[index][2] << 8) + 0xff);
async function writeImage(file, width, height, pixel) {
  const image = new Jimp({ width, height, color: 0x000000ff });
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) image.setPixelColor(rgba(pixel(x, y)), x, y);
  await image.write(file);
}

/** The 320x200 window of a VICE capture of the displayed area. */
async function capturedWindow(call) {
  const data = await call("c64_graphics", { op: "capture_frame", includePixels: true, area: "displayed" });
  const frame = data.frames[0];
  const pixels = Buffer.from(frame.pixels.data, "base64");
  return (x, y) => pixels[(35 + y) * frame.width + 32 + x];
}
async function wrongPixels(call, pixel) {
  const seen = await capturedWindow(call);
  let wrong = 0;
  for (let y = 0; y < 200; y += 1) for (let x = 0; x < 320; x += 1) if (seen(x, y) !== pixel(x, y)) wrong += 1;
  return wrong;
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("[A:TOOL-999f] real VICE: a bitmap rendered at the READY prompt equals its source in every capture, and the cursor returns with text mode", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-on-screen-"));
  // Two (hires) and four (multicolor, background 5) colours in every 8x8 cell.
  const cell = (x, y) => (x >> 3) * 3 + (y >> 3) * 7;
  const hires = (x, y) => (cell(x, y) + ((x * 5 + y * 3) % 4 < 2 ? 0 : 9)) % 16;
  const multicolor = (x, y) => [5, 6 + cell(x, y) % 3, 9 + cell(x, y) % 3, 12 + cell(x, y) % 4][((x >> 1) * 3 + y) % 4];
  await writeImage(path.join(dir, "hires.png"), 320, 200, hires);
  await writeImage(path.join(dir, "multicolor.png"), 320, 200, multicolor);
  await realViceSession({ port: 6536, display: ":136" }, async (call) => {
    await pause(3000);
    for (const [format, pixel] of [["hires", hires], ["multicolor", multicolor]]) {
      const shown = await call("c64_graphics", { op: "render_bitmap", imagePath: path.join(dir, `${format}.png`), format, backgroundColor: 5 });
      assert.equal(shown.clashes.length, 0);
      assert.equal(shown.screenMatches, true);
      const wrong = [];
      for (let i = 0; i < 6; i += 1) { await pause(130); wrong.push(await wrongPixels(call, pixel)); }
      assert.deepEqual(wrong, [0, 0, 0, 0, 0, 0], `${format}: wrong pixels per capture`);
      const screen = await call("c64_graphics", { op: "capture_frame", area: "screen", includePixels: true });
      assert.deepEqual([screen.frames[0].width, screen.frames[0].height], [320, 200]);
      const seen = Buffer.from(screen.frames[0].pixels.data, "base64");
      assert.equal(seen.filter((color, p) => color !== pixel(p % 320, Math.floor(p / 320))).length, 0, `${format}: area screen`);
    }
    // Back in text mode the blink switch is 0 again while the editor waits, so the cursor blinks.
    await call("c64_memory", { op: "write", address: "$D011", bytes: "1b" });
    // In warp mode a fixed gap between two reads can be one blink period of 40 frames, and every read then shows the same
    // phase. So the gaps differ, and the reads go on until both phases were seen.
    const screens = new Set();
    for (let gap = 20, end = Date.now() + 20_000; screens.size < 2 && Date.now() < end; gap = 20 + (gap * 7) % 131) {
      screens.add((await call("c64_memory", { op: "read", address: "$0400", length: 1000 })).hexData);
      await pause(gap);
    }
    assert.ok(screens.size > 1, "the cursor blinks in text mode");
  });
});

test("real VICE: PETSCII pictures and texts of 25 rows are complete on the screen", { skip: !realVice }, async () => {
  await realViceSession({ port: 6537, display: ":137" }, async (call) => {
    await pause(3000);
    // 39 columns, row n: n + 1 solid cells.
    const width = 312;
    const solid = (x, y) => (x < width && (x >> 3) <= (y >> 3) ? 1 : 0);
    const pixels = Array.from({ length: width * 200 }, (_, i) => solid(i % width, Math.floor(i / width)));
    await call("c64_graphics", { op: "render_petscii_art", bitmap: { width, height: 200, pixels }, backgroundColor: 0, foregroundColor: 1 });
    assert.equal(await wrongPixels(call, solid), 0);
    await call("c64_graphics", { op: "render_petscii_art", text: "HI" });
    await call("c64_graphics", { op: "render_petscii_text", text: Array.from({ length: 25 }, (_, i) => `LINE ${i + 1}`).join("\n") });
    const screen = (await call("c64_memory", { op: "read_screen" })).screen.split("\n");
    assert.equal(screen[0].trimEnd(), "LINE 1");
    assert.equal(screen[24].trimEnd(), "LINE 25");
  });
});

test("[A:TOOL-999h] real VICE: render_bitmap runs the viewer of an FLI picture and the screen shows the converted picture", { skip: !realVice }, async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-fli-")), "sunset.png");
  await writeSynthetic("sunset", file);
  await realViceSession({ port: 6538, display: ":138" }, async (call) => {
    await pause(3000);
    const shown = await call("c64_graphics", { op: "render_bitmap", imagePath: file, format: "afli" });
    assert.equal(shown.mode, "afli");
    assert.equal(shown.screenMatches, true);
  });
});

// Drawings of different kinds: a gradient, flat shapes, shading with thin lines, lettering.
const NS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"';
const DRAWINGS = {
  sunset: `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a1a5e"/><stop offset="1" stop-color="#ff9a3c"/></linearGradient></defs><rect width="320" height="140" fill="url(#s)"/><circle cx="160" cy="120" r="36" fill="#ffe27a"/><rect y="140" width="320" height="60" fill="#14102a"/>`,
  fish: '<rect width="320" height="200" fill="#2e2c9b"/><ellipse cx="150" cy="100" rx="90" ry="50" fill="#edf171"/><path d="M230 100L290 60V140Z" fill="#8e5029"/><circle cx="105" cy="85" r="10" fill="#fff"/><path d="M130 55q20 45 0 90" stroke="#8e5029" stroke-width="8" fill="none"/>',
  planet: '<defs><radialGradient id="p" cx="0.35" cy="0.35" r="0.7"><stop offset="0" stop-color="#9fe8ff"/><stop offset="1" stop-color="#0a1440"/></radialGradient></defs><rect width="320" height="200"/><circle cx="160" cy="100" r="70" fill="url(#p)"/><ellipse cx="160" cy="100" rx="125" ry="28" fill="none" stroke="#c9a66b" stroke-width="7" transform="rotate(-15 160 100)"/>',
  title: '<rect width="320" height="200"/><rect y="40" width="320" height="6" fill="#813338"/><text x="160" y="120" font-size="32" text-anchor="middle" fill="#75cec8">STARFALL</text><text x="160" y="160" font-size="8" text-anchor="middle" fill="#fff">PRESS FIRE</text>',
};

test("[A:TOOL-999i] real VICE: the screen shows what the preview of an SVG drawing shows, plain and as a .prg", { skip: !realVice, timeout: 900_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "svg-screen-"));
  await realViceSession({ port: 6579, display: ":179" }, async (call, request) => {
    await pause(3000);
    for (const [name, body] of Object.entries(DRAWINGS)) {
      for (const output of [{}, { outputPath: path.join(dir, `${name}.prg`) }]) {
        const result = await request("c64_graphics", { op: "render_bitmap", svg: `<svg ${NS}>${body}</svg>`, ...output });
        const data = result.structuredContent.data;
        const png = await Jimp.fromBuffer(Buffer.from(result.content.find((entry) => entry.type === "image").data, "base64"));
        await pause(1000);
        const screen = await call("c64_graphics", { op: "capture_frame", area: "screen", includePixels: true });
        const seen = Buffer.from(screen.frames[0].pixels.data, "base64");
        const wrong = seen.reduce((sum, color, p) => sum + (VIC_PALETTE[color].some((value, c) => value !== png.bitmap.data[p * 4 + c]) ? 1 : 0), 0);
        assert.equal(wrong, 0, `${name} ${data.mode}: ${wrong} pixels differ`);
        assert.equal(data.screenMatches, true, `${name} ${data.mode}`);
        console.log(`${name} ${data.mode} meanError ${data.meanError}`);
        if (data.cursorHold === undefined) await call("c64_system", { op: "reset" });
        await pause(1500);
      }
    }
  });
  fs.rmSync(dir, { recursive: true, force: true });
});
