// Figures of several sprites in a real VICE: every video frame shows one whole picture at its place, and the routines take
// no more cycles than the include file says. NTSC: test/figureOnScreenNtsc.test.mjs.
import { figureTest } from "./helpers/figureCases.mjs";

figureTest("PAL", 6591);
