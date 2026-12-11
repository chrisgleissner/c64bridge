// With PNG output the Ultimate printer emulation holds the bytes of a job that was opened without a secondary address
// (OPEN1,4) until the next job addresses device 4 (printer-protocol-basics, PRN-048). Every generated printer program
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

// The HIL check of the generated job (scripts/hil/knowledge/cases/printer-tool-job.mjs), run against a fake printer that
// behaves as measured: a program that opens device 4 without a secondary address writes no page.
test("the printer-tool-job check passes for the generator and fails for an OPEN1,4 program", async () => {
  const { runChecks } = await import("../scripts/hil/knowledge/cases/printer-tool-job.mjs");
  const dots = [[0, 0, 3], [4, 0, 3], [8, 0, 3]];
  const session = {
    async job(bytes, opts) {
      if (opts.prg === undefined) return { pages: [{ dots }] }; // direct bytes: the reference page
      return { pages: /OPEN1,4,\d/.test(opts.prg) ? [{ dots }] : [] };
    },
  };
  const run = async (build) => {
    const results = [];
    await runChecks({ check: (key, ok) => results.push(ok), observe() {} }, session, build, (s) => s);
    return results;
  };
  assert.deepEqual(await run(buildPrinterBasicProgram), [true, true]);
  assert.deepEqual(await run((o) => buildPrinterBasicProgram(o).replace(/OPEN1,4,\d/, "OPEN1,4")), [false, false]);
});
