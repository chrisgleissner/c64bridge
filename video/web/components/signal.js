// What links the lane to the C64 pane: a packet head on its way, and the line from highlighted text to screen rows.
import { box, h, svg } from "../lib/dom.js";
import { easeOut, progress } from "../lib/ease.js";
import { packetHead, packetKind, TRAVEL_FRAMES } from "./packet.js";

/** The visible picture of the 320 x 200 text window starts here in a recorded frame. */
export const TEXT_ORIGIN = Object.freeze({ x: 32, y: 35 });

/**
 * A packet head that moves from the slot `origin` (default "wire") to the C64 pane in 12 frames.
 * Beat fields: `ref`, `origin`.
 */
const travel = {
  name: "travel",
  slot: "overlay",
  render(ctx, beat, t) {
    if (t >= TRAVEL_FRAMES) return undefined;
    const part = beat.ref.part ?? "request";
    const found = ctx.message(beat.ref);
    const from = ctx.slotRect(beat.origin ?? "wire");
    const pane = ctx.layout.pane;
    const width = 340;
    const to = { x: pane.x + (pane.crop[2] * pane.scale - width) / 2, y: pane.y + pane.crop[3] * pane.scale * 0.72 };
    const p = easeOut(progress(t, 0, TRAVEL_FRAMES));
    const head = packetHead(found, part);
    return h("div", {
      class: `panel mono ${packetKind(found, part)}`,
      "data-moving": true,
      style: { position: "absolute", ...box({ x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p, w: width, h: 52 }), "font-size": "22px" },
    }, h("div", { class: "packet-head" }, head.title));
  },
};

/**
 * Frames the highlighted rows in the C64 pane and draws a line from the first highlighted text line of the lane to
 * them. Beat field: `color` (a CSS value, default the lane colour of a result).
 */
const connector = {
  name: "connector",
  slot: "overlay",
  render(ctx, beat, t) {
    const layer = svg("svg", { class: "overlay", width: ctx.width, height: ctx.height });
    return {
      nodes: [layer],
      after() {
        // The lines of the primary panel; the technical layer may mark the same text.
        const lines = [...ctx.stage.querySelectorAll('[data-slot="panel"] [data-hl]')];
        if (!lines.length) return;
        const pane = ctx.layout.pane;
        const [cx, cy] = pane.crop;
        const draw = progress(t, 0, 12);
        const color = beat.color ?? "var(--ok)";
        const rows = lines.map((line) => ({ row: Number(line.dataset.row), length: Number(line.dataset.length), rect: line.getBoundingClientRect() }));
        const left = pane.x + (TEXT_ORIGIN.x - cx) * pane.scale - 6;
        const right = left + Math.max(...rows.map((entry) => entry.length)) * 8 * pane.scale + 12;
        const top = pane.y + (TEXT_ORIGIN.y - cy + Math.min(...rows.map((entry) => entry.row)) * 8) * pane.scale - 4;
        const bottom = pane.y + (TEXT_ORIGIN.y - cy + (Math.max(...rows.map((entry) => entry.row)) + 1) * 8) * pane.scale + 4;
        layer.append(svg("rect", { x: left, y: top, width: right - left, height: bottom - top, style: `stroke: ${color}; stroke-width: 3; opacity: ${draw}` }));
        const first = rows[0].rect;
        const last = rows.at(-1).rect;
        const from = { x: first.left - 4, y: (first.top + last.bottom) / 2 };
        const to = { x: right, y: (top + bottom) / 2 };
        const bend = pane.x + pane.crop[2] * pane.scale + 22;
        const points = [from, { x: bend, y: from.y }, { x: bend - 60, y: to.y }, to];
        const length = points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - points[i].x, point.y - points[i].y), 0);
        layer.append(svg("polyline", {
          points: points.map((point) => `${point.x},${point.y}`).join(" "),
          style: `stroke: ${color}; stroke-width: 3; stroke-dasharray: ${length}; stroke-dashoffset: ${length * (1 - draw)}`,
        }));
      },
    };
  },
};

export default [travel, connector];
