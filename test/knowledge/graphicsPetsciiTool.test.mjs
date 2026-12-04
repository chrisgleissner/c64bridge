// render_petscii_art (the tool in dry-run mode and createPetsciiArt) against data/graphics/petscii-style-guide.md ("Tool Integration" and "Usage").
// Expected values are worked out by hand: the heart bitmap is 16 x 13 pixels (first row 0011110000111100 = $3C3C), a character cell is 8 x 8 pixels,
// and the code list holds one PETSCII code per cell plus one row-end marker per character row.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { createPetsciiArt } from "../../src/petsciiArt.js";
import { graphicsModule } from "../../src/tools/graphics.js";

knowledgeTest(["PET-016", "PET-036"], "render_petscii_art: a keyword prompt draws a shape, any other prompt renders its text; results hold program, rowHex, size and PETSCII codes", async () => {
  // The tool returns exactly the fields the guide lists (dry run: nothing is uploaded).
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const viaTool = await graphicsModule.invoke("render_petscii_art", { prompt: "heart", dryRun: true }, { client: {}, logger });
  const data = JSON.parse(viaTool.content[0].text);
  for (const key of ["petsciiCodes", "rowHex", "program", "width", "height", "charColumns", "charRows"]) assert.ok(key in data, key);
  assert.deepEqual([data.width, data.height, data.charColumns, data.charRows], [16, 13, 2, 2]);
  assert.equal(data.rowHex[0], "3c3c");
  assert.equal(data.petsciiCodes.length, 6);
  const heart = createPetsciiArt({ prompt: "heart" });
  assert.equal(heart.usedShape, "heart");
  assert.equal(heart.bitmap.width, 16);
  assert.equal(heart.bitmap.height, 13);
  assert.equal(heart.charColumns, 2);
  assert.equal(heart.charRows, 2);
  assert.equal(heart.rowHex.length, 13);
  assert.equal(heart.rowHex[0], "3c3c");
  assert.equal(heart.petsciiCodes.length, 2 * 2 + 2, "four cells and two row ends");
  assert.equal(typeof heart.program, "string");
  assert.ok(/\b\d+\s+(PRINT|POKE|DATA|FOR)/i.test(heart.program), "a BASIC program");
  for (const prompt of ["love", "star", "smiley"]) assert.ok(createPetsciiArt({ prompt }).usedShape, prompt);
  // "cat" has no shape: the text is rendered (3 letters = 24 x 8 pixels = 3 cells)
  const cat = createPetsciiArt({ prompt: "cat" });
  assert.equal(cat.usedShape, undefined);
  assert.equal(cat.sourceText, "cat");
  assert.equal(cat.bitmap.width, 24);
  assert.equal(cat.charColumns, 3);
  // quoted text wins over a keyword
  const quoted = createPetsciiArt({ prompt: 'say "love"' });
  assert.equal(quoted.usedShape, undefined);
  assert.equal(quoted.sourceText, "love");
});
