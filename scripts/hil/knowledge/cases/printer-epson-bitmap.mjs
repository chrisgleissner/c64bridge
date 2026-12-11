// Epson FX-80 graphics of the Ultimate printer emulation (data/printer/printer-epson-bitmap.md). A C64 program sends the
// bytes to device 4; the page PNG is read back with ink density Low (one dot is one pixel). Page geometry: 240 x 216 dpi, so
// a dot column of 60 dpi is 4 pixels, 120 dpi 2, 240 dpi 1, 80 dpi 3, 72 dpi 3.33, 90 dpi 2.67; a dot row is 1/72 inch = 3 pixels.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { ESC, FF, LF, bounds, inkColumns, inkRows, gzipJson, recordingSession, withPrinter } from "../printer.mjs";

const E = "Epson FX-80/JX-80";
const j = (x) => JSON.stringify(x);
const diffs = (xs) => xs.slice(1).map((x, i) => x - xs[i]);
const rowsOf = (dots, x) => dots.filter(([px]) => px === x).map(([, y]) => y).sort((a, b) => a - b);

export async function runChecks(ctx, sess) {
  const ck = (ids, key, ok, detail) => ctx.check(`${[].concat(ids).join(" ")} ${key}`, ok, detail, ids);
  const job = async (name, bytes) => {
    const r = await sess.job(bytes, { emulation: E });
    const d = r.pages[0]?.dots ?? [];
    ctx.observe(name, { pages: r.pages.length, dots: d.length, bounds: bounds(d) });
    return d;
  };
  const top = [0x80, 0x80, 0x80, 0x80, 0x80, 0x80];

  // Column pitch per command (PRN-091 to PRN-095)
  const pitch = async (name, head) => diffs(inkColumns(await job(name, [ESC, ...head, FF])));
  const modes = [
    ["PRN-091", "ESC K: normal density, 60 dpi = 4 pixels", [0x4b, 6, 0, ...top], [4, 4, 4, 4, 4]],
    ["PRN-092", "ESC L: double density, 120 dpi = 2 pixels", [0x4c, 6, 0, ...top], [2, 2, 2, 2, 2]],
    ["PRN-093", "ESC Y: 120 dpi = 2 pixels (the same spacing as ESC L)", [0x59, 6, 0, ...top], [2, 2, 2, 2, 2]],
    ["PRN-094", "ESC Z: quadruple density, 240 dpi = 1 pixel", [0x5a, 6, 0, ...top], [1, 1, 1, 1, 1]],
  ];
  for (const [id, what, head, want] of modes) {
    const got = await pitch(what, head);
    ck(id, `${what}: columns are ${want[0]} pixels apart`, j(got) === j(want), j(got));
  }
  const star = [[0, [4, 4, 4, 4, 4], "60 dpi"], [1, [2, 2, 2, 2, 2], "120 dpi"], [2, [2, 2, 2, 2, 2], "120 dpi high speed"], [3, [1, 1, 1, 1, 1], "240 dpi"], [4, [3, 3, 3, 3, 3], "80 dpi"], [5, [3, 4, 3, 3, 4], "72 dpi (3, 4, 3 pixels in turn)"], [6, [3, 2, 3, 3, 2], "90 dpi (3, 2, 3 pixels in turn)"]];
  for (const [d, want, name] of star) {
    const got = await pitch(`ESC * ${d}`, [0x2a, d, 6, 0, ...top]);
    ck("PRN-095", `ESC * ${d}: ${name}: column steps ${j(want)}`, j(got) === j(want), j(got));
  }

  // ESC Y and ESC Z of an FX-80 print no two adjacent dots in a row; the emulation prints every dot of the data
  for (const [id, cmd, step] of [["PRN-093", 0x59, 2], ["PRN-094", 0x5a, 1]]) {
    const full = await job(`ESC ${String.fromCharCode(cmd)} with four full columns`, [ESC, cmd, 4, 0, 0xff, 0xff, 0xff, 0xff, FF]);
    ck(id, `ESC ${String.fromCharCode(cmd)}: four columns of 8 dots are printed in full (32 dots, adjacent dots in a row included), ${step} pixels apart`, full.length === 32 && j(diffs(inkColumns(full))) === j([step, step, step]), `${full.length} dots, columns ${j(inkColumns(full))}`);
  }

  // Data format (PRN-090): MSB on top, one byte per column, n + 256 m columns
  const bits = [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01];
  const diag = await job("ESC K 8 0, one bit per column", [ESC, 0x4b, 8, 0, ...bits, FF]);
  ck("PRN-090", "one byte per column, 8 dots, MSB on top: byte 128 >> i has its dot in row i (3 pixels per row)", bits.every((_, c) => j(rowsOf(diag, 4 * c)) === j([3 * c])), j(bits.map((_, c) => rowsOf(diag, 4 * c))));
  const exact = await job("ESC K 2 0 with 2 columns, then H", [ESC, 0x4b, 2, 0, 0x80, 0x80, 0x48, FF]);
  ck("PRN-090", "n + 256 m is the exact number of data bytes: after 2 columns the next byte prints as text (the H glyph starts at pixel 8)", inkColumns(exact).slice(0, 2).join() === "0,4" && Math.max(...inkColumns(exact)) === 8 + 16, `columns ${j(inkColumns(exact))}`);
  const big = await job("ESC K 1 1 with 257 columns", [ESC, 0x4b, 1, 1, ...Array(257).fill(0x80), FF]);
  ck(["PRN-042", "PRN-090"], "ESC K n=1 m=1 takes n + 256 m = 257 columns", inkColumns(big).length === 257 && Math.max(...inkColumns(big)) === 4 * 256, `${inkColumns(big).length} columns`);

  // 8-dot rows (PRN-055): ESC A 8 sets 8/72 inch = 24 pixels, so two graphics lines tile
  const tile = await job("ESC A 8, two graphics lines", [ESC, 0x41, 8, ESC, 0x4b, 1, 0, 0xff, LF, ESC, 0x4b, 1, 0, 0xff, FF]);
  const ys = inkRows(tile);
  ck("PRN-055", "8 dots per byte; with ESC A 8 two graphics lines tile: dot rows 3 pixels apart from 0 to 45", ys.length === 16 && ys.every((y, i) => y === 3 * i), j(ys));

  // 9-pin strips (PRN-096)
  const strip = async (d) => job(`ESC ^ ${d}`, [ESC, 0x5e, d, 4, 0, 0x80, 0x00, 0x00, 0x01, FF]);
  const s0 = await strip(0), s1 = await strip(1);
  ck("PRN-096", "ESC ^ 0 is single density (4 pixels per column), ESC ^ 1 double density (2 pixels)", j(inkColumns(s0)) === j([0, 4]) && j(inkColumns(s1)) === j([0, 2]), `${j(inkColumns(s0))} / ${j(inkColumns(s1))}`);
  ck("PRN-096", "2 bytes per column: b1 gives the top 8 pins, a non-zero b2 the 9th pin (row 8, 24 pixels)", j(rowsOf(s0, 0)) === j([0]) && j(rowsOf(s0, 4)) === j([24]), `${j(rowsOf(s0, 0))} / ${j(rowsOf(s0, 4))}`);
  const half = await job("ESC ^ 0 2 0, one column then H", [ESC, 0x5e, 0, 2, 0, 0x80, 0x00, 0x48, FF]);
  ck("PRN-096", "n + 256 m counts bytes: n=2 is one column, the next byte prints as text", inkColumns(half)[0] === 0 && Math.max(...inkColumns(half)) === 4 + 16, `columns ${j(inkColumns(half))}`);
}

const CASE = {
  assertions: ["A:PRN-042", "A:PRN-055", "A:PRN-090", "A:PRN-091", "A:PRN-092", "A:PRN-093", "A:PRN-094", "A:PRN-095", "A:PRN-096"],
  targets: ["u64", "u2", "c64u"],
  description: "Epson FX-80 graphics: ESC K, L, Y, Z, *, ^ column pitch, bit order, byte count, 8-dot lines",
  timeoutMs: 900000,
  async run(ctx) {
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), async (sess) => {
      const rec = recordingSession(sess);
      try { await runChecks(ctx, rec); } finally {
        const dir = ctx.recordFixtures === false ? ctx.artifactDir : path.join(REPO, "test/fixtures/knowledge/printer");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `epson-bitmap-${ctx.target}.json.gz`), gzipJson({ target: ctx.target, firmware: ctx.info.firmware_version, build: ctx.info.git_commit_hash, calls: rec.calls }));
      }
    });
  },
};
export default CASE;
