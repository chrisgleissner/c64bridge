// Figures of several sprites in a real VICE, on PAL and NTSC: every video frame shows one whole picture at its place, and
// the routines take no more cycles than the include file says.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { noise, runCode, writeFigure } from "./helpers/figureVice.mjs";

const skip = realVice ? false : "no real VICE";

/** One colour of its own for each sprite, next to the shared 1 and 2. */
const perSprite = (next, column, row) => [-1, 1, 2, 3 + ((column + 4 * row) % 11 === 3 ? 12 : (column + 4 * row) % 11)][next(4)];
const perColumn = (next, column) => [-1, 1, 2, [3, 4, 5, 7, 8, 9, 10, 12][column]][next(4)];
const outlined = (next, column) => [-1, 0, 0, 1, 2, [3, 4, 5, 7][column]][next(6)];
const multicolor = { mode: "multicolor", sharedColors: [1, 2] };

const FIGURES = [
  { name: "2 x 2 sprites", plan: "direct", cellWidth: 48, cellHeight: 42, colors: perSprite, pair: 2, ...multicolor },
  { name: "4 x 4 sprites", plan: "shared", cellWidth: 96, cellHeight: 84, colors: perSprite, pair: 2, ...multicolor },
  { name: "3 x 9 sprites", plan: "shared", cellWidth: 72, cellHeight: 189, colors: perSprite, pair: 2, frames: 2, ...multicolor },
  { name: "8 x 2 sprites", plan: "sliding", cellWidth: 192, cellHeight: 42, colors: perColumn, pair: 2, ...multicolor },
  { name: "8 x 4 sprites", plan: "sliding", cellWidth: 192, cellHeight: 84, colors: perColumn, pair: 2, ...multicolor },
  { name: "5 x 9 sprites", plan: "sliding", cellWidth: 120, cellHeight: 189, colors: perColumn, pair: 2, frames: 2, ...multicolor },
  { name: "4 x 4 sprites at 60 pictures per second", plan: "shared", cellWidth: 96, cellHeight: 84, colors: perSprite, pair: 2, timing: { fps: 60 }, ...multicolor },
  { name: "4 x 4 sprites with an outline", plan: "sliding", cellWidth: 96, cellHeight: 84, colors: outlined, overlay: true, ...multicolor },
];

/** Frames that show one picture after the other, at every position against the bad lines, and off all edges. */
const moving = (pictures, events) => `
const EVENTS = ${events};
const pictures = ${JSON.stringify(pictures)};
run(20);
const result = { wrong: [], order: [], cycles: 0, interrupt: 0, late: 0 };
const places = [];
for (let i = 0; i < 16; i += 1) places.push([24 + i * 7, 51 + i]);
for (const x of [-100, -24, -1, 0, 23, 200, 255, 256, 320]) places.push([x, 70]);
for (const y of [3, 30, 49, 120, 166, 167, 200, 213, 229, 235, 249, 255]) places.push([60, y]);
// Sprites of the program next to those of the figure take cycles on every line of it.
poke("$d015", 255);
const began = [frame, peek(2)];
for (const [x, y] of places) {
  poke("boss_x", [x & 255, (x >> 8) & 255]);
  poke("boss_y", y);
  run(2);
  for (let i = 0; i < 3; i += 1) {
    run(1);
    const seen = compare(pictures, x, y);
    if (seen.wrong) result.wrong.push([x, y, seen]);
    else if (y > 50 && y < 150 && x >= 24 && x < 200) result.order.push(seen.number);
  }
}
result.late = (frame - began[0] - peek(2) + began[1]) & 255;
// The routines alone, without what the VIC takes.
poke("$d015", 0); poke("$d011", 11); run(2);
for (let i = 0; i < 8; i += 1) {
  poke("boss_x", [i * 40 & 255, i * 40 >> 8]);
  poke("boss_y", 100);
  result.cycles = Math.max(result.cycles, call("boss_animate", { x: 0 }).cycles + 6);
  // Below the picture an event does its work and does not wait for the next one.
  if (EVENTS) poke("boss_top", 255);
  for (let e = 0; e < EVENTS; e += 1) result.interrupt = Math.max(result.interrupt, call("boss_event").cycles + 6);
}
log(JSON.stringify({ out: result }));
`;

for (const [i, standard] of ["PAL", "NTSC"].entries()) {
  test(`[A:TOOL-998d] real VICE ${standard}: figures of up to 50 sprites show only whole pictures, wherever they stand`, { timeout: 900_000, skip }, async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "figure-"));
    try {
      await realViceSession({ port: 6591 + i, display: `:${191 + i}`, viceArgs: `-${standard.toLowerCase()}` }, async (_call, request) => {
        for (const { name, plan, colors, pair = 1, frames = 3, timing = { videoFrames: 1 }, ...figure } of FIGURES) {
          const image = noise({ width: figure.cellWidth, height: figure.cellHeight, frames, colors, pair });
          const order = Array.from({ length: frames }, (_, n) => n);
          const { result, file, pictures } = writeFigure(out, { image, ...figure, animations: [{ name: "go", frames: order, timing, mode: "loop" }] });
          assert.equal(result.figure.plan.kind, plan, name);
          assert.equal(result.clashes.length, 0, name);
          const [seen] = await runCode(request, file, moving(pictures, result.figure.plan.events.length));
          assert.deepEqual(seen.wrong.slice(0, 3), [], `${name}: ${seen.wrong.length} frames are not a whole picture`);
          assert.ok(seen.late <= 1 || seen.late === 255, `${name}: ${seen.late} video frames were missed`);
          // At 60 pictures per second PAL leaves out one picture in five.
          for (let n = 0; n + 2 < seen.order.length; n += 3) {
            const step = (seen.order[n + 1] - seen.order[n] + frames) % frames;
            assert.ok(step === 1 || (step === 2 && timing.fps && standard === "PAL"), `${name}: ${seen.order.join()}`);
          }
          const include = fs.readFileSync(path.join(out, "boss.inc"), "utf8");
          const stated = Number(/boss_animate takes at most (\d+) cycles/.exec(include)[1]);
          assert.ok(seen.cycles <= stated && seen.cycles > 0.7 * stated, `${name}: ${seen.cycles} cycles, stated ${stated}`);
          // The entry through the KERNAL and the return come on top.
          const interrupt = Number(/each at most (\d+) cycles/.exec(include)?.[1] ?? 0);
          assert.ok(interrupt ? seen.interrupt + 65 <= interrupt && seen.interrupt > 0.5 * interrupt : seen.interrupt === 0, `${name}: ${seen.interrupt} cycles of an interrupt, stated ${interrupt}`);
        }
      });
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
}
