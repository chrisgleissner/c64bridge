// Commodore MPS text controls of the Ultimate printer emulation (data/printer/printer-commodore.md). A C64 program sends
// bytes to device 4 through the KERNAL; the page PNG is read back with ink density Low (one dot is one pixel). At 10 cpi a
// character cell is 24 pixels (240 dpi), a line is 36 pixels (1/6 inch at 216 dpi) and a dot column of the position command
// is 4 pixels (60 dpi).
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { ESC, FF, CR, PAGE, bounds, glyphLefts, sameDots, shape, gzipJson, recordingSession, withPrinter, without, differs } from "../printer.mjs";

const H = 0x48, A = 0x41;
const j = (x) => JSON.stringify(x);
const cellOf = (dots, k, w = 24) => dots.filter(([x]) => x >= k * w && x < k * w + w);

export async function runChecks(ctx, sess) {
  const ck = (ids, key, ok, detail) => ctx.check(`${[].concat(ids).join(" ")} ${key}`, ok, detail, ids);
  const job = async (name, bytes, opt) => {
    const r = await sess.job(bytes, opt);
    const d = r.pages[0]?.dots ?? [];
    ctx.observe(name, { pages: r.pages.length, dots: d.length, bounds: bounds(d) });
    return d;
  };
  const base = await job("H", [H, FF]);

  // Reverse (PRN-026, PRN-061): CHR$(18) on, CHR$(146) off
  const rev = await job("reverse H, plain H", [18, H, 146, H, FF]);
  const r0 = cellOf(rev, 0), r1 = cellOf(rev, 1);
  ck(["PRN-026", "PRN-061"], "CHR$(18) prints the next glyph reversed (more ink, none of the dots of the plain glyph), CHR$(146) restores the plain glyph", shape(r1) === shape(base) && r0.length > base.length && without(r0, base).length === r0.length, `${r0.length} dots reversed, ${r1.length} plain, ${base.length} expected`);

  // Double width (PRN-060): affects subsequent text only
  const dw = await job("H, double width H, H", [H, 14, H, H, FF]);
  const lefts = glyphLefts(dw);
  ck("PRN-060", "CHR$(14) affects the text after it: the first glyph advances 24 pixels, the next two 48 pixels each", j(lefts) === j([0, 24, 72]), j(lefts));

  // Standard width exits bit image mode (PRN-059)
  const bim = await job("bit image column", [8, 0x81, 15, FF]);
  const after = await job("bit image column, CHR$(15), data byte", [8, 0x81, 15, 0x81, FF]);
  ck("PRN-059", "CHR$(15) also leaves bit image mode: a data byte after it adds no column", bim.length > 0 && sameDots(after, bim), `${after.length} dots, expected ${bim.length}`);

  // Cursor mode (PRN-062): CHR$(17) selects lower/upper, CHR$(145) upper/graphics; the Ultimate keeps it after CR
  const upper = await job("A (upper/graphics)", [A, FF]);
  const lower = await job("A under CHR$(17)", [A, FF], { sa: 7 });
  ck("PRN-062", "precondition: the lower/upper glyph of $41 differs from the upper/graphics glyph", differs(upper, lower), `${upper.length} and ${lower.length} dots`);
  const cm = await job("CHR$(17) A CR A CR CHR$(145) A", [17, A, CR, A, CR, 145, A, FF]);
  const lines = [0, 36, 72].map((y) => cm.filter(([, py]) => py >= y && py < y + 36));
  ck("PRN-062", "CHR$(17) switches to lower/upper and stays after CR (second line); CHR$(145) switches back (third line)", shape(lines[0]) === shape(lower) && shape(lines[1]) === shape(lower) && shape(lines[2]) === shape(upper), `${lines.map((l) => l.length)} dots`);

  // Position by dots (PRN-066)
  const at = await job("ESC 16 0 100 H", [ESC, 16, 0, 100, H, FF]);
  ck("PRN-066", "ESC CHR$(16) HP LP: dot address 100 puts the glyph at pixel 400 (4 pixels per dot)", bounds(at)?.x0 === 400, j(bounds(at)));
  const left = await job("ESC 16 0 3 after H", [H, ESC, 16, 0, 3, H, FF]);
  const hh = await job("H H", [H, H, FF]);
  ck("PRN-066", "an address at or left of the head is ignored (the glyph follows at 24)", sameDots(left, hh), `${left.length} and ${hh.length} dots`);
  const far = await job("ESC 16 1 224 H", [ESC, 16, 1, 224, H, FF]);
  ck("PRN-066", "an address of 480 or more is ignored", sameDots(far, base), `${far.length} dots, bounds ${j(bounds(far))}`);

  // Downloadable characters (PRN-102): ESC = parses and ignores
  const dll = await job("ESC = 5 0 data H", [ESC, 0x3d, 5, 0, 0x61, 0x62, 0x63, 0x64, 0x65, H, FF]);
  ck("PRN-102", "ESC = with a length of 5 swallows the 5 data bytes: the page equals plain H", sameDots(dll, base), `${dll.length} dots, expected ${base.length}`);

  // CR without LF (PRN-119): CHR$(141)
  const cs = await job("H CHR$(141) H", [H, 141, H, FF]);
  ck("PRN-119", "CHR$(141) returns the head to the left margin and does not advance the paper: the second H overprints the first", sameDots(cs, base), `${cs.length} dots, bounds ${j(bounds(cs))}`);
  void PAGE;
}

const CASE = {
  assertions: ["A:PRN-026", "A:PRN-059", "A:PRN-060", "A:PRN-061", "A:PRN-062", "A:PRN-066", "A:PRN-102", "A:PRN-119"],
  targets: ["u64", "u2", "c64u"],
  description: "Commodore MPS text controls: reverse, double width, standard width, cursor mode, position by dots, ESC =, CR without LF",
  timeoutMs: 600000,
  async run(ctx) {
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), async (sess) => {
      const rec = recordingSession(sess);
      try { await runChecks(ctx, rec); } finally {
        const dir = ctx.recordFixtures === false ? ctx.artifactDir : path.join(REPO, "test/fixtures/knowledge/printer");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `mps-text-${ctx.target}.json.gz`), gzipJson({ target: ctx.target, firmware: ctx.info.firmware_version, build: ctx.info.git_commit_hash, calls: rec.calls }));
      }
    });
  },
};
export default CASE;
