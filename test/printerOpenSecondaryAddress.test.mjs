// With PNG output the Ultimate printer emulation holds the bytes of a job that was opened without a secondary address
// (OPEN1,4) until the next job addresses device 4 (printer-protocol-basics, PRN-123). Every generated printer program
// must therefore open the printer with a secondary address.
import test from "#test/runner";
import assert from "#test/assert";
import {
  buildCommodoreBitmapBasicProgram,
  buildCommodoreDllBasicProgram,
  buildEpsonBitmapBasicProgram,
  buildPrinterBasicProgram,
} from "../src/c64Client.js";

const openLine = (src) => src.split("\n").find((l) => /\bOPEN1,4/.test(l));

test("every generated printer program opens device 4 with a secondary address", () => {
  const programs = {
    "commodore text": buildPrinterBasicProgram({ text: "HELLO", target: "commodore" }),
    "commodore text sa 0": buildPrinterBasicProgram({ text: "HELLO", target: "commodore", secondaryAddress: 0 }),
    "commodore text sa 7": buildPrinterBasicProgram({ text: "HELLO", target: "commodore", secondaryAddress: 7 }),
    "epson text": buildPrinterBasicProgram({ text: "HELLO", target: "epson" }),
    "commodore bitmap": buildCommodoreBitmapBasicProgram({ columns: [1, 2, 3] }),
    "epson bitmap": buildEpsonBitmapBasicProgram({ columns: [1, 2, 3] }),
    "commodore dll": buildCommodoreDllBasicProgram({ firstChar: 65, chars: [{ columns: [1, 2, 3] }] }),
  };
  for (const [name, src] of Object.entries(programs)) {
    assert.match(openLine(src) ?? "", /OPEN1,4,\d+$/, `${name}: ${openLine(src)}`);
  }
});

test("default secondary addresses: MPS text 0, Epson 1; a given address is kept", () => {
  assert.match(openLine(buildPrinterBasicProgram({ text: "A", target: "commodore" })), /OPEN1,4,0$/);
  assert.match(openLine(buildPrinterBasicProgram({ text: "A", target: "epson" })), /OPEN1,4,1$/);
  assert.match(openLine(buildPrinterBasicProgram({ text: "A", target: "commodore", secondaryAddress: 7 })), /OPEN1,4,7$/);
  assert.match(openLine(buildEpsonBitmapBasicProgram({ columns: [1] })), /OPEN1,4,1$/);
  assert.match(openLine(buildCommodoreDllBasicProgram({ firstChar: 65, chars: [{ columns: [1] }] })), /OPEN1,4,0$/);
});

// The HIL check of the generated jobs (scripts/hil/knowledge/cases/printer-tool-job.mjs), run against a fake printer that
// behaves as measured: a program that opens device 4 without a secondary address, or ends without a form feed, writes no
// page, and a job without ink (downloaded characters) writes none either.
const generators = { text: buildPrinterBasicProgram, commodoreBitmap: buildCommodoreBitmapBasicProgram, epsonBitmap: buildEpsonBitmapBasicProgram, commodoreDll: buildCommodoreDllBasicProgram };

async function toolJobChecks(build) {
  const { runChecks } = await import("../scripts/hil/knowledge/cases/printer-tool-job.mjs");
  const dots = [[0, 0, 3], [4, 0, 3], [8, 0, 3]];
  let last = "";
  const session = {
    async job(bytes, opts) {
      if (opts.prg === undefined) return { pages: [{ dots }] }; // bytes sent directly: the reference page
      const src = last = opts.prg;
      const prints = /OPEN1,4,\d/.test(src) && /CHR\$\(12\)[^\n]*\n[^\n]*CLOSE1/.test(src) && !/CHR\$\(27\);"="/.test(src);
      return { pages: prints ? [{ dots }] : [] };
    },
  };
  const results = [];
  // The marker line pokes $C0FF when the program runs to its end: after OPEN with a secondary address and CLOSE1.
  const readmem = async () => [/OPEN1,4,\d/.test(last) && /CLOSE1/.test(last) ? 0x5a : 0];
  await runChecks({ check: (key, ok) => results.push(ok), observe() {}, readmem }, session, build, (s) => s);
  return results;
}

test("the printer-tool-job checks pass for the generators and fail for programs without a secondary address or form feed", async () => {
  assert.deepEqual(await toolJobChecks(generators), [true, true, true, true, true]);
  const noSa = { ...generators, text: (o) => buildPrinterBasicProgram(o).replace(/OPEN1,4,\d/, "OPEN1,4") };
  assert.deepEqual(await toolJobChecks(noSa), [false, false, true, true, true]);
  const dllNoSa = { ...generators, commodoreDll: (o) => buildCommodoreDllBasicProgram(o).replace(/OPEN1,4,\d/, "OPEN1,4") };
  assert.deepEqual(await toolJobChecks(dllNoSa), [true, true, true, true, false]);
  const dllNoClose = { ...generators, commodoreDll: (o) => buildCommodoreDllBasicProgram(o).replace(/CLOSE1/, "REM") };
  assert.deepEqual(await toolJobChecks(dllNoClose), [true, true, true, true, false]);
  const strip = (src) => src.split("\n").filter((l) => !/CHR\$\(12\)/.test(l)).join("\n");
  const noFf = { ...generators, commodoreBitmap: (o) => strip(buildCommodoreBitmapBasicProgram(o)), epsonBitmap: (o) => strip(buildEpsonBitmapBasicProgram(o)) };
  assert.deepEqual(await toolJobChecks(noFf), [true, true, false, false, true]);
});

// With PNG output only a form feed writes the page; CLOSE does not (printer-protocol-basics, PRN-120).
test("every generated printer program sends a form feed before CLOSE1", () => {
  const programs = {
    "commodore text": buildPrinterBasicProgram({ text: "HELLO", target: "commodore", formFeed: true }),
    "commodore bitmap": buildCommodoreBitmapBasicProgram({ columns: [1, 2, 3] }),
    "epson bitmap": buildEpsonBitmapBasicProgram({ columns: [1, 2, 3] }),
    "commodore dll": buildCommodoreDllBasicProgram({ firstChar: 65, chars: [{ columns: [1, 2, 3] }] }),
  };
  for (const [name, src] of Object.entries(programs)) {
    const lines = src.split("\n");
    const close = lines.findIndex((l) => /\bCLOSE1\b/.test(l));
    assert.ok(close > 0, `${name}: CLOSE1`);
    assert.match(lines[close - 1], /PRINT#1,.*CHR\$\(12\)/, `${name}: the line before CLOSE1 is ${lines[close - 1]}`);
  }
  // In bit image mode a form feed follows the exit code CHR$(15).
  const bim = buildCommodoreBitmapBasicProgram({ columns: [1] }).split("\n");
  assert.match(bim[bim.findIndex((l) => /\bCLOSE1\b/.test(l)) - 1], /CHR\$\(15\);CHR\$\(12\)/);
});

test("formFeed: false leaves the form feed out of the bitmap and character-definition programs", () => {
  for (const src of [
    buildCommodoreBitmapBasicProgram({ columns: [1], formFeed: false }),
    buildEpsonBitmapBasicProgram({ columns: [1], formFeed: false }),
    buildCommodoreDllBasicProgram({ firstChar: 65, chars: [{ columns: [1] }], formFeed: false }),
  ]) assert.equal(/CHR\$\(12\)/.test(src), false);
});
