// The chapter card (ROUND2.md section 4): number, title, one line on why the chapter matters, and the beam in the
// chapter colour.
import { box, h } from "../lib/dom.js";
import { easeInOut, easeOut, progress } from "../lib/ease.js";
import { enter } from "./agent.js";
import { accentBeam } from "./beam.js";
import { c64Picture } from "./c64.js";
import { accentOf } from "./indicator.js";

export const CARD = Object.freeze({
  // Number, title and why line in the left half; the preview in the right one.
  number: { x: 160, y: 130, w: 330, h: 280 },
  title: { x: 160, y: 410, w: 888, h: 128 },
  why: { x: 164, y: 552, w: 884, h: 70 },
  beam: { x: 0, y: 680, w: 1920, h: 160 },
});
/** The preview of a chapter: a running C64 picture centred in the right half. */
export const PREVIEW = Object.freeze({ centre: { x: 1440, y: 470 }, scale: 2, crop: [16, 19, 352, 232] });
/** The outgoing beam stays full width while it moves to the card's line. */
export function cardBeamRect(fromY, t) {
  const centre = CARD.beam.y + CARD.beam.h / 2;
  return { ...CARD.beam, y: fromY + (centre - fromY) * easeInOut(progress(t, 0, 20)) - CARD.beam.h / 2 };
}
export const chapterBeam = (ctx, beat, t, color) => accentBeam(
  { ...ctx, envelope: (frame) => Math.max(ctx.envelope(frame), 1 - progress(t, 0, 20)) },
  cardBeamRect(beat.beamFrom ?? 760, t), color);
/** The preview enters with the panel motion at 50 %, and rises to 100 % during these frames of the card. */
const PREVIEW_RISE = Object.freeze({ enterAt: 15, from: 60, frames: 60 });

async function preview(ctx, clip, t) {
  const pace = ctx.scene.pace ?? 1;
  const { centre, scale, crop } = PREVIEW;
  const size = { w: crop[2] * scale, h: crop[3] * scale };
  const x = centre.x - size.w / 2;
  const y = centre.y - size.h / 2;
  const { element } = await c64Picture(ctx, clip, t, { x, y, scale, crop });
  const frame = h("div", { class: "card-preview-border", style: box({ x: x - 2, y: y - 2, w: size.w + 4, h: size.h + 4 }) });
  const entered = t - Math.round(PREVIEW_RISE.enterAt * pace);
  const motion = entered < 0 ? { visibility: "hidden" } : enter(entered);
  const opacity = Number(motion.opacity ?? 1) * (0.5 + 0.5 * progress(t, Math.round(PREVIEW_RISE.from * pace), PREVIEW_RISE.frames));
  return h("div", { class: "card-preview", "data-moving": "translate" in motion, style: { ...motion, opacity: String(opacity) } }, element, frame);
}
/** The why line is fully visible from this frame (ROUND2.md section 4). */
export const WHY_AT = 40;

/**
 * Fields: `why`, `preview` (a clip of the C64 picture on the right), `beamFrom` (the outgoing scene's beam centre). The title and number come from the scene. The beam is full width from frame 0; the number slides 40
 * px during 5-25, the title wipes in during 15-35 and the why line fades in from 30 so that it is fully visible from 45.
 */
const chapterCard = {
  name: "chapter-card",
  slot: "overlay",
  async render(ctx, beat, t) {
    const { chapter, title } = ctx.scene;
    const color = accentOf(chapter);
    const number = easeOut(progress(t, 5, 20));
    const wipe = easeOut(progress(t, 15, 20));
    const why = progress(t, Math.round(WHY_AT * (ctx.scene.pace ?? 1)) - 10, 15);
    return [
      h("div", { class: "card-number", "data-critical": true, "data-fit": true, "data-moving": number < 1, style: { ...box(CARD.number), color, opacity: String(number), translate: `${-40 * (1 - number)}px 0` } }, String(chapter).padStart(2, "0")),
      h("div", { class: "card-title", "data-critical": true, "data-fit": true, style: { ...box(CARD.title), ...(wipe < 1 ? { "clip-path": `inset(0 ${(1 - wipe) * 100}% 0 0)` } : {}) } }, title),
      h("div", { class: "card-why", "data-critical": true, "data-fit": true, style: { ...box(CARD.why), opacity: String(why) } }, beat.why),
      chapterBeam(ctx, beat, t, color),
      await preview({ ...ctx, accent: color }, beat.preview, t),
    ].filter(Boolean);
  },
};

/** Over this many frames the beam of card 1 travels to the line of the diagram that follows it, and leaves. */
export const HANDOVER = Object.freeze({ travel: 30, leaveAt: 22, leave: 20, to: 490 });

/**
 * The card's beam at the start of the diagram: it stays where the card left it while the card fades out, moves to the
 * diagram's beam and gives way to it. Returns nothing once it has left.
 */
export function handover(ctx) {
  const opacity = 1 - progress(ctx.frame, HANDOVER.leaveAt, HANDOVER.leave);
  if (opacity <= 0) return undefined;
  const middle = CARD.beam.y + CARD.beam.h / 2;
  const y = middle + (HANDOVER.to - middle) * easeInOut(progress(ctx.frame, 0, HANDOVER.travel));
  const beam = accentBeam(ctx, { ...CARD.beam, y: y - CARD.beam.h / 2 }, accentOf(ctx.scene.chapter), { id: "handover" });
  beam.style.opacity = String(opacity);
  return beam;
}

export default [chapterCard];
