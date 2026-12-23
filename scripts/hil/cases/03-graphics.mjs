// c64_graphics
import fs from "node:fs";
import path from "node:path";
import { assert, gifInfo, makePng, pngInfo, sleep } from "../lib.mjs";

const hexOf = (v) => String(v.hexData ?? "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
const rdb = async (c, a, n = 1) => Buffer.from(hexOf((await c.must("c64_memory", { op: "read", address: typeof a === "number" ? "$" + a.toString(16) : a, length: n })).val), "hex");
const screen = async (c) => (await c.must("c64_memory", { op: "read_screen" })).val.screen;

/** A 64x64 test picture with coloured quadrants. */
const picture = (c, name = "pic.png") => {
  const f = path.join(c.work, name);
  fs.writeFileSync(f, makePng(64, 64, (x, y) => [x < 32 ? 255 : 0, y < 32 ? 255 : 0, (x + y) % 2 ? 255 : 0]));
  return f;
};

function frameDims(c, r) {
  assert.ok(r.images?.length >= 1, "no image block returned");
  return pngInfo(Buffer.from(r.images[0].data, "base64"));
}

export default {
  "c64_graphics.render_petscii_text": {
    needsRunner: true,
    async run(c) {
      await c.must("c64_graphics", { op: "render_petscii_text", text: "HIL PETSCII", borderColor: 2, backgroundColor: 6 });
      // The result is returned before the generated program has drawn the text (about 200 ms on hardware).
      await c.must("c64_memory", { op: "wait_for_text", pattern: "HIL PETSCII", timeoutMs: 8000 });
      const d = await rdb(c, "$D020", 2);
      assert.equal(d[0] & 15, 2, "border colour");
      assert.equal(d[1] & 15, 6, "background colour");
    },
  },
  "c64_graphics.render_petscii_art": {
    needsRunner: true,
    async run(c) {
      const dry = await c.must("c64_graphics", { op: "render_petscii_art", text: "DRYRUN", dryRun: true });
      assert.ok(!/DRYRUN/.test(await screen(c)), "dryRun uploaded the program");
      assert.ok(JSON.stringify(dry.val).length > 50);
      await c.must("c64_graphics", { op: "render_petscii_art", text: "HILART", dryRun: false });
      await sleep(800);
      await c.must("c64_memory", { op: "wait_for_text", pattern: "HILART", timeoutMs: 8000 });
    },
  },
  "c64_graphics.render_sprite": {
    async run(c) {
      const sprite = Array.from({ length: 63 }, (_, i) => (i % 3 === 1 ? 0xff : 0x00));
      await c.must("c64_graphics", { op: "render_sprite", sprite, index: 1, x: 100, y: 120, color: 7 });
      const v = await rdb(c, "$D000", 0x30);
      assert.ok(v[0x15] & 2, `sprite 1 not enabled ($D015=${v[0x15].toString(16)})`);
      assert.equal(v[2], 100, "sprite 1 X"); assert.equal(v[3], 120, "sprite 1 Y");
      assert.equal(v[0x27 + 1] & 15, 7, "sprite 1 colour");
      const ptr = (await rdb(c, "$07F9", 1))[0];
      const data = await rdb(c, ptr * 64, 63);
      assert.deepEqual([...data], sprite, "sprite data at the sprite pointer");
    },
  },
  "c64_graphics.render_bitmap": {
    async run(c) {
      const img = picture(c);
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: img, format: "hires", bitmapAddress: "$2000", screenAddress: "$0400" });
      const v = await rdb(c, "$D011", 1);
      assert.ok(v[0] & 0x20, "bitmap mode bit not set in $D011");
      assert.ok((await rdb(c, "$2000", 8)).some((b) => b !== 0), "bitmap memory is empty");
      const out = path.join(c.work, "pic.koa");
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: img, format: "multicolor", outputPath: out, display: false, overwrite: true });
      assert.equal(fs.statSync(out).size, 10003, "Koala file size");
      const art = path.join(c.work, "pic.art");
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: img, format: "hires", outputPath: art, display: false, fileFormat: "artstudio", overwrite: true });
      assert.equal(fs.statSync(art).size, 9009, "Art Studio file size");
    },
  },
  "c64_graphics.get_display_state": {
    async run(c) {
      const t = await c.must("c64_graphics", { op: "get_display_state" });
      assert.match(JSON.stringify(t.val), /text/i, "default screen should be text mode");
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: picture(c), format: "multicolor" });
      const b = await c.must("c64_graphics", { op: "get_display_state" });
      assert.match(JSON.stringify(b.val), /bitmap/i, JSON.stringify(b.val).slice(0, 300));
      assert.match(JSON.stringify(b.val), /multi/i);
    },
  },
  "c64_graphics.capture_frame": {
    async run(c) {
      const r = await c.must("c64_graphics", { op: "capture_frame", format: "png" }, { timeoutMs: 60000 });
      const d = frameDims(c, r);
      assert.ok(d.width >= 320 && d.height >= 200, `PNG ${d.width}x${d.height}`);
      // area "displayed" crops the VICE canvas to the displayed area (PAL 384x272 of 504x312); Ultimate frames are unchanged.
      const shown = frameDims(c, await c.must("c64_graphics", { op: "capture_frame", format: "png", area: "displayed" }, { timeoutMs: 60000 }));
      if (c.isVice) assert.ok(shown.width < d.width && shown.height < d.height && shown.width >= 320 && shown.height >= 200, `displayed ${shown.width}x${shown.height}, canvas ${d.width}x${d.height}`);
      else assert.ok(shown.width >= 320 && shown.height >= 200, `displayed ${shown.width}x${shown.height}`);
      const two = await c.must("c64_graphics", { op: "capture_frame", count: 2, format: "png" }, { timeoutMs: 60000 });
      assert.equal(two.images.length, 2);
      const px = await c.must("c64_graphics", { op: "capture_frame", count: 1, includePixels: true }, { timeoutMs: 60000 });
      // The text is an excerpt; the complete payload is in the structured data, which the harness asks for.
      assert.ok(JSON.stringify(px.val).length > 100000, "pixel payload missing");
    },
  },
  "c64_graphics.capture_sequence": {
    async run(c) {
      const out = path.join(c.work, "seq");
      const r = await c.must("c64_graphics", { op: "capture_sequence", frames: 3, outputDir: out, contactSheet: true, gif: true, overwrite: true }, { timeoutMs: 120000 });
      const files = fs.readdirSync(out);
      assert.equal(files.filter((f) => /^frame.*\.png$/i.test(f) || /^\d+.*\.png$/.test(f)).length >= 3, true, `files: ${files}`);
      assert.ok(files.includes("sequence.json"), "sequence.json missing");
      assert.ok(files.some((f) => f.endsWith(".gif")), "gif missing");
      assert.ok(JSON.stringify(r.val).length > 20);
    },
  },
  "c64_graphics.compare_frames": {
    async run(c) {
      if (c.isU2) {
        // No frame capture on the U2: compare two host files (golden against itself, then against a changed copy).
        const g = picture(c, "g.png"), g2 = path.join(c.work, "g2.png");
        fs.writeFileSync(g2, makePng(64, 64, (x, y) => [x < 32 ? 0 : 255, y < 32 ? 255 : 0, (x + y) % 2 ? 255 : 0]));
        const same = await c.must("c64_graphics", { op: "compare_frames", goldenPath: g, framePath: g, tolerance: 0 });
        assert.match(JSON.stringify(same.val), /"pass":\s*true|"changedPixels":\s*0/);
        const diff = await c.must("c64_graphics", { op: "compare_frames", goldenPath: g, framePath: g2, tolerance: 0 });
        assert.match(JSON.stringify(diff.val), /"pass":\s*false/);
        assert.ok(diff.val.changedPixels > 1000, "changed pixel count");
        return;
      }
      const cap = await c.must("c64_graphics", { op: "capture_frame", format: "png" }, { timeoutMs: 60000 });
      const golden = path.join(c.work, "golden.png");
      fs.writeFileSync(golden, Buffer.from(cap.images[0].data, "base64"));
      const same = await c.must("c64_graphics", { op: "compare_frames", goldenPath: golden, capture: true, tolerance: 100 }, { timeoutMs: 60000 });
      assert.match(JSON.stringify(same.val), /"(match|matches|equal|passed)":\s*true|changedPixels":\s*0/i, JSON.stringify(same.val).slice(0, 300));
      await c.must("c64_graphics", { op: "render_petscii_text", text: "CHANGED", borderColor: 4, backgroundColor: 2 });
      await sleep(500);
      const diff = await c.must("c64_graphics", { op: "compare_frames", goldenPath: golden, capture: true, tolerance: 0 }, { timeoutMs: 60000 });
      assert.doesNotMatch(JSON.stringify(diff.val), /changedPixels":\s*0\b/, "a changed screen compared equal");
    },
  },
  "c64_graphics.record": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      const out = path.join(c.work, "rec.gif");
      await c.must("c64_graphics", { op: "record", durationMs: 1500, fps: 5, outputPath: out, overwrite: true }, { timeoutMs: 120000 });
      const g = gifInfo(fs.readFileSync(out));
      assert.ok(g.width >= 160 && g.height >= 100, `GIF ${g.width}x${g.height}`);
    },
  },
  "c64_graphics.convert_sprites": {
    async run(c) {
      const img = path.join(c.work, "sheet.png");
      fs.writeFileSync(img, makePng(48, 21, (x, y) => ((x * 3 + y) % 7 < 3 ? [255, 255, 255] : [0, 0, 0])));
      const out = path.join(c.work, "spr");
      const r = await c.must("c64_graphics", { op: "convert_sprites", inputPath: img, outputDir: out, name: "hil", mode: "hires", overwrite: true });
      const files = fs.readdirSync(out);
      assert.ok(files.some((f) => f.endsWith(".bin")), `files: ${files}`);
      const bin = fs.readFileSync(path.join(out, files.find((f) => f.endsWith(".bin"))));
      assert.equal(bin.length % 64, 0, "sprite data is a multiple of 64 bytes");
      assert.ok(files.some((f) => f.endsWith(".png")), "preview png");
      assert.ok(JSON.stringify(r.val).length > 20);
    },
  },
  "c64_graphics.convert_font": {
    async run(c) {
      const img = path.join(c.work, "font.png");
      fs.writeFileSync(img, makePng(128, 16, (x, y) => (((x >> 3) + (y >> 3)) % 2 === 0 && (x + y) % 3 ? [255, 255, 255] : [0, 0, 0])));
      const out = path.join(c.work, "font");
      await c.must("c64_graphics", { op: "convert_font", inputPath: img, outputDir: out, name: "hilfont", overwrite: true });
      const bin = fs.readdirSync(out).find((f) => f.endsWith(".bin"));
      assert.ok(bin, `files: ${fs.readdirSync(out)}`);
      assert.equal(fs.statSync(path.join(out, bin)).size % 8, 0, "charset is a multiple of 8 bytes");
    },
  },
  "c64_graphics.convert_tiles": {
    async run(c) {
      const img = path.join(c.work, "tiles.png");
      fs.writeFileSync(img, makePng(64, 32, (x, y) => (((x >> 3) % 2) ^ ((y >> 3) % 2) ? [255, 255, 255] : [0, 0, 0])));
      const out = path.join(c.work, "tiles");
      const r = await c.must("c64_graphics", { op: "convert_tiles", inputPath: img, outputDir: out, name: "hiltiles", colorMode: "char", overwrite: true });
      const files = fs.readdirSync(out);
      assert.ok(files.length >= 2, `files: ${files}`);
      assert.match(JSON.stringify(r.val), /char/i);
    },
  },
  "c64_graphics.import": {
    async run(c) {
      // Koala file produced by render_bitmap -> import reads it back into the asset model.
      const koa = path.join(c.work, "imp.koa");
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: picture(c, "imp.png"), format: "multicolor", outputPath: koa, display: false, overwrite: true });
      const out = path.join(c.work, "imp");
      const r = await c.must("c64_graphics", { op: "import", inputPath: koa, outputDir: out, name: "hilimp", overwrite: true });
      assert.ok(fs.readdirSync(out).length >= 1, "no output files");
      assert.ok(JSON.stringify(r.val).length > 20);
      // A wrong-version editor file names its version in the error.
      const bad = path.join(c.work, "bad.spd");
      fs.writeFileSync(bad, Buffer.from("SPD\x09garbage"));
      const e = await c.call("c64_graphics", { op: "import", inputPath: bad, outputDir: out, name: "bad", overwrite: true });
      assert.ok(!e.ok, "a bad SpritePad file was accepted");
    },
  },
};
