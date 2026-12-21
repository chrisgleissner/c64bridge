import test from "#test/runner";
import assert from "#test/assert";
import { bitmapToHexRows, bitmapToPetsciiCodes, createPetsciiArt } from "../src/petsciiArt.js";
import { findGlyphByBasicChar, getChargenGlyphs } from "../src/chargen.js";

test("bitmapToHexRows encodes binary rows into concatenated hex", () => {
  const width = 16;
  const height = 2;
  const pixels = new Uint8Array(width * height);
  // First row all white (0), second row all black (1)
  for (let x = 0; x < width; x += 1) {
    pixels[width + x] = 1;
  }
  const rows = bitmapToHexRows({ width, height, pixels });
  assert.equal(rows.length, 2);
  assert.equal(rows[0], "0000");
  assert.equal(rows[1], "ffff");
});

test("bitmapToPetsciiCodes maps an 8x8 bitmap block to the expected glyph", () => {
  const glyph = findGlyphByBasicChar("A");
  assert.ok(glyph, "Expected to find glyph for 'A'");
  const bitmap = {
    width: 8,
    height: 8,
    pixels: new Uint8Array(64),
  };

  for (let row = 0; row < 8; row += 1) {
    const byte = glyph.bitmap[row] ?? 0;
    for (let col = 0; col < 8; col += 1) {
      const bit = (byte >> (7 - col)) & 0x1;
      bitmap.pixels[row * 8 + col] = bit;
    }
  }

  const converted = bitmapToPetsciiCodes(bitmap);
  assert.equal(converted.codes.length, 1);
  assert.equal(converted.codes[0], glyph.petsciiCode);
});

test("createPetsciiArt builds BASIC program and metadata for text prompts", () => {
  const art = createPetsciiArt({ text: "HI", maxWidth: 320, maxHeight: 200, foregroundColor: 1 });
  assert.equal(art.charColumns, 2);
  assert.equal(art.charRows, 1);
  assert.deepEqual(art.petsciiCodes.slice(0, 2), [72, 73]);
  assert.ok(art.program.includes("FORY=0TO0"));
  assert.ok(art.program.includes("DATA 72,73"));
  assert.equal(art.sourceText, "HI");
});

test("createPetsciiArt recognises heart prompts via shape templates", () => {
  const art = createPetsciiArt({ prompt: "Please make a heart ASCII art" });
  assert.equal(art.usedShape, "heart");
  assert.ok(art.bitmap.width > 0);
  assert.ok(art.bitmap.height > 0);
  assert.ok(art.bitmapHex.length > 0);
});

function bitmapFromBlocks(blocks) {
  // blocks: array of 8-byte glyph bitmaps laid out left to right in one character row.
  const width = blocks.length * 8;
  const pixels = new Uint8Array(width * 8);
  blocks.forEach((rows, index) => {
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        pixels[y * width + index * 8 + x] = (rows[y] >> (7 - x)) & 1;
      }
    }
  });
  return { width, height: 8, pixels };
}

function printedScreenCodes(stream) {
  // Replay a PETSCII PRINT stream: RVS ON (18) / RVS OFF (146) toggle bit 7 of the screen code.
  const byPetscii = new Map();
  for (const glyph of getChargenGlyphs()) {
    if (glyph.screenCode < 0x80 && !byPetscii.has(glyph.petsciiCode)) byPetscii.set(glyph.petsciiCode, glyph.screenCode);
  }
  const cells = [];
  let reverse = false;
  for (const code of stream) {
    if (code === 18) reverse = true;
    else if (code === 146) reverse = false;
    else cells.push(byPetscii.get(code) | (reverse ? 0x80 : 0));
  }
  return cells;
}

test("bitmapToPetsciiCodes wraps reverse-video glyphs in RVS ON/OFF runs", () => {
  const solid = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  const blank = [0, 0, 0, 0, 0, 0, 0, 0];
  const converted = bitmapToPetsciiCodes(bitmapFromBlocks([solid, solid, blank, solid]));
  assert.deepEqual(converted.codes, [18, 32, 32, 146, 32, 18, 32, 146]);
  assert.equal(converted.glyphs.length, 4);
  assert.deepEqual(printedScreenCodes(converted.codes), converted.glyphs.map((glyph) => glyph.screenCode));
});

test("createPetsciiArt prints reverse glyphs of the heart shape in reverse video", () => {
  const art = createPetsciiArt({ prompt: "a heart" });
  assert.ok(art.petsciiCodes.includes(18), `expected RVS ON in ${art.petsciiCodes}`);
  assert.deepEqual(printedScreenCodes(art.petsciiCodes), art.glyphs.map((glyph) => glyph.screenCode));
  // The program must print the RVS codes from DATA rather than a fixed cell count per row.
  const dataValues = art.program
    .split("\n")
    .filter((line) => / DATA /.test(line))
    .flatMap((line) => line.replace(/^\d+ DATA /, "").split(",").map(Number));
  assert.deepEqual(dataValues.filter((value) => value >= 0), art.petsciiCodes);
  assert.equal(dataValues.filter((value) => value < 0).length, art.charRows);
});

test("createPetsciiArt does not add a newline after a full 40-column row", () => {
  const fullWidth = createPetsciiArt({ bitmap: { width: 320, height: 16, pixels: new Uint8Array(320 * 16) } });
  assert.equal(fullWidth.charColumns, 40);
  assert.ok(/\d+ NEXTY/.test(fullWidth.program), fullWidth.program);
  assert.ok(!fullWidth.program.includes("PRINT:NEXTY"));

  const narrow = createPetsciiArt({ text: "HI" });
  assert.ok(narrow.program.includes("PRINT:NEXTY"));
});

test("createPetsciiArt clears quote mode after every printed character", () => {
  // A '"' glyph turns on quote mode, in which RVS ON/OFF would be drawn instead of executed.
  const art = createPetsciiArt({ text: "HI" });
  assert.ok(/READC:IFC>=0THENPRINT CHR\$\(C\);:POKE212,0:GOTO\d+/.test(art.program), art.program);
});

test("WORKFLOW-2: the space glyph is indexed, so text with spaces draws no question marks", () => {
  const space = findGlyphByBasicChar(" ");
  assert.ok(space, "space glyph");
  assert.equal(space.screenCode, 0x20);
  const art = createPetsciiArt({ text: "A B" });
  assert.ok(!art.petsciiCodes.includes(0x3f), "no '?' glyph for the space");
});

test("MEDIA-12: explicit text and quoted prompt text win over keyword shapes", () => {
  assert.equal(createPetsciiArt({ text: "HELLO", prompt: "star wars fan club" }).usedShape, undefined);
  assert.equal(createPetsciiArt({ prompt: 'Show "I LOVE C64"' }).sourceText, "I LOVE C64");
  assert.equal(createPetsciiArt({ prompt: "a big heart" }).usedShape, "heart");
});

test("MEDIA-13: the program waits for a key and does not print the bottom-right cell of a full screen", () => {
  const width = 320;
  const height = 200;
  const pixels = new Uint8Array(width * height).map((_, i) => (i % 3 === 0 ? 1 : 0));
  const art = createPetsciiArt({ bitmap: { width, height, pixels } });
  assert.match(art.program, /POKE2023,\d+:POKE56295,PEEK\(646\)/);
  assert.match(art.program, /GETA\$:IFA\$=""THEN/);
  const small = createPetsciiArt({ text: "HI" });
  assert.ok(!/POKE2023/.test(small.program));
});

/**
 * Replays the generated art program on the screen editor's cursor rules (40 columns, 25 rows, a line feed or a full
 * last row scrolls) and returns the screen: for each row the art row that is on it, or -1.
 */
function finalScreen(program, columns, rows) {
  const screen = Array.from({ length: 25 }, () => -1);
  let row = 0;
  let column = 0;
  const lineFeed = () => { column = 0; row += 1; if (row === 25) { screen.shift(); screen.push(-1); row = 24; } };
  if (/PRINT CHR\$\(147\)(?!;)/.test(program)) lineFeed();
  const conditional = /IFY<(\d+)THENPRINT/.exec(program);
  const codes = program.split("\n").filter((line) => / DATA /.test(line)).flatMap((line) => line.replace(/^\d+ DATA /, "").split(",").map(Number));
  let y = 0;
  for (const code of codes) {
    if (code < 0) {
      if (/PRINT:NEXTY/.test(program) || (conditional && y < Number(conditional[1]))) lineFeed();
      y += 1;
    } else if (code !== 18 && code !== 146) {
      screen[row] = y;
      column += 1;
      if (column === 40) lineFeed();
    }
  }
  assert.equal(y, rows, `${columns}x${rows}: every row was printed`);
  return screen;
}

test("G-03: every row of a picture is on the screen when the program has drawn it, whatever its size", () => {
  for (const [columns, rows] of [[39, 25], [1, 25], [40, 25], [40, 24], [38, 24], [39, 23], [40, 23], [2, 2]]) {
    const width = columns * 8;
    const height = rows * 8;
    const art = createPetsciiArt({ bitmap: { width, height, pixels: new Uint8Array(width * height).fill(1) } });
    const screen = finalScreen(art.program, columns, rows);
    const first = rows >= 24 ? 0 : 1;
    for (let y = 0; y < rows; y += 1) assert.equal(screen[first + y], y, `${columns}x${rows}: art row ${y}`);
  }
});
