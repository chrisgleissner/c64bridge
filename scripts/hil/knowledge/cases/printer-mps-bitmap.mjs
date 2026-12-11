// Commodore MPS bit image mode of the Ultimate printer emulation (data/printer/printer-commodore-bitmap.md, the graphics
// rows of printer-spec.md). A C64 program sends the bytes to device 4; the page PNG is read back with ink density Low (one
// dot is one pixel). Geometry from the dpi of the page (240 x 216): a bit image column is 60 dpi = 4 pixels, a dot row is
// 1/72 inch = 3 pixels, a line of 7 dots is 21 pixels, 8 inches = 1920 pixels = 480 columns.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { ESC, FF, CR, LF, bounds, inkColumns, inkRows, sameDots, gzipJson, recordingSession, withPrinter } from "../printer.mjs";

const BIM = 8, EXIT = 15, REPEAT = 26;
const j = (x) => JSON.stringify(x);
const rowsOf = (dots, x) => dots.filter(([px]) => px === x).map(([, y]) => y).sort((a, b) => a - b);
const cols = (dots) => inkColumns(dots).filter((x) => x % 4 === 0);

export async function runChecks(ctx, sess) {
  const ck = (ids, key, ok, detail) => ctx.check(`${[].concat(ids).join(" ")} ${key}`, ok, detail, ids);
  const job = async (name, bytes, opt) => {
    const r = await sess.job(bytes, opt);
    const d = r.pages[0]?.dots ?? [];
    ctx.observe(name, { pages: r.pages.length, dots: d.length, bounds: bounds(d) });
    return d;
  };

  // One byte per bit: the byte 128 + 2^i has its dot in row i (LSB on top), 3 pixels per row, and each column is 4 pixels wide.
  const bits = [0x81, 0x82, 0x84, 0x88, 0x90, 0xa0, 0xc0];
  const diag = await job("bit image, one bit per column", [BIM, ...bits, EXIT, FF]);
  const diagOk = bits.every((_, c) => j(rowsOf(diag, 4 * c)) === j([3 * c]));
  ck(["PRN-032", "PRN-035", "PRN-069"], "bit i of a data byte (bit 7 = 1) prints a dot in row i from the top, rows 3 pixels apart (LSB on top)", diagOk, j(bits.map((_, c) => rowsOf(diag, 4 * c))));
  ck(["PRN-054", "PRN-069"], "the columns are 4 pixels apart (60 dpi) and each column prints two dots 2 pixels apart", j(cols(diag)) === j(bits.map((_, c) => 4 * c)) && bits.every((_, c) => rowsOf(diag, 4 * c + 2).length === 1), `columns ${j(inkColumns(diag))}`);
  const nobit7 = await job("bit 7 alone", [BIM, 0x80, 0x81, EXIT, FF]);
  ck(["PRN-035", "PRN-069"], "bit 7 is the data flag, not a dot: 128 prints an empty column (7 dot rows, bits 0 to 6)", j(inkRows(nobit7)) === j([0]) && cols(nobit7).join() === "4", `rows ${inkRows(nobit7)}, columns ${cols(nobit7)}`);

  const plain = await job("data bytes without CHR$(8)", [0x81, 0x82, 0x84, FF], { pages: 0, settleMs: 4000, timeoutMs: 4000 });
  ck(["PRN-070", "PRN-067"], "without CHR$(8) the same bytes are no columns (no dots)", plain.length === 0, `${plain.length} dots`);

  // Line advance in bit image mode (PRN-036, PRN-054, PRN-076)
  const two = await job("two bit image lines", [BIM, 0xff, CR, 0xff, EXIT, FF]);
  ck(["PRN-036", "PRN-054"], "CR in bit image mode advances 7 dot rows (21 pixels = 7/72 inch)", j(rowsOf(two, 0)) === j([0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36, 39]), j(rowsOf(two, 0)));
  const tile = await job("three tiled bit image lines", [BIM, 0xff, 0xff, CR, 0xff, 0xff, CR, 0xff, 0xff, EXIT, FF]);
  const ys = inkRows(tile);
  ck("PRN-076", "three rows of the same columns separated by CR tile without a gap: dot rows 3 pixels apart from 0 to 60", ys.length === 21 && ys.every((y, i) => y === 3 * i), j(ys));

  // The Epson halves of PRN-035, PRN-036 and PRN-046: 8 dots per byte, MSB on top, ESC A 8 for 8-dot rows
  const E = "Epson FX-80/JX-80";
  const ebits = [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01];
  const ediag = await job("Epson ESC K, one bit per column", [ESC, 0x4b, 8, 0, ...ebits, FF], { emulation: E });
  ck(["PRN-035", "PRN-046"], "Epson: 8 bits per byte, MSB on top: byte 128 >> i has its dot in row i", ebits.every((_, c) => j(rowsOf(ediag, 4 * c)) === j([3 * c])), j(ebits.map((_, c) => rowsOf(ediag, 4 * c))));
  const e8 = await job("Epson ESC K 0xFF", [ESC, 0x4b, 1, 0, 0xff, FF], { emulation: E });
  const m7 = await job("MPS bit image 0xFF", [BIM, 0xff, EXIT, FF]);
  ck("PRN-046", "MPS prints 7 dots per column (rows 0 to 18), Epson 8 dots (rows 0 to 21)", j(rowsOf(m7, 0)) === j([0, 3, 6, 9, 12, 15, 18]) && j(rowsOf(e8, 0)) === j([0, 3, 6, 9, 12, 15, 18, 21]), `${j(rowsOf(m7, 0))} / ${j(rowsOf(e8, 0))}`);
  const etile = await job("Epson ESC A 8, two graphics lines", [ESC, 0x41, 8, ESC, 0x4b, 1, 0, 0xff, LF, ESC, 0x4b, 1, 0, 0xff, FF], { emulation: E });
  ck("PRN-036", "Epson: ESC A 8 sets 24 pixels (8 dot rows) between graphics lines: dot rows 3 pixels apart from 0 to 45", inkRows(etile).length === 16 && inkRows(etile).every((y, i) => y === 3 * i), j(inkRows(etile)));

  // Repeat (PRN-033, PRN-041, PRN-051, PRN-071, PRN-075)
  const rep = await job("repeat 5 times", [BIM, REPEAT, 5, 0xc1, EXIT, FF]);
  ck(["PRN-033", "PRN-051", "PRN-071"], "CHR$(26);CHR$(5);byte prints the byte in 5 columns, 4 pixels apart", j(cols(rep)) === j([0, 4, 8, 12, 16]) && j(rowsOf(rep, 0)) === j([0, 18]), `${j(cols(rep))} rows ${j(rowsOf(rep, 0))}`);
  const rep0 = await job("repeat 0 times", [BIM, REPEAT, 0, 0xc1, EXIT, FF]);
  ck("PRN-071", "a repeat count of 0 prints 256 columns", cols(rep0).length === 256 && Math.max(...cols(rep0)) === 4 * 255, `${cols(rep0).length} columns`);
  const rep7 = await job("repeat with bit 7 clear", [BIM, REPEAT, 3, 0x41, EXIT, FF]);
  const rep8 = await job("repeat with bit 7 set", [BIM, REPEAT, 3, 0xc1, EXIT, FF]);
  ck(["PRN-041", "PRN-071", "PRN-075"], "the repeated byte is masked with $7F: 65 and 193 print the same dots", rep7.length > 0 && sameDots(rep7, rep8), `${rep7.length} and ${rep8.length} dots`);

  // Exit (PRN-034, PRN-051, PRN-059 is in printer-mps-text)
  const exit = await job("exit bit image mode", [BIM, 0x81, EXIT, 0x81, FF]);
  ck(["PRN-034", "PRN-051", "PRN-067"], "CHR$(15) leaves bit image mode: a data byte after it prints nothing", cols(exit).join() === "0" && exit.length === 2, `${exit.length} dots, columns ${cols(exit)}`);

  // Position by dots in bit image mode (PRN-072)
  const at = await job("ESC 16 HP LP in bit image mode", [BIM, ESC, 16, 0, 100, 0xc1, EXIT, FF]);
  ck("PRN-072", "ESC CHR$(16) HP LP moves the head to dot HP*256+LP (100 -> 400 pixels)", cols(at).join() === "400", `columns ${cols(at)}`);
  const left = await job("position left of the head", [BIM, 0xc1, 0xc1, 0xc1, ESC, 16, 0, 1, 0xc1, EXIT, FF]);
  ck("PRN-072", "a position at or left of the head is ignored (the next column follows the head)", j(cols(left)) === j([0, 4, 8, 12]), `columns ${cols(left)}`);
  const far = await job("position at 480", [BIM, ESC, 16, 1, 224, 0xc1, EXIT, FF]);
  ck("PRN-072", "a position of 480 or more is ignored", j(cols(far)) === j([0]), `columns ${cols(far)}`);
  const last = await job("position at 479", [BIM, ESC, 16, 1, 223, 0xc1, EXIT, FF]);
  ck("PRN-072", "dot 479 is valid (1916 pixels)", j(cols(last)) === j([1916]), `columns ${cols(last)}`);

  // Row longer than 480 columns (PRN-054, PRN-069, PRN-077)
  const long = await job("500 columns", [BIM, REPEAT, 0, 0xc1, REPEAT, 244, 0xc1, EXIT, FF]);
  const b = bounds(long);
  ck(["PRN-054", "PRN-069", "PRN-077"], "a row of 500 columns is cut off at the right edge: no dot beyond pixel 1920, all dots in the first line (no wrap, no line feed)", b && b.x1 <= 1920 && b.y1 <= 18 && Math.max(...cols(long)) === 1920 && cols(long).length === 481, `${j(b)}, ${cols(long).length} columns`);
}

const CASE = {
  assertions: ["A:PRN-032", "A:PRN-033", "A:PRN-034", "A:PRN-035", "A:PRN-036", "A:PRN-041", "A:PRN-046", "A:PRN-051", "A:PRN-054", "A:PRN-067", "A:PRN-069", "A:PRN-070", "A:PRN-071", "A:PRN-072", "A:PRN-075", "A:PRN-076", "A:PRN-077"],
  targets: ["u64", "u2", "c64u"],
  description: "Commodore MPS bit image mode: bit order, 60 dpi columns, 7-dot lines, repeat, exit, dot position and the right edge",
  timeoutMs: 600000,
  async run(ctx) {
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), async (sess) => {
      const rec = recordingSession(sess);
      try { await runChecks(ctx, rec); } finally {
        const dir = ctx.recordFixtures === false ? ctx.artifactDir : path.join(REPO, "test/fixtures/knowledge/printer");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `mps-bitmap-${ctx.target}.json.gz`), gzipJson({ target: ctx.target, firmware: ctx.info.firmware_version, build: ctx.info.git_commit_hash, calls: rec.calls }));
      }
    });
  },
};
export default CASE;
