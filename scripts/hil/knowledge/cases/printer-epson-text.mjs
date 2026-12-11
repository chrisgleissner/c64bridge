// Epson FX-80 (ESC/P) text controls of the Ultimate printer emulation (data/printer/printer-epson.md, printer-spec.md cheat
// sheet). A C64 program sends bytes to device 4 through the KERNAL; the page PNG is read back with ink density Low (one dot is
// one pixel). Geometry from the dpi of the page (240 x 216): 10 cpi = 24 pixels per character, 12 cpi = 20, 17.1 cpi = 14,
// 1/216 inch = 1 pixel vertically, 1/72 inch = 3 pixels, a dot row of a glyph is 3 pixels.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { CR, ESC, FF, LF, HT, bounds, glyphLefts, lineTops, sameDots, shape, gzipJson, recordingSession, withPrinter, without, differs } from "../printer.mjs";

const E = "Epson FX-80/JX-80";
const H = 0x48, VT = 11;
const j = (x) => JSON.stringify(x);
const mins = (dots, from) => Math.min(...dots.filter(([, y]) => y >= from).map(([, y]) => y));

export async function runChecks(ctx, sess) {
  const ck = (ids, key, ok, detail) => ctx.check(`${[].concat(ids).join(" ")} ${key}`, ok, detail, ids);
  const job = async (name, bytes) => {
    const r = await sess.job(bytes, { emulation: E });
    const d = r.pages[0]?.dots ?? [];
    ctx.observe(name, { pages: r.pages.length, dots: d.length, bounds: bounds(d) });
    return d;
  };
  const lefts = (d) => glyphLefts(d);
  const base = await job("H", [H, FF]);
  const hh = await job("H H", [H, H, FF]);

  // Reset (PRN-013, PRN-053, PRN-079): every mode set before ESC @ is gone
  const rst = await job("modes, ESC @, H H", [ESC, 0x45, ESC, 0x2d, 1, 14, ESC, 0x34, ESC, 0x4d, ESC, 0x6c, 3, ESC, 0x41, 12, ESC, 0x78, 1, ESC, 0x40, H, H, FF]);
  ck(["PRN-013", "PRN-053", "PRN-079"], "ESC @ after bold, underline, double width, italic, elite pitch, left margin 3, line spacing 12/72 and NLQ: the page equals plain H H", sameDots(rst, hh), `${rst.length} dots, expected ${hh.length}`);
  const rst2 = await job("modes, ESC @, H LF H", [ESC, 0x41, 12, ESC, 0x40, H, LF, H, FF]);
  ck(["PRN-013", "PRN-079"], "ESC @ restores the line spacing: the second line is 36 pixels down", mins(rst2, 19) === 36, `second line at ${mins(rst2, 19)}`);

  // Pitch (PRN-020, PRN-022, PRN-052, PRN-080)
  const elite = lefts(await job("ESC M H H", [ESC, 0x4d, H, H, FF]));
  ck(["PRN-020", "PRN-052", "PRN-080"], "ESC M: Elite, 12 cpi, 20 pixels per character", j(elite) === "[0,20]", j(elite));
  const pica = lefts(await job("ESC M ESC P H H", [ESC, 0x4d, ESC, 0x50, H, H, FF]));
  ck(["PRN-022", "PRN-052", "PRN-080"], "ESC P after ESC M: Pica, 10 cpi, 24 pixels per character", j(pica) === "[0,24]", j(pica));
  const cond = lefts(await job("SI H H", [15, H, H, FF]));
  ck(["PRN-021", "PRN-082"], "SI: condensed, 17.1 cpi, 14 pixels per character", j(cond) === "[0,14]", j(cond));
  const off = lefts(await job("SI DC2 H H", [15, 18, H, H, FF]));
  ck(["PRN-021", "PRN-082"], "DC2 ends condensed: back to 24 pixels per character", j(off) === "[0,24]", j(off));

  // Bold, italic, underline (PRN-023, 024, 025, 052, 083, 084, 085)
  const bold = await job("ESC E H", [ESC, 0x45, H, FF]);
  const boldOff = await job("ESC E ESC F H", [ESC, 0x45, ESC, 0x46, H, FF]);
  ck(["PRN-023", "PRN-052", "PRN-083"], "ESC E prints every dot twice (the second 2 pixels to the right): twice the dots, the plain glyph included; ESC F ends it", bold.length === 2 * base.length && without(base, bold).length === 0 && sameDots(boldOff, base), `${bold.length} bold, ${base.length} plain, ${boldOff.length} after ESC F`);
  const ital = await job("ESC 4 H", [ESC, 0x34, H, FF]);
  const italOff = await job("ESC 4 ESC 5 H", [ESC, 0x34, ESC, 0x35, H, FF]);
  ck(["PRN-024", "PRN-084"], "ESC 4 changes the glyph (italic); ESC 5 restores the plain glyph", differs(ital, base) && sameDots(italOff, base), `${ital.length} italic, ${base.length} plain`);
  const ul = await job("ESC - 1 H", [ESC, 0x2d, 1, H, FF]);
  const ulOff = await job("ESC - 1 ESC - 0 H", [ESC, 0x2d, 1, ESC, 0x2d, 0, H, FF]);
  const extra = without(ul, base);
  const rows = [...new Set(extra.map(([, y]) => y))];
  ck(["PRN-025", "PRN-053", "PRN-085"], "ESC - 1 adds ink in one row below the glyph, ESC - 0 ends it", sameDots(without(ul, extra), base) && rows.length === 1 && rows[0] > 18 && sameDots(ulOff, base), `extra rows ${j(rows)}, ${extra.length} dots; ${ulOff.length} dots after ESC - 0`);

  // Quality (PRN-086)
  const nlq = await job("ESC x 1 H", [ESC, 0x78, 1, H, FF]);
  const draft = await job("ESC x 1 ESC x 0 H", [ESC, 0x78, 1, ESC, 0x78, 0, H, FF]);
  ck("PRN-086", "ESC x 1 is accepted and changes the glyph (NLQ), the parameter byte prints nothing; ESC x 0 restores the draft glyph", differs(nlq, base) && lefts(nlq).length === 1 && sameDots(draft, base), `${nlq.length} NLQ dots, ${draft.length} after ESC x 0`);

  // Line spacing (PRN-027, PRN-053, PRN-087), distances from the first to the second line
  const adv = async (name, spacing) => mins(await job(name, [H, ...spacing, LF, H, FF]), 19);
  const spacings = [["ESC 0: 1/8 inch", [ESC, 0x30], 27], ["ESC 1: 7/72 inch", [ESC, 0x31], 21], ["ESC 2: 1/6 inch", [ESC, 0x32], 36], ["ESC 3 54: 54/216 inch", [ESC, 0x33, 54], 54], ["ESC A 18: 18/72 inch", [ESC, 0x41, 18], 54], ["ESC A 8: 8/72 inch", [ESC, 0x41, 8], 24]];
  for (const [name, bytes, px] of spacings) {
    const got = await adv(`H ${name} LF H`, bytes);
    ck(name.startsWith("ESC A") ? ["PRN-027", "PRN-053", "PRN-087"] : "PRN-087", `${name}: the next line is ${px} pixels down`, got === px, `${got}`);
  }

  // Margins (PRN-028, PRN-029, PRN-088)
  const lm = await job("ESC l 4 CR H LF H", [ESC, 0x6c, 4, CR, H, LF, H, ESC, 0x6c, 0, CR, FF]); // the final ESC l 0 CR restores the margin: the head returns to the left margin after FF and keeps that position into the next job
  ck(["PRN-028", "PRN-088"], "ESC l 4 (taking effect at the next CR or LF): both lines start at column 4 (96 pixels)", bounds(lm).x0 === 96 && lefts(lm).length === 1, `${j(bounds(lm))}`);
  const rm = await job("ESC Q 10 and 13 glyphs", [ESC, 0x51, 10, ...Array(13).fill(H), FF]);
  const lines = lineTops(rm);
  const first = glyphLefts(rm, { y0: 0, height: 36 }), second = glyphLefts(rm, { y0: 36, height: 36 });
  ck(["PRN-029", "PRN-088"], "ESC Q 10 (right margin at column 10 = 240 pixels): the glyph that crosses the margin is the last of the line (11 glyphs), the other two start the next line", lines.length === 2 && first.length === 11 && second.length === 2 && second[0] === 0, `${first.length} then ${second.length} glyphs, lines ${j(lines)}`);

  // Tab stops (PRN-088): ESC D n1 n2 0 sets horizontal tabs in columns, ESC B sets vertical tabs in lines
  const hts = lefts(await job("ESC D 4 8 0, HT", [ESC, 0x44, 4, 8, 0, H, HT, H, HT, H, FF]));
  ck("PRN-088", "ESC D 4 8 0: HT moves to columns 4 and 8 (96 and 192 pixels)", j(hts) === "[0,96,192]", j(hts));
  const vts = lineTops(await job("ESC B 2 4 0, VT", [ESC, 0x42, 2, 4, 0, H, VT, H, VT, H, FF]));
  ck("PRN-088", "ESC B 2 4 0: VT moves to lines 2 and 4 (72 and 144 pixels)", j(vts) === "[0,72,144]", j(vts));

  // Paper (PRN-089): LF, CR, FF are in printer-protocol-basics; ESC J n and ESC j n move n/216 inch
  const fwd = await job("H ESC J 72 H", [H, ESC, 0x4a, 72, H, FF]);
  ck("PRN-089", "ESC J 72 feeds 72/216 inch (72 pixels) and does not move the head sideways: the second H is at (24, 72)", mins(fwd, 19) === 72 && bounds(fwd).x1 === 40, `second line at ${mins(fwd, 19)}, ${j(bounds(fwd))}`);
  const rev = await job("H LF LF ESC j 36 H", [H, LF, LF, ESC, 0x6a, 36, H, FF]);
  ck("PRN-089", "ESC j 36 feeds back 36/216 inch: after two LF (72) the second H is at 36", mins(rev, 19) === 36, `second line at ${mins(rev, 19)}`);

  // ASCII and ESC sequences (PRN-078)
  const asc = await job("A a", [0x41, 0x61, FF]);
  ck("PRN-078", "the Epson emulation reads ASCII: $41 and $61 are different glyphs, 24 pixels apart, and ESC E consumes the E (two glyphs in the line above)", differs(asc.filter(([x]) => x < 24), asc.filter(([x]) => x >= 24)) && lefts(await job("ESC E H", [ESC, 0x45, H, FF])).length === 1, `${asc.length} dots`);
}

const CASE = {
  assertions: ["A:PRN-013", "A:PRN-020", "A:PRN-021", "A:PRN-022", "A:PRN-023", "A:PRN-024", "A:PRN-025", "A:PRN-027", "A:PRN-028", "A:PRN-029", "A:PRN-052", "A:PRN-053", "A:PRN-078", "A:PRN-079", "A:PRN-080", "A:PRN-082", "A:PRN-083", "A:PRN-084", "A:PRN-085", "A:PRN-086", "A:PRN-087", "A:PRN-088", "A:PRN-089"],
  targets: ["u64", "u2", "c64u"],
  description: "Epson FX-80 text controls: reset, pitch, bold, italic, underline, quality, line spacing, margins, tab stops, paper feed",
  timeoutMs: 900000,
  async run(ctx) {
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), async (sess) => {
      const rec = recordingSession(sess);
      try { await runChecks(ctx, rec); } finally {
        const dir = ctx.recordFixtures === false ? ctx.artifactDir : path.join(REPO, "test/fixtures/knowledge/printer");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `epson-text-${ctx.target}.json.gz`), gzipJson({ target: ctx.target, firmware: ctx.info.firmware_version, build: ctx.info.git_commit_hash, calls: rec.calls }));
      }
    });
  },
};
export default CASE;
