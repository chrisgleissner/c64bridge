// The animated architecture diagram (SPEC.md section 7.6): a pure function from a frame number to an SVG string.
// The video component, the rail and end screen, and the landing-page export all draw it. Without DOM or Node APIs.
import { ARCHITECTURE, TOOL_GROUPS } from "./architecture-model.js";
import { iconGroup } from "./icons.js";
import { easeInOut, easeOut, progress } from "./ease.js";

/** Frames of scene S02. The last frame shows the finished diagram. */
export const ARCHITECTURE_FRAMES = 1740;
/** Pictures in the diagram that are cut from recorded 384 x 272 C64 frames: the lines around the greeting. */
export const GREETING_CROP = Object.freeze({ x: 28, y: 108, w: 176, h: 64 });

/** When things happen, in frames of S02. The captions of timeline.yaml follow the same clock. */
export const TIMES = Object.freeze({
  // Step 1: nodes draw in along the beam.
  reveal: Object.freeze({ user: 20, "user-agent": 32, agent: 44, mcp: 56, bridge: 68, lanes: 80, targets: 92 }),
  // Step 2: the request.
  hop1: 170, mcpOn: 315, mcpSub: 340, hop2: 365,
  // Step 3: into c64bridge. The layers enter one at a time, `layerEvery` frames apart, then the request passes them;
  // the tool grid stays at rest for more than 4 s, 6 s at the pace of the full cut (SPEC.md section 9.3).
  zoomIn: 545, layers: 585, layerEvery: 24, inner: 735, perLayer: 20,
  // Step 4: out, and along the TCP lane to VICE.
  zoomOut: 875, tcp: 950, viceRun: 995,
  // The targets light while their caption is read, then the three results travel back.
  targetsDim: 1120, targets: 1145, results: 1500, travel: 40, spacing: 38,
});

/** `TIMES` at the pace of a scene: every time and interval stretched; the travel of a token is an animation and is not. */
export function timesOf(pace = 1) {
  if (pace === 1) return TIMES;
  const at = (value) => Math.round(value * pace);
  return Object.freeze(Object.fromEntries(Object.entries(TIMES).map(([name, value]) => [name,
    name === "travel" ? value : typeof value === "number" ? at(value)
      : Object.freeze(Object.fromEntries(Object.entries(value).map(([key, frame]) => [key, at(frame)])))])));
}

export function defaultBeats(times = TIMES) {
  return Object.freeze({
    targets: Object.freeze([0, 1, 2, 3].map((i) => times.targets + i * times.spacing)),
    results: Object.freeze([0, 1, 2].map((i) => times.results + i * times.spacing)),
  });
}

export const DEFAULT_BEATS = defaultBeats();

/**
 * What is read in the diagram while its camera rests, for acceptance check 15: [{ name, texts, rests: [[from, to]],
 * overview? }] in frames of the scene. `overview`: an all-tools picture, which rests at least that many seconds.
 */
export function restStates(pace = 1) {
  const times = timesOf(pace);
  const frames = Math.round(ARCHITECTURE_FRAMES * pace);
  const tools = ARCHITECTURE.layers.findIndex((layer) => layer.names);
  const arrived = times.zoomIn + ZOOM_FRAMES;
  const labels = [...ARCHITECTURE.nodes, ...ARCHITECTURE.edges, ...ARCHITECTURE.targets];
  return [
    { name: "diagram", texts: labels.map((entry) => [entry.primary].flat().join(" ")),
      rests: [[times.reveal.targets + 15, times.zoomIn], [times.zoomOut + ZOOM_FRAMES, frames]] },
    { name: "inside c64bridge", texts: ARCHITECTURE.layers.map((layer) => layer.primary), rests: [[arrived, times.zoomOut]] },
    // The grid of all tools: from the entrance of its layer until the camera leaves.
    { name: "tool grid", texts: [], overview: 6, rests: [[Math.max(arrived, times.layers + tools * times.layerEvery + 12), times.zoomOut]] },
  ];
}

/** The times of the frame being drawn: `architectureFrame` sets them from its `pace`. */
let T = TIMES;

/** The settled frame of each step of section 4a (1 nodes, 2 request, 3 inside, 4 VICE, 5 results, 6 targets). */
export const STEP_FRAMES = Object.freeze({ 1: 140, 2: 420, 3: 845, 4: 1090, 5: ARCHITECTURE_FRAMES - 1, 6: 1340 });

const ZOOM_FRAMES = 50;
const SCALE = 2.2;
const CENTRE = Object.freeze({ x: 960, y: 490 });
const BEAM_Y = CENTRE.y;
const BOX = Object.freeze({ x: 740, y: 300, w: 440, h: 380 });
const NODES = Object.freeze({
  user: Object.freeze({ x: 75, y: 400, w: 130, h: 180 }),
  agent: Object.freeze({ x: 335, y: 380, w: 270, h: 220 }),
  bridge: BOX,
});
const TILE = Object.freeze({ x: 1480, w: 380, h: 190 });
const TILE_Y = Object.freeze({ vice: 72, c64u: 282, u64: 492, u2: 702 });
const LAYER_RECTS = Object.freeze([[332, 42], [378, 42], [424, 112], [540, 42], [586, 42], [632, 42]]
  .map(([y, h]) => Object.freeze({ x: 750, y, w: 420, h })));
/** The layers are structure: neutral (colour semantics, SPEC.md section 7.2). */
const LAYER_COLORS = [15, 15, 15, 15, 15, 15];

const c64 = (index) => `var(--ui-${index})`;
/** Every link to a device belongs to the C64 side. */
const LANE = Object.freeze({ tcp: "var(--bm)", http: "var(--bm)", udp: "var(--bm)" });

const LANES = Object.freeze({
  tcp: [[[BOX.x + BOX.w, 350], [1440, 350], [1440, 167], [TILE.x, 167]]],
  http: [
    [[1180, 500], [1450, 500], [1450, 360], [TILE.x, 360]],
    [[1450, 500], [1450, 570], [TILE.x, 570]],
    [[1450, 500], [1450, 780], [TILE.x, 780]],
  ],
  // From the tiles back to c64bridge.
  udp: [
    [[TILE.x, 408], [1418, 408], [1418, 648], [1186, 648]],
    [[TILE.x, 618], [1418, 618], [1418, 648]],
  ],
});

const n = (value) => Math.round(value * 100) / 100;
const lerp = (a, b, p) => a + (b - a) * p;
const escapeXml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function attrs(values) {
  return Object.entries(values).filter(([, value]) => value !== undefined)
    .map(([name, value]) => ` ${name}="${escapeXml(typeof value === "number" ? n(value) : value)}"`).join("");
}

const el = (tag, values, ...children) => {
  const inner = children.flat(Infinity).filter(Boolean).join("");
  return inner ? `<${tag}${attrs(values)}>${inner}</${tag}>` : `<${tag}${attrs(values)}/>`;
};
/** A group; nothing at all when it is invisible. */
const group = (opacity, ...children) => (opacity <= 0.001 ? "" : el("g", { opacity: opacity < 0.999 ? opacity : undefined }, ...children));
/** A rectangle with the soft corners of the design system (web/style.css): at most 14 px, less on small shapes. */
const rect = (r, values) => el("rect", { x: r.x, y: r.y, width: r.w, height: r.h, rx: n(Math.min(14, r.w / 4, r.h / 4)), ...values });

function text(x, y, content, { size, weight = 500, mono = false, fill = "var(--text)", anchor = "middle", opacity } = {}) {
  return `<text${attrs({
    x, y, "font-size": size, "font-weight": mono && weight === 500 ? 400 : weight, fill, "text-anchor": anchor, opacity,
    "font-family": mono ? "'JetBrains Mono', monospace" : "'Space Grotesk', sans-serif",
  })} data-critical="true">${Array.isArray(content) ? content.join("") : escapeXml(content)}</text>`;
}

/** Lines of text, `pitch` apart. */
const lines = (x, y, list, pitch, options) => list.map((line, i) => text(x, y + i * pitch, line, options)).join("");

/** An icon of the shared set (web/lib/icons.js), as large as a 16-cell pixel icon at `scale` was. */
export function icon(name, x, y, scale, accent) {
  return iconGroup(name, x, y, 16 * scale, accent);
}

/** The columns of the tool grid: Run and Sound, Look inside and Knowledge, Disks and devices. */
const TOOL_COLUMNS = [[0, 2], [1, 4], [3]];

/** Where tool `name` stands in the tool layer, in box coordinates: { x, y, color }; x is the left edge of its icon. */
export function toolSlot(name) {
  const r = LAYER_RECTS[2];
  for (const [c, groups] of TOOL_COLUMNS.entries()) {
    const names = groups.flatMap((g) => TOOL_GROUPS[g].tools.map((tool) => ({ tool, color: TOOL_GROUPS[g].color })));
    const k = names.findIndex((entry) => entry.tool === name);
    if (k >= 0) return { x: r.x + 14 + c * 138, y: r.y + 33 + k * 14, color: names[k].color };
  }
  throw new Error(`no tool group holds ${name}`);
}

/** A C64 picture as paths, one per colour, from `colorAt(x, y)`: { width, height, background, fills: [[colour, d]] }. */
export function pixelPicture(width, height, colorAt) {
  const rows = Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => colorAt(x, y)));
  const counts = new Map();
  for (const row of rows) for (const color of row) counts.set(color, (counts.get(color) ?? 0) + 1);
  const background = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const fills = new Map();
  rows.forEach((row, y) => {
    for (let x = 0, end = 0; x < width; x = end) {
      for (end = x + 1; end < width && row[end] === row[x]; end += 1);
      if (row[x] !== background) fills.set(row[x], `${fills.get(row[x]) ?? ""}M${x} ${y}h${end - x}v1h${x - end}z`);
    }
  });
  return { width, height, background, fills: [...fills] };
}

function picture(found, x, y, scale) {
  if (!found) return "";
  return el("g", { transform: `translate(${n(x)} ${n(y)}) scale(${n(scale)})`, "shape-rendering": "crispEdges" },
    el("rect", { width: found.width, height: found.height, fill: found.background }),
    found.fills.map(([fill, d]) => el("path", { d, fill })));
}

const asText = (code) => (code >= 1 && code <= 26 ? String.fromCharCode(64 + code) : code >= 32 && code < 64 ? String.fromCharCode(code) : " ");

/**
 * The screen memory that holds `word`, from the monitor frames of a recorded screen read (web/lib/trace.js
 * `monitorFrames`): { address, bytes }, as many bytes as the word has characters.
 */
export function screenMemory(frames, word = "HELLO") {
  for (const frame of frames) {
    if (frame.dir !== "s2c" || frame.name !== "memory get" || frame.len < 1002) continue;
    // 12 bytes of response header, then the length of the block.
    const data = frame.bytes.subarray(14, frame.known);
    const found = Array.from(data, asText).join("").indexOf(word);
    if (found >= 0) return { address: 0x0400 + found, bytes: Array.from(data.subarray(found, found + word.length)) };
  }
  throw new Error(`the recorded screen memory does not hold ${word}`);
}

/** Column pairs of web/lib/wav.js scaled to -1..1. */
export function waveShape(columns) {
  const top = Math.max(1, ...columns.flat().map(Math.abs));
  return columns.map(([low, high]) => [n(low / top), n(high / top)]);
}

// ---------------------------------------------------------------------------------------------- lines and pulses

/** An orthogonal path with rounded corners. */
function route(points, radius = 18) {
  return points.map(([x, y], i) => {
    if (i === 0) return `M${x} ${y}`;
    if (i === points.length - 1) return `L${x} ${y}`;
    const toward = ([px, py]) => {
      const length = Math.hypot(px - x, py - y);
      const r = Math.min(radius, length / 2);
      return [n(x + ((px - x) / length) * r), n(y + ((py - y) / length) * r)];
    };
    const [a, b] = toward(points[i - 1]);
    const [c, d] = toward(points[i + 1]);
    return `L${a} ${b}Q${x} ${y} ${c} ${d}`;
  }).join("");
}

const segmentLengths = (points) => points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
const polylineLength = (points) => segmentLengths(points).reduce((sum, length) => sum + length, 0);

function pointAt(points, distance) {
  let left = Math.max(0, distance);
  const found = segmentLengths(points);
  for (let i = 0; i < found.length; i += 1) {
    if (left <= found[i] || i === found.length - 1) {
      const p = found[i] ? Math.min(1, left / found[i]) : 0;
      return [lerp(points[i][0], points[i + 1][0], p), lerp(points[i][1], points[i + 1][1], p)];
    }
    left -= found[i];
  }
  return points[0];
}

/** The 40 px bright segment, `p` (0..1) of the way along `points`. */
function pulse(points, p, color) {
  if (p <= 0 || p >= 1) return "";
  const length = polylineLength(points);
  const head = p * (length + 40);
  const from = Math.max(0, head - 40);
  const to = Math.min(length, head);
  let travelled = 0;
  const inner = segmentLengths(points).flatMap((part, i) => {
    travelled += part;
    return travelled > from && travelled < to ? [points[i + 1]] : [];
  });
  const d = [pointAt(points, from), ...inner, pointAt(points, to)].map(([x, y], i) => `${i ? "L" : "M"}${n(x)} ${n(y)}`).join("");
  const stroke = (width, colour, opacity) => el("path", { d, fill: "none", stroke: colour, "stroke-width": width, "stroke-linecap": "round", opacity });
  return stroke(28, color, 0.28) + stroke(14, color) + stroke(6, "var(--text)");
}

/** The colours of the beam, in the order in which they flow along it: one harmonious loop of the accents. */
/** The beam is one neutral light; only its shimmer moves (no hue of its own). */
const BEAM_FLOW = [12, 15, 1, 15, 12];

/**
 * The beam from `x0` to `x1`: a thin tube of light whose colours flow 2 px per frame, a soft halo, a fine bright line
 * along its top and a highlight that travels along it. `glow` (0.55..1) follows the music.
 */
export function beam(x0, x1, y, frame, glow = 1, height = 8) {
  if (x1 <= x0) return "";
  const id = `beam-${Math.round(x0)}-${Math.round(y)}-${Math.round(height)}`;
  const period = 1200;
  const shift = (frame * 2) % period;
  const core = Math.max(3, height * 0.6);
  const length = x1 - x0;
  const sweep = x0 + ((frame * 6) % (length + 480)) - 240;
  const stops = BEAM_FLOW.map((c, i) => `<stop offset="${n(i / (BEAM_FLOW.length - 1))}" stop-color="var(--ui-${c})"/>`).join("");
  const defs = `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(x0 - shift)}" y1="0" x2="${n(x0 - shift + period)}" y2="0" spreadMethod="repeat">${stops}</linearGradient>` +
    `<radialGradient id="${id}-h"><stop offset="0" stop-color="#fff" stop-opacity="0.85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<clipPath id="${id}-c"><rect x="${n(x0)}" y="${n(y - height * 4)}" width="${n(length)}" height="${n(height * 8)}"/></clipPath></defs>`;
  const bar = (h, opacity) => el("rect", { x: x0, y: y - h / 2, width: length, height: h, rx: h / 2, fill: `url(#${id})`, opacity });
  return defs + el("g", { opacity: glow, "clip-path": `url(#${id}-c)` },
    bar(height * 6, 0.08), bar(height * 2.4, 0.22), bar(core, 1),
    el("rect", { x: x0, y: y - core / 2, width: length, height: Math.max(1, core / 3), rx: 0.5, fill: "var(--text)", opacity: 0.35 }),
    el("ellipse", { cx: sweep, cy: y, rx: 140, ry: height * 1.6, fill: `url(#${id}-h)`, opacity: 0.55 }));
}

function arrow([x, y], direction, color) {
  const d = direction > 0 ? `M${x} ${y}l-12 -7v14z` : `M${x} ${y}l12 -7v14z`;
  return el("path", { d, fill: color });
}

/** A label that rides on a pulse: a filled plate centred at (x, y). */
function chip(x, y, label, color, opacity = 1) {
  const w = label.length * 14 + 36;
  return group(opacity, rect({ x: x - w / 2, y: y - 22, w, h: 44 }, { fill: "var(--bg)", rx: 22 }),
    rect({ x: x - w / 2, y: y - 22, w, h: 44 }, { fill: color, "fill-opacity": 0.2, stroke: color, "stroke-width": 1.5, rx: 22 }),
    text(x, y + 9, label, { size: 26, weight: 700, fill: color }));
}

/** A panel that draws its border (15 frames) and then shows its content. No other label may lie over it. */
function node(id, r, drawn, color, fill, content, width = 3) {
  if (drawn <= 0) return "";
  const surface = fill === "var(--panel)" ? "url(#arch-surface)" : fill;
  return el("g", { "data-tile": id },
    group(progress(drawn, 0.4, 0.6), rect(r, { fill: surface }), rect(r, { fill: "none", stroke: color, "stroke-width": 12, opacity: 0.07 })),
    rect(r, { fill: "none", stroke: color, "stroke-width": Math.max(1.5, width - 1), "stroke-opacity": 0.85, pathLength: 1, "stroke-dasharray": `${n(drawn)} 1` }),
    group(progress(drawn, 0.5, 0.5), content));
}

/** The gradient of every panel surface; each diagram carries its own copy, so the id may repeat on a page. */
const SURFACE = '<defs><linearGradient id="arch-surface" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--panel-2)"/><stop offset="1" stop-color="var(--panel)"/></linearGradient></defs>';

// ---------------------------------------------------------------------------------------------- the full diagram

function clock(t) {
  const shown = (start, length = 15) => easeOut(progress(t, start, length));
  const secondary = (id) => shown(T.reveal[id] + 25);
  return { shown, secondary };
}

function userAndAgent(t, beats) {
  const { shown, secondary } = clock(t);
  const [user, agent] = ARCHITECTURE.nodes;
  const arrived = beats.results.at(-1) + T.travel;
  const asked = progress(t, T.hop1 + 18, 8);
  const answered = progress(t, arrived, 8);
  const u = NODES.user;
  const a = NODES.agent;
  const cx = a.x + a.w / 2;
  return node("user", u, shown(T.reveal.user), "var(--muted)", "var(--panel)",
    icon("user", u.x + 17, u.y + 18, 6, "var(--text)") + text(u.x + u.w / 2, u.y + u.h - 22, user.primary, { size: 36, weight: 700 })) +
    node("agent", a, shown(T.reveal.agent), answered > 0 ? "var(--ok)" : "var(--agent)", "var(--panel)",
      el("path", { d: `M${a.x + 1} ${a.y + 35}V${a.y + 15}a14 14 0 0 1 14 -14H${a.x + a.w - 15}a14 14 0 0 1 14 14V${a.y + 35}Z`, fill: answered > 0 ? "var(--ok)" : "var(--agent)", opacity: 0.12 + 0.3 * Math.max(asked, answered) }) +
      [0, 1, 2].map((i) => el("circle", { cx: a.x + 20 + i * 18, cy: a.y + 18, r: 5, fill: "var(--text)", opacity: 0.45 })).join("") +
      text(a.x + a.w - 16, a.y + 28, ">_", { size: 22, mono: true, weight: 700, anchor: "end" }) +
      text(cx, a.y + 88, agent.primary, { size: 34, weight: 700 }) +
      group(secondary("agent"), lines(cx, a.y + 146, agent.secondary, 26, { size: 20, fill: "var(--muted)" }))) +
    (answered > 0 && t < arrived + 30 ? rect({ x: a.x - 8 - 14 * progress(t, arrived, 30), y: a.y - 8 - 14 * progress(t, arrived, 30), w: a.w + 16 + 28 * progress(t, arrived, 30), h: a.h + 16 + 28 * progress(t, arrived, 30) },
      { fill: "none", stroke: "var(--ok)", "stroke-width": 2, opacity: 1 - progress(t, arrived, 30) }) : "");
}

function requestEdges(t) {
  const { shown, secondary } = clock(t);
  const [plain, mcp] = ARCHITECTURE.edges;
  const mcpLit = progress(t, T.mcpOn, 8);
  const mcpSub = progress(t, T.mcpSub, 15);
  return group(shown(T.reveal["user-agent"]),
    arrow([NODES.agent.x - 2, BEAM_Y], 1, "var(--text)"),
    text((NODES.user.x + NODES.user.w + NODES.agent.x) / 2, BEAM_Y - 24, plain.primary, { size: 22 })) +
    group(shown(T.reveal.mcp),
      arrow([BOX.x - 2, BEAM_Y], 1, "var(--rpc)"), arrow([NODES.agent.x + NODES.agent.w + 2, BEAM_Y], -1, "var(--rpc)"),
      text(672, BEAM_Y - 24, mcp.primary, { size: 34, weight: 700, fill: mcpLit > 0 ? "var(--rpc)" : "var(--text)" }),
      // The transport note explains the request and leaves before the camera goes inside.
      group(secondary("mcp") * (0.75 + 0.25 * mcpSub) * (1 - progress(t, T.zoomIn, 15)),
        el("path", { d: `M672 ${BEAM_Y + 14}V612`, stroke: "var(--rpc)", "stroke-width": 2, "stroke-dasharray": "3 5", fill: "none" }),
        lines(620, 636, mcp.secondary, 27, { size: 21, fill: mcpSub > 0 ? "var(--text)" : "var(--muted)" })));
}

function lanes(t, beats) {
  const { shown, secondary } = clock(t);
  const reveal = shown(T.reveal.lanes);
  if (reveal <= 0) return "";
  const [, , tcp, http, udp] = ARCHITECTURE.edges;
  const dimAgain = progress(t, T.targetsDim, 15);
  const tcpLit = Math.max(progress(t, T.tcp, 20) * (1 - 0.65 * dimAgain), progress(t, beats.targets[0], 8));
  const lit = [1, 2, 3].map((i) => progress(t, beats.targets[i], 8));
  const line = (points, color, level, dashed) => el("path", {
    d: route(points), fill: "none", stroke: color, "stroke-width": 2.5 + 1.5 * level, opacity: 0.3 + 0.7 * level,
    ...(dashed ? { "stroke-dasharray": "12 7" } : reveal < 1 ? { pathLength: 1, "stroke-dasharray": `${n(reveal)} 1` } : {}),
  });
  // A dark edge below a line, so that crossing lines stay apart.
  const halo = (points) => el("path", { d: route(points), fill: "none", stroke: "var(--bg)", "stroke-width": 10 });
  const label = (edge, color, level, primary, y, subY) => group(reveal,
    // The protocol details (port, header, UDP) belong to the technical layer; the overview names the lane only.
    lines(1195, y, primary, 28, { size: 24, weight: 700, fill: `color-mix(in srgb, ${color} 60%, var(--text))`, anchor: "start", opacity: 0.7 + 0.3 * level }));
  const tile = (index) => 0.38 + 0.62 * index;
  return group(reveal,
    // Lit branches are drawn last, above the dim ones that share a trunk.
    [...LANES.http.map((points, i) => [points, lit[i]])].sort((a, b) => a[1] - b[1]).map(([points, level]) => line(points, LANE.http, level)),
    LANES.udp.map((points, i) => [points, lit[i]]).sort((a, b) => a[1] - b[1]).map(([points, level]) => halo(points) + line(points, LANE.udp, level, true)),
    line(LANES.tcp[0], LANE.tcp, tcpLit),
    group(tile(tcpLit), arrow([TILE.x - 1, 167], 1, LANE.tcp)),
    [360, 570, 780].map((y, i) => group(tile(lit[i]), arrow([TILE.x - 1, y], 1, LANE.http))),
    group(tile(lit[0]), arrow([BOX.x + BOX.w + 2, 648], -1, LANE.udp))) +
    pulse(LANES.tcp[0], (t - T.tcp) / 20, LANE.tcp) +
    [0, 1, 2].map((i) => pulse(LANES.http[i], (t - beats.targets[i + 1]) / 20, LANE.http)).join("") +
    [0, 1].map((i) => pulse(LANES.udp[i], (t - beats.targets[i + 1] - 12) / 20, LANE.udp)).join("") +
    label(tcp, LANE.tcp, tcpLit, [tcp.primary], 332, 378) +
    label(http, LANE.http, lit[0], [http.primary], 482, 528) +
    label(udp, LANE.udp, lit[0], ["video and", "audio streams"], 600, 678);
}

function targets(t, beats, data) {
  const { shown, secondary } = clock(t);
  const drawn = shown(T.reveal.targets);
  const dimAgain = progress(t, T.targetsDim, 15);
  return ARCHITECTURE.targets.map((target, i) => {
    const y = TILE_Y[target.id];
    const color = i === 0 ? LANE.tcp : LANE.http;
    const early = i === 0 ? progress(t, T.tcp + 18, 8) * (1 - dimAgain) : 0;
    const level = Math.max(early, progress(t, beats.targets[i], 8));
    const r = { x: TILE.x, y, w: TILE.w, h: TILE.h };
    const cx = TILE.x + TILE.w / 2;
    const body = i === 0
      ? picture(data.vice, TILE.x + (TILE.w - 352) / 2, y + 9, 2) + (data.vice ? "" : icon("c64u", cx - 48, y + 20, 6, color)) +
        text(cx, y + 172, target.primary[0], { size: 30, weight: 700 })
      : icon(target.id, TILE.x + 22, y + 47, 6, level > 0 ? color : "var(--muted)", level > 0 ? "var(--text)" : "color-mix(in srgb, var(--muted) 40%, var(--panel))") +
        lines(TILE.x + 134, y + (target.secondary ? 70 : 106), target.primary, 36, { size: 31, weight: 700, anchor: "start" }) +
        (target.secondary ? group(secondary("targets"), lines(TILE.x + 134, y + 146, target.secondary, 26, { size: 21, fill: "var(--muted)", anchor: "start" })) : "");
    const flash = progress(t, beats.targets[i], 24);
    return node(target.id, r, drawn, level > 0.5 ? color : "var(--muted)", "var(--panel)", group(0.65 + 0.35 * level, body), 3 + 2 * level) +
      (flash > 0 && flash < 1 ? rect({ x: r.x - 12 * flash, y: r.y - 12 * flash, w: r.w + 24 * flash, h: r.h + 24 * flash }, { fill: "none", stroke: color, "stroke-width": 4, opacity: 1 - flash }) : "");
  }).join("");
}

const layerStart = (i) => T.inner + i * T.perLayer;

function bridge(t, data, z) {
  const { shown, secondary } = clock(t);
  const [, , own] = ARCHITECTURE.nodes;
  // What the overview says below the name leaves as the camera goes in, and returns as it comes out.
  const face = 1 - progress(z, 0.15, 0.7);
  const reached = progress(t, T.hop2 + 18, 8);
  const cx = BOX.x + BOX.w / 2;
  // One name: large in the overview, a heading above the layers inside.
  const name = text(cx, lerp(422, 322, z), own.primary, { size: lerp(76, 19, z), weight: 700 });
  const overview = group(secondary("bridge"), lines(cx, 548, own.secondary, 34, { size: 26, fill: "var(--muted)" })) +
    "";
  return node("bridge", BOX, shown(T.reveal.bridge), c64(14), "var(--panel)",
    rect({ x: BOX.x, y: BOX.y, w: BOX.w, h: BOX.h }, { fill: c64(14), opacity: 0.12 * reached * face }) +
    group(face, overview) + layers(t, data) + name, 3 + reached);
}

function layers(t, data) {
  const leave = 1 - progress(t, T.zoomOut, 20);
  return ARCHITECTURE.layers.map((layer, i) => {
    const r = LAYER_RECTS[i];
    const entered = progress(t, T.layers + i * T.layerEvery, 12) * leave;
    if (entered <= 0) return "";
    const active = progress(t, layerStart(i), 8) * (1 - progress(t, layerStart(i + 1), 8));
    const passed = progress(t, layerStart(i), 8);
    const color = c64(LAYER_COLORS[i]);
    const source = group(progress(t, T.layers + 12 + i * T.layerEvery, 10),
      text(r.x + r.w - 8, r.y + 15, layer.files.join(" · "), { size: 9, mono: true, fill: "var(--muted)", anchor: "end" }));
    let detail;
    if (layer.names) {
      detail = layer.names.map((name) => {
        const slot = toolSlot(name);
        const chosen = name === "c64_program" ? passed : 0;
        return (chosen > 0 ? rect({ x: slot.x - 3, y: slot.y - 10, w: 128, h: 13.5 }, { fill: c64(7), opacity: chosen, rx: 3 }) : "") +
          icon(name, slot.x, slot.y - 8.6, 0.6, chosen > 0.5 ? "var(--bg)" : c64(slot.color)) +
          text(slot.x + 13, slot.y, name, { size: 9.4, mono: true, weight: chosen > 0.5 ? 700 : 500, fill: chosen > 0.5 ? "var(--bg)" : "var(--text)", anchor: "start" });
      }).join("");
    } else {
      let content = escapeXml(layer.secondary.replace("{tools}", data.tools));
      if (layer.id === "backend" && passed > 0.5) content = content.replace("vice", `<tspan fill="${c64(14)}" font-weight="700">vice</tspan>`);
      detail = text(r.x + 14, r.y + 33, [content], { size: 10, anchor: "start", fill: "var(--text)", opacity: 0.88 });
    }
    return group(entered,
      rect(r, { fill: "var(--bg)" }),
      rect(r, { fill: color, opacity: 0.25 * active }),
      active > 0 ? rect(r, { fill: "none", stroke: color, "stroke-width": 1.4, opacity: active }) : "",
      rect({ x: r.x, y: r.y, w: 5, h: r.h }, { fill: color }),
      text(r.x + 14, r.y + 17, layer.primary, { size: 13.5, weight: 700, anchor: "start" }),
      source, detail);
  }).join("");
}

/** The request on its way through the layers, in box coordinates. */
function innerPulse(t) {
  const end = layerStart(ARCHITECTURE.layers.length);
  if (t < T.inner || t >= end) return "";
  const i = Math.floor((t - T.inner) / T.perLayer);
  const r = LAYER_RECTS[i];
  const y = lerp(r.y, r.y + r.h, (t - layerStart(i)) / T.perLayer);
  const bar = (width, color, opacity) => el("path", { d: `M745 ${n(Math.max(LAYER_RECTS[0].y, y - 24))}V${n(y)}`, stroke: color, "stroke-width": width, "stroke-linecap": "round", fill: "none", opacity });
  return bar(9, c64(7), 0.35) + bar(4.5, c64(7)) + bar(2, "var(--text)");
}

/** "your request" travels above the nodes: to the agent, then to c64bridge. */
function requestChip(t) {
  const first = easeInOut(progress(t, T.hop1, 20));
  const second = easeInOut(progress(t, T.hop2, 20));
  const opacity = progress(t, T.hop1 - 8, 8) * (1 - progress(t, T.zoomIn, 10));
  if (opacity <= 0) return "";
  const x = lerp(lerp(140, 470, first), 960, second);
  const y = 250;
  const target = second > 0.5 ? BOX.y : first > 0.5 ? NODES.agent.y : NODES.user.y;
  return group(opacity, el("path", { d: `M${n(x)} ${y + 22}V${target}`, stroke: c64(7), "stroke-width": 3, "stroke-dasharray": "4 6", fill: "none" }),
    chip(x, y, ARCHITECTURE.chips[0].primary, c64(7)));
}

/** The chips beside the zoomed box, in screen coordinates. */
function layerChips(t) {
  const at = { checked: 1, tool: 2, device: 4 };
  return ARCHITECTURE.chips.filter((entry) => entry.id in at).map((entry) => {
    const i = at[entry.id];
    const r = LAYER_RECTS[i];
    const opacity = progress(t, layerStart(i), 8) * (1 - progress(t, T.zoomOut - 8, 8));
    const y = CENTRE.y + (r.y + r.h / 2 - CENTRE.y) * SCALE;
    const edge = CENTRE.x + (BOX.x + BOX.w - CENTRE.x) * SCALE;
    const x = edge + 36 + (entry.primary.length * 14 + 36) / 2;
    return group(opacity, el("path", { d: `M${n(edge - 20)} ${n(y)}h60`, stroke: c64(LAYER_COLORS[i]), "stroke-width": 4, fill: "none" }),
      chip(x + 8 * (1 - opacity), y, entry.primary, c64(LAYER_COLORS[i])));
  }).join("");
}

/**
 * The three results stand above the agent, the first one lowest. They travel along the height of the highest place,
 * which lies above every box and label that they pass, and come down onto the agent.
 */
const TOKEN = Object.freeze({ w: 340, h: 84, x: 300, y: [260, 168, 76], scale: 0.75 });

function tokenContent(id, data) {
  if (id === "screen") return picture(data.screen, 146, 10, 1);
  if (id === "memory") {
    if (!data.memory) return "";
    const hex = (value, digits) => value.toString(16).toUpperCase().padStart(digits, "0");
    return text(146, 34, `RAM $${hex(data.memory.address, 4)}`, { size: 22, mono: true, fill: "var(--muted)", anchor: "start" }) +
      text(146, 65, data.memory.bytes.slice(0, 5).map((byte) => hex(byte, 2)).join(" "), { size: 22, mono: true, weight: 700, anchor: "start" });
  }
  if (!data.wave) return "";
  const step = 178 / data.wave.length;
  const d = data.wave.map(([low, high], i) => `M${n(146 + i * step)} ${n(42 - high * 29)}V${n(42 - low * 29 + 2)}`).join("");
  return el("path", { d, stroke: c64(3), "stroke-width": step + 0.6, fill: "none" });
}

function results(t, beats, data) {
  const flight = TOKEN.y[2] + TOKEN.h / 2;
  const column = TOKEN.x + TOKEN.w / 2;
  const from = TILE.x - 16 - (TOKEN.w * TOKEN.scale) / 2;
  const shown = ARCHITECTURE.chips.slice(-3).map((entry, i) => ({ entry, i, start: beats.results[i] })).filter(({ start }) => t >= start);
  // The pulses run a few frames ahead of the results that ride on them, and below all of them.
  const pulses = shown.map(({ start }) => pulse([[TILE.x, flight], [column, flight], [column, NODES.agent.y]], easeInOut(progress(t, start - 7, T.travel)), "var(--bm)"));
  const tokens = shown.map(({ entry, i, start }) => {
    const p = easeInOut(progress(t, start, T.travel));
    const park = TOKEN.y[i] + TOKEN.h / 2;
    const path = [[from, flight], [column, flight], [column, park]];
    const [x, y] = pointAt(path, p * polylineLength(path));
    const scale = TOKEN.scale + (1 - TOKEN.scale) * p;
    const arrived = progress(t, start + T.travel, 8);
    const color = "var(--bm)";
    return el("g", { "data-tile": entry.id, "data-moving": p < 1 ? "true" : undefined, transform: `translate(${n(x - (TOKEN.w * scale) / 2)} ${n(y - (TOKEN.h * scale) / 2)}) scale(${n(scale)})`, opacity: n(progress(t, start, 6)) },
      rect({ x: 0, y: 0, w: TOKEN.w, h: TOKEN.h }, { fill: "url(#arch-surface)", stroke: arrived > 0.5 ? "var(--ok)" : color, "stroke-width": 1.5, "stroke-opacity": 0.8 }),
      rect({ x: 10, y: 20, w: 122, h: 44 }, { fill: color, "fill-opacity": 0.18, stroke: color, "stroke-width": 1.2, rx: 10 }),
      text(71, 51, entry.primary, { size: 26, weight: 700, fill: color }),
      tokenContent(entry.id, data));
  });
  return pulses.join("") + tokens.join("");
}

function fullDiagram(t, beamFrame, { zoom, beats, data, glow }) {
  const z = zoom ?? easeInOut(progress(t, T.zoomIn, ZOOM_FRAMES)) - easeInOut(progress(t, T.zoomOut, ZOOM_FRAMES));
  const scale = 1 + (SCALE - 1) * z;
  const camera = z > 0 ? `translate(${CENTRE.x} ${CENTRE.y}) scale(${n(scale * 1000) / 1000}) translate(${-CENTRE.x} ${-CENTRE.y})` : undefined;
  const outer = 1 - Math.min(1, z * 1.25);
  const sweep = easeOut(progress(t, 0, 80));
  const hops = [[[NODES.user.x + NODES.user.w, BEAM_Y], [NODES.agent.x, BEAM_Y]], [[NODES.agent.x + NODES.agent.w, BEAM_Y], [BOX.x, BEAM_Y]]];
  // While the camera moves, the diagram is in transit.
  return el("g", { transform: camera, "data-moving": z > 0 && z < 1 ? "true" : undefined },
    group(1 - 0.65 * z, beam(NODES.user.x + NODES.user.w, lerp(NODES.user.x + NODES.user.w, BOX.x, sweep), BEAM_Y, beamFrame, glow)),
    group(outer, requestEdges(t), userAndAgent(t, beats), lanes(t, beats), targets(t, beats, data),
      pulse(hops[0], (t - T.hop1) / 20, c64(7)), pulse(hops[1], (t - T.hop2) / 20, c64(7))),
    bridge(t, data, z), innerPulse(t)) +
    requestChip(t) + layerChips(t) + results(t, beats, data);
}

// ---------------------------------------------------------------------------------------------- the reduced form

const REDUCED_NODES = ["user", "agent", "bridge", "vice"];

/**
 * The outer nodes only, as one row on the beam, for the rail, the hook and the end screen. `step` is the index of the
 * active hop (between node `step` and the next); `t` counts the frames of its pulse (20 per hop).
 */
function reducedDiagram(t, beamFrame, { width, height, nodes = REDUCED_NODES, step, reverse, glow, column, pulseFrame, quiet }) {
  if (column) return columnDiagram(beamFrame, { width, height, step, pulseFrame, quiet, glow });
  const found = [...ARCHITECTURE.nodes, ...ARCHITECTURE.targets];
  const row = nodes.map((id) => {
    const entry = found.find((item) => item.id === id);
    if (!entry) throw new Error(`the diagram has no node ${id}`);
    return { id, label: [entry.primary].flat().join(" "), target: ARCHITECTURE.targets.includes(entry) };
  });
  // Space Grotesk 700 is about 0.58 em wide per character.
  const widthAt = (size) => row.reduce((sum, item) => sum + (item.label.length * 0.58 + 1.4) * size, 0) + (row.length - 1) * 2 * size;
  const size = Math.min(height * 0.3, 34, (34 * width) / widthAt(34));
  const widths = row.map((item) => (item.label.length * 0.58 + 1.4) * size);
  // Targets that follow one another are alternatives: they stand close together, without the beam between them.
  const grouped = row.map((item, i) => i > 0 && item.target && row[i - 1].target);
  const close = size * 0.5;
  const beams = row.length - 1 - grouped.filter(Boolean).length;
  const gap = beams ? (width - 4 - widths.reduce((a, b) => a + b, 0) - close * (row.length - 1 - beams)) / beams : 0;
  let x = row.length > 1 ? 2 : (width - widths[0]) / 2;
  const placed = row.map((item, i) => {
    if (i > 0) x += grouped[i] ? close : gap;
    const r = { x, y: height / 2 - size * 1.15, w: widths[i], h: size * 2.3 };
    x += widths[i];
    return { ...item, r };
  });
  const colorOf = (item) => (item.id === "vice" ? "var(--bm)" : item.target ? LANE.http : item.id === "bridge" ? c64(14) : item.id === "agent" ? "var(--agent)" : "var(--text)");
  const beamEnd = placed[grouped.includes(true) ? grouped.indexOf(true) - 1 : placed.length - 1].r;
  const hop = step === undefined || step < 0 || step >= placed.length - 1 ? undefined : step;
  const lane = hop === undefined ? undefined : placed[hop + 1].target ? colorOf(placed[hop + 1]) : "var(--rpc)";
  let running = "";
  if (hop !== undefined) {
    const from = [placed[hop].r.x + placed[hop].r.w, height / 2];
    const to = [placed[hop + 1].r.x, height / 2];
    running = el("path", { d: `M${n(from[0])} ${n(from[1])}H${n(to[0])}`, stroke: lane, "stroke-width": 4, fill: "none" }) +
      pulse(reverse ? [to, from] : [from, to], t / 20, lane);
  }
  return beam(placed[0].r.x, beamEnd.x + beamEnd.w, height / 2, beamFrame, glow * (hop === undefined ? 1 : 0.6), 6) + running +
    placed.map((item, i) => {
      const active = hop === undefined || i === hop || i === hop + 1;
      return rect(item.r, { fill: "url(#arch-surface)" }) + group(active ? 1 : 0.5,
        rect(item.r, { fill: "none", stroke: colorOf(item), "stroke-width": 2 }),
        text(item.r.x + item.r.w / 2, height / 2 + size * 0.35, item.label, { size, weight: 700 }));
    }).join("");
}

/**
 * The reduced form with the targets stacked at the right: the three outer nodes on the beam, large, and a
 * branch to each target. `quiet` nodes and the branches to them are drawn at 35 %; `step` is the hop of the pulse.
 */
function columnDiagram(beamFrame, { width, height, step, pulseFrame, quiet = [], glow }) {
  const side = 0;
  const target = { w: 520, h: 64, gap: 12 };
  const y = height / 2;
  const level = (id) => (quiet.includes(id) ? 0.35 : 1);
  const widths = [150, 360, 290];
  const column = width - side - target.w;
  const gap = (column - side - widths.reduce((a, b) => a + b, 0)) / 3;
  let x = side;
  const row = ARCHITECTURE.nodes.map((entry, i) => {
    const r = { x, y: y - 54, w: widths[i], h: 108 };
    x += widths[i] + gap;
    return { id: entry.id, label: [entry.primary].flat().join(" "), r, color: [`var(--text)`, "var(--agent)", c64(14)][i], size: 44 };
  });
  const top = y - (ARCHITECTURE.targets.length * (target.h + target.gap) - target.gap) / 2;
  const targets = ARCHITECTURE.targets.map((entry, i) => ({
    id: entry.id, label: [entry.primary].flat().join(" "), r: { x: column, y: top + i * (target.h + target.gap), w: target.w, h: target.h },
    color: entry.id === "vice" ? "var(--bm)" : LANE.http, size: 32,
  }));
  const bridge = row.at(-1).r;
  const fork = bridge.x + bridge.w + gap / 2;
  const branches = targets.map((item) => group(level(item.id), el("path", {
    d: `M${n(bridge.x + bridge.w)} ${n(y)}H${n(fork)}V${n(item.r.y + item.r.h / 2)}H${n(item.r.x)}`, stroke: item.color, "stroke-width": 4, fill: "none",
  }))).join("");
  let running = "";
  if (step !== undefined && step < row.length - 1) {
    const hop = [[row[step].r.x + row[step].r.w, y], [row[step + 1].r.x, y]];
    running = pulse(hop, pulseFrame / 20, c64(7));
  }
  return beam(row[0].r.x, bridge.x + bridge.w, y, beamFrame, glow * 0.8, 8) + branches + running +
    [...row, ...targets].map((item) => rect(item.r, { fill: "url(#arch-surface)" }) + group(level(item.id),
      rect(item.r, { fill: "none", stroke: item.color, "stroke-width": 2 }),
      text(item.r.x + item.r.w / 2, item.r.y + item.r.h / 2 + item.size * 0.35, item.label, { size: item.size, weight: 700 }))).join("");
}

/**
 * The diagram at frame `t` of scene S02 as an SVG string.
 *
 * width, height   the size of the SVG element; the full diagram always uses the 1920 x 1080 design frame
 * step            full form: show the settled state of step 1..6 of section 4a (the beam keeps moving with `t`);
 *                 reduced form: the active hop
 * zoom            undefined: the camera follows the script; 0: the reduced form (outer nodes only); otherwise the
 *                 camera stays at this share (0..1) of the way into c64bridge
 * reducedMotion   the finished diagram, standing still
 * data            recorded content: { tools, vice, screen (both of `pixelPicture`), memory (`screenMemory`),
 *                 wave (`waveShape`) }
 * beats           { targets: [4 frames], results: [3 frames] }, from the music
 * glow            brightness of the beam, 0.55..1
 * nodes, reverse  reduced form only: the node ids in order, and a pulse that runs back
 * offsetY         moves the full diagram down; the video keeps the room below it for the caption
 */
export function architectureFrame(t, { width = 1920, height = 1080, step, zoom, reducedMotion = false, data = {}, beats, glow = 1, nodes, reverse = false, offsetY = 0, column = false, pulseFrame, quiet, pace = 1 } = {}) {
  const reduced = zoom === 0;
  // A step names a settled picture of the authored clock.
  T = timesOf(step === undefined ? pace : 1);
  const length = Math.round(ARCHITECTURE_FRAMES * (step === undefined ? pace : 1));
  let frame = Math.max(0, t);
  if (!reduced && step !== undefined) {
    if (!(step in STEP_FRAMES)) throw new Error(`the diagram has no step ${step}`);
    frame = STEP_FRAMES[step];
  }
  if (reducedMotion && !reduced) frame = length - 1;
  const beamFrame = reducedMotion ? 0 : Math.max(0, Math.floor(t));
  const body = reduced
    ? reducedDiagram(reducedMotion ? 20 : frame, beamFrame, { width, height, nodes, step, reverse, glow, column, pulseFrame, quiet })
    : el("g", { transform: offsetY ? `translate(0 ${offsetY})` : undefined },
      fullDiagram(frame, beamFrame, { zoom, beats: beats ?? defaultBeats(T), glow, data: { tools: ARCHITECTURE.layers.find((layer) => layer.names).names.length, ...data } }));
  const viewBox = reduced ? `0 0 ${width} ${height}` : "0 0 1920 1080";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">${SURFACE}${body}</svg>`;
}
