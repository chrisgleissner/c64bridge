// The marks of a payoff (SPEC.md section 7.5): a flash of the beam in the colour of success and one outline pulse around the C64
// picture. The rail flashes itself; a scene without a rail gets a line above the caption.
import { box, h } from "../lib/dom.js";
import { progress } from "../lib/ease.js";

export const FLASH_FRAMES = 12;
export const OUTLINE_FRAMES = 20;
/** How far the outline travels from the picture while it fades. */
const SPREAD = 14;

export function payoffMarks(ctx, hasRail) {
  const t = ctx.frame - ctx.payoff;
  const marks = [];
  const { pane } = ctx.layout;
  if (pane && t < OUTLINE_FRAMES) {
    const p = progress(t, 0, OUTLINE_FRAMES);
    const grow = 4 + SPREAD * p;
    const rect = { x: pane.x - grow, y: pane.y - grow, w: pane.crop[2] * pane.scale + 2 * grow, h: pane.crop[3] * pane.scale + 2 * grow };
    marks.push(h("div", { class: "payoff-outline", "data-moving": true, style: { ...box(rect), opacity: String(1 - p) } }));
  }
  if (!hasRail && t < FLASH_FRAMES) marks.push(h("div", { class: "payoff-flash", style: { opacity: String(1 - progress(t, 0, FLASH_FRAMES)) } }));
  return marks;
}
