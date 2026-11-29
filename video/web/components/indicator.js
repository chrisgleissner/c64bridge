// The chapters of the full cut: their accents, their time spans, and the section indicator at the top of the picture
// (ROUND2.md section 4).
import { box, h } from "../lib/dom.js";

/** The accent colour of each chapter (ROUND2.md section 2), as a C64 palette index. */
/** Chapters carry no colour of their own: the accent is neutral (colour semantics, DEVIATIONS.md round 3). */
export const ACCENTS = Object.freeze([15, 15, 15, 15, 15, 15, 15]);
export const accentOf = (chapter) => `var(--ui-${ACCENTS[chapter ?? 0]})`;

/** The rectangle of the indicator, and the cell of chapter `i` (0-based) in it. */
export const INDICATOR = Object.freeze({ x: 48, y: 16, w: 1824, h: 40 });
export const INDICATOR_SIZE = 20;
/** The size of the title of the current chapter. */
export const CURRENT_SIZE = 22;
export function indicatorCell(i, count = 6) {
  const w = INDICATOR.w / count;
  return { x: INDICATOR.x + i * w, y: INDICATOR.y, w, h: 30 };
}
/** The opacity of the title of a chapter that has not started. */
export const FUTURE_OPACITY = 0.55;

/**
 * The chapters of a compiled timeline, from its cards: [{ chapter, title, start, end }] in video frames. The card
 * titles are the one source of the names in the indicator.
 */
export function chapterList(timeline) {
  return timeline.scenes.filter((scene) => scene.card).map((card) => ({
    chapter: card.chapter,
    title: card.title,
    start: card.start,
    end: Math.max(...timeline.scenes.filter((scene) => scene.chapter === card.chapter).map((scene) => scene.start + scene.frames)),
  }));
}

/** The indicator while chapter `ctx.scene.chapter` runs. Only the underline of the current chapter moves. */
export function indicator(ctx) {
  const current = ctx.scene.chapter;
  const at = ctx.scene.start + ctx.frame;
  const cells = ctx.chapters.map((entry, i) => {
    const cell = indicatorCell(i, ctx.chapters.length);
    const state = entry.chapter === current ? "now" : entry.chapter < current ? "past" : "future";
    return h("div", { class: `indicator-title ${state}`, "data-fit": true, "data-critical": true, "data-secondary": true, style: box(cell) }, entry.title);
  });
  const index = ctx.chapters.findIndex((entry) => entry.chapter === current);
  if (index < 0) return h("div", { class: "indicator" }, cells);
  const entry = ctx.chapters[index];
  const cell = indicatorCell(index, ctx.chapters.length);
  const track = { x: cell.x + 22, y: INDICATOR.y + 33, w: cell.w - 44, h: 3 };
  const share = Math.max(0.02, Math.min(1, (at - entry.start) / (entry.end - entry.start)));
  // A thin line of light in the chapter colour.
  const colour = accentOf(current);
  const bars = `linear-gradient(90deg, color-mix(in srgb, ${colour} 35%, transparent), ${colour})`;
  const fill = h("div", { class: "indicator-fill", style: { width: `${Math.round(track.w * share)}px`, "background-image": bars, "box-shadow": `0 0 12px color-mix(in srgb, ${colour} 60%, transparent)` } });
  return h("div", { class: "indicator" },
    h("div", { class: "indicator-plate" }),
    cells,
    h("div", { class: "indicator-track", style: box(track) }, fill));
}
