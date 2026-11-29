// The video page (DESIGN.md 4.1): `?cut=full|short`, `window.__ready`, `window.__renderFrame(n)`, `window.__audit(n)`.
// A frame is built from nothing every time, so the picture depends only on the data and on `n`.
import { components, stills } from "./components/index.js";
import { ENTER_FRAMES, setEntrance, wipe } from "./components/agent.js";
import { handover } from "./components/chapter.js";
import { accentOf, chapterList, indicator } from "./components/indicator.js";
import { layouts, slotName } from "./layouts/index.js";
import { box, h } from "./lib/dom.js";
import { payoffMarks } from "./components/payoff.js";
import { loadImage } from "./lib/images.js";
import { focusAt, isDimmed, visibleBeats } from "./lib/slots.js";
import { findMessage, parseTrace } from "./lib/trace.js";
import { easeOut, progress } from "./lib/ease.js";

const query = new URLSearchParams(location.search);
const cut = query.get("cut") ?? "full";
const guides = query.get("guides") === "1";
/** Shots that are not recorded yet and are replaced by a marked stand-in: "game:hello,card:hello". Layout work only. */
const standIns = new Map((query.get("standIns") ?? "").split(",").filter(Boolean).map((entry) => entry.split(":")));
const stage = document.getElementById("stage");
const shots = new Map();
let timeline;
let facts;
let envelope;
let chapters = [];

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
  return response.text();
}
const fetchJson = async (url) => JSON.parse(await fetchText(url));

const refsOf = (beat) => [beat.ref, beat.fix, ...(beat.refs ?? [])].filter(Boolean);

async function loadShot(name, needsTrace) {
  if (standIns.has(name)) {
    const other = standIns.get(name);
    const info = await fetchJson(`/data/shots/${other}/shot.json`);
    const index = info.frames - 1;
    shots.set(name, { placeholder: { url: `/data/shots/${other}/frames/${String(index).padStart(6, "0")}.png` }, trace: [] });
    return;
  }
  const base = `/data/shots/${name}`;
  const info = await fetchJson(`${base}/shot.json`);
  const trace = needsTrace ? parseTrace(await fetchText(`${base}/trace.jsonl`)) : undefined;
  shots.set(name, { base, info, trace });
}

function shot(name) {
  const found = shots.get(name);
  if (!found) throw new Error(`shot ${name} is not listed in the shots of its scene`);
  return found;
}

const messages = new Map();
function message(ref) {
  const key = `${ref.shot} ${ref.call} ${ref.method} ${ref.part}`;
  let found = messages.get(key);
  if (!found) {
    const { trace } = shot(ref.shot);
    if (!trace) throw new Error(`the trace of shot ${ref.shot} is not loaded`);
    messages.set(key, (found = findMessage(trace, ref)));
  }
  return found;
}

/** The opacity of what does not have the focus, and the frames in which it is dimmed. */
const DIMMED = 0.35;
const DIM_FRAMES = 8;
/** The Short crossfades directly between neighbouring scenes. */
export const SCENE_FADE = 8;
/**
 * The transitions of the full cut (ROUND2.md sections 3 and 4): a scene crossfades over the last picture of the one
 * before it; a chapter card does so over 12 frames, and over its last 15 crossfades into the first picture of the next.
 */
export const CROSSFADE = 10;
export const CARD_IN = 12;
export const CARD_OUT = 15;
/** A panel of the full cut leaves over this many frames, before what replaces it enters. */
const EXIT_FRAMES = 10;
/** A highlighted line's background fades in over this many frames, once its panel has arrived. */
const HIGHLIGHT_FRAMES = 8;
/** The slots whose content enters and leaves; pictures, the rail and the overlay do not. */
const PANEL_SLOTS = new Set(["panel", "tech", "rpc", "facts", "head-vice", "gutter"]);
/** Where a component of the technical layer draws inside its frame: below the header, inside the border. */
const TECH_INSET = { x: 14, y: 36, w: 28, h: 44 };
/** The line pitch of the technical layer in a split scene, in px: 13 lines fill its frame (web/style.css). */
export const TECH_LINE = 20;

/** `focus` is a pseudo beat that only moves the focus. */
function checkBeats(scene) {
  const unknown = scene.beats.find((beat) => beat.do !== "focus" && !components.has(beat.do));
  if (unknown) throw new Error(`scene ${scene.id}: unknown component ${unknown.do}`);
  return scene.beats;
}

async function ready() {
  const [loadedTimeline, loadedFacts, palette, loadedEnvelope] = await Promise.all([
    fetchJson(`/data/timeline.${cut}.json`), fetchJson("/data/facts.json"), fetchJson("/data/palette.json"),
    fetchJson(`/data/envelope.${cut}.json`).catch((error) => { if (/404/.test(error.message)) return null; throw error; })]);
  timeline = loadedTimeline;
  setEntrance(cut);
  chapters = chapterList(timeline);
  facts = loadedFacts;
  envelope = loadedEnvelope;
  palette.forEach((rgb, i) => document.documentElement.style.setProperty(`--c64-${i}`, `rgb(${rgb.join(",")})`));
  stage.style.width = `${timeline.width}px`;
  stage.style.height = `${timeline.height}px`;
  const only = query.get("scene");
  // A transition draws the neighbour of a scene too.
  const loaded = timeline.scenes.filter((entry, i) => !only || entry.id === only ||
    [timeline.scenes[i - 1]?.id, timeline.scenes[i + 1]?.id].includes(only));
  const wanted = new Map();
  for (const scene of loaded) {
    for (const name of scene.shots ?? []) wanted.set(name, wanted.get(name) ?? false);
    for (const ref of scene.beats.flatMap(refsOf)) wanted.set(ref.shot, true);
    for (const beat of scene.beats) if (beat.do === "scope") wanted.set(beat.shot, wanted.get(beat.shot) ?? false);
  }
  await Promise.all([...wanted].map(([name, needsTrace]) => loadShot(name, needsTrace)));
  for (const scene of loaded) {
    if (!layouts[scene.layout]) throw new Error(`scene ${scene.id}: unknown layout ${scene.layout}`);
    scene.resolved = checkBeats(scene);
    // A reference that does not resolve fails the load, not a frame in the middle of the render.
    for (const ref of scene.beats.flatMap(refsOf)) if (!shot(ref.shot).placeholder) message(ref);
  }
  await Promise.all(['500 20px "Space Grotesk"', '700 20px "Space Grotesk"', '400 20px "JetBrains Mono"', '700 20px "JetBrains Mono"'].map(async (font) => {
    if (!(await document.fonts.load(font)).length) throw new Error(`font not loaded: ${font}`);
  }));
}

/** How many lines a caption element takes: its height without the plate's padding, in line heights. */
function captionLines(element) {
  const style = getComputedStyle(element);
  const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  return Math.round((element.offsetHeight - padding) / Number.parseFloat(style.lineHeight));
}

/** A caption of the full cut rises 12 px as it fades in, and fades out over its last frames. */
function captionMotion(entry, f) {
  const p = easeOut(progress(f - entry.from + 1, 0, EXIT_FRAMES));
  const out = progress(entry.to - f, 0, EXIT_FRAMES);
  return { opacity: String(Math.min(p, out)), ...(p < 1 ? { translate: `0 ${12 * (1 - p)}px` } : {}) };
}

function caption(layout, scene, f) {
  return (scene.captions ?? []).filter((entry) => f >= entry.from && f < entry.to).map((entry) => {
    const rect = layout.caption;
    const text = h("div", {
      class: "caption", "data-caption": true, "data-fit": true, "data-critical": true,
      style: { "font-size": `${layout.size.caption}px`, ...(scene.start + entry.from === 0 ? {} : cut === "full" ? captionMotion(entry, f) : wipe(f - entry.from)) },
    }, entry.text);
    const area = h("div", { class: "caption-area", style: box(rect) }, text);
    return {
      node: area,
      // A caption takes at most two lines; the type shrinks, down to the layout's minimum, until it does.
      after() {
        for (let size = layout.size.caption; size >= layout.size.captionMin; size -= 2) {
          text.style.fontSize = `${size}px`;
          if (captionLines(text) <= 2 && text.offsetHeight <= rect.h) break;
        }
      },
    };
  });
}

function drawGuides(layout) {
  const rects = [...Object.entries(layout.slots), ...layout.zones.map((zone, i) => [`zone ${i + 1}`, zone]), ...(layout.caption ? [["caption", layout.caption]] : []), ...(layout.section ? [["section", layout.section]] : [])];
  return rects.map(([name, rect]) => h("div", { class: "guide", style: box(rect) }, name));
}

const asList = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);

function sceneAt(n) {
  const scene = timeline.scenes.find((entry) => n >= entry.start && n < entry.start + entry.frames);
  if (!scene?.resolved) throw new Error(`frame ${n} is outside the loaded scenes`);
  return scene;
}

/** The frame of the full cut at which a beat leaves its slot: its `until`, or the beat that replaces it. */
function leaving(scene, beat, slot, slotOf) {
  const next = scene.resolved.filter((other) => other !== beat && other.do !== "focus" && !other.keep && other.at > beat.at && slotOf(other) === slot);
  return Math.min(beat.until ?? Infinity, ...next.map((other) => other.at));
}

/** Frame `f` of `scene` as an element, and the hooks that run once it is in the page. */
async function drawScene(scene, f) {
  const full = cut === "full";
  const layout = layouts[scene.layout];
  const root = h("div", { class: `scene${full ? " cut-full" : ""}`, style: full ? { "--accent": accentOf(scene.chapter) } : {} });
  const base = { cut, width: timeline.width, height: timeline.height, layout, scene, frame: f, facts, stage: root, shot, message, loadImage, chapters,
    envelope: (frame) => envelope?.rms[scene.start + frame] ?? 0,
    beat: (frame) => {
      const at = scene.start + frame;
      const beds = envelope?.beds ?? [];
      const bed = beds.find((entry) => at >= entry.from && at < entry.to)
        ?? beds.findLast((entry) => entry.from <= at) ?? beds[0];
      if (!bed) return frame;
      const period = timeline.fps * 60 / bed.tempo;
      return Math.round(bed.beatStart + Math.round((at - bed.beatStart) / period) * period - scene.start);
    } };
  const slotOf = (beat) => slotName(layout, beat.slot ?? components.get(beat.do).slot);
  const visible = visibleBeats(scene.resolved.filter((beat) => beat.do !== "focus"), f, slotOf);
  const focus = focusAt(scene.resolved, f);
  const payoff = full && focus.on === "payoff" ? focus : undefined;
  base.payoff = payoff?.at;
  // A component with `undimmed` explains the picture beside it and stays at full strength (the music chapter).
  const groupOf = (slot, beat) => (components.get(beat.do).undimmed ? undefined : slot === "pane" || slot === "scope" ? "pane" : slot === "panel" ? "panel" : undefined);

  // The pane is drawn first and the overlay last.
  const rank = (slot) => (slot === "pane" ? 0 : slot === "overlay" ? 2 : 1);
  const jobs = [...visible].sort((a, b) => rank(a[0]) - rank(b[0])).flatMap(([slot, beats]) => beats.map((beat) => {
    let rect = layout.slots[slot];
    if (full && slot === "tech") rect = { x: rect.x + TECH_INSET.x, y: rect.y + TECH_INSET.y, w: rect.w - TECH_INSET.w, h: rect.h - TECH_INSET.h, ...(["split", "setup"].includes(scene.layout) ? { line: TECH_LINE } : {}) };
    const component = components.get(beat.do);
    // A picture without the focus stands still.
    const dimmed = isDimmed(focus, groupOf(slot, beat), beat);
    const t = dimmed && groupOf(slot, beat) === "pane" && !focus.keepRunning ? Math.max(0, focus.at - beat.at) : f - beat.at;
    return { slot, beat, dimmed, result: Promise.resolve(component.render({ ...base, rect }, beat, t)) };
  }));
  const results = await Promise.all(jobs.map((job) => job.result));

  const dimOpacity = (group) => group === "pane" ? (focus.dim ?? 0.6) : DIMMED;
  const opacity = (group) => 1 - (1 - dimOpacity(group)) * progress(f - focus.at, 0, DIM_FRAMES);
  const nodes = [];
  const hooks = [];
  const containers = new Map();
  // A slot is dimmed as a whole; one that holds the panel of a payoff and others dims the others one by one.
  const shared = new Set(jobs.filter((job) => !job.dimmed).map((job) => job.slot));
  results.forEach((result, i) => {
    const { slot, beat, dimmed } = jobs[i];
    // Elements have an `after` method of their own: only a { nodes, after } result carries a hook.
    const composite = result?.nodes !== undefined && !(result instanceof Node);
    const parts = composite ? asList(result.nodes) : asList(result);
    if (composite && result.after) hooks.push(result.after);
    if (!parts.length) return;
    if (full && PANEL_SLOTS.has(slot)) {
      const out = progress(leaving(scene, beat, slot, slotOf) - f, 0, EXIT_FRAMES);
      const lit = progress(f - beat.at - ENTER_FRAMES + HIGHLIGHT_FRAMES, 0, HIGHLIGHT_FRAMES);
      for (const part of parts) {
        part.style.setProperty("--hl", String(lit));
        if (out < 1) {
          part.style.opacity = String(out * Number(part.style.opacity || 1));
          part.dataset.moving = "";
        }
      }
    }
    if (!layout.slots[slot]) {
      // A beat may set the strength of its picture, as the end screen does with the game behind it.
      if (beat.opacity !== undefined) for (const part of parts) part.style.opacity = String(beat.opacity);
      else if (dimmed) for (const part of parts) part.style.opacity = String(opacity(groupOf(slot, beat)));
      nodes.push(...parts);
      return;
    }
    const alone = dimmed && shared.has(slot);
    if (alone) for (const part of parts) part.style.opacity = String(opacity(groupOf(slot, beat)) * Number(part.style.opacity || 1));
    let container = containers.get(slot);
    if (!container) {
      const tech = full && slot === "tech";
      container = h("div", { class: tech ? "slot tech" : "slot", "data-slot": slot, ...(tech ? { "data-secondary": true } : {}), style: { ...box(layout.slots[slot]), ...(dimmed && !alone ? { opacity: String(opacity(groupOf(slot, beat))) } : {}) } });
      if (tech) {
        // The frame of the technical layer changes only by fading, as does everything in it.
        const header = h("div", { class: "tech-header" }, beat.header);
        const body = h("div", { class: "tech-body" });
        container.append(header, body);
        const arrived = progress(f - beat.at, 0, ENTER_FRAMES);
        const stays = progress(Math.max(...jobs.filter((job) => job.slot === slot).map((job) => leaving(scene, job.beat, slot, slotOf))) - f, 0, EXIT_FRAMES);
        container.style.opacity = String(Math.min(arrived, stays));
      }
      containers.set(slot, container);
      nodes.push(container);
    }
    // The confirming panel of a payoff is at full strength, wherever it is.
    if (payoff && beat === payoff.beat) container.classList.add("payoff");
    (container.querySelector(":scope > .tech-body") ?? container).append(...parts);
  });

  if (payoff) nodes.push(...payoffMarks({ ...base }, visible.has("rail")));
  for (const entry of caption(layout, scene, f)) {
    nodes.push(entry.node);
    hooks.unshift(entry.after);
  }
  // The full cut shows where it is with the indicator; the Short with the title of the scene.
  // A scene that opens on the diagram shows it alone, then fades the rest of its picture in.
  const opening = full ? openingOf(scene) : undefined;
  if (opening) {
    const shown = progress(f, opening.fade, opening.in);
    if (shown < 1) {
      const diagram = nodes.filter((node) => node.classList?.contains("diagram-hold"));
      const rest = h("div", { class: "opening", style: { opacity: String(shown) } }, nodes.filter((node) => !diagram.includes(node)));
      nodes.splice(0, nodes.length, rest, ...diagram);
    }
  }
  if (full && scene.chapter >= 1 && !scene.card) nodes.push(indicator({ ...base }));
  if (scene.section && layout.section) {
    nodes.push(h("div", { class: "section", "data-fit": true, "data-critical": true, style: { ...box(layout.section), "font-size": `${layout.size.section}px` } }, h("span", {}, scene.section)));
  }
  if (guides) nodes.push(...drawGuides(layout));
  const before = timeline.scenes[timeline.scenes.indexOf(scene) - 1];
  if (full && scene.layout === "flow" && before?.card) {
    const beam = handover(base);
    if (beam) nodes.push(beam);
  }
  root.append(...nodes);
  return { root, hooks };
}

/** The `diagram-hold` beat with which a scene opens, if it has one. */
const openingOf = (scene) => scene.beats.find((beat) => beat.do === "diagram-hold" && beat.at === 0);

/**
 * The layers of video frame `n`, the lower one first. In the full cut a scene crossfades over its neighbour
 * (`under`); in the Short it fades from and to the background.
 */
async function layersOf(scene, f) {
  if (cut !== "full") {
    const previous = timeline.scenes[timeline.scenes.indexOf(scene) - 1];
    const top = await drawScene(scene, f);
    if (!previous || f >= SCENE_FADE) return [top];
    const under = await drawScene(previous, previous.frames - 1);
    under.root.dataset.layer = "under";
    top.root.style.opacity = String(progress(f + 1, 0, SCENE_FADE));
    return [under, top];
  }
  const index = timeline.scenes.indexOf(scene);
  const previous = timeline.scenes[index - 1];
  const next = timeline.scenes[index + 1];
  let other;
  let shown = 1;
  const into = scene.card ? CARD_IN : CROSSFADE;
  // No crossfade into a scene that opens on the diagram: two layers of text would lie over each other.
  if (previous && (scene.card || !previous.card || (previous.id === "C1" && scene.id === "S02")) && !openingOf(scene) && f < into) {
    other = [previous, previous.frames - 1];
    shown = progress(f + 1, 0, into + 1);
  } else if (scene.card && scene.id !== "C1" && next && f >= scene.frames - CARD_OUT) {
    other = [next, 0];
    shown = progress(scene.frames - 1 - f, 0, CARD_OUT);
  }
  const top = await drawScene(scene, f);
  if (!other) return [top];
  const under = await drawScene(other[0], other[1]);
  // The layer below has been checked in its own scene.
  under.root.dataset.layer = "under";
  top.root.style.opacity = String(shown);
  return [under, top];
}

/**
 * Draws video frame `n`. Resolves, once every picture is decoded and drawn, with a key that is equal for two frames
 * only when they look the same.
 */
async function renderFrame(n) {
  const scene = sceneAt(n);
  const layers = await layersOf(scene, n - scene.start);
  stage.replaceChildren(...layers.map((layer) => layer.root));
  for (const hook of layers.flatMap((layer) => layer.hooks)) hook();
  // What is shifted by an entrance is in transit.
  for (const element of stage.querySelectorAll('[style*="translate:"]')) if (element.style.translate && element.style.translate !== "0px") element.dataset.moving = "";
  return `${stage.innerHTML}|${[...stage.querySelectorAll("canvas")].map((canvas) => canvas.dataset.key).join("|")}`;
}

const describe = (element) => `${element.className || element.tagName.toLowerCase()} "${element.textContent.slice(0, 60)}"`;

/** The opacity with which an element of the diagram is drawn. */
function strength(element) {
  let opacity = 1;
  for (let node = element; node && node !== stage; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  return opacity;
}

/** The labels of the diagram at rest that lie over another label, or over a tile that is not their own. */
function diagramOverlaps(texts, tiles) {
  const atRest = (element) => !element.closest("[data-moving]") && strength(element) > 0.2;
  const meet = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  // The box of a line of text without the room above its capitals and below its descenders.
  const labels = texts.filter(atRest).map((element) => {
    const r = element.getBoundingClientRect();
    return { element, box: { left: r.left, right: r.right, top: r.top + r.height * 0.18, bottom: r.bottom - r.height * 0.18 } };
  });
  const found = [];
  labels.forEach((a, i) => {
    for (const b of labels.slice(i + 1)) if (meet(a.box, b.box)) found.push({ element: `"${a.element.textContent}" over "${b.element.textContent}"` });
    for (const tile of tiles.filter(atRest)) {
      if (!tile.contains(a.element) && meet(a.box, tile.querySelector("rect").getBoundingClientRect())) found.push({ element: `"${a.element.textContent}" over tile ${tile.dataset.tile}` });
    }
  });
  return found;
}

/** Draws frame `n` and reports text that does not fit, critical elements outside their zones, captions and text. */
async function audit(n) {
  await renderFrame(n);
  const scene = sceneAt(n);
  const layout = layouts[scene.layout];
  const moving = (element) => element.closest("[data-moving]") || element.querySelector("[data-moving]");
  const own = (selector) => [...stage.querySelectorAll(selector)].filter((element) => !element.closest('[data-layer="under"]'));
  const fit = own("[data-fit], .slot")
    .filter((element) => !moving(element) && element.checkVisibility({ visibilityProperty: true }))
    .filter((element) => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
    .map((element) => ({ element: element.dataset.slot ? `slot ${element.dataset.slot}` : describe(element), scroll: [element.scrollWidth, element.scrollHeight], client: [element.clientWidth, element.clientHeight] }));
  const inZone = (r) => layout.zones.some((z) => r.left >= z.x - 1 && r.top >= z.y - 1 && r.right <= z.x + z.w + 1 && r.bottom <= z.y + z.h + 1);
  const unsafe = own("[data-critical]")
    .filter((element) => !moving(element) && element.checkVisibility({ visibilityProperty: true }))
    .map((element) => ({ element, r: element.getBoundingClientRect() }))
    .filter(({ r }) => !inZone(r))
    .map(({ element, r }) => ({ element: describe(element), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] }));
  const captions = own("[data-caption]").map((element) => {
    const style = getComputedStyle(element);
    return { text: element.textContent, color: style.color, background: style.backgroundColor, size: Number.parseFloat(style.fontSize), lines: captionLines(element) };
  });
  // Every drawn quote and step, and anything else that claims to show a trace line (acceptance check 7).
  const drawn = own("[data-seq], .quote, .step")
    .map((element) => ({ element: describe(element), seq: element.dataset.seq }));
  const overlap = ["flow", "setup"].includes(scene.layout) ? diagramOverlaps(own("[data-diagram] text[data-critical]"), own("[data-diagram] [data-tile]"))
    // The labels of the toolbox map at rest (R1).
    : scene.layout === "map" ? diagramOverlaps(own("[data-map] [data-label]"), []) : [];
  return { frame: n, scene: scene.id, fit, unsafe, overlap, captions, drawn, text: stage.innerText };
}

window.__ready = ready();
window.__renderFrame = renderFrame;
window.__audit = audit;
/** Draws the still `name` (registered in components/index.js) and returns its size. */
window.__renderStill = async (name) => {
  const still = stills.get(name);
  if (!still) throw new Error(`unknown still: ${name}`);
  stage.style.width = `${still.width}px`;
  stage.style.height = `${still.height}px`;
  stage.replaceChildren(...asList(await still.render({ shot, message, facts, loadImage, stage })));
  return { width: still.width, height: still.height };
};
