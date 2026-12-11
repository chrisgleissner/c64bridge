// The BASIC programs that c64_printer generates (buildPrinterBasicProgram of the built product) run on the device: with PNG
// output each program writes a page with its two letters. The programs open device 4 with a secondary address; without one
// the emulation holds the bytes until the next job (printer-protocol-basics, PRN-123).
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { FF, bounds, shape, withPrinter } from "../printer.mjs";

const COLUMNS = [0x41, 0x22, 0x14, 0x08, 0x14, 0x22, 0x41];

/** `build` holds the generators of the built product: text, commodoreBitmap, epsonBitmap, commodoreDll. */
export async function runChecks(ctx, sess, build, toPrg) {
  const ck = (key, ok, detail) => ctx.check(`PRN-121 PRN-131 ${key}`, ok, detail, ["PRN-121", "PRN-131"]);
  const emulations = { MPS: "Commodore MPS", Epson: "Epson FX-80/JX-80" };
  const origin = (dots) => bounds(dots).x0 === 0 && bounds(dots).y0 === 0;
  // The reference runs second: the CR that BASIC sends after a page moves the head one line down on the MPS, so only shapes are compared.
  const direct = async (bytes, emulation) => (await sess.job(bytes, { emulation })).pages[0]?.dots ?? [];
  const run = async (name, source, emulation, pages = 1) => {
    const r = await sess.job([], { prg: toPrg(source), emulation, pages, timeoutMs: 20000, settleMs: pages ? 2000 : 8000 });
    ctx.observe(`c64_printer ${name}`, { source, pages: r.pages.length, dots: r.pages[0]?.dots.length ?? 0 });
    return r;
  };
  const open = (source) => source.split("\n").find((l) => /OPEN1,4/.test(l));

  for (const [name, target] of [["MPS", "commodore"], ["Epson", "epson"]]) {
    const source = build.text({ text: "HI", target, formFeed: true });
    const r = await run(`text ${name}`, source, emulations[name]);
    const dots = r.pages[0]?.dots ?? [];
    const ref = await direct([0x48, 0x49, FF], emulations[name]);
    ck(`c64_printer print_text for ${name} (${open(source)}, PRINT#, CHR$(12), CLOSE1) writes one page, the same glyphs as the bytes H I FF sent directly, at the top left of the page`, r.pages.length === 1 && dots.length > 0 && shape(dots) === shape(ref) && origin(dots), `${r.pages.length} pages, ${dots.length} dots, reference ${ref.length}`);
  }

  const bim = build.commodoreBitmap({ columns: COLUMNS });
  const rb = await run("commodore bitmap", bim, emulations.MPS);
  const bimDots = rb.pages[0]?.dots ?? [];
  const bimRef = await direct([8, ...COLUMNS.map((c) => c | 0x80), 15, FF], emulations.MPS);
  ck(`c64_printer print_commodore_bitmap (${open(bim)}, bit image, CHR$(15) CHR$(12), CLOSE1) writes one page with the columns sent directly`, rb.pages.length === 1 && bimDots.length > 0 && shape(bimDots) === shape(bimRef), `${rb.pages.length} pages, ${bimDots.length} dots, reference ${bimRef.length}`);

  const ebm = build.epsonBitmap({ columns: COLUMNS });
  const re = await run("epson bitmap", ebm, emulations.Epson);
  const ebmDots = re.pages[0]?.dots ?? [];
  const ebmRef = await direct([27, 0x4b, COLUMNS.length, 0, ...COLUMNS, FF], emulations.Epson);
  ck(`c64_printer print_epson_bitmap (${open(ebm)}, ESC K, CHR$(12), CLOSE1) writes one page with the columns sent directly`, re.pages.length === 1 && ebmDots.length > 0 && shape(ebmDots) === shape(ebmRef), `${re.pages.length} pages, ${ebmDots.length} dots, reference ${ebmRef.length}`);

  // A downloaded-character job draws nothing, and the emulation writes a page only when ink was drawn: no page is expected.
  // A line after CLOSE1 pokes a marker, so that the check can tell a program that ran to its end from one that did not start.
  const MARK = 0xc0ff, DONE = 0x5a;
  const dll = build.commodoreDll({ firstChar: 65, chars: [{ columns: [1, 2, 3] }] }) + `\n9990 POKE${MARK},${DONE}`;
  const rd = await run("commodore dll", dll, emulations.MPS, 0);
  const marker = (await ctx.readmem(MARK, 1))[0];
  const plain = await direct([0x48, FF], emulations.MPS);
  ctx.observe("c64_printer commodore dll end", { marker, nextJobDots: plain.length });
  ck(`c64_printer print_commodore_dll (${open(dll)}, ESC =, CHR$(12), CLOSE1, then a marker line) ran to its end, drew nothing, wrote no page and held no bytes for the next job`, marker === DONE && rd.pages.length === 0 && plain.length > 0 && origin(plain), `marker ${marker}, ${rd.pages.length} pages, next job ${plain.length} dots`);
}

const CASE = {
  assertions: ["A:PRN-121", "A:PRN-131"],
  targets: ["u64", "u2", "c64u"],
  description: "The BASIC programs of c64_printer (text, Commodore and Epson bitmap, downloaded characters) write their PNG page on the device",
  timeoutMs: 600000,
  async run(ctx) {
    const load = async (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
    const client = await load("dist/c64Client.js");
    const build = { text: client.buildPrinterBasicProgram, commodoreBitmap: client.buildCommodoreBitmapBasicProgram, epsonBitmap: client.buildEpsonBitmapBasicProgram, commodoreDll: client.buildCommodoreDllBasicProgram };
    const { basicToPrg } = await load("dist/tools/translation/basicTokenizer.js");
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), (sess) => runChecks(ctx, sess, build, (s) => [...basicToPrg(s)]));
  },
};
export default CASE;
