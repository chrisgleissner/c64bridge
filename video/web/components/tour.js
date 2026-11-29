// The toolbox map of S10 (ROUND2.md section 8 and video/R1.md): every tool as a station on a map around the beam, and
// a camera that visits them. It opens inside c64bridge, where the diagram of S02 left it: the tool names fly from the
// diagram's tool layer to their stations. World coordinates are video pixels at camera scale 1 (the overview).
import { architectureFrame, beam, toolSlot } from "../lib/architecture.js";
import { box, h } from "../lib/dom.js";
import { easeInOut, progress } from "../lib/ease.js";
import { loadImage } from "../lib/images.js";
import { columns, parseWav, windowStart } from "../lib/wav.js";
import { resultText } from "../lib/trace.js";
import { iconSvg } from "../lib/icons.js";
import { beatsFrom } from "./architecture.js";
import { glowOf, pulseMarkup } from "./beam.js";
import { demoMarkup } from "./tour-demos.js";
import { ENTER_FRAMES, enter } from "./agent.js";

// ---------------------------------------------------------------------------------------------- the model

/** Where a tool runs, only when its description in the recorded tools/list says so. */
export function badgeOf(description = "") {
  const vice = /\bVICE\b/.test(description);
  const hardware = /\b(?:Ultimate|C64U|U64|U2)\b/.test(description);
  if (/cross-platform/i.test(description) || (vice && hardware)) return "VICE and Ultimate";
  if (vice) return "VICE only";
  return hardware ? "Ultimate only" : undefined;
}

/** The stations in the order of the tour, each with its operations and badge from the recorded tools/list. */
export function toolStations(zones, toolOps) {
  return zones.flatMap((zone) => zone.stations.map((station) => {
    const recorded = toolOps.find((tool) => tool.name === station.tool);
    return { ...station, zone: zone.name, color: zone.color, ops: [...(recorded?.ops ?? [])], badge: badgeOf(recorded?.description) };
  }));
}

// ---------------------------------------------------------------------------------------------- time and camera

/**
 * Frames of the overview, of one station, of the zoom into a zone and out of it, of a change of station, and of the
 * overview at rest between two zones (U20: 3 s at the pace of the full cut).
 */
export const TOUR = Object.freeze({ overview: 300, station: 200, move: 50, zoomOut: 30, change: 10, rest: 100 });
/** Frames of the overview at rest after the last zone. */
export const TOUR_END = 250;
export const OPEN = Object.freeze({ diagram: 20, fly: 12, landed: 50 });
/** The active zone lies inside `ZONE_VIEW`, `margin` px from its edges; the info card stands right of it. */
export const ZONE_VIEW = Object.freeze({ x: 48, y: 96, w: 1132, h: 800, margin: 40 });
export const CARD_RECT = Object.freeze({ x: 1220, y: 96, w: 652, h: 800 });
/** The camera comes no closer than this, so that a single tile is not blown up. */
export const ZOOM_CAP = 1.6;
/** Close up, the map ends here, so that nothing lies behind or beside the card. */
const MAP_EDGE = 1200;
/** The strength of the zones that are not visited while the camera is on another. */
const OTHERS = 0.1;

/**
 * When the camera is where. A zone takes 50 frames in, 200 per station and 30 to leave; then the overview rests for
 * 100 frames before the next zone. The camera moves only on the way in and out.
 */
export function tourPlan(zones, pace = 1) {
  const paced = (frame) => Math.round(frame * pace);
  let at = TOUR.overview;
  let index = 0;
  const planned = zones.map((zone, z) => {
    if (z > 0) at += TOUR.rest;
    const start = at;
    const count = zone.stations.length;
    at += TOUR.move + count * TOUR.station + TOUR.zoomOut;
    const stations = zone.stations.map((_, k) => {
      const from = start + TOUR.move + k * TOUR.station;
      return { index: index++, from: paced(from), arrive: paced(from) };
    });
    // The camera moves take as long at every pace; the added time is spent at rest.
    return { start: paced(start), end: paced(at), out: paced(at) - TOUR.zoomOut, stations };
  });
  return { zones: planned, end: paced(at) };
}

// ---------------------------------------------------------------------------------------------- the map

/**
 * One grid of five columns for the whole map: two rows of tiles above the beam and two below. A zone with an odd
 * number of tools gives its first tool a tile two rows high, which holds a recorded picture; the others are 2 x n.
 */
export const GRID = Object.freeze({ left: 72, col: 336, gutter: 24, row: 144, rowGap: 16, top: [88, 248], bottom: [600, 760] });
export const BEAM_Y = 494;
/** The label of a zone and its hairline lie between its tiles and the beam. */
const LABEL = Object.freeze({ top: 402, bottom: 554, h: 32, ruleTop: 446, ruleBottom: 542 });
/** The zones above the beam and below it, by their index. */
const ARRANGEMENT = Object.freeze([{ rows: GRID.top, zones: [0, 1], up: true }, { rows: GRID.bottom, zones: [2, 3, 4], up: false }]);
const columnsOf = (count) => (count % 2 ? 1 : 0) + Math.floor(count / 2);
const colX = (c) => GRID.left + c * (GRID.col + GRID.gutter);

/** The rectangles of the zones (`plates`: tiles and label together) and of the tiles. */
export function layoutMap(zones) {
  const plates = [];
  const tiles = [];
  for (const row of ARRANGEMENT) {
    let c = 0;
    for (const z of row.zones) {
      const count = zones[z].stations.length;
      const across = columnsOf(count);
      const tall = count % 2 === 1;
      const x = colX(c);
      const w = across * GRID.col + (across - 1) * GRID.gutter;
      const top = row.rows[0];
      const height = 2 * GRID.row + GRID.rowGap;
      tiles[z] = zones[z].stations.map((_, k) => {
        if (tall && k === 0) return { x, y: top, w: GRID.col, h: height, tall: true };
        const j = k - (tall ? 1 : 0);
        return { x: colX(c + (tall ? 1 : 0) + Math.floor(j / 2)), y: row.rows[j % 2], w: GRID.col, h: GRID.row };
      });
      const labelY = row.up ? LABEL.top : LABEL.bottom;
      const y = Math.min(top, labelY);
      plates[z] = { x, y, w, h: Math.max(top + height, labelY + LABEL.h) - y, label: { x, y: labelY, w }, up: row.up };
      c += across;
    }
  }
  return { plates, tiles: tiles.flat() };
}

const OVERVIEW = Object.freeze({ z: 1, x: 0, y: 0 });

/** The camera that fits `plate` into `ZONE_VIEW`, no closer than `scaleCap`. */
export function zoneView(plate, scaleCap = ZOOM_CAP) {
  const { x, y, w, h, margin } = ZONE_VIEW;
  const z = Math.min((w - 2 * margin) / plate.w, (h - 2 * margin) / plate.h, scaleCap);
  return { z, x: x + w / 2 - z * (plate.x + plate.w / 2), y: y + h / 2 - z * (plate.y + plate.h / 2) };
}

/**
 * The camera at scene frame `f`: { z, x, y, moving, share, zone }; a world point p appears at p * z + (x, y). `share`
 * is how far (0..1) the camera is into zone `zone`.
 */
export function cameraAt(plan, plates, f) {
  for (const [zone, entry] of plan.zones.entries()) {
    if (f <= entry.start) break;
    if (f >= entry.end) continue;
    const view = zoneView(plates[zone]);
    const into = easeInOut(progress(f, entry.start, TOUR.move));
    const back = easeInOut(progress(f, entry.out, TOUR.zoomOut));
    const p = into * (1 - back);
    const mix = (key) => OVERVIEW[key] + (view[key] - OVERVIEW[key]) * p;
    return { z: mix("z"), x: mix("x"), y: mix("y"), moving: p > 0 && p < 1, share: p, zone };
  }
  return { ...OVERVIEW, moving: false, share: 0, zone: undefined };
}

// ---------------------------------------------------------------------------------------------- pictures

/** The room for the picture inside a tile. */
const ROOM = Object.freeze({ w: 296, h: 150 });
const c64 = (index) => `var(--ui-${index})`;
const sounds = new Map();

function canvas(width, height, scale = 1) {
  const element = h("canvas", { class: "c64", width, height, style: { position: "static", width: `${width * scale}px`, height: `${height * scale}px` } });
  const context = element.getContext("2d");
  context.imageSmoothingEnabled = false;
  return { element, context };
}

/** A part of a recorded frame: `crop` [x, y, w, h] of the last frame of `mark` (or of `frame` frames into it). */
async function framePart(ctx, part) {
  const shot = ctx.shot(part.shot);
  const mark = shot.info.marks[part.mark];
  if (!mark) throw new Error(`shot ${part.shot} has no mark ${part.mark}`);
  const index = mark.first + Math.min(part.frame ?? mark.count - 1, mark.count - 1);
  const image = await loadImage(`${shot.base}/frames/${String(index).padStart(6, "0")}.png`);
  const [x, y, w, height] = part.crop;
  const { element, context } = canvas(w, height, part.scale ?? 1);
  context.drawImage(image.bitmap, x, y, w, height, 0, 0, w, height);
  element.dataset.key = `${image.hash} ${part.crop.join(" ")}`;
  // Around a crop of text, the picture continues in the colour of its corner.
  const corner = context.getImageData(0, 0, 1, 1).data;
  return { element, colour: `rgb(${corner[0]},${corner[1]},${corner[2]})` };
}

/** The first `count` lines of the recorded dump that hold something, eight bytes each. */
export function dumpLines(dump, count = 4) {
  const lines = [...String(dump).matchAll(/^(\$[0-9A-F]{4}): ((?:[0-9A-F]{2} ){8})/gm)]
    .filter(([, , bytes]) => bytes.trim().split(" ").some((byte) => byte !== "20" && byte !== "00"))
    .slice(0, count).map(([, address, bytes]) => [address, bytes.trim()]);
  if (lines.length < count) throw new Error("the recorded memory dump holds too few lines");
  return lines;
}

/** The hits of the recorded knowledge query: [{ file, title }]. */
export function knowledgeHits(text, count = 3) {
  const hits = [...String(text).matchAll(/^\d+\. data\/(?:[\w-]+\/)*([\w.-]+)#(.+?) \| link:/gm)].slice(0, count)
    .map(([, file, title]) => ({ file, title: title.split(":")[0] }));
  if (hits.length < count) throw new Error("the recorded knowledge query has too few hits");
  return hits;
}

async function stems(ctx, shotName) {
  const wanted = ctx.shot(shotName).info.files?.stems;
  if (wanted?.length !== 3) throw new Error(`shot ${shotName} holds no three voice stems`);
  return Promise.all(wanted.map(async (stem) => {
    const url = `/data/work/${stem.path.split("/work/").at(-1)}`;
    if (!sounds.has(url)) {
      sounds.set(url, fetch(url).then(async (response) => {
        if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
        return parseWav(await response.arrayBuffer());
      }));
    }
    return { url, wav: await sounds.get(url) };
  }));
}

/** The three voices of a rendered recording at one moment. */
async function scopeStill(ctx, picture, size = ROOM) {
  const voices = await stems(ctx, picture.shot);
  const { element, context } = canvas(size.w, size.h);
  const lane = element.height / 3;
  const style = getComputedStyle(document.documentElement);
  voices.forEach(({ wav }, i) => {
    const first = windowStart(wav, picture.time, picture.window);
    const data = columns(wav, first, picture.window, element.width);
    const scale = (lane * 0.42) / Math.max(1e-6, ...data.flat().map(Math.abs));
    context.strokeStyle = style.getPropertyValue(`--ui-${[8, 5, 15][i]}`).trim();
    context.lineWidth = 2;
    context.lineJoin = "round";
    context.beginPath();
    let previous = 0;
    data.forEach(([low, high], x) => {
      const [a, b] = Math.abs(low - previous) <= Math.abs(high - previous) ? [low, high] : [high, low];
      const y = (value) => lane * (i + 0.5) - value * scale;
      if (x === 0) context.moveTo(x, y(a));
      else context.lineTo(x, y(a));
      context.lineTo(x + 0.5, y(b));
      previous = b;
    });
    context.stroke();
  });
  element.dataset.key = `${voices.map((voice) => voice.url).join()} ${picture.time}`;
  return element;
}

/** What a station shows: { nodes, colour? }. `kind` selects it. */
async function pictureOf(ctx, beat, station) {
  const picture = station.picture;
  const accent = c64(station.color);
  if (picture.kind === "icon") {
    const holder = h("div", {});
    holder.innerHTML = iconSvg(station.tool, 120, accent);
    return { nodes: [holder] };
  }
  if (picture.kind === "frames") {
    const parts = await Promise.all(picture.parts.map((part) => framePart(ctx, part)));
    const nodes = parts.map((part) => part.element);
    const tags = picture.tag ? [h("div", { class: "tour-tag" }, picture.tag)] : [];
    return { nodes: [...nodes, ...tags], colour: parts[0].colour };
  }
  if (picture.kind === "dump") {
    const lines = dumpLines(ctx.shot(picture.shot).info.memoryDump);
    return { nodes: [h("div", { class: "tour-dump" }, lines.map(([address, bytes]) => h("div", {}, h("span", { style: { color: accent } }, address), ` ${bytes}`)))] };
  }
  if (picture.kind === "knowledge") {
    const query = JSON.parse(ctx.message(beat.ref).record.raw).params.arguments.q;
    if (beat.tileOnly) return { nodes: [h("div", { class: "tour-search" }, h("div", { class: "tour-query", style: { "border-color": accent } }, query))] };
    const hits = knowledgeHits(resultText(ctx.message({ ...beat.ref, part: "response" }).message));
    return {
      nodes: [h("div", { class: "tour-search" },
        h("div", { class: "tour-query", style: { "border-color": accent } }, query),
        hits.map((hit) => h("div", { class: "tour-hit", style: { "border-color": accent } }, h("b", {}, hit.title), h("span", {}, hit.file))))],
    };
  }
  if (picture.kind === "scope") return { nodes: [await scopeStill(ctx, picture)] };
  throw new Error(`unknown station picture ${picture.kind}`);
}

// ---------------------------------------------------------------------------------------------- the opening

/** The camera of the diagram inside c64bridge, and its tool layer (web/lib/architecture.js, step 3). */
const DIAGRAM = Object.freeze({ scale: 2.2, cx: 960, cy: 490, layer: { x: 750, y: 424, w: 420, h: 112 } });
const inside = (x, y) => ({ x: DIAGRAM.cx + (x - DIAGRAM.cx) * DIAGRAM.scale, y: DIAGRAM.cy + (y - DIAGRAM.cy) * DIAGRAM.scale });
const NAME_SIZE = 24;
const NAME_LINE = 30;
/** The name stands this far from the left and bottom edges of its tile. */
const INSET = 22;
/** The baseline of JetBrains Mono below the top of a line box. */
const baseline = (size, line) => line / 2 + 0.36 * size;

/** Where the name `tool` stands in the diagram: its left edge, baseline and size on the screen. */
function diagramName(tool) {
  const slot = toolSlot(tool);
  return { ...inside(slot.x + 13, slot.y), size: 9.4 * DIAGRAM.scale };
}

function diagram(ctx, f) {
  const opacity = 1 - progress(f, 0, OPEN.diagram);
  if (opacity <= 0) return undefined;
  const holder = h("div", { class: "tour-diagram", style: { opacity: String(opacity) } });
  holder.innerHTML = architectureFrame(ctx.scene.start + ctx.frame, { step: 3, glow: glowOf(ctx), data: { tools: ctx.facts.tools } });
  const from = inside(DIAGRAM.layer.x, DIAGRAM.layer.y);
  const rect = { x: from.x, y: from.y, w: DIAGRAM.layer.w * DIAGRAM.scale, h: DIAGRAM.layer.h * DIAGRAM.scale };
  holder.append(h("div", { class: "tour-layer", style: box(rect) }));
  return holder;
}

/** The top left corner, size and scale of every name, `fly` (0..1) of the way from the diagram to the map. */
export function namePlaces(stations, tiles, fly) {
  return stations.map((station, i) => {
    const tile = tiles[i];
    const width = station.tool.length * NAME_SIZE * 0.6;
    const end = { x: tile.x + INSET, y: tile.y + tile.h - NAME_LINE - INSET + 4 };
    if (fly >= 1) return { ...end, w: width, scale: 1 };
    const start = diagramName(station.tool);
    const from = start.size / NAME_SIZE;
    const scale = from + (1 - from) * fly;
    const top = start.y - baseline(NAME_SIZE, NAME_LINE) * from;
    return { x: start.x + (end.x - start.x) * fly, y: top + (end.y - top) * fly, w: width, scale };
  });
}

/** Where names cross in flight, the later one all but disappears, so that no two texts lie over each other. */
export function clearance(places) {
  const shown = [];
  return places.map((a, i) => {
    let level = 1;
    places.slice(0, i).forEach((b, j) => {
      if (shown[j] <= 0.2) return;
      const across = Math.min(a.x + a.w * a.scale, b.x + b.w * b.scale) - Math.max(a.x, b.x);
      const down = Math.min(a.y, b.y) + NAME_LINE * 0.75 * Math.min(a.scale, b.scale) - Math.max(a.y, b.y);
      level = Math.min(level, 1 - 0.85 * progress(across, -24, 24) * progress(down, -4, 8));
    });
    shown.push(level);
    return level;
  });
}

// ---------------------------------------------------------------------------------------------- the scene

/** The end nodes of the beam and c64bridge on its middle: in the first, third and fifth column of the grid. */
const NODES = Object.freeze({
  agent: { x: colX(0), y: BEAM_Y - 36, w: GRID.col, h: 72 },
  bridge: { x: colX(2), y: BEAM_Y - 36, w: GRID.col, h: 72 },
  machine: { x: colX(4), y: BEAM_Y - 36, w: GRID.col, h: 72 },
});

const svgLayer = (width, height, body, style = {}) => {
  const holder = h("div", { class: "tour-svg", style });
  holder.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return holder;
};

/** The beam, and the hairline of each zone parallel to it; at the end pulses run once along all of them. */
function lines(ctx, zones, plates, f, entered, light, dim) {
  const share = easeInOut(progress(f, 20, 40));
  const left = NODES.agent.x + NODES.agent.w;
  const right = NODES.machine.x;
  let body = beam(left, left + (right - left) * share, BEAM_Y, ctx.scene.start + ctx.frame, glowOf(ctx), 8);
  const pulses = progress(f, light, 40);
  plates.forEach((plate, i) => {
    const y = plate.up ? LABEL.ruleTop : LABEL.ruleBottom;
    const drawn = easeInOut(entered[i]);
    const colour = c64(zones[i].color);
    body += `<g opacity="${(dim(i) * Math.min(1, entered[i] * 2)).toFixed(3)}"><rect x="${plate.x}" y="${y - 1}" width="${(plate.w * drawn).toFixed(1)}" height="2" rx="1" fill="${colour}"/>` +
      `<rect x="${plate.x}" y="${y - 5}" width="${(plate.w * drawn).toFixed(1)}" height="10" rx="5" fill="${colour}" opacity="0.12"/></g>`;
    if (pulses > 0 && pulses < 1) body += pulseMarkup(plate.x, plate.x + plate.w, y, pulses, colour, 0.7);
  });
  if (pulses > 0 && pulses < 1) body += pulseMarkup(left, NODES.bridge.x, BEAM_Y, pulses, "var(--agent)") + pulseMarkup(NODES.bridge.x + NODES.bridge.w, right, BEAM_Y, pulses, "var(--bm)");
  return svgLayer(ctx.width, ctx.height, body);
}

async function endNodes(ctx, beat, f, atRest) {
  const shown = progress(f, 40, ENTER_FRAMES);
  const label = atRest ? { "data-label": true, "data-critical": true, "data-fit": true } : {};
  const node = (rect, kind, ...children) => h("div", { class: `tour-node ${kind}`, style: { ...box(rect), opacity: String(shown) } }, ...children);
  const machine = await framePart(ctx, beat.machine);
  return [
    node(NODES.agent, "agent", h("span", label, beat.agent)),
    node(NODES.bridge, "bridge", h("span", label, "c64bridge")),
    node(NODES.machine, "machine", h("div", { class: "tour-screen", style: { background: machine.colour } }, machine.element)),
  ];
}

/**
 * Where a live picture is `t` frames after its station became active: { part, tag }. `live` is { shot, crop, scale,
 * segments: [{ mark, from, frames, tag }] }; a segment without `frames` lasts for the rest of the visit.
 */
export function liveAt(live, t) {
  let left = Math.max(0, t);
  for (const [i, segment] of live.segments.entries()) {
    if (i === live.segments.length - 1 || left < segment.frames) {
      return { part: { shot: live.shot, mark: segment.mark, frame: (segment.from ?? 0) + left, crop: live.crop, scale: live.scale }, tag: segment.tag };
    }
    left -= segment.frames;
  }
  throw new Error(`the live picture of shot ${live.shot} has no segments`);
}

/**
 * The large picture at the foot of the card: a drawn explanation (`demo`), a recording that runs (`live`), a still
 * part of one (`close`), or the tile's picture enlarged. `reveal` draws a recorded picture from the top over that many frames.
 */
async function showOf(ctx, station, t) {
  const { live, close, picture, demo } = station;
  const accent = c64(station.color);
  if (demo) {
    const holder = h("div", { class: "tour-demo" });
    holder.innerHTML = demoMarkup(demo, t, accent);
    return holder;
  }
  const part = live ? liveAt(live, t) : close ? { part: close } : undefined;
  if (part) {
    const { element } = await framePart(ctx, part.part);
    const shown = (live ?? close).reveal ? progress(t, TOUR.change, (live ?? close).reveal) : 1;
    // Rows of 8 recorded lines appear one after the other.
    const rows = part.part.crop[3] / 8;
    if (shown < 1) element.style.clipPath = `inset(0 0 ${(100 * (1 - Math.floor(shown * rows) / rows)).toFixed(2)}% 0)`;
    return h("div", { class: "tour-live" }, element, part.tag ? h("div", { class: "tour-tag" }, part.tag) : undefined);
  }
  if (picture.kind === "icon") {
    const holder = h("div", { class: "tour-show-icon" });
    holder.innerHTML = iconSvg(station.tool, 200, accent, { stroke: 1.4 });
    return holder;
  }
  if (picture.kind === "dump") {
    const lines = dumpLines(ctx.shot(picture.shot).info.memoryDump);
    return h("div", { class: "tour-dump large" }, lines.map(([address, bytes]) => h("div", {}, h("span", { style: { color: accent } }, address), ` ${bytes}`)));
  }
  if (picture.kind === "scope") return h("div", { class: "tour-live" }, await scopeStill(ctx, picture, { w: 580, h: 150 }));
  if (picture.kind === "knowledge") return (await pictureOf(ctx, station.beat, station)).nodes[0];
  return undefined;
}

/** What the card says about a station: its zone, name, where it runs, and every operation of the recorded tools/list. */
async function cardBody(ctx, station, t, opacity, rest) {
  const mark = (extra = {}) => (rest ? { "data-label": true, "data-critical": true, "data-fit": true, ...extra } : extra);
  const count = station.ops.length;
  const show = await showOf(ctx, station, t);
  const badge = h("div", { class: "tour-card-icon" });
  badge.innerHTML = iconSvg(station.tool, 40, c64(station.color));
  return h("div", { class: "tour-card-body", style: { "--zone": c64(station.color), opacity: String(opacity) } },
    h("div", { class: "tour-card-head" }, badge, h("div", { class: "tour-card-zone" }, h("span", mark(), station.zone))),
    h("div", { class: "tour-card-name mono" }, h("span", mark(), h("i", {}, "c64_"), station.tool.replace(/^c64_/, ""))),
    h("div", { class: "tour-card-meta" },
      station.badge ? h("div", { class: "tour-badge" }, h("span", mark(), station.badge)) : undefined,
      h("div", { class: "tour-card-count" }, h("span", mark(), count === 0 ? "takes a list of tool calls" : count === 1 ? "1 operation" : `${count} operations`))),
    count ? h("div", { class: `tour-ops${count > 16 ? " many" : ""}`, ...(rest ? { "data-fit": true } : {}) }, station.ops.map((op) => h("span", { class: "tour-op mono", ...(rest ? { "data-critical": true } : {}) }, op))) : undefined,
    show ? h("div", { class: "tour-show" }, show) : undefined);
}

/** The card of zone `zone`: it stays in its place while the camera is on the zone; its content crossfades. */
async function card(ctx, stations, plan, f) {
  const zone = plan.zones.find((entry) => f >= entry.start + TOUR.move - 20 && f < entry.out + TOUR.change);
  if (!zone) return undefined;
  const arriving = progress(f, zone.start + TOUR.move - 20, 20);
  const leaving = progress(f, zone.out, TOUR.change);
  const k = Math.max(0, zone.stations.findLastIndex((station) => f >= station.from));
  const station = zone.stations[k];
  const mixed = k > 0 ? progress(f, station.from, TOUR.change) : 1;
  const settled = arriving === 1 && leaving === 0 && mixed === 1;
  const bodies = [];
  if (mixed < 1) {
    const before = zone.stations[k - 1];
    bodies.push(await cardBody(ctx, stations[before.index], f - before.from, 1 - mixed, false));
  }
  bodies.push(await cardBody(ctx, stations[station.index], Math.max(0, f - station.from), mixed, settled));
  const slide = (1 - easeInOut(arriving)) * 24;
  const element = h("div", { class: "tour-card", "data-secondary": true, style: { ...box(CARD_RECT), "--zone": c64(stations[station.index].color), opacity: String(arriving * (1 - leaving)), ...(slide ? { transform: `translateX(${slide.toFixed(1)}px)` } : {}) } }, bodies);
  if (!settled) element.dataset.moving = "";
  return element;
}

/** The one outline of the active station; it moves to the next one while the card crossfades. */
function outline(plan, tiles, stations, camera, f) {
  const zone = plan.zones.find((entry) => f >= entry.stations[0].from - TOUR.change && f < entry.out + TOUR.change);
  if (!zone) return undefined;
  const k = Math.max(0, zone.stations.findLastIndex((station) => f >= station.from));
  const to = tiles[zone.stations[k].index];
  const from = tiles[zone.stations[Math.max(0, k - 1)].index];
  const p = easeInOut(progress(f, zone.stations[k].from, TOUR.change));
  const mix = (key) => from[key] + (to[key] - from[key]) * p;
  // 3 px on the screen, 5 px outside the tile.
  const width = 3 / camera.z;
  const gap = 5 / camera.z;
  const opacity = progress(f, zone.stations[0].from - TOUR.change, TOUR.change) * (1 - progress(f, zone.out, TOUR.change));
  return h("div", {
    class: "tour-outline", ...(k > 0 && p < 1 ? { "data-moving": true } : {}),
    style: { ...box({ x: mix("x") - width - gap, y: mix("y") - width - gap, w: mix("w") + 2 * (width + gap), h: mix("h") + 2 * (width + gap) }), "--zone": c64(stations[zone.stations[k].index].color), "border-width": `${width}px`, "border-radius": `${(16 + gap + width).toFixed(2)}px`, opacity: String(opacity) },
  });
}

async function render(ctx, beat) {
  const f = ctx.frame - beat.at;
  const stations = toolStations(beat.zones, ctx.facts.toolOps).map((station) => ({ ...station, beat }));
  const plan = tourPlan(beat.zones, ctx.scene.pace ?? 1);
  const { plates, tiles } = layoutMap(beat.zones);
  const camera = cameraAt(plan, plates, f);
  const zoneOf = beat.zones.flatMap((zone, z) => zone.stations.map(() => z));
  const light = ctx.scene.beats.find((entry) => entry.payoff)?.at ?? plan.end + TOUR.move;
  const beats = beatsFrom(ctx.beat, OPEN.landed + 2, beat.zones.length);
  const entered = beats.map((at) => progress(f, at, ENTER_FRAMES));
  const overview = !camera.moving && camera.z === 1;
  const close = !camera.moving && camera.share === 1;
  const mix = (a, b, p) => a + (b - a) * p;
  /** The strength of what belongs to zone `z`, or to no zone, while the camera is on one. */
  const dim = (z) => mix(1, z === camera.zone ? 1 : OTHERS, camera.share);
  const lit = progress(f, light, 30) * (1 - progress(f, light + 30, 30));

  const world = [lines(ctx, beat.zones, plates, f, entered, light, dim)];
  beat.zones.forEach((zone, z) => {
    const { label } = plates[z];
    const rest = overview || (close && z === camera.zone);
    const mark = rest ? { "data-label": true, "data-critical": true, "data-fit": true } : {};
    world.push(h("div", {
      class: `tour-zone ${plates[z].up ? "up" : "down"}`,
      style: { ...box({ x: label.x, y: label.y, w: label.w, h: LABEL.h }), "--zone": c64(zone.color), opacity: String(entered[z] * dim(z)) },
    }, h("span", { class: "tour-zone-name", ...mark }, zone.name), h("span", { class: "tour-zone-count", ...mark }, zone.stations.length === 1 ? "1 tool" : `${zone.stations.length} tools`)));
  });
  const tallPictures = await Promise.all(stations.map((station, i) => (tiles[i].tall ? pictureOf(ctx, { ...beat, tileOnly: true }, station) : undefined)));
  stations.forEach((station, i) => {
    const tile = tiles[i];
    const icon = h("div", { class: "tour-icon" });
    icon.innerHTML = iconSvg(station.tool, 34, c64(station.color));
    const picture = tallPictures[i];
    world.push(h("div", {
      class: `tour-tile${tile.tall ? " tall" : ""}${lit > 0 ? " lit" : ""}`,
      style: { ...box(tile), "--zone": c64(station.color), "--lit": lit.toFixed(3), opacity: String(entered[zoneOf[i]] * dim(zoneOf[i])) },
    }, icon, picture ? h("div", { class: `tour-picture${picture.colour || station.picture.kind === "scope" ? " framed" : ""}`, style: { ...(picture.colour ? { background: picture.colour } : {}) } }, picture.nodes) : undefined,
  ));
  });
  world.push(outline(plan, tiles, stations, camera, f));
  // The names: from the diagram's tool layer to their tiles, then part of the map.
  const fly = easeInOut(progress(f, OPEN.fly, OPEN.landed - OPEN.fly));
  const places = namePlaces(stations, tiles, fly);
  const clear = fly > 0 && fly < 1 ? clearance(places) : places.map(() => 1);
  stations.forEach((station, i) => {
    const place = places[i];
    const rest = fly >= 1 && (overview || (close && zoneOf[i] === camera.zone));
    world.push(h("div", {
      class: "tour-name mono", ...(f < OPEN.landed ? { "data-moving": true } : {}),
      style: {
        left: `${place.x.toFixed(2)}px`, top: `${place.y.toFixed(2)}px`, "line-height": `${NAME_LINE}px`, "font-size": `${NAME_SIZE}px`,
        opacity: String(f < OPEN.landed ? progress(f, 0, OPEN.fly) * clear[i] : entered[zoneOf[i]] * dim(zoneOf[i])),
        ...(place.scale === 1 ? {} : { transform: `scale(${place.scale.toFixed(4)})` }),
      },
    }, h("span", rest ? { "data-label": true, "data-critical": true, "data-fit": true } : {}, h("i", {}, "c64_"), station.tool.replace(/^c64_/, ""))));
  });
  const ends = await endNodes(ctx, beat, f, overview && f >= 40 + ENTER_FRAMES);
  if (camera.share > 0) for (const node of ends) node.style.opacity = String(Number(node.style.opacity) * dim());
  world.push(...ends);

  const view = h("div", {
    class: "tour-world", ...(camera.moving ? { "data-moving": true } : {}),
    style: camera.z === 1 && !camera.moving ? {} : { transform: `translate(${camera.x.toFixed(2)}px, ${camera.y.toFixed(2)}px) scale(${camera.z.toFixed(4)})` },
  }, world.filter(Boolean));
  // The window of the map ends below the indicator and above the caption; close up it ends left of the card, and what
  // it cuts off fades out at its edges.
  const share = camera.share;
  const fade = Math.round(share * 56);
  const right = Math.round(mix(ctx.width, MAP_EDGE, share));
  const edges = share > 0 ? {
    "mask-image": `linear-gradient(transparent, black ${fade}px, black calc(100% - ${fade}px), transparent), linear-gradient(to right, transparent, black ${fade}px, black ${right - fade}px, transparent ${right}px)`,
    "mask-composite": "intersect",
  } : {};
  // The diagram of the opening lies under the names that leave it.
  const nodes = [diagram(ctx, f), h("div", { class: "tour-window", style: edges }, view), await card(ctx, stations, plan, f)].filter(Boolean);
  return h("div", { class: "tour", "data-map": true }, nodes);
}

export default { name: "toolbox", slot: "overlay", render };
