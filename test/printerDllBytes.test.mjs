// The bytes that the character-definition program sends. ESC = announces how many bytes follow, and the Ultimate printer
// emulation skips exactly that many (PRN-102): any further byte is printed as text or acts as a control code.
import test from "#test/runner";
import assert from "#test/assert";
import { buildCommodoreDllBasicProgram } from "../src/c64Client.js";

/** The bytes BASIC V2 sends for the PRINT#1 lines: a comma sends 10 spaces, a line without a final semicolon ends with a carriage return. */
function printedBytes(source) {
  const bytes = [];
  for (const line of source.split("\n")) {
    const list = /^\d+ PRINT#1(?:,(.*))?$/.exec(line);
    if (!list) continue;
    let rest = list[1] ?? "";
    let separated = false;
    while (rest.length > 0) {
      const token = /^(?:CHR\$\((\d+)\)|"([^"]*)"|([;,]))/.exec(rest);
      assert.ok(token, `unexpected BASIC: ${rest}`);
      if (token[1] !== undefined) bytes.push(Number(token[1]));
      else if (token[2] !== undefined) bytes.push(...Buffer.from(token[2], "latin1"));
      else if (token[3] === ",") bytes.push(...Array(10).fill(0x20));
      separated = token[3] !== undefined;
      rest = rest.slice(token[0].length);
    }
    if (!separated) bytes.push(0x0d);
  }
  return bytes;
}

const columns = (first) => Array.from({ length: 11 }, (_, index) => first + index);

for (const count of [1, 2, 32]) {
  test(`ESC = announces exactly the bytes sent for ${count} character(s)`, () => {
    const chars = Array.from({ length: count }, (_, index) => ({ a: index % 2, columns: columns(0x80 + index) }));
    const bytes = printedBytes(buildCommodoreDllBasicProgram({ firstChar: 65, chars, formFeed: false }));
    assert.deepEqual(bytes.slice(0, 2), [0x1b, 0x3d]);
    const payload = bytes.slice(4);
    assert.equal(payload.length, bytes[2] + 256 * bytes[3]);
    assert.equal(payload.length, 13 * count + 2, "formula of the MPS-1230 user's guide");
    assert.deepEqual(payload.slice(0, 2), [20, 65]);
    chars.forEach((char, index) => {
      assert.deepEqual(payload.slice(2 + 13 * index, 15 + 13 * index), [char.a, 0, ...char.columns], `character ${index}`);
    });
  });
}

test("only the form feed follows the glyph data", () => {
  const bytes = printedBytes(buildCommodoreDllBasicProgram({ firstChar: 33, chars: [{ columns: columns(1) }] }));
  assert.deepEqual(bytes.slice(4 + 15), [0x0c]);
});
