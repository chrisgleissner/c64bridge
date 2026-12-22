import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { graphicsModule } from "../src/tools/graphics.js";
import { withPetsciiMarker } from "./meta/helpers.mjs";

function createLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

async function writeSampleImage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-graphics-"));
  const filePath = path.join(dir, "sample.png");
  const image = new Jimp({ width: 16, height: 16, color: 0x000000FF });

  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const colour = x < 8 ? 0x813338FF : 0x2E2C9BFF;
      image.setPixelColor(colour, x, y);
    }
  }

  await image.write(filePath);
  return {
    filePath,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("render_sprite accepts base64 sprite data and delegates to client", async () => {
  const sprite = Buffer.alloc(63, 0x11).toString("base64");
  const calls = [];
  const ctx = {
    client: {
      async generateAndRunSpritePrg(options) {
        calls.push(options);
        return { success: true, details: { prgBytes: 2048 } };
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_sprite",
    { sprite, index: 2, x: 120, y: 150, color: 5, multicolour: true },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.index, 2);
  assert.equal(result.metadata.spriteByteLength, 63);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].spriteBytes instanceof Uint8Array);
  assert.equal(calls[0].spriteBytes.length, 63);
  assert.equal(calls[0].spriteIndex, 2);
  assert.equal(calls[0].multicolour, true);
});

test("render_sprite rejects invalid sprite definition", async () => {
  const ctx = {
    client: {
      async generateAndRunSpritePrg() {
        throw new Error("should not be called");
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke("render_sprite", { sprite: "AA==" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.error.kind, "validation");
});

test("render_petscii_text delegates to client", async () => {
  const calls = [];
  const ctx = {
    client: withPetsciiMarker({
      async renderPetsciiScreenAndRun(payload) {
        calls.push(payload);
        return { success: true, details: { lines: 3 } };
      },
    }),
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_text",
    { text: "HELLO", borderColor: 4 },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  assert.equal(result.metadata.textLength, 5);
  assert.equal(result.metadata.borderColor, 4);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { text: "HELLO", borderColor: 4 });
});

test("render_petscii_art generates art and uploads program", async () => {
  const uploads = [];
  const ctx = {
    client: withPetsciiMarker({
      async uploadAndRunBasic(program) {
        uploads.push(program);
        return { success: true, details: { programLength: program.length } };
      },
    }),
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_art",
    { prompt: "Draw a star with PETSCII" },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.ranOnC64, true);
  assert.equal(result.metadata.dryRun, false);
  assert.equal(uploads.length, 1);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(result.structuredContent?.type, "json");
  assert.deepEqual(result.structuredContent?.data, payload);
  assert.ok(typeof payload.program === "string" && payload.program.length > 0);
  assert.equal(payload.success, true);
  assert.equal(payload.ranOnC64, true);
  assert.equal(payload.bitmapHex, undefined, "the bitmap hex repeated rowHex and is no longer sent");
  assert.ok(Array.isArray(payload.rowHex));
});

test("render_petscii_art dry run skips upload", async () => {
  const ctx = {
    client: {
      async uploadAndRunBasic() {
        throw new Error("dry run should not upload");
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_art",
    { text: "HELLO", dryRun: true, borderColor: 3, backgroundColor: 0 },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.dryRun, true);
  assert.equal(result.metadata.ranOnC64, false);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(result.structuredContent?.type, "json");
  assert.deepEqual(result.structuredContent?.data, payload);
  assert.equal(payload.ranOnC64, false);
  assert.equal(payload.success, true);
});

test("render_sprite handles firmware failure", async () => {
  const sprite = Buffer.alloc(63, 0x11).toString("base64");
  const ctx = {
    client: {
      async generateAndRunSpritePrg() {
        return { success: false, details: { error: "sprite error" } };
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_sprite",
    { sprite, index: 0, x: 100, y: 100, color: 1 },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("render_sprite reports unexpected execution errors with sprite-specific message", async () => {
  const sprite = Buffer.alloc(63, 0x11).toString("base64");
  const ctx = {
    client: {
      async generateAndRunSpritePrg() {
        throw new Error("socket hung up");
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_sprite",
    { sprite, index: 0, x: 100, y: 100, color: 1 },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("Unable to render sprite"));
});

test("render_petscii_text handles firmware failure", async () => {
  const ctx = {
    client: withPetsciiMarker({
      async renderPetsciiScreenAndRun() {
        return { success: false, details: { error: "render error" } };
      },
    }),
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_text",
    { text: "TEST" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("render_petscii_text reports unexpected execution errors with petscii-specific message", async () => {
  const ctx = {
    client: {
      async renderPetsciiScreenAndRun() {
        throw new Error("transport closed");
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_text",
    { text: "TEST" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("Unable to render PETSCII screen"));
});

test("render_petscii_art handles upload failure", async () => {
  const ctx = {
    client: withPetsciiMarker({
      async uploadAndRunBasic() {
        return { success: false, details: { error: "upload error" } };
      },
    }),
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_art",
    { text: "TEST" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.ok(result.content[0].text.includes("backend reported failure"));
});

test("render_petscii_art validates input requirements", async () => {
  const ctx = {
    client: {
      async uploadAndRunBasic() {
        throw new Error("should not be called");
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke("render_petscii_art", {}, ctx);

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "validation");
});

test("render_petscii_art includes preview fields and executes PRG", async () => {
  const uploads = [];
  const ctx = {
    client: withPetsciiMarker({
      async uploadAndRunBasic(program) {
        uploads.push(program);
        return { success: true, details: { programLength: program.length } };
      },
    }),
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_petscii_art",
    { text: "HI", borderColor: 1, backgroundColor: 0, foregroundColor: 7, dryRun: false },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  const payload = JSON.parse(result.content[0].text);
  
  // Verify PRG execution
  assert.equal(payload.success, true);
  assert.equal(payload.ranOnC64, true);
  assert.equal(uploads.length, 1);
  assert.ok(typeof payload.program === "string" && payload.program.length > 0);
  
  // Verify preview fields are present
  assert.ok(Array.isArray(payload.petsciiCodes), "petsciiCodes should be an array");
  assert.ok(payload.petsciiCodes.length > 0, "petsciiCodes should contain codes");
  assert.ok(Array.isArray(payload.rowHex), "rowHex should be an array");
  assert.ok(typeof payload.width === "number", "width should be a number");
  assert.ok(typeof payload.height === "number", "height should be a number");
  assert.ok(typeof payload.charColumns === "number", "charColumns should be a number");
  assert.ok(typeof payload.charRows === "number", "charRows should be a number");
});

test("render_sprite verifies sprite bytes, coordinates, and colour", async () => {
  const sprite = Buffer.alloc(63, 0xFF).toString("base64");
  const calls = [];
  const ctx = {
    client: {
      async generateAndRunSpritePrg(options) {
        calls.push(options);
        return { success: true, details: { prgBytes: 2048, spriteVisible: true } };
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_sprite",
    { sprite, index: 1, x: 100, y: 80, color: 3, multicolour: false },
    ctx,
  );

  assert.equal(result.content[0].type, "text");
  assert.equal(result.metadata.success, true);
  
  // Verify sprite bytes copied correctly
  assert.equal(result.metadata.spriteByteLength, 63);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].spriteBytes instanceof Uint8Array);
  assert.equal(calls[0].spriteBytes.length, 63);
  
  // Verify coordinates applied
  assert.equal(calls[0].x, 100);
  assert.equal(calls[0].y, 80);
  assert.equal(result.metadata.x, 100);
  assert.equal(result.metadata.y, 80);
  
  // Verify colour applied  
  assert.equal(calls[0].color, 3);
  assert.equal(result.metadata.color, 3);
  
  // Verify sprite index
  assert.equal(calls[0].spriteIndex, 1);
  assert.equal(result.metadata.index, 1);
});

test("render_bitmap imports an image and delegates to client displayBitmap", async () => {
  const { filePath, cleanup } = await writeSampleImage();
  const calls = [];
  const ctx = {
    client: {
      async displayBitmap(prepared, options) {
        calls.push({ prepared, options });
        return {
          success: true,
          details: {
            bitmapAddress: 0x2000,
            screenAddress: 0x0400,
            colorRamAddress: 0xD800,
            bank: 0,
            registerValues: {
              dd00: 0xFF,
              d011: 0x3B,
              d016: 0x08,
              d018: 0x18,
              d020: 6,
              d021: 0,
            },
          },
        };
      },
    },
    logger: createLogger(),
  };

  try {
    const result = await graphicsModule.invoke(
      "render_bitmap",
      {
        imagePath: filePath,
        format: "hires",
        bitmapAddress: "$2000",
        screenAddress: "$0400",
        backgroundColor: 0,
        borderColor: 6,
      },
      ctx,
    );

    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].type, "text");
    assert.equal(result.metadata.success, true);
    assert.equal(result.metadata.mode, "hires");
    assert.equal(result.metadata.bitmapAddress, 0x2000);
    assert.equal(result.metadata.screenAddress, 0x0400);
    assert.equal(result.metadata.bank, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].prepared.mode, "hires");
    assert.equal(calls[0].prepared.sourceWidth, 16);
    assert.equal(calls[0].prepared.sourceHeight, 16);
    assert.equal(calls[0].options.bitmapAddress, 0x2000);
    assert.equal(calls[0].options.screenAddress, 0x0400);
  } finally {
    cleanup();
  }
});

test("render_bitmap surfaces image import failures as execution errors", async () => {
  const ctx = {
    client: {
      async displayBitmap() {
        throw new Error("should not be called");
      },
    },
    logger: createLogger(),
  };

  const result = await graphicsModule.invoke(
    "render_bitmap",
    { imagePath: path.join(os.tmpdir(), "c64bridge-missing-dir", "sample.png"), format: "hires" },
    ctx,
  );

  assert.equal(result.isError, true);
  assert.equal(result.metadata.error.kind, "execution");
});

test("render_bitmap reports a display failure with its cause", async () => {
  const { filePath, cleanup } = await writeSampleImage();
  const ctx = {
    client: { async displayBitmap() { return { success: false, details: { message: "dma refused" } }; } },
    logger: createLogger(),
  };
  try {
    const result = await graphicsModule.invoke("render_bitmap", { imagePath: filePath, format: "hires" }, ctx);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /^C64 backend reported failure while displaying bitmap image: dma refused$/);
  } finally {
    cleanup();
  }
});

// --- F-07: capture_frame defaults, PNG output and size limits ---------------
import { toolRegistry } from "../src/tools/registry/index.js";
import { VIC_PALETTE } from "../src/vicBitmap.js";

function frameCtx(frames) {
  const requests = [];
  return {
    requests,
    ctx: {
      client: {
        async captureFrames(options) {
          requests.push(options);
          return { backend: "vice", frames: frames(options.count) };
        },
      },
      rag: {},
      logger: createLogger(),
      platform: { id: "vice", features: [], limitedFeatures: [] },
      setPlatform() {},
    },
  };
}

function indexedFrame(width, height, fill) {
  return { frameNumber: null, width, height, bitsPerPixel: 8, pixels: Uint8Array.from({ length: width * height }, (_, i) => fill(i % width, Math.floor(i / width))), complete: true };
}

test("capture_frame omits raw pixels by default", async () => {
  const { ctx } = frameCtx((count) => Array.from({ length: count }, () => indexedFrame(4, 2, () => 1)));
  const result = await toolRegistry.invoke("c64_graphics", { op: "capture_frame" }, ctx);
  assert.equal(result.metadata.includePixels, false);
  const frame = result.structuredContent.data.frames[0];
  assert.equal(frame.pixels, undefined);
  assert.equal(frame.byteLength, 8);
  assert.equal(result.content.length, 1);
  assert.ok(!result.content[0].text.includes("base64"));
});

test("capture_frame format png returns decodable image blocks in the C64 palette", async () => {
  const { ctx } = frameCtx((count) => Array.from({ length: count }, () => indexedFrame(8, 4, (x) => (x < 4 ? 2 : 6))));
  const result = await toolRegistry.invoke("c64_graphics", { op: "capture_frame", count: 2, format: "png" }, ctx);
  assert.equal(result.isError, undefined);
  const images = result.content.filter((block) => block.type === "image");
  assert.equal(images.length, 2);
  assert.equal(images[0].mimeType, "image/png");
  const decoded = await Jimp.read(Buffer.from(images[0].data, "base64"));
  assert.equal(decoded.bitmap.width, 8);
  assert.equal(decoded.bitmap.height, 4);
  const rgb = (x, y) => decoded.getPixelColor(x, y) >>> 8;
  const expected = (index) => (VIC_PALETTE[index][0] << 16) | (VIC_PALETTE[index][1] << 8) | VIC_PALETTE[index][2];
  assert.equal(rgb(0, 0), expected(2));
  assert.equal(rgb(7, 3), expected(6));
  assert.equal(result.structuredContent.data.frames[0].pixels, undefined);
});

test("capture_frame rejects more than 4 PNG frames before capturing, naming count", async () => {
  const { ctx, requests } = frameCtx(() => []);
  const result = await toolRegistry.invoke("c64_graphics", { op: "capture_frame", count: 5, format: "png" }, ctx);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /count/);
  assert.equal(requests.length, 0);
});

test("capture_frame rejects raw pixel responses above 2 MiB, naming count", async () => {
  const { ctx } = frameCtx((count) => Array.from({ length: count }, () => indexedFrame(384, 272, () => 1)));
  const big = await toolRegistry.invoke("c64_graphics", { op: "capture_frame", count: 20, includePixels: true }, ctx);
  assert.equal(big.isError, true);
  assert.match(big.content[0].text, /count/);
  const small = await toolRegistry.invoke("c64_graphics", { op: "capture_frame", count: 2, includePixels: true }, ctx);
  assert.equal(small.isError, undefined);
  assert.equal(small.structuredContent.data.frames[0].pixels.encoding, "base64");
});

test("capture_samples rejects payloads above 2 MiB, naming count", async () => {
  const ctx = {
    client: {
      async captureSamples() {
        return { backend: "c64u", channels: 2, sampleRateHz: 48000, samplePairs: 700000, samples: new Int16Array(1_400_000) };
      },
    },
    rag: {},
    logger: createLogger(),
    platform: { id: "c64u", features: [], limitedFeatures: [] },
    setPlatform() {},
  };
  const result = await toolRegistry.invoke("c64_sound", { op: "capture_samples" }, ctx);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /count/);
});

test("c64_batch passes capture_frame image blocks through after the JSON summary", async () => {
  const { ctx } = frameCtx((count) => Array.from({ length: count }, () => indexedFrame(8, 4, () => 1)));
  const result = await toolRegistry.invoke("c64_batch", {
    commands: [{ tool: "c64_graphics", args: { op: "capture_frame", count: 2, format: "png" } }],
  }, ctx);
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const images = result.content.filter((block) => block.type === "image");
  assert.equal(images.length, 2);
  assert.equal(images[0].mimeType, "image/png");
  assert.equal(result.structuredContent.data.results[0].images, 2);
});

test("capture_frame png warns about palette indexes above 15 and incomplete frames", async () => {
  const frames = [
    indexedFrame(4, 2, (x) => (x === 0 ? 0x12 : 1)),
    { ...indexedFrame(4, 2, () => 1), complete: false },
  ];
  const { ctx } = frameCtx(() => frames);
  const result = await toolRegistry.invoke("c64_graphics", { op: "capture_frame", count: 2, format: "png" }, ctx);
  assert.equal(result.isError, undefined);
  assert.equal(result.metadata.outOfPalettePixels, 2);
  assert.equal(result.metadata.incompleteFrames, 1);
  assert.equal(result.structuredContent.data.warnings.length, 2);
  assert.match(result.content[0].text, /above 15/);
  assert.match(result.content[0].text, /incomplete/);
  assert.equal(result.content.filter((block) => block.type === "image").length, 2);

  const clean = frameCtx(() => [indexedFrame(4, 2, () => 3)]);
  const ok = await toolRegistry.invoke("c64_graphics", { op: "capture_frame", format: "png" }, clean.ctx);
  assert.equal(ok.metadata.outOfPalettePixels, 0);
  assert.equal(ok.metadata.incompleteFrames, 0);
  assert.equal(ok.structuredContent.data.warnings, undefined);
});

// --- HARD03-002: render_bitmap input goes through host path confinement ------
import http from "node:http";

test("render_bitmap rejects a path outside the roots and never fetches a URL", async () => {
  let requests = 0;
  const server = http.createServer((_req, res) => { requests += 1; res.end("x"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  let displayed = 0;
  const ctx = { client: { async displayBitmap() { displayed += 1; return { success: true, details: {} }; } }, logger: createLogger() };
  const outsideDir = fs.mkdtempSync(path.join("/dev/shm", "c64bridge-h3-img-"));
  try {
    const sample = await writeSampleImage();
    const outside = path.join(outsideDir, "x.png");
    fs.copyFileSync(sample.filePath, outside);
    sample.cleanup();
    for (const imagePath of [outside, `http://127.0.0.1:${port}/internal/secret.png?token=x`]) {
      const result = await graphicsModule.invoke("render_bitmap", { imagePath, format: "hires" }, ctx);
      assert.equal(result.isError, true, imagePath);
      assert.equal(result.metadata.error.kind, "validation", imagePath);
    }
    assert.equal(requests, 0, "no HTTP request was issued");
    assert.equal(displayed, 0);
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});

test("render_bitmap rejects an image larger than 4096 x 4096 from the PNG header", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-h3-big-"));
  const file = path.join(dir, "big.png");
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(5000, 16);
  header.writeUInt32BE(5000, 20);
  fs.writeFileSync(file, header);
  try {
    const ctx = { client: { async displayBitmap() { throw new Error("must not be called"); } }, logger: createLogger() };
    const result = await graphicsModule.invoke("render_bitmap", { imagePath: file, format: "hires" }, ctx);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /4096/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const [op, args, runMethod] of [
  ["render_petscii_text", { text: "HIL PETSCII" }, "renderPetsciiScreenAndRun"],
  ["render_petscii_art", { text: "HI" }, "uploadAndRunBasic"],
]) {
  test(`${op} returns only after the drawing program has set its completion marker`, async () => {
    const events = [];
    const client = withPetsciiMarker({ async [runMethod]() { return { success: true, details: {} }; } }, { delayMs: 200, events });
    const started = Date.now();
    const result = await graphicsModule.invoke(op, args, { client, logger: createLogger() });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.ok(Date.now() - started >= 190, "the call waited for the marker");
    assert.deepEqual(events.slice(0, 3), ["clear", "run", "read"]);
    assert.ok(events.indexOf("drawn") < events.lastIndexOf("read"), "the last read came after drawing finished");
    assert.ok(events.filter((event) => event === "read").length > 1, "the marker was polled");
  });
}

test("G-10: render_petscii_art waits long enough for a full-screen picture with a reverse-video change in every cell", async () => {
  // 1000 cells alternating solid and blank give 2000 codes, which the program needs 30.3 s to draw (measured in VICE).
  const pixels = Array.from({ length: 320 * 200 }, (_, i) => ((i % 320) >> 3) % 2);
  const originalNow = Date.now;
  let offset = 0;
  Date.now = () => originalNow() + offset;
  // Each poll of the marker takes a simulated 4 s; the picture is complete after 40 s.
  const client = {
    async writeMemory() { return { success: true }; },
    async uploadAndRunBasic() { return { success: true, details: {} }; },
    async readMemory(address) {
      if (address !== "$033C") return { success: true, data: "$1400" };
      offset += 4_000;
      return { success: true, data: offset >= 40_000 ? "$AA" : "$00" };
    },
  };
  try {
    const result = await graphicsModule.invoke("render_petscii_art", { bitmap: { width: 320, height: 200, pixels } }, { client, logger: createLogger() });
    assert.equal(result.isError, undefined, JSON.stringify(result).slice(0, 400));
  } finally {
    Date.now = originalNow;
  }
});

test("render_petscii_text reports a drawing program that never finishes", async () => {
  const client = withPetsciiMarker({ async renderPetsciiScreenAndRun() { return { success: true, details: {} }; } }, { delayMs: 60_000 });
  const originalNow = Date.now;
  let offset = 0;
  Date.now = () => originalNow() + offset;
  const timer = setInterval(() => { offset += 10_000; }, 20);
  try {
    const result = await graphicsModule.invoke("render_petscii_text", { text: "HI" }, { client, logger: createLogger() });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /did not finish drawing/);
  } finally {
    clearInterval(timer);
    Date.now = originalNow;
  }
});

test("render_petscii_text fails at once when BASIC returns to immediate mode before the marker is set", async () => {
  const events = [];
  const client = withPetsciiMarker({ async renderPetsciiScreenAndRun() { return { success: true, details: {} }; } }, { crashMs: 120, events });
  const started = Date.now();
  const result = await graphicsModule.invoke("render_petscii_text", { text: "HI" }, { client, logger: createLogger() });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /stopped before it finished drawing/);
  assert.ok(Date.now() - started < 5_000, "no wait for the 30 s limit");
});

test("render_petscii_art does not mistake the immediate mode before the program starts for an error", async () => {
  // CURLIN reads $FF until the run begins; only a later $FF counts as an ended program.
  const client = withPetsciiMarker({ async uploadAndRunBasic() { return { success: true, details: {} }; } }, { delayMs: 150 });
  const result = await graphicsModule.invoke("render_petscii_art", { text: "HI" }, { client, logger: createLogger() });
  assert.equal(result.isError, undefined, JSON.stringify(result));
});

test("render_petscii_text fails after three consecutive failed marker reads", async () => {
  const events = [];
  const client = withPetsciiMarker({ async renderPetsciiScreenAndRun() { return { success: true, details: {} }; } }, { failReads: true, events });
  const result = await graphicsModule.invoke("render_petscii_text", { text: "HI" }, { client, logger: createLogger() });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /3 consecutive read failures/);
  assert.equal(events.filter((event) => event === "read").length, 3);
});

for (const [op, args, runMethod] of [
  ["render_petscii_text", { text: "HI" }, "renderPetsciiScreenAndRun"],
  ["render_petscii_art", { text: "HI" }, "uploadAndRunBasic"],
]) {
  test(`${op} refuses to run while the VICE CPU is paused`, async () => {
    const events = [];
    const client = withPetsciiMarker({
      async [runMethod]() { return { success: true, details: {} }; },
      async viceWaitForStop() { return { session: true, stopped: true }; },
    }, { events });
    const result = await graphicsModule.invoke(op, args, { client, logger: createLogger(), platform: { id: "vice" } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /paused or stopped/);
    assert.deepEqual(events, [], "nothing was written, started or read");
  });
}

test("render_petscii_text stops waiting when VICE is paused during the wait", async () => {
  let held = false;
  const client = withPetsciiMarker({
    async renderPetsciiScreenAndRun() { setTimeout(() => { held = true; }, 100).unref?.(); return { success: true, details: {} }; },
    async viceWaitForStop() { return { session: held, stopped: held }; },
  }, { delayMs: 60_000 });
  const result = await graphicsModule.invoke("render_petscii_text", { text: "HI" }, { client, logger: createLogger(), platform: { id: "vice" } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /paused or stopped/);
});
