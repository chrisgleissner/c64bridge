// Control codes and job handling of the Ultimate printer emulation (data/printer/printer-spec.md cheat sheet, Protocol
// Differences, Commodore MPS Essentials; printer-commodore.md). A C64 program sends bytes to device 4 through the KERNAL;
// the emulation draws them into a 1984 x 2520 pixel page (240 x 216 dpi) that it writes as PNG to /Temp. The ink density is
// Low, so every dot is one pixel and the page can be read back exactly. Pitches follow from the dpi: 10 cpi = 24 pixels,
// 12 cpi = 20, 17.1 cpi = 14; a line of 1/6 inch = 36 pixels (216 dpi); a text glyph has dot columns 4 pixels apart.
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { CR, ESC, FF, HT, LF, PAGE, TOKEN, basicPrg, bounds, glyphLefts, lineTops, sameDots, shape, gzipJson, recordingSession, withPrinter, without, differs } from "../printer.mjs";

const M = "Commodore MPS", E = "Epson FX-80/JX-80";
const H = 0x48;

const first = (r) => r.pages[0]?.dots ?? [];
const lines = (dots) => lineTops(dots).map((t) => ({ top: t, lefts: glyphLefts(dots, { y0: t, height: PAGE.lineHeight }) }));
const j = (x) => JSON.stringify(x);
/** The dots of one glyph and a second one in the next cell (24 pixels to the right). */
const mH2 = (d) => [...d, ...d.map(([x, y, v]) => [x + 24, y, v])];

export async function runChecks(ctx, sess) {
  const ck = (ids, key, ok, detail) => ctx.check(`${[].concat(ids).join(" ")} ${key}`, ok, detail, ids);
  const job = async (name, bytes, opt) => {
    const r = await sess.job(bytes, opt);
    ctx.observe(name, { pages: r.pages.map((p) => ({ dots: p.dots.length, bounds: bounds(p.dots), lines: lines(p.dots) })), st: r.st });
    return r;
  };
  const base = { M: first(await job("M H", [H, FF])), E: first(await job("E H", [H, FF], { emulation: E })) };
  ck("PRN-014", "baseline: one H glyph per emulation is drawn", base.M.length > 0 && sameDots(base.M, base.E), `${base.M.length} and ${base.E.length} dots`);

  // CR (PRN-014, PRN-047, PRN-063)
  const mcr = first(await job("M H CR H", [H, CR, H, FF]));
  const mcrl = lines(mcr);
  ck(["PRN-014", "PRN-047", "PRN-063"], "MPS: CR ends the line and advances one line (36 pixels), the head returns to the left edge", mcrl.length === 2 && mcrl[1].top - mcrl[0].top === 36 && j(mcrl.map((l) => l.lefts)) === "[[0],[0]]", j(mcrl));
  const ecr = first(await job("E H CR H", [H, CR, H, FF], { emulation: E }));
  ck("PRN-014", "Epson: CR only returns the head (the second H overprints the first)", sameDots(ecr, base.E), `${ecr.length} dots, expected ${base.E.length}`);
  const ecr2 = first(await job("E H H CR H", [H, H, CR, H, FF], { emulation: E }));
  const ehh = first(await job("E H H", [H, H, FF], { emulation: E }));
  ck("PRN-014", "Epson: after two glyphs a CR returns the head to column 0 without advancing", sameDots(ecr2, ehh), `${ecr2.length} dots, expected ${ehh.length}`);

  // LF (PRN-015, PRN-047, PRN-063)
  const mlf = lines(first(await job("M H LF H", [H, LF, H, FF])));
  ck(["PRN-015", "PRN-047", "PRN-063"], "MPS: LF ends the line and advances one line, the head returns to the left edge", mlf.length === 2 && mlf[1].top - mlf[0].top === 36 && j(mlf.map((l) => l.lefts)) === "[[0],[0]]", j(mlf));
  const elf = lines(first(await job("E HH LF H", [H, H, LF, H, FF], { emulation: E })));
  ck("PRN-015", "Epson: LF advances one line (36 pixels) and returns the head to the left margin", elf.length === 2 && elf[1].top - elf[0].top === 36 && j(elf.map((l) => l.lefts)) === "[[0,24],[0]]", j(elf));
  const mcrlf = lines(first(await job("M H CR LF H", [H, CR, LF, H, FF])));
  ck(["PRN-047", "PRN-063"], "MPS: CR followed by LF advances two lines (an empty line between)", mcrlf.length === 2 && mcrlf[1].top - mcrlf[0].top === 72, j(mcrlf));

  // FF (PRN-016)
  for (const [tag, emulation] of [["MPS", M], ["Epson", E]]) {
    const r = await job(`${tag} H FF H FF`, [H, FF, H, FF], { emulation, pages: 2 });
    ck("PRN-016", `${tag}: FF writes the page and the next text starts a new page at the same position`, r.pages.length === 2 && sameDots(r.pages[0].dots, base.M) && sameDots(r.pages[1].dots, base.M), `${r.pages.length} pages, dots ${r.pages.map((p) => p.dots.length)}`);
  }

  // HT (PRN-017, PRN-064)
  for (const [tag, emulation] of [["MPS", M], ["Epson", E]]) {
    const l = lines(first(await job(`${tag} H HT H HT H`, [H, HT, H, HT, H, FF], { emulation })));
    const lefts = l[0]?.lefts ?? [];
    ck(tag === "MPS" ? ["PRN-017", "PRN-064"] : "PRN-017", `${tag}: HT moves the head to the next tab stop; the stops are 8 columns (192 pixels) apart`, l.length === 1 && lefts.length === 3 && lefts[1] > 24 && lefts[2] - lefts[1] === 192, j(lefts));
  }

  // Width (PRN-018, PRN-019)
  const wide = async (name, bytes, emulation) => {
    const l = lines(first(await job(name, bytes, { emulation })));
    return l[0]?.lefts ?? [];
  };
  const widths = [
    ["MPS CHR$(14) on, CHR$(15) off", [14, H, H, 15, H, H, FF], M],
    ["Epson SO on, DC4 off", [14, H, H, 20, H, H, FF], E],
    ["Epson ESC W 1 on, ESC W 0 off", [ESC, 0x57, 1, H, H, ESC, 0x57, 0, H, H, FF], E],
  ];
  for (const [name, bytes, emulation] of widths) {
    const lefts = await wide(name, bytes, emulation);
    ck("PRN-019", `${name}: with double width on, the head advances 48 pixels per glyph`, lefts[1] - lefts[0] === 48, j(lefts));
    ck("PRN-018", `${name}: with double width off, the head advances 24 pixels per glyph`, lefts.length === 4 && lefts[3] - lefts[2] === 24 && lefts[2] - lefts[1] === 48, j(lefts));
  }
  const dwDots = first(await job("M CHR$(14) H", [14, H, FF]));
  ck("PRN-019", "MPS: the glyph itself is twice as wide as at standard width", bounds(dwDots).x1 - bounds(dwDots).x0 > 2 * (bounds(base.M).x1 - bounds(base.M).x0) - 8 && bounds(dwDots).x1 > 2 * bounds(base.M).x1 - 8, `${j(bounds(dwDots))} against ${j(bounds(base.M))}`);

  // Character sets (PRN-044, PRN-123, PRN-057)
  const sa0 = first(await job("M $41 $C1 sa 0", [0x41, 0xc1, FF], { sa: 0 }));
  const sa7 = first(await job("M $41 $C1 sa 7", [0x41, 0xc1, FF], { sa: 7 }));
  const g = (dots, k) => dots.filter(([x]) => x >= k * 24 && x < k * 24 + 24);
  ck(["PRN-123", "PRN-057"], "MPS: secondary address 7 selects lower/upper case: $41 differs from sa 0, and $C1 under sa 7 is the glyph of $41 under sa 0", differs(g(sa7, 0), g(sa0, 0)) && shape(g(sa7, 1)) === shape(g(sa0, 0)), `sa0 ${g(sa0, 0).length}/${g(sa0, 1).length} dots, sa7 ${g(sa7, 0).length}/${g(sa7, 1).length}`);
  const asc = first(await job("E $41 $61", [0x41, 0x61, FF], { emulation: E }));
  ck("PRN-044", "MPS (sa 7) prints PETSCII $C1 and $41 as the glyphs that Epson prints for ASCII $41 and $61 (upper and lower case A)", differs(g(sa7, 0), g(sa7, 1)) && shape(g(sa7, 1)) === shape(g(asc, 0)) && shape(g(sa7, 0)) === shape(g(asc, 1)), `MPS ${g(sa7, 0).length}/${g(sa7, 1).length} dots, Epson ${g(asc, 0).length}/${g(asc, 1).length}`);
  ck("PRN-044", "Epson: the code $41 is the upper-case glyph that MPS prints for $41 under sa 0", shape(g(asc, 0)) === shape(g(sa0, 0)), `${g(asc, 0).length} and ${g(sa0, 0).length} dots`);

  // Charset switch (PRN-037), Epson ESC R n: n = 3 is the UK set ('#' becomes the pound sign)
  const hashDefault = first(await job("E #", [0x23, FF], { emulation: E }));
  const hashUsa = first(await job("E ESC R 0 #", [ESC, 0x52, 0, 0x23, FF], { emulation: E }));
  const hashUk = first(await job("E ESC R 3 #", [ESC, 0x52, 3, 0x23, FF], { emulation: E }));
  ck("PRN-037", "Epson: ESC R 3 changes the glyph of # (UK set), ESC R 0 (USA) leaves it as in the default set", differs(hashUk, hashDefault) && shape(hashUsa) === shape(hashDefault), `${hashDefault.length} / ${hashUsa.length} / ${hashUk.length} dots`);
  ck("PRN-037", "MPS: secondary address 0 and 7 select different character sets (see PRN-123)", differs(g(sa7, 0), g(sa0, 0)), "");

  // Mode switching (PRN-045)
  const rev = first(await job("M CHR$(18) H CHR$(146) H", [18, H, 146, H, FF]));
  ck("PRN-045", "MPS: the single byte CHR$(18) prints nothing itself and changes the next glyph; CHR$(146) restores the standard glyph", shape(g(rev, 1)) === shape(base.M) && g(rev, 0).length > base.M.length && without(g(rev, 0), base.M).length === g(rev, 0).length, `${g(rev, 0).length} dots in the first cell, ${g(rev, 1).length} in the second, plain glyph ${base.M.length}`);
  const bold = lines(first(await job("E ESC E H ESC F H", [ESC, 0x45, H, ESC, 0x46, H, FF], { emulation: E })));
  ck("PRN-045", "Epson: ESC E is a two-byte command: no E is printed, only the two H glyphs", bold.length === 1 && bold[0].lefts.length === 2, j(bold));

  // Emulation setting (PRN-056)
  const same = [ESC, 0x4d, H, H, FF];
  const mps = lines(first(await job("M ESC M H H", same)))[0]?.lefts ?? [];
  const epson = lines(first(await job("E ESC M H H", same, { emulation: E })))[0]?.lefts ?? [];
  ck("PRN-056", "the same bytes (ESC M, H, H) give 24 pixels pitch under Commodore MPS and 20 under Epson: the setting decides, the data does not", j(mps) === "[0,24]" && j(epson) === "[0,20]", `${j(mps)} / ${j(epson)}`);
  const values = (await ctx.rest("GET", "/v1/configs/Printer%20Settings/Emulation")).json?.["Printer Settings"]?.Emulation?.values;
  ck("PRN-056", "the Emulation setting offers Commodore MPS, Epson FX-80/JX-80, IBM Graphics Printer and IBM Proprinter", j(values) === j([M, E, "IBM Graphics Printer", "IBM Proprinter"]), j(values));

  // BASIC: PRINT# and CMD (PRN-124, PRN-127)
  const ff = [TOKEN.PRINTH, "1,", TOKEN.CHR, "(12);"]; // the semicolon sends no CR after the FF, which would move the head down the new page
  const viaPrint = basicPrg([[10, TOKEN.OPEN, "1,4,0:", TOKEN.PRINTH, '1,"H":', TOKEN.PRINTH, '1,"H":', ...ff, ":", TOKEN.CLOSE, "1"]]);
  const viaCmd = basicPrg([[10, TOKEN.OPEN, "1,4,0:", TOKEN.CMD, "1:", TOKEN.PRINT, '"H":', TOKEN.PRINT, '"H":', TOKEN.PRINTH, "1:", ...ff, ":", TOKEN.CLOSE, "1"]]);
  const p1 = first(await job("BASIC PRINT#", [], { prg: viaPrint }));
  const p2 = first(await job("BASIC CMD", [], { prg: viaCmd }));
  ck(["PRN-124", "PRN-127"], "BASIC OPEN 1,4,0 and PRINT#1,\"H\" twice print two lines like H CR H (CR ends each PRINT#)", sameDots(p1, mcr), `${p1.length} dots, expected ${mcr.length}`);
  // BASIC executes CMD 1 as PRINT#1 with an empty list, which sends one CR before the first PRINT: the page is one line lower
  const mcrDown = mcr.map(([x, y, v]) => [x, y + PAGE.lineHeight, v]);
  ck(["PRN-124", "PRN-127"], "BASIC CMD 1 routes PRINT to the printer: the same two lines as PRINT#, one line lower because CMD itself sends a CR", sameDots(p2, mcrDown), `${p2.length} dots, bounds ${j(bounds(p2))} against ${j(bounds(mcr))}`);

  // Horizontal position (PRN-030, PRN-031): CHR$(16) "nn" and ESC CHR$(16) HP LP exist on the MPS only
  const digits = [0x30, 0x38];
  const m16 = first(await job("M CHR$(16) 08 H", [16, ...digits, H, FF]));
  const m8sp = first(await job("M eight spaces H", [...Array(8).fill(0x20), H, FF]));
  ck("PRN-030", "MPS: CHR$(16);\"08\" puts the head at column 8 (pixel 192), like eight spaces", sameDots(m16, m8sp) && bounds(m16)?.x0 === 192, `x0 ${bounds(m16)?.x0}, ${m16.length} and ${m8sp.length} dots`);
  const e16 = first(await job("E CHR$(16) 08 H", [16, ...digits, H, FF], { emulation: E }));
  const e08 = first(await job("E 08 H", [...digits, H, FF], { emulation: E }));
  ck("PRN-030", "Epson: CHR$(16) does not position; the two digits print as text after it", sameDots(e16, e08) && bounds(e16)?.x0 === 0, `x0 ${bounds(e16)?.x0}, ${e16.length} and ${e08.length} dots`);
  const mdot = first(await job("M ESC 16 0 100 H", [ESC, 16, 0, 100, H, FF]));
  ck("PRN-031", "MPS: ESC CHR$(16) HP LP puts the head at dot HP*256+LP (100 -> pixel 400)", bounds(mdot)?.x0 === 400, `x0 ${bounds(mdot)?.x0}`);
  const edot = first(await job("E ESC 16 0 100 H", [ESC, 16, 0, 100, H, FF], { emulation: E }));
  ck("PRN-031", "Epson: ESC CHR$(16) does not position the head (no glyph at pixel 400)", edot.length > 0 && !edot.some(([x]) => x >= 400), `x0 ${bounds(edot)?.x0}, x1 ${bounds(edot)?.x1}`);

  // OPEN without a secondary address (PRN-123): measured, the printer writes no page for such a job; the data is held and
  // the page appears when the next job addresses device 4
  const nosa = await job("M H FF with OPEN without secondary address", [H, FF], { sa: 255, leave: true, pages: 0, settleMs: 6000 });
  ck("PRN-123", "OPEN 1,4 without a secondary address: the job ends (READST 0) but no page appears", nosa.pages.length === 0 && nosa.st === 0 && nosa.done === 0xa5, `${nosa.pages.length} pages, READST ${nosa.st}`);
  const nudge = await job("M next job with no data", [], { keepPage: true });
  ck("PRN-123", "the page appears when the next job addresses device 4 (the held H and FF are interpreted then)", nudge.pages.length === 1 && sameDots(nudge.pages[0].dots, base.M), `${nudge.pages.length} pages, ${nudge.pages[0]?.dots.length} dots`);
  const enosa = await job("E H FF with OPEN without secondary address", [H, FF], { sa: 255, emulation: E, leave: true, pages: 0, settleMs: 6000 });
  ck("PRN-123", "Epson: OPEN 1,4 without a secondary address also writes no page by the end of the job", enosa.pages.length === 0 && enosa.st === 0 && enosa.done === 0xa5, `${enosa.pages.length} pages, READST ${enosa.st}`);
  const enudge = await job("E next job with no data", [], { emulation: E, keepPage: true });
  ck("PRN-123", "Epson: the page appears when the next job addresses device 4", enudge.pages.length === 1 && sameDots(enudge.pages[0].dots, base.E), `${enudge.pages.length} pages, ${enudge.pages[0]?.dots.length} dots`);
  const esa1 = await job("E H FF with secondary address 1", [H, FF], { sa: 1, emulation: E });
  ck("PRN-123", "Epson: OPEN 1,4,1 (a secondary address other than 0 and 7) prints the page at the end of the job", sameDots(first(esa1), base.E), `${first(esa1).length} dots, expected ${base.E.length}`);

  // CLOSE and FF (PRN-120, PRN-122, PRN-125, PRN-132): CLOSE does not write the page, FF does
  const noff = await job("M H, CLOSE without FF", [H], { leave: true, pages: 0, settleMs: 6000 });
  ck(["PRN-120", "PRN-122", "PRN-125", "PRN-132"], "MPS: a job that ends with CLOSE and no FF writes no page file (the C64 program ended, READST 0)", noff.pages.length === 0 && noff.st === 0 && noff.done === 0xa5, `${noff.pages.length} pages, READST ${noff.st}, end flag ${noff.done}`);
  const later = first(await job("M H, FF after the earlier CLOSE", [H, FF], { keepPage: true }));
  ck(["PRN-120", "PRN-122", "PRN-132"], "MPS: the page of the job closed without FF is still open: the FF of the next job writes both glyphs on one page", sameDots(later, mH2(base.M)), `${later.length} dots, expected ${2 * base.M.length}`);
}

const CASE = {
  assertions: ["A:PRN-014", "A:PRN-015", "A:PRN-016", "A:PRN-017", "A:PRN-018", "A:PRN-019", "A:PRN-030", "A:PRN-031", "A:PRN-037", "A:PRN-120", "A:PRN-122", "A:PRN-044", "A:PRN-045", "A:PRN-047", "A:PRN-123", "A:PRN-124", "A:PRN-125", "A:PRN-056", "A:PRN-057", "A:PRN-127", "A:PRN-063", "A:PRN-064", "A:PRN-132"],
  targets: ["u64", "u2", "c64u"],
  description: "Printer emulation control codes through KERNAL and BASIC: CR, LF, FF, HT, widths, character sets, emulation setting, CLOSE",
  timeoutMs: 600000,
  async run(ctx) {
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), async (sess) => {
      const rec = recordingSession(sess);
      try { await runChecks(ctx, rec); } finally {
        const dir = ctx.recordFixtures === false ? ctx.artifactDir : path.join(REPO, "test/fixtures/knowledge/printer");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `protocol-basics-${ctx.target}.json.gz`), gzipJson({ target: ctx.target, firmware: ctx.info.firmware_version, build: ctx.info.git_commit_hash, calls: rec.calls }));
      }
    });
  },
};
export default CASE;
