// The figures of test/figureOnScreen.test.mjs on NTSC.
import test from "#test/runner";
import { FIGURES, checkFigure, skip } from "./helpers/figureCases.mjs";

for (const figure of FIGURES) {
  test("[A:TOOL-998d] real VICE NTSC: a figure shows only whole pictures, wherever it stands: " + figure.name, { timeout: 300_000, skip }, () => checkFigure("NTSC", 6592, figure));
}
