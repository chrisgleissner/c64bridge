// The chapter overview near the start (ROUND2.md section 4): the six chapters as a list, the four targets below it, and
// the move in which the list turns into the section indicator.
import { box, h } from "../lib/dom.js";
import { easeInOut, easeOut, progress } from "../lib/ease.js";
import { beamStrip, targetList, targetPicture } from "./beam.js";
import { accentOf, CURRENT_SIZE, FUTURE_OPACITY, INDICATOR_SIZE, indicatorCell } from "./indicator.js";

const ROWS = Object.freeze({ x: 710, y: 108, w: 600, pitch: 84, h: 76 });
const ROW_SIZE = 52;
const TILES = Object.freeze({ x: 144, y: 660, w: 390, h: 220, gap: 24 });
const PICTURE = Object.freeze({ w: 200, h: 112 });

/**
 * The first `count` beats of the bed at or after scene frame `from`. Without a bed, as in layout work, `step` frames
 * apart.
 */
export function beatsFrom(ctx, from, count, step = 22) {
  const found = [];
  for (let frame = from; frame < from + 2000 && found.length < count; frame += 1) {
    const beat = Math.round(ctx.beat(frame));
    if (beat >= from && beat > (found.at(-1) ?? -1) && Math.abs(beat - frame) <= 1) {
      if (found.length && beat - found.at(-1) < 8) return Array.from({ length: count }, (_, i) => from + i * step);
      found.push(beat);
    }
  }
  return found.length === count ? found : Array.from({ length: count }, (_, i) => from + i * step);
}

const lerp = (a, b, p) => a + (b - a) * p;

/**
 * Fields: `rows` (the chapter titles), `targets` (their names), `vice` { shot, mark }, `from` (first row), `tiles`
 * (first target tile), `fly` (the frame at which the 50-frame move to the indicator starts).
 */
const overview = {
  name: "overview",
  slot: "overlay",
  async render(ctx, beat, t) {
    const frame = beat.at + t;
    const rowBeats = beatsFrom(ctx, beat.from, beat.rows.length);
    const tileBeats = beatsFrom(ctx, beat.tiles, 4);
    const fly = easeInOut(progress(frame, beat.fly, 50));
    const rows = beat.rows.map((title, i) => {
      const enter = i === 0 ? 1 : easeOut(progress(frame, rowBeats[i], 15));
      const cell = indicatorCell(i, beat.rows.length);
      const from = { x: ROWS.x, y: ROWS.y + i * ROWS.pitch, w: ROWS.w, h: ROWS.h };
      const rect = { x: lerp(from.x, cell.x, fly), y: lerp(from.y, cell.y, fly), w: lerp(from.w, cell.w, fly), h: lerp(from.h, cell.h, fly) };
      const color = accentOf(i + 1);
      const moving = (fly > 0 && fly < 1) || enter < 1;
      // The list ends as the indicator, with the first chapter as the one that comes next.
      const rest = i === 0 ? 1 : FUTURE_OPACITY;
      if (fly >= 1) {
        return h("div", { class: `indicator-title ${i === 0 ? "now" : "future"}`, "data-critical": true, "data-fit": true, "data-secondary": true, style: { ...box(cell), opacity: String(rest) } }, title);
      }
      const gone = 1 - fly;
      return h("div", { class: "overview-row", "data-critical": true, "data-fit": true, "data-moving": moving, style: { ...box(rect), opacity: String(enter * lerp(1, rest, fly)), translate: `${24 * (1 - enter)}px 0`, "font-size": `${lerp(ROW_SIZE, i === 0 ? CURRENT_SIZE : INDICATOR_SIZE, fly)}px`, "justify-content": fly > 0.5 ? "center" : "flex-start", gap: `${22 * gone}px` } },
        h("span", { class: "overview-number mono", style: { color, width: `${76 * gone}px`, opacity: String(Math.max(0, 1 - 2 * fly)) } }, String(i + 1).padStart(2, "0")),
        h("span", { class: "overview-dot", style: { background: color, width: `${18 * gone}px`, height: `${18 * gone}px` } }),
        h("span", { class: "overview-title" }, title));
    });
    // The tiles and the beam that carries them leave as the list starts to move.
    const stay = 1 - progress(frame, beat.fly - 10, 15);
    const targets = targetList(beat.targets, beat.vice);
    const pictures = await Promise.all(targets.map((target, i) => targetPicture(ctx, target, PICTURE.w, PICTURE.h, accentOf([2, 1, 6, 4][i]))));
    // The beam crosses the picture first and later carries the tiles.
    // Carry the beam across the cut to C1, after the tiles have left.
    const carrier = beamStrip(ctx, { x: 48, y: TILES.y + 64, w: 1824, h: 40 },
      { share: easeInOut(progress(frame, 0, 30)), height: 8 });
    const tiles = stay > 0 ? targets.map((target, i) => {
      const enter = easeOut(progress(frame, tileBeats[i], 15));
      if (enter <= 0) return undefined;
      const rect = { x: TILES.x + i * (TILES.w + TILES.gap), y: TILES.y, w: TILES.w, h: TILES.h };
      return h("div", { class: "target-tile", "data-critical": true, "data-fit": true, "data-secondary": true, "data-moving": enter < 1 || stay < 1, style: { ...box(rect), opacity: String(enter * stay), translate: `0 ${24 * (1 - enter)}px`, "border-color": accentOf([2, 1, 6, 4][i]) } },
        h("div", { class: "target-picture" }, pictures[i]),
        h("div", { class: "target-name" }, target.name));
    }) : [];
    return [carrier, ...tiles, ...rows].filter(Boolean);
  },
};

export default [overview];
