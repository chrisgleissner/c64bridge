import zlib from "node:zlib";
import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { PAGE, TOKEN, basicPrg, bounds, bytesOf, cell, decodePng, glyphLefts, inkColumns, inkDots, inkRows, lineTops, sameDots, senderSource, shape, without } from "../scripts/hil/knowledge/printer.mjs";

const chunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, data, Buffer.alloc(4)]); // the decoder does not check the CRC
};
/** A 2-bit palette PNG (as the emulation writes) from rows of 0..3 samples, each row with the given filter type. */
function png2bit(rows, filters = []) {
  const width = rows[0].length;
  const stride = Math.ceil(width / 4);
  const packed = rows.map((r) => { const b = Buffer.alloc(stride); r.forEach((v, x) => { b[x >> 2] |= v << (6 - 2 * (x & 3)); }); return b; });
  const raw = [];
  packed.forEach((row, y) => {
    const f = filters[y] ?? 0, prev = y ? packed[y - 1] : Buffer.alloc(stride);
    raw.push(Buffer.from([f]));
    raw.push(Buffer.from(row.map((x, i) => (f === 1 ? x - (i ? row[i - 1] : 0) : f === 2 ? x - prev[i] : x) & 255)));
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(rows.length, 4); ihdr[8] = 2; ihdr[9] = 3;
  const plte = Buffer.from([255, 255, 255, 224, 224, 224, 160, 160, 160, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("PLTE", plte), chunk("IDAT", zlib.deflateSync(Buffer.concat(raw))), chunk("IEND", Buffer.alloc(0))]);
}

test("decodePng reads 2-bit palette pages with filters none, sub and up", () => {
  const rows = [[0, 1, 2, 3, 3], [3, 0, 0, 1, 2], [1, 1, 1, 1, 1]];
  const p = decodePng(png2bit(rows, [0, 1, 2]));
  assert.equal(p.width, 5);
  assert.equal(p.height, 3);
  assert.equal(p.bitDepth, 2);
  assert.deepEqual([...p.pixels], rows.flat());
  assert.deepEqual(p.palette[3], [0, 0, 0]);
});

test("decodePng refuses a truncated or foreign file", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all, not a png at all, not a png")), /not a PNG/);
  const good = png2bit([[0, 3]]);
  assert.throws(() => decodePng(good.subarray(0, good.length - 20)), /truncated|IEND/);
});

test("inkDots moves the origin to the printable area (32 pixels left, 5 lines of 36 pixels down) and keeps the level", () => {
  const w = 40, h = 200, pixels = new Uint32Array(w * h);
  pixels[(180 + 3) * w + 32 + 5] = 3;
  pixels[(180 + 4) * w + 32 + 6] = 1;
  assert.deepEqual(inkDots({ width: w, height: h, pixels }), [[5, 3, 3], [6, 4, 1]]);
  assert.deepEqual(inkDots({ width: w, height: h, pixels }, 0)[0].slice(0, 2), [5, 183 - 0 - 0]);
});

const glyph = (x0, y0) => [0, 4, 8, 12, 16].flatMap((dx) => [0, 3, 6].map((dy) => [x0 + dx, y0 + dy, 3]));

test("glyphLefts and lineTops find glyphs and lines; cell, shape, without and sameDots compare them", () => {
  const dots = [...glyph(0, 0), ...glyph(24, 0), ...glyph(0, 36)];
  assert.deepEqual(glyphLefts(dots, { y0: 0 }), [0, 24]);
  assert.deepEqual(glyphLefts(dots, { y0: 36 }), [0]);
  assert.deepEqual(lineTops(dots), [0, 36]);
  assert.equal(cell(dots, 1, 0).length, 15);
  assert.equal(shape(cell(dots, 1, 0)), shape(cell(dots, 0, 0)));
  assert.equal(without(dots, glyph(0, 0)).length, 30);
  assert.ok(sameDots(glyph(0, 0), glyph(0, 0)));
  assert.ok(!sameDots(glyph(0, 0), glyph(2, 0)));
  assert.ok(!sameDots(glyph(0, 0), glyph(0, 0).slice(1)));
  assert.deepEqual(bounds(glyph(24, 36)), { x0: 24, x1: 40, y0: 36, y1: 42 });
  assert.equal(bounds([]), null);
  assert.deepEqual(inkRows(glyph(0, 0)), [0, 3, 6]);
  assert.deepEqual(inkColumns(glyph(0, 0)), [0, 4, 8, 12, 16]);
});

test("the page constants are the 240 x 216 dpi geometry of the emulation", () => {
  assert.equal(PAGE.width / 240, 8.266666666666667);
  assert.equal(PAGE.printableWidth / PAGE.columnPitch, 80);
  assert.equal(PAGE.lineHeight, 216 / 6);
});

test("bytesOf flattens numbers and strings; basicPrg links its lines", () => {
  assert.deepEqual(bytesOf(1, "AB", [2, [3]]), [1, 65, 66, 2, 3]);
  const prg = basicPrg([[10, TOKEN.OPEN, "1,4"], [20, TOKEN.CLOSE, "1"]]);
  assert.deepEqual([...prg.subarray(0, 2)], [1, 8]);
  const next1 = prg.readUInt16LE(2);
  assert.equal(next1, 0x0801 + 4 + 4 + 1);
  assert.equal(prg.readUInt16LE(next1 - 0x0801 + 2), 0x0801 + 4 + 4 + 1 + 4 + 2 + 1);
  assert.equal(prg.readUInt16LE(4), 10);
});

test("senderSource assembles to a BASIC stub, the sender code and the data bytes at the end", async () => {
  const bytes = [0x41, 13, 12, 0xc1];
  const { prg, symbols } = await assemble(senderSource(bytes, { sa: 7, device: 4 }));
  assert.deepEqual([...prg.subarray(prg.length - bytes.length)], bytes);
  assert.equal(symbols.get("data"), 0x0801 + prg.length - 2 - bytes.length);
  // SETLFS with logical file 1, device 4 and secondary address 7
  const code = [...prg];
  const at = code.findIndex((_, i) => code.slice(i, i + 9).join() === [0xa9, 1, 0xa2, 4, 0xa0, 7, 0x20, 0xba, 0xff].join());
  assert.ok(at > 0, "SETLFS call");
});

test("differs: an empty page is never different, and shapes are compared relative to the top left corner", async () => {
  const { differs } = await import("../scripts/hil/knowledge/printer.mjs");
  const a = [[10, 10, 3], [12, 10, 3]];
  assert.equal(differs(a, []), false);
  assert.equal(differs([], a), false);
  assert.equal(differs(a, [[50, 70, 3], [52, 70, 3]]), false);
  assert.equal(differs(a, [[50, 70, 3], [53, 70, 3]]), true);
});
