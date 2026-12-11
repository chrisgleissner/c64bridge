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
