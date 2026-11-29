// The beam (SPEC.md sections 7.5 and 7.6): the raster stripe that joins the AI agent and the C64. Its bars are those of
// the architecture diagram (`beam` in ../lib/architecture.js), so the video and the landing page show one signature.
import { beam as stripe, icon } from "../lib/architecture.js";
import { box, h } from "../lib/dom.js";
import { easeInOut, progress } from "../lib/ease.js";
import { enter } from "./agent.js";

/** The glow of the beam follows the mixed audio envelope (SPEC.md section 7.5). */
export const glowOf = (ctx) => 0.55 + 0.45 * ctx.envelope(ctx.frame);

/** A pulse takes this many frames for one hop. */
export const HOP_FRAMES = 20;
const PULSE_LENGTH = 40;

const svgRoot = (rect, body, style = {}) => {
  const holder = h("div", { class: "beam", style: { ...box(rect), ...style } });
  holder.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.w}" height="${rect.h}" viewBox="0 0 ${rect.w} ${rect.h}" overflow="visible">${body}</svg>`;
  return holder;
};

/**
 * The 40 px bright segment, `p` (0..1) of the way from `x0` to `x1` (which may lie left of `x0`) at height `y`.
 * Returns SVG markup, empty before and after the hop.
 */
export function pulseMarkup(x0, x1, y, p, color, size = 1) {
  if (p <= 0 || p >= 1) return "";
  const span = Math.abs(x1 - x0);
  const head = p * (span + PULSE_LENGTH);
  const from = Math.max(0, head - PULSE_LENGTH);
  const to = Math.min(span, head);
  const sign = x1 >= x0 ? 1 : -1;
  const d = `M${x0 + sign * from} ${y}L${x0 + sign * to} ${y}`;
  const stroke = (width, colour, opacity = 1) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width * size}" stroke-linecap="round" opacity="${opacity}"/>`;
  return stroke(22, color, 0.16) + stroke(9, color, 0.9) + stroke(3, "var(--text)");
}

/**
 * A stretch of the beam inside `rect` (video pixels), from its left edge to `share` of its width, with a soft glow.
 * `pulses` are [{ at, color, back? }] in scene frames, each running over the whole length.
 */
export function beamStrip(ctx, rect, { share = 1, height = 8, pulses = [], opacity = 1, halo = 1 } = {}) {
  const width = Math.round(rect.w * share);
  if (width <= 0) return undefined;
  const y = rect.h / 2;
  const glow = glowOf(ctx);
  const running = pulses.map((pulse) => {
    const p = (ctx.frame - pulse.at) / (pulse.frames ?? HOP_FRAMES);
    return pulseMarkup(pulse.back ? rect.w : 0, pulse.back ? 0 : rect.w, y, p, pulse.color ?? "var(--agent)");
  }).join("");
  // The beam is drawn by web/lib/architecture.js; `halo` widens its glow.
  const bars = stripe(0, width, y, ctx.frame, glow * (0.6 + 0.4 * halo), height);
  const bloom = "";
  const shine = "";
  return svgRoot(rect, `${bloom}${bars}${shine}${running}`, { opacity: String(opacity) });
}

/**
 * The beam in one chapter colour (cards and end screen): 8 px bars of the colour in three strengths, which move 1 px per
 * frame, a wide glow, and a bright head while it sweeps in. `share` is how much of `rect.w` it covers.
 */
export function accentBeam(ctx, rect, color, { share = 1, height = 16, id = "accent" } = {}) {
  const width = rect.w * share;
  if (width <= 0) return undefined;
  const y = rect.h / 2;
  const glow = glowOf(ctx);
  const sweep = ((ctx.frame * 6) % (width + 480)) - 240;
  const halo = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset="0.5" stop-color="${color}" stop-opacity="0.3"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>` +
    `<linearGradient id="${id}-l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset="0.12" stop-color="${color}"/><stop offset="0.88" stop-color="${color}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>` +
    `<radialGradient id="${id}-h"><stop offset="0" stop-color="#fff" stop-opacity="0.9"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>` +
    `<rect x="0" y="${y - height * 3}" width="${width}" height="${height * 6}" fill="url(#${id})" opacity="${glow.toFixed(3)}"/>`;
  const bars = `<rect x="0" y="${y - 2}" width="${width}" height="4" rx="2" fill="url(#${id}-l)"/><ellipse cx="${sweep}" cy="${y}" rx="160" ry="10" fill="url(#${id}-h)" opacity="0.5"/>`;
  const core = `<rect x="0" y="${y - 0.75}" width="${width}" height="1.5" fill="var(--text)" opacity="${(0.4 * glow).toFixed(3)}"/>`;
  const head = share < 1 ? pulseMarkup(0, rect.w, y, Math.min(0.999, width / (rect.w + PULSE_LENGTH)), color, 1.2) : "";
  return svgRoot(rect, `${halo}<g opacity="${(0.55 + 0.45 * glow).toFixed(3)}">${bars}</g>${core}${head}`);
}

/** The picture of one target: a pixel-art icon of the diagram, or for VICE a recorded VICE screen. */
export async function targetPicture(ctx, target, width, height, color) {
  if (target.id !== "vice") {
    const scale = Math.floor(Math.min(width, height) / 16);
    return svgRoot({ x: 0, y: 0, w: width, h: height }, icon(target.id, (width - 16 * scale) / 2, (height - 16 * scale) / 2, scale, color, "var(--muted)"), { position: "relative" });
  }
  const shot = ctx.shot(target.shot);
  const frame = shot.info.marks[target.mark];
  if (!frame) throw new Error(`shot ${target.shot} has no mark ${target.mark}`);
  const image = await ctx.loadImage(`${shot.base}/frames/${String(frame.first + frame.count - 1).padStart(6, "0")}.png`);
  const canvas = h("canvas", { class: "c64 target-screen", width, height, style: { position: "static" } });
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = false;
  // At scale 1: in a large picture the program's output, in a small one the coloured banner of the ROMs.
  const [x, y] = width >= 180 ? [28, 71] : [0, Math.round(49 - height / 2)];
  context.drawImage(image.bitmap, x, y, width, height, 0, 0, width, height);
  canvas.dataset.key = `${image.hash} ${width}x${height}`;
  return canvas;
}

/** The four targets of the diagram, in its order, with the names that this picture uses. */
export function targetList(names, vice) {
  return ["vice", "c64u", "u64", "u2"].map((id, i) => ({ id, name: names[i], ...(id === "vice" ? vice : {}) }));
}

/**
 * The window of the AI agent in the hook: its title bar and the example request, standing still. Fields: `x`, `y`, `w`,
 * `h`, `title`, `label`, `text`.
 */
const agentWindow = {
  name: "agent-window",
  slot: "overlay",
  render(ctx, beat, t) {
    return h("div", { class: "agent-window", "data-critical": true, "data-fit": true, style: { ...box(beat), ...enter(t) } },
      h("div", { class: "agent-window-bar" }, [0, 1, 2].map(() => h("span", { class: "agent-window-dot", style: { background: "var(--muted)" } })),
        h("span", {}, beat.title)),
      h("div", { class: "agent-window-body" },
        h("div", { class: "label" }, beat.label),
        h("div", { class: "agent-window-text" }, beat.text, h("span", { class: "title-cursor" }))));
  },
};

/**
 * The beam between the agent and the C64, with the name of what joins them. It sweeps in over 15 frames. Fields: `x`,
 * `y`, `w`, `text`, `pulses` [{ at (scene frame) }].
 */
const bridgeBeam = {
  name: "bridge-beam",
  slot: "overlay",
  render(ctx, beat, t) {
    const rect = { x: beat.x, y: beat.y - 40, w: beat.w, h: 80 };
    const share = easeInOut(progress(t, 0, 15));
    return [
      beamStrip(ctx, rect, { share, height: 16, pulses: beat.pulses }),
      h("div", { class: "bridge-name", "data-critical": true, "data-fit": true, style: { ...box({ x: beat.x, y: beat.y - 84, w: beat.w, h: 56 }), ...enter(t - 8), ...(t < 8 ? { visibility: "hidden" } : {}) } }, beat.text),
    ];
  },
};

/** The beam that sweeps across the picture in 30 frames, in a colour. Fields: `y`, `color`, `height`. */
const sweep = {
  name: "sweep",
  slot: "overlay",
  undimmed: true,
  render(ctx, beat, t) {
    return accentBeam(ctx, { x: 0, y: beat.y - 60, w: ctx.width, h: 120 }, beat.color, { share: easeInOut(progress(t, 0, 30)), height: beat.height ?? 10, id: "sweep" });
  },
};

/** A six-frame white flash hides a jump between two recorded game clips. */
const transitionFlash = {
  name: "transition-flash",
  slot: "overlay",
  render(ctx, beat, t) {
    if (t >= (beat.frames ?? 6)) return undefined;
    return h("div", { class: "transition-flash", style: { position: "absolute", inset: "0", background: "white",
      opacity: String(1 - t / (beat.frames ?? 6)), "pointer-events": "none" } });
  },
};

export default [agentWindow, bridgeBeam, sweep, transitionFlash];
