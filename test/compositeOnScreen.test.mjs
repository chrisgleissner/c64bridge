// Figures of characters with sprites on them in a real VICE, on PAL and NTSC: every video frame is the preview of that
// moment, at several places of the screen, and the routines take no more cycles than the include file says.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { composite, compositeInclude } from "../src/assets/composite.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { layersOf, program, runCode } from "./helpers/figureVice.mjs";

const skip = realVice ? false : "no real VICE";

const spin = (values, dur) => `<animateTransform attributeName="transform" type="rotate" values="${values}" dur="${dur}" repeatCount="indefinite"/>`;
const slide = (values, dur) => `<animateTransform attributeName="transform" type="translate" values="${values}" dur="${dur}" repeatCount="indefinite"/>`;
/** Eyes, a mouth, an arm with an outline and two feet: 14 sprites, so that hardware sprites are used twice. */
const GIANT = `<svg viewBox="0 0 120 136"><path d="M20 20h80v100h-80z" fill="#5"/><path d="M30 60h60v50h-60z" fill="#d"/><path d="M36 70h48M36 80h48" stroke="#7" stroke-width="4"/>
<g class="sprite" id="eyes"><path d="M36 30h12v8h-12zM72 30h12v8h-12z" fill="#1"/><g>${slide("-3 0;3 0;-3 0", "0.4s")}<path d="M40 32h4v4h-4zM76 32h4v4h-4z" fill="#2"/></g></g>
<g class="sprite" id="jaw">${slide("0 0;0 9;0 0", "0.4s")}<path d="M44 46h30v8h-30z" fill="#a"/></g>
<g class="sprite overlay" id="arm">${spin("-20 98 64;20 98 64;-20 98 64", "0.4s")}<path d="M92 62h12l3 30h-16z" fill="#5" stroke="#0" stroke-width="1.5"/><path d="M93 90h13v6h-13z" fill="#7"/></g>
<g class="sprite" id="left"><path d="M24 114h22v20h-22z" fill="#8"/><path d="M26 126h18v4h-18z" fill="#1"/></g>
<g class="sprite hires" id="right">${slide("0 0;6 0", "0.2s")}<path d="M70 115h20l-8 18h-8z" fill="#e"/></g></svg>`;
const FACE = `${Array.from({ length: 48 }, (_, y) => "5".repeat(28) + (y % 9 === 4 ? "dddd" : "55dd")).join("\n").replace(/^/, "face:\n")}

eye at 6,8:
.1111.
111221
111221
.1111.

shut = eye:
2: ......
3: 2222222
4: ......

horn hires at 20,4:
...7....
..777...
.77777..

anim look: eye shut @7
anim nod: horn left 2 @3`.replace("2222222", "222222");

const FIGURES = [
  { name: "svg", events: true, options: { svg: GIANT, anim: "@25fps; eyes: @50fps" } },
  { name: "pixel text", events: false, options: { pixels: FACE } },
];

const check = (layers, width, height, events) => `
const layers = ${JSON.stringify(layers)};
const moving = layers.parts.filter((part) => part.moves);
const states = () => Object.fromEntries(layers.parts.map(({ name, moves }) => [name, moves ? peek("boss_" + name + "_picture") : 0]));
const result = { wrong: [], seen: {}, animate: 0, draw: 0, clear: 0, interrupt: 0 };
run(20);
const blank = peek("boss_blank_is");
for (const [col, row] of [[0, 0], [7, 3], [40 - ${width / 8}, 25 - ${height / 8}], [3, 1]]) {
  call("boss_clear"); poke("boss_col", col); poke("boss_row", row); call("boss_draw");
  run(2);
  let before = states();
  for (let i = 0; i < (col ? 8 : 24); i += 1) {
    run(1);
    const now = states();
    const seen = [now, before].map((one) => compare([put(layers, one)], 24 + 8 * col, 50 + 8 * row, "0"));
    if (seen[0].wrong && seen[1].wrong) result.wrong.push([col, row, i, seen[0], seen[1]]);
    for (const { name } of moving) (result.seen[name] ??= {})[now[name]] = 1;
    before = now;
  }
  // Nothing is left of the figure where it stood before.
  const all = bytes(0x400, 1000).filter((code, at) => code !== blank && (at % 40 < col || at % 40 >= col + ${width / 8} || at < 40 * row || at >= 40 * (row + ${height / 8})));
  if (all.length) result.wrong.push(["left over", all.length]);
}
const { name } = layers.parts[0];
poke("boss_" + name + "_x", [5, 0]); poke("boss_" + name + "_y", 3);
run(3);
let last = states();
for (let i = 0; i < 4; i += 1) {
  run(1);
  const now = states();
  result.aside = Math.max(result.aside ?? 0, compare([now, last].map((one) => put(layers, one, { [name]: [5, 3] })), 24 + 8 * 3, 58, "0").wrong);
  last = now;
}
poke("$d015", 0); poke("$d011", 11); run(2);
for (let i = 0; i < 20; i += 1) {
  result.animate = Math.max(result.animate, call("boss_animate").cycles + 6);
  ${events ? 'poke("boss_top", 255); result.interrupt = Math.max(result.interrupt, call("boss_event").cycles + 6);' : ""}
}
result.draw = call("boss_draw").cycles + 6;
result.clear = call("boss_clear").cycles + 6;
log(JSON.stringify({ out: result }));
`;

for (const [i, standard] of ["PAL", "NTSC"].entries()) {
  test("[A:TOOL-998h] real VICE: a body of characters and its moving sprites equal the preview in every video frame, " + standard, { timeout: 900_000, skip }, async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "composite-"));
    try {
      await realViceSession({ port: 6595 + i, display: `:${195 + i}`, viceArgs: `-${standard.toLowerCase()}` }, async (_call, request) => {
        for (const { name, events, options } of FIGURES) {
          const figure = await composite(options);
          assert.equal(figure.plan.events.length > 0, events, name);
          const { text } = compositeInclude("boss", figure);
          fs.writeFileSync(path.join(out, "boss.inc"), `${text}boss_blank_is: .byte boss_blank\n`);
          const file = path.join(out, "main.asm");
          fs.writeFileSync(file, program("    lda #0\n    sta $d020\n    ldx #0\n    lda #boss_blank\nempty:\n    sta $0400,x\n    sta $0500,x\n    sta $0600,x\n    sta $06e8,x\n    inx\n    bne empty\n    jsr boss_init\n    jsr boss_draw", "    jsr boss_animate"));
          const { mapColumns, mapRows } = figure.body.set;
          const [seen] = await runCode(request, file, check(layersOf(figure), mapColumns * 8, mapRows * 8, events), standard);
          assert.deepEqual(seen.wrong.slice(0, 3), [], `${name}: ${seen.wrong.length} frames differ from the preview`);
          for (const part of figure.parts.filter((one) => one.pictures > 1)) assert.equal(Object.keys(seen.seen[part.name]).length, part.pictures, `${name}: ${part.name} shows all its pictures`);
          assert.equal(seen.aside, 0, `${name}: a part moved by hand`);
          const stated = /boss_animate (\d+), boss_draw (\d+), boss_clear (\d+)/.exec(text).slice(1).map(Number);
          for (const [n, routine] of ["animate", "draw", "clear"].entries()) assert.ok(seen[routine] <= stated[n] && seen[routine] > 0.65 * stated[n], `${name}: ${routine} took ${seen[routine]} cycles, stated ${stated[n]}`);
          const interrupt = Number(/each at most (\d+) cycles/.exec(text)?.[1] ?? 0);
          assert.ok(seen.interrupt + 65 <= interrupt || !events, `${name}: ${seen.interrupt} cycles of an interrupt, stated ${interrupt}`);
        }
      });
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
}
