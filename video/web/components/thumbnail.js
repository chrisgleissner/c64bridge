// The thumbnail (SCRIPT.md section 5): the fullest frame of the boss fight, and three words. 1280 x 720; the same picture is the video poster.
import { box, h } from "../lib/dom.js";
import { loadImage } from "../lib/images.js";

/** The rows of a recorded game frame between the score line and the shield line (DEVIATIONS.md). */
const PLAYFIELD = { x: 32, y: 42, w: 320, h: 182 };
const SCALE = 3;
const WIDTH = 240;
const PLACE = { x: 40, y: Math.round((720 - PLAYFIELD.h * SCALE) / 2), w: WIDTH * SCALE, h: PLAYFIELD.h * SCALE };

const frameUrl = (shot, index) => `${shot.base}/frames/${String(index).padStart(6, "0")}.png`;

/** Per column of the playfield: how many of its pixels are not black. */
function litColumns(context, bitmap) {
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(PLAYFIELD.x, PLAYFIELD.y, PLAYFIELD.w, PLAYFIELD.h);
  const counts = new Array(PLAYFIELD.w).fill(0);
  for (let i = 0; i < data.length; i += 4) if (data[i] | data[i + 1] | data[i + 2]) counts[(i / 4) % PLAYFIELD.w] += 1;
  return counts;
}

/** The frame of the clip with the most non-black pixels, and the left edge of the shown part with most of them. */
async function fullestFrame(shot, mark) {
  const context = new OffscreenCanvas(384, 272).getContext("2d", { willReadFrequently: true });
  let best;
  for (let index = mark.first; index < mark.first + mark.count; index += 1) {
    const image = await loadImage(frameUrl(shot, index));
    const counts = litColumns(context, image.bitmap);
    const lit = counts.reduce((sum, count) => sum + count, 0);
    if (!best || lit > best.lit) best = { lit, image, counts };
  }
  const sum = (from) => best.counts.slice(from, from + WIDTH).reduce((total, count) => total + count, 0);
  // In steps of one character cell; of equally full parts, the one nearest the middle.
  const middle = (PLAYFIELD.w - WIDTH) / 2;
  let left = middle;
  for (let from = 0; from <= PLAYFIELD.w - WIDTH; from += 8) {
    if (sum(from) > sum(left) || (sum(from) === sum(left) && Math.abs(from - middle) < Math.abs(left - middle))) left = from;
  }
  return { image: best.image, x: PLAYFIELD.x + left };
}

export default {
  name: "thumbnail",
  width: 1280,
  height: 720,
  async render(ctx) {
    const game = ctx.shot("game");
    const mark = game.info.marks["boss-fight"];
    if (!mark) throw new Error("shot game has no mark boss-fight");
    const { image, x } = await fullestFrame(game, mark);
    const picture = h("canvas", { class: "c64", width: PLACE.w, height: PLACE.h, style: { left: `${PLACE.x}px`, top: `${PLACE.y}px` } });
    const context = picture.getContext("2d");
    context.imageSmoothingEnabled = false;
    context.drawImage(image.bitmap, x, PLAYFIELD.y, WIDTH, PLAYFIELD.h, 0, 0, picture.width, picture.height);

    return [
      picture,
      h("div", { class: "c64-border", style: box({ x: PLACE.x - 2, y: PLACE.y - 2, w: PLACE.w + 4, h: PLACE.h + 4 }) }),
      h("div", { class: "thumb-words", style: box({ x: 784, y: 165, w: 480, h: 390 }) },
        h("div", {}, "AI AGENT"), h("div", {}, "MEETS"), h("div", { style: { color: "var(--agent)" } }, "C64")),
    ];
  },
};
