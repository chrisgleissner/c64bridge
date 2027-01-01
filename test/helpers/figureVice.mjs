// A figure of several sprites in a real VICE: the program that shows it, and the comparison of every video frame with the
// pictures that it may show.
import fs from "node:fs";
import path from "node:path";
import { convertSprites, decodeSprite, spriteCells, spriteSetInclude } from "../../src/assets/sprites.js";
import { renderTileSet } from "../../src/assets/tiles.js";

/** The pictures of a converted sheet as text, one character a pixel: 0-f, "." where the paper shows. */
export function picturesOf(result, cellWidth) {
  const across = Math.ceil(cellWidth / 24);
  const cells = spriteCells(result);
  const perFrame = cells.length / result.frames;
  return Array.from({ length: result.frames }, (_, frame) => {
    const rows = [];
    for (let y = 0; y < (perFrame / across) * 21; y += 1) {
      let row = "";
      for (let c = 0; c < across; c += 1) row += Array.from(cells[frame * perFrame + Math.floor(y / 21) * across + c].subarray((y % 21) * 24, (y % 21) * 24 + 24), (color) => (color < 0 ? "." : color.toString(16))).join("");
      rows.push(row);
    }
    return rows;
  });
}

/** `frames` pictures in which every line differs, so that a line of another picture or sprite shows. */
export function noise({ width, height, frames, colors, pair = 1, seed = 1 }) {
  let state = seed;
  const next = (n) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return (state >> 12) % n; };
  const pixels = new Int8Array(width * frames * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width * frames; x += pair) pixels.fill(colors(next, Math.floor((x % width) / 24), Math.floor(y / 21)), y * width * frames + x, y * width * frames + x + pair);
  }
  return { width: width * frames, height, pixels };
}

/** Shows the figure "boss" with a colour 6 screen and counts the frames at $02; `each` runs in every frame. */
export const program = (setup, each, include = "boss.inc", at = "$2000") => `*=$0801
    .word $080b, 10
    .byte $9e
    .text "2061"
    .byte 0, 0, 0
    sei
    lda #6
    sta $d020
    sta $d021
    lda #0
    sta $02
    ldx #0
clear:
    lda #$20
    sta $0400,x
    sta $0500,x
    sta $0600,x
    sta $06e8,x
    inx
    bne clear
${setup}
main:
    lda $d012
    cmp #251
    beq main
wait:
    lda $d012
    cmp #251
    bne wait
${each}
ready:
    inc $02
    jmp main
*=${at}
.include "${include}"
`;

/** Converts `image` and writes boss.inc and main.asm into `dir`. */
export function writeFigure(dir, { image, animations = [], ...options }) {
  const result = convertSprites({ image, ...options });
  fs.writeFileSync(path.join(dir, "boss.inc"), spriteSetInclude("boss", result, animations));
  const file = path.join(dir, "main.asm");
  fs.writeFileSync(file, program("    jsr boss_init", `${animations.length ? `    ldx #boss_anim_${animations[0].name}\n` : ""}    jsr boss_animate`));
  return { result, file, pictures: picturesOf(result, options.cellWidth ?? 24) };
}

/** Functions for the code of run_js: `compare(pictures, x, y)` gives the number of the picture that stands at x, y, or what is wrong. */
export const COMPARE = `
const compare = (pictures, left, top, paper = "6") => {
  const all = picture();
  let best = { wrong: 1e9 };
  for (const [number, rows] of pictures.entries()) {
    let wrong = 0, first;
    for (const [dy, row] of rows.entries()) {
      const y = top + 1 + dy;
      if (y < 51 || y > 250) continue;
      if (wrong >= best.wrong) break;
      for (let dx = 0; dx < row.length; dx += 1) {
        const x = left + dx;
        if (x < 24 || x > 343) continue;
        const want = row[dx] === "." ? paper : row[dx];
        if (all.pixels[(y - all.y) * all.width + x - all.x].toString(16) !== want) { wrong += 1; first ??= [dx, dy]; }
      }
    }
    if (wrong < best.wrong) best = { wrong, number, first };
    if (!wrong) break;
  }
  return best;
};
`;

/** Runs the code and returns what it logs as JSON lines. */
export async function runCode(request, file, code) {
  const text = (await request("c64_program", { op: "run_js", path: file, code: `${COMPARE}${COMPOSE}${code}` })).content[0].text;
  const lines = [...text.matchAll(/^.*?(\{"out".*\})\s*$/gm)].map(([, line]) => JSON.parse(line).out);
  if (!lines.length) throw new Error(text);
  return lines;
}

const digits = (colors) => Array.from(colors, (color) => (color < 0 ? "." : color.toString(16))).join("");
const rowsOf = (pixels, width) => Array.from({ length: pixels.length / width }, (_, y) => digits(pixels.subarray(y * width, (y + 1) * width)));

/** A composite as text: the body, and the sprites from the back to the front with their look in each state of their part. */
export function layersOf(figure) {
  const body = renderTileSet(figure.body.set);
  const pieces = figure.parts.flatMap((part) => part.pieces.map((piece) => ({ part, piece }))).map((entry, i) => ({ ...entry, slot: figure.plan.slots[i] }));
  return {
    body: rowsOf(body.pixels, body.width),
    parts: figure.parts.map((part) => ({ name: part.name, moves: part.pictures > 1 })),
    sprites: pieces.sort((a, b) => b.slot - a.slot).map(({ part, piece }) => ({
      part: part.name,
      looks: part.places.map(({ x, y }, state) => [x + piece.x, y + piece.y, rowsOf(decodeSprite({ bytes: piece.bytes[state], color: piece.colors[state], multicolor: piece.multicolor }, figure.shared), 24)]),
    })),
  };
}

/** For run_js: `put(layers, states)` gives the whole picture as rows of text. */
export const COMPOSE = `
const put = ({ body, sprites }, states, moved = {}) => {
  const rows = body.map((row) => [...row]);
  for (const { part, looks } of sprites) {
    const [x, y, look] = looks[states[part]];
    const [mx, my] = moved[part] ?? [0, 0];
    look.forEach((line, dy) => { for (let dx = 0; dx < 24; dx += 1) if (line[dx] !== "." && rows[y + my + dy]?.[x + mx + dx] !== undefined) rows[y + my + dy][x + mx + dx] = line[dx]; });
  }
  return rows.map((row) => row.join(""));
};
`;
