// Arguments that change behaviour: graphics operations.
import fs from "node:fs";
import path from "node:path";
import { assert, makePng, pngInfo, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);
const hexOf = (v) => String(v.hexData ?? "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
const rdb = async (c, a, n = 1) => Buffer.from(hexOf((await c.must("c64_memory", { op: "read", address: a, length: n })).val), "hex");
const sha = (f) => fs.readFileSync(f).toString("hex");

export default {
  "(args) graphics conversions: colours, cells, editors, dither, aspect, padding": {
    skip: { hw: "offline conversions, exercised once on VICE" },
    timeoutMs: 180000,
    async run(c) {
      const dir = path.join(c.work, "gconv");
      fs.mkdirSync(dir, { recursive: true });
      const sheet = path.join(dir, "sheet.png");
      fs.writeFileSync(sheet, makePng(48, 21, (x, y) => ((x * 3 + y) % 7 < 3 ? [255, 255, 255] : [0, 0, 0])));
      const bins = (d) => fs.readdirSync(d).filter((f) => /\.(bin|spd|spm|ctm)$/i.test(f));
      const run = (extra, out) => c.must("c64_graphics", { op: "convert_sprites", inputPath: sheet, outputDir: path.join(dir, out), name: "s", mode: "hires", overwrite: true, ...extra });
      // convert_sprites: editor writes the editor file; cell size changes the sprite count; overlay and sharedColors are accepted for multicolour.
      await run({ editor: "spd" }, "spd");
      assert.ok(fs.readdirSync(path.join(dir, "spd")).some((f) => f.endsWith(".spd")), "editor spd wrote no .spd");
      await run({ editor: "spm" }, "spm");
      assert.ok(fs.readdirSync(path.join(dir, "spm")).some((f) => f.endsWith(".spm")), "editor spm wrote no .spm");
      await run({ cellWidth: 24, cellHeight: 21 }, "cell24");
      const one = fs.statSync(path.join(dir, "cell24", bins(path.join(dir, "cell24")).find((f) => f.endsWith(".bin")))).size;
      await run({ cellWidth: 12, cellHeight: 21 }, "cell12");
      const four = fs.statSync(path.join(dir, "cell12", bins(path.join(dir, "cell12")).find((f) => f.endsWith(".bin")))).size;
      assert.ok(four > one, `a narrower cell should give more sprites (${one} bytes vs ${four})`);
      const mc = await c.must("c64_graphics", { op: "convert_sprites", inputPath: sheet, outputDir: path.join(dir, "mc"), name: "s", mode: "multicolor", sharedColors: [1, 2], overlay: true, overwrite: true });
      assert.ok(J(mc.val).length > 30);
      // convert_tiles: editor ctm and tile size.
      const tiles = path.join(dir, "tiles.png");
      fs.writeFileSync(tiles, makePng(64, 32, (x, y) => (((x >> 3) % 2) ^ ((y >> 3) % 2) ? [255, 255, 255] : [0, 0, 0])));
      await c.must("c64_graphics", { op: "convert_tiles", inputPath: tiles, outputDir: path.join(dir, "ctm"), name: "t", colorMode: "char", editor: "ctm", tileWidth: 16, tileHeight: 16, overwrite: true });
      assert.ok(fs.readdirSync(path.join(dir, "ctm")).some((f) => f.endsWith(".ctm")), "editor ctm wrote no .ctm");
      // convert_font: background colour changes the glyph data's paper handling.
      const font = path.join(dir, "font.png");
      fs.writeFileSync(font, makePng(128, 16, (x, y) => (((x >> 3) + (y >> 3)) % 2 === 0 && (x + y) % 3 ? [255, 255, 255] : [0, 0, 0])));
      const f0 = path.join(dir, "f0"), f1 = path.join(dir, "f1");
      await c.must("c64_graphics", { op: "convert_font", inputPath: font, outputDir: f0, name: "f", background: "0", overwrite: true });
      await c.must("c64_graphics", { op: "convert_font", inputPath: font, outputDir: f1, name: "f", background: "1", overwrite: true });
      const fb = (d) => path.join(d, fs.readdirSync(d).find((f) => f.endsWith(".bin")));
      assert.notEqual(sha(fb(f0)), sha(fb(f1)), "background 0 and 1 gave the same charset");
      // convert_upic: padColor changes the padding of a picture that does not fill the screen.
      const small = path.join(dir, "small.png");
      fs.writeFileSync(small, makePng(100, 60, (x, y) => [(x * 2) & 255, (y * 4) & 255, 90]));
      const u = async (pad, out) => { await c.must("c64_graphics", { op: "convert_upic", inputPath: small, outputDir: path.join(dir, out), name: "u", padColor: pad, overwrite: true }); return sha(path.join(dir, out, fs.readdirSync(path.join(dir, out)).find((f) => f.endsWith(".upic")))); };
      assert.notEqual(await u(0, "u0"), await u(5, "u5"), "padColor did not change the Upic file");
      // render_bitmap: dither modes and aspect differ; colours are written to the file header or registers (display false: file only).
      const pic = path.join(dir, "pic.png");
      fs.writeFileSync(pic, makePng(80, 40, (x, y) => [(x * 3) & 255, (y * 6) & 255, ((x + y) * 2) & 255]));
      const koa = {};
      for (const d of ["none", "ordered", "diffusion"]) {
        const o = path.join(dir, `d-${d}.koa`);
        await c.must("c64_graphics", { op: "render_bitmap", imagePath: pic, format: "multicolor", dither: d, outputPath: o, display: false, overwrite: true });
        koa[d] = sha(o);
      }
      assert.ok(new Set(Object.values(koa)).size >= 2, "the three dither modes all gave the same picture");
      const fit = path.join(dir, "fit.koa"), fill = path.join(dir, "fill.koa");
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: pic, format: "multicolor", preserveAspect: true, backgroundColor: 6, outputPath: fit, display: false, overwrite: true });
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: pic, format: "multicolor", preserveAspect: false, outputPath: fill, display: false, overwrite: true });
      assert.notEqual(sha(fit), sha(fill), "preserveAspect made no difference for a 2:1 picture");
    },
  },
  "(args) graphics on the machine: border and background colours, sprite options, PETSCII art options, capture encoding, frame mask": {
    needsRunner: true,
    timeoutMs: 240000,
    async run(c) {
      const dir = path.join(c.work, "gmach");
      fs.mkdirSync(dir, { recursive: true });
      const pic = path.join(dir, "pic.png");
      fs.writeFileSync(pic, makePng(64, 64, (x, y) => [x < 32 ? 255 : 0, y < 32 ? 255 : 0, (x + y) % 2 ? 255 : 0]));
      // render_bitmap border/background colour registers.
      await c.must("c64_graphics", { op: "render_bitmap", imagePath: pic, format: "multicolor", borderColor: 3, backgroundColor: 9, preserveAspect: true, dither: "ordered" });
      const v = await rdb(c, "$D020", 2);
      assert.equal(v[0] & 15, 3, "border colour"); assert.equal(v[1] & 15, 9, "background colour");
      // render_sprite: multicolour sets the sprite's $D01C bit; dataAddress places the data.
      const sprite = Array.from({ length: 63 }, (_, i) => (i % 3 === 1 ? 0x1b : 0x00));
      await c.must("c64_graphics", { op: "render_sprite", sprite, index: 2, x: 80, y: 90, color: 5, multicolour: true, dataAddress: 0x3000 });
      const regs = await rdb(c, "$D000", 0x30);
      assert.ok(regs[0x1c] & 4, "multicolour bit for sprite 2");
      const ptr = (await rdb(c, "$07FA", 1))[0];
      assert.equal(ptr, 0x3000 / 64, "sprite pointer for dataAddress $3000");
      assert.deepEqual([...(await rdb(c, "$3000", 63))], sprite);
      await c.must("c64_graphics", { op: "render_sprite", sprite, index: 2, x: 80, y: 90, color: 5, multicolour: false });
      assert.equal((await rdb(c, "$D01C", 1))[0] & 4, 0, "multicolour bit cleared");
      // render_petscii_art: prompt, size limits, colours, explicit bitmap.
      const art = await c.must("c64_graphics", { op: "render_petscii_art", prompt: "a small house", maxWidth: 80, maxHeight: 40, borderColor: 2, backgroundColor: 0, foregroundColor: 7, dryRun: true });
      assert.ok(J(art.val).length > 50);
      const px = Array.from({ length: 16 * 8 }, (_, i) => ((i % 16) + Math.floor(i / 16)) % 2);
      await c.must("c64_graphics", { op: "render_petscii_art", bitmap: { width: 16, height: 8, pixels: px }, borderColor: 4, backgroundColor: 0, foregroundColor: 1, dryRun: false });
      await sleep(1500);
      const col = await rdb(c, "$D020", 2);
      assert.equal(col[0] & 15, 4, "PETSCII art border colour"); assert.equal(col[1] & 15, 0, "PETSCII art background colour");
      // capture_frame encoding hex (not on U2: no capture).
      if (!c.isU2) {
        const hexed = await c.must("c64_graphics", { op: "capture_frame", count: 1, includePixels: true, encoding: "hex" }, { timeoutMs: 60000 });
        assert.equal(hexed.data.frames[0].pixels.encoding, "hex");
        assert.match(hexed.text, /[0-9a-f]{2000}/i, "no hex pixel data");
        // compare_frames maskPath: a mask that hides the changed area makes two different captures compare equal.
        const a = await c.must("c64_graphics", { op: "capture_frame", format: "png" }, { timeoutMs: 60000 });
        const golden = path.join(dir, "g.png");
        fs.writeFileSync(golden, Buffer.from(a.images[0].data, "base64"));
        const { width, height } = pngInfo(fs.readFileSync(golden));
        await c.must("c64_graphics", { op: "render_petscii_text", text: "MASKED", borderColor: 6, backgroundColor: 2 });
        await c.must("c64_memory", { op: "wait_for_text", pattern: "MASKED", timeoutMs: 8000 });
        const maskAll = path.join(dir, "mask-all.png"), maskNone = path.join(dir, "mask-none.png");
        fs.writeFileSync(maskAll, makePng(width, height, () => [255, 255, 255]));
        fs.writeFileSync(maskNone, makePng(width, height, () => [0, 0, 0]));
        const hidden = (await c.must("c64_graphics", { op: "compare_frames", goldenPath: golden, capture: true, maskPath: maskAll, tolerance: 0 }, { timeoutMs: 60000 })).val;
        assert.equal(hidden.changedPixels, 0, "a fully white mask must ignore every difference");
        const shown = (await c.must("c64_graphics", { op: "compare_frames", goldenPath: golden, capture: true, maskPath: maskNone, tolerance: 0 }, { timeoutMs: 60000 })).val;
        assert.ok(shown.changedPixels > 1000, "a black mask must compare every pixel");
      }
    },
  },
  "(args) analyze_motion sprites": {
    async run(c) {
      // A white 12x18 block moves 8 pixels per frame over blue; the sprite box follows it in frames 0-2 and misses it in frame 3.
      const dir = path.join(c.work, "motion2");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const frame = (x0) => makePng(64, 40, (x, y) => (x >= x0 && x < x0 + 12 && y >= 10 && y < 28 ? [255, 255, 255] : [0, 0, 170]));
      const xs = [4, 12, 20, 50];
      const files = xs.map((x, i) => { const f = `frame_${String(i).padStart(4, "0")}.png`; fs.writeFileSync(path.join(dir, f), frame(x)); return f; });
      fs.writeFileSync(path.join(dir, "sequence.json"), JSON.stringify({ version: 1, backend: "vice", source: "emulator", width: 64, height: 40, frameCount: 4, files, frameNumbers: [null, null, null, null], framesMissingInStream: null, streamGaps: [], incompleteFrames: [] }));
      const r = (await c.must("c64_graphics", { op: "analyze_motion", sequenceDir: dir, sprites: [[0, 8, 40, 22, 1]], detail: true })).val;
      assert.ok(J(r).length > 100);
      assert.deepEqual(r.sprites[0].visible, [true, true, true, false]);
      assert.deepEqual(r.sprites[0].hiddenFrames, [3]);
    },
  },
};
