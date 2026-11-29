// The C64 pane: recorded frames at an integer scale, without smoothing.
import { box, h } from "../lib/dom.js";
import { clipFrame, clipRange } from "../lib/clip.js";
import { loadImage } from "../lib/images.js";
import { easeInOut, progress } from "../lib/ease.js";

function canvas(width, height) {
  const element = h("canvas", { class: "c64", width, height });
  const context = element.getContext("2d");
  context.imageSmoothingEnabled = false;
  return { element, context };
}

function frameUrl(ctx, clip, t) {
  const shot = ctx.shot(clip.shot);
  if (shot.placeholder) return { url: shot.placeholder.url, placeholder: clip.shot };
  const range = clipRange(shot.info, clip);
  const index = clipFrame(range, t, clip.loop === true);
  return { url: `${shot.base}/frames/${String(index).padStart(6, "0")}.png` };
}

/** The pane of the layout, or on its way to `pull.to` while the camera of the hook pulls back. */
function paneOf(ctx, pull) {
  const pane = ctx.layout.pane;
  if (!pull) return { ...pane, moving: false };
  const p = easeInOut(progress(ctx.frame, pull.at, pull.frames ?? 50));
  const mix = (a, b) => a + (b - a) * p;
  return { ...pane, x: mix(pane.x, pull.to.x), y: mix(pane.y, pull.to.y), scale: mix(pane.scale, pull.to.scale), border: p >= 1, moving: p > 0 && p < 1 };
}

/**
 * Beat fields: `clip` { shot, mark | from, skip, frames, loop }, `pull` { at (scene frame), frames, to { x, y, scale } }:
 * a camera move that scales the picture; only while it runs is the scale not an integer.
 */
/** The frame `t` of `clip`, cut to `crop` and drawn at `x`, `y` at an integer `scale`: { element, source }. */
export async function c64Picture(ctx, clip, t, { x, y, scale, crop }) {
  const [cx, cy, cw, ch] = crop;
  const source = frameUrl(ctx, clip, t);
  const image = await loadImage(source.url);
  const width = Math.round(cw * scale);
  const height = Math.round(ch * scale);
  const front = canvas(width, height);
  front.context.drawImage(image.bitmap, cx, cy, cw, ch, 0, 0, width, height);
  front.element.style.left = `${Math.round(x)}px`;
  front.element.style.top = `${Math.round(y)}px`;
  front.element.dataset.key = image.hash;
  return { element: front.element, source, width, height };
}

async function render(ctx, beat, t) {
  const pane = paneOf(ctx, beat.pull);
  const { element, source, width, height } = await c64Picture(ctx, beat.clip, t, pane);
  if (pane.moving) element.dataset.key += ` ${width}x${height}`;
  element.dataset.pane = "";
  const nodes = [element];

  if (pane.border) nodes.push(h("div", { class: "c64-border", style: box({ x: pane.x - 2, y: pane.y - 2, w: width + 4, h: height + 4 }) }));
  if (source.placeholder) {
    nodes.push(h("div", { class: "placeholder", style: { left: `${Math.max(pane.x, 0) + 24}px`, top: `${Math.max(pane.y, 0) + 160}px` } }, `PLACEHOLDER: shot ${source.placeholder} is not recorded`));
  }
  return nodes;
}

export default { name: "c64", slot: "pane", render };
