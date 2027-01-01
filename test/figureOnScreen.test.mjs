// Figures of several sprites in a real VICE: every video frame shows one whole picture at its place, and the routines take
// no more cycles than the include file says. NTSC: test/figureOnScreenNtsc.test.mjs.
import test from "#test/runner";
import { FIGURES, checkFigure, skip } from "./helpers/figureCases.mjs";

for (const figure of FIGURES) {
  test("[A:TOOL-998d] real VICE PAL: a figure shows only whole pictures, wherever it stands: " + figure.name, { timeout: 300_000, skip }, () => checkFigure("PAL", 6591, figure));
}
