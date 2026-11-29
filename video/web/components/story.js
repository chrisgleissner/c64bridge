// The title screen, quotes from recorded results, the steps of one call and the end card.
import { columnsFor, commandLines, h } from "../lib/dom.js";
import { clipFrame, clipRange } from "../lib/clip.js";
import { jsonLines, wrapWords } from "../lib/json.js";
import { findRow } from "../lib/bm.js";
import { monitorFrames, resultText, toolName } from "../lib/trace.js";
import { easeInOut, progress } from "../lib/ease.js";
import { beamStrip, glowOf, targetList, targetPicture } from "./beam.js";
import { beam as stripeMarkup } from "../lib/architecture.js";
import { resultData } from "./debug.js";
import { wipe } from "./agent.js";

const files = new Map();

function loadVars(url) {
  let entry = files.get(url);
  if (!entry) {
    entry = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
      return response.json();
    });
    files.set(url, entry);
  }
  return entry;
}

/** C64 colours of the moving stripes on the title screen. */
const STRIPES = [2, 8, 7, 13, 5, 3, 14, 6, 4, 10];
const STRIPE = 96;

const stripes = (t, direction) => h("div", { class: "stripes" }, h("div", { class: "stripes-run", style: { "background-position-x": `${direction * t * 3}px` } }));

/** Where the full cut's title screen puts its name, its text, the two stripe bands and the beam they become. */
const TITLE = Object.freeze({
  name: 330, text: 704, top: 168, bottom: 884, beam: 654, beamWidth: 1180, merge: 200, frames: 60,
  /** The rows that the letters of the name and of the text cover. */
  words: [[390, 604], [718, 782]],
});
const lerp = (a, b, p) => a + (b - a) * p;

/** A band of light across the picture, anchored at its middle so that it contracts into it; `shift` moves its colours. */
function band(y, width, height, block, shift, opacity) {
  const left = 960 - width / 2;
  return `<g opacity="${opacity.toFixed(3)}">${stripeMarkup(left, left + width, y, Math.round(shift / 2), 1, Math.max(6, height * 0.6))}</g>`;
}

/**
 * The full cut's title screen. The two stripe bands run, and during frames 200-260 they move under the name, shrink to
 * the 8 px bars of the beam and become it.
 */
function fullTitle(ctx, beat, t) {
  const merge = Math.round(TITLE.merge * (ctx.scene.pace ?? 1));
  const p = easeInOut(progress(ctx.frame, merge, TITLE.frames));
  const later = t - (beat.delay ?? 0);
  // The scroll slows to the beam's 1 px per frame as the bands merge.
  const shift = (Math.min(ctx.frame, merge) * 3) % (STRIPE * STRIPES.length);
  // The bands take the width of the beam first and travel then; they dim while they pass behind the words.
  const shape = easeInOut(progress(ctx.frame, merge, TITLE.frames * 0.6));
  const travel = easeInOut(progress(ctx.frame, merge + TITLE.frames * 0.2, TITLE.frames * 0.8));
  const bands = [[TITLE.top, shift], [TITLE.bottom, -shift]].map(([from, run]) => {
    const y = lerp(from, TITLE.beam, travel);
    const height = lerp(28, 8, shape);
    const cover = Math.max(0, ...TITLE.words.map(([top, bottom]) => 1 - Math.max(0, top - y - height / 2, y - height / 2 - bottom) / 30));
    return band(y, lerp(1920, TITLE.beamWidth, shape), height, lerp(STRIPE, 8, shape), lerp(run, 0, shape), 1 - 0.86 * Math.min(1, cover));
  }).join("");
  const arrived = progress(ctx.frame, merge + TITLE.frames - 12, 12);
  const layer = h("div", { class: "beam", style: { position: "absolute", left: "0px", top: "0px" } });
  const x0 = 960 - TITLE.beamWidth / 2;
  layer.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">${arrived < 1 ? bands : ""}</svg>`;
  const joined = arrived > 0 ? beamStrip(ctx, { x: x0, y: TITLE.beam - 40, w: TITLE.beamWidth, h: 80 }, { height: 10, opacity: arrived }) : undefined;
  return [
    layer,
    ...(joined ? [joined] : []),
    h("div", { class: "title-name title-name-full", "data-critical": true, "data-fit": true, style: { top: `${TITLE.name}px` } }, beat.name,
      h("span", { class: "title-cursor", style: Math.floor(t / 25) % 2 ? { visibility: "hidden" } : {} })),
    h("div", { class: "title-text title-text-full", "data-critical": true, "data-fit": true, style: { top: `${TITLE.text}px`, ...(later >= 0 ? wipe(later) : { visibility: "hidden" }) } }, beat.text),
  ];
}

/**
 * The title screen: the name, and `delay` frames later one line that says what it is. Fields: `name`, `text`, `delay`.
 */
const title = {
  name: "title",
  slot: "panel",
  render(ctx, beat, t) {
    if (ctx.cut === "full") return fullTitle(ctx, beat, t);
    const later = t - (beat.delay ?? 0);
    const big = ctx.cut === "short" ? 150 : 230;
    return h("div", { class: "title" },
      stripes(t, 1),
      h("div", { class: "title-name", "data-critical": true, "data-fit": true, style: { "font-size": `${big}px` } }, beat.name,
        h("span", { class: "title-cursor", style: Math.floor(t / 25) % 2 ? { visibility: "hidden" } : {} })),
      h("div", { class: "title-text", "data-critical": true, "data-fit": true, style: { "font-size": `${ctx.layout.size.caption + 8}px`, ...(later >= 0 ? wipe(later) : { visibility: "hidden" }) } }, beat.text),
      stripes(t, -1));
  },
};

/**
 * Words of a recorded request or result, in large type. Each entry of `show` must occur in the message of `ref`, so
 * that nothing is shown that was not recorded. Fields: `ref`, `title`, `show`, `lane` (border colour), `rows` (mark
 * each shown line with its row of the recorded screen text, for the `connector`).
 */
/** The shown form of a quoted line: a count of one takes a singular noun. */
export const countWording = (text) => text.replace(/\b1 hits\b/g, "1 hit");

const quote = {
  name: "quote",
  slot: "panel",
  render(ctx, beat, t) {
    const found = ctx.message(beat.ref);
    const recorded = `${found.message ? resultText(found.message) : ""}\n${found.record.raw}`;
    const missing = beat.show.find((text) => !recorded.includes(text));
    if (missing !== undefined) throw new Error(`seq ${found.record.seq}: the message does not contain ${JSON.stringify(missing)}`);
    const size = ctx.layout.size.quote;
    const columns = columnsFor(ctx.rect.w - 40, size);
    return h("div", { class: `panel quote ${beat.lane ?? "ok"}`, "data-critical": true, "data-fit": true, "data-seq": found.record.seq, style: wipe(t) },
      h("div", { class: "quote-title", style: { "font-size": `${ctx.layout.size.text}px` } }, beat.title),
      h("div", { class: "mono", style: { "font-size": `${size}px` } }, beat.show.flatMap((text) => {
        // The screen text starts on the second line of a read_screen result; the output is its last occurrence.
        const index = beat.rows ? resultText(found.message).split("\n").findLastIndex((line) => line.includes(text)) : -1;
        if (beat.rows && index < 1) throw new Error(`seq ${found.record.seq}: ${JSON.stringify(text)} is not a row of the screen`);
        return wrapWords(countWording(text), columns).map((line) => h("div", { class: "line hl", ...(beat.rows ? { "data-hl": true, "data-row": index - 1, "data-length": [...text].length } : {}) }, line));
      })));
  },
};

/**
 * What c64bridge did in the emulator during one recorded call, in plain words, one step after the other. Every step
 * names the monitor command that shows it happened. Fields: `ref`, `every`, `steps` [{ name, start?, after?, text }].
 */
const steps = {
  name: "steps",
  slot: "panel",
  render(ctx, beat, t) {
    const requests = monitorFrames(ctx.shot(beat.ref.shot).trace, beat.ref.call).filter((frame) => frame.dir === "c2s");
    const every = beat.every ?? 60;
    const newest = Math.min(beat.steps.length - 1, Math.floor(t / every));
    return h("div", { class: "steps", "data-fit": true, style: { "font-size": `${ctx.layout.size.text}px` } }, beat.steps.map((step, i) => {
      const frame = requests[findRow(requests, step)];
      return h("div", { class: `step${i === newest ? " now" : ""}`, "data-critical": true, "data-fit": true, "data-seq": frame.seq, style: t >= i * every ? wipe(t - i * every) : { visibility: "hidden" } },
        h("span", { class: "step-number" }, i + 1), h("span", {}, step.text));
    }));
  },
};

/** A line of the end card; a command that is wider than the panel wraps between words. */
function endLine(ctx, entry, width) {
  const size = entry.size ?? ctx.layout.size.text;
  const pieces = entry.mono ? commandLines(entry.text, columnsFor(width, size)) : [entry.text];
  return { class: `end-line${entry.mono ? " mono" : ""}${entry.muted ? " muted" : ""}`, style: { "font-size": `${size}px`, color: entry.color }, pieces: pieces.map((piece) => h("div", {}, piece)) };
}

/** The colours of the four target icons, in the diagram's order. */
const TARGET_COLORS = ["var(--bm)", "var(--bm)", "var(--bm)", "var(--bm)"];

/** The four targets in one row (full) or two by two (Short), each with its picture and name. */
async function endTargets(ctx, entry, style) {
  const short = ctx.cut === "short";
  const [w, ph] = short ? [64, 48] : [224, 160];
  const targets = targetList(entry.targets, entry.vice);
  const pictures = await Promise.all(targets.map((target, i) => targetPicture(ctx, target, w, ph, TARGET_COLORS[i])));
  return h("div", { class: "end-targets", "data-secondary": true, "data-fit": true, style: { "font-size": `${entry.size}px`, ...style } },
    targets.map((target, i) => h("div", { class: "end-target" }, pictures[i], h("div", {}, target.name))));
}

/** The beam as the frame of the Short's end card: four stretches that move along its edges. */
function beamFrame(ctx, width, height) {
  const glow = glowOf(ctx);
  const edge = (length, transform) => `<g transform="${transform}">${stripeMarkup(0, length, 0, ctx.frame, glow, 8)}</g>`;
  const frame = h("div", { class: "beam", style: { position: "absolute", left: "0px", top: "0px" } });
  frame.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    edge(width, "translate(0 4)") + edge(height, `translate(${width - 4} 0) rotate(90)`) +
    edge(width, `translate(${width} ${height - 4}) rotate(180)`) + edge(height, `translate(4 ${height}) rotate(-90)`) + "</svg>";
  return frame;
}

/**
 * The end card. Fields: `lines` [{ text, mono, size, muted, color, secondary, at, gap } or { targets, vice, size, at }].
 * In the full cut each line enters at its frame `at` of the beat; in the Short the card has the beam as its frame.
 */
const endPanel = {
  name: "end-panel",
  slot: "panel",
  async render(ctx, beat, t) {
    const full = ctx.cut === "full";
    const width = ctx.rect.w - 60;
    const children = await Promise.all(beat.lines.map(async (entry) => {
      const entrance = full ? (t >= (entry.at ?? 0) ? wipe(t - (entry.at ?? 0)) : { visibility: "hidden" }) : {};
      const gap = entry.gap === undefined ? {} : { "margin-top": `${entry.gap}px` };
      if (entry.targets) return endTargets(ctx, entry, { ...entrance, ...gap });
      const line = endLine(ctx, entry, width);
      return h("div", { class: line.class, "data-fit": true, ...(entry.secondary ? { "data-secondary": true } : {}), style: { ...line.style, ...entrance, ...gap } }, line.pieces);
    }));
    if (!full) {
      return h("div", { class: "end-panel end-panel-short", "data-critical": true, "data-fit": true, style: wipe(t) }, beamFrame(ctx, ctx.rect.w, ctx.rect.h), children);
    }
    return h("div", { class: "end-screen", "data-critical": true, "data-fit": true }, children);
  },
};

/** Empties its slot. */
const blank = { name: "blank", slot: "panel", render: () => undefined };

/**
 * The game variables that the script read for the recorded frame that the C64 pane shows (`vars.json` of the shot).
 * The frame is that of the latest `c64` beat of the scene. Fields: `shot`, `title` (lines), `keys`.
 */
const hud = {
  name: "hud",
  slot: "gutter",
  async render(ctx, beat) {
    const pane = ctx.scene.resolved.filter((other) => other.do === "c64" && other.at <= ctx.frame && other.clip).at(-1);
    if (pane?.clip.shot !== beat.shot) throw new Error(`the C64 pane does not show shot ${beat.shot}`);
    const shot = ctx.shot(beat.shot);
    const index = clipFrame(clipRange(shot.info, pane.clip), ctx.frame - pane.at, pane.clip.loop === true);
    const vars = (await loadVars(`${shot.base}/vars.json`)).frames[index];
    if (!vars) throw new Error(`shot ${beat.shot} has no variables for frame ${index}`);
    return h("div", { class: "hud mono", "data-critical": true, "data-secondary": true, "data-fit": true, style: { "font-size": `${ctx.layout.size.label}px` } },
      h("div", { class: "hud-title" }, beat.title.map((text) => h("div", {}, text))),
      beat.keys.map((key) => {
        if (vars[key] === undefined) throw new Error(`vars.json holds no ${key}`);
        return h("div", { class: "hud-value" }, h("div", { class: "muted" }, key), h("div", {}, vars[key]));
      }));
  },
};

/** `"key": value` as wrapped lines, without the braces around it. */
const fieldLines = (key, value, columns) => jsonLines({ [key]: value }, { columns: columns + 2 }).slice(1, -1)
  .map((segments) => segments.map((segment, i) => (i === 0 ? { ...segment, text: segment.text.slice(2) } : segment)));

/**
 * Chosen fields of a recorded result: `fields` of the structured data, then the first entry of its list `list`, marked
 * as an error, `after` frames later. `entry` names the shown keys of that entry. With `plain`, the values are shown
 * without JSON syntax, and all but the last key of the entry share its heading line. Fields: `ref`, `size`.
 */
const resultFields = {
  name: "result-fields",
  slot: "wire",
  render(ctx, beat, t) {
    const found = ctx.message({ ...beat.ref, part: "response" });
    const data = resultData(found);
    const size = beat.size ?? ctx.layout.size.code;
    const columns = columnsFor(ctx.rect.w - 30, size);
    const row = (segments, hl) => h("div", { class: `line${hl ? " hl" : ""}` }, segments.map((segment) => h("span", { class: segment.cls }, segment.text)));
    const wrapped = (value) => wrapWords(String(value), columns).map((text) => [{ text, cls: "value" }]);
    const need = (value, what) => {
      if (value === undefined) throw new Error(`seq ${found.record.seq}: the result has no ${what}`);
      return value;
    };
    const entry = need(data[beat.list]?.[0], `${beat.list}[0]`);
    const values = beat.entry.map((key) => [key, need(entry[key], `${beat.list}[0].${key}`)]);
    const shown = beat.fields.flatMap((key) => (beat.plain ? wrapped(need(data[key], key)) : fieldLines(key, need(data[key], key), columns)));
    const title = beat.plain ? `${beat.list}[0] · ${values.slice(0, -1).map(([key, value]) => `${key} ${value}`).join(" · ")}` : `${beat.list}[0]`;
    const lost = beat.plain ? wrapped(values.at(-1)[1]) : values.flatMap(([key, value]) => fieldLines(key, value, columns));
    const later = t - (beat.after ?? 0);
    return h("div", { class: "panel ok mono packet", style: { "font-size": `${size}px`, ...wipe(t) }, "data-critical": true, "data-fit": true, "data-seq": found.record.seq },
      h("div", { class: "packet-head" }, h("span", {}, `result · ${toolName(found.request).tool}`), h("span", { class: "side" }, `id ${found.requestRecord.id}`)),
      shown.map((segments) => row(segments)),
      h("div", { class: "err", style: later >= 0 ? wipe(later) : { visibility: "hidden" } },
        h("div", { class: "line", style: { color: "var(--lane)", "font-weight": "700" } }, title),
        lost.map((segments) => row(segments, true))));
  },
};

/** A text panel. Fields: `text`, `label`, `size`, `lane` (the border colour class). */
const note = {
  name: "note",
  slot: "wire",
  render(ctx, beat, t) {
    return h("div", { class: `panel note ${beat.lane ?? ""}`, "data-critical": true, "data-fit": true, style: wipe(t) },
      beat.label ? h("div", { class: "label" }, beat.label) : undefined,
      h("div", { style: { "font-size": `${beat.size ?? 32}px` } }, beat.text));
  },
};

export default [title, quote, steps, endPanel, blank, hud, resultFields, note];
