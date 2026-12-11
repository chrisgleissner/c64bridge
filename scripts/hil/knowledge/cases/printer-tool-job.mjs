// The BASIC programs that c64_printer generates (buildPrinterBasicProgram of the built product) run on the device: with PNG
// output each program writes a page with its two letters. The programs open device 4 with a secondary address; without one
// the emulation holds the bytes until the next job (printer-protocol-basics, PRN-048).
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../../session.mjs";
import { HOSTS } from "../device.mjs";
import { FF, bounds, shape, withPrinter } from "../printer.mjs";

export async function runChecks(ctx, sess, build, toPrg) {
  const ck = (key, ok, detail) => ctx.check(`PRN-039 PRN-103 ${key}`, ok, detail, ["PRN-039", "PRN-103"]);
  for (const [name, target, emulation, sa] of [["MPS", "commodore", "Commodore MPS", 0], ["Epson", "epson", "Epson FX-80/JX-80", 1]]) {
    const source = build({ text: "HI", target, formFeed: true });
    const open = source.split("\n").find((l) => /OPEN1,4/.test(l));
    const r = await sess.job([], { prg: toPrg(source), emulation, sa, timeoutMs: 20000, settleMs: 2000 });
    const dots = r.pages[0]?.dots ?? [];
    // The reference runs second: the CR that BASIC sends after the FF moves the head one line down on the MPS, so only the shapes are compared.
    const ref = (await sess.job([0x48, 0x49, FF], { emulation })).pages[0]?.dots ?? [];
    ctx.observe(`c64_printer ${name}`, { source, pages: r.pages.length, dots: dots.length, reference: ref.length, bounds: bounds(dots) });
    ck(`c64_printer print_text for ${name} (${open}, PRINT#, CHR$(12), CLOSE1) writes one page, the same glyphs as the bytes H I FF sent directly, at the top left of the page`, r.pages.length === 1 && dots.length > 0 && shape(dots) === shape(ref) && bounds(dots).x0 === 0 && bounds(dots).y0 === 0, `${r.pages.length} pages, ${dots.length} dots, reference ${ref.length}`);
  }
}

const CASE = {
  assertions: ["A:PRN-039", "A:PRN-103"],
  targets: ["u64", "u2", "c64u"],
  description: "The BASIC program of c64_printer print_text (Commodore and Epson) writes a PNG page on the device",
  timeoutMs: 600000,
  async run(ctx) {
    const load = async (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
    const { buildPrinterBasicProgram } = await load("dist/c64Client.js");
    const { basicToPrg } = await load("dist/tools/translation/basicTokenizer.js");
    await withPrinter(ctx, HOSTS[ctx.target], CASE.assertions.map((a) => a.slice(2)), (sess) => runChecks(ctx, sess, buildPrinterBasicProgram, (s) => [...basicToPrg(s)]));
  },
};
export default CASE;
