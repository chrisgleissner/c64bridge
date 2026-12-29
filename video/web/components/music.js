// The music chapter (SPEC.md section 6.3, S09a-c): the score panel and what its parts mean, the
// voice oscilloscopes, the conversion view and the GoatTracker round trip. Every text, note, number and wave comes from
// the files, responses and sound recorded by shot `sidsource` (facts.sidsource, facts.formats, the shot directory).
import { box, h } from "../lib/dom.js";
import { easeInOut, easeOut, progress } from "../lib/ease.js";
import { wrapWords } from "../lib/json.js";
import { parseWav, peak, windowStart } from "../lib/wav.js";
import { columnsOf, conversionView } from "../lib/conversion.js";
import { ATTACK_MS, changedLines, grooveNotes, scoreRows } from "../lib/score.js";
import { wipe } from "./agent.js";
import { beamStrip, pulseMarkup } from "./beam.js";

const VIDEO_FPS = 50;
const colour = (n) => `var(--ui-${n})`;
const SAW = colour(7);
const TRIANGLE = colour(13);

function music(ctx) {
  const found = ctx.facts.sidsource;
  if (!found) throw new Error("facts.sidsource is missing: shot sidsource is not recorded");
  return found;
}

/** An absolutely placed SVG with markup `body`, in the coordinates of `rect`. */
function drawing(rect, body, style = {}) {
  const holder = h("div", { class: "music-svg", style: { ...box(rect), ...style } });
  holder.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.w}" height="${rect.h}" viewBox="0 0 ${rect.w} ${rect.h}" overflow="visible">${body}</svg>`;
  return holder;
}

const text = (rect, content, className = "", style = {}) =>
  h("div", { class: `music-text ${className}`, "data-fit": true, "data-critical": true, style: { ...box(rect), ...style } }, content);

/** A tick in the colour of success. */
const tick = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24"><path d="M3 13L9 19L21 5" fill="none" stroke="var(--ok)" stroke-width="4"/></svg>`;
const svgSpan = (markup) => {
  const span = h("span", { class: "music-icon" });
  span.innerHTML = markup;
  return span;
};

/** The path of `periods` periods of a triangle or sawtooth in a box. */
function wavePath(kind, x, y, w, ht, periods = 2) {
  const step = w / periods;
  let d = `M${x} ${y + ht}`;
  for (let i = 0; i < periods; i += 1) {
    const at = x + i * step;
    d += kind === "saw" ? `L${at + step} ${y}L${at + step} ${y + ht}` : `L${at + step / 2} ${y}L${at + step} ${y + ht}`;
  }
  return d;
}
const waveMarkup = (kind, x, y, w, ht, periods, stroke = kind === "saw" ? SAW : TRIANGLE, width = 5) =>
  `<path d="${wavePath(kind, x, y, w, ht, periods)}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="miter"/>`;
const WAVE_NAMES = { tri: "triangle", saw: "sawtooth" };

// ---------------------------------------------------------------- S09a: the score

const ROW = 27;
const SCORE_COLUMNS = 80;
const HEAD = 48;

/** Where each part of the score lies: its outlined ranges (display rows) and the rows it highlights (at most 3). */
export function scoreParts(rows) {
  const index = (pattern, from = 0) => {
    const found = rows.findIndex((row, i) => i >= from && pattern.test(row.text));
    if (found < 0) throw new Error(`the score has no line ${pattern}`);
    return found;
  };
  const instruments = index(/^instruments:/);
  const kit = index(/^kit:/);
  const lead = index(/^ {2}lead:/, instruments);
  const bass = index(/^ {2}bass:/, instruments);
  const voice2 = index(/^ {2}- id: 2/);
  const sections = index(/^sections:/);
  const timeline = index(/^timeline:/);
  const theme = index(/^ {6}theme: \{groove/, voice2);
  return {
    head: { frames: [], lit: [index(/^sidsource:/), index(/^title:/), index(/^tempo:/)], top: 0 },
    instrument: { frames: [{ tag: "INSTRUMENT", from: instruments, to: kit }], lit: [index(/waveform:/, lead), index(/adsr:/, lead), index(/filtertable:/, bass)], top: instruments - 2 },
    pattern: { frames: [{ tag: "PATTERN", from: voice2, to: sections }], lit: [theme, theme + 1, theme + 2], top: voice2 - 4 },
    section: {
      frames: [{ tag: "SECTION", from: sections, to: timeline }, { tag: "TIMELINE", from: timeline, to: rows.length }],
      lit: [index(/^ {2}intro:/, sections), index(/^ {2}theme:/, sections), timeline], top: rows.length,
    },
  };
}

function highlighted(line) {
  if (line.trimStart().startsWith("#")) return [h("span", { class: "yaml-comment" }, line)];
  return line.split(/("[^"]*"|[A-Za-z_][A-Za-z0-9_]*:|-?\b\d+(?:\.\d+)?\b)/).filter(Boolean).map((part) => {
    if (part.startsWith('"')) {
      const pieces = part.split(/(@[a-z]+)/).filter(Boolean);
      return h("span", { class: "yaml-string" }, pieces.map((piece) => (piece.startsWith("@") ? h("span", { class: "yaml-at" }, piece) : piece)));
    }
    if (part.endsWith(":")) return h("span", { class: "yaml-key" }, part);
    if (/^-?\d/.test(part)) return h("span", { class: "yaml-number" }, part);
    return part;
  });
}

/** The score file. Fields: `stops` [{ at (scene frame), part }]: the camera moves to each part in 50 frames. */
const scorePanel = {
  name: "score-panel",
  slot: "score",
  render(ctx, beat, t) {
    const file = music(ctx).scores.v1;
    const rows = scoreRows(file.text, SCORE_COLUMNS);
    const parts = scoreParts(rows);
    const { w, h: height } = ctx.rect;
    const view = height - HEAD - 16;
    const visible = Math.floor(view / ROW);
    const topOf = (name) => Math.max(0, Math.min(parts[name]?.top ?? parts.section.top, rows.length - visible));
    const stops = beat.stops.filter((stop) => stop.at <= ctx.frame);
    const now = stops.at(-1) ?? beat.stops[0];
    const before = stops.at(-2);
    const checking = now.part === "check";
    const part = parts[checking ? "section" : now.part];
    const since = ctx.frame - now.at;
    const move = before ? easeInOut(progress(since, 0, 50)) : 1;
    const scroll = (before ? topOf(before.part) + (topOf(now.part) - topOf(before.part)) * move : topOf(now.part)) * ROW;
    // The marks of a part appear when the camera has arrived; those of the check part stay as they are.
    const arrived = checking ? 1 : progress(since, before ? 44 : 20, 10);
    const lit = new Set(checking ? [] : part.lit);
    const body = rows.map((row, i) => h("div", { class: "score-row", style: { top: `${i * ROW}px` } },
      lit.has(i) ? h("span", { class: "score-lit", style: { opacity: String(arrived) } }) : undefined,
      h("span", { class: "score-number" }, row.first ? String(row.line) : ""), h("span", { class: "score-code" }, highlighted(row.text))));
    const frames = (checking ? [] : part.frames).map((frame) => h("div", { class: "score-frame", style: { top: `${frame.from * ROW - 2}px`, height: `${(frame.to - frame.from) * ROW + 4}px`, opacity: String(arrived) } },
      h("span", { class: "score-tag" }, frame.tag)));
    // The check: a line of success runs down the file, then the whole panel takes its colour.
    const scan = checking ? progress(since, 20, 60) : 0;
    return h("div", { class: `score${checking && scan >= 1 ? " checked" : ""}`, style: { width: `${w}px`, height: `${height}px`, ...wipe(t) } },
      h("div", { class: "score-head" }, h("span", { "data-critical": true }, file.file), h("span", { class: "muted" }, "SIDSource score")),
      h("div", { class: "score-view", style: { top: `${HEAD}px`, height: `${view}px` } },
        h("div", { class: "score-doc", style: { transform: `translateY(${-scroll}px)` } }, body, frames)),
      scan > 0 && scan < 1 ? h("div", { class: "score-scan", style: { top: `${HEAD + scan * view}px` } }) : undefined);
  },
};

function instrumentCard(ctx, t) {
  const { lead, bass } = music(ctx).scores.v1.doc.instruments;
  const [a, d, s, r] = lead.adsr;
  // The widths follow the square root of the SID's times, so that a short attack can be seen.
  const widths = [ATTACK_MS[a], ATTACK_MS[d] * 3, 0, ATTACK_MS[r] * 3].map((ms) => Math.sqrt(ms));
  const hold = 150;
  const scale = (570 - hold) / (widths[0] + widths[1] + widths[3]);
  const [x0, base, top] = [10, 168, 8];
  const level = base - (base - top) * (s / 15);
  const x1 = x0 + widths[0] * scale;
  const x2 = x1 + widths[1] * scale;
  const x3 = x2 + hold;
  const x4 = x3 + widths[3] * scale;
  const d1 = `M${x0} ${base}L${x1} ${top}L${x2} ${level}L${x3} ${level}L${x4} ${base}`;
  const share = easeInOut(progress(t, 20, 70));
  const labels = [["A", a, (x0 + x1) / 2], ["D", d, (x1 + x2) / 2], ["S", s, (x2 + x3) / 2], ["R", r, (x3 + x4) / 2]];
  const envelope = `<defs><clipPath id="adsr"><rect x="0" y="0" width="${590 * share}" height="200"/></clipPath></defs>` +
    `<line x1="0" y1="${base}" x2="590" y2="${base}" stroke="var(--muted)" stroke-width="1"/>` +
    `<g clip-path="url(#adsr)"><path d="${d1}Z" fill="var(--accent)" fill-opacity="0.28"/><path d="${d1}" fill="none" stroke="var(--ui-1)" stroke-width="4"/></g>` +
    labels.map(([name, value, x]) => `<text x="${x}" y="${base + 28}" text-anchor="middle" class="svg-mono" fill="var(--text)" font-size="22">${name} ${value}</text>`).join("");
  return [
    text({ x: 22, y: 20, w: 596, h: 34 }, "one instrument: lead", "music-label"),
    drawing({ x: 22, y: 66, w: 590, h: 90 }, waveMarkup("tri", 6, 8, 280, 74, 3)),
    text({ x: 334, y: 66, w: 284, h: 90 }, [h("div", { class: "music-big", style: { color: TRIANGLE } }, WAVE_NAMES[lead.waveform]), h("div", { class: "music-sub" }, "wave")]),
    text({ x: 22, y: 176, w: 596, h: 30 }, "envelope", "music-sub"),
    drawing({ x: 22, y: 212, w: 590, h: 204 }, envelope),
    text({ x: 22, y: 440, w: 596, h: 34 }, `bass: ${bass.waveform} wave, ${bass.filtertable[0].type.replace("pass", "-pass")} filter at ${bass.filtertable[0].cutoff}`, "music-line"),
  ];
}

/** Piano roll of the lead's theme: four bars, one block per note, a playhead at the tempo of the score. */
function patternCard(ctx, t) {
  const { doc } = music(ctx).scores.v1;
  const pattern = doc.voices[1].patterns.theme;
  const { steps, notes } = grooveNotes(pattern.groove);
  const bars = pattern.bars;
  const perBar = steps / bars;
  const numbers = notes.map((note) => note.number);
  const [low, high] = [Math.min(...numbers), Math.max(...numbers)];
  const [w, rowH] = [596, Math.floor(290 / (high - low + 1))];
  const step = w / (perBar * 2);
  // Two rows of two bars, so that a note is wide enough to read.
  const place = (at) => ({ line: Math.floor(at / (perBar * 2)), x: (at % (perBar * 2)) * step });
  const lineH = 168;
  const pitch = (number) => 12 + ((high - number) / (high - low)) * (lineH - 46);
  const head = (progress(t, 30, 1) * ((t - 30) / VIDEO_FPS) * doc.tempo / 60 / pattern.length) % steps;
  let body = "";
  for (let line = 0; line < 2; line += 1) {
    const y = line * (lineH + 14);
    body += `<rect x="0" y="${y}" width="${w}" height="${lineH}" fill="var(--bg)"/>`;
    for (let k = 0; k <= 8; k += 1) body += `<line x1="${(k * w) / 8}" y1="${y}" x2="${(k * w) / 8}" y2="${y + lineH}" stroke="var(--muted)" stroke-opacity="${k % 4 === 0 ? 0.7 : 0.2}" stroke-width="${k % 4 === 0 ? 2 : 1}"/>`;
  }
  notes.forEach((note, i) => {
    const { line, x } = place(note.at);
    const y = line * (lineH + 14) + pitch(note.number);
    const shown = progress(t, 12 + i, 8);
    const playing = t > 30 && head >= note.at && head < note.at + note.length;
    body += `<g opacity="${shown}"><rect x="${x + 1}" y="${y}" width="${note.length * step - 3}" height="${Math.max(rowH, 14)}" fill="${playing ? "var(--ui-1)" : TRIANGLE}"/></g>`;
  });
  if (t > 30) {
    const { line, x } = place(Math.floor(head));
    const px = x + (head % 1) * step;
    body += `<line x1="${px}" y1="${line * (lineH + 14)}" x2="${px}" y2="${line * (lineH + 14) + lineH}" stroke="var(--ui-1)" stroke-width="3"/>`;
  }
  return [
    text({ x: 22, y: 20, w: 596, h: 34 }, "lead voice, pattern \"theme\"", "music-label"),
    drawing({ x: 22, y: 70, w, h: 2 * lineH + 14 }, body),
    text({ x: 22, y: 438, w: 596, h: 34 }, `${bars} bars, ${notes.length} notes, written as text`, "music-line"),
  ];
}

/** The timeline of the song: one block per section, as wide as its bars, and the filter sweep of a section. */
function sectionCard(ctx, t) {
  const { doc } = music(ctx).scores.v1;
  const order = doc.timeline;
  const total = order.reduce((sum, name) => sum + doc.sections[name].bars, 0);
  const [w, gap] = [596, 8];
  const unit = (w - gap * (order.length - 1)) / total;
  let x = 0;
  let body = "";
  const labels = [];
  const play = progress(t, 40, 200);
  order.forEach((name, i) => {
    const section = doc.sections[name];
    const width = section.bars * unit;
    const shown = easeOut(progress(t, 10 + i * 12, 15));
    const tint = name === "intro" ? colour(14) : "var(--accent)";
    body += `<g opacity="${shown}"><rect x="${x}" y="${40 * (1 - shown)}" width="${width}" height="110" fill="${tint}" fill-opacity="0.35" stroke="${tint}" stroke-width="3"/></g>`;
    labels.push(text({ x: 22 + x, y: 96, w: width, h: 80 }, [h("div", { class: "music-block" }, name), h("div", { class: "music-sub" }, `${section.bars} bars`)], "centre", { opacity: String(shown) }));
    const sweep = section.filter?.cutoff;
    if (sweep) {
      body += `<g opacity="${shown}"><path d="M${x + 6} 262L${x + width - 6} 170L${x + width - 6} 262Z" fill="var(--ui-3)" fill-opacity="0.3"/><line x1="${x + 6}" y1="262" x2="${x + width - 6}" y2="170" stroke="var(--ui-3)" stroke-width="4"/></g>`;
    }
    x += width + gap;
  });
  if (play > 0) body += `<line x1="${play * w}" y1="-8" x2="${play * w}" y2="270" stroke="var(--ui-1)" stroke-width="3"/>`;
  const sweep = doc.sections.theme.filter.cutoff;
  return [
    text({ x: 22, y: 20, w: 596, h: 34 }, "timeline: intro, theme, theme", "music-label"),
    drawing({ x: 22, y: 80, w, h: 280 }, body),
    labels,
    text({ x: 22, y: 380, w: 596, h: 34 }, `filter sweep in theme: ${sweep.from} to ${sweep.to}`, "music-line", { color: colour(3) }),
    text({ x: 22, y: 438, w: 596, h: 34 }, `volume ${doc.sections.intro.volume} in the intro, ${doc.sections.theme.volume} in the theme`, "music-line"),
  ];
}

function checkCard(ctx, t) {
  const found = music(ctx);
  const row = (y, at, title, detail) => text({ x: 22, y, w: 596, h: 130 }, [
    h("div", { class: "music-result" }, svgSpan(tick(52)), h("span", {}, title)), h("div", { class: "music-detail" }, detail),
  ], "", { opacity: String(easeOut(progress(t, at, 15))), ...(t < at + 15 ? { translate: `${24 * (1 - easeOut(progress(t, at, 15)))}px 0` } : {}) });
  const bytes = found.compileBytes.v1;
  return [
    text({ x: 22, y: 20, w: 596, h: 34 }, "c64bridge checks, then compiles", "music-label"),
    found.validation.v1.valid ? row(120, 50, "valid score", "validate: no errors") : undefined,
    row(290, 90, `${bytes} byte PRG`, "compile: a program the C64 runs"),
  ];
}

const CARDS = {
  head(ctx, t) {
    const { doc, file, text: source } = music(ctx).scores.v1;
    const facts = [`${doc.voices.length} voices`, `${Object.keys(doc.instruments).length} instruments`, `tempo ${doc.tempo}, ${doc.mode}, SID ${doc.sids[0].model}`];
    return [
      text({ x: 22, y: 40, w: 596, h: 100 }, "SIDSource", "music-title"),
      text({ x: 22, y: 150, w: 596, h: 44 }, "a song as a text file", "music-line big"),
      text({ x: 22, y: 224, w: 596, h: 40 }, `${file}: ${source.trimEnd().split("\n").length} lines`, "music-mono"),
      facts.map((fact, i) => text({ x: 22, y: 300 + i * 56, w: 596, h: 44 }, fact, "music-bullet", { opacity: String(progress(t, 40 + i * 20, 10)) })),
    ];
  },
  instrument: instrumentCard,
  pattern: patternCard,
  section: sectionCard,
  check: checkCard,
};

/** What a part of the score means, as a picture drawn from the score. Field: `part`. */
const scoreInfo = {
  name: "score-info",
  slot: "panel",
  undimmed: true,
  render(ctx, beat, t) {
    return h("div", { class: "music-card", style: { width: `${ctx.rect.w}px`, height: `${ctx.rect.h}px`, ...wipe(t) } }, CARDS[beat.part](ctx, t));
  },
};

/** The keys of the format that the part uses; the layer for tinkerers. */
const KEY_ROWS = [["waveform", "adsr", "vibrato"], ["filtertable", "wavetable", "slide_to"], ["groove", "@instrument"], ["sections", "layers", "timeline"]];
const PART_KEYS = { head: [], instrument: ["waveform", "adsr", "vibrato", "filtertable", "wavetable", "slide_to"], pattern: ["groove", "@instrument"], section: ["sections", "layers", "timeline"] };

const keyLines = {
  name: "score-keys",
  slot: "tech",
  render(ctx, beat) {
    if (beat.part === "check") {
      const found = music(ctx);
      const finding = found.lint.v1.findings[0] ?? "";
      return h("div", { class: "music-tech" },
        h("div", { class: "line" }, `validate  valid: ${found.validation.v1.valid}`),
        h("div", { class: "line" }, `lint      ${found.lint.v1.findings.length} finding, ${found.lint.v1.actionable} actionable`),
        wrapWords(finding, 50).map((line) => h("div", { class: "line muted" }, `  ${line}`)),
        h("div", { class: "line hl" }, `compile   ${found.compileBytes.v1} bytes, PRG`));
    }
    const active = new Set(PART_KEYS[beat.part]);
    return h("div", { class: "music-keys" }, KEY_ROWS.map((row) => h("div", { class: "music-key-row" },
      row.map((key) => h("span", { class: `music-key${active.has(key) ? " on" : ""}` }, key)))));
  },
};

// ---------------------------------------------------------------- S09b: hear and change it

const files = new Map();
function loadWav(url) {
  let entry = files.get(url);
  if (!entry) {
    entry = fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
      const wav = parseWav(await response.arrayBuffer());
      return { wav, peaks: new Map() };
    });
    files.set(url, entry);
  }
  return entry;
}

/** The period, in seconds, of the wave after `at`: the median distance of its rising crossings; undefined if none. */
function periodAt(wav, at) {
  const first = Math.max(0, Math.round(at * wav.rate));
  const last = Math.min(wav.samples.length, first + Math.round(0.03 * wav.rate));
  let top = 0;
  for (let i = first; i < last; i += 1) top = Math.max(top, Math.abs(wav.samples[i] - wav.mean));
  const crossings = [];
  let armed = false;
  for (let i = first; i < last; i += 1) {
    const value = wav.samples[i] - wav.mean;
    if (value < -0.4 * top) armed = true;
    else if (armed && value > 0.1 * top) {
      crossings.push(i);
      armed = false;
    }
  }
  const gaps = crossings.slice(1).map((c, i) => c - crossings[i]).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] / wav.rate : undefined;
}

/**
 * `span` seconds of the sound at `time`, triggered so that a periodic wave stands still, drawn on a canvas. The height
 * follows the loudest sample near that time, but not below `floor` of the loudest of the file, so that silence stays flat.
 */
function oscillogram(entry, url, from, time, span, { w, h: height }, traces, floor = 0.35) {
  const { wav } = entry;
  const key = `${from}`;
  if (!entry.peaks.has(key)) entry.peaks.set(key, peak(wav, from, from + 18));
  const first = windowStart(wav, time, span);
  const scaleAt = (source, at) => (height * 0.36) / Math.max(peak(source, at - 0.04, at + 0.08), floor * entry.peaks.get(key));
  const element = h("canvas", { class: "c64", width: w, height });
  const context = element.getContext("2d");
  traces({ context, first, scale: scaleAt(wav, time), scaleAt });
  element.dataset.key = `${url} ${first} ${span.toFixed(5)} ${w}x${height}`;
  return { element, first };
}

/** The wave as one line through the samples, interpolated between them. */
function strokeWave(context, wav, first, span, width, height, scale, style, thickness, dash = []) {
  context.strokeStyle = style;
  context.lineWidth = thickness;
  context.lineJoin = "round";
  context.setLineDash(dash);
  context.beginPath();
  const length = span * wav.rate;
  for (let x = 0; x <= width; x += 2) {
    const at = first + (x / width) * length;
    const i = Math.min(wav.samples.length - 2, Math.floor(at));
    const value = wav.samples[i] + (wav.samples[i + 1] - wav.samples[i]) * (at - i) - wav.mean;
    const y = height / 2 - value * scale;
    if (x === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
  context.setLineDash([]);
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * The two voices of the score, from the stems rendered from it, in step with the recording that is heard. Fields:
 * `mark` ("v1" or "v2"), `skip` (true: from the first note of the lead). In a payoff the lead takes the whole area,
 * with the triangle of version 1 at the same moment behind it.
 */
const voiceScopes = {
  name: "voice-scopes",
  slot: "scope",
  async render(ctx, beat, t) {
    const shot = ctx.shot("sidsource");
    const stems = shot.info.files.stems;
    const time = (beat.skip ? shot.info.leadSeconds : 0) + t / VIDEO_FPS;
    const urls = stems[beat.mark].map((stem) => `${shot.base}/${stem.file}`);
    const loaded = await Promise.all(urls.map(loadWav));
    const grow = ctx.payoff === undefined ? 0 : easeInOut(progress(ctx.frame - ctx.payoff, 4, 16));
    const { w, h: height } = ctx.rect;
    const gap = 8;
    const laneH = (height - gap) / 2;
    const doc = music(ctx).scores[beat.mark].doc;
    const wave = WAVE_NAMES[doc.instruments.lead.waveform];
    const lanes = [];
    if (grow < 1) {
      const span = 0.03;
      const { element } = oscillogram(loaded[0], urls[0], 0, time, span, { w: w - 4, h: laneH - 4 }, ({ context, first, scale }) =>
        strokeWave(context, loaded[0].wav, first, span, w - 4, laneH - 4, scale, css("--ui-3"), 3));
      lanes.push(h("div", { class: "lane", style: { ...box({ x: 0, y: 0, w, h: laneH }), opacity: String(1 - grow) } }, element,
        h("div", { class: "lane-label", "data-critical": true, style: { color: colour(3) } }, `voice 1: ${doc.voices[0].name.toLowerCase()}`)));
    }
    const rect = { x: 0, y: (laneH + gap) * (1 - grow), w, h: Math.round(laneH + (height - laneH) * grow) };
    // Four periods of the note that sounds, so that the shape of the wave is plain.
    const period = periodAt(loaded[1].wav, time) ?? 0.0015;
    const span = Math.min(0.014, Math.max(0.004, period * (4 + grow)));
    const inner = { w: w - 4, h: rect.h - 4 };
    const stroke = wave === "sawtooth" ? css("--ui-7") : css("--ui-13");
    let ghost;
    if (grow > 0) {
      const url = `${shot.base}/${stems.v1[1].file}`;
      ghost = await loadWav(url);
    }
    const { element } = oscillogram(loaded[1], urls[1], 0, time, span, inner, ({ context, first, scale, scaleAt }) => {
      if (ghost) {
        context.globalAlpha = 0.9 * grow;
        strokeWave(context, ghost.wav, windowStart(ghost.wav, time, span), span, inner.w, inner.h, scaleAt(ghost.wav, time), css("--ui-13"), 4, [16, 12]);
        context.globalAlpha = 1;
      }
      strokeWave(context, loaded[1].wav, first, span, inner.w, inner.h, scale, stroke, 4 + 2 * grow);
    });
    lanes.push(h("div", { class: `lane${grow > 0 ? " lead" : ""}`, style: box(rect) }, element,
      h("div", { class: "lane-label", "data-critical": true, style: { color: wave === "sawtooth" ? SAW : TRIANGLE } }, `voice 2: lead, ${wave}`),
      grow >= 1 ? h("div", { class: "lane-before", "data-critical": true }, "dashed: before, triangle") : undefined));
    return lanes;
  },
};

const waveCard = (kind, y, w, periods) => drawing({ x: 22, y, w: 596, h: 190 }, waveMarkup(kind, (596 - w) / 2, 20, w, 150, periods, undefined, 8));

/** The right column of S09b. Field: `view`: "playing", "change" or "again". */
const playCard = {
  name: "play-card",
  slot: "panel",
  undimmed: true,
  render(ctx, beat, t) {
    const { v1, v2 } = music(ctx).scores;
    const before = v1.doc.instruments.lead.waveform;
    const after = v2.doc.instruments.lead.waveform;
    let content;
    if (beat.view === "playing") {
      content = [
        text({ x: 22, y: 30, w: 596, h: 34 }, "playing in VICE", "music-label"),
        text({ x: 22, y: 80, w: 596, h: 80 }, v1.doc.title, "music-title small"),
        waveCard(before, 186, 480, 3),
        text({ x: 22, y: 400, w: 596, h: 50 }, `lead wave: ${WAVE_NAMES[before]}`, "music-line big centre", { color: TRIANGLE }),
      ];
    } else if (beat.view === "change") {
      const p = easeInOut(progress(t, Math.round(60 * (ctx.scene.pace ?? 1)), 30));
      content = [
        text({ x: 22, y: 30, w: 596, h: 34 }, "change one word", "music-label"),
        text({ x: 22, y: 110, w: 596, h: 70 }, "waveform:", "music-code centre"),
        text({ x: 22, y: 200, w: 596, h: 110 }, `"${before}"`, "music-word centre", { color: TRIANGLE, opacity: String(1 - 0.65 * p), "text-decoration": p > 0.5 ? "line-through" : "none" }),
        text({ x: 22, y: 330, w: 596, h: 110 }, `"${after}"`, "music-word centre", { color: SAW, opacity: String(p), ...(p < 1 ? { translate: `0 ${24 * (1 - p)}px` } : {}) }),
      ];
    } else {
      content = [
        text({ x: 22, y: 30, w: 596, h: 34 }, "playing again", "music-label"),
        text({ x: 22, y: 90, w: 596, h: 100 }, WAVE_NAMES[after], "music-word centre", { color: SAW }),
        waveCard(after, 220, 480, 3),
        text({ x: 22, y: 424, w: 596, h: 44 }, "same notes, brighter sound", "music-line big centre"),
      ];
    }
    return h("div", { class: `music-card${beat.view === "again" ? " ok" : ""}`, style: { width: `${ctx.rect.w}px`, height: `${ctx.rect.h}px`, ...wipe(t) } }, content);
  },
};

const screenNote = {
  name: "screen-note",
  slot: "tech",
  render(ctx) {
    const writes = ctx.shot("sidsource").trace;
    const found = (address) => writes?.some((record) => typeof record.raw === "string" && record.raw.includes('"c64_memory"') && record.raw.includes(`"${address}"`));
    if (writes && !(found("$0400") && found("$D800"))) throw new Error("the recording holds no screen writes");
    return h("div", { class: "music-tech" },
      ["The C64 screen text is written", "by c64bridge while the song plays:", "", "c64_memory write $0400  screen", "c64_memory write $D800  colours", "", "Scopes: each voice rendered from", "the same score by c64_sound render"]
        .map((line) => h("div", { class: `line${line.startsWith("c64_memory") ? " hl" : ""}` }, line || " ")));
  },
};

const scoreDiff = {
  name: "score-diff",
  slot: "tech",
  render(ctx) {
    const { v1, v2 } = music(ctx).scores;
    const changes = changedLines(v1.text, v2.text);
    if (changes.length !== 1) throw new Error(`the two scores differ in ${changes.length} lines, not one`);
    const [change] = changes;
    const lines = v1.text.split("\n");
    const context = (line) => h("div", { class: "line" }, `  ${lines[line - 1]}`);
    return h("div", { class: "music-tech diff" },
      h("div", { class: "line muted" }, `${v2.file}, line ${change.line}`),
      context(change.line - 2), context(change.line - 1),
      h("div", { class: "line removed" }, `- ${change.before}`),
      h("div", { class: "line added" }, `+ ${change.after}`),
      context(change.line + 1), context(change.line + 2));
  },
};

// ---------------------------------------------------------------- S09c: the conversion view and the round trip

/** The left rectangle of the chapter, in video pixels. */
const AREA = Object.freeze({ x: 48, y: 100, w: 1152, h: 816 });
const HUB_Y = 432;
const CHIP = Object.freeze({ w: 322, wide: 356, h: 52, step: 58, top: 56 });
const HUB_BOX = Object.freeze({ x: 446, y: HUB_Y - 120, w: 260, h: 240 });
const FLY = 16;
const FIRST_FORMATS = new Set(["midi", "goattracker", "sid", "wav"]);
const REBUILD_FORMATS = new Set(["sid", "siddump", "vice-dump"]);

/** Strength of a format during the first map, approximate-import and experimental-rebuild captions. */
export function formatStrength(row, frame, beat) {
  if (frame >= beat.experimental) return REBUILD_FORMATS.has(row.id) ? 1 : 0.5;
  if (frame >= beat.dashed) return row.approximate ? 1 : 0.5;
  return FIRST_FORMATS.has(row.id) ? 1 : 0.35;
}

/** A text file as pixel art. */
function fileIcon(x, y, s) {
  const cell = (cx, cy, w, ht, fill) => `<rect x="${x + cx * s}" y="${y + cy * s}" width="${w * s}" height="${ht * s}" fill="${fill}"/>`;
  return cell(0, 0, 9, 14, "var(--text)") + cell(9, 3, 3, 11, "var(--text)") + cell(9, 1, 1, 2, "var(--muted)") + cell(10, 2, 1, 1, "var(--muted)") +
    [3, 5, 7, 9, 11].map((row, i) => cell(2, row, [6, 8, 5, 8, 4][i], 1, "var(--accent)")).join("");
}

/** The frames at which the formats start to fly: one per half beat of the bed, the read ones first. */
function schedule(ctx, beat, reads, writes) {
  const period = Math.max(8, Math.round((ctx.beat(beat.from + 200) - ctx.beat(beat.from + 100)) / 4) || 11);
  const first = ctx.beat(beat.from);
  const at = (i) => first + i * Math.min(period, 14);
  return { reads: reads.map((_, i) => at(i)), writes: writes.map((_, i) => at(reads.length + i)) };
}

/** Fields: `from` (frame of the first format), `dashed`, `experimental` (frames of the emphases), `out` (fade). */
const conversion = {
  name: "conversion",
  slot: "overlay",
  render(ctx, beat, t) {
    const f = ctx.frame;
    const { reads, writes } = columnsOf(conversionView(ctx.facts.formats));
    const when = schedule(ctx, beat, reads, writes);
    const gone = progress(f, beat.out - 12, 12);
    if (gone >= 1) return undefined;
    const experimental = f >= beat.experimental;
    const yOf = (i, count) => CHIP.top + i * CHIP.step + ((13 - count) * CHIP.step) / 2;
    let lines = "";
    const chips = [];
    const chip = (row, i, count, side) => {
      const start = (side === "read" ? when.reads : when.writes)[i];
      if (f < start) return;
      const p = easeOut(progress(f, start, FLY));
      const y = yOf(i, count);
      const width = side === "read" ? CHIP.w : CHIP.wide;
      const home = side === "read" ? 0 : AREA.w - width;
      // Read formats fly in from the left edge; written ones fly out of the hub.
      const away = side === "read" ? -48 : HUB_BOX.x + HUB_BOX.w - 100;
      const x = away + (home - away) * p;
      const warn = side === "read" && row.experimental && experimental;
      const strength = formatStrength(row, f, beat);
      const sub = side === "read"
        ? row.approximate ? [h("div", { style: { color: "var(--ui-10)" , display: row.experimental ? "block" : "none" } }, "experimental"), h("div", { class: "chip-approx" }, "approximate")] : []
        : row.writeNeeds ? [h("div", { class: "chip-driver" }, "needs driver")] : [];
      // The beam runs behind the columns, also while a format is drawn faintly.
      if (p >= 1) chips.push(h("div", { class: "format-plate", style: { ...box({ x: AREA.x + x, y: AREA.y + y, w: width, h: CHIP.h }), opacity: String(1 - gone) } }));
      chips.push(h("div", { class: `format-chip ${side}${side === "read" && row.approximate ? " approx" : ""}${warn ? " warn" : ""}`, "data-critical": p >= 1, "data-fit": p >= 1, "data-moving": p < 1,
        style: { ...box({ x: AREA.x + x, y: AREA.y + y, w: width, h: CHIP.h }), opacity: String(strength * Math.min(1, p * 2) * (1 - gone)) } },
      h("span", { class: "chip-name" }, row.id), h("span", { class: "chip-side" }, sub, side === "write" && row.lossy ? h("span", { class: "lossy-dot" }) : undefined)));
      const drawn = progress(f, start + FLY - 4, 12);
      if (drawn <= 0) return;
      const my = y + CHIP.h / 2;
      const enter = HUB_Y + ((i - (count - 1) / 2) / count) * 150;
      const [x0, x1] = side === "read" ? [CHIP.w, HUB_BOX.x] : [HUB_BOX.x + HUB_BOX.w, AREA.w - CHIP.wide];
      const [y0, y1] = side === "read" ? [my, enter] : [enter, my];
      const mid = (x0 + x1) / 2;
      const d = `M${x0} ${y0}C${mid} ${y0} ${mid} ${y1} ${x1} ${y1}`;
      const tint = side === "read" ? (row.approximate ? (warn ? "var(--err)" : "var(--accent)") : "var(--ui-14)") : "var(--ui-15)";
      const approx = side === "read" && row.approximate;
      lines += `<g opacity="${(strength * drawn * (1 - gone)).toFixed(3)}"><path d="${d}" fill="none" stroke="${tint}" stroke-width="${approx ? 3.5 : 2.5}" ${approx ? `stroke-dasharray="10 8" stroke-dashoffset="${-(f % 18)}"` : ""}/></g>`;
    };
    reads.forEach((row, i) => chip(row, i, reads.length, "read"));
    writes.forEach((row, i) => chip(row, i, writes.length, "write"));
    const shown = easeOut(progress(t, 0, 20)) * (1 - gone);
    const hub = `<g opacity="${shown}"><rect x="${HUB_BOX.x}" y="${HUB_BOX.y}" width="${HUB_BOX.w}" height="${HUB_BOX.h}" fill="var(--panel)" stroke="var(--accent)" stroke-width="3"/>` +
      `${fileIcon(HUB_BOX.x + HUB_BOX.w / 2 - 54, HUB_BOX.y + 26, 9)}</g>`;
    const beam = beamStrip(ctx, { x: AREA.x, y: AREA.y + HUB_Y - 40, w: AREA.w, h: 80 }, { height: 10, opacity: shown * 0.9, share: easeInOut(progress(t, 0, 30)) });
    const header = (x, label) => text({ x: AREA.x + x, y: AREA.y + 4, w: CHIP.w, h: 40 }, label, "format-head centre", { opacity: String(shown) });
    return [
      beam,
      drawing(AREA, lines + hub),
      header(0, "reads"), header(AREA.w - CHIP.wide, "writes"),
      text({ x: AREA.x + HUB_BOX.x + 8, y: AREA.y + HUB_BOX.y + 164, w: HUB_BOX.w - 16, h: 64 }, "SIDSource", "format-hub centre", { opacity: String(shown) }),
      ...chips,
    ];
  },
};

/** The legend of the view and its counts. Fields: `dashed`, `experimental` (scene frames of the emphases). */
const legend = {
  name: "conversion-legend",
  slot: "panel",
  undimmed: true,
  render(ctx, beat, t) {
    const { reads, writes } = columnsOf(conversionView(ctx.facts.formats));
    const line = (dash, tint) => svgSpan(`<svg width="86" height="16"><path d="M0 8H86" stroke="${tint}" stroke-width="5" ${dash ? 'stroke-dasharray="14 10"' : ""}/></svg>`);
    const rows = [
      [0, line(false, "var(--ui-14)"), "reads the format", false],
      [0, svgSpan('<svg width="86" height="20"><circle cx="43" cy="10" r="8" fill="var(--ui-8)"/></svg>'), "writes it, with losses", false],
      [0, h("span", { class: "chip-driver" }, "needs driver"), "you supply a driver file", false],
      [beat.dashed - beat.at, line(true, "var(--accent)"), "import is approximate", ctx.frame >= beat.dashed && ctx.frame < beat.experimental],
      [beat.experimental - beat.at, line(true, "var(--err)"), "experimental: SID rebuild", ctx.frame >= beat.experimental],
    ];
    return h("div", { class: "music-card", style: { width: `${ctx.rect.w}px`, height: `${ctx.rect.h}px`, ...wipe(t) } },
      text({ x: 22, y: 24, w: 596, h: 80 }, [h("span", { class: "music-count" }, String(reads.length)), " in, ", h("span", { class: "music-count" }, String(writes.length)), " out"], "music-counts centre"),
      rows.map(([at, mark, label, on], i) => text({ x: 22, y: 128 + i * 68, w: 596, h: 56 }, [h("span", { class: "legend-mark" }, mark), h("span", {}, label)], `legend-row${on ? " on" : ""}`, { opacity: String(progress(t, at, 10)) })));
  },
};

/** The recorded `losses` text of three formats, in turn. Field: `items` [{ id, at (scene frame) }]. */
const lossNotes = {
  name: "format-losses",
  slot: "tech",
  render(ctx, beat) {
    const rows = new Map(conversionView(ctx.facts.formats).map((row) => [row.id, row]));
    const current = beat.items.filter((item) => item.at <= ctx.frame).at(-1);
    return h("div", { class: "music-tech losses" }, beat.items.map((item) => {
      const wrapped = wrapWords(`${item.id}: ${rows.get(item.id).losses}`, 57);
      const lines = wrapped.length > 3 ? [...wrapped.slice(0, 2), `${wrapped[2].slice(0, 53)} ...`] : wrapped;
      return h("div", { class: `loss${item === current ? " on" : ""}`, style: { opacity: String(progress(ctx.frame, item.at, 10)) } }, lines.map((line) => h("div", { class: "line" }, line)));
    }));
  },
};

/** The recorded loss reports of the two conversions of the round trip. */
const roundtripLosses = {
  name: "roundtrip-losses",
  slot: "tech",
  render(ctx) {
    const { losses } = music(ctx);
    const lost = losses.goattracker.filter((loss) => loss.severity === "lost");
    const approximated = losses.goattracker.filter((loss) => loss.severity === "approx");
    return h("div", { class: "music-tech" },
      h("div", { class: "line muted" }, "export to goattracker, lost:"),
      lost.map((loss) => wrapWords(loss.message.split(" | ")[0], 54).map((line, i) => h("div", { class: "line" }, `${i ? "  " : "- "}${line}`))),
      h("div", { class: "line muted" }, "approximated:"),
      wrapWords(approximated.map((loss) => loss.code).join(", "), 54).map((line) => h("div", { class: "line" }, `  ${line}`)),
      h("div", { class: "line hl" }, `import to sidsource: losses [${losses.roundtrip.map((loss) => loss.code).join(", ")}]`));
  },
};

/** The result of the round trip, beside the player: the confirming panel of the payoff. */
const roundtripCard = {
  name: "roundtrip-card",
  slot: "panel",
  undimmed: true,
  render(ctx, beat, t) {
    const found = music(ctx);
    const count = (severity) => found.losses.goattracker.filter((loss) => loss.severity === severity).length;
    const row = (y, at, mark, title, detail) => text({ x: 22, y, w: 596, h: 108 }, [
      h("div", { class: "music-result" }, mark, h("span", {}, title)), h("div", { class: "music-detail" }, detail),
    ], "", { opacity: String(easeOut(progress(t, at, 12))) });
    const warn = () => h("span", { class: "music-warn" });
    return h("div", { class: "music-card ok", style: { width: `${ctx.rect.w}px`, height: `${ctx.rect.h}px`, ...wipe(t) } },
      text({ x: 22, y: 24, w: 596, h: 34 }, "round trip", "music-label"),
      row(82, 20, warn(), `${count("lost")} kinds of data lost`, "filter, vibrato and wavetable steps"),
      row(212, 45, warn(), `${count("approx")} approximated`, "timing and instrument settings"),
      found.roundtrip.playing ? row(342, 70, svgSpan(tick(52)), "it plays", `back as SIDSource, ${found.roundtripBytes} byte PRG`) : undefined);
  },
};

/** The lane out to GoatTracker and back, above the player, and the recorded sound beside it. */
const roundtrip = {
  name: "round-trip",
  slot: "overlay",
  async render(ctx, beat, t) {
    const found = music(ctx);
    const shot = ctx.shot("sidsource");
    const { v1, roundtrip: back } = found.scores;
    const boxes = [
      { x: 0, title: "SIDSource", file: v1.file, detail: `${v1.doc.voices.length} voices`, at: 0 },
      { x: 412, title: "GoatTracker", file: v1.file.replace(".yaml", ".sng"), detail: `${found.sngBytes} bytes`, at: 22 },
      { x: 824, title: "SIDSource", file: back.file.replace("bridge_tune_", "..."), detail: `${back.doc.voices.length} voices`, at: 44 },
    ];
    const [top, height, width] = [20, 188, 328];
    const mid = top + height / 2;
    const lane = { x: AREA.x, y: AREA.y + mid - 40, w: AREA.w, h: 80 };
    let body = "";
    const labels = [];
    boxes.forEach((entry, i) => {
      const shown = easeOut(progress(t, entry.at, 14));
      body += `<g opacity="${shown}"><rect x="${entry.x}" y="${top}" width="${width}" height="${height}" fill="var(--panel)" stroke="${i === 1 ? "var(--ui-3)" : "var(--accent)"}" stroke-width="3"/></g>`;
      labels.push(text({ x: AREA.x + entry.x + 8, y: AREA.y + top + 18, w: width - 16, h: 156 }, [
        h("div", { class: "trip-title" }, entry.title), h("div", { class: "trip-file mono" }, entry.file), h("div", { class: "music-sub" }, entry.detail),
      ], "centre", { opacity: String(shown) }));
      if (i < 2) {
        const [x0, x1] = [entry.x + width, boxes[i + 1].x];
        body += pulseMarkup(x0, x1, mid, progress(t, entry.at + 8, 20), "var(--ui-1)", 0.8);
      }
    });
    // From the score that came back down to the player.
    const down = progress(t, 56, 16);
    if (down > 0) body += `<path d="M${824 + width / 2} ${top + height}V${top + height + (352 - top - height) * down}" stroke="var(--ok)" stroke-width="6" fill="none"/>`;
    const url = `${shot.base}/sound.wav`;
    const entry = await loadWav(url);
    const from = shot.info.soundSeconds.roundtrip;
    const time = from + t / VIDEO_FPS;
    const size = { w: 416, h: 260 };
    const span = 0.03;
    const { element } = oscillogram(entry, url, from, time, span, size, ({ context, first, scale }) =>
      strokeWave(context, entry.wav, first, span, size.w, size.h, scale, css("--ui-13"), 3));
    return [
      beamStrip(ctx, lane, { height: 10, share: easeInOut(progress(t, 0, 30)) }),
      drawing(AREA, body),
      ...labels,
      ...["export", "import"].map((label, i) => text({ x: AREA.x + boxes[i].x + width, y: AREA.y + mid - 52, w: boxes[i + 1].x - boxes[i].x - width, h: 26 }, label, "trip-step centre", { opacity: String(progress(t, boxes[i].at + 8, 10)) })),
      h("div", { class: "lane", style: box({ x: AREA.x, y: 560, w: 420, h: 264 }) }, element),
      text({ x: AREA.x, y: 836, w: 420, h: 72 }, [h("div", { class: "trip-playing" }, "now playing"), h("div", { class: "music-sub" }, "the sound recorded in VICE")], "centre"),
    ];
  },
};

export default [scorePanel, scoreInfo, keyLines, voiceScopes, playCard, screenNote, scoreDiff, conversion, legend, lossNotes, roundtripLosses, roundtripCard, roundtrip];
